"""Tests for Airflow Helm security defaults and deferred DAG secret resolution."""

from __future__ import annotations

import ast
import importlib
import importlib.util
import inspect
import sys
import types
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
import yaml

TOOLS_DIR = Path(__file__).resolve().parents[1]
DAGS_DIR = TOOLS_DIR / "dags"
VALUES_PATH = TOOLS_DIR / "values.yaml"
JOB_TEMPLATE_PATH = TOOLS_DIR / "templates" / "job.yaml"

if str(DAGS_DIR) not in sys.path:
    sys.path.insert(0, str(DAGS_DIR))


def _is_env_read_node(node: ast.AST) -> bool:
    """Return True if an AST node represents os.getenv(...) or os.environ[...] / os.environ.get(...)."""
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
        if isinstance(node.func.value, ast.Name) and node.func.value.id == "os" and node.func.attr == "getenv":
            return True
        if (
            isinstance(node.func.value, ast.Attribute)
            and isinstance(node.func.value.value, ast.Name)
            and node.func.value.value.id == "os"
            and node.func.value.attr == "environ"
            and node.func.attr in {"get", "pop"}
        ):
            return True
    if isinstance(node, ast.Subscript) and isinstance(node.value, ast.Attribute):
        if isinstance(node.value.value, ast.Name) and node.value.value.id == "os" and node.value.attr == "environ":
            return True
    return False


def _find_parse_time_env_reads(tree: ast.AST) -> list[int]:
    """Find line numbers of any env reads executed outside function/method bodies."""
    violations: list[int] = []

    def visit(node: ast.AST, in_function: bool) -> None:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            for child in ast.iter_child_nodes(node):
                visit(child, True)
            return

        if not in_function and _is_env_read_node(node):
            violations.append(getattr(node, "lineno", 0))

        for child in ast.iter_child_nodes(node):
            visit(child, in_function)

    visit(tree, False)
    return violations


def _find_operator_env_reads(tree: ast.AST) -> list[tuple[str, int]]:
    """Find any os.getenv / os.environ calls inside op_kwargs or env_vars keyword arguments."""
    violations: list[tuple[str, int]] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        for kw in node.keywords:
            if kw.arg not in {"op_kwargs", "env_vars"}:
                continue
            for sub in ast.walk(kw.value):
                if _is_env_read_node(sub):
                    violations.append((kw.arg, getattr(sub, "lineno", 0)))
    return violations


