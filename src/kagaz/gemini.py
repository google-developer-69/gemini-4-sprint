"""Gemini Interactions API wrapper that records a receipt line for every call.

Call shapes follow the Gemini 4 launch deck: client.interactions.create(model=..., input=...,
generation_config={"thinking_level": ...}, previous_interaction_id=..., tools=[...],
background=True) and, for the managed agent, agent=..., agent_config=..., environment="remote"
on api_version v1beta. Interaction ids are only ever the ones the API returns.
"""

from __future__ import annotations

import inspect
import json
import re
import time
from dataclasses import dataclass
from typing import Any

from .config import PRICE_PER_MTOK, ROLE_THINKING, KagazConfig
from .models import Step

OFFLINE_ID = "offline-deterministic"
PENDING = {"queued", "in_progress"}


@dataclass
class CallResult:
    text: str
    interaction_id: str
    step: Step
    raw: Any = None


def _walk_text(node: Any, out: list[str], depth: int = 0) -> None:
    if node is None or depth > 6:
        return
    if isinstance(node, (list, tuple)):
        for item in node:
            _walk_text(item, out, depth + 1)
        return
    kind = getattr(node, "type", None)
    if kind in {"thought", "image", "audio", "video"}:
        return
    text = getattr(node, "text", None)
    if isinstance(text, str) and text.strip():
        out.append(text.strip())
    for name in ("content", "parts", "model_output"):
        _walk_text(getattr(node, name, None), out, depth + 1)


def output_text(interaction: Any) -> str:
    """Reply text from output_text (deck), steps (newer API) or outputs (installed SDK)."""
    direct = getattr(interaction, "output_text", None)
    if isinstance(direct, str) and direct.strip():
        return direct.strip()
    parts: list[str] = []
    _walk_text(getattr(interaction, "steps", None), parts)
    if not parts:
        _walk_text(getattr(interaction, "outputs", None), parts)
    return "\n".join(parts)


def output_image(interaction: Any) -> tuple[str, str] | None:
    """First image in the reply as (base64, mime type), if any."""
    stack = [getattr(interaction, "steps", None), getattr(interaction, "outputs", None)]
    seen = 0
    while stack and seen < 500:
        node = stack.pop()
        seen += 1
        if node is None:
            continue
        if isinstance(node, (list, tuple)):
            stack.extend(node)
            continue
        if getattr(node, "type", None) == "image" and getattr(node, "data", None):
            data = node.data
            if isinstance(data, bytes):
                import base64
                data = base64.b64encode(data).decode("ascii")
            return str(data), str(getattr(node, "mime_type", None) or "image/png")
        for name in ("content", "parts", "model_output"):
            stack.append(getattr(node, name, None))
    return None


def parse_json(text: str) -> dict[str, Any]:
    """Parse a JSON object from model text, tolerating code fences and surrounding prose."""
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip(), flags=re.I)
    try:
        value = json.loads(cleaned)
    except json.JSONDecodeError:
        start, end = cleaned.find("{"), cleaned.rfind("}")
        if start < 0 or end <= start:
            raise ValueError("model reply held no JSON object") from None
        value = json.loads(cleaned[start : end + 1])
    if not isinstance(value, dict):
        raise ValueError("model reply was JSON but not an object")
    return value


def image_part(data_b64: str, mime_type: str) -> dict[str, str]:
    return {"type": "image", "data": data_b64, "mime_type": mime_type}


def text_part(text: str) -> dict[str, str]:
    return {"type": "text", "text": text}


