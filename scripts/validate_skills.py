"""Step 1: Manifest, schema, and basic secret scan."""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MANIFEST_PATH = ROOT / ".agents" / "skills" / "manifest.json"
REQUIRED_KEYS = {"schema_version", "scope", "sources"}
SECRET_PATTERNS = [
    re.compile(r"gh[pousr]_[A-Za-z0-9_]{20,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"-----BEGIN (?:RSA |EC )?PRIVATE KEY-----"),
    re.compile(r"AIza[0-9A-Za-z\-_]{35}"),
]
SKIP_DIRS = {".git", "__pycache__"}


def validate_manifest() -> list[str]:
    errors: list[str] = []
    if not MANIFEST_PATH.exists():
        return [f"Missing manifest: {MANIFEST_PATH}"]
    try:
        data = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return [f"Invalid JSON in manifest: {exc}"]

    missing = REQUIRED_KEYS - set(data.keys())
    if missing:
        errors.append(f"Manifest missing keys: {sorted(missing)}")
    if data.get("scope") != ".agents/skills":
        errors.append(f"Manifest scope must be '.agents/skills', got {data.get('scope')!r}")
    for src in data.get("sources", []):
        if not src.get("sha") or len(src["sha"]) != 40:
            errors.append(f"Source {src.get('name')} missing 40-char SHA")
        if src.get("mode") == "sandbox-eval-only" and src.get("installed") is True:
            errors.append(f"Sandbox source {src.get('name')} must not be installed by default")
    return errors


def scan_secrets() -> list[str]:
    findings: list[str] = []
    for path in ROOT.rglob("*"):
        if any(part in SKIP_DIRS for part in path.parts) or not path.is_file():
            continue
        if path.name == ".env":
            findings.append(f"Forbidden committed .env file present: {path.relative_to(ROOT)}")
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue
        for pat in SECRET_PATTERNS:
            if pat.search(text):
                findings.append(f"Potential secret match ({pat.pattern}) in {path.relative_to(ROOT)}")
    return findings


def main() -> int:
    errors = validate_manifest() + scan_secrets()
    if errors:
        for err in errors:
            print(f"FAIL: {err}")
        return 1
    print("PASS: manifest schema valid, scope='.agents/skills', 0 secret findings.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