def _install_runtime_stubs(monkeypatch: pytest.MonkeyPatch):
    """Install lightweight stubs for Airflow / Kubernetes / Mongo / Azure packages not installed locally."""
    captured_operators: list[dict] = []

    class DummyDAG:
        def __init__(self, **kwargs):
            self.kwargs = kwargs
            self.dag_id = kwargs.get("dag_id")

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

    class DummyOperator:
        def __init__(self, **kwargs):
            self.kwargs = kwargs
            captured_operators.append({"operator": type(self).__name__, "kwargs": kwargs})

        def __rshift__(self, other):
            return other

        def __rrshift__(self, other):
            return self

    class DummyPythonOperator(DummyOperator):
        pass

    class DummyKubernetesPodOperator(DummyOperator):
        pass

    class DummyTriggerRule:
        ALL_DONE = "all_done"

    class DummyK8sObject:
        def __init__(self, **kwargs):
            for key, value in kwargs.items():
                setattr(self, key, value)
            self._kwargs = kwargs

    airflow_mod = types.ModuleType("airflow")
    airflow_mod.DAG = DummyDAG

    airflow_ops = types.ModuleType("airflow.operators")
    airflow_ops_python = types.ModuleType("airflow.operators.python")
    airflow_ops_python.PythonOperator = DummyPythonOperator

    airflow_providers = types.ModuleType("airflow.providers")
    airflow_providers_mongo = types.ModuleType("airflow.providers.mongo")
    airflow_providers_mongo_hooks = types.ModuleType("airflow.providers.mongo.hooks")
    airflow_providers_mongo_hooks_mongo = types.ModuleType("airflow.providers.mongo.hooks.mongo")
    airflow_providers_mongo_hooks_mongo.MongoHook = MagicMock()

    airflow_providers_cncf = types.ModuleType("airflow.providers.cncf")
    airflow_providers_cncf_k8s = types.ModuleType("airflow.providers.cncf.kubernetes")
    airflow_providers_cncf_k8s_ops = types.ModuleType("airflow.providers.cncf.kubernetes.operators")
    airflow_providers_cncf_k8s_ops_pod = types.ModuleType("airflow.providers.cncf.kubernetes.operators.pod")
    airflow_providers_cncf_k8s_ops_pod.KubernetesPodOperator = DummyKubernetesPodOperator

    airflow_utils = types.ModuleType("airflow.utils")
    airflow_utils_trigger = types.ModuleType("airflow.utils.trigger_rule")
    airflow_utils_trigger.TriggerRule = DummyTriggerRule

    k8s_mod = types.ModuleType("kubernetes")
    k8s_client = types.ModuleType("kubernetes.client")
    for cls_name in (
        "V1EnvVar",
        "V1EnvVarSource",
        "V1PersistentVolumeClaimVolumeSource",
        "V1ResourceRequirements",
        "V1SecretKeySelector",
        "V1Volume",
        "V1VolumeMount",
    ):
        setattr(k8s_client, cls_name, type(cls_name, (DummyK8sObject,), {}))

    bson_mod = types.ModuleType("bson")
    bson_objectid = types.ModuleType("bson.objectid")
    bson_objectid.ObjectId = MagicMock()

    mailchimp_mod = types.ModuleType("mailchimp_marketing")
    mailchimp_mod.Client = MagicMock()
    mailchimp_api = types.ModuleType("mailchimp_marketing.api_client")
    mailchimp_api.ApiClientError = Exception

    azure_mod = types.ModuleType("azure")
    azure_identity = types.ModuleType("azure.identity")
    azure_identity.CertificateCredential = MagicMock()
    azure_identity.ClientSecretCredential = MagicMock()

    jinja2_mod = types.ModuleType("jinja2")
    jinja2_mod.Environment = MagicMock()
    jinja2_mod.FileSystemLoader = MagicMock()
    jinja2_mod.select_autoescape = MagicMock()

    stubs = {
        "airflow": airflow_mod,
        "airflow.operators": airflow_ops,
        "airflow.operators.python": airflow_ops_python,
        "airflow.providers": airflow_providers,
        "airflow.providers.mongo": airflow_providers_mongo,
        "airflow.providers.mongo.hooks": airflow_providers_mongo_hooks,
        "airflow.providers.mongo.hooks.mongo": airflow_providers_mongo_hooks_mongo,
        "airflow.providers.cncf": airflow_providers_cncf,
        "airflow.providers.cncf.kubernetes": airflow_providers_cncf_k8s,
        "airflow.providers.cncf.kubernetes.operators": airflow_providers_cncf_k8s_ops,
        "airflow.providers.cncf.kubernetes.operators.pod": airflow_providers_cncf_k8s_ops_pod,
        "airflow.utils": airflow_utils,
        "airflow.utils.trigger_rule": airflow_utils_trigger,
        "kubernetes": k8s_mod,
        "kubernetes.client": k8s_client,
        "bson": bson_mod,
        "bson.objectid": bson_objectid,
        "mailchimp_marketing": mailchimp_mod,
        "mailchimp_marketing.api_client": mailchimp_api,
        "azure": azure_mod,
        "azure.identity": azure_identity,
        "jinja2": jinja2_mod,
    }
    for name, module in stubs.items():
        monkeypatch.setitem(sys.modules, name, module)

    for helper_file in DAGS_DIR.glob("_*.py"):
        monkeypatch.delitem(sys.modules, helper_file.stem, raising=False)

    return captured_operators


