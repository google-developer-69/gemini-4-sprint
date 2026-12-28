"""Interactions API wrapper with deterministic offline fallback."""

from __future__ import annotations

import time
from typing import Any

from .config import CheckerConfig
from .models import TokenReceipt


def _extract_output_text(interaction: Any) -> str:
    """Read interaction.output_text (or step text); never use legacy outputs."""
    output_text = getattr(interaction, "output_text", None)
    if isinstance(output_text, str) and output_text.strip():
        return output_text.strip()
    steps = getattr(interaction, "steps", None) or []
    parts: list[str] = []
    for step in steps:
        text = getattr(step, "text", None)
        if isinstance(text, str) and text.strip():
            parts.append(text.strip())
    return "\n".join(parts)


def run_cross_check(
    config: CheckerConfig,
    model_name: str,
    prompt: str,
    reason: str,
    thinking_level: str = "low",
    use_code_execution: bool = False,
) -> tuple[str, TokenReceipt]:
    """Run a Gemini Interactions API cross-check or deterministic offline fallback."""
    start = time.perf_counter()

    if config.offline_mode:
        elapsed_ms = (time.perf_counter() - start) * 1000.0
        receipt = TokenReceipt(
            model=model_name,
            thinking_level=thinking_level,
            interaction_id="offline-deterministic",
            latency_ms=round(elapsed_ms, 3),
            reason=reason,
            offline_mode=True,
        )
        return ("OFFLINE_DETERMINISTIC_OK", receipt)

    from google import genai  # type: ignore[import-untyped]

    client = genai.Client(api_key=config.gemini_api_key)
    kwargs: dict[str, Any] = {
        "model": model_name,
        "input": prompt,
        "generation_config": {"thinking_level": thinking_level},
    }
    if use_code_execution:
        kwargs["tools"] = [{"type": "code_execution"}]

    interaction = client.interactions.create(**kwargs)
    elapsed_ms = (time.perf_counter() - start) * 1000.0
    text = _extract_output_text(interaction)
    interaction_id = getattr(interaction, "id", None) or "unknown-interaction-id"

    receipt = TokenReceipt(
        model=model_name,
        thinking_level=thinking_level,
        interaction_id=str(interaction_id),
        latency_ms=round(elapsed_ms, 3),
        reason=reason,
        offline_mode=False,
    )
    return (text, receipt)
