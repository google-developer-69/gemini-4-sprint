"""Typed startup environment validation (fail-closed)."""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Mapping

VALID_APP_ENVS = frozenset({"dev", "eval", "prod"})
VALID_EVAL_MODES = frozenset({"offline", "disabled"})


class ConfigError(ValueError):
    """Raised when required configuration is missing or invalid."""


@dataclass(frozen=True)
class AppConfig:
    app_env: str
    eval_mode: str
    skills_dir: str
    allow_prod_deploy: bool


def _parse_bool(raw: str, key: str) -> bool:
    lowered = raw.strip().lower()
    if lowered == "true":
        return True
    if lowered == "false":
        return False
    raise ConfigError(f"{key} must be 'true' or 'false', got {raw!r}")


def load_config(env: Mapping[str, str] | None = None) -> AppConfig:
    source = os.environ if env is None else env

    app_env = source.get("APP_ENV", "").strip()
    if app_env not in VALID_APP_ENVS:
        raise ConfigError(
            f"APP_ENV must be one of {sorted(VALID_APP_ENVS)}, got {app_env!r}"
        )

    eval_mode = source.get("EVAL_MODE", "").strip()
    if eval_mode not in VALID_EVAL_MODES:
        raise ConfigError(
            f"EVAL_MODE must be one of {sorted(VALID_EVAL_MODES)}, got {eval_mode!r}"
        )

    skills_dir = source.get("SKILLS_DIR", "").strip()
    if not skills_dir or ".." in skills_dir or skills_dir.startswith("~"):
        raise ConfigError(
            f"SKILLS_DIR must be a workspace-relative path, got {skills_dir!r}"
        )

    raw_prod = source.get("ALLOW_PROD_DEPLOY", "false")
    allow_prod_deploy = _parse_bool(raw_prod, "ALLOW_PROD_DEPLOY")
    if app_env in {"dev", "eval"} and allow_prod_deploy:
        raise ConfigError("ALLOW_PROD_DEPLOY cannot be true in dev/eval mode")

    return AppConfig(
        app_env=app_env,
        eval_mode=eval_mode,
        skills_dir=skills_dir,
        allow_prod_deploy=allow_prod_deploy,
    )