class Gemini:
    """Thin client. In OFFLINE_MODE it never touches the network and `call` refuses to run."""

    def __init__(self, config: KagazConfig, client: Any = None, agent_client: Any = None) -> None:
        self.config = config
        self._client = client
        self._agent_client = agent_client

    # -- clients ------------------------------------------------------------
    def client(self) -> Any:
        if self.config.offline_mode:
            raise RuntimeError("OFFLINE_MODE is on: no live Gemini call is allowed.")
        if self._client is None:
            from google import genai  # type: ignore[import-untyped]

            self._client = genai.Client(api_key=self.config.api_key)
        return self._client

    def agent_client(self) -> Any:
        if self.config.offline_mode:
            raise RuntimeError("OFFLINE_MODE is on: no live Gemini call is allowed.")
        if self._agent_client is None:
            from google import genai  # type: ignore[import-untyped]

            self._agent_client = genai.Client(
                api_key=self.config.api_key, http_options={"api_version": "v1beta"}
            )
        return self._agent_client

    # -- receipts -----------------------------------------------------------
    def offline_step(self, stage: str, role: str, note: str = "no model call (offline)") -> Step:
        return Step(
            stage=stage, role=role, model=self.config.models.get(role, role),
            thinking_level=ROLE_THINKING.get(role), interaction_id=OFFLINE_ID,
            offline_mode=True, note=note,
        )

    def _step(self, stage: str, role: str, model: str, thinking: str | None,
              interaction: Any, started: float, note: str = "") -> Step:
        usage = getattr(interaction, "usage", None)
        tokens_in = getattr(usage, "total_input_tokens", None)
        tokens_out = getattr(usage, "total_output_tokens", None)
        cost = None
        if role in PRICE_PER_MTOK and isinstance(tokens_in, int) and isinstance(tokens_out, int):
            price_in, price_out = PRICE_PER_MTOK[role]
            cost = round((tokens_in * price_in + tokens_out * price_out) / 1_000_000, 6)
        return Step(
            stage=stage, role=role, model=model, thinking_level=thinking,
            interaction_id=str(getattr(interaction, "id", "") or "id-not-returned"),
            latency_ms=round((time.perf_counter() - started) * 1000.0, 1),
            input_tokens=tokens_in if isinstance(tokens_in, int) else None,
            output_tokens=tokens_out if isinstance(tokens_out, int) else None,
            est_cost_usd=cost, offline_mode=False, note=note,
        )

    def _wait(self, client: Any, interaction: Any, timeout_s: float, poll_s: float) -> Any:
        deadline = time.monotonic() + timeout_s
        while getattr(interaction, "status", None) in PENDING:
            if time.monotonic() > deadline:
                raise TimeoutError(f"background interaction still {interaction.status} after {timeout_s:.0f}s")
            time.sleep(poll_s)
            interaction = client.interactions.get(id=interaction.id)
        return interaction

    # -- calls --------------------------------------------------------------
    def call(self, *, stage: str, role: str, input: Any, previous: str | None = None,
             tools: list[dict[str, str]] | None = None, background: bool = False,
             system: str | None = None, max_output_tokens: int | None = None,
             response_modalities: list[str] | None = None,
             timeout_s: float = 300.0, poll_s: float = 5.0) -> CallResult:
        client = self.client()
        model = self.config.models[role]
        thinking = ROLE_THINKING.get(role)
        kwargs: dict[str, Any] = {"model": model, "input": input}
        generation: dict[str, Any] = {}
        if thinking:
            generation["thinking_level"] = thinking
        if max_output_tokens:
            generation["max_output_tokens"] = max_output_tokens
        if generation:
            kwargs["generation_config"] = generation
        if previous:
            kwargs["previous_interaction_id"] = previous
        if tools:
            kwargs["tools"] = tools
        if system:
            kwargs["system_instruction"] = system
        if response_modalities:
            kwargs["response_modalities"] = response_modalities
        if background:
            kwargs["background"] = True
        started = time.perf_counter()
        interaction = client.interactions.create(**kwargs)
        if background:
            interaction = self._wait(client, interaction, timeout_s, poll_s)
        status = getattr(interaction, "status", None)
        note = "" if status in (None, "completed") else f"status={status}"
        step = self._step(stage, role, model, thinking, interaction, started, note)
        return CallResult(output_text(interaction), step.interaction_id, step, interaction)

    def run_agent(self, *, stage: str, task: str, timeout_s: float = 900.0, poll_s: float = 5.0) -> CallResult:
        """Launch the managed Antigravity agent in its remote Linux sandbox (deck, slide 38)."""
        client = self.agent_client()
        model = self.config.models["neon"]
        kwargs: dict[str, Any] = {
            "agent": self.config.agent_id,
            "agent_config": {"type": "antigravity", "model": model},
            "input": task,
            "background": True,
        }
        try:
            accepted = inspect.signature(client.interactions.create).parameters
        except (TypeError, ValueError):
            accepted = {}
        if "environment" in accepted or any(p.kind is p.VAR_KEYWORD for p in accepted.values()):
            kwargs["environment"] = "remote"
        else:  # SDK older than the deck: send the field in the request body instead.
            kwargs["extra_body"] = {"environment": "remote"}
        started = time.perf_counter()
        interaction = self._wait(client, client.interactions.create(**kwargs), timeout_s, poll_s)
        step = self._step(stage, "agent", self.config.agent_id, None, interaction, started,
                          f"managed agent on {model}; status={getattr(interaction, 'status', '?')}")
        return CallResult(output_text(interaction), step.interaction_id, step, interaction)
