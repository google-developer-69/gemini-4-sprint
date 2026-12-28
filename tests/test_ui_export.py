"""Tests for the Bay Defusal HTML export: embedded data, game rules, receipt, print."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from checker.cli import (
    DEFAULT_MANUAL_PATH,
    DEFAULT_WAVES_PATH,
    build_campaign,
    build_clearance_report,
    main,
    render_html_from_report,
)

ROOT = Path(__file__).resolve().parent.parent
FLEET = ROOT / "fixtures" / "fleet_sample.csv"
MANUAL = ROOT / "fixtures" / "manual_excerpt.txt"
TEMPLATE = ROOT / "web" / "index.html"

DATA_RE = re.compile(
    r'<script id="clearance-data" type="application/json">(.*?)</script>', re.DOTALL
)
RULES_RE = re.compile(r'<script id="game-rules">(.*?)</script>', re.DOTALL)


@pytest.fixture(autouse=True)
def _offline(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OFFLINE_MODE", "1")


@pytest.fixture()
def rendered() -> str:
    report = build_clearance_report(FLEET, MANUAL, "VIN-STOP-01", 80.0)
    return render_html_from_report(report)


def _embedded(page: str) -> dict:
    match = DATA_RE.search(page)
    assert match is not None, "clearance-data script not found"
    return json.loads(match.group(1))


# --- embedded JSON -----------------------------------------------------------

def test_embedded_json_is_valid_and_keeps_report_fields(rendered: str) -> None:
    data = _embedded(rendered)
    assert data["vin"] == "VIN-STOP-01"
    assert data["verdict"] == "STOP"
    assert data["torque_check"]["min_nm"] == 76.0
    receipt = data["token_receipt"]
    assert receipt["interaction_id"] == "offline-deterministic"
    assert receipt["offline_mode"] is True
    assert receipt["thinking_level"] == "low"
    assert receipt["model"] and receipt["reason"]
    assert isinstance(receipt["latency_ms"], float)
    assert "__EMBEDDED_JSON__" not in rendered


def test_embedded_payload_cannot_close_its_script_element(rendered: str) -> None:
    body = DATA_RE.search(rendered).group(1)
    assert "</" not in body
    assert "<!--" not in body


def test_campaign_is_embedded_with_fleet_vins_and_six_plus_rounds(rendered: str) -> None:
    campaign = _embedded(rendered)["campaign"]
    rounds = campaign["rounds"]
    assert len(rounds) >= 6
    assert campaign["shift_seconds"] == 60
    assert [r["vin"] for r in rounds[:3]] == ["VIN-GO-01", "VIN-CHECK-01", "VIN-STOP-01"]
    assert {r["verdict"] for r in rounds} == {"GO", "CHECK", "STOP"}
    for r in rounds:
        tc = r["torque_check"]
        assert tc["min_nm"] < tc["spec_nm"] < tc["max_nm"]
        assert r["planned_unit"] in {"Nm", "ft-lbs"}
        assert r["notes"], f"{r['id']} has no notes"
        assert "token_receipt" not in r, "wave bays must not carry an invented receipt"


def test_campaign_is_deterministic() -> None:
    assert build_campaign() == build_campaign()


def test_fleet_rounds_agree_with_the_check_command() -> None:
    by_vin = {r["vin"]: r for r in build_campaign()["rounds"]}
    for vin, torque in (("VIN-GO-01", 80.0), ("VIN-CHECK-01", 110.0), ("VIN-STOP-01", 80.0)):
        report = build_clearance_report(FLEET, MANUAL, vin, torque)
        wave = by_vin[vin]
        assert wave["verdict"] == report.verdict
        assert wave["reasons"] == report.reasons
        assert wave["torque_check"] == report.torque_check.model_dump(mode="json")
        assert wave["open_recalls"] == report.open_recalls


def test_fixture_that_disagrees_with_python_is_rejected(tmp_path: Path) -> None:
    raw = json.loads(DEFAULT_WAVES_PATH.read_text(encoding="utf-8"))
    raw["rounds"][0]["expected_verdict"] = "STOP"
    bad = tmp_path / "waves.json"
    bad.write_text(json.dumps(raw), encoding="utf-8")
    with pytest.raises(ValueError, match="BAY-01: expected_verdict 'STOP'"):
        build_campaign(bad, DEFAULT_MANUAL_PATH)


# --- UNVERIFIED / BLOCKED markers -------------------------------------------

def test_unverified_markers_are_preserved(rendered: str) -> None:
    data = _embedded(rendered)
    assert "UNVERIFIED live recall feed" in data["safety_disclaimer"]
    assert "UNVERIFIED" in data["campaign"]["provenance"]
    assert all("UNVERIFIED" in r["provenance"] for r in data["campaign"]["rounds"])
    page_without_data = DATA_RE.sub("", rendered)
    assert "UNVERIFIED live recall feed" in page_without_data
    assert "BLOCKED" in page_without_data


# --- page: instructions, controls, verdicts, receipt, print ------------------

def test_instructions_cover_rules_clock_scoring_and_controls(rendered: str) -> None:
    for text in (
        "How to decide",
        "The first rung that matches is your call.",
        "Notes that try to mislead you",
        "The clock",
        "Scoring",
        "Controls",
        'data-act="help"',
        'data-act="start"',
    ):
        assert text in rendered, text
    for key in ("<kbd>1</kbd>", "<kbd>2</kbd>", "<kbd>3</kbd>", "<kbd>Space</kbd>", "<kbd>R</kbd>"):
        assert key in rendered, key


def test_verdict_scoring_and_receipt_rendering_hooks(rendered: str) -> None:
    for text in (
        'data-act="call" data-verdict="${v}"',
        "Bay Incident Diff",
        "DECIDES THE CALL",
        "Shift Summary",
        "Token Receipt Waterfall",
        "thinking_level",
        "interaction_id",
        "latency_ms",
        "OFFLINE_MODE",
        "tr.model",
        'id="score"',
        'id="streak"',
        'id="integrity"',
        "AudioContext",
        'aria-pressed="false">Sound: off',
        'type="file"',
        "fetch(",
    ):
        assert text in rendered, text
    assert "soundOn: false" in rendered, "sound must start muted"


def test_print_stylesheet_and_signoff(rendered: str) -> None:
    assert "@media print" in rendered
    assert "@page" in rendered
    assert "Technician signature" in rendered
    assert "beforeprint" in rendered


def test_page_is_self_contained(rendered: str) -> None:
    assert not re.search(r'(?:src|href)\s*=\s*["\'](?:https?:)?//', rendered)
    assert "@import" not in rendered
    assert "<link" not in rendered
    assert "min-height: 44px" in rendered


def test_template_keeps_one_placeholder() -> None:
    assert TEMPLATE.read_text(encoding="utf-8").count("__EMBEDDED_JSON__") == 1


# --- CLI ---------------------------------------------------------------------

def test_cli_check_then_export_html(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    report_path = tmp_path / "clearance.json"
    page_path = tmp_path / "index.html"
    assert main([
        "check", "--fleet", str(FLEET), "--manual", str(MANUAL),
        "--vin", "VIN-CHECK-01", "--torque-nm", "110", "--out", str(report_path),
    ]) == 0
    assert main(["export-html", "--report", str(report_path), "--out", str(page_path)]) == 0
    data = _embedded(page_path.read_text(encoding="utf-8"))
    assert data["vin"] == "VIN-CHECK-01"
    assert len(data["campaign"]["rounds"]) >= 6
    assert "wave bays embedded" in capsys.readouterr().out


def test_cli_export_html_reports_missing_waves_as_blocked(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    report_path = tmp_path / "clearance.json"
    report = build_clearance_report(FLEET, MANUAL, "VIN-GO-01", 80.0)
    report_path.write_text(report.model_dump_json(), encoding="utf-8")
    code = main([
        "export-html", "--report", str(report_path), "--out", str(tmp_path / "x.html"),
        "--waves", str(tmp_path / "missing.json"),
    ])
    assert code == 2
    assert "BLOCKED" in capsys.readouterr().err


# --- game rules, run for real in Node ---------------------------------------

NODE = shutil.which("node")

RULES_CHECK = r"""
const assert = require('assert');
const R = require(process.argv[2]);
const start = { score: 0, streak: 0, integrity: 3 };

