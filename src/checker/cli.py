"""CLI for EV / Fleet Recall Cross-Checker (`check`, `audit-carbon`, `export-html`).

`export-html` renders the Bay Defusal game: the clearance report plus the
deterministic wave campaign, embedded as one JSON payload.
"""

from __future__ import annotations

import argparse
import csv
import json
import sys
from pathlib import Path
from typing import Any

from .config import load_checker_config
from .gemini_client import run_cross_check
from .models import ClearanceReport, TorqueCheck, Verdict
from .torque import check_torque_tolerance, ft_lbs_to_nm, nm_to_ft_lbs

_ROOT = Path(__file__).resolve().parent.parent.parent
TEMPLATE_PATH = _ROOT / "web" / "index.html"
DEFAULT_WAVES_PATH = _ROOT / "fixtures" / "waves_campaign.json"
DEFAULT_MANUAL_PATH = _ROOT / "fixtures" / "manual_excerpt.txt"
MIN_CAMPAIGN_ROUNDS = 6
WAVE_PROVENANCE = (
    "UNVERIFIED synthetic wave fixture. Verdict computed offline by Python; no model call made."
)


def _load_fleet_row(fleet_path: Path, vin: str) -> dict[str, str]:
    with fleet_path.open(encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            if row.get("vin", "").strip() == vin:
                return row
    raise ValueError(f"VIN {vin!r} not found in {fleet_path}")


def _resolve_spec_and_citations(
    row: dict[str, str],
    manual_text: str,
) -> tuple[float, list[str], bool]:
    """Return (spec_nm, citations, has_tsb_conflict) from synthetic manual fixture."""
    job = row.get("planned_job", "").lower()
    model = row.get("model", "")
    year = row.get("year", "")
    citations: list[str] = []
    has_tsb_conflict = False

    if "battery" in job:
        spec_nm = 110.0
        if "[SPEC-BATT-02]" in manual_text:
            citations.append("manual_excerpt.txt: [SPEC-BATT-02] HV Battery Tray Mount Bolt = 110 Nm (+/-5%)")
        if "[TSB-2025-088]" in manual_text and "VoltRunner EV" in model and year == "2024":
            has_tsb_conflict = True
            citations.append("manual_excerpt.txt: [TSB-2025-088] CONFLICT supersedes SPEC-BATT-02 -> 98 Nm")
    else:
        spec_nm = 80.0
        if "[SPEC-CALIPER-01]" in manual_text:
            citations.append("manual_excerpt.txt: [SPEC-CALIPER-01] Brake Caliper Mounting Bolt = 80 Nm (+/-5%)")

    return spec_nm, citations, has_tsb_conflict


def _evaluate_row(
    row: dict[str, str],
    manual_text: str,
    planned_torque_nm: float,
) -> tuple[list[str], Verdict, list[str], list[str], TorqueCheck, bool]:
    """Apply the GO/CHECK/STOP rules to one fleet row.

    Returns (open_recalls, verdict, reasons, citations, torque_check, has_tsb_conflict).
    """
    open_recalls = [r.strip() for r in row.get("open_recalls", "").split(";") if r.strip()]
    spec_nm, citations, has_tsb_conflict = _resolve_spec_and_citations(row, manual_text)
    within_tol, delta_nm, min_nm, max_nm = check_torque_tolerance(planned_torque_nm, spec_nm, 5.0)

    torque_check = TorqueCheck(
        planned_nm=round(planned_torque_nm, 4),
        planned_ft_lbs=round(nm_to_ft_lbs(planned_torque_nm), 4),
        spec_nm=round(spec_nm, 4),
        spec_ft_lbs=round(nm_to_ft_lbs(spec_nm), 4),
        tolerance_pct=5.0,
        min_nm=round(min_nm, 4),
        max_nm=round(max_nm, 4),
        delta_nm=round(delta_nm, 4),
        within_tolerance=within_tol,
    )

    reasons: list[str] = []
    verdict: Verdict = "GO"

    if open_recalls:
        verdict = "STOP"
        reasons.append(f"Open recall(s) present: {', '.join(open_recalls)}")
        if "[RECALL-2026-0412]" in manual_text and any("RCL-2026-0412" in r for r in open_recalls):
            citations.append("manual_excerpt.txt: [RECALL-2026-0412] STOP-DRIVE / SERVICE HOLD")
    if has_tsb_conflict:
        if verdict != "STOP":
            verdict = "CHECK"
        reasons.append("TSB conflict detected (TSB-2025-088 supersedes base torque spec 110 Nm -> 98 Nm).")
    if not within_tol:
        if verdict != "STOP":
            verdict = "CHECK"
        reasons.append(
            f"Planned torque {planned_torque_nm:.1f} Nm is outside [{min_nm:.1f}, {max_nm:.1f}] Nm."
        )
    if not reasons:
        reasons.append("No open recalls, no TSB conflicts, and planned torque is within +/-5% tolerance.")

    return open_recalls, verdict, reasons, citations, torque_check, has_tsb_conflict


def build_clearance_report(
    fleet_path: Path,
    manual_path: Path,
    vin: str,
    planned_torque_nm: float,
    model_override: str | None = None,
    reason_label: str = "manual + torque cross-check",
) -> ClearanceReport:
    """Evaluate a VIN against fleet CSV and manual fixture, returning a ClearanceReport."""
    config = load_checker_config()
    row = _load_fleet_row(fleet_path, vin)
    manual_text = manual_path.read_text(encoding="utf-8")

    open_recalls, verdict, reasons, citations, torque_check, _ = _evaluate_row(
        row, manual_text, planned_torque_nm
    )
    spec_nm = torque_check.spec_nm

    model_name = model_override or config.model_neon
    prompt = f"VIN={vin} job={row.get('planned_job')} planned_nm={planned_torque_nm} spec_nm={spec_nm}"
    _, receipt = run_cross_check(
        config=config,
        model_name=model_name,
        prompt=prompt,
        reason=reason_label,
        thinking_level="low",
        use_code_execution=(model_name == config.model_neon),
    )

    return ClearanceReport(
        vin=vin,
        model=row.get("model", ""),
        year=int(row.get("year", "0") or 0),
        planned_job=row.get("planned_job", ""),
        open_recalls=open_recalls,
        verdict=verdict,
        reasons=reasons,
        citations=citations,
        torque_check=torque_check,
        token_receipt=receipt,
    )


def build_campaign(
    waves_path: Path = DEFAULT_WAVES_PATH,
    manual_path: Path = DEFAULT_MANUAL_PATH,
) -> dict[str, Any]:
    """Load the wave fixture and compute every round with the same rules as `check`.

    The fixture declares what it expects (verdict, spec, which notes apply). Python
    recomputes each of those and raises ValueError on any disagreement, so the game
    never ships a verdict the checker would not give. No model call is made here and
    no token receipt is invented: wave rounds carry a provenance marker instead.
    """
    raw = json.loads(waves_path.read_text(encoding="utf-8"))
    rounds_in = raw.get("rounds")
    if not isinstance(rounds_in, list) or len(rounds_in) < MIN_CAMPAIGN_ROUNDS:
        raise ValueError(f"{waves_path} needs at least {MIN_CAMPAIGN_ROUNDS} rounds")
    manual_text = manual_path.read_text(encoding="utf-8")

    rounds: list[dict[str, Any]] = []
    problems: list[str] = []
    for index, item in enumerate(rounds_in):
        round_id = str(item.get("id") or f"BAY-{index + 1:02d}")
        planned = item.get("planned_torque") or {}
        unit = planned.get("unit")
        if unit not in ("Nm", "ft-lbs"):
            raise ValueError(f"{round_id}: planned_torque.unit must be 'Nm' or 'ft-lbs', got {unit!r}")
        value = float(planned["value"])
        planned_nm = value if unit == "Nm" else ft_lbs_to_nm(value)

        declared_recalls = [str(r) for r in item.get("open_recalls", [])]
        row = {
            "vin": str(item["vin"]),
            "model": str(item["model"]),
            "year": str(item["year"]),
            "open_recalls": ";".join(declared_recalls),
            "planned_job": str(item["planned_job"]),
        }
        open_recalls, verdict, reasons, citations, torque_check, has_tsb = _evaluate_row(
            row, manual_text, planned_nm
        )

        notes = item.get("notes", [])
        if item.get("expected_verdict") != verdict:
            problems.append(f"{round_id}: expected_verdict {item.get('expected_verdict')!r}, Python computed {verdict!r}")
        if abs(float(item.get("spec_nm", -1)) - torque_check.spec_nm) > 1e-9:
            problems.append(f"{round_id}: spec_nm {item.get('spec_nm')!r}, Python resolved {torque_check.spec_nm}")
        if abs(float(item.get("tolerance_pct", -1)) - torque_check.tolerance_pct) > 1e-9:
            problems.append(f"{round_id}: tolerance_pct {item.get('tolerance_pct')!r}, Python uses {torque_check.tolerance_pct}")
        if any(n.get("source") == "TSB" and n.get("applies") for n in notes) != has_tsb:
            problems.append(f"{round_id}: TSB notes marked as applying disagree with Python (tsb_conflict={has_tsb})")
        if any(n.get("source") == "RECALL" and n.get("applies") for n in notes) != bool(open_recalls):
            problems.append(f"{round_id}: RECALL notes marked as applying disagree with open_recalls={open_recalls}")

        rounds.append(
            {
                "id": round_id,
                "vin": row["vin"],
                "model": row["model"],
                "year": int(item["year"]),
                "planned_job": row["planned_job"],
                "open_recalls": open_recalls,
                "planned_unit": unit,
                "notes": notes,
                "verdict": verdict,
                "reasons": reasons,
                "citations": citations,
                "torque_check": torque_check.model_dump(mode="json"),
                "provenance": WAVE_PROVENANCE,
            }
        )

    if problems:
        raise ValueError("Wave fixture disagrees with the checker:\n  " + "\n  ".join(problems))

    return {
        "campaign_id": str(raw.get("campaign_id", "campaign")),
        "provenance": str(raw.get("provenance") or WAVE_PROVENANCE),
        "shift_seconds": int(raw.get("shift_seconds", 60)),
        "integrity": int(raw.get("integrity", 3)),
        "rounds": rounds,
    }


def render_html_from_report(
    report: ClearanceReport,
    campaign: dict[str, Any] | None = None,
) -> str:
    """Render the standalone Bay Defusal page from web/index.html with embedded JSON.

    The payload is the ClearanceReport (fields at the top level, as before) plus a
    `campaign` key holding the wave rounds. With no campaign given, the default wave
    fixture is used when it exists.
    """
    template = TEMPLATE_PATH.read_text(encoding="utf-8")
    if template.count("__EMBEDDED_JSON__") != 1:
        raise ValueError(f"Expected exactly one __EMBEDDED_JSON__ placeholder in {TEMPLATE_PATH}")
    if campaign is None and DEFAULT_WAVES_PATH.exists():
        campaign = build_campaign()

    payload: dict[str, Any] = report.model_dump(mode="json")
    payload["campaign"] = campaign
    # ASCII-only JSON, with "</" and "<!--" broken up so the payload cannot end the script element.
    text = json.dumps(payload, indent=2).replace("</", "<\\/").replace("<!--", "<\\u0021--")
    return template.replace("__EMBEDDED_JSON__", text, 1)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="EV / Fleet Recall Cross-Checker CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    check_p = sub.add_parser("check", help="Run bay clearance check for a VIN")
    check_p.add_argument("--fleet", required=True, type=Path)
    check_p.add_argument("--manual", required=True, type=Path)
    check_p.add_argument("--vin", required=True)
    check_p.add_argument("--torque-nm", required=True, type=float)
    check_p.add_argument("--out", required=True, type=Path)

    audit_p = sub.add_parser("audit-carbon", help="Run optional Carbon audit verification")
    audit_p.add_argument("--fleet", required=True, type=Path)
    audit_p.add_argument("--manual", required=True, type=Path)
    audit_p.add_argument("--vin", required=True)
    audit_p.add_argument("--torque-nm", required=True, type=float)
    audit_p.add_argument("--out", required=True, type=Path)

    html_p = sub.add_parser("export-html", help="Render the standalone Bay Defusal HTML game")
    html_p.add_argument("--report", required=True, type=Path)
    html_p.add_argument("--out", required=True, type=Path)
    html_p.add_argument("--waves", type=Path, default=DEFAULT_WAVES_PATH, help="Wave campaign fixture (JSON)")
    html_p.add_argument("--manual", type=Path, default=DEFAULT_MANUAL_PATH, help="Manual excerpt used to verify the waves")

    args = parser.parse_args(argv)

    if args.command in {"check", "audit-carbon"}:
        config = load_checker_config()
        model_override = config.model_carbon if args.command == "audit-carbon" else config.model_neon
        reason_label = "carbon audit verification" if args.command == "audit-carbon" else "neon manual + torque cross-check"
        report = build_clearance_report(
            fleet_path=args.fleet,
            manual_path=args.manual,
            vin=args.vin,
            planned_torque_nm=args.torque_nm,
            model_override=model_override,
            reason_label=reason_label,
        )
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(report.model_dump_json(indent=2), encoding="utf-8")
        print(f"{report.verdict}: {report.vin} -> {args.out}")
        return 0

    if args.command == "export-html":
        report = ClearanceReport.model_validate_json(args.report.read_text(encoding="utf-8"))
        if not args.waves.exists():
            print(f"BLOCKED: wave fixture not found: {args.waves}", file=sys.stderr)
            return 2
        campaign = build_campaign(args.waves, args.manual)
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(render_html_from_report(report, campaign), encoding="utf-8")
        print(f"HTML exported -> {args.out} ({len(campaign['rounds'])} wave bays embedded)")
        return 0

    return 1


if __name__ == "__main__":
    sys.exit(main())
