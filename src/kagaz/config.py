"""Environment loader for Kagaz. Offline by default; fails closed when live mode has no key."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Mapping

ROOT = Path(__file__).resolve().parent.parent.parent

# Model IDs. Hydrogen, Neon and flash-lite come from the Gemini 4 launch deck; Helium, Carbon and
# Nano Banana 3 from google-gemini/gemini-skills (gemini-api-cli). Live and Live Translate IDs are
# in neither source, so they have no default: set them or those features report BLOCKED.
ROLE_DEFAULTS: dict[str, str] = {
    "lite": "gemini-3.5-flash-lite",
    "hydrogen": "gemini-4-hydrogen",
    "helium": "gemini-helium",
    "neon": "gemini-4-neon",
    "carbon": "gemini-4-carbon",
    "image": "gemini-nano-banana-3",
}
ROLE_ENV: dict[str, str] = {
    "lite": "MODEL_LITE",
    "hydrogen": "MODEL_HYDROGEN",
    "helium": "MODEL_HELIUM",
    "neon": "MODEL_NEON",
    "carbon": "MODEL_CARBON",
    "image": "MODEL_IMAGE",
}
# USD per 1M tokens (input, output), from the launch deck's pricing table.
PRICE_PER_MTOK: dict[str, tuple[float, float]] = {
    "lite": (0.30, 2.50),
    "hydrogen": (1.50, 7.50),
    "helium": (1.50, 7.50),
    "neon": (3.00, 15.00),
    "carbon": (4.00, 20.00),
}
# Thinking level per role. flash-lite is called without one.
ROLE_THINKING: dict[str, str | None] = {
    "lite": None,
    "hydrogen": "low",
    "helium": "minimal",
    "neon": "medium",
    "carbon": "medium",
    "image": None,
}
DEFAULT_AGENT = "antigravity-preview-09-2026"


class KagazConfigError(ValueError):
    """Raised when configuration is missing or invalid."""


@dataclass(frozen=True)
class KagazConfig:
    api_key: str
    offline_mode: bool
    models: dict[str, str] = field(default_factory=dict)
    live_model: str = ""
    live_translate_model: str = ""
    agent_id: str = DEFAULT_AGENT
    use_agent: bool = False
    use_image_model: bool = True
    deep_verify: bool = True
    knowledge_dir: Path = ROOT / "knowledge"

    @property
    def live_voice_ready(self) -> bool:
        return not self.offline_mode and bool(self.live_model)

    @property
    def live_translate_ready(self) -> bool:
        return not self.offline_mode and bool(self.live_translate_model)


def _flag(source: Mapping[str, str], key: str, default: str) -> bool:
    raw = source.get(key, default).strip().lower()
    if raw in {"1", "true", "yes"}:
        return True
    if raw in {"0", "false", "no"}:
        return False
    raise KagazConfigError(f"{key} must be 1/0 (or true/false), got {raw!r}")


def load_config(env: Mapping[str, str] | None = None) -> KagazConfig:
    source = os.environ if env is None else env
    offline = _flag(source, "OFFLINE_MODE", "1")
    api_key = source.get("GEMINI_API_KEY", "").strip()
    if not offline and not api_key:
        raise KagazConfigError("GEMINI_API_KEY is required when OFFLINE_MODE=0 (fail-closed).")
    models = {
        role: source.get(ROLE_ENV[role], "").strip() or default
        for role, default in ROLE_DEFAULTS.items()
    }
    knowledge = source.get("KAGAZ_KNOWLEDGE_DIR", "").strip()
    return KagazConfig(
        api_key=api_key,
        offline_mode=offline,
        models=models,
        live_model=source.get("MODEL_LIVE", "").strip(),
        live_translate_model=source.get("MODEL_LIVE_TRANSLATE", "").strip(),
        agent_id=source.get("AGENT_ANTIGRAVITY", "").strip() or DEFAULT_AGENT,
        use_agent=_flag(source, "KAGAZ_USE_AGENT", "0"),
        use_image_model=_flag(source, "KAGAZ_USE_IMAGE_MODEL", "1"),
        deep_verify=_flag(source, "KAGAZ_DEEP_VERIFY", "1"),
        knowledge_dir=Path(knowledge) if knowledge else ROOT / "knowledge",
    )
