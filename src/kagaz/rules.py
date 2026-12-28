"""Deterministic rules: dates, sums, red flags and the final verdict.

Models read and explain the letter. These rules, not a model, decide GO / CHECK / STOP, so the
call is reproducible and a model cannot talk the app into "safe".
"""

from __future__ import annotations

import re
from datetime import date

from . import i18n
from .models import ClaimCheck, Facts, Flag, NextStep, Verdict

FREE_EMAIL = re.compile(r"[\w.+-]+@(?:gmail|yahoo|outlook|hotmail|rediffmail|proton|protonmail|ymail)\.[a-z.]+", re.I)
SHORT_LINK = re.compile(r"\b(?:bit\.ly|tinyurl\.com|t\.co|cutt\.ly|rb\.gy|is\.gd|goo\.gl|shorturl\.at|tiny\.cc)/\S+", re.I)
SECRET_ASK = re.compile(r"\b(?:share|send|tell|provide|enter|confirm|reply with|give)\b[^.\n]{0,60}\b(?:otp|one[- ]time password|pin\b|cvv|password|passcode)", re.I)
REMOTE_APP = re.compile(r"\b(?:anydesk|teamviewer|quicksupport|\.apk\b|install (?:the |this |our )?(?:app|application)|download (?:the |this |our )?(?:app|application))", re.I)
UPI_ID = re.compile(r"\b[\w.\-]{2,}@(?:ok\w+|ybl|ibl|axl|upi|paytm|apl|oksbi|okaxis|okhdfcbank|okicici)\b", re.I)
PERSONAL_PAY = re.compile(r"\b(?:gift card|google play card|itunes card|bitcoin|usdt|crypto|wallet transfer)\b", re.I)
PRESSURE = re.compile(r"\b(?:within\s+\d+\s*(?:hours?|hrs?|minutes?|mins?)|immediately or|arrest(?:ed)?|warrant|will be blocked|will be suspended today|disconnected tonight)\b", re.I)

OFFICIAL_CLAIMS = {"bank", "lender", "government", "court", "utility", "tax"}
PERSONAL_CHANNELS = {"personal_upi", "wallet", "gift_card", "crypto"}
OFFICIAL_CHANNELS = {"official_portal", "official_counter", "bank_branch"}
SECRET_KINDS = {"otp", "pin", "cvv", "password"}


def parse_date(value: str | None) -> date | None:
    if not value:
        return None
    try:
        return date.fromisoformat(value[:10])
    except ValueError:
        return None


def days_left(deadline: str | None, today: date) -> int | None:
    parsed = parse_date(deadline)
    return None if parsed is None else (parsed - today).days


def total_of(facts: Facts) -> float | None:
    if facts.stated_total is not None:
        return facts.stated_total
    if facts.amounts:
        return round(sum(m.amount for m in facts.amounts), 2)
    return None


def check_total(facts: Facts) -> ClaimCheck:
    """Add the line items in Python and compare with the total the letter demands."""
    if not facts.amounts or facts.stated_total is None:
        return ClaimCheck(
            claim="amounts", status="UNVERIFIED", checked_by="python",
            evidence="The letter does not list both line items and a total, so there is nothing to add up.",
        )
    summed = round(sum(m.amount for m in facts.amounts), 2)
    parts = " + ".join(f"{m.amount:,.2f}" for m in facts.amounts)
    if abs(summed - facts.stated_total) < 0.005:
        return ClaimCheck(
            claim="amounts", status="SUPPORTED", checked_by="python",
            evidence=f"{parts} = {summed:,.2f}, which matches the total demanded.",
        )
    return ClaimCheck(
        claim="amounts", status="CONTRADICTED", checked_by="python",
        evidence=(
            f"{parts} = {summed:,.2f}, but the letter demands {facts.stated_total:,.2f} "
            f"(difference {facts.stated_total - summed:+,.2f})."
        ),
    )


def scan_text(text: str) -> dict[str, list[str]]:
    """Independent keyword scan of the raw letter, so flags do not rest on model extraction alone."""
    return {
        "free_email": FREE_EMAIL.findall(text),
        "short_link": SHORT_LINK.findall(text),
        "secret": SECRET_ASK.findall(text),
        "remote_app": REMOTE_APP.findall(text),
        "upi": UPI_ID.findall(text),
        "personal_pay": PERSONAL_PAY.findall(text),
        "pressure": PRESSURE.findall(text),
    }


