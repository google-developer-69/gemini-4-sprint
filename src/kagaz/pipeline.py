"""The case pipeline: cheap models first, expensive ones only when the stakes call for them.

  triage   flash-lite   what kind of document is this, how high are the stakes
  read     Hydrogen     transcribe and extract the facts (chained to triage)
  claims   Helium x3    parallel sub-agents: sender, amounts, deadline (search / code execution)
  rules    Python       dates, sums, red flags, and the verdict itself
  explain  Neon         plain-language explanation with search, code execution and the rulebook
  verify   Carbon       background second opinion, only when not GO or stakes are high
  card     Nano Banana  picture step card (a local SVG card is always built too)
  packet   Antigravity  optional managed agent; a local packet is always built

Offline mode runs the same stages on synthetic fixtures with no model call.
"""

from __future__ import annotations

import json
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

from . import card, i18n, packet, rules
from .config import ROOT, KagazConfig
from .gemini import Gemini, image_part, parse_json, text_part
from .models import Case, ClaimCheck, Facts, Flag, Language

FIXTURE_DIR = ROOT / "fixtures" / "letters"
FIXTURE_NOTE = "UNVERIFIED synthetic fixture: invented sender, amounts and contacts. No real organisation."
SEARCH = [{"type": "google_search"}]
SEARCH_AND_CODE = [{"type": "google_search"}, {"type": "code_execution"}]
MAX_KNOWLEDGE_CHARS = 2_400_000  # roughly 600K tokens: whole rulebooks, no retrieval step


@dataclass
class Letter:
    source: str  # fixture:<id> | upload:image | upload:text
    text: str = ""
    image_b64: str = ""
    image_mime: str = ""
    fixture: dict[str, Any] | None = None
    title: str = ""


Progress = Callable[[Case], None]


# ---------------------------------------------------------------- fixtures
def list_fixtures() -> list[dict[str, Any]]:
    return [json.loads(p.read_text(encoding="utf-8")) for p in sorted(FIXTURE_DIR.glob("*.json"))]


def _fill(value: Any, mapping: dict[str, str]) -> Any:
    if isinstance(value, str):
        for key, replacement in mapping.items():
            value = value.replace("{" + key + "}", replacement)
        return value
    if isinstance(value, list):
        return [_fill(v, mapping) for v in value]
    if isinstance(value, dict):
        return {k: _fill(v, mapping) for k, v in value.items()}
    return value


def load_fixture(fixture_id: str, today: date) -> Letter:
    """Fixture dates are stored as day offsets so the countdown always makes sense."""
    path = FIXTURE_DIR / f"{Path(fixture_id).name}.json"
    if not path.exists():
        raise ValueError(f"unknown fixture {fixture_id!r}")
    raw = json.loads(path.read_text(encoding="utf-8"))
    issue = today + timedelta(days=int(raw.get("issue_in_days", -3)))
    mapping = {"issue_date": i18n.show_date(issue), "issue_iso": issue.isoformat(), "deadline": "", "deadline_iso": ""}
    if raw.get("deadline_in_days") is not None:
        deadline = today + timedelta(days=int(raw["deadline_in_days"]))
        mapping.update(deadline=i18n.show_date(deadline), deadline_iso=deadline.isoformat())
    filled = _fill(raw, mapping)
    if not mapping["deadline_iso"]:
        filled["extracted"]["deadline"] = None
    return Letter(source=f"fixture:{raw['id']}", text=filled["text"], fixture=filled, title=filled["title"])


# ---------------------------------------------------------------- helpers
def new_case(letter: Letter, language: Language) -> Case:
    return Case(
        id=uuid.uuid4().hex[:12],
        created=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S+0000"),
        language=language, source=letter.source, title=letter.title, letter_text=letter.text,
    )


def knowledge_text(config: KagazConfig) -> tuple[str, list[str]]:
    """Whole reference files, concatenated. The 1M window means no chunking or retrieval."""
    names: list[str] = []
    chunks: list[str] = []
    used = 0
    folder = config.knowledge_dir
    if folder.is_dir():
        for path in sorted(folder.iterdir()):
            if path.suffix.lower() not in {".md", ".txt"} or not path.is_file():
                continue
            body = path.read_text(encoding="utf-8", errors="replace")
            if used + len(body) > MAX_KNOWLEDGE_CHARS:
                break
            used += len(body)
            names.append(path.name)
            chunks.append(f"===== {path.name} =====\n{body}")
    return "\n\n".join(chunks), names


