"""Voice bridge: browser microphone <-> Gemini 4 Live / Live Translate over the Live API.

UNVERIFIED: written against the google-genai Live API (client.aio.live.connect) and not yet run
against a Gemini 4 Live model, because this workspace has no API key and the launch material
does not give the Live model ids. Set MODEL_LIVE and MODEL_LIVE_TRANSLATE to enable it.

Browser protocol (one WebSocket per conversation):
  first message   JSON {"mode": "talk"|"translate", "language": "te", "case": {...}, "other": "en"}
  then            binary frames of 16 kHz mono PCM16 from the microphone
                  JSON {"type": "image", "data": <base64 jpeg>} to show the letter to the model
  server sends    binary frames of 24 kHz mono PCM16 to play
                  JSON {"type": "interrupted"} when the person barges in (drop queued audio)
                  JSON {"type": "text", "who": "you"|"kagaz", "text": ...} transcripts
"""

from __future__ import annotations

import asyncio
import base64
import json
from typing import Any

from . import i18n
from .config import KagazConfig


def system_instruction(mode: str, language: str, other: str, case: dict[str, Any] | None) -> str:
    name = i18n.LANGUAGE_NAME_EN.get(language, "English")
    if mode == "translate":
        other_name = i18n.LANGUAGE_NAME_EN.get(other, "English")
        return (
            f"You are a live interpreter at an office counter. One person speaks {name}, the other "
            f"speaks {other_name}. Translate each thing you hear into the other language, keeping the "
            "speaker's tone. Add nothing, leave nothing out, and never answer on anyone's behalf."
        )
    summary = json.dumps(case or {}, ensure_ascii=False)[:6000]
    return (
        f"You are Kagaz. Speak {name}, in short plain sentences, to someone who cannot read official "
        "letters. Let them interrupt you. This case has already been checked; here it is: "
        f"{summary}. Never contradict its verdict. If the verdict is STOP or CHECK, never tell them to "
        "pay, click a link, install an app or share a code. If you do not know, say so."
    )


async def bridge(websocket: Any, config: KagazConfig) -> None:
    """Relay one browser WebSocket to one Live API session."""
    from google import genai  # type: ignore[import-untyped]
    from google.genai import types  # type: ignore[import-untyped]

    hello = json.loads(await websocket.recv())
    mode = "translate" if hello.get("mode") == "translate" else "talk"
    model = config.live_translate_model if mode == "translate" else config.live_model
    if config.offline_mode or not model:
        await websocket.send(json.dumps({"type": "error", "text": "BLOCKED: live voice needs OFFLINE_MODE=0 and a Live model id."}))
        return

    client = genai.Client(api_key=config.api_key)
    live_config = types.LiveConnectConfig(
        response_modalities=["AUDIO"],
        system_instruction=system_instruction(mode, str(hello.get("language", "en")), str(hello.get("other", "en")), hello.get("case")),
        input_audio_transcription=types.AudioTranscriptionConfig(),
        output_audio_transcription=types.AudioTranscriptionConfig(),
    )
    async with client.aio.live.connect(model=model, config=live_config) as session:
        await websocket.send(json.dumps({"type": "ready", "model": model, "mode": mode}))

        async def upstream() -> None:
            async for message in websocket:
                if isinstance(message, (bytes, bytearray)):
                    await session.send_realtime_input(
                        audio=types.Blob(data=bytes(message), mime_type="audio/pcm;rate=16000"))
                    continue
                data = json.loads(message)
                if data.get("type") == "image" and data.get("data"):
                    await session.send_realtime_input(
                        video=types.Blob(data=base64.b64decode(data["data"]), mime_type="image/jpeg"))

        async def downstream() -> None:
            while True:
                async for response in session.receive():
                    if response.data:
                        await websocket.send(response.data)
                    content = response.server_content
                    if content is None:
                        continue
                    if content.interrupted:
                        await websocket.send(json.dumps({"type": "interrupted"}))
                    if content.input_transcription and content.input_transcription.text:
                        await websocket.send(json.dumps({"type": "text", "who": "you", "text": content.input_transcription.text}))
                    if content.output_transcription and content.output_transcription.text:
                        await websocket.send(json.dumps({"type": "text", "who": "kagaz", "text": content.output_transcription.text}))

        tasks = [asyncio.create_task(upstream()), asyncio.create_task(downstream())]
        _done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in pending:
            task.cancel()


def serve_forever(config: KagazConfig, host: str, port: int) -> None:
    """Run the voice WebSocket server. Blocks; start it in a daemon thread."""
    from websockets.asyncio.server import serve

    async def handler(websocket: Any) -> None:
        try:
            await bridge(websocket, config)
        except Exception as error:  # noqa: BLE001 - report to the browser, keep the server up
            try:
                await websocket.send(json.dumps({"type": "error", "text": f"{type(error).__name__}: {str(error)[:200]}"}))
            except Exception:  # noqa: BLE001
                pass

    async def main() -> None:
        async with serve(handler, host, port, max_size=8 * 1024 * 1024):
            await asyncio.Future()

    asyncio.run(main())
