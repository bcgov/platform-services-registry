"""Run time budget shared by finance ingest fetches and saves.

A deadline is a `time.monotonic()` value (or None for no budget). Every network
call caps its timeout to the time left, and retry waits stop before the budget
runs out, so the Airflow task records results instead of being killed mid-run.
"""

from __future__ import annotations

import time

# Stop starting new work (a provider-month, a retry, a page) when less than this is left.
MIN_PERIOD_BUDGET_SECONDS = 90
# Leave this much of the budget for recording results and raising the summary.
BUDGET_MARGIN_SECONDS = 30
BUDGET_EXHAUSTED = "run time budget exhausted"


class BudgetExhaustedError(RuntimeError):
    def __init__(self, what: str):
        super().__init__(f"{BUDGET_EXHAUSTED} {what}; it will be retried")


def seconds_left(deadline: float | None) -> float | None:
    """Seconds until `deadline`, or None when the run has no budget."""
    if deadline is None:
        return None
    return deadline - time.monotonic()


def request_timeout(deadline: float | None, cap: float) -> float:
    """Per-request timeout: `cap`, reduced to what is left of the budget (minus the margin)."""
    remaining = seconds_left(deadline)
    if remaining is None:
        return cap
    return max(1.0, min(cap, remaining - BUDGET_MARGIN_SECONDS))


def ensure_budget(deadline: float | None, what: str, needed: float = MIN_PERIOD_BUDGET_SECONDS) -> None:
    """Raise BudgetExhaustedError unless at least `needed` seconds remain."""
    remaining = seconds_left(deadline)
    if remaining is not None and remaining < needed:
        raise BudgetExhaustedError(what)