def _load_module_fresh(module_name: str, file_path: Path):
    spec = importlib.util.spec_from_file_location(module_name, file_path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _all_dag_python_files() -> list[Path]:
    return sorted(DAGS_DIR.glob("*.py"))


def _dag_definition_files() -> list[Path]:
    return sorted(p for p in DAGS_DIR.glob("*.py") if not p.name.startswith("_"))


@pytest.mark.parametrize("py_file", _all_dag_python_files(), ids=lambda p: p.name)
def test_no_parse_time_env_reads_in_dag_files(py_file: Path):
    source = py_file.read_text(encoding="utf-8")
    tree = ast.parse(source, filename=str(py_file))

    parse_time_reads = _find_parse_time_env_reads(tree)
    assert (
        parse_time_reads == []
    ), f"{py_file.name} reads environment variables at module/DAG parse time on lines: {parse_time_reads}"

    operator_reads = _find_operator_env_reads(tree)
    assert (
        operator_reads == []
    ), f"{py_file.name} reads environment variables inside op_kwargs/env_vars: {operator_reads}"


def test_all_dags_parse_without_secret_env_vars_and_serialize_no_secrets(monkeypatch: pytest.MonkeyPatch):
    captured = _install_runtime_stubs(monkeypatch)
    sentinel = "SUPER_SECRET_SENTINEL_VALUE_98765"

    secret_env_vars = [
        "GH_TOKEN",
        "SONARQUBE_URL",
        "SONARQUBE_TOKEN",
        "SONARQUBE_USER",
        "SONARQUBE_PASS",
        "MAILCHIMP_API_KEY",
        "MAILCHIMP_LIST_ID",
        "MAILCHIMP_SERVER_PREFIX",
        "MAILCHIMP_TEST_TAG_ID",
        "MAILCHIMP_REGISTRY_PRIVATE_TAG_ID",
        "DEV_CHES_SA_ID",
        "DEV_CHES_SA_SECRET",
        "TEST_CHES_SA_ID",
        "TEST_CHES_SA_SECRET",
        "PROD_CHES_SA_ID",
        "PROD_CHES_SA_SECRET",
        "DEV_KEYCLOAK_ADMIN_CLIENT_ID",
        "DEV_KEYCLOAK_ADMIN_CLIENT_SECRET",
        "TEST_KEYCLOAK_ADMIN_CLIENT_ID",
        "TEST_KEYCLOAK_ADMIN_CLIENT_SECRET",
        "PROD_KEYCLOAK_ADMIN_CLIENT_ID",
        "PROD_KEYCLOAK_ADMIN_CLIENT_SECRET",
        "DEV_MS_GRAPH_API_TENANT_ID",
        "DEV_MS_GRAPH_API_CLIENT_ID",
        "DEV_MS_GRAPH_API_CLIENT_PRIVATE_KEY",
        "DEV_MS_GRAPH_API_CLIENT_CERTIFICATE",
        "PROD_MS_GRAPH_API_TENANT_ID",
        "PROD_MS_GRAPH_API_CLIENT_ID",
        "PROD_MS_GRAPH_API_CLIENT_PRIVATE_KEY",
        "PROD_MS_GRAPH_API_CLIENT_CERTIFICATE",
        "DEV_REGISTRY_SA_ID",
        "DEV_REGISTRY_SA_SECRET",
        "TEST_REGISTRY_SA_ID",
        "TEST_REGISTRY_SA_SECRET",
        "PROD_REGISTRY_SA_ID",
        "PROD_REGISTRY_SA_SECRET",
        "DEV_FINANCE_SA_ID",
        "DEV_FINANCE_SA_SECRET",
        "TEST_FINANCE_SA_ID",
        "TEST_FINANCE_SA_SECRET",
        "PROD_FINANCE_SA_ID",
        "PROD_FINANCE_SA_SECRET",
        "TEST_FINANCE_AWS_ACCESS_KEY_ID",
        "TEST_FINANCE_AWS_SECRET_ACCESS_KEY",
        "PROD_FINANCE_AWS_ACCESS_KEY_ID",
        "PROD_FINANCE_AWS_SECRET_ACCESS_KEY",
        "TEST_FINANCE_AZURE_CLIENT_SECRET",
        "PROD_FINANCE_AZURE_CLIENT_SECRET",
        "TEST_PROVISIONER_URL",
        "TEST_PROVISION_SA_ID",
        "TEST_PROVISION_SA_SECRET",
        "PROD_PROVISIONER_URL",
        "PROD_PROVISION_SA_ID",
        "PROD_PROVISION_SA_SECRET",
        "N8N_MSTEAMS_WEBHOOK_URL",
    ]
    for env_var in secret_env_vars:
        monkeypatch.setenv(env_var, sentinel)

    for dag_file in _dag_definition_files():
        captured.clear()
        _load_module_fresh(f"test_parsed_{dag_file.stem}", dag_file)
        assert captured, f"{dag_file.name} did not define any operators"
        for op in captured:
            kwargs = op["kwargs"]
            assert sentinel not in repr(
                kwargs.get("op_kwargs", {})
            ), f"{dag_file.name} serialized a secret value into op_kwargs"
            assert sentinel not in repr(
                kwargs.get("env_vars", {})
            ), f"{dag_file.name} serialized a secret value into env_vars"
            if op["operator"] == "DummyPythonOperator" and "op_kwargs" in kwargs:
                sig = inspect.signature(kwargs["python_callable"])
                sig.bind(**kwargs["op_kwargs"])


@pytest.mark.parametrize(
    ("dag_name", "expected_env", "expected_schedule"),
    [
        ("sonarscan_dev.py", "dev", "0 3 * * *"),
        ("sonarscan_test.py", "test", "0 6 * * *"),
        ("sonarscan_prod.py", "prod", "0 9 * * *"),
    ],
)
def test_sonarscan_dags_use_secret_key_ref_for_pod_env_vars(
    monkeypatch: pytest.MonkeyPatch, dag_name: str, expected_env: str, expected_schedule: str
):
    captured = _install_runtime_stubs(monkeypatch)
    for var in ("GH_TOKEN", "SONARQUBE_URL", "SONARQUBE_TOKEN", "SONARQUBE_USER", "SONARQUBE_PASS"):
        monkeypatch.delenv(var, raising=False)

    dag_path = DAGS_DIR / dag_name
    source = dag_path.read_text(encoding="utf-8")
    assert "airflow" in source.lower()
    assert "DAG" in source

    module = _load_module_fresh(f"test_{dag_name.removesuffix('.py')}", dag_path)
    assert module.dag.dag_id == f"sonarscan_{expected_env}"
    assert module.dag.kwargs["schedule"] == expected_schedule

    k8s_ops = [op for op in captured if op["operator"] == "DummyKubernetesPodOperator"]
    assert len(k8s_ops) == 5

    expected_secret_keys = {"GH_TOKEN", "SONARQUBE_URL", "SONARQUBE_TOKEN", "SONARQUBE_USER", "SONARQUBE_PASS"}
    for idx, op in enumerate(k8s_ops, start=1):
        env_vars = op["kwargs"]["env_vars"]
        assert isinstance(env_vars, list)
        by_name = {env.name: env for env in env_vars}
        assert (
            by_name["PROJECTS"].value
            == f"{{{{ti.xcom_pull(task_ids='fetch-sonarscan-projects-{expected_env}', key='{idx}')}}}}"
        )
        assert by_name["CONTEXT"].value == f"pltsvc-{expected_env}"
        for secret_key in expected_secret_keys:
            env_var = by_name[secret_key]
            assert not hasattr(env_var, "value")
            secret_ref = env_var.value_from.secret_key_ref
            assert secret_ref.name == "airflow-variables"
            assert secret_ref.key == secret_key


@pytest.mark.parametrize(
    ("dag_name", "expected"),
    [
        (
            "request_review_reminder_dev.py",
            {
                "env": "dev",
                "schedule": "0 0 * * *",
                "app_url": "https://dev-pltsvc.apps.silver.devops.gov.bc.ca",
                "kc_auth_url": "https://dev.loginproxy.gov.bc.ca/auth",
                "ches_api_url": "http://pltsvc-ches-mock.101ed4-dev.svc.cluster.local:3025",
            },
        ),
        (
            "request_review_reminder_test.py",
            {
                "env": "test",
                "schedule": "10 0 * * *",
                "app_url": "https://test-pltsvc.apps.silver.devops.gov.bc.ca",
                "kc_auth_url": "https://test.loginproxy.gov.bc.ca/auth",
                "ches_api_url": "https://ches-dev.api.gov.bc.ca/api/v1",
            },
        ),
        (
            "request_review_reminder_prod.py",
            {
                "env": "prod",
                "schedule": "20 0 * * *",
                "app_url": "https://registry.developer.gov.bc.ca",
                "kc_auth_url": "https://loginproxy.gov.bc.ca/auth",
                "ches_api_url": "https://ches.api.gov.bc.ca/api/v1",
            },
        ),
    ],
)
def test_request_review_reminder_dags_are_discoverable_and_preserve_config(
    monkeypatch: pytest.MonkeyPatch,
    dag_name: str,
    expected: dict[str, str],
):
    captured = _install_runtime_stubs(monkeypatch)
    dag_path = DAGS_DIR / dag_name
    source = dag_path.read_text(encoding="utf-8")
    assert "airflow" in source.lower()
    assert "DAG" in source

    expected_env = expected["env"]
    module = _load_module_fresh(f"test_{dag_name.removesuffix('.py')}", dag_path)
    assert module.dag.dag_id == f"request_review_reminder_{expected_env}"
    assert module.dag.kwargs["schedule"] == expected["schedule"]
    assert len(captured) == 1

    env_prefix = expected_env.upper()
    assert captured[0]["kwargs"]["op_kwargs"] == {
        "app_url": expected["app_url"],
        "mongo_conn_id": f"pltsvc-{expected_env}",
        "kc_auth_url": expected["kc_auth_url"],
        "kc_realm": "platform-services",
        "kc_client_id_env": f"{env_prefix}_KEYCLOAK_ADMIN_CLIENT_ID",
        "kc_client_secret_env": f"{env_prefix}_KEYCLOAK_ADMIN_CLIENT_SECRET",  # pragma: allowlist secret
        "ches_api_url": expected["ches_api_url"],
        "ches_auth_url": expected["kc_auth_url"],
        "ches_realm": "comsvcauth",
        "ches_client_id_env": f"{env_prefix}_CHES_SA_ID",
        "ches_client_secret_env": f"{env_prefix}_CHES_SA_SECRET",  # pragma: allowlist secret
    }


def test_mailchimp_callable_reads_env_at_execution_time(monkeypatch: pytest.MonkeyPatch):
    _install_runtime_stubs(monkeypatch)
    mod = importlib.reload(importlib.import_module("_update_mailchimp_list"))

    monkeypatch.setenv("MAILCHIMP_API_KEY", "mc-key-123")
    monkeypatch.setenv("MAILCHIMP_SERVER_PREFIX", "us10")
    monkeypatch.setenv("MAILCHIMP_LIST_ID", "list-456")
    monkeypatch.setenv("MAILCHIMP_TEST_TAG_ID", "tag-789")

    with patch.object(mod, "update_mailchimp_segment", return_value="ok") as target:
        result = mod.update_mailchimp_segment_from_env(
            api_key_env="MAILCHIMP_API_KEY",  # pragma: allowlist secret
            server_prefix_env="MAILCHIMP_SERVER_PREFIX",
            list_id_env="MAILCHIMP_LIST_ID",
            tag_id_env="MAILCHIMP_TEST_TAG_ID",
            mongo_conn_id="pltsvc-dev",
        )

    assert result == "ok"
    target.assert_called_once_with(
        api_key="mc-key-123",  # pragma: allowlist secret
        server_prefix="us10",
        list_id="list-456",
        tag_id="tag-789",
        mongo_conn_id="pltsvc-dev",
    )


def test_provisioner_callable_reads_env_at_execution_time(monkeypatch: pytest.MonkeyPatch):
    _install_runtime_stubs(monkeypatch)
    mod = importlib.reload(importlib.import_module("_mark_provisioned"))

    monkeypatch.setenv("PROD_PROVISIONER_URL", "https://provisioner.example.com")
    monkeypatch.setenv("PROD_PROVISION_SA_ID", "prov-client")
    monkeypatch.setenv("PROD_PROVISION_SA_SECRET", "prov-secret")

    with patch.object(mod, "fetch_products_mark_completed", return_value="ok") as target:
        result = mod.fetch_products_mark_completed_from_env(
            provisioner_api_url_env="PROD_PROVISIONER_URL",
            mark_provisioned_url="https://pltsvc.example.com/api",
            mongo_conn_id="pltsvc-prod",
            kc_auth_url="https://loginproxy.example.com/auth",
            kc_realm="platform-services",
            kc_client_id_env="PROD_PROVISION_SA_ID",
            kc_client_secret_env="PROD_PROVISION_SA_SECRET",  # pragma: allowlist secret
        )

    assert result == "ok"
    target.assert_called_once_with(
        provisioner_api_url="https://provisioner.example.com",
        mark_provisioned_url="https://pltsvc.example.com/api",
        mongo_conn_id="pltsvc-prod",
        kc_auth_url="https://loginproxy.example.com/auth",
        kc_realm="platform-services",
        kc_client_id="prov-client",
        kc_client_secret="prov-secret",  # pragma: allowlist secret
    )


def test_finance_ingest_callable_reads_env_at_execution_time(monkeypatch: pytest.MonkeyPatch):
    _install_runtime_stubs(monkeypatch)
    mod = importlib.reload(importlib.import_module("_finance_ingest"))

    monkeypatch.setenv("DEV_REGISTRY_BASE_URL", "http://host.docker.internal:3000")
    monkeypatch.setenv("DEV_KEYCLOAK_AUTH_URL", "http://keycloak:8080")
    monkeypatch.setenv("DEV_KEYCLOAK_REALM", "local-realm")
    monkeypatch.setenv("DEV_FINANCE_SA_ID", "fin-id")
    monkeypatch.setenv("DEV_FINANCE_SA_SECRET", "fin-secret")

    with patch.object(mod, "trigger_finance_ingest", return_value=[]) as target:
        result = mod.trigger_finance_ingest_from_env(
            base_url="https://default.example.com",
            base_url_env="DEV_REGISTRY_BASE_URL",
            kc_auth_url="https://default-kc.example.com",
            kc_auth_url_env="DEV_KEYCLOAK_AUTH_URL",
            kc_realm="platform-services",
            kc_realm_env="DEV_KEYCLOAK_REALM",
            kc_client_id_env="DEV_FINANCE_SA_ID",
            kc_client_secret_env="DEV_FINANCE_SA_SECRET",  # pragma: allowlist secret
            time_budget_seconds=18 * 60,
            use_dev_data=True,
        )

    assert result == []
    target.assert_called_once()
    call_kwargs = target.call_args.kwargs
    assert call_kwargs["base_url"] == "http://host.docker.internal:3000"
    assert call_kwargs["kc_auth_url"] == "http://keycloak:8080"
    assert call_kwargs["kc_realm"] == "local-realm"
    assert call_kwargs["kc_client_id"] == "fin-id"
    assert call_kwargs["kc_client_secret"] == "fin-secret"  # pragma: allowlist secret
    assert call_kwargs["billing_env"] is None
    assert call_kwargs["time_budget_seconds"] == 18 * 60
    assert callable(call_kwargs["fetch_rows"])


def test_finance_ingest_callable_falls_back_to_defaults_when_override_env_unset(monkeypatch: pytest.MonkeyPatch):
    _install_runtime_stubs(monkeypatch)
    mod = importlib.reload(importlib.import_module("_finance_ingest"))

    monkeypatch.delenv("TEST_REGISTRY_BASE_URL", raising=False)
    monkeypatch.delenv("TEST_KEYCLOAK_AUTH_URL", raising=False)
    monkeypatch.delenv("TEST_KEYCLOAK_REALM", raising=False)
    monkeypatch.setenv("TEST_FINANCE_SA_ID", "test-fin-id")
    monkeypatch.setenv("TEST_FINANCE_SA_SECRET", "test-fin-secret")

    with patch.object(mod, "trigger_finance_ingest", return_value=[]) as target:
        mod.trigger_finance_ingest_from_env(
            base_url="https://test-pltsvc.apps.silver.devops.gov.bc.ca",
            base_url_env="TEST_REGISTRY_BASE_URL",
            kc_auth_url="https://test.loginproxy.gov.bc.ca/auth",
            kc_auth_url_env="TEST_KEYCLOAK_AUTH_URL",
            kc_realm="platform-services",
            kc_realm_env="TEST_KEYCLOAK_REALM",
            kc_client_id_env="TEST_FINANCE_SA_ID",
            kc_client_secret_env="TEST_FINANCE_SA_SECRET",  # pragma: allowlist secret
            billing_env="TEST",
            time_budget_seconds=58 * 60,
        )

    target.assert_called_once_with(
        base_url="https://test-pltsvc.apps.silver.devops.gov.bc.ca",
        kc_auth_url="https://test.loginproxy.gov.bc.ca/auth",
        kc_realm="platform-services",
        kc_client_id="test-fin-id",
        kc_client_secret="test-fin-secret",  # pragma: allowlist secret
        fetch_rows=None,
        billing_env="TEST",
        time_budget_seconds=58 * 60,
    )


@pytest.mark.parametrize(
    ("dag_name", "expected_billing_env"),
    [
        ("public_cloud_finance_ingest_test.py", "TEST"),
        ("public_cloud_finance_ingest_prod.py", "PROD"),
    ],
)
def test_live_finance_dags_preserve_per_environment_billing_config(
    monkeypatch: pytest.MonkeyPatch, dag_name: str, expected_billing_env: str
):
    captured = _install_runtime_stubs(monkeypatch)
    _load_module_fresh(f"test_{dag_name.removesuffix('.py')}", DAGS_DIR / dag_name)

    assert len(captured) == 1
    op_kwargs = captured[0]["kwargs"]["op_kwargs"]
    assert op_kwargs["billing_env"] == expected_billing_env
    assert op_kwargs["time_budget_seconds"] == 58 * 60


def test_request_review_reminder_callable_reads_env_at_execution_time(monkeypatch: pytest.MonkeyPatch):
    _install_runtime_stubs(monkeypatch)
    mod = importlib.reload(importlib.import_module("_request_review_reminder"))

    monkeypatch.setenv("DEV_KEYCLOAK_ADMIN_CLIENT_ID", "kc-admin")
    monkeypatch.setenv("DEV_KEYCLOAK_ADMIN_CLIENT_SECRET", "kc-secret")
    monkeypatch.setenv("DEV_CHES_SA_ID", "ches-id")
    monkeypatch.setenv("DEV_CHES_SA_SECRET", "ches-secret")

    with patch.object(mod, "send_request_review_reminders", return_value={"success": 1, "failure": 0}) as target:
        result = mod.send_request_review_reminders_from_env(
            app_url="https://dev.example.com",
            mongo_conn_id="pltsvc-dev",
            kc_auth_url="https://kc.example.com/auth",
            kc_realm="platform-services",
            kc_client_id_env="DEV_KEYCLOAK_ADMIN_CLIENT_ID",
            kc_client_secret_env="DEV_KEYCLOAK_ADMIN_CLIENT_SECRET",  # pragma: allowlist secret
            ches_api_url="https://ches.example.com",
            ches_auth_url="https://kc.example.com/auth",
            ches_realm="comsvcauth",
            ches_client_id_env="DEV_CHES_SA_ID",
            ches_client_secret_env="DEV_CHES_SA_SECRET",  # pragma: allowlist secret
        )

    assert result == {"success": 1, "failure": 0}
    target.assert_called_once_with(
        app_url="https://dev.example.com",
        mongo_conn_id="pltsvc-dev",
        kc_auth_url="https://kc.example.com/auth",
        kc_realm="platform-services",
        kc_client_id="kc-admin",
        kc_client_secret="kc-secret",  # pragma: allowlist secret
        ches_api_url="https://ches.example.com",
        ches_auth_url="https://kc.example.com/auth",
        ches_realm="comsvcauth",
        ches_client_id="ches-id",
        ches_client_secret="ches-secret",  # pragma: allowlist secret
    )


def test_sync_azure_ad_callable_reads_env_at_execution_time(monkeypatch: pytest.MonkeyPatch):
    _install_runtime_stubs(monkeypatch)
    mod = importlib.reload(importlib.import_module("_sync_azure_ad_with_db"))

    monkeypatch.setenv("PROD_MS_GRAPH_API_TENANT_ID", "tenant-1")
    monkeypatch.setenv("PROD_MS_GRAPH_API_CLIENT_ID", "client-1")
    monkeypatch.setenv("PROD_MS_GRAPH_API_CLIENT_PRIVATE_KEY", "priv-key-1")
    monkeypatch.setenv("PROD_MS_GRAPH_API_CLIENT_CERTIFICATE", "cert-1")

    with patch.object(mod, "sync_db_users_with_azure_ad") as target:
        mod.sync_db_users_with_azure_ad_from_env(
            mongo_conn_id="pltsvc-prod",
            ms_graph_api_tenant_id_env="PROD_MS_GRAPH_API_TENANT_ID",
            ms_graph_api_client_id_env="PROD_MS_GRAPH_API_CLIENT_ID",
            ms_graph_api_client_private_key_env="PROD_MS_GRAPH_API_CLIENT_PRIVATE_KEY",  # pragma: allowlist secret
            ms_graph_api_client_certificate_env="PROD_MS_GRAPH_API_CLIENT_CERTIFICATE",
        )

    target.assert_called_once_with(
        mongo_conn_id="pltsvc-prod",
        ms_graph_api_tenant_id="tenant-1",
        ms_graph_api_client_id="client-1",
        ms_graph_api_client_private_key="priv-key-1",  # pragma: allowlist secret
        ms_graph_api_client_certificate="cert-1",
    )


def test_temp_products_deletion_callable_reads_env_at_execution_time(monkeypatch: pytest.MonkeyPatch):
    _install_runtime_stubs(monkeypatch)
    mod = importlib.reload(importlib.import_module("_temporary_products_deletion"))

    monkeypatch.setenv("TEST_REGISTRY_SA_ID", "reg-id")
    monkeypatch.setenv("TEST_REGISTRY_SA_SECRET", "reg-secret")

    with patch.object(mod, "send_temp_products_deletion_request", return_value={"success": 0}) as target:
        result = mod.send_temp_products_deletion_request_from_env(
            kc_auth_url="https://kc.example.com/auth",
            kc_realm="platform-services",
            kc_client_id_env="TEST_REGISTRY_SA_ID",
            kc_client_secret_env="TEST_REGISTRY_SA_SECRET",  # pragma: allowlist secret
            mongo_conn_id="pltsvc-test",
            product_deletion_url_template="https://example.com/{}/archive",
        )

    assert result == {"success": 0}
    target.assert_called_once_with(
        kc_auth_url="https://kc.example.com/auth",
        kc_realm="platform-services",
        kc_client_id="reg-id",
        kc_client_secret="reg-secret",  # pragma: allowlist secret
        mongo_conn_id="pltsvc-test",
        product_deletion_url_template="https://example.com/{}/archive",
    )


def test_temp_products_notification_callable_reads_env_at_execution_time(monkeypatch: pytest.MonkeyPatch):
    _install_runtime_stubs(monkeypatch)
    mod = importlib.reload(importlib.import_module("_temporary_products_notification"))

    monkeypatch.setenv("PROD_CHES_SA_ID", "ches-prod-id")
    monkeypatch.setenv("PROD_CHES_SA_SECRET", "ches-prod-secret")

    with patch.object(mod, "send_temporary_products_notification", return_value={"status": "success"}) as target:
        result = mod.send_temporary_products_notification_from_env(
            kc_auth_url="https://kc.example.com/auth",
            kc_realm="comsvcauth",
            kc_client_id_env="PROD_CHES_SA_ID",
            kc_client_secret_env="PROD_CHES_SA_SECRET",  # pragma: allowlist secret
            mongo_conn_id="pltsvc-prod",
            ches_api_url="https://ches.example.com/api/v1",
            app_url="https://registry.example.com",
        )

    assert result == {"status": "success"}
    target.assert_called_once_with(
        kc_auth_url="https://kc.example.com/auth",
        kc_realm="comsvcauth",
        kc_client_id="ches-prod-id",
        kc_client_secret="ches-prod-secret",  # pragma: allowlist secret
        mongo_conn_id="pltsvc-prod",
        ches_api_url="https://ches.example.com/api/v1",
        app_url="https://registry.example.com",
    )


def test_sonarscan_fetch_callable_reads_env_and_forwards_context(monkeypatch: pytest.MonkeyPatch):
    _install_runtime_stubs(monkeypatch)
    mod = importlib.reload(importlib.import_module("_projects"))

    monkeypatch.setenv("GH_TOKEN", "ghp-runtime-token")
    fake_ti = MagicMock()

    with patch.object(mod, "fetch_sonarscan_projects", return_value=None) as target:
        mod.fetch_sonarscan_projects_from_env(
            mongo_conn_id="pltsvc-dev",
            concurrency=5,
            gh_token_env="GH_TOKEN",
            task_instance=fake_ti,
        )

    target.assert_called_once_with(
        mongo_conn_id="pltsvc-dev",
        concurrency=5,
        gh_token="ghp-runtime-token",
        task_instance=fake_ti,
    )


def test_task_failure_callback_reads_webhook_url_at_execution_time(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("N8N_MSTEAMS_WEBHOOK_URL", raising=False)
    mod = importlib.reload(importlib.import_module("_task_failure_callback"))

    monkeypatch.setenv("N8N_MSTEAMS_WEBHOOK_URL", "https://hooks.example.com/runtime-webhook")
    fake_ti = MagicMock(task_id="sample-task")

    with patch.object(mod.requests, "post") as post:
        mod.send_alert({"task_instance": fake_ti, "execution_date": "2026-01-01"}, "sample_dag")

    post.assert_called_once()
    assert post.call_args.args[0] == "https://hooks.example.com/runtime-webhook"


def test_helm_values_disable_default_admin_and_mount_dags_read_only():
    values = yaml.safe_load(VALUES_PATH.read_text(encoding="utf-8"))
    airflow = values["airflow"]

    assert airflow["createUserJob"]["enabled"] is False
    assert airflow["webserver"]["defaultUser"]["enabled"] is False

    for component in ("workers", "scheduler", "dagProcessor"):
        mounts = {m["name"]: m for m in airflow[component]["extraVolumeMounts"]}
        assert "secdash-airflow-dags" in mounts, f"{component} missing secdash-airflow-dags mount"
        assert (
            mounts["secdash-airflow-dags"].get("readOnly") is True
        ), f"{component} must mount secdash-airflow-dags with readOnly: true"
        assert not mounts["secdash-airflow-shared"].get(
            "readOnly"
        ), f"{component} should keep secdash-airflow-shared writable"


def test_dags_copy_job_keeps_dags_pvc_writable():
    job_yaml = JOB_TEMPLATE_PATH.read_text(encoding="utf-8")
    lines = job_yaml.splitlines()
    for idx, line in enumerate(lines):
        if "mountPath: /dags" in line:
            context = "\n".join(lines[max(0, idx - 2) : min(len(lines), idx + 3)])
            assert "readOnly: true" not in context
            break
    else:
        pytest.fail("Expected mountPath: /dags in helm/tools/templates/job.yaml")
