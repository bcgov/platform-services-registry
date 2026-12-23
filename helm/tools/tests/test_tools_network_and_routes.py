"""Tests verifying helm/tools NetworkPolicies and OpenShift Route gating."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
import yaml

from _helm_test_utils import (
    HELM_TOOLS_DIR,
    TOOLS_VALUE_FILES,
    prepare_tools_chart_with_dependencies,
    render_helm_template,
)

OPENSHIFT_INGRESS_LABEL = ("network.openshift.io/policy-group", "ingress")
TOOLS_RENDER_EXTRA_ARGS = [
    "--set",
    "airflow.uid=1000000000",
    "--set",
    "airflow.gid=0",
]


def _is_openshift_ingress_peer(peer: dict[str, Any]) -> bool:
    ns_labels = (peer.get("namespaceSelector") or {}).get("matchLabels") or {}
    return ns_labels.get(OPENSHIFT_INGRESS_LABEL[0]) == OPENSHIFT_INGRESS_LABEL[1]


def _network_policies(docs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [doc for doc in docs if doc.get("kind") == "NetworkPolicy"]


def _routes(docs: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    return {doc["metadata"]["name"]: doc for doc in docs if doc.get("kind") == "Route"}


def _routed_ingress_targets(docs: list[dict[str, Any]]) -> set[tuple[tuple[tuple[str, str], ...], int]]:
    targets: set[tuple[tuple[tuple[str, str], ...], int]] = set()
    for np in _network_policies(docs):
        spec = np["spec"]
        match_labels = (spec.get("podSelector") or {}).get("matchLabels") or {}
        for rule in spec.get("ingress") or []:
            assert rule.get("from"), f"NetworkPolicy/{np['metadata']['name']} in tools has unrestricted ingress rule"
            if any(_is_openshift_ingress_peer(peer) for peer in rule.get("from") or []):
                assert (
                    match_labels
                ), f"OpenShift ingress policy {np['metadata']['name']} in tools must not use podSelector: {{}}"
                ports = rule.get("ports") or []
                assert ports
                for port in ports:
                    targets.add((tuple(sorted(match_labels.items())), port["port"]))
    return targets


def _render_tools(chart_path: Path, extra_args: list[str] | None = None) -> list[dict[str, Any]]:
    return render_helm_template(
        release_name="secdash",
        chart_path=chart_path,
        value_files=TOOLS_VALUE_FILES,
        namespace="101ed4-tools",
        extra_args=[*TOOLS_RENDER_EXTRA_ARGS, *(extra_args or [])],
    )


@pytest.fixture(scope="module")
def prepared_tools_chart(tmp_path_factory: pytest.TempPathFactory) -> Path:
    return prepare_tools_chart_with_dependencies(tmp_path_factory.mktemp("tools-chart"))


@pytest.fixture(scope="module")
def rendered_tools_default(prepared_tools_chart: Path) -> list[dict[str, Any]]:
    return _render_tools(prepared_tools_chart)


def test_bitnami_default_network_policies_are_disabled():
    values = yaml.safe_load((HELM_TOOLS_DIR / "values.yaml").read_text(encoding="utf-8"))
    assert values["postgresql"]["primary"]["networkPolicy"]["enabled"] is False
    assert values["mongodb"]["networkPolicy"]["enabled"] is False
    assert values["minio"]["route"]["enabled"] is False
    assert values["airflow"]["route"]["enabled"] is True


def test_tools_default_disables_minio_route_and_limits_openshift_ingress(
    rendered_tools_default: list[dict[str, Any]],
):
    routes = _routes(rendered_tools_default)
    assert "secdash-minio" not in routes, "MinIO Console Route must not render by default"
    assert "secdash-airflow-web" in routes, "Airflow web Route should render by default"

    np_names = {np["metadata"]["name"] for np in _network_policies(rendered_tools_default)}
    assert "secdash-allow-same-namespace" in np_names
    assert "secdash-minio-ingress" not in np_names
    assert "secdash-airflow-ingress" in np_names

    assert _routed_ingress_targets(rendered_tools_default) == {
        ((("component", "api-server"), ("release", "secdash"), ("tier", "airflow")), 8080),
    }


def test_enabling_minio_route_renders_route_and_ingress_network_policy(prepared_tools_chart: Path):
    docs = _render_tools(prepared_tools_chart, ["--set", "minio.route.enabled=true"])

    routes = _routes(docs)
    assert "secdash-minio" in routes
    assert routes["secdash-minio"]["spec"]["to"]["name"] == "minio-console"

    np_names = {np["metadata"]["name"] for np in _network_policies(docs)}
    assert "secdash-minio-ingress" in np_names

    assert _routed_ingress_targets(docs) == {
        ((("component", "api-server"), ("release", "secdash"), ("tier", "airflow")), 8080),
        ((("app", "minio"), ("release", "secdash")), 9001),
    }


def test_disabling_airflow_route_omits_route_and_ingress_network_policy(prepared_tools_chart: Path):
    docs = _render_tools(prepared_tools_chart, ["--set", "airflow.route.enabled=false"])

    routes = _routes(docs)
    assert "secdash-airflow-web" not in routes
    assert "secdash-minio" not in routes

    np_names = {np["metadata"]["name"] for np in _network_policies(docs)}
    assert "secdash-airflow-ingress" not in np_names
    assert "secdash-minio-ingress" not in np_names
    assert _routed_ingress_targets(docs) == set()
