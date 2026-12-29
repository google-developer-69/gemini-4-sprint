"""Start a local server for Tidebreak and open it in the browser.  Usage: python play.py [port]

Set GEMINI_API_KEY first to hear the Gemini radio operator; without it the game plays the same, minus the radio."""

from __future__ import annotations

import functools
import http.server
import socket
import sys
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent


from server import Handler  # the game's files plus the Gemini radio endpoint

Handler.quiet = True


def free_port(preferred: int) -> int:
    for port in (preferred, 0):
        with socket.socket() as probe:
            try:
                probe.bind(("127.0.0.1", port))
                return probe.getsockname()[1]
            except OSError:
                continue
    raise SystemExit("No free port found.")


def main() -> None:
    port = free_port(int(sys.argv[1]) if len(sys.argv) > 1 else 8790)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(Handler, directory=str(ROOT)))
    url = f"http://127.0.0.1:{port}/"
    print(f"Tidebreak is running at {url}   (Ctrl+C to stop)")
    if "--no-browser" not in sys.argv:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
