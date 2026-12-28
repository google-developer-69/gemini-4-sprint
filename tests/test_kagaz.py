"""Kagaz tests: deterministic rules, offline pipeline, live call shapes (fake client), server."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from datetime import date
from types import SimpleNamespace
from typing import Any

import pytest

from kagaz import card, i18n, pipeline, rules
from kagaz.config import KagazConfigError, load_config
from kagaz.gemini import OFFLINE_ID, Gemini, output_text, parse_json
from kagaz.models import ClaimCheck, Facts, Money
from kagaz.server import make_server

TODAY = date(2026, 12, 28)
OFFLINE = {"OFFLINE_MODE": "1"}
LIVE = {"OFFLINE_MODE": "0", "GEMINI_API_KEY": "test-key-not-real"}


def offline_case(fixture: str, language: str = "en"):
    config = load_config(OFFLINE)
    return pipeline.run_case(pipeline.load_fixture(fixture, TODAY), language, config, today=TODAY)


# ----------------------------------------------------------------- config
def test_live_mode_without_key_fails_closed() -> None:
    with pytest.raises(KagazConfigError):
        load_config({"OFFLINE_MODE": "0"})
    with pytest.raises(KagazConfigError):
        load_config({"OFFLINE_MODE": "maybe"})


def test_live_voice_has_no_guessed_model_id() -> None:
    config = load_config(LIVE)
    assert config.live_model == "" and not config.live_voice_ready
    assert load_config({**LIVE, "MODEL_LIVE": "some-live-id"}).live_voice_ready
    assert config.models["hydrogen"] == "gemini-4-hydrogen"
    assert config.models["lite"] == "gemini-3.5-flash-lite"


# ----------------------------------------------------------------- rules
def test_total_is_added_in_python() -> None:
    facts = Facts(amounts=[Money(amount=6200), Money(amount=450)], stated_total=7650)
    check = rules.check_total(facts)
    assert check.status == "CONTRADICTED" and "+1,000.00" in check.evidence and check.checked_by == "python"
    facts.stated_total = 6650
    assert rules.check_total(facts).status == "SUPPORTED"
    assert rules.check_total(Facts()).status == "UNVERIFIED"


def test_days_left_and_bad_dates() -> None:
    assert rules.days_left("2027-01-02", TODAY) == 5
    assert rules.days_left("2026-12-20", TODAY) == -8
    assert rules.days_left("next Friday", TODAY) is None
    assert rules.days_left(None, TODAY) is None


def test_text_scan_catches_what_a_model_might_miss() -> None:
    text = "Share the OTP with our officer. Pay to helper.x@okaxis. Write to desk@gmail.com within 2 hours."
    supported = [ClaimCheck(claim="sender", status="SUPPORTED", evidence="", checked_by="t")]
    flags = rules.red_flags(Facts(sender_claims_to_be="bank"), text, supported, TODAY, "en")
    codes = {f.code for f in flags}
    assert {"secret_code", "personal_payment", "free_email", "pressure"} <= codes
    assert rules.decide(flags, supported) == "STOP"


def test_upi_handle_alone_is_not_a_scam_when_an_official_channel_exists() -> None:
    supported = [ClaimCheck(claim="sender", status="SUPPORTED", evidence="", checked_by="t")]
    facts = Facts(sender_claims_to_be="utility", payment_channels=["official_counter"])
    flags = rules.red_flags(facts, "Pay at the counter or scan UPI deccanpower@okaxis", supported, TODAY, "en")
    assert "personal_payment" not in {f.code for f in flags}


def test_go_needs_a_supported_sender() -> None:
    unverified = [ClaimCheck(claim="sender", status="UNVERIFIED", evidence="", checked_by="t")]
    assert rules.decide([], []) == "CHECK"
    assert rules.decide(rules.red_flags(Facts(), "", unverified, TODAY, "en"), unverified) == "CHECK"
    supported = [ClaimCheck(claim="sender", status="SUPPORTED", evidence="", checked_by="t")]
    assert rules.decide(rules.red_flags(Facts(), "", supported, TODAY, "en"), supported) == "GO"


# ----------------------------------------------------------------- offline pipeline
@pytest.mark.parametrize(
    ("fixture", "verdict"),
    [("01-electricity-bill", "GO"), ("02-loan-notice", "CHECK"), ("03-kyc-scam", "STOP")],
)
def test_sample_letters_reach_their_verdicts(fixture: str, verdict: str) -> None:
    case = offline_case(fixture)
    assert case.verdict == verdict
    assert case.done and case.headline == i18n.HEADLINE[verdict]["en"]
    assert len(case.next_steps) == 4 and case.card_svg.startswith("<svg")
    assert "reply-letter.txt" in case.packet and "checklist.md" in case.packet


def test_offline_receipt_never_invents_an_interaction() -> None:
    case = offline_case("03-kyc-scam")
    assert case.steps and all(s.interaction_id == OFFLINE_ID and s.offline_mode for s in case.steps)
    assert all(s.input_tokens is None and s.est_cost_usd is None for s in case.steps)
    assert any("OFFLINE_MODE" in m for m in case.markers)
    assert any("UNVERIFIED synthetic fixture" in m for m in case.markers)
    assert "UNVERIFIED" in case.disclaimer


def test_loan_notice_explains_the_arithmetic_and_deadline() -> None:
    case = offline_case("02-loan-notice")
    amounts = next(c for c in case.checks if c.claim == "amounts")
    assert amounts.status == "CONTRADICTED" and "6,650.00" in amounts.evidence
    assert {"total_mismatch", "sender_unverified"} <= {f.code for f in case.flags}
    assert case.days_left == 5 and case.total == 7650
    assert "BEGIN:VCALENDAR" in case.packet["deadline.ics"]
    assert "DTSTART;VALUE=DATE:20270102" in case.packet["deadline.ics"]


def test_scam_packet_has_no_calendar_and_warns_first() -> None:
    case = offline_case("03-kyc-scam")
    assert "deadline.ics" not in case.packet
    assert case.next_steps[0].icon == "nopay"
    assert "fraud" in case.packet["reply-letter.txt"].lower()


@pytest.mark.parametrize("language", ["hi", "te"])
def test_wording_is_localised(language: str) -> None:
    case = offline_case("03-kyc-scam", language)
    assert case.headline == i18n.HEADLINE["STOP"][language] != i18n.HEADLINE["STOP"]["en"]
    assert case.next_steps[0].text == i18n.STEPS["STOP"][0][1][language]
    assert i18n.CARD_TITLE["STOP"][language] in case.card_svg


def test_every_string_exists_in_all_three_languages() -> None:
    tables = [i18n.HEADLINE, i18n.DOC_TYPE, i18n.SENTENCE, i18n.FLAG, i18n.CARD_TITLE]
    for table in tables:
        for key, entry in table.items():
            assert set(entry) == {"en", "hi", "te"}, key
    for steps in i18n.STEPS.values():
        for icon, entry in steps:
            assert set(entry) == {"en", "hi", "te"} and icon in card.ICONS


def test_offline_photo_is_blocked_not_guessed() -> None:
    config = load_config(OFFLINE)
    case = pipeline.run_case(pipeline.Letter(source="upload:image", image_b64="AAAA", image_mime="image/png"), "en", config, today=TODAY)
    assert case.verdict == "CHECK"
    assert any(m.startswith("BLOCKED") for m in case.markers)


def test_offline_pasted_scam_text_is_still_caught_by_rules() -> None:
    config = load_config(OFFLINE)
    letter = pipeline.Letter(source="upload:text", text="Dear customer, share your OTP and pay Rs 999 to agent@ybl immediately or arrest follows.")
    assert pipeline.run_case(letter, "en", config, today=TODAY).verdict == "STOP"


# ----------------------------------------------------------------- live call shapes, with a fake client
class FakeInteractions:
    def __init__(self, replies: dict[str, str]) -> None:
        self.replies = replies
        self.calls: list[dict[str, Any]] = []
        self.gets = 0

    def create(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        number = len(self.calls)
        key = kwargs.get("agent") or kwargs["model"]
        if key == "gemini-helium":
            text = str(kwargs["input"])
            key = "helium:" + ("sender" if "sender of this letter" in text else "amounts" if "add up" in text else "deadline")
        status = "in_progress" if kwargs.get("background") else "completed"
        usage = SimpleNamespace(total_input_tokens=1000, total_output_tokens=200)
        return SimpleNamespace(id=f"fake-int-{number}", status=status, output_text=self.replies.get(key, "{}"), usage=usage, outputs=[], _key=key)

    def get(self, id: str) -> Any:  # noqa: A002
        self.gets += 1
        call = self.calls[int(id.rsplit("-", 1)[1]) - 1]
        key = call.get("agent") or call["model"]
        return SimpleNamespace(id=id, status="completed", output_text=self.replies.get(key, "{}"), usage=None, outputs=[])


def live_setup(replies: dict[str, str], env: dict[str, str] | None = None):
    config = load_config({**LIVE, **(env or {})})
    fake = SimpleNamespace(interactions=FakeInteractions(replies))
    return config, fake, Gemini(config, client=fake, agent_client=fake)


READ_REPLY = json.dumps({
    "letter_text": "BANK NOTICE ... pay Rs 500 at the branch", "doc_type": "bank_notice",
    "sender_name": "Sample Bank", "sender_claims_to_be": "bank", "reference": "R1",
    "issue_date": "2026-12-20", "deadline": "2027-01-10",
    "amounts": [{"label": "Fee", "amount": 500, "currency": "INR"}], "stated_total": 500,
    "demands": ["Pay fee"], "payment_channels": ["bank_branch"], "contacts": ["040-000000"],
    "asks_for": [], "threats": [], "letter_language": "en",
})
SUPPORTED = json.dumps({"status": "SUPPORTED", "evidence": "Matches.", "sources": ["https://example.org/contact"]})
BASE_REPLIES = {
    "gemini-3.5-flash-lite": '```json\n{"doc_type": "bank_notice", "stakes": "high", "readable": true}\n```',
    "gemini-4-hydrogen": READ_REPLY,
    "helium:sender": SUPPORTED,
    "helium:amounts": json.dumps({"status": "SUPPORTED", "evidence": "ok", "sources": []}),
    "helium:deadline": json.dumps({"status": "SUPPORTED", "evidence": "ok", "sources": []}),
    "gemini-4-neon": json.dumps({"explanation": ["Line one.", "Line two.", "Line three."]}),
    "gemini-4-carbon": json.dumps({"agrees": True, "reason": "Consistent."}),
}


def run_live(replies: dict[str, str], env: dict[str, str] | None = None, image: bool = True):
    config, fake, gemini = live_setup(replies, {"KAGAZ_USE_IMAGE_MODEL": "0", **(env or {})})
    letter = pipeline.Letter(source="upload:image", image_b64="QUJD" if image else "", image_mime="image/png",
                             text="" if image else "pasted")
    case = pipeline.run_case(letter, "en", config, gemini, TODAY)
    return case, fake.interactions


def test_live_pipeline_follows_the_deck_call_shapes(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("kagaz.gemini.time.sleep", lambda _s: None)
    case, api = run_live(BASE_REPLIES)
    by_model: dict[str, list[dict[str, Any]]] = {}
    for call in api.calls:
        by_model.setdefault(call["model"], []).append(call)

    triage = by_model["gemini-3.5-flash-lite"][0]
    assert "generation_config" not in triage
    assert {"type": "image", "data": "QUJD", "mime_type": "image/png"} in triage["input"]

    read = by_model["gemini-4-hydrogen"][0]
    assert read["previous_interaction_id"] == "fake-int-1"
    assert read["generation_config"] == {"thinking_level": "low"}

    helium = by_model["gemini-helium"]
    assert len(helium) == 3 and all(c["generation_config"] == {"thinking_level": "minimal"} for c in helium)
    assert all("previous_interaction_id" not in c for c in helium)
    assert sum({"type": "code_execution"} in c["tools"] for c in helium) == 2

    neon = by_model["gemini-4-neon"][0]
    assert neon["tools"] == [{"type": "google_search"}, {"type": "code_execution"}]
    assert neon["previous_interaction_id"] == "fake-int-2"
    assert "00-safety-basics.md" in neon["input"]

    carbon = by_model["gemini-4-carbon"][0]
    assert carbon["background"] is True and api.gets >= 1

    assert case.verdict == "GO" and case.explanation[0] == "Line one."
    live_steps = [s for s in case.steps if not s.offline_mode]
    assert {s.interaction_id for s in live_steps} <= {f"fake-int-{n}" for n in range(1, 8)}
    hydrogen = next(s for s in case.steps if s.stage == "read")
    assert hydrogen.est_cost_usd == pytest.approx((1000 * 1.5 + 200 * 7.5) / 1_000_000)


def test_live_sender_support_without_a_source_is_downgraded(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("kagaz.gemini.time.sleep", lambda _s: None)
    replies = {**BASE_REPLIES, "helium:sender": json.dumps({"status": "SUPPORTED", "evidence": "Trust me.", "sources": []})}
    case, _ = run_live(replies)
    assert next(c for c in case.checks if c.claim == "sender").status == "UNVERIFIED"
    assert case.verdict == "CHECK"


def test_live_second_opinion_can_only_add_caution(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("kagaz.gemini.time.sleep", lambda _s: None)
    replies = {**BASE_REPLIES, "gemini-4-carbon": json.dumps({"agrees": False, "reason": "The reference format looks wrong."})}
    case, _ = run_live(replies)
    assert case.verdict == "CHECK" and "second_opinion" in {f.code for f in case.flags}
    assert case.explanation[0] == "Line one."


def test_live_unreadable_letter_never_reaches_go(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("kagaz.gemini.time.sleep", lambda _s: None)
    case, api = run_live({**BASE_REPLIES, "gemini-4-hydrogen": "sorry, I cannot read this"})
    assert case.verdict == "CHECK"
    assert any(m.startswith("BLOCKED: read failed") for m in case.markers)
    assert not any(c["model"] in {"gemini-helium", "gemini-4-neon"} for c in api.calls)
    failed = next(s for s in case.steps if s.stage == "read")
    assert failed.interaction_id == "no-interaction (call failed)"


def test_managed_agent_call_matches_the_deck(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("kagaz.gemini.time.sleep", lambda _s: None)
    replies = {**BASE_REPLIES, "antigravity-preview-09-2026": "Wrote 3 files. 1 test passed."}
    case, api = run_live(replies, {"KAGAZ_USE_AGENT": "1"})
    agent = next(c for c in api.calls if c.get("agent"))
    assert agent["agent"] == "antigravity-preview-09-2026"
    assert agent["agent_config"] == {"type": "antigravity", "model": "gemini-4-neon"}
    assert agent["environment"] == "remote" and agent["background"] is True and "model" not in agent
    assert case.packet["agent-report.md"].startswith("Wrote 3 files")
    assert "reply-letter.txt" in case.packet


def test_follow_up_question_continues_the_thread(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("kagaz.gemini.time.sleep", lambda _s: None)
    config, fake, gemini = live_setup(BASE_REPLIES, {"KAGAZ_USE_IMAGE_MODEL": "0"})
    case = pipeline.run_case(pipeline.Letter(source="upload:text", text="pasted"), "te", config, gemini, TODAY)
    thread = case.last_interaction_id
    pipeline.ask(case, "Can I pay later?", config, gemini)
    last = fake.interactions.calls[-1]
    assert last["previous_interaction_id"] == thread and "Telugu" in last["input"]


def test_offline_gemini_refuses_to_call() -> None:
    with pytest.raises(RuntimeError):
        Gemini(load_config(OFFLINE)).call(stage="x", role="neon", input="hi")


def test_reply_text_is_read_from_any_api_shape() -> None:
    assert output_text(SimpleNamespace(output_text=" hi ")) == "hi"
    assert output_text(SimpleNamespace(outputs=[SimpleNamespace(type="thought", text="hidden"), SimpleNamespace(type="text", text="shown")])) == "shown"
    assert output_text(SimpleNamespace(steps=[SimpleNamespace(model_output=[SimpleNamespace(type="text", text="step text")])])) == "step text"
    assert parse_json('Here you go:\n```json\n{"a": 1}\n```') == {"a": 1}
    with pytest.raises(ValueError):
        parse_json("no json here")


# ----------------------------------------------------------------- server
@pytest.fixture()
def base_url():
    server = make_server(load_config(OFFLINE), port=0)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}"
    server.shutdown()
    server.server_close()


def http(url: str, body: dict[str, Any] | None = None) -> tuple[int, Any, str]:
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"} if data else {})
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            raw = response.read()
            kind = response.headers.get("Content-Type", "")
            return response.status, (json.loads(raw) if "json" in kind else raw.decode("utf-8")), kind
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read()), ""


def test_server_runs_a_case_end_to_end(base_url: str) -> None:
    status, config, _ = http(base_url + "/api/config")
    assert status == 200 and config["offline_mode"] is True and len(config["fixtures"]) == 3
    assert config["voice"]["talk"] is False and "BLOCKED" in config["voice"]["blocked"]

    status, started, _ = http(base_url + "/api/case", {"fixture_id": "03-kyc-scam", "language": "te"})
    assert status == 202
    for _ in range(100):
        _, case, _ = http(base_url + "/api/case/" + started["id"])
        if case["done"]:
            break
    assert case["verdict"] == "STOP" and case["headline"] == i18n.HEADLINE["STOP"]["te"]

    status, letter, kind = http(f"{base_url}/api/case/{started['id']}/packet/reply-letter.txt")
    assert status == 200 and "text/plain" in kind and "fraud" in letter

    status, answer, _ = http(base_url + "/api/ask", {"case_id": started["id"], "question": "Is it real?"})
    assert status == 200 and i18n.HEADLINE["STOP"]["te"] in answer["answer"]


def test_server_rejects_bad_requests(base_url: str) -> None:
    assert http(base_url + "/api/case", {"language": "en"})[0] == 400
    assert http(base_url + "/api/case", {"fixture_id": "../../secrets", "language": "en"})[0] == 400
    assert http(base_url + "/api/case", {"fixture_id": "01-electricity-bill", "language": "xx"})[0] == 400
    assert http(base_url + "/api/case/000000000000")[0] == 404
    assert http(base_url + "/api/case/000000000000/packet/..%2f..%2fx")[0] == 404


def test_page_is_served_and_self_contained(base_url: str) -> None:
    status, page, kind = http(base_url + "/")
    assert status == 200 and "text/html" in kind
    assert "Kagaz" in page and "<link" not in page and "@import" not in page
    assert 'src="http' not in page and "min-height: 48px" in page
