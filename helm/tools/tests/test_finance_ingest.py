import os
import sys
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import requests

DAGS = Path(__file__).resolve().parents[1] / "dags"
if str(DAGS) not in sys.path:
    sys.path.insert(0, str(DAGS))

from _azure_cost_query import _post_azure_cost_query  # noqa: E402
from _finance_budget import BudgetExhaustedError  # noqa: E402
from _finance_credentials import (  # noqa: E402
    MissingBillingCredentialsError,
    aws_billing_credentials,
    azure_billing_credentials,
)
from _finance_ingest import (  # noqa: E402
    _ingest_provider_period,
    _raise_if_provider_failures,
    _rows_or_fetch_failure,
    _persist_timeout,
    _to_ingest_lines,
    allow_empty_replace_from_conf,
    current_calendar_month,
    previous_complete_month,
    trigger_finance_ingest,
)
from _finance_ingest_dev_data import (  # noqa: E402
    account_ids_from_products,
    generate_dev_rows,
    make_dev_fetch_rows,
)


class DummyResponse:
    def __init__(self, ok=True, status_code=200, text="ok"):
        self.ok = ok
        self.status_code = status_code
        self.text = text
        self.headers = {}


class RecordingSession:
    def __init__(self, response=None):
        self.posts = []
        self.response = response or DummyResponse()

    def post(self, url, headers=None, json=None, timeout=None):
        self.posts.append(json)
        return self.response


class RaisingSession(RecordingSession):
    def __init__(self, error):
        super().__init__()
        self.error = error

    def post(self, url, headers=None, json=None, timeout=None):
        self.posts.append(json)
        raise self.error


def _open_month():
    return current_calendar_month(datetime.now(timezone.utc))


class RowsOrFetchFailureTests(unittest.TestCase):
    def test_empty_closed_month_fails_instead_of_wiping_actuals(self):
        with patch("_finance_ingest._fetch_provider_rows", side_effect=RuntimeError("no non-zero rows")):
            rows, error = _rows_or_fetch_failure("AWS_LZA", 2026, 4)
        self.assertIsNone(rows)
        self.assertRegex(error, r"Refusing to replace AWS_LZA 2026-4")

    def test_empty_open_month_becomes_empty_rows(self):
        year, month = _open_month()
        with patch("_finance_ingest._fetch_provider_rows", side_effect=RuntimeError("no non-zero rows")):
            rows, error = _rows_or_fetch_failure("AZURE", year, month)
        self.assertEqual(rows, [])
        self.assertEqual(error, "")

    def test_empty_closed_month_allowed_with_override(self):
        with patch("_finance_ingest._fetch_provider_rows", side_effect=RuntimeError("no non-zero rows")):
            rows, error = _rows_or_fetch_failure("AZURE", 2026, 4, ctx={"allow_empty_replace": True})
        self.assertEqual(rows, [])
        self.assertEqual(error, "")

    def test_sso_failure_does_not_raise(self):
        with patch("_finance_ingest._fetch_provider_rows", side_effect=RuntimeError("SSO token expired")):
            rows, error = _rows_or_fetch_failure("AWS_LZA", 2026, 7)
        self.assertIsNone(rows)
        self.assertRegex(error, r"SSO token expired")

    def test_non_runtime_fetch_error_is_isolated(self):
        with patch("_finance_ingest._fetch_provider_rows", side_effect=ConnectionError("endpoint timed out")):
            rows, error = _rows_or_fetch_failure("AWS_LZA", 2026, 7)
        self.assertIsNone(rows)
        self.assertRegex(error, r"endpoint timed out")


