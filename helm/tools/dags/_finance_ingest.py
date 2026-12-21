"""Fetch Azure / AWS LZA billing in Airflow, then persist via the registry API."""

from __future__ import annotations

import os
import time
from datetime import datetime, timezone
from typing import Callable

import requests
from _aws_cost_explorer import fetch_aws_cost_explorer_rows
from _azure_cost_query import fetch_azure_cost_query_pages
from _finance_budget import (
    BUDGET_EXHAUSTED,
    MIN_PERIOD_BUDGET_SECONDS,
    BudgetExhaustedError,
    request_timeout,
    seconds_left,
)
from _finance_credentials import aws_billing_credentials, azure_billing_credentials
from _keycloak import Keycloak

PROVIDERS = ("AWS_LZA", "AZURE")
PERSIST_CONFLICT_STATUS = 409
PERSIST_CONFLICT_ATTEMPTS = 8
# The registry route allows 600s; persist also re-evaluates anomaly flags for later FY months.
PERSIST_TIMEOUT_SECONDS = 540
EMPTY_FETCH_MARKER = "no non-zero rows"

# fetch_rows(provider, year, month, ctx) -> rows. ctx = {"session", "base_url", "headers", "billing_env"}.
FetchRows = Callable[[str, int, int, dict], list[dict]]


def previous_complete_month(today: datetime) -> tuple[int, int]:
    year = today.year
    month = today.month - 1
    if month == 0:
        month = 12
        year -= 1
    return year, month


def current_calendar_month(today: datetime) -> tuple[int, int]:
    return today.year, today.month


def _to_ingest_lines(rows: list[dict]) -> list[dict]:
    lines = []
    for row in rows:
        currency = str(row.get("currency") or "CAD").upper()
        if currency not in ("USD", "CAD"):
            raise RuntimeError(f"Unsupported billing currency: {currency}")
        lines.append(
            {
                "accountIdentifier": row["accountIdentifier"],
                "serviceLine": row["serviceLine"],
                "amount": row["amount"],
                "currency": currency,
            }
        )
    return lines


def _conflict_delay_seconds(response: requests.Response, attempt: int) -> float:
    retry_after = response.headers.get("retry-after")
    if retry_after:
        try:
            return min(float(retry_after), 30.0)
        except ValueError:
            pass
    return min(2**attempt, 30)


def _persist_timeout(deadline: float | None) -> float:
    return request_timeout(deadline, PERSIST_TIMEOUT_SECONDS)


def post_ingest_lines(
    session: requests.Session,
    url: str,
    headers: dict,
    payload: dict,
    deadline: float | None = None,
):
    """POST persist; retry 409 while another run holds the provider/month lock.

    Each attempt's timeout and every retry wait stay inside the run's time budget.
    """
    response = session.post(url, headers=headers, json=payload, timeout=_persist_timeout(deadline))
    for attempt in range(1, PERSIST_CONFLICT_ATTEMPTS):
        if response.status_code != PERSIST_CONFLICT_STATUS:
            return response
        delay = _conflict_delay_seconds(response, attempt)
        remaining = seconds_left(deadline)
        if remaining is not None and remaining - delay < MIN_PERIOD_BUDGET_SECONDS:
            return response
        time.sleep(delay)
        response = session.post(url, headers=headers, json=payload, timeout=_persist_timeout(deadline))
    return response


def _fetch_provider_rows(provider: str, year: int, month: int, ctx: dict | None = None) -> list[dict]:
    """Default fetch_rows: real Cost Explorer (AWS LZA) / Cost Management (Azure).

    Credentials come from the DAG's own prefix (TEST_ / PROD_), never shared unprefixed keys.
    """
    billing_env = (ctx or {}).get("billing_env")
    deadline = (ctx or {}).get("deadline")
    if provider == "AWS_LZA":
        return fetch_aws_cost_explorer_rows(year, month, aws_billing_credentials(billing_env), deadline=deadline)
    if provider == "AZURE":
        return fetch_azure_cost_query_pages(year, month, azure_billing_credentials(billing_env), deadline=deadline)
    raise RuntimeError(f"Classic AWS ingest is not supported for real billing data. Use AWS_LZA. Got {provider}.")


def _rows_or_fetch_failure(
    provider: str,
    year: int,
    month: int,
    fetch_rows: FetchRows | None = None,
    ctx: dict | None = None,
) -> tuple[list[dict] | None, str]:
    fetch = fetch_rows or _fetch_provider_rows
    try:
        return fetch(provider, year, month, ctx or {}), ""
    except BudgetExhaustedError as error:
        return None, str(error)[:500]
    except RuntimeError as error:
        if EMPTY_FETCH_MARKER in str(error):
            return _empty_fetch_result(provider, year, month, str(error), (ctx or {}).get("allow_empty_replace", False))
        return None, str(error)[:500]
    except Exception as error:
        return None, str(error)[:500]


