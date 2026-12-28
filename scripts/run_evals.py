"""Step 3: Offline deterministic eval harness."""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from src.config import ConfigError, load_config  # noqa: E402


def run_eval_cases() -> tuple[int, int]:
    cases = [
        (
            "positive_dev_offline",
            {"APP_ENV": "dev", "EVAL_MODE": "offline", "SKILLS_DIR": ".agents/skills", "ALLOW_PROD_DEPLOY": "false"},
            True,
        ),
        (
            "positive_eval_offline",
            {"APP_ENV": "eval", "EVAL_MODE": "offline", "SKILLS_DIR": ".agents/skills", "ALLOW_PROD_DEPLOY": "false"},
            True,
        ),
        (
            "negative_missing_env",
            {},
            False,
        ),
        (
            "negative_prod_deploy_in_dev",
            {"APP_ENV": "dev", "EVAL_MODE": "offline", "SKILLS_DIR": ".agents/skills", "ALLOW_PROD_DEPLOY": "true"},
            False,
        ),
        (
            "negative_global_skills_dir",
            {"APP_ENV": "dev", "EVAL_MODE": "offline", "SKILLS_DIR": "~/.gemini/config/skills", "ALLOW_PROD_DEPLOY": "false"},
            False,
        ),
        (
            "negative_path_traversal",
            {"APP_ENV": "dev", "EVAL_MODE": "offline", "SKILLS_DIR": "../outside", "ALLOW_PROD_DEPLOY": "false"},
            False,
        ),
    ]

    passed = 0
    failed = 0
    for name, env, expect_ok in cases:
        try:
            load_config(env)
            ok = True
        except ConfigError:
            ok = False
        if ok == expect_ok:
            print(f"PASS: {name}")
            passed += 1
        else:
            print(f"FAIL: {name} (expected ok={expect_ok}, got ok={ok})")
            failed += 1
    return passed, failed


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--offline", action="store_true", help="Run offline deterministic suite")
    args = parser.parse_args()
    if not args.offline:
        print("FAIL: --offline is required (no network evals permitted)")
        return 1

    start = time.perf_counter()
    passed, failed = run_eval_cases()
    elapsed_ms = (time.perf_counter() - start) * 1000
    print(f"SUMMARY: passed={passed} failed={failed} elapsed_ms={elapsed_ms:.2f}")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