def _finish(case: Case, today: date, tick: Progress) -> Case:
    """Everything after the checks is deterministic: flags, verdict, wording, card, packet."""
    case.checks = [c for c in case.checks if c.claim != "amounts"] + [rules.check_total(case.facts)]
    case.flags = rules.red_flags(case.facts, case.letter_text, case.checks, today, case.language) + [
        f for f in case.flags if f.code == "not_read"
    ]
    case.verdict = rules.decide(case.flags, case.checks)
    case.headline = i18n.pick(i18n.HEADLINE[case.verdict], case.language)
    case.days_left = rules.days_left(case.facts.deadline, today)
    case.total = rules.total_of(case.facts)
    if not case.explanation:
        case.explanation = rules.explain(case.facts, today, case.language)
    case.next_steps = rules.next_steps(case.verdict, case.language)
    case.card_svg = card.build(case)
    case.packet = {**packet.build(case, today), **{k: v for k, v in case.packet.items() if k == "agent-report.md"}}
    case.progress.append("rules")
    tick(case)
    return case


# ---------------------------------------------------------------- offline
def _run_offline(letter: Letter, case: Case, gemini: Gemini, today: date, tick: Progress) -> Case:
    def stage(name: str, role: str, note: str = "no model call (offline)") -> None:
        case.steps.append(gemini.offline_step(name, role, note))
        case.progress.append(name)
        tick(case)

    case.markers.append("OFFLINE_MODE: no Gemini call was made for this case.")
    if letter.fixture:
        case.markers.append(FIXTURE_NOTE)
        stage("triage", "lite")
        case.facts = Facts.model_validate(letter.fixture["extracted"])
        stage("read", "hydrogen")
        case.checks = [
            ClaimCheck(checked_by="synthetic fixture", **c) for c in letter.fixture.get("claim_checks", [])
        ]
        stage("claims", "helium", "3 canned sub-agent results from the fixture (offline)")
    elif letter.text.strip():
        case.markers.append("UNVERIFIED: pasted text was scanned by keyword rules only; no model read it.")
        case.facts = Facts()
        case.checks = [ClaimCheck(claim="sender", status="UNVERIFIED", checked_by="python",
                                  evidence="Offline mode cannot look up the sender.")]
        stage("triage", "lite", "skipped offline")
        stage("read", "hydrogen", "skipped offline: keyword scan only")
        stage("claims", "helium", "skipped offline")
    else:
        case.markers.append("BLOCKED: offline mode cannot read a photo.")
        case.flags.append(Flag(code="not_read", severity="medium", text=i18n.pick(i18n.FLAG["not_read"], case.language)))
        case.explanation = [i18n.pick(i18n.SENTENCE["offline_upload"], case.language)]
        case.checks = [ClaimCheck(claim="sender", status="UNVERIFIED", checked_by="python",
                                  evidence="The letter was not read.")]
        stage("read", "hydrogen", "BLOCKED offline: image not read")
    _finish(case, today, tick)
    stage("explain", "neon", "fixed template wording (offline)")
    if case.verdict != "GO":
        stage("verify", "carbon", "skipped offline")
    stage("card", "image", "local SVG card (offline)")
    return case