def red_flags(facts: Facts, text: str, checks: list[ClaimCheck], today: date, language: str) -> list[Flag]:
    found = scan_text(text or "")
    contacts = " ".join(facts.contacts)
    flags: list[Flag] = []

    def add(code: str, severity: str) -> None:
        if not any(f.code == code for f in flags):
            flags.append(Flag(code=code, severity=severity, text=i18n.pick(i18n.FLAG[code], language)))

    if SECRET_KINDS & {a.lower() for a in facts.asks_for} or found["secret"]:
        add("secret_code", "high")
    if "remote_app" in {a.lower() for a in facts.asks_for} or found["remote_app"]:
        add("remote_app", "high")
    channels = {c.lower() for c in facts.payment_channels}
    # A UPI handle on its own is not proof: real billers print them too. It only counts when the
    # letter offers no official way to pay.
    upi_only = bool(found["upi"]) and not (channels & OFFICIAL_CHANNELS)
    if PERSONAL_CHANNELS & channels or upi_only or found["personal_pay"]:
        add("personal_payment", "high")
    if facts.sender_claims_to_be.lower() in OFFICIAL_CLAIMS and (found["free_email"] or FREE_EMAIL.search(contacts)):
        add("free_email", "high")
    if found["short_link"] or SHORT_LINK.search(contacts):
        add("short_link", "medium")
    if found["pressure"] or facts.threats:
        add("pressure", "medium")

    by_claim = {c.claim: c for c in checks}
    if by_claim.get("amounts") and by_claim["amounts"].status == "CONTRADICTED":
        add("total_mismatch", "medium")
    remaining = days_left(facts.deadline, today)
    if remaining is not None and remaining < 0:
        add("deadline_passed", "medium")
    sender = by_claim.get("sender")
    if sender is None or sender.status == "UNVERIFIED":
        add("sender_unverified", "medium")
    elif sender.status == "CONTRADICTED":
        add("sender_contradicted", "high")
    second = by_claim.get("second_opinion")
    if second is not None and second.status == "CONTRADICTED":
        add("second_opinion", "medium")
    return flags


def decide(flags: list[Flag], checks: list[ClaimCheck]) -> Verdict:
    """STOP on any high-severity flag; CHECK on any doubt; GO only when the sender is supported."""
    if any(f.severity == "high" for f in flags):
        return "STOP"
    if any(f.severity == "medium" for f in flags):
        return "CHECK"
    sender = next((c for c in checks if c.claim == "sender"), None)
    if sender is None or sender.status != "SUPPORTED":
        return "CHECK"
    return "GO"


def explain(facts: Facts, today: date, language: str) -> list[str]:
    """Plain sentences built from the facts. Used offline and as the fallback when a model fails."""
    doc = i18n.pick(i18n.DOC_TYPE.get(facts.doc_type, i18n.DOC_TYPE["other"]), language)
    lines: list[str] = []
    if facts.sender_name:
        lines.append(i18n.pick(i18n.SENTENCE["what"], language).format(doc_type=doc, sender=facts.sender_name))
    else:
        lines.append(i18n.pick(i18n.SENTENCE["what_unknown"], language).format(doc_type=doc))
    total = total_of(facts)
    if total is not None:
        currency = facts.amounts[0].currency if facts.amounts else "INR"
        lines.append(i18n.pick(i18n.SENTENCE["amount"], language).format(amount=i18n.money(total, currency)))
    remaining = days_left(facts.deadline, today)
    parsed = parse_date(facts.deadline)
    if parsed is None or remaining is None:
        lines.append(i18n.pick(i18n.SENTENCE["deadline_none"], language))
    elif remaining < 0:
        lines.append(i18n.pick(i18n.SENTENCE["deadline_passed"], language).format(date=i18n.show_date(parsed)))
    elif remaining == 0:
        lines.append(i18n.pick(i18n.SENTENCE["deadline_today"], language).format(date=i18n.show_date(parsed)))
    else:
        lines.append(i18n.pick(i18n.SENTENCE["deadline"], language).format(date=i18n.show_date(parsed), n=remaining))
    return lines


def next_steps(verdict: Verdict, language: str) -> list[NextStep]:
    return [NextStep(icon=icon, text=i18n.pick(texts, language)) for icon, texts in i18n.STEPS[verdict]]