class ProviderIsolationTests(unittest.TestCase):
    def test_aws_fetch_failure_still_persists_azure(self):
        def fetch(provider, year, month, ctx=None):
            if provider == "AWS_LZA":
                raise RuntimeError("Cost Explorer SSO died")
            return [{"accountIdentifier": "sub-1", "serviceLine": "Virtual Machines", "amount": 9, "currency": "CAD"}]

        session = RecordingSession()
        with patch("_finance_ingest._fetch_provider_rows", side_effect=fetch):
            aws = _ingest_provider_period(session, "http://registry/lines", {}, "AWS_LZA", 2026, 7)
            azure = _ingest_provider_period(session, "http://registry/lines", {}, "AZURE", 2026, 7)

        self.assertEqual(aws["status"], "fetch_failed")
        self.assertEqual(azure["status"], "ok")
        self.assertEqual(len(session.posts), 1)
        self.assertEqual(session.posts[0]["provider"], "AZURE")
        self.assertEqual(session.posts[0]["lines"][0]["amount"], 9)

        with self.assertRaisesRegex(RuntimeError, "AWS_LZA 2026-7"):
            _raise_if_provider_failures([aws, azure])

    def test_empty_open_aws_month_still_posts_zero_lines(self):
        year, month = _open_month()
        session = RecordingSession()
        with patch("_finance_ingest._fetch_provider_rows", side_effect=RuntimeError("no non-zero rows")):
            result = _ingest_provider_period(session, "http://registry/lines", {}, "AWS_LZA", year, month)

        self.assertEqual(result["status"], "ok")
        self.assertEqual(session.posts[0]["lines"], [])
        self.assertNotIn("allowEmptyReplace", session.posts[0])

    def test_empty_closed_aws_month_does_not_post(self):
        session = RecordingSession()
        with patch("_finance_ingest._fetch_provider_rows", side_effect=RuntimeError("no non-zero rows")):
            result = _ingest_provider_period(session, "http://registry/lines", {}, "AWS_LZA", 2026, 4)

        self.assertEqual(result["status"], "fetch_failed")
        self.assertEqual(session.posts, [])

    def test_override_sends_allow_empty_replace(self):
        session = RecordingSession()
        ctx = {"allow_empty_replace": True}
        with patch("_finance_ingest._fetch_provider_rows", side_effect=RuntimeError("no non-zero rows")):
            result = _ingest_provider_period(session, "http://registry/lines", {}, "AWS_LZA", 2026, 4, ctx=ctx)

        self.assertEqual(result["status"], "ok")
        self.assertTrue(session.posts[0]["allowEmptyReplace"])

    def test_persist_timeout_is_recorded_not_raised(self):
        session = RaisingSession(requests.ReadTimeout("read timed out"))
        rows = [{"accountIdentifier": "sub-1", "serviceLine": "VM", "amount": 1, "currency": "CAD"}]
        with patch("_finance_ingest._fetch_provider_rows", return_value=rows):
            aws = _ingest_provider_period(session, "http://registry/lines", {}, "AWS_LZA", 2026, 7)
            azure = _ingest_provider_period(session, "http://registry/lines", {}, "AZURE", 2026, 7)

        self.assertEqual(aws["status"], "persist_failed")
        self.assertRegex(aws["error"], r"ReadTimeout")
        self.assertEqual(azure["status"], "persist_failed")
        self.assertEqual(len(session.posts), 2)


class AllowEmptyReplaceConfTests(unittest.TestCase):
    def test_only_literal_true_enables_override(self):
        self.assertTrue(allow_empty_replace_from_conf({"allow_empty_replace": True}))
        for value in ("false", "true", 1, "yes", None, False):
            self.assertFalse(allow_empty_replace_from_conf({"allow_empty_replace": value}), value)
        self.assertFalse(allow_empty_replace_from_conf({}))
        self.assertFalse(allow_empty_replace_from_conf(None))


class TimeBudgetTests(unittest.TestCase):
    def test_exhausted_budget_skips_without_fetching_or_posting(self):
        session = RecordingSession()
        ctx = {"deadline": time.monotonic() + 10}
        with patch("_finance_ingest._fetch_provider_rows") as fetch:
            result = _ingest_provider_period(session, "http://registry/lines", {}, "AZURE", 2026, 7, ctx=ctx)

        fetch.assert_not_called()
        self.assertEqual(result["status"], "skipped")
        self.assertEqual(session.posts, [])
        with self.assertRaisesRegex(RuntimeError, "AZURE 2026-7"):
            _raise_if_provider_failures([result])

    def test_persist_timeout_is_capped_by_remaining_budget(self):
        self.assertEqual(_persist_timeout(None), 540)
        capped = _persist_timeout(time.monotonic() + 200)
        self.assertLessEqual(capped, 170)
        self.assertGreater(capped, 160)

    def test_post_passes_budgeted_timeout(self):
        timeouts = []

        class TimeoutSession(RecordingSession):
            def post(self, url, headers=None, json=None, timeout=None):
                timeouts.append(timeout)
                return super().post(url, headers=headers, json=json, timeout=timeout)

        rows = [{"accountIdentifier": "sub-1", "serviceLine": "VM", "amount": 1, "currency": "CAD"}]
        ctx = {"deadline": time.monotonic() + 300}
        with patch("_finance_ingest._fetch_provider_rows", return_value=rows):
            result = _ingest_provider_period(TimeoutSession(), "http://registry/lines", {}, "AZURE", 2026, 7, ctx=ctx)

        self.assertEqual(result["status"], "ok")
        self.assertLessEqual(timeouts[0], 270)


