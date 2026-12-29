"""Tidebreak web server: the game's files plus the Gemini radio operator.

  python server.py [port]

POST /api/radio returns a short line written by Gemini: a briefing before a run or a debrief
after one. The browser sends only numbers and fixed choices (never free text), and the API key
or cloud identity stays on the server.

Gemini access, first match wins:
  GEMINI_API_KEY set        -> Gemini API (generativelanguage.googleapis.com)
  running on Google Cloud   -> Vertex AI, as the service's own identity (no key anywhere)
  neither                   -> the endpoint answers 503 and the game simply shows no radio text

Environment: PORT, HOST, GEMINI_MODEL, GEMINI_API_KEY, GOOGLE_CLOUD_PROJECT, VERTEX_LOCATION.
Standard library only.
"""

from __future__ import annotations

import functools
import http.server
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MODEL = os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite").strip()
LOCATION = os.environ.get("VERTEX_LOCATION", "global").strip()
METADATA = "http://metadata.google.internal/computeMetadata/v1/"
TIMEOUT_S = 12
MAX_BODY = 2048
PER_IP_PER_MIN = 10
GLOBAL_PER_MIN = 60

DIFFICULTIES = ("easy", "normal", "hard", "nightmare")
OUTCOMES = ("extracted", "caught", "drowned", "left")

SYSTEM = (
    "You are the radio operator on the extraction boat in Tidebreak, a game where a lone runner "
    "grabs loot crates on a small island guarded by patrol sentries while the tide rises. Loot "
    "only counts once it is stashed on the boat. You are dry, warm and brief. Plain text only: "
    "no markdown, no emoji, no quotation marks, no lists. Use only the facts you are given and "
    "never invent numbers."
)


class RadioError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


def _num(data: dict, key: str, low: float, high: float) -> int:
    try:
        value = float(data.get(key, 0))
    except (TypeError, ValueError):
        value = 0.0
    if value != value:  # NaN
        value = 0.0
    return int(max(low, min(high, value)))


def _choice(data: dict, key: str, allowed: tuple[str, ...]) -> str:
    value = data.get(key)
    return value if isinstance(value, str) and value in allowed else allowed[0]


def clean(data: dict) -> dict:
    """Keep only known fields, as bounded numbers and fixed choices. Nothing free-form survives."""
    kind = _choice(data, "kind", ("briefing", "debrief"))
    out = {
        "kind": kind,
        "difficulty": _choice(data, "difficulty", DIFFICULTIES),
        "sentries": _num(data, "sentries", 0, 99),
        "clock": _num(data, "clock", 0, 3600),
        "crates": _num(data, "crates", 0, 999),
    }
    if kind == "briefing":
        out["seed"] = _num(data, "seed", 0, 2**31)
        out["ranged"] = bool(data.get("ranged"))
        out["respawns"] = bool(data.get("respawns"))
    else:
        out.update(
            outcome=_choice(data, "outcome", OUTCOMES),
            score=_num(data, "score", 0, 10**7),
            banked=_num(data, "banked", 0, 10**7),
            lost=_num(data, "lost", 0, 10**7),
            stashedCrates=_num(data, "stashedCrates", 0, 999),
            kills=_num(data, "kills", 0, 999),
            seconds=_num(data, "seconds", 0, 3600),
            health=_num(data, "health", 0, 100),
            best=bool(data.get("best")),
        )
    return out


def prompt_for(d: dict) -> str:
    if d["kind"] == "briefing":
        facts = (
            f"Difficulty {d['difficulty']}. {d['sentries']} sentries on patrol. "
            f"{d['crates']} loot crates. {d['clock']} seconds before the tide takes the island. "
            f"Sentries {'shoot back' if d['ranged'] else 'only strike up close'}. "
            f"Destroyed sentries {'are replaced' if d['respawns'] else 'stay down'}."
        )
        return (
            "Give the runner one radio line before they step off the boat: at most 20 words, "
            "one concrete piece of advice that fits these facts. " + facts
        )
    ending = {
        "extracted": "left the island on the boat",
        "caught": "was taken down by the sentries",
        "drowned": "was caught by the tide",
        "left": "ran out of time and missed the boat",
    }[d["outcome"]]
    facts = (
        f"Difficulty {d['difficulty']}. The runner {ending} after {d['seconds']} of {d['clock']} seconds. "
        f"Crates stashed on the boat: {d['stashedCrates']} of {d['crates']}. "
        f"Loot value that counted: {d['banked']}. Loot value carried but never stashed, so lost: {d['lost']}. "
        f"Sentries destroyed: {d['kills']} of {d['sentries']} on patrol. Health at the end: {d['health']} of 100. "
        f"Final score {d['score']}{', a new personal best' if d['best'] else ''}."
    )
    return (
        "Debrief the runner over the radio in two short sentences about how this run actually went, "
        "then a third sentence with one specific thing to do differently next time. At most 55 words "
        "in total. " + facts
    )


def _post_json(url: str, payload: dict, headers: dict) -> dict:
    request = urllib.request.Request(
        url, data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", **headers}, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", "replace")[:300]
        raise RadioError(502, f"Gemini answered {error.code}: {detail}") from None
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise RadioError(504, f"Gemini could not be reached: {error}") from None


def _metadata(path: str) -> str:
    request = urllib.request.Request(METADATA + path, headers={"Metadata-Flavor": "Google"})
    with urllib.request.urlopen(request, timeout=2) as response:
        return response.read().decode("utf-8")


