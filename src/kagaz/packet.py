"""Reply packet built locally and deterministically: a draft letter, a checklist and a calendar file."""

from __future__ import annotations

from datetime import date, timedelta

from . import i18n
from .models import Case
from .rules import parse_date


def _ics(case: Case, deadline: date) -> str:
    stamp = case.created.replace("-", "").replace(":", "").split(".")[0].replace("+0000", "") + "Z"
    summary = f"Kagaz: deadline for {case.facts.sender_name or 'letter'} ({case.verdict})"
    lines = [
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Kagaz//EN", "BEGIN:VEVENT",
        f"UID:{case.id}@kagaz.local", f"DTSTAMP:{stamp}",
        f"DTSTART;VALUE=DATE:{deadline:%Y%m%d}",
        f"DTEND;VALUE=DATE:{deadline + timedelta(days=1):%Y%m%d}",
        f"SUMMARY:{summary}",
        f"DESCRIPTION:{case.headline}",
        "BEGIN:VALARM", "TRIGGER:-P2D", "ACTION:DISPLAY", "DESCRIPTION:Letter deadline in 2 days", "END:VALARM",
        "END:VEVENT", "END:VCALENDAR",
    ]
    return "\r\n".join(lines) + "\r\n"


def _letter(case: Case, today: date) -> str:
    facts = case.facts
    ref = facts.reference or "[reference number]"
    to = facts.sender_name or "[organisation name]"
    head = f"Date: {i18n.show_date(today)}\n\nTo,\nThe Manager / Officer in charge\n{to}\n\nSubject: "
    sign = "\n\nYours faithfully,\n[Your name]\n[Your address and phone number]\n"
    if case.verdict == "STOP":
        return (
            head + f"Complaint about a suspected fraudulent notice using your name (Ref: {ref})\n\n"
            "Sir / Madam,\n\nI received a notice that claims to be from your organisation. It shows "
            "signs of fraud:\n" + "".join(f"  - {f.text}\n" for f in case.flags if f.severity != "info") +
            "\nI have not paid anything and have not shared any code or password. Please confirm in "
            "writing whether this notice was issued by you. If it was not, please record this as a "
            "fraud attempt against my account. A copy of the notice is attached." + sign
        )
    if case.verdict == "CHECK":
        return (
            head + f"Request to confirm a notice before I act on it (Ref: {ref})\n\n"
            "Sir / Madam,\n\nI received the notice above. Before I act on it, please confirm in writing:\n"
            "  1. That it was issued by your office.\n"
            "  2. The exact amount due, with each charge listed.\n"
            "  3. The last date for payment or reply.\n\n"
            "Points I could not confirm myself:\n" +
            "".join(f"  - {f.text}\n" for f in case.flags if f.severity != "info") +
            "\nPlease treat this letter as my reply within the time allowed." + sign
        )
    return (
        head + f"Acknowledgement of your notice (Ref: {ref})\n\n"
        "Sir / Madam,\n\nI have received the notice above and will act on it before the last date. "
        "Please send me a receipt once payment is recorded. If paying in instalments is possible, "
        "please tell me the terms in writing." + sign
    )


def build(case: Case, today: date) -> dict[str, str]:
    """Files for the person to take with them. English letter, checklist in their language."""
    title = i18n.pick(i18n.CARD_TITLE[case.verdict], case.language)
    checklist = [f"# {title}", "", case.headline, ""]
    checklist += [f"{n}. {step.text}" for n, step in enumerate(case.next_steps, 1)]
    checklist += ["", "---", case.disclaimer, ""]
    files = {
        "reply-letter.txt": _letter(case, today),
        "checklist.md": "\n".join(checklist),
    }
    deadline = parse_date(case.facts.deadline)
    if deadline is not None and deadline >= today and case.verdict != "STOP":
        files["deadline.ics"] = _ics(case, deadline)
    return files