# ---------------------------------------------------------------- live
TRIAGE_PROMPT = (
    "You triage letters for people who cannot read official language. Look at the letter and reply "
    'with JSON only: {"doc_type": one of electricity_bill|loan_notice|bank_notice|tax_notice|'
    'medical_bill|legal_notice|other, "letter_language": ISO code, "stakes": "low"|"medium"|"high", '
    '"readable": true|false}. Stakes are high when money over a week\'s wages, legal action, '
    "eviction, health or account access is involved."
)
READ_PROMPT = (
    "Transcribe this letter exactly, then extract its facts. Do not judge whether it is genuine. "
    "Reply with JSON only, with these keys: letter_text (full transcription), doc_type, sender_name, "
    "sender_claims_to_be (bank|lender|government|court|utility|tax|hospital|unknown), reference, "
    "issue_date (YYYY-MM-DD or null), deadline (YYYY-MM-DD or null), amounts (list of "
    "{label, amount, currency}; line items only, not the total), stated_total (number or null), "
    "demands (list of short strings), payment_channels (any of official_portal|official_counter|"
    "bank_branch|personal_upi|wallet|gift_card|crypto), contacts (every phone, email, URL and UPI "
    "id printed), asks_for (any of otp|pin|cvv|password|remote_app), threats (list), "
    "letter_language. Use null or an empty list when the letter does not say. Never guess. Today is {today}."
)
CLAIM_PROMPTS = {
    "sender": (
        "You check one thing: is the sender of this letter who it claims to be? Use Google Search "
        "to find the real organisation's official contact details and compare them with the "
        "contacts printed in the letter. Facts: {facts}. Reply with JSON only: "
        '{{"status": "SUPPORTED"|"CONTRADICTED"|"UNVERIFIED", "evidence": one or two plain sentences, '
        '"sources": [URLs you actually used]}}. Use SUPPORTED only if an official source matches. '
        "If you cannot find the organisation or cannot compare, answer UNVERIFIED."
    ),
    "amounts": (
        "You check one thing: do the amounts in this letter add up and look plausible for this kind "
        "of document? Use code execution for the arithmetic. Facts: {facts}. Reply with JSON only: "
        '{{"status": "SUPPORTED"|"CONTRADICTED"|"UNVERIFIED", "evidence": one or two plain sentences, "sources": []}}.'
    ),
    "deadline": (
        "You check one thing: is the deadline in this letter clear and consistent with its issue "
        "date and its demands? Today is {today}. Use code execution for date arithmetic. Facts: "
        '{facts}. Reply with JSON only: {{"status": "SUPPORTED"|"CONTRADICTED"|"UNVERIFIED", '
        '"evidence": one or two plain sentences, "sources": []}}.'
    ),
}
EXPLAIN_PROMPT = (
    "Explain this letter to someone who cannot read official language. Write in {language}. "
    "The verdict is already decided by fixed rules and is {verdict}; do not change it, soften it "
    "or contradict it. Do not give instructions about paying: those are added separately. "
    "Facts: {facts}. Checks: {checks}. Flags: {flags}. Use Google Search only to confirm what a "
    "term in the letter means, and code execution for any arithmetic. Reference material follows "
    'after the line of dashes; rely on it where it applies. Reply with JSON only: {{"explanation": '
    "[3 to 5 short sentences, one idea each, no jargon]}}.\n----------\n{knowledge}"
)
VERIFY_PROMPT = (
    "You are the slow second opinion on a letter check. Fixed rules gave the verdict {verdict}. "
    "Review the facts, checks and flags and look for anything that was missed. Facts: {facts}. "
    "Checks: {checks}. Flags: {flags}. Letter text: {text}. Reply with JSON only: "
    '{{"agrees": true|false, "reason": one or two plain sentences}}. You may only argue for more '
    "caution, never less."
)
CARD_PROMPT = (
    "A four-panel instruction card for a person who cannot read, flat pictograms, thick outlines, "
    "warm paper background, no small text. Panel by panel: {steps}. Top band colour: {colour}. "
    "Put only the panel numbers 1 to 4 as text."
)
AGENT_TASK = (
    "In /workspace, build a reply packet for a person who received this letter. Verdict: {verdict}. "
    "Facts: {facts}. Write reply-letter.txt (formal, English), checklist.md (numbered, plain), and "
    "if there is a future deadline a valid deadline.ics. Write a small test that checks the files "
    "exist and the .ics parses, run it, and report the file list and test result."
)


