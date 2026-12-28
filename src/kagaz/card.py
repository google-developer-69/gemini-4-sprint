"""Picture step card as SVG: one pictogram and one short line per step.

Always built locally so every case has a card. In live mode the image model may add a richer
version, but this one is the dependable copy.
"""

from __future__ import annotations

from html import escape

from . import i18n
from .models import Case

COLOR = {"GO": "#1f7a4d", "CHECK": "#b26a00", "STOP": "#b3261e"}
INK = "#1d1b16"
NO = '<line x1="-30" y1="30" x2="30" y2="-30" stroke="#b3261e" stroke-width="9" stroke-linecap="round"/>'
ICONS = {
    "nopay": '<circle r="26" fill="none" stroke="{ink}" stroke-width="5"/><text y="11" text-anchor="middle" font-size="30" font-weight="700" fill="{ink}">₹</text>' + NO,
    "nosecret": '<rect x="-30" y="-16" width="60" height="32" rx="6" fill="none" stroke="{ink}" stroke-width="5"/><text y="8" text-anchor="middle" font-size="20" font-weight="700" fill="{ink}">****</text>' + NO,
    "call": '<rect x="-19" y="-31" width="38" height="62" rx="8" fill="none" stroke="{ink}" stroke-width="5"/><circle cy="20" r="4" fill="{ink}"/><line x1="-8" y1="-21" x2="8" y2="-21" stroke="{ink}" stroke-width="4" stroke-linecap="round"/>',
    "report": '<path d="M0 -32 L26 -20 V4 C26 20 14 30 0 34 C-14 30 -26 20 -26 4 V-20 Z" fill="none" stroke="{ink}" stroke-width="5" stroke-linejoin="round"/><text y="12" text-anchor="middle" font-size="26" font-weight="700" fill="{ink}">!</text>',
    "visit": '<path d="M-32 -8 L0 -32 L32 -8 Z" fill="none" stroke="{ink}" stroke-width="5" stroke-linejoin="round"/><line x1="-20" y1="-4" x2="-20" y2="24" stroke="{ink}" stroke-width="5"/><line x1="0" y1="-4" x2="0" y2="24" stroke="{ink}" stroke-width="5"/><line x1="20" y1="-4" x2="20" y2="24" stroke="{ink}" stroke-width="5"/><line x1="-32" y1="28" x2="32" y2="28" stroke="{ink}" stroke-width="5" stroke-linecap="round"/>',
    "deadline": '<rect x="-28" y="-24" width="56" height="52" rx="6" fill="none" stroke="{ink}" stroke-width="5"/><line x1="-28" y1="-8" x2="28" y2="-8" stroke="{ink}" stroke-width="5"/><line x1="-14" y1="-32" x2="-14" y2="-18" stroke="{ink}" stroke-width="5" stroke-linecap="round"/><line x1="14" y1="-32" x2="14" y2="-18" stroke="{ink}" stroke-width="5" stroke-linecap="round"/><circle cx="8" cy="12" r="6" fill="{ink}"/>',
    "pay": '<circle r="26" fill="none" stroke="{ink}" stroke-width="5"/><path d="M-12 1 L-3 11 L14 -9" fill="none" stroke="#1f7a4d" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>',
    "receipt": '<path d="M-22 -32 H22 V30 L11 22 L0 30 L-11 22 L-22 30 Z" fill="none" stroke="{ink}" stroke-width="5" stroke-linejoin="round"/><line x1="-11" y1="-16" x2="11" y2="-16" stroke="{ink}" stroke-width="4"/><line x1="-11" y1="-3" x2="11" y2="-3" stroke="{ink}" stroke-width="4"/>',
    "ask": '<path d="M-30 -24 H30 V14 H-6 L-20 28 V14 H-30 Z" fill="none" stroke="{ink}" stroke-width="5" stroke-linejoin="round"/><text y="5" text-anchor="middle" font-size="26" font-weight="700" fill="{ink}">?</text>',
}


def wrap(text: str, width: int) -> list[str]:
    lines: list[str] = []
    current = ""
    for word in text.split():
        if current and len(current) + 1 + len(word) > width:
            lines.append(current)
            current = word
        else:
            current = f"{current} {word}".strip()
    if current:
        lines.append(current)
    return lines


def build(case: Case) -> str:
    color = COLOR[case.verdict]
    width_chars = 34 if case.language == "en" else 28
    rows: list[str] = []
    y = 170
    for number, step in enumerate(case.next_steps, 1):
        lines = wrap(step.text, width_chars)[:4]
        height = max(120, 44 + 34 * len(lines))
        icon = ICONS.get(step.icon, ICONS["ask"]).format(ink=INK)
        text = "".join(
            f'<text x="170" y="{y + 46 + 34 * i}" font-size="25" fill="{INK}">{escape(line)}</text>'
            for i, line in enumerate(lines)
        )
        rows.append(
            f'<rect x="32" y="{y}" width="656" height="{height}" rx="14" fill="#fffdf8" stroke="#d9d0bd" stroke-width="2"/>'
            f'<circle cx="60" cy="{y + 28}" r="17" fill="{color}"/>'
            f'<text x="60" y="{y + 36}" text-anchor="middle" font-size="21" font-weight="700" fill="#fff">{number}</text>'
            f'<g transform="translate(112 {y + height / 2 + 8:.0f})">{icon}</g>{text}'
        )
        y += height + 16
    total = y + 64
    title = escape(i18n.pick(i18n.CARD_TITLE[case.verdict], case.language))
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 {total}" width="720" height="{total}" '
        f'font-family="\'Nirmala UI\', \'Noto Sans Telugu\', \'Noto Sans Devanagari\', system-ui, sans-serif" role="img" '
        f'aria-label="{title}">'
        f'<rect width="720" height="{total}" fill="#f6f1e7"/>'
        f'<rect width="720" height="136" fill="{color}"/>'
        f'<text x="36" y="58" font-size="22" font-weight="700" fill="#fff" opacity="0.9">KAGAZ · {case.verdict}</text>'
        f'<text x="36" y="104" font-size="36" font-weight="700" fill="#fff">{title}</text>'
        + "".join(rows) +
        f'<text x="36" y="{total - 26}" font-size="17" fill="#6b6455">Kagaz explains letters. Not legal or financial advice.</text>'
        "</svg>"
    )