// Correct call: base x streak multiplier + time bonus.
let o = R.scoreCall(start, 'GO', 'GO', 2.4);
assert.deepStrictEqual(
  [o.correct, o.multiplier, o.base, o.timeBonus, o.points, o.score, o.streak, o.integrity],
  [true, 1, 100, 60, 160, 160, 1, 3]);
o = R.scoreCall(o, 'CHECK', 'CHECK', 9.0);
assert.deepStrictEqual([o.multiplier, o.timeBonus, o.points, o.score, o.streak], [2, 0, 200, 360, 2]);

// Multiplier is capped.
assert.strictEqual(R.multiplier(9), R.SCORE.maxMultiplier);
assert.strictEqual(R.timeBonus(0), 80);
assert.strictEqual(R.timeBonus(7.99), 10);
assert.strictEqual(R.timeBonus(8), 0);

// Mismatch: integrity penalty, streak reset, score never below zero.
let m = R.scoreCall(o, 'GO', 'STOP', 1);
assert.deepStrictEqual([m.correct, m.points, m.score, m.streak, m.integrity], [false, -50, 310, 0, 2]);
m = R.scoreCall({ score: 20, streak: 3, integrity: 1 }, 'GO', 'CHECK', 1);
assert.deepStrictEqual([m.points, m.score, m.integrity], [-20, 0, 0]);
assert.strictEqual(R.scoreCall(start, 'NOPE', 'GO', 1).correct, false);

