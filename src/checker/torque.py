"""Pure Python torque and unit conversion helpers (single source of truth)."""

from __future__ import annotations

NM_TO_FT_LBS_FACTOR: float = 0.737562149


def nm_to_ft_lbs(nm: float) -> float:
    """Convert Newton-meters to foot-pounds."""
    return nm * NM_TO_FT_LBS_FACTOR


def ft_lbs_to_nm(ft_lbs: float) -> float:
    """Convert foot-pounds to Newton-meters."""
    return ft_lbs / NM_TO_FT_LBS_FACTOR


def check_torque_tolerance(
    planned_nm: float,
    spec_nm: float,
    tolerance_pct: float = 5.0,
) -> tuple[bool, float, float, float]:
    """Check whether planned_nm is within +/- tolerance_pct of spec_nm.

    Returns (within_tolerance, delta_nm, min_nm, max_nm).
    """
    if spec_nm <= 0:
        raise ValueError("spec_nm must be positive")
    if tolerance_pct < 0:
        raise ValueError("tolerance_pct must be non-negative")
    margin = spec_nm * (tolerance_pct / 100.0)
    min_nm = spec_nm - margin
    max_nm = spec_nm + margin
    delta_nm = planned_nm - spec_nm
    return (min_nm <= planned_nm <= max_nm, delta_nm, min_nm, max_nm)
