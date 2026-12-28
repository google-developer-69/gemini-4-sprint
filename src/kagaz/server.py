"""Local web server: static page, JSON API, and (in live mode) the voice WebSocket on port + 1."""

from __future__ import annotations

import json
import re
import threading
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from . import i18n, live, pipeline
from .config import ROOT, KagazConfig
from .gemini import Gemini
from .models import Case

WEB_ROOT = ROOT / "web" / "kagaz"
MAX_BODY = 14 * 1024 * 1024
MAX_CASES = 200
MIME = {"image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"}


class Store:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._cases: dict[str, Case] = {}

    def put(self, case: Case) -> None:
        with self._lock:
            self._cases[case.id] = case.model_copy(deep=True)
            while len(self._cases) > MAX_CASES:
                self._cases.pop(next(iter(self._cases)))

    def get(self, case_id: str) -> Case | None:
        with self._lock:
            case = self._cases.get(case_id)
            return case.model_copy(deep=True) if case else None


def public_config(config: KagazConfig, voice_port: int) -> dict[str, Any]:
    today = date.today()
    return {
        "offline_mode": config.offline_mode,
        "models": config.models,
        "agent": config.agent_id if config.use_agent else "",
        "voice": {
            "talk": config.live_voice_ready, "translate": config.live_translate_ready,
            "port": voice_port,
            "blocked": "" if config.live_voice_ready else (
                "BLOCKED: needs OFFLINE_MODE=0, GEMINI_API_KEY and MODEL_LIVE" if not config.live_voice_ready else ""),
        },
        "languages": i18n.LANGUAGES,
        "fixtures": [
            {"id": f["id"], "title": f["title"], "text": pipeline.load_fixture(f["id"], today).text}
            for f in pipeline.list_fixtures()
        ],
    }


def make_handler(config: KagazConfig, store: Store, voice_port: int, gemini: Gemini | None = None):
    shared = gemini or Gemini(config)

    class Handler(BaseHTTPRequestHandler):
        server_version = "Kagaz/0.1"

        def log_message(self, *_args: Any) -> None:  # keep the console quiet
            return

        def _send(self, status: int, body: bytes, content_type: str, extra: dict[str, str] | None = None) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            for key, value in (extra or {}).items():
                self.send_header(key, value)
            self.end_headers()
            self.wfile.write(body)

        def _json(self, status: int, payload: Any) -> None:
            self._send(status, json.dumps(payload).encode("utf-8"), "application/json; charset=utf-8")

        def _body(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > MAX_BODY:
                raise ValueError("request body missing or too large")
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError("request body must be a JSON object")
            return data

        def do_GET(self) -> None:  # noqa: N802
            path = self.path.split("?", 1)[0]
            if path in ("/", "/index.html"):
                self._send(200, (WEB_ROOT / "index.html").read_bytes(), "text/html; charset=utf-8")
            elif path == "/api/config":
                self._json(200, public_config(config, voice_port))
            elif match := re.fullmatch(r"/api/case/([0-9a-f]{12})", path):
                case = store.get(match.group(1))
                self._json(200, case.model_dump(mode="json")) if case else self._json(404, {"error": "no such case"})
            elif match := re.fullmatch(r"/api/case/([0-9a-f]{12})/packet/([\w.\-]+)", path):
                case = store.get(match.group(1))
                name = match.group(2)
                if not case or name not in case.packet:
                    self._json(404, {"error": "no such file"})
                    return
                kind = "text/calendar" if name.endswith(".ics") else "text/plain"
                self._send(200, case.packet[name].encode("utf-8"), f"{kind}; charset=utf-8",
                           {"Content-Disposition": f'attachment; filename="{name}"'})
            else:
                self._json(404, {"error": "not found"})

        def do_POST(self) -> None:  # noqa: N802
            path = self.path.split("?", 1)[0]
            try:
                body = self._body()
                if path == "/api/case":
                    self._json(202, {"id": self._start_case(body)})
                elif path == "/api/ask":
                    case = store.get(str(body.get("case_id", "")))
                    question = str(body.get("question", "")).strip()
                    if not case or not question:
                        raise ValueError("case_id and question are required")
                    answer, case = pipeline.ask(case, question, config, shared)
                    store.put(case)
                    self._json(200, {"answer": answer, "steps": [s.model_dump() for s in case.steps]})
                else:
                    self._json(404, {"error": "not found"})
            except ValueError as error:
                self._json(400, {"error": str(error)})
            except Exception as error:  # noqa: BLE001
                self._json(502, {"error": f"{type(error).__name__}: {str(error)[:200]}"})

        def _start_case(self, body: dict[str, Any]) -> str:
            language = body.get("language", "en")
            if language not in i18n.LANGUAGES:
                raise ValueError("language must be one of " + ", ".join(i18n.LANGUAGES))
            today = date.today()
            if body.get("fixture_id"):
                letter = pipeline.load_fixture(str(body["fixture_id"]), today)
            elif body.get("image_b64"):
                mime = str(body.get("image_mime", "image/jpeg"))
                if mime not in MIME:
                    raise ValueError("unsupported image type")
                letter = pipeline.Letter(source="upload:image", image_b64=str(body["image_b64"]), image_mime=mime, title="Uploaded photo")
            elif str(body.get("text", "")).strip():
                letter = pipeline.Letter(source="upload:text", text=str(body["text"])[:60000], title="Pasted text")
            else:
                raise ValueError("send fixture_id, image_b64 or text")
            case = pipeline.new_case(letter, language)
            store.put(case)

            def work() -> None:
                try:
                    pipeline.run_case(letter, language, config, shared, today, store.put, case)
                except Exception as error:  # noqa: BLE001
                    case.markers.append(f"BLOCKED: the check stopped early ({type(error).__name__}: {str(error)[:160]}).")
                    case.done = True
                    store.put(case)

            threading.Thread(target=work, daemon=True).start()
            return case.id

    return Handler


def make_server(config: KagazConfig, host: str = "127.0.0.1", port: int = 8787,
                gemini: Gemini | None = None) -> ThreadingHTTPServer:
    server = ThreadingHTTPServer((host, port), make_handler(config, Store(), port + 1, gemini))
    server.daemon_threads = True
    return server


def serve(config: KagazConfig, host: str = "127.0.0.1", port: int = 8787) -> None:
    server = make_server(config, host, port)
    if config.live_voice_ready or config.live_translate_ready:
        threading.Thread(target=live.serve_forever, args=(config, host, port + 1), daemon=True).start()
        print(f"Voice bridge  ws://{host}:{port + 1}  (UNVERIFIED until run against a Live model)")
    mode = "OFFLINE_MODE (no Gemini calls)" if config.offline_mode else "LIVE"
    print(f"Kagaz  http://{host}:{port}  [{mode}]   Ctrl+C to stop")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