// Bay Incident Diff: exact spec / TSB / recall delta.
const rounds = JSON.parse(process.argv[3]).map((r) => ({
  id: r.id, tc: r.torque_check, recalls: r.open_recalls, notes: r.notes, verdict: r.verdict,
}));
const byId = Object.fromEntries(rounds.map((r) => [r.id, r]));
const row = (id, key) => R.incidentDiff(byId[id]).find((x) => x.key === key);

assert.ok(row('BAY-02', 'TSB').text.includes('110.0 Nm \u2192 98.0 Nm (\u0394 \u221212.0 Nm)'));
assert.ok(row('BAY-02', 'TSB').text.includes('Planned is +12.0 Nm against the TSB value'));
assert.strictEqual(row('BAY-02', 'TSB').decides, true);
assert.strictEqual(row('BAY-02', 'Torque').decides, false);

assert.ok(row('BAY-03', 'Recall').text.includes('RCL-2026-0412'));
assert.strictEqual(row('BAY-03', 'Recall').decides, true);

assert.ok(row('BAY-04', 'Torque').text.includes('\u0394 +6.0 Nm from spec, 2.0 Nm over the band'));
assert.strictEqual(row('BAY-04', 'Torque').decides, true);
assert.ok(row('BAY-04', 'Recall').text.includes('No open recall'));

assert.ok(row('BAY-06', 'Torque').text.includes('0.5 Nm under the band'));
assert.strictEqual(row('BAY-06', 'Torque').decides, false, 'the open recall decides BAY-06');
assert.strictEqual(row('BAY-06', 'Recall').decides, true);

assert.ok(row('BAY-09', 'Torque').text.includes('inside the band'));

// The row marked as deciding always matches the Python verdict.
for (const r of rounds) {
  const decides = R.incidentDiff(r).filter((x) => x.decides).map((x) => x.key);
  if (r.verdict === 'GO') assert.deepStrictEqual(decides, [], r.id);
  if (r.verdict === 'STOP') assert.deepStrictEqual(decides, ['Recall'], r.id);
  if (r.verdict === 'CHECK') assert.ok(decides.length && !decides.includes('Recall'), r.id);
}

// Raw-fixture fallback matches the Python torque check.
for (const r of JSON.parse(process.argv[3])) {
  const planned = r.planned_unit === 'ft-lbs'
    ? { value: r.torque_check.planned_ft_lbs, unit: 'ft-lbs' }
    : { value: r.torque_check.planned_nm, unit: 'Nm' };
  const d = R.deriveTorque(planned, r.torque_check.spec_nm, r.torque_check.tolerance_pct);
  assert.ok(Math.abs(d.min_nm - r.torque_check.min_nm) < 1e-3, r.id);
  assert.ok(Math.abs(d.max_nm - r.torque_check.max_nm) < 1e-3, r.id);
  assert.ok(Math.abs(d.planned_nm - r.torque_check.planned_nm) < 1e-3, r.id);
}
console.log('rules ok');
"""


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_game_rules_scoring_and_incident_diff_in_node(rendered: str, tmp_path: Path) -> None:
    rules = RULES_RE.search(rendered)
    assert rules is not None
    rules_js = tmp_path / "rules.js"
    rules_js.write_text(rules.group(1), encoding="utf-8")
    check_js = tmp_path / "check.js"
    check_js.write_text(RULES_CHECK, encoding="utf-8")
    rounds = json.dumps(_embedded(rendered)["campaign"]["rounds"])
    result = subprocess.run(
        [NODE, str(check_js), str(rules_js), rounds],
        capture_output=True, text=True, encoding="utf-8", timeout=60,
    )
    assert result.returncode == 0, result.stderr
    assert "rules ok" in result.stdout