def _run_live(letter: Letter, case: Case, gemini: Gemini, config: KagazConfig, today: date, tick: Progress) -> Case:
    def record(result: Any, name: str) -> None:
        case.steps.append(result.step)
        case.last_interaction_id = result.interaction_id
        case.progress.append(name)
        tick(case)

    def failed(name: str, role: str, error: Exception) -> None:
        step = gemini.offline_step(name, role, f"FAILED: {type(error).__name__}: {str(error)[:160]}")
        step.offline_mode = False
        step.interaction_id = "no-interaction (call failed)"
        case.steps.append(step)
        case.markers.append(f"BLOCKED: {name} failed ({type(error).__name__}).")
        case.progress.append(name)
        tick(case)

    def letter_input(prompt: str) -> Any:
        parts = [text_part(prompt)]
        if letter.image_b64:
            parts.append(image_part(letter.image_b64, letter.image_mime or "image/jpeg"))
        if letter.text.strip():
            parts.append(text_part("Letter text:\n" + letter.text))
        return parts

    stakes = "high"
    triage_id: str | None = None
    try:
        result = gemini.call(stage="triage", role="lite", input=letter_input(TRIAGE_PROMPT))
        triage = parse_json(result.text)
        stakes = str(triage.get("stakes", "high"))
        triage_id = result.interaction_id
        record(result, "triage")
    except Exception as error:  # noqa: BLE001 - one failed stage must not sink the case
        failed("triage", "lite", error)

    read_ok = False
    try:
        result = gemini.call(stage="read", role="hydrogen", previous=triage_id,
                             input=letter_input(READ_PROMPT.replace("{today}", today.isoformat())))
        data = parse_json(result.text)
        case.letter_text = str(data.pop("letter_text", "") or letter.text)
        case.facts = Facts.model_validate({k: v for k, v in data.items() if v is not None})
        read_ok = True
        record(result, "read")
    except Exception as error:  # noqa: BLE001
        failed("read", "hydrogen", error)
        case.flags.append(Flag(code="not_read", severity="medium", text=i18n.pick(i18n.FLAG["not_read"], case.language)))

    facts_json = case.facts.model_dump_json()
    if read_ok:
        def sub_agent(claim: str) -> tuple[str, Any, Exception | None]:
            prompt = CLAIM_PROMPTS[claim].format(facts=facts_json, today=today.isoformat())
            try:
                return claim, gemini.call(stage=f"claims:{claim}", role="helium", input=prompt,
                                          tools=SEARCH if claim == "sender" else SEARCH_AND_CODE), None
            except Exception as error:  # noqa: BLE001
                return claim, None, error

        with ThreadPoolExecutor(max_workers=3) as pool:
            outcomes = list(pool.map(sub_agent, CLAIM_PROMPTS))
        for claim, result, error in outcomes:
            if error is not None or result is None:
                failed(f"claims:{claim}", "helium", error or RuntimeError("no result"))
                case.checks.append(ClaimCheck(claim=claim, status="UNVERIFIED", checked_by=config.models["helium"],
                                              evidence="This check could not be completed."))
                continue
            case.steps.append(result.step)
            try:
                data = parse_json(result.text)
                status = data.get("status") if data.get("status") in {"SUPPORTED", "CONTRADICTED", "UNVERIFIED"} else "UNVERIFIED"
                sources = [str(s) for s in data.get("sources", []) if str(s).startswith("http")]
                if claim == "sender" and status == "SUPPORTED" and not sources:
                    status = "UNVERIFIED"  # no source, no support
                case.checks.append(ClaimCheck(claim=claim, status=status, checked_by=config.models["helium"],
                                              evidence=str(data.get("evidence", ""))[:600], sources=sources[:5]))
            except Exception:  # noqa: BLE001
                case.checks.append(ClaimCheck(claim=claim, status="UNVERIFIED", checked_by=config.models["helium"],
                                              evidence="The check returned an unreadable answer."))
        case.progress.append("claims")
        tick(case)
    else:
        case.checks.append(ClaimCheck(claim="sender", status="UNVERIFIED", checked_by="python",
                                      evidence="The letter was not read, so the sender was not checked."))

    _finish(case, today, tick)

    if read_ok:
        knowledge, names = knowledge_text(config)
        try:
            prompt = EXPLAIN_PROMPT.format(
                language=i18n.LANGUAGE_NAME_EN[case.language], verdict=case.verdict, facts=facts_json,
                checks=json.dumps([c.model_dump() for c in case.checks]),
                flags=json.dumps([f.code for f in case.flags]), knowledge=knowledge or "(none)",
            )
            result = gemini.call(stage="explain", role="neon", input=prompt, tools=SEARCH_AND_CODE,
                                 previous=case.last_interaction_id or None)
            lines = [str(x).strip() for x in parse_json(result.text).get("explanation", []) if str(x).strip()]
            if lines:
                case.explanation = lines[:5]
            result.step.note = f"reference files in context: {', '.join(names) or 'none'}"
            record(result, "explain")
        except Exception as error:  # noqa: BLE001
            failed("explain", "neon", error)

        if config.deep_verify and (case.verdict != "GO" or stakes == "high"):
            try:
                prompt = VERIFY_PROMPT.format(
                    verdict=case.verdict, facts=facts_json, text=case.letter_text[:20000],
                    checks=json.dumps([c.model_dump() for c in case.checks]),
                    flags=json.dumps([f.code for f in case.flags]),
                )
                result = gemini.call(stage="verify", role="carbon", input=prompt, background=True)
                data = parse_json(result.text)
                agrees = bool(data.get("agrees"))
                case.checks.append(ClaimCheck(
                    claim="second_opinion", status="SUPPORTED" if agrees else "CONTRADICTED",
                    checked_by=config.models["carbon"], evidence=str(data.get("reason", ""))[:600],
                ))
                record(result, "verify")
                if not agrees:  # can only add caution
                    explanation = case.explanation
                    _finish(case, today, tick)
                    case.explanation = explanation
            except Exception as error:  # noqa: BLE001
                failed("verify", "carbon", error)

    if config.use_image_model:
        try:
            steps = "; ".join(f"{n}. {s.text}" for n, s in enumerate(rules.next_steps(case.verdict, "en"), 1))
            result = gemini.call(stage="card", role="image", response_modalities=["image"],
                                 input=CARD_PROMPT.format(steps=steps, colour=card.COLOR[case.verdict]))
            from .gemini import output_image

            image = output_image(result.raw)
            if image:
                case.card_image_b64, case.card_image_mime = image
            else:
                result.step.note = "no image returned; local SVG card used"
            record(result, "card")
        except Exception as error:  # noqa: BLE001
            failed("card", "image", error)

    if config.use_agent and read_ok:
        try:
            result = gemini.run_agent(stage="packet", task=AGENT_TASK.format(verdict=case.verdict, facts=facts_json))
            case.packet["agent-report.md"] = result.text or "(the agent returned no text)"
            case.markers.append("UNVERIFIED: files written in the agent sandbox were not downloaded; its report is attached.")
            record(result, "packet")
        except Exception as error:  # noqa: BLE001
            failed("packet", "agent", error)
    return case


