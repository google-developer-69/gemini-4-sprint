"""Step 2: Unit and boundary tests for fail-closed config guards."""

from __future__ import annotations

import unittest

from src.config import ConfigError, load_config


class TestConfigGuards(unittest.TestCase):
    def test_valid_dev_config(self) -> None:
        cfg = load_config(
            {
                "APP_ENV": "dev",
                "EVAL_MODE": "offline",
                "SKILLS_DIR": ".agents/skills",
                "ALLOW_PROD_DEPLOY": "false",
            }
        )
        self.assertEqual(cfg.app_env, "dev")
        self.assertEqual(cfg.eval_mode, "offline")
        self.assertEqual(cfg.skills_dir, ".agents/skills")
        self.assertFalse(cfg.allow_prod_deploy)

    def test_missing_app_env_fails_closed(self) -> None:
        with self.assertRaises(ConfigError):
            load_config({"EVAL_MODE": "offline", "SKILLS_DIR": ".agents/skills"})

    def test_invalid_eval_mode_fails_closed(self) -> None:
        with self.assertRaises(ConfigError):
            load_config(
                {
                    "APP_ENV": "dev",
                    "EVAL_MODE": "online",
                    "SKILLS_DIR": ".agents/skills",
                }
            )

    def test_prod_deploy_blocked_in_dev_and_eval(self) -> None:
        for env_name in ("dev", "eval"):
            with self.assertRaises(ConfigError):
                load_config(
                    {
                        "APP_ENV": env_name,
                        "EVAL_MODE": "offline",
                        "SKILLS_DIR": ".agents/skills",
                        "ALLOW_PROD_DEPLOY": "true",
                    }
                )

    def test_global_skills_path_rejected(self) -> None:
        with self.assertRaises(ConfigError):
            load_config(
                {
                    "APP_ENV": "dev",
                    "EVAL_MODE": "offline",
                    "SKILLS_DIR": "~/.gemini/config/skills",
                }
            )

    def test_invalid_bool_rejected(self) -> None:
        with self.assertRaises(ConfigError):
            load_config(
                {
                    "APP_ENV": "dev",
                    "EVAL_MODE": "offline",
                    "SKILLS_DIR": ".agents/skills",
                    "ALLOW_PROD_DEPLOY": "yes",
                }
            )


if __name__ == "__main__":
    unittest.main()