class Gemini:
    """One place that knows how to reach the model. Chooses API key or cloud identity once."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._token = ""
        self._token_until = 0.0
        self._project = os.environ.get("GOOGLE_CLOUD_PROJECT", "").strip()
        self._on_cloud: bool | None = None
        self.api_key = os.environ.get("GEMINI_API_KEY", "").strip()

    def mode(self) -> str:
        if self.api_key:
            return "api-key"
        if self._on_cloud is None:
            try:
                if not self._project:
                    self._project = _metadata("project/project-id").strip()
                self._on_cloud = bool(self._project)
            except OSError:
                self._on_cloud = False
        return "vertex" if self._on_cloud else "off"

    def _access_token(self) -> str:
        with self._lock:
            if time.time() < self._token_until:
                return self._token
            try:
                reply = json.loads(_metadata("instance/service-accounts/default/token"))
            except (OSError, ValueError) as error:
                raise RadioError(503, f"no cloud identity: {error}") from None
            self._token = reply["access_token"]
            self._token_until = time.time() + max(60, int(reply.get("expires_in", 300)) - 120)
            return self._token

    def write(self, prompt: str, max_tokens: int) -> str:
        mode = self.mode()
        if mode == "off":
            raise RadioError(503, "Gemini is not configured on this server")
        body = {
            "systemInstruction": {"parts": [{"text": SYSTEM}]},
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {"maxOutputTokens": max_tokens, "temperature": 0.9},
        }
        if mode == "api-key":
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent"
            headers = {"x-goog-api-key": self.api_key}
        else:
            host = "aiplatform.googleapis.com" if LOCATION == "global" else f"{LOCATION}-aiplatform.googleapis.com"
            url = (f"https://{host}/v1/projects/{self._project}/locations/{LOCATION}"
                   f"/publishers/google/models/{MODEL}:generateContent")
            headers = {"Authorization": f"Bearer {self._access_token()}"}
        reply = _post_json(url, body, headers)
        try:
            parts = reply["candidates"][0]["content"]["parts"]
        except (KeyError, IndexError, TypeError):
            raise RadioError(502, "Gemini returned no text") from None
        text = " ".join(p.get("text", "") for p in parts if isinstance(p, dict) and not p.get("thought"))
        text = " ".join(text.replace("*", "").replace("`", "").split()).strip(' "')
        if not text:
            raise RadioError(502, "Gemini returned no text")
        return text[:600]


class Limiter:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._hits: dict[str, list[float]] = {}

    def allow(self, who: str) -> bool:
        now = time.time()
        with self._lock:
            if len(self._hits) > 5000:
                self._hits.clear()
            ok = True
            for key, limit in ((who, PER_IP_PER_MIN), ("*", GLOBAL_PER_MIN)):
                recent = [t for t in self._hits.get(key, []) if now - t < 60]
                self._hits[key] = recent
                if len(recent) >= limit:
                    ok = False
            if ok:
                self._hits[who].append(now)
                self._hits["*"].append(now)
            return ok


GEMINI = Gemini()
LIMITER = Limiter()
BRIEFINGS: dict[tuple, str] = {}


def radio(data: dict, who: str) -> dict:
    d = clean(data)
    key = None
    if d["kind"] == "briefing":
        key = (d["seed"], d["difficulty"], MODEL)
        if key in BRIEFINGS:
            return {"text": BRIEFINGS[key], "model": MODEL, "kind": d["kind"]}
    if not LIMITER.allow(who):
        raise RadioError(429, "the radio is busy, try again in a minute")
    text = GEMINI.write(prompt_for(d), 1024)
    if key is not None:
        if len(BRIEFINGS) > 500:
            BRIEFINGS.clear()
        BRIEFINGS[key] = text
    return {"text": text, "model": MODEL, "kind": d["kind"]}


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css"}
    server_version = "Tidebreak"
    quiet = False

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def log_message(self, fmt: str, *args: object) -> None:
        if not self.quiet:
            super().log_message(fmt, *args)

    def _json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _hidden(self) -> bool:
        path = self.path.split("?", 1)[0].split("#", 1)[0]
        return any(part.startswith(".") for part in path.split("/") if part)

    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        if path == "/api/radio":
            self._json(200, {"gemini": GEMINI.mode() != "off", "model": MODEL})
        elif self._hidden():
            self.send_error(404)
        else:
            super().do_GET()

    def do_HEAD(self) -> None:  # noqa: N802
        if self._hidden():
            self.send_error(404)
        else:
            super().do_HEAD()

    def do_POST(self) -> None:  # noqa: N802
        if self.path.split("?", 1)[0] != "/api/radio":
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = -1
        if not 0 < length <= MAX_BODY:
            self._json(400, {"error": "bad request size"})
            return
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
            if not isinstance(data, dict):
                raise ValueError("not an object")
        except (ValueError, UnicodeDecodeError):
            self._json(400, {"error": "body must be a JSON object"})
            return
        who = (self.headers.get("X-Forwarded-For", "").split(",")[0].strip() or self.client_address[0])
        try:
            self._json(200, radio(data, who))
        except RadioError as error:
            print(f"radio: {error}", file=sys.stderr, flush=True)
            self._json(error.status, {"error": "radio unavailable"})


def serve(host: str, port: int) -> http.server.ThreadingHTTPServer:
    return http.server.ThreadingHTTPServer((host, port), functools.partial(Handler, directory=str(ROOT)))


def main() -> None:
    args = [a for a in sys.argv[1:] if not a.startswith("-")]
    port = int(args[0]) if args else int(os.environ.get("PORT", "8790"))
    host = os.environ.get("HOST", "0.0.0.0" if os.environ.get("K_SERVICE") else "127.0.0.1")
    server = serve(host, port)
    print(f"Tidebreak on http://{host}:{port}/  (Gemini: {GEMINI.mode()}, model {MODEL})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