# ---------------------------------------------------------------- entry points
def run_case(letter: Letter, language: Language, config: KagazConfig, gemini: Gemini | None = None,
             today: date | None = None, tick: Progress | None = None, case: Case | None = None) -> Case:
    today = today or date.today()
    tick = tick or (lambda _case: None)
    gemini = gemini or Gemini(config)
    case = case or new_case(letter, language)
    if config.offline_mode:
        _run_offline(letter, case, gemini, today, tick)
    else:
        _run_live(letter, case, gemini, config, today, tick)
    case.done = True
    tick(case)
    return case


def ask(case: Case, question: str, config: KagazConfig, gemini: Gemini | None = None) -> tuple[str, Case]:
    """Follow-up question on the same server-side thread (previous_interaction_id)."""
    gemini = gemini or Gemini(config)
    if config.offline_mode:
        case.steps.append(gemini.offline_step("ask", "hydrogen", "offline: answered from the case facts"))
        answer = " ".join([case.headline] + case.explanation + [s.text for s in case.next_steps[:2]])
        return answer, case
    prompt = (
        f"Answer in {i18n.LANGUAGE_NAME_EN[case.language]}, in at most three short sentences, for someone "
        f"who cannot read official language. The verdict is {case.verdict} and must not be contradicted. "
        f"Never tell them to pay or share a code. Case facts: {case.facts.model_dump_json()}. "
        f"Flags: {[f.code for f in case.flags]}. Question: {question[:1000]}"
    )
    result = gemini.call(stage="ask", role="hydrogen", input=prompt, previous=case.last_interaction_id or None)
    case.steps.append(result.step)
    case.last_interaction_id = result.interaction_id
    return result.text, case
