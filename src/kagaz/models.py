"""Pydantic schemas for a Kagaz case."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

Verdict = Literal["GO", "CHECK", "STOP"]
CheckStatus = Literal["SUPPORTED", "CONTRADICTED", "UNVERIFIED"]
Language = Literal["en", "hi", "te"]


class Money(BaseModel):
    label: str = ""
    amount: float
    currency: str = "INR"


class Facts(BaseModel):
    """What the letter says. Extracted by a model (live) or read from a fixture (offline)."""

    doc_type: str = "other"
    sender_name: str = ""
    sender_claims_to_be: str = "unknown"  # bank | lender | government | court | utility | hospital | unknown
    reference: str = ""
    issue_date: str | None = None  # ISO date
    deadline: str | None = None  # ISO date
    amounts: list[Money] = Field(default_factory=list)
    stated_total: float | None = None
    demands: list[str] = Field(default_factory=list)
    payment_channels: list[str] = Field(default_factory=list)  # official_portal | official_counter | bank_branch | personal_upi | wallet | gift_card | crypto
    contacts: list[str] = Field(default_factory=list)
    asks_for: list[str] = Field(default_factory=list)  # otp | pin | cvv | password | remote_app
    threats: list[str] = Field(default_factory=list)
    letter_language: str = "en"


class ClaimCheck(BaseModel):
    claim: str  # sender | amounts | deadline | second_opinion
    status: CheckStatus
    evidence: str
    sources: list[str] = Field(default_factory=list)
    checked_by: str  # model id, "python", or "synthetic fixture"


class Flag(BaseModel):
    code: str
    severity: Literal["high", "medium", "info"]
    text: str


class Step(BaseModel):
    """One line of the receipt: which model did what. Never holds an invented interaction id."""

    stage: str
    role: str
    model: str
    thinking_level: str | None = None
    interaction_id: str
    latency_ms: float = 0.0
    input_tokens: int | None = None
    output_tokens: int | None = None
    est_cost_usd: float | None = None
    offline_mode: bool
    note: str = ""


class NextStep(BaseModel):
    icon: str
    text: str


class Case(BaseModel):
    id: str
    created: str
    language: Language
    source: str  # "fixture:<id>" | "upload:image" | "upload:text"
    title: str = ""
    letter_text: str = ""
    facts: Facts = Field(default_factory=Facts)
    checks: list[ClaimCheck] = Field(default_factory=list)
    flags: list[Flag] = Field(default_factory=list)
    verdict: Verdict = "CHECK"
    headline: str = ""
    explanation: list[str] = Field(default_factory=list)
    next_steps: list[NextStep] = Field(default_factory=list)
    days_left: int | None = None
    total: float | None = None
    steps: list[Step] = Field(default_factory=list)
    card_svg: str = ""
    card_image_b64: str = ""
    card_image_mime: str = ""
    packet: dict[str, str] = Field(default_factory=dict)
    last_interaction_id: str = ""
    markers: list[str] = Field(default_factory=list)  # UNVERIFIED / BLOCKED notes for this case
    progress: list[str] = Field(default_factory=list)
    done: bool = False
    disclaimer: str = (
        "Kagaz explains letters. It is not legal, financial or medical advice. "
        "Sender checks are UNVERIFIED unless a source is shown. When in doubt, confirm with the "
        "organisation through a number you already trust."
    )