def _empty_fetch_result(
    provider: str,
    year: int,
    month: int,
    message: str,
    allow_empty_replace: bool = False,
) -> tuple[list[dict] | None, str]:
    """An empty open month is normal early on; an empty closed month is not.

    Posting [] for a closed month would supersede every real line for that
    provider/month and write CA$0 rollups, so fail the fetch instead. An admin can
    override with DAG run conf {"allow_empty_replace": true}.
    """
    if allow_empty_replace or (year, month) == current_calendar_month(datetime.now(timezone.utc)):
        return [], ""
    return (
        None,
        (
            f"{message} Refusing to replace {provider} {year}-{month} actuals with an empty set; "
            "check the billing scope and provider data lag."
        )[:500],
    )


def _budget_too_low(deadline: float | None) -> bool:
    remaining = seconds_left(deadline)
    return remaining is not None and remaining < MIN_PERIOD_BUDGET_SECONDS


def _skipped(result: dict, when: str) -> dict:
    result["status"] = "skipped"
    result["error"] = f"{BUDGET_EXHAUSTED} {when}; it will be retried"
    return result


def _persist_payload(provider: str, year: int, month: int, lines: list[dict], allow_empty_replace: bool) -> dict:
    payload = {"provider": provider, "year": year, "month": month, "lines": lines}
    if allow_empty_replace:
        payload["allowEmptyReplace"] = True
    return payload


def _ingest_provider_period(
    session: requests.Session,
    url: str,
    headers: dict,
    provider: str,
    year: int,
    month: int,
    fetch_rows: FetchRows | None = None,
    ctx: dict | None = None,
) -> dict:
    result = {
        "provider": provider,
        "year": year,
        "month": month,
        "status": "ok",
        "http_status": None,
        "body": "",
        "error": "",
    }
    deadline = (ctx or {}).get("deadline")
    if _budget_too_low(deadline):
        return _skipped(result, "before this provider-month")
    rows, fetch_error = _rows_or_fetch_failure(provider, year, month, fetch_rows, ctx)
    if rows is None:
        result["status"] = "skipped" if fetch_error.startswith(BUDGET_EXHAUSTED) else "fetch_failed"
        result["error"] = fetch_error
        return result
    # A slow fetch can use up the budget; do not start a save that cannot finish.
    if _budget_too_low(deadline):
        return _skipped(result, "after fetching, before saving")
    try:
        lines = _to_ingest_lines(rows)
    except RuntimeError as error:
        result["status"] = "fetch_failed"
        result["error"] = str(error)[:500]
        return result
    try:
        response = post_ingest_lines(
            session,
            url,
            headers,
            _persist_payload(provider, year, month, lines, (ctx or {}).get("allow_empty_replace", False)),
            deadline=(ctx or {}).get("deadline"),
        )
    except requests.RequestException as error:
        # Record and continue so one slow persist does not skip the remaining providers/months.
        result["status"] = "persist_failed"
        result["error"] = f"{type(error).__name__}: {error}"[:500]
        return result
    result["http_status"] = response.status_code
    result["body"] = response.text[:500]
    if response.ok:
        return result
    result["status"] = "persist_failed"
    result["error"] = response.text[:500]
    return result


def _raise_if_provider_failures(results: list[dict]) -> None:
    failures = [row for row in results if row.get("status") != "ok"]
    if not failures:
        return
    summary = ", ".join(
        f"{row['provider']} {row['year']}-{row['month']}: {row.get('error') or row.get('status')}" for row in failures
    )
    raise RuntimeError(f"Finance ingest failed for {len(failures)} provider-month(s): {summary}"[:2000])


def months_inclusive(start_year: int, start_month: int, end_year: int, end_month: int) -> list[dict]:
    periods = []
    year, month = start_year, start_month
    while (year, month) <= (end_year, end_month):
        periods.append({"year": year, "month": month})
        month += 1
        if month == 13:
            month = 1
            year += 1
    return periods


def _dag_run_conf() -> dict:
    try:
        from airflow.sdk import get_current_context

        dag_run = get_current_context().get("dag_run")
        conf = getattr(dag_run, "conf", None) or {}
        return conf if isinstance(conf, dict) else {}
    except Exception:
        return {}


def allow_empty_replace_from_conf(conf: dict | None) -> bool:
    """Destructive override: only the literal JSON boolean `true` enables it (not "false", 1, "yes")."""
    return isinstance(conf, dict) and conf.get("allow_empty_replace") is True


