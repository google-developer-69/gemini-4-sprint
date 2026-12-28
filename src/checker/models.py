"""Pydantic schemas for EV / Fleet Recall Cross-Checker."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

Verdict = Literal["GO", "CHECK", "STOP"]


class RepairRequest(BaseModel):
    """Input repair check request for a single VIN."""

    vin: str = Field(..., min_length=1)
    planned_torque_nm: float = Field(..., gt=0)
    planned_unit: Literal["Nm", "ft-lbs"] = "Nm"
    notes: str = ""


class TorqueCheck(BaseModel):
    """Python-verified torque conversion and tolerance check."""

    planned_nm: float
    planned_ft_lbs: float
    spec_nm: float
    spec_ft_lbs: float
    tolerance_pct: float = 5.0
    min_nm: float
    max_nm: float
    delta_nm: float
    within_tolerance: bool


class TokenReceipt(BaseModel):
    """Receipt recording which model/mode ran and why."""

    model: str
    thinking_level: str
    interaction_id: str
    latency_ms: float
    reason: str
    offline_mode: bool


class ClearanceReport(BaseModel):
    """Final Bay Clearance Sheet output."""

    vin: str
    model: str
    year: int
    planned_job: str
    open_recalls: list[str]
    verdict: Verdict
    reasons: list[str]
    citations: list[str]
    torque_check: TorqueCheck
    token_receipt: TokenReceipt
    safety_disclaimer: str = (
        "NON-PRODUCTION BUILDATHON DEMO: Synthetic fixtures only. "
        "UNVERIFIED live recall feed. Always verify against OEM service manuals "
        "and certified technician sign-off before releasing any vehicle."
    )