class FetchBudgetTests(unittest.TestCase):
    def test_fetch_budget_error_is_recorded_as_skipped(self):
        session = RecordingSession()
        ctx = {"deadline": time.monotonic() + 600}
        with patch("_finance_ingest._fetch_provider_rows", side_effect=BudgetExhaustedError("during the fetch")):
            result = _ingest_provider_period(session, "http://registry/lines", {}, "AZURE", 2026, 7, ctx=ctx)

        self.assertEqual(result["status"], "skipped")
        self.assertEqual(session.posts, [])

    def test_slow_fetch_that_uses_the_budget_does_not_start_a_save(self):
        session = RecordingSession()
        clock = {"now": 1000.0}
        ctx = {"deadline": 1600.0}
        rows = [{"accountIdentifier": "sub-1", "serviceLine": "VM", "amount": 1, "currency": "CAD"}]

        def slow_fetch(provider, year, month, fetch_ctx=None):
            clock["now"] = 1595.0  # the fetch consumed almost all of the budget
            return rows

        with (
            patch("_finance_budget.time.monotonic", side_effect=lambda: clock["now"]),
            patch("_finance_ingest._fetch_provider_rows", side_effect=slow_fetch),
        ):
            result = _ingest_provider_period(session, "http://registry/lines", {}, "AZURE", 2026, 7, ctx=ctx)

        self.assertEqual(result["status"], "skipped")
        self.assertRegex(result["error"], "before saving")
        self.assertEqual(session.posts, [])

    def test_azure_query_stops_before_posting_when_budget_is_gone(self):
        deadline = time.monotonic() + 5
        with patch("_azure_cost_query.requests.post") as post:
            with self.assertRaises(BudgetExhaustedError):
                _post_azure_cost_query("https://example/query", "token", {}, deadline=deadline)
        post.assert_not_called()

    def test_azure_request_timeout_is_capped_by_budget(self):
        response = DummyResponse()
        with patch("_azure_cost_query.requests.post", return_value=response) as post:
            _post_azure_cost_query("https://example/query", "token", {}, deadline=time.monotonic() + 100)
        # 100s left minus the 30s margin, below the usual 120s request timeout.
        self.assertLessEqual(post.call_args.kwargs["timeout"], 70)
        self.assertGreater(post.call_args.kwargs["timeout"], 60)


class TriggerTests(unittest.TestCase):
    def test_live_ingest_requires_billing_env(self):
        with self.assertRaisesRegex(ValueError, "billing_env"):
            trigger_finance_ingest("http://registry", "http://kc", "realm", "id", "secret")


CREDENTIAL_ENV_KEYS = [
    "FINANCE_ALLOW_DEFAULT_CREDENTIALS",
    "FINANCE_AWS_REGION",
    "FINANCE_AZURE_COST_SCOPE",
    "AZURE_ACCESS_TOKEN",
    "AZURE_TENANT_ID",
    "AZURE_CLIENT_ID",
    "AZURE_CLIENT_SECRET",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
] + [
    f"{env}_FINANCE_{name}"
    for env in ("TEST", "PROD")
    for name in (
        "AWS_ACCESS_KEY_ID",
        "AWS_SECRET_ACCESS_KEY",
        "AWS_REGION",
        "AZURE_TENANT_ID",
        "AZURE_CLIENT_ID",
        "AZURE_CLIENT_SECRET",
        "AZURE_COST_SCOPE",
    )
]


def _clean_env(**values):
    env = {key: value for key, value in os.environ.items() if key not in CREDENTIAL_ENV_KEYS}
    env.update(values)
    return patch.dict(os.environ, env, clear=True)


