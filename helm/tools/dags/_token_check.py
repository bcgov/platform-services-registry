import os
from typing import Any, Optional, Sequence

import requests

TOKEN_REQUEST_TIMEOUT_SECONDS = 30
TOKEN_CHECK_TIMEOUT_SECONDS = 60


def is_all_booleans_true(data: Any, path: str = "") -> bool:
    if isinstance(data, dict):
        for key, value in data.items():
            full_path = f"{path}.{key}" if path else key
            if not is_all_booleans_true(value, full_path):
                return False
        return True
    elif isinstance(data, bool):
        return data
    else:
        return False


def _first_env_value(env_vars: Sequence[str], default: Optional[str] = None) -> Optional[str]:
    for name in env_vars:
        if not name:
            continue
        value = os.getenv(name)
        if value:
            return value
    return default


def _first_env_pair(
    id_env_vars: Sequence[str],
    secret_env_vars: Sequence[str],
) -> tuple[Optional[str], Optional[str]]:
    if len(id_env_vars) == len(secret_env_vars):
        for id_var, secret_var in zip(id_env_vars, secret_env_vars):
            if not id_var or not secret_var:
                continue
            client_id = os.getenv(id_var)
            client_secret = os.getenv(secret_var)
            if client_id and client_secret:
                return client_id, client_secret
        return None, None

    return _first_env_value(id_env_vars), _first_env_value(secret_env_vars)


def _request_keycloak_access_token(
    kc_auth_url: str,
    kc_realm: str,
    kc_client_id: str,
    kc_client_secret: str,
) -> str:
    token_url = f"{kc_auth_url.rstrip('/')}/realms/{kc_realm}/protocol/openid-connect/token"
    response = requests.post(
        token_url,
        data={
            "grant_type": "client_credentials",
            "client_id": kc_client_id,
            "client_secret": kc_client_secret,
        },
        timeout=TOKEN_REQUEST_TIMEOUT_SECONDS,
    )
    response.raise_for_status()
    try:
        token_data = response.json()
    except ValueError as exc:
        raise ValueError("Failed to parse Keycloak token response") from exc

    access_token = token_data.get("access_token") if isinstance(token_data, dict) else None
    if not isinstance(access_token, str) or not access_token:
        raise ValueError("Keycloak token response missing access_token")

    return access_token


def call_token_check_api(
    base_url: str,
    kc_auth_url: Optional[str] = None,
    kc_realm: Optional[str] = None,
    kc_client_id: Optional[str] = None,
    kc_client_secret: Optional[str] = None,
    headers: Optional[dict[str, str]] = None,
):
    token_check_url = f"{base_url.rstrip('/')}/api/token-check"
    request_headers = dict(headers) if headers else {}

    has_authorization = any(key.lower() == "authorization" for key in request_headers)
    if not has_authorization and any((kc_auth_url, kc_realm, kc_client_id, kc_client_secret)):
        if not all((kc_auth_url, kc_realm, kc_client_id, kc_client_secret)):
            raise ValueError("Incomplete Keycloak service account configuration for token check API")
        access_token = _request_keycloak_access_token(
            kc_auth_url=kc_auth_url,
            kc_realm=kc_realm,
            kc_client_id=kc_client_id,
            kc_client_secret=kc_client_secret,
        )
        request_headers["Authorization"] = f"Bearer {access_token}"

    response = requests.get(
        token_check_url,
        headers=request_headers or None,
        timeout=TOKEN_CHECK_TIMEOUT_SECONDS,
    )

    if response.status_code != 200:
        response.raise_for_status()

    try:
        data = response.json()
    except ValueError as exc:
        raise ValueError("Failed to parse JSON response") from exc

    if not is_all_booleans_true(data):
        raise ValueError("One or more credentials or token checks failed")

    print("All credential and token checks passed successfully.")


def call_token_check_api_from_env(
    default_base_url: str,
    default_kc_auth_url: str,
    default_kc_realm: str,
    client_id_env_vars: Sequence[str],
    client_secret_env_vars: Sequence[str],
    base_url_env_var: Optional[str] = None,
    kc_auth_url_env_var: Optional[str] = None,
    kc_realm_env_var: Optional[str] = None,
):
    base_url = _first_env_value([base_url_env_var] if base_url_env_var else (), default_base_url)
    kc_auth_url = _first_env_value([kc_auth_url_env_var] if kc_auth_url_env_var else (), default_kc_auth_url)
    kc_realm = _first_env_value([kc_realm_env_var] if kc_realm_env_var else (), default_kc_realm)
    kc_client_id, kc_client_secret = _first_env_pair(client_id_env_vars, client_secret_env_vars)

    if not kc_client_id or not kc_client_secret:
        raise ValueError(
            "Missing Keycloak service account credentials for token check API "
            f"(checked {', '.join(client_id_env_vars)} and {', '.join(client_secret_env_vars)})"
        )

    return call_token_check_api(
        base_url=base_url,
        kc_auth_url=kc_auth_url,
        kc_realm=kc_realm,
        kc_client_id=kc_client_id,
        kc_client_secret=kc_client_secret,
    )
