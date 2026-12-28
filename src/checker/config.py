"""Typed environment loader (fail-closed when OFFLINE_MODE=0 and key missing)."""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Mapping


class CheckerConfigError(ValueError):
    """Raised when required configuration is missing or invalid."""


@dataclass(frozen=True)
class CheckerConfig:
    gemini_api_key: str
    model_helium: str
    model_neon: str
    model_carbon: str
    model_lite: str
    offline_mode: bool


def load_checker_config(env: Mapping[str, str] | None = None) -> CheckerConfig:
    """Load and validate environment configuration."""
    source = os.environ if env is None else env
    raw_offline = source.get("OFFLINE_MODE", "1").strip().lower()
    if raw_offline in {"1", "true", "yes"}:
        offline_mode = True
    elif raw_offline in {"0", "false", "no"}:
        offline_mode = False
    else:
        raise CheckerConfigError(
            f"OFFLINE_MODE must be 1/0 (or true/false), got {raw_offline!r}"
        )

    api_key = source.get("GEMINI_API_KEY", "").strip()
    if not offline_mode and not api_key:
        raise CheckerConfigError(
            "GEMINI_API_KEY is required when OFFLINE_MODE=0 (fail-closed)."
        )

    return CheckerConfig(
        gemini_api_key=api_key,
        model_helium=source.get("MODEL_HELIUM", "gemini-helium").strip() or "gemini-helium",
        model_neon=source.get("MODEL_NEON", "gemini-4-neon").strip() or "gemini-4-neon",
        model_carbon=source.get("MODEL_CARBON", "gemini-4-carbon").strip() or "gemini-4-carbon",
        model_lite=source.get("MODEL_LITE", "gemini-3.5-flash-lite").strip() or "gemini-3.5-flash-lite",
        offline_mode=offline_mode,
    )