class BillingCredentialTests(unittest.TestCase):
    def test_test_and_prod_read_their_own_prefixed_keys(self):
        with _clean_env(
            TEST_FINANCE_AWS_ACCESS_KEY_ID="forge-key",
            TEST_FINANCE_AWS_SECRET_ACCESS_KEY="forge-secret",  # pragma: allowlist secret
            PROD_FINANCE_AWS_ACCESS_KEY_ID="live-key",
            PROD_FINANCE_AWS_SECRET_ACCESS_KEY="live-secret",  # pragma: allowlist secret
            PROD_FINANCE_AZURE_TENANT_ID="live-tenant",
            PROD_FINANCE_AZURE_CLIENT_ID="live-client",
            PROD_FINANCE_AZURE_CLIENT_SECRET="live-sp-secret",  # pragma: allowlist secret
            PROD_FINANCE_AZURE_COST_SCOPE="live-mg",
        ):
            test_aws = aws_billing_credentials("TEST")
            prod_aws = aws_billing_credentials("PROD")
            prod_azure = azure_billing_credentials("PROD")

        self.assertEqual(test_aws.client_kwargs()["aws_access_key_id"], "forge-key")
        self.assertEqual(prod_aws.client_kwargs()["aws_access_key_id"], "live-key")
        self.assertEqual(prod_aws.region, "us-east-1")
        self.assertEqual(prod_azure.cost_scope, "live-mg")
        self.assertEqual(prod_azure.client_id, "live-client")

    def test_missing_prefixed_keys_never_fall_back_to_shared_keys(self):
        with _clean_env(
            AWS_ACCESS_KEY_ID="shared",
            AWS_SECRET_ACCESS_KEY="shared",  # pragma: allowlist secret
            AZURE_TENANT_ID="shared",
            AZURE_CLIENT_ID="shared",
            AZURE_CLIENT_SECRET="shared",  # pragma: allowlist secret
            FINANCE_AZURE_COST_SCOPE="shared",
            TEST_FINANCE_AZURE_COST_SCOPE="forge-mg",
        ):
            with self.assertRaisesRegex(MissingBillingCredentialsError, "PROD_FINANCE_AWS_ACCESS_KEY_ID"):
                aws_billing_credentials("PROD")
            with self.assertRaisesRegex(MissingBillingCredentialsError, "TEST_FINANCE_AZURE_CLIENT_SECRET"):
                azure_billing_credentials("TEST")

    def test_local_opt_in_uses_default_chain_and_az_token(self):
        with _clean_env(
            FINANCE_ALLOW_DEFAULT_CREDENTIALS="1",
            AZURE_ACCESS_TOKEN="az-cli-token",
            FINANCE_AZURE_COST_SCOPE="forge-mg",
        ):
            aws = aws_billing_credentials("TEST")
            azure = azure_billing_credentials("TEST")

        self.assertTrue(aws.use_default_chain)
        self.assertNotIn("aws_access_key_id", aws.client_kwargs())
        self.assertEqual(azure.access_token, "az-cli-token")
        self.assertEqual(azure.cost_scope, "forge-mg")

    def test_blank_prefix_is_rejected(self):
        with _clean_env():
            with self.assertRaises(ValueError):
                aws_billing_credentials("")


class CalendarMonthTests(unittest.TestCase):
    def test_current_and_previous_complete(self):
        today = datetime(2026, 8, 15, tzinfo=timezone.utc)
        self.assertEqual(current_calendar_month(today), (2026, 8))
        self.assertEqual(previous_complete_month(today), (2026, 7))


class ToIngestLinesTests(unittest.TestCase):
    def test_rejects_unsupported_currency(self):
        row = {"accountIdentifier": "a", "serviceLine": "x", "amount": 1, "currency": "EUR"}
        with self.assertRaisesRegex(RuntimeError, "EUR"):
            _to_ingest_lines([row])


