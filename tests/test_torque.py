"""Unit tests for torque conversions, tolerances, GO/CHECK/STOP rules, and offline E2E."""

from __future__ import annotations

import os
from pathlib import Path

from checker.cli import build_clearance_report
from checker.torque import check_torque_tolerance, ft_lbs_to_nm, nm_to_ft_lbs

ROOT = Path(__file__).resolve().parent.parent
FLEET = ROOT / "fixtures" / "fleet_sample.csv"
MANUAL = ROOT / "fixtures" / "manual_excerpt.txt"


def test_nm_ft_lbs_round_trip() -> None:
    assert abs(nm_to_ft_lbs(1.0) - 0.737562149) < 1e-6
    assert abs(ft_lbs_to_nm(nm_to_ft_lbs(80.0)) - 80.0) < 1e-3


def test_tolerance_checker() -> None:
    ok, delta, lo, hi = check_torque_tolerance(80.0, 80.0, 5.0)
    assert ok is True
    assert delta == 0.0
    assert lo == 76.0
    assert hi == 84.0

    ok_out, _, _, _ = check_torque_tolerance(90.0, 80.0, 5.0)
    assert ok_out is False


def test_offline_go_check_stop_verdicts() -> None:
    os.environ["OFFLINE_MODE"] = "1"

    go_report = build_clearance_report(FLEET, MANUAL, "VIN-GO-01", 80.0)
    assert go_report.verdict == "GO"
    assert go_report.token_receipt.interaction_id == "offline-deterministic"

    check_report = build_clearance_report(FLEET, MANUAL, "VIN-CHECK-01", 110.0)
    assert check_report.verdict == "CHECK"
    assert any("TSB-2025-088" in r for r in check_report.reasons)

    stop_report = build_clearance_report(FLEET, MANUAL, "VIN-STOP-01", 80.0)
    assert stop_report.verdict == "STOP"
    assert any("RCL-2026-0412" in r for r in stop_report.open_recalls)
