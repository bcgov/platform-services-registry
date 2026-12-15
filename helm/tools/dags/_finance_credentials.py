"""Per-environment billing credentials for finance ingest.

Test (Forge) and prod (live landing zone) DAGs run in the same tools Airflow and
share one `airflow-variables` secret, so each DAG reads its own prefixed keys:

    {PREFIX}_FINANCE_AWS_ACCESS_KEY_ID / _SECRET_ACCESS_KEY / _REGION
    {PREFIX}_FINANCE_AZURE_TENANT_ID / _CLIENT_ID / _CLIENT_SECRET / _COST_SCOPE

Missing prefixed keys fail the provider. There is no fallback to unprefixed
variables in the cluster, so a prod run can never read Forge billing (or the
reverse). Local Airflow sets FINANCE_ALLOW_DEFAULT_CREDENTIALS=1 to use the
host `aws sso` profile and `az login` token instead.
"""

from __future__ import annotations

import os
from dataclasses import dataclass

DEFAULT_AWS_REGION = "us-east-1"
ALLOW_DEFAULT_CREDENTIALS_ENV = "FINANCE_ALLOW_DEFAULT_CREDENTIALS"


class MissingBillingCredentialsError(RuntimeError):
    pass


@dataclass(frozen=True)
class AwsBillingCredentials:
    region: str
    access_key_id: str = ""
    secret_access_key: str = ""
    use_default_chain: bool = False

    def client_kwargs(self) -> dict:
        kwargs = {"region_name": self.region}
        if not self.use_default_chain:
            kwargs["aws_access_key_id"] = self.access_key_id
            kwargs["aws_secret_access_key"] = self.secret_access_key
        return kwargs


@dataclass(frozen=True)
class AzureBillingCredentials:
    cost_scope: str
    tenant_id: str = ""
    client_id: str = ""
    client_secret: str = ""
    access_token: str = ""


def _env(name: str) -> str:
    return (os.getenv(name) or "").strip()


def _require(names: list[str], label: str) -> dict[str, str]:
    values = {name: _env(name) for name in names}
    missing = [name for name, value in values.items() if not value]
    if missing:
        raise MissingBillingCredentialsError(
            f"{label} billing credentials are not configured. Missing: {', '.join(missing)}"
        )
    return values


def default_credentials_allowed() -> bool:
    return _env(ALLOW_DEFAULT_CREDENTIALS_ENV).lower() in ("1", "true", "yes")


def _normalize_prefix(prefix: str) -> str:
    cleaned = (prefix or "").strip().upper().rstrip("_")
    if not cleaned:
        raise ValueError("A billing credential prefix (TEST or PROD) is required for live finance ingest")
    return cleaned


def aws_billing_credentials(prefix: str) -> AwsBillingCredentials:
    env = _normalize_prefix(prefix)
    key_name = f"{env}_FINANCE_AWS_ACCESS_KEY_ID"
    secret_name = f"{env}_FINANCE_AWS_SECRET_ACCESS_KEY"
    region = _env(f"{env}_FINANCE_AWS_REGION") or _env("FINANCE_AWS_REGION") or DEFAULT_AWS_REGION

    if default_credentials_allowed() and not _env(key_name) and not _env(secret_name):
        return AwsBillingCredentials(region=region, use_default_chain=True)

    values = _require([key_name, secret_name], f"{env} AWS_LZA")
    return AwsBillingCredentials(
        region=region,
        access_key_id=values[key_name],
        secret_access_key=values[secret_name],
    )


def azure_billing_credentials(prefix: str) -> AzureBillingCredentials:
    env = _normalize_prefix(prefix)
    names = [
        f"{env}_FINANCE_AZURE_TENANT_ID",
        f"{env}_FINANCE_AZURE_CLIENT_ID",
        f"{env}_FINANCE_AZURE_CLIENT_SECRET",
        f"{env}_FINANCE_AZURE_COST_SCOPE",
    ]

    if default_credentials_allowed() and not any(_env(name) for name in names):
        scope = _env("FINANCE_AZURE_COST_SCOPE")
        if not scope:
            raise MissingBillingCredentialsError("FINANCE_AZURE_COST_SCOPE is required for estate Azure ingest.")
        return AzureBillingCredentials(
            cost_scope=scope,
            tenant_id=_env("AZURE_TENANT_ID"),
            client_id=_env("AZURE_CLIENT_ID"),
            client_secret=_env("AZURE_CLIENT_SECRET"),
            access_token=_env("AZURE_ACCESS_TOKEN"),
        )

    values = _require(names, f"{env} Azure")
    return AzureBillingCredentials(
        tenant_id=values[names[0]],
        client_id=values[names[1]],
        client_secret=values[names[2]],
        cost_scope=values[names[3]],
    )
