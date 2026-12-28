"""Kagaz command line: serve the app, run one case, or check which Gemini capabilities respond."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from . import pipeline
from .config import KagazConfigError, load_config
from .gemini import Gemini, output_image


def _doctor() -> int:
    config = load_config()
    rows: list[tuple[str, str, str, str]] = []
    if config.offline_mode:
        for role, model in config.models.items():
            rows.append((role, model, "BLOCKED", "OFFLINE_MODE=1: not called"))
        rows.append(("agent", config.agent_id, "BLOCKED", "OFFLINE_MODE=1: not called"))
    else:
        gemini = Gemini(config)
        last = None
        for role in ("lite", "hydrogen", "helium", "neon", "carbon"):
            try:
                result = gemini.call(stage="doctor", role=role, input="Reply with the single word OK.", previous=last)
                last = result.interaction_id
                rows.append((role, config.models[role], "PASS", f"{result.step.latency_ms:.0f} ms, id {result.interaction_id}"))
            except Exception as error:  # noqa: BLE001
                rows.append((role, config.models[role], "FAIL", f"{type(error).__name__}: {str(error)[:90]}"))
        try:
            result = gemini.call(stage="doctor", role="image", input="A plain green tick on white.", response_modalities=["image"])
            ok = output_image(result.raw) is not None
            rows.append(("image", config.models["image"], "PASS" if ok else "FAIL", "image returned" if ok else "no image in reply"))
        except Exception as error:  # noqa: BLE001
            rows.append(("image", config.models["image"], "FAIL", f"{type(error).__name__}: {str(error)[:90]}"))
        if config.use_agent:
            try:
                result = gemini.run_agent(stage="doctor", task="Create hello.txt containing OK and report the file list.")
                rows.append(("agent", config.agent_id, "PASS", f"id {result.interaction_id}"))
            except Exception as error:  # noqa: BLE001
                rows.append(("agent", config.agent_id, "FAIL", f"{type(error).__name__}: {str(error)[:90]}"))
        else:
            rows.append(("agent", config.agent_id, "BLOCKED", "set KAGAZ_USE_AGENT=1 to try the managed agent"))
    for name, model in (("live", config.live_model), ("live-translate", config.live_translate_model)):
        if not model:
            rows.append((name, "(not set)", "BLOCKED", f"set MODEL_{name.upper().replace('-', '_')}"))
        else:
            rows.append((name, model, "UNVERIFIED", "configured; test it from the browser's Talk button"))
    width = max(len(r[1]) for r in rows)
    for role, model, status, note in rows:
        print(f"{role:<15} {model:<{width}}  {status:<10} {note}")
    return 1 if any(r[2] == "FAIL" for r in rows) else 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="kagaz", description="Kagaz: understand any official letter")
    sub = parser.add_subparsers(dest="command", required=True)
    serve_p = sub.add_parser("serve", help="Run the local web app")
    serve_p.add_argument("--host", default="127.0.0.1")
    serve_p.add_argument("--port", type=int, default=8787)
    run_p = sub.add_parser("run", help="Check one sample letter and write the case as JSON")
    run_p.add_argument("--fixture", required=True)
    run_p.add_argument("--lang", default="en", choices=["en", "hi", "te"])
    run_p.add_argument("--out", type=Path, required=True)
    sub.add_parser("doctor", help="Report which Gemini capabilities respond with the current settings")
    args = parser.parse_args(argv)

    try:
        config = load_config()
    except KagazConfigError as error:
        print(f"BLOCKED: {error}", file=sys.stderr)
        return 2
    if args.command == "serve":
        from .server import serve

        serve(config, args.host, args.port)
        return 0
    if args.command == "run":
        from datetime import date

        try:
            letter = pipeline.load_fixture(args.fixture, date.today())
        except ValueError as error:
            print(f"BLOCKED: {error}", file=sys.stderr)
            return 2
        case = pipeline.run_case(letter, args.lang, config)
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(case.model_dump_json(indent=2), encoding="utf-8")
        print(f"{case.verdict}: {case.title} -> {args.out}")
        return 0
    return _doctor()


if __name__ == "__main__":
    sys.exit(main())