def backfill_periods(through_year: int, through_month: int, conf: dict | None = None) -> list[dict] | None:
    payload = conf if conf is not None else _dag_run_conf()
    start = payload.get("backfill_from") if isinstance(payload, dict) else None
    if not isinstance(start, dict) or "year" not in start or "month" not in start:
        return None
    return months_inclusive(int(start["year"]), int(start["month"]), through_year, through_month)


def trigger_finance_ingest(
    base_url: str,
    kc_auth_url: str,
    kc_realm: str,
    kc_client_id: str,
    kc_client_secret: str,
    fetch_rows: FetchRows | None = None,
    billing_env: str | None = None,
    time_budget_seconds: float | None = None,
):
    """
    Ingest the current (partial) month and last complete month, plus any earlier FY
    months with no successful IngestionRun (so a failed night does not leave a hole).

    `fetch_rows` defaults to the real cloud billing APIs using `billing_env`'s prefixed
    credentials (TEST / PROD); the dev DAG passes a generator instead.

    `time_budget_seconds` should be a little under the task's execution_timeout. Saves
    and retries stay inside it, and provider-months that do not fit are recorded as
    skipped (the task then fails with a summary and the next run picks them up)
    instead of Airflow killing the task mid-run.
    """
    deadline = time.monotonic() + time_budget_seconds if time_budget_seconds else None
    if not kc_client_id or not kc_client_secret:
        raise ValueError("Keycloak service account client id/secret are required for finance ingest")
    if fetch_rows is None and not billing_env:
        raise ValueError("billing_env (TEST or PROD) is required when ingesting real cloud billing")

    today = datetime.now(timezone.utc)
    year, month = current_calendar_month(today)

    kc = Keycloak(kc_auth_url, kc_realm, kc_client_id, kc_client_secret)
    access_token = kc.get_access_token()
    headers = {"Authorization": f"Bearer {access_token}", "Content-Type": "application/json"}

    session = requests.Session()
    backfill = backfill_periods(year, month)
    if backfill:
        plan = {"providers": [{"provider": provider, "periods": backfill} for provider in PROVIDERS]}
    else:
        missing_url = f"{base_url.rstrip('/')}/api/public-cloud/finance/ingest/missing"
        missing_response = session.get(
            missing_url,
            headers=headers,
            timeout=60,
        )
        missing_response.raise_for_status()
        plan = missing_response.json()

    providers = plan.get("providers") if isinstance(plan, dict) else None
    if not isinstance(providers, list) or not providers:
        raise RuntimeError(f"Missing ingest plan has no providers: {plan!r}"[:500])

    ctx = {
        "session": session,
        "base_url": base_url,
        "headers": headers,
        "billing_env": billing_env,
        "allow_empty_replace": allow_empty_replace_from_conf(_dag_run_conf()),
        "deadline": deadline,
    }
    results = []
    lines_url = f"{base_url.rstrip('/')}/api/public-cloud/finance/ingest/lines"
    for item in providers:
        provider = item["provider"]
        for period in item.get("periods", [{"year": year, "month": month}]):
            results.append(
                _ingest_provider_period(
                    session,
                    lines_url,
                    headers,
                    provider,
                    period["year"],
                    period["month"],
                    fetch_rows=fetch_rows,
                    ctx=ctx,
                )
            )
    _raise_if_provider_failures(results)
    return results


def trigger_finance_ingest_from_env(
    base_url: str,
    kc_auth_url: str,
    kc_realm: str,
    kc_client_id_env: str,
    kc_client_secret_env: str,
    base_url_env: str | None = None,
    kc_auth_url_env: str | None = None,
    kc_realm_env: str | None = None,
    fetch_rows: FetchRows | None = None,
    billing_env: str | None = None,
    time_budget_seconds: float | None = None,
    use_dev_data: bool = False,
):
    resolved_base_url = os.getenv(base_url_env, base_url) if base_url_env else base_url
    resolved_kc_auth_url = os.getenv(kc_auth_url_env, kc_auth_url) if kc_auth_url_env else kc_auth_url
    resolved_kc_realm = os.getenv(kc_realm_env, kc_realm) if kc_realm_env else kc_realm
    resolved_fetch_rows = fetch_rows
    if resolved_fetch_rows is None and use_dev_data:
        from _finance_ingest_dev_data import make_dev_fetch_rows

        resolved_fetch_rows = make_dev_fetch_rows()
    return trigger_finance_ingest(
        base_url=resolved_base_url,
        kc_auth_url=resolved_kc_auth_url,
        kc_realm=resolved_kc_realm,
        kc_client_id=os.getenv(kc_client_id_env),
        kc_client_secret=os.getenv(kc_client_secret_env),
        fetch_rows=resolved_fetch_rows,
        billing_env=billing_env,
        time_budget_seconds=time_budget_seconds,
    )