class DevDataTests(unittest.TestCase):
    def test_dev_fetch_rows_uses_registry_account_ids_and_skips_cloud_fetch(self):
        session = RecordingSession()
        ids = {"AWS_LZA": ["111122223333"], "AZURE": []}
        with (
            patch("_finance_ingest._fetch_provider_rows") as fetch,
            patch("_finance_ingest_dev_data.fetch_registry_account_ids", return_value=ids) as registry,
        ):
            fetch_rows = make_dev_fetch_rows()
            ctx = {"session": session, "base_url": "http://registry", "headers": {}}
            aws = _ingest_provider_period(session, "http://registry/lines", {}, "AWS_LZA", 2026, 9, fetch_rows, ctx)
            azure = _ingest_provider_period(session, "http://registry/lines", {}, "AZURE", 2026, 9, fetch_rows, ctx)

        fetch.assert_not_called()
        registry.assert_called_once()
        self.assertEqual(aws["status"], "ok")
        self.assertEqual(azure["status"], "ok")
        self.assertEqual(session.posts[0]["lines"][0]["accountIdentifier"], "111122223333")
        self.assertGreater(session.posts[0]["lines"][0]["amount"], 0)
        self.assertEqual(session.posts[1]["lines"], [])

    def test_default_fetch_is_real_cloud_apis(self):
        session = RecordingSession()
        with patch("_finance_ingest._fetch_provider_rows", return_value=[]) as fetch:
            _ingest_provider_period(session, "http://registry/lines", {}, "AZURE", 2026, 7)
        fetch.assert_called_once()

    def test_dev_rows_are_empty_without_ids(self):
        self.assertEqual(generate_dev_rows("AZURE", 2026, 7, []), [])

    def test_dev_rows_are_deterministic_and_varied(self):
        ids = [f"{100000000000 + i}" for i in range(40)]
        now = datetime(2026, 9, 15, tzinfo=timezone.utc)
        first = generate_dev_rows("AWS_LZA", 2026, 9, ids, now=now)
        second = generate_dev_rows("AWS_LZA", 2026, 9, ids, now=now)
        self.assertEqual(first, second)

        services = {row["serviceLine"] for row in first}
        self.assertGreater(len(services), 8)
        self.assertTrue(all(row["currency"] == "USD" for row in first))
        per_account = {}
        for row in first:
            per_account.setdefault(row["accountIdentifier"], []).append(row["amount"])
        self.assertGreater(len(per_account), 30)
        self.assertTrue(all(len(amounts) >= 2 for amounts in per_account.values()))
        totals = sorted(sum(amounts) for amounts in per_account.values())
        self.assertGreater(totals[-1] / max(totals[0], 1), 2)

        azure = generate_dev_rows("AZURE", 2026, 9, ids, now=now)
        self.assertTrue(all(row["currency"] == "CAD" for row in azure))
        self.assertTrue({row["serviceLine"] for row in azure}.isdisjoint(services))

    def test_dev_rows_most_accounts_existed_in_april_few_onboard_later(self):
        ids = [f"{100000000000 + i}" for i in range(80)]
        now = datetime(2026, 9, 15, tzinfo=timezone.utc)
        april = {row["accountIdentifier"] for row in generate_dev_rows("AZURE", 2026, 4, ids, now=now)}
        july = {row["accountIdentifier"] for row in generate_dev_rows("AZURE", 2026, 7, ids, now=now)}
        september = {row["accountIdentifier"] for row in generate_dev_rows("AZURE", 2026, 9, ids, now=now)}
        self.assertGreater(len(april), 60)
        self.assertGreaterEqual(len(july), len(april) - 5)
        self.assertGreaterEqual(len(september), len(july) - 5)
        self.assertLess(len(april), len(september))

    def test_dev_rows_prorate_current_month(self):
        ids = ["111122223333"]
        late = generate_dev_rows("AWS_LZA", 2026, 9, ids, now=datetime(2026, 9, 28, tzinfo=timezone.utc))
        early = generate_dev_rows("AWS_LZA", 2026, 9, ids, now=datetime(2026, 9, 3, tzinfo=timezone.utc))
        self.assertGreater(sum(abs(r["amount"]) for r in late), sum(abs(r["amount"]) for r in early) * 5)

    def test_account_ids_flatten_v1_products_by_provider(self):
        products = [
            {
                "licencePlate": "abc123",
                "provider": "AWS_LZA",
                "accountId": [
                    {"provider": "AWS_LZA", "accountIdentifier": "111122223333", "environment": "production"},
                    {"provider": "AWS_LZA", "accountIdentifier": " 111122223333 "},
                    {"provider": "AWS_LZA", "accountIdentifier": "444455556666", "environment": "development"},
                ],
            },
            {
                "licencePlate": "def456",
                "provider": "AZURE",
                "accountId": [{"provider": "AZURE", "accountIdentifier": "sub-1"}],
            },
            {
                "licencePlate": "ghi789",
                "provider": "AWS",
                "accountId": [{"provider": "AWS", "accountIdentifier": "classic"}],
            },
            {"licencePlate": "jkl012", "provider": "AZURE", "accountId": []},
            "not-a-product",
        ]
        ids = account_ids_from_products(products)
        self.assertEqual(ids, {"AWS_LZA": ["111122223333", "444455556666"], "AZURE": ["sub-1"]})


if __name__ == "__main__":
    unittest.main()
