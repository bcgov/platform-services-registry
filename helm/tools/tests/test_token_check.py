import ast
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import requests

DAGS = Path(__file__).resolve().parents[1] / "dags"
if str(DAGS) not in sys.path:
    sys.path.insert(0, str(DAGS))

from _token_check import (  # noqa: E402
    TOKEN_CHECK_TIMEOUT_SECONDS,
    TOKEN_REQUEST_TIMEOUT_SECONDS,
    call_token_check_api,
    call_token_check_api_from_env,
    is_all_booleans_true,
)


class FakeResponse:
    def __init__(self, status_code=200, json_data=None, json_error=None):
        self.status_code = status_code
        self._json_data = json_data
        self._json_error = json_error

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f"HTTP {self.status_code}")

    def json(self):
        if self._json_error is not None:
            raise self._json_error
        return self._json_data


class TokenCheckHelperTests(unittest.TestCase):
    def test_is_all_booleans_true_handles_nested_dicts(self):
        self.assertTrue(is_all_booleans_true({"a": True, "b": {"c": True}}))
        self.assertFalse(is_all_booleans_true({"a": True, "b": {"c": False}}))
        self.assertFalse(is_all_booleans_true({"a": "true"}))

    def test_call_token_check_api_fetches_bearer_token_and_sends_auth_header(self):
        token_resp = FakeResponse(status_code=200, json_data={"access_token": "kc-access-token"})
        check_resp = FakeResponse(status_code=200, json_data={"keycloak": True, "fabric": True})

        with (
            patch("_token_check.requests.post", return_value=token_resp) as mock_post,
            patch("_token_check.requests.get", return_value=check_resp) as mock_get,
        ):
            call_token_check_api(
                base_url="https://dev-pltsvc.example.test/",
                kc_auth_url="https://dev.loginproxy.example.test/auth/",
                kc_realm="platform-services",
                kc_client_id="z_pltsvc-tsa-check",
                kc_client_secret="test-sa-secret",  # pragma: allowlist secret
            )

        mock_post.assert_called_once_with(
            "https://dev.loginproxy.example.test/auth/realms/platform-services/protocol/openid-connect/token",
            data={
                "grant_type": "client_credentials",
                "client_id": "z_pltsvc-tsa-check",
                "client_secret": "test-sa-secret",  # pragma: allowlist secret
            },
            allow_redirects=False,
            timeout=TOKEN_REQUEST_TIMEOUT_SECONDS,
        )
        mock_get.assert_called_once_with(
            "https://dev-pltsvc.example.test/api/token-check",
            headers={"Authorization": "Bearer kc-access-token"},
            timeout=TOKEN_CHECK_TIMEOUT_SECONDS,
        )

    def test_call_token_check_api_raises_on_non_200_response(self):
        token_resp = FakeResponse(status_code=200, json_data={"access_token": "kc-access-token"})
        check_resp = FakeResponse(status_code=401, json_data={"message": "unauthorized"})

        with (
            patch("_token_check.requests.post", return_value=token_resp),
            patch("_token_check.requests.get", return_value=check_resp),
            self.assertRaises(requests.HTTPError),
        ):
            call_token_check_api(
                base_url="https://dev-pltsvc.example.test",
                kc_auth_url="https://dev.loginproxy.example.test/auth",
                kc_realm="platform-services",
                kc_client_id="z_pltsvc-tsa-check",
                kc_client_secret="test-sa-secret",  # pragma: allowlist secret
            )

    def test_call_token_check_api_raises_when_any_check_is_false(self):
        check_resp = FakeResponse(status_code=200, json_data={"keycloak": True, "fabric": False})

        with (
            patch("_token_check.requests.get", return_value=check_resp),
            self.assertRaisesRegex(ValueError, "One or more credentials or token checks failed"),
        ):
            call_token_check_api(
                base_url="https://dev-pltsvc.example.test",
                headers={"Authorization": "Bearer explicit-token"},
            )

    def test_call_token_check_api_raises_on_invalid_json(self):
        check_resp = FakeResponse(status_code=200, json_error=ValueError("invalid json"))

        with (
            patch("_token_check.requests.get", return_value=check_resp),
            self.assertRaisesRegex(ValueError, "Failed to parse JSON response"),
        ):
            call_token_check_api(
                base_url="https://dev-pltsvc.example.test", headers={"Authorization": "Bearer explicit-token"}
            )

    def test_rejects_anonymous_checks(self):
        with patch("_token_check.requests.get") as mock_get, self.assertRaises(ValueError):
            call_token_check_api(base_url="https://dev-pltsvc.example.test")
        mock_get.assert_not_called()

    def test_rejects_empty_checks_and_unexpected_statuses(self):
        for status, data, error in [
            (200, {}, ValueError),
            (200, {"metrics": {}}, ValueError),
            (202, {"ok": True}, requests.HTTPError),
        ]:
            with (
                self.subTest(status=status, data=data),
                patch("_token_check.requests.get", return_value=FakeResponse(status, data)),
                self.assertRaises(error),
            ):
                call_token_check_api(
                    base_url="https://dev-pltsvc.example.test", headers={"Authorization": "Bearer explicit-token"}
                )

    def test_call_token_check_api_from_env_prefers_token_check_sa_and_falls_back_to_registry_sa(self):
        token_resp = FakeResponse(status_code=200, json_data={"access_token": "env-token"})
        check_resp = FakeResponse(status_code=200, json_data={"keycloak": True})
        env_kwargs = {
            "default_base_url": "https://dev-pltsvc.example.test",
            "base_url_env_var": "DEV_REGISTRY_BASE_URL",
            "default_kc_auth_url": "https://dev.loginproxy.example.test/auth",
            "kc_auth_url_env_var": "DEV_KEYCLOAK_AUTH_URL",
            "default_kc_realm": "platform-services",
            "kc_realm_env_var": "DEV_KEYCLOAK_REALM",
            "client_id_env_vars": ("DEV_TOKEN_CHECK_SA_ID", "DEV_REGISTRY_SA_ID"),
            "client_secret_env_vars": ("DEV_TOKEN_CHECK_SA_SECRET", "DEV_REGISTRY_SA_SECRET"),
        }

        env_fallback = {
            "DEV_REGISTRY_SA_ID": "z_pltsvc-tsa-registry",
            "DEV_REGISTRY_SA_SECRET": "registry-secret",  # pragma: allowlist secret
        }
        with (
            patch.dict(os.environ, env_fallback, clear=True),
            patch("_token_check.requests.post", return_value=token_resp) as mock_post,
            patch("_token_check.requests.get", return_value=check_resp) as mock_get,
        ):
            call_token_check_api_from_env(**env_kwargs)

        self.assertEqual(mock_post.call_args.kwargs["data"]["client_id"], "z_pltsvc-tsa-registry")
        self.assertEqual(mock_get.call_args.args[0], "https://dev-pltsvc.example.test/api/token-check")

        env_override = {
            "DEV_REGISTRY_BASE_URL": "https://override.example.test",
            "DEV_KEYCLOAK_AUTH_URL": "https://kc-override.example.test/auth",
            "DEV_KEYCLOAK_REALM": "custom-realm",
            "DEV_TOKEN_CHECK_SA_ID": "z_pltsvc-tsa-token-check",
            "DEV_TOKEN_CHECK_SA_SECRET": "token-check-secret",  # pragma: allowlist secret
            "DEV_REGISTRY_SA_ID": "z_pltsvc-tsa-registry",
            "DEV_REGISTRY_SA_SECRET": "registry-secret",  # pragma: allowlist secret
        }
        with (
            patch.dict(os.environ, env_override, clear=True),
            patch("_token_check.requests.post", return_value=token_resp) as mock_post_override,
            patch("_token_check.requests.get", return_value=check_resp) as mock_get_override,
        ):
            call_token_check_api_from_env(**env_kwargs)

        self.assertEqual(
            mock_post_override.call_args.args[0],
            "https://kc-override.example.test/auth/realms/custom-realm/protocol/openid-connect/token",
        )
        self.assertEqual(mock_post_override.call_args.kwargs["data"]["client_id"], "z_pltsvc-tsa-token-check")
        self.assertEqual(mock_get_override.call_args.args[0], "https://override.example.test/api/token-check")

    def test_call_token_check_api_from_env_does_not_mix_partial_sa_credentials(self):
        token_resp = FakeResponse(status_code=200, json_data={"access_token": "env-token"})
        check_resp = FakeResponse(status_code=200, json_data={"keycloak": True})
        env_partial = {
            "DEV_TOKEN_CHECK_SA_ID": "z_pltsvc-tsa-token-check",
            "DEV_REGISTRY_SA_ID": "z_pltsvc-tsa-registry",
            "DEV_REGISTRY_SA_SECRET": "registry-secret",  # pragma: allowlist secret
        }
        with (
            patch.dict(os.environ, env_partial, clear=True),
            patch("_token_check.requests.post", return_value=token_resp) as mock_post,
            patch("_token_check.requests.get", return_value=check_resp),
        ):
            call_token_check_api_from_env(
                default_base_url="https://dev-pltsvc.example.test",
                default_kc_auth_url="https://dev.loginproxy.example.test/auth",
                default_kc_realm="platform-services",
                client_id_env_vars=("DEV_TOKEN_CHECK_SA_ID", "DEV_REGISTRY_SA_ID"),
                client_secret_env_vars=("DEV_TOKEN_CHECK_SA_SECRET", "DEV_REGISTRY_SA_SECRET"),
            )

        self.assertEqual(mock_post.call_args.kwargs["data"]["client_id"], "z_pltsvc-tsa-registry")
        self.assertEqual(
            mock_post.call_args.kwargs["data"]["client_secret"],
            "registry-secret",  # pragma: allowlist secret
        )

    def test_call_token_check_api_respects_lowercase_authorization_header(self):
        check_resp = FakeResponse(status_code=200, json_data={"keycloak": True})
        with (
            patch("_token_check.requests.post") as mock_post,
            patch("_token_check.requests.get", return_value=check_resp) as mock_get,
        ):
            call_token_check_api(
                base_url="https://dev-pltsvc.example.test",
                kc_auth_url="https://dev.loginproxy.example.test/auth",
                kc_realm="platform-services",
                kc_client_id="z_pltsvc-tsa-check",
                kc_client_secret="test-sa-secret",  # pragma: allowlist secret
                headers={"authorization": "Bearer explicit-token"},
            )

        mock_post.assert_not_called()
        mock_get.assert_called_once_with(
            "https://dev-pltsvc.example.test/api/token-check",
            headers={"authorization": "Bearer explicit-token"},
            timeout=TOKEN_CHECK_TIMEOUT_SECONDS,
        )

    def test_call_token_check_api_from_env_raises_when_credentials_missing(self):
        with (
            patch.dict(os.environ, {}, clear=True),
            self.assertRaisesRegex(ValueError, "Missing Keycloak service account credentials"),
        ):
            call_token_check_api_from_env(
                default_base_url="https://dev-pltsvc.example.test",
                default_kc_auth_url="https://dev.loginproxy.example.test/auth",
                default_kc_realm="platform-services",
                client_id_env_vars=("DEV_TOKEN_CHECK_SA_ID", "DEV_REGISTRY_SA_ID"),
                client_secret_env_vars=("DEV_TOKEN_CHECK_SA_SECRET", "DEV_REGISTRY_SA_SECRET"),
            )


class TokenValidityDagParseTimeTests(unittest.TestCase):
    DAG_FILES = (
        "token_validity_check_dev.py",
        "token_validity_check_test.py",
        "token_validity_check_prod.py",
    )

    def test_dags_do_not_read_env_at_parse_time(self):
        for filename in self.DAG_FILES:
            dag_path = DAGS / filename
            source = dag_path.read_text(encoding="utf-8")
            tree = ast.parse(source, filename=str(dag_path))

            for node in ast.walk(tree):
                if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.value.id == "os":
                    self.assertNotIn(
                        node.attr,
                        ("getenv", "environ"),
                        f"{filename} must not read os.{node.attr} at DAG parse time",
                    )

            assert "call_token_check_api_from_env" in source, f"{filename} must use call_token_check_api_from_env"


if __name__ == "__main__":
    unittest.main()
