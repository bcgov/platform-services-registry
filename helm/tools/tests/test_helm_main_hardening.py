"""Tests verifying helm/main ServiceAccount scoping, mock hardening, NetworkPolicies, and backup image pinning."""

from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest
import yaml

REPO_ROOT = Path(__file__).resolve().parents[3]
HELM_DIR = REPO_ROOT / "helm"
HELM_MAIN_DIR = HELM_DIR / "main"
MAIN_ENVS = ("dev", "test", "prod")
VALUES_YAML = "values.yaml"
VAULT_SA = "101ed4-vault"

APP_NAME = "pltsvc-app"
MIGRATION_JOBS = (f"{APP_NAME}-pre-prisma", f"{APP_NAME}-pre-data-migrations")
# Supply offline placeholders for Bitnami's existing-credential checks without disabling auth.
UPGRADE_ARGS = ["--is-upgrade", "--set", "mongodb.auth.rootPassword=render-only,mongodb.auth.replicaSetKey=render-only"]
BACKUP_DEPLOY_NAME = "pltsvc-db-backup"
PRE_BACKUP_JOB_NAME = "pltsvc-pre-db-backup"
MAILPIT_NAME = "pltsvc-mailpit"
CHES_MOCK_NAME = "pltsvc-ches-mock"
EMAIL_NAME = "pltsvc-email"
WEASYPRINT_NAME = "weasyprint"
MONGODB_NAME = "pltsvc-mongodb"
MONGODB_ARBITER_NAME = "pltsvc-mongodb-arbiter"
NATS_NAME = "pltsvc-mock-nats"
NATS_PROVISION_NAME = "pltsvc-mock-nats-provision"

OPENSHIFT_INGRESS_LABEL = ("network.openshift.io/policy-group", "ingress")
DISALLOWED_IMAGE_PREFIXES = ("junminahn/",)
BACKUP_IMAGE_REPO = "ghcr.io/egose/database-tools"
BACKUP_IMAGE_PATTERN = re.compile(rf"{re.escape(BACKUP_IMAGE_REPO)}(:[\w][\w.-]*)?@sha256:[0-9a-f]{{64}}")
BACKUP_TEMPLATES = ("mongodb-backup.yaml", "job-pre-db-backup.yaml")


def _charts_populated(chart_dir: Path) -> bool:
    charts_subdir = chart_dir / "charts"
    return charts_subdir.is_dir() and any(charts_subdir.glob("*.tgz"))


def _local_subcharts_newer_than_archives(main_dir: Path) -> bool:
    charts_subdir = main_dir / "charts"
    archives = list(charts_subdir.glob("*.tgz"))
    if not archives:
        return True
    oldest_archive = min(p.stat().st_mtime for p in archives)
    for subchart in main_dir.parent.glob("_*"):
        if not subchart.is_dir():
            continue
        for file_path in subchart.rglob("*"):
            if file_path.is_file() and file_path.stat().st_mtime > oldest_archive:
                return True
    return False


def _render_helm(
    release: str,
    chart_dir: Path,
    namespace: str,
    values_files: list[Path],
    extra_args: list[str] | None = None,
) -> list[dict[str, Any]]:
    cmd = ["helm", "template", release, str(chart_dir), "-n", namespace]
    for vf in values_files:
        cmd.extend(["-f", str(vf)])
    if extra_args:
        cmd.extend(extra_args)
    result = subprocess.run(cmd, check=True, capture_output=True, text=True)
    return [doc for doc in yaml.safe_load_all(result.stdout) if doc]


def _render_main_env(
    main_dir: Path,
    env: str,
    extra_args: list[str] | None = None,
) -> list[dict[str, Any]]:
    return _render_helm(
        release="pltsvc",
        chart_dir=main_dir,
        namespace=f"101ed4-{env}",
        values_files=[
            main_dir / VALUES_YAML,
            main_dir / f"values-101ed4-{env}.yaml",
        ],
        extra_args=extra_args,
    )


def _match_expression(expr: dict[str, Any], labels: dict[str, str]) -> bool:
    key = expr["key"]
    op = expr["operator"]
    values = expr.get("values") or []
    if op == "In":
        return labels.get(key) in values
    if op == "NotIn":
        return labels.get(key) not in values
    if op == "Exists":
        return key in labels
    if op == "DoesNotExist":
        return key not in labels
    raise ValueError(f"Unexpected selector operator {op}")


def _selector_matches(selector: dict[str, Any] | None, labels: dict[str, str]) -> bool:
    """Evaluate a Kubernetes LabelSelector against a pod's label dictionary."""
    if not selector:
        return True
    for k, v in (selector.get("matchLabels") or {}).items():
        if labels.get(k) != v:
            return False
    return all(_match_expression(expr, labels) for expr in (selector.get("matchExpressions") or []))


def _is_openshift_ingress_peer(peer: dict[str, Any]) -> bool:
    ns_labels = (peer.get("namespaceSelector") or {}).get("matchLabels") or {}
    return ns_labels.get(OPENSHIFT_INGRESS_LABEL[0]) == OPENSHIFT_INGRESS_LABEL[1]


def _is_tools_namespace_peer(peer: dict[str, Any]) -> bool:
    ns_labels = (peer.get("namespaceSelector") or {}).get("matchLabels") or {}
    return ns_labels == {"kubernetes.io/metadata.name": "101ed4-tools", "environment": "tools", "name": "101ed4"}


def _find_workload(docs: list[dict[str, Any]], kind: str, name: str) -> dict[str, Any]:
    matches = [d for d in docs if d.get("kind") == kind and d.get("metadata", {}).get("name") == name]
    assert len(matches) == 1, f"Expected exactly 1 {kind}/{name}, found {len(matches)}"
    return matches[0]


def _pod_spec(doc: dict[str, Any]) -> dict[str, Any]:
    return doc["spec"]["template"]["spec"]


def _pod_labels(doc: dict[str, Any]) -> dict[str, str]:
    return doc["spec"]["template"]["metadata"]["labels"]


def _network_policies(docs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [d for d in docs if d.get("kind") == "NetworkPolicy"]


def _openshift_routed_targets(docs: list[dict[str, Any]]) -> set[tuple[str, int]]:
    targets: set[tuple[str, int]] = set()
    for np in _network_policies(docs):
        spec = np["spec"]
        match_labels = (spec.get("podSelector") or {}).get("matchLabels") or {}
        for rule in spec.get("ingress") or []:
            if not any(_is_openshift_ingress_peer(p) for p in rule.get("from") or []):
                continue
            assert match_labels, f"OpenShift ingress policy {np['metadata']['name']} must not use podSelector: {{}}"
            ports = rule.get("ports") or []
            assert ports, f"OpenShift ingress policy {np['metadata']['name']} must scope ports"
            for p in ports:
                targets.add((match_labels["app.kubernetes.io/name"], p["port"]))
    return targets


@pytest.fixture(scope="module")
def prepared_main_dir(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """Return a helm/main directory with resolved chart dependencies without dirtying the repo."""
    if _charts_populated(HELM_MAIN_DIR) and not _local_subcharts_newer_than_archives(HELM_MAIN_DIR):
        return HELM_MAIN_DIR

    work_helm = tmp_path_factory.mktemp("helm-main-charts") / "helm"
    shutil.copytree(
        HELM_DIR,
        work_helm,
        ignore=shutil.ignore_patterns("__pycache__", ".pytest_cache", "charts"),
    )
    subprocess.run(
        ["helm", "dependency", "update", str(work_helm / "main")],
        check=True,
        capture_output=True,
        text=True,
    )
    return work_helm / "main"


@pytest.fixture(scope="module")
def rendered_main(prepared_main_dir: Path) -> dict[str, list[dict[str, Any]]]:
    return {env: _render_main_env(prepared_main_dir, env) for env in MAIN_ENVS}


@pytest.fixture(scope="module")
def rendered_main_upgrade(prepared_main_dir: Path) -> dict[str, list[dict[str, Any]]]:
    return {env: _render_main_env(prepared_main_dir, env, extra_args=UPGRADE_ARGS) for env in MAIN_ENVS}


def _assert_app_ingress(docs: list[dict[str, Any]], deployment: str) -> None:
    policy = _find_workload(docs, "NetworkPolicy", "pltsvc-app-ingress")["spec"]
    service = _find_workload(docs, "Service", APP_NAME)["spec"]
    assert policy["podSelector"] == {"matchLabels": service["selector"]}
    assert _selector_matches(policy["podSelector"], _pod_labels(_find_workload(docs, "Deployment", deployment)))
    assert (APP_NAME, service["ports"][0]["port"]) in _openshift_routed_targets(docs)


class TestDevOnlyMocksAndMailpitRoute:
    @pytest.mark.parametrize("env", ["test", "prod"])
    def test_mock_services_absent_outside_dev(self, rendered_main: dict[str, list[dict[str, Any]]], env: str) -> None:
        for doc in rendered_main[env]:
            name = doc.get("metadata", {}).get("name", "")
            kind = doc.get("kind", "")
            assert "mailpit" not in name, f"Unexpected mailpit resource {kind}/{name} in {env}"
            assert "ches-mock" not in name, f"Unexpected ches-mock resource {kind}/{name} in {env}"
            assert "mock-nats" not in name, f"Unexpected mock NATS resource {kind}/{name} in {env}"

    def test_dev_renders_internal_mailpit_without_public_route_or_router_ingress(
        self, rendered_main: dict[str, list[dict[str, Any]]]
    ) -> None:
        docs = rendered_main["dev"]
        kinds_and_names = {(d.get("kind"), d.get("metadata", {}).get("name")) for d in docs}
        assert ("Deployment", MAILPIT_NAME) in kinds_and_names
        assert ("Service", MAILPIT_NAME) in kinds_and_names
        assert ("Route", MAILPIT_NAME) not in kinds_and_names
        assert ("Deployment", CHES_MOCK_NAME) in kinds_and_names
        assert ("Service", CHES_MOCK_NAME) in kinds_and_names

        mailpit_np = _find_workload(docs, "NetworkPolicy", "pltsvc-mailpit-ingress")
        rules = mailpit_np["spec"].get("ingress") or []
        assert len(rules) == 1
        assert rules[0]["ports"] == [{"protocol": "TCP", "port": 1025}]
        peers = rules[0].get("from") or []
        assert not any(_is_openshift_ingress_peer(p) for p in peers)
        ches_labels = _pod_labels(_find_workload(docs, "Deployment", CHES_MOCK_NAME))
        assert len(peers) == 1
        assert "namespaceSelector" not in peers[0]
        assert _selector_matches(peers[0]["podSelector"], ches_labels)
        mailpit = _find_workload(docs, "Deployment", MAILPIT_NAME)
        assert _selector_matches(mailpit_np["spec"]["podSelector"], _pod_labels(mailpit))

    def test_mailpit_route_toggle_controls_route_and_router_ingress(self, prepared_main_dir: Path) -> None:
        enabled_docs = _render_main_env(prepared_main_dir, "dev", extra_args=["--set", "mailpit.route.enabled=true"])
        enabled_kinds_names = {(d.get("kind"), d.get("metadata", {}).get("name")) for d in enabled_docs}
        assert ("Route", MAILPIT_NAME) in enabled_kinds_names
        assert (MAILPIT_NAME, 8025) in _openshift_routed_targets(enabled_docs)

        isolated_docs = _render_main_env(
            prepared_main_dir,
            "dev",
            extra_args=["--set", "mailpit.route.enabled=false", "--set", "ches-mock.enabled=false"],
        )
        mailpit_nps = [
            np for np in _network_policies(isolated_docs) if np["metadata"]["name"] == "pltsvc-mailpit-ingress"
        ]
        assert mailpit_nps == []


class TestServiceAccountScoping:
    def test_global_service_account_removed_from_main_values(self) -> None:
        values = yaml.safe_load((HELM_MAIN_DIR / VALUES_YAML).read_text(encoding="utf-8"))
        assert "serviceAccountName" not in values.get("global", {})

    @pytest.mark.parametrize("env", MAIN_ENVS)
    def test_vault_workloads_retain_vault_service_account(
        self,
        rendered_main: dict[str, list[dict[str, Any]]],
        rendered_main_upgrade: dict[str, list[dict[str, Any]]],
        env: str,
    ) -> None:
        docs = rendered_main[env]
        upgrade_docs = rendered_main_upgrade[env]
        assert _pod_spec(_find_workload(docs, "Deployment", APP_NAME)).get("serviceAccountName") == VAULT_SA
        assert _pod_spec(_find_workload(docs, "Deployment", BACKUP_DEPLOY_NAME)).get("serviceAccountName") == VAULT_SA
        for job in (*MIGRATION_JOBS, PRE_BACKUP_JOB_NAME):
            assert _pod_spec(_find_workload(upgrade_docs, "Job", job))["serviceAccountName"] == VAULT_SA

        if env == "dev":
            nats_prov = _find_workload(docs, "Deployment", NATS_PROVISION_NAME)
            assert _pod_spec(nats_prov).get("serviceAccountName") == VAULT_SA

    @pytest.mark.parametrize("env", MAIN_ENVS)
    def test_non_vault_workloads_disable_token_automount(
        self, rendered_main: dict[str, list[dict[str, Any]]], env: str
    ) -> None:
        docs = rendered_main[env]
        for doc in docs:
            if doc["kind"] not in ("Deployment", "StatefulSet", "Job"):
                continue
            name = doc["metadata"]["name"]
            if name in (APP_NAME, BACKUP_DEPLOY_NAME, NATS_PROVISION_NAME):
                continue
            spec = _pod_spec(doc)
            assert spec.get("serviceAccountName") != VAULT_SA
            automount = spec.get("automountServiceAccountToken")
            if automount is None:
                account = _find_workload(docs, "ServiceAccount", spec["serviceAccountName"])
                automount = account.get("automountServiceAccountToken")
            assert automount is False, f"{name} in {env} must disable token automount"

    @pytest.mark.parametrize("env", MAIN_ENVS)
    def test_maintenance_only_routes_to_the_tokenless_maintenance_pod(self, prepared_main_dir: Path, env: str) -> None:
        docs = _render_main_env(
            prepared_main_dir, env, extra_args=[*UPGRADE_ARGS, "--set", "app.maintenance.enabled=true"]
        )
        deployment = f"{APP_NAME}-maintenance"
        _assert_app_ingress(docs, deployment)
        maintenance = _find_workload(docs, "Deployment", deployment)
        assert _pod_spec(maintenance).get("automountServiceAccountToken") is False
        assert _pod_spec(maintenance).get("serviceAccountName") != VAULT_SA
        assert not any(d["metadata"]["name"] in MIGRATION_JOBS for d in docs)
        mongo = _find_workload(docs, "NetworkPolicy", "pltsvc-mongodb-ingress")
        for peer in mongo["spec"]["ingress"][0]["from"]:
            if "namespaceSelector" not in peer:
                assert not _selector_matches(peer["podSelector"], _pod_labels(maintenance))


class TestBackupImagePinning:
    def test_no_personal_images_or_latest_in_main_chart(self) -> None:
        chart_files = list((HELM_MAIN_DIR / "templates").rglob("*")) + sorted(HELM_MAIN_DIR.glob("values*.yaml"))
        offenders: list[str] = []
        for path in sorted(p for p in chart_files if p.is_file()):
            content = path.read_text(encoding="utf-8")
            for prefix in DISALLOWED_IMAGE_PREFIXES:
                if prefix in content:
                    offenders.append(f"{path.relative_to(REPO_ROOT)} contains {prefix!r}")
        assert not offenders, "Personal container image references found:\n" + "\n".join(offenders)

        for template_name in BACKUP_TEMPLATES:
            content = (HELM_MAIN_DIR / "templates" / template_name).read_text(encoding="utf-8")
            assert ":latest" not in content, f"{template_name} uses :latest"

    def test_backup_image_references_are_digest_pinned_in_chart(self) -> None:
        chart_files = [p for p in (HELM_MAIN_DIR / "templates").rglob("*") if p.is_file()]
        chart_files += sorted(HELM_MAIN_DIR.glob("values*.yaml"))
        for path in chart_files:
            for line in path.read_text(encoding="utf-8").splitlines():
                if BACKUP_IMAGE_REPO not in line:
                    continue
                reference = line.split("image:", 1)[-1].strip().strip("\"'")
                assert BACKUP_IMAGE_PATTERN.fullmatch(
                    reference
                ), f"{path.relative_to(REPO_ROOT)} has an unpinned backup image: {reference!r}"

    @pytest.mark.parametrize("env", MAIN_ENVS)
    def test_backup_workloads_render_digest_pinned_image(
        self,
        rendered_main: dict[str, list[dict[str, Any]]],
        rendered_main_upgrade: dict[str, list[dict[str, Any]]],
        env: str,
    ) -> None:
        workloads = (
            _find_workload(rendered_main[env], "Deployment", BACKUP_DEPLOY_NAME),
            _find_workload(rendered_main_upgrade[env], "Job", PRE_BACKUP_JOB_NAME),
        )
        images: set[str] = set()
        for workload in workloads:
            container = _pod_spec(workload)["containers"][0]
            assert BACKUP_IMAGE_PATTERN.fullmatch(container["image"]), container["image"]
            assert container["imagePullPolicy"] == "IfNotPresent"
            images.add(container["image"])
        assert len(images) == 1, f"Backup workloads in {env} must use the same image, got {images}"

    @pytest.mark.parametrize("env", MAIN_ENVS)
    def test_every_rendered_backup_image_is_digest_pinned(
        self, rendered_main_upgrade: dict[str, list[dict[str, Any]]], env: str
    ) -> None:
        found = 0
        for doc in rendered_main_upgrade[env]:
            if doc.get("kind") not in ("Deployment", "StatefulSet", "Job", "CronJob"):
                continue
            pod_spec = (
                _pod_spec(doc) if doc["kind"] != "CronJob" else doc["spec"]["jobTemplate"]["spec"]["template"]["spec"]
            )
            for container in [*(pod_spec.get("initContainers") or []), *pod_spec["containers"]]:
                if container["image"].startswith(BACKUP_IMAGE_REPO):
                    found += 1
                    assert BACKUP_IMAGE_PATTERN.fullmatch(container["image"]), container["image"]
        assert found == 2


class TestMainNetworkPolicies:
    @pytest.mark.parametrize(
        ("policy", "target", "port", "sources"),
        [
            ("nats", NATS_NAME, 4222, {APP_NAME, NATS_PROVISION_NAME}),
            ("app", APP_NAME, 3000, {NATS_PROVISION_NAME}),
            ("ches-mock", CHES_MOCK_NAME, 3025, {APP_NAME}),
            ("mailpit", MAILPIT_NAME, 1025, {CHES_MOCK_NAME}),
        ],
    )
    def test_dev_internal_traffic_matches_rendered_pods(
        self,
        rendered_main_upgrade: dict[str, list[dict[str, Any]]],
        policy: str,
        target: str,
        port: int,
        sources: set[str],
    ) -> None:
        docs = rendered_main_upgrade["dev"]
        spec = _find_workload(docs, "NetworkPolicy", f"pltsvc-{policy}-ingress")["spec"]
        assert _selector_matches(spec["podSelector"], _pod_labels(_find_workload(docs, "Deployment", target)))
        (rule,) = spec["ingress"]
        assert rule["ports"] == [{"protocol": "TCP", "port": port}]
        peers = [peer["podSelector"] for peer in rule["from"] if "namespaceSelector" not in peer]
        allowed = {
            doc["metadata"]["name"]
            for doc in docs
            if doc["kind"] in ("Deployment", "Job", "StatefulSet")
            and any(_selector_matches(peer, _pod_labels(doc)) for peer in peers)
        }
        assert allowed == sources

    def test_disabled_routes_have_no_router_access(self, prepared_main_dir: Path) -> None:
        docs = _render_main_env(
            prepared_main_dir, "dev", extra_args=["--set", "app.route.enabled=false,email.route.enabled=false"]
        )
        assert not _openshift_routed_targets(docs)

    @pytest.mark.parametrize("env", MAIN_ENVS)
    def test_app_ingress_excludes_migrations(
        self, rendered_main_upgrade: dict[str, list[dict[str, Any]]], env: str
    ) -> None:
        docs = rendered_main_upgrade[env]
        _assert_app_ingress(docs, APP_NAME)
        for name in MIGRATION_JOBS:
            labels = _pod_labels(_find_workload(docs, "Job", name))
            for policy in _network_policies(docs):
                if _selector_matches(policy["spec"]["podSelector"], labels):
                    assert not policy["spec"].get("ingress")

    @pytest.mark.parametrize("env", MAIN_ENVS)
    def test_no_catch_all_pod_selector_allows_ingress(
        self, rendered_main: dict[str, list[dict[str, Any]]], env: str
    ) -> None:
        deny = _find_workload(rendered_main[env], "NetworkPolicy", "pltsvc-default-deny-ingress")
        assert deny["spec"] == {"podSelector": {}, "policyTypes": ["Ingress"], "ingress": []}
        for np in _network_policies(rendered_main[env]):
            spec = np["spec"]
            if spec.get("podSelector") == {}:
                assert spec.get("ingress") in (None, []), (
                    f"NetworkPolicy/{np['metadata']['name']} in {env} uses podSelector: {{}} "
                    "with non-empty ingress rules"
                )

    @pytest.mark.parametrize(
        ("env", "expected_routed"),
        [
            ("prod", {(APP_NAME, 3000)}),
            ("test", {(APP_NAME, 3000), (EMAIL_NAME, 3000)}),
            ("dev", {(APP_NAME, 3000), (EMAIL_NAME, 3000)}),
        ],
    )
    def test_openshift_ingress_restricted_to_routed_workloads(
        self,
        rendered_main: dict[str, list[dict[str, Any]]],
        env: str,
        expected_routed: set[tuple[str, int]],
    ) -> None:
        assert _openshift_routed_targets(rendered_main[env]) == expected_routed

    @pytest.mark.parametrize("env", MAIN_ENVS)
    def test_tools_airflow_ingress_is_pod_and_port_scoped(
        self, rendered_main: dict[str, list[dict[str, Any]]], env: str
    ) -> None:
        allowed_targets: set[tuple[str, int]] = set()
        for np in _network_policies(rendered_main[env]):
            spec = np["spec"]
            match_labels = (spec.get("podSelector") or {}).get("matchLabels") or {}
            for rule in spec.get("ingress") or []:
                for peer in rule.get("from") or []:
                    if not _is_tools_namespace_peer(peer):
                        continue
                    assert (
                        match_labels
                    ), f"Cross-namespace policy {np['metadata']['name']} must not use podSelector: {{}}"
                    peer_pod_labels = (peer.get("podSelector") or {}).get("matchLabels") or {}
                    assert (
                        peer_pod_labels.get("tier") == "airflow"
                    ), f"101ed4-tools ingress in {np['metadata']['name']} must require tier: airflow"
                    ports = rule.get("ports") or []
                    assert ports, f"101ed4-tools ingress in {np['metadata']['name']} must specify ports"
                    for p in ports:
                        allowed_targets.add((match_labels["app.kubernetes.io/name"], p["port"]))

        expected = {(MONGODB_NAME, 27017), (APP_NAME, 3000)}
        if env == "dev":
            expected.add((CHES_MOCK_NAME, 3025))
        assert allowed_targets == expected

    @pytest.mark.parametrize("env", MAIN_ENVS)
    def test_weasyprint_ingress_isolation(self, rendered_main: dict[str, list[dict[str, Any]]], env: str) -> None:
        docs = rendered_main[env]
        weasy_labels = _pod_labels(_find_workload(docs, "Deployment", WEASYPRINT_NAME))
        app_labels = _pod_labels(_find_workload(docs, "Deployment", APP_NAME))
        backup_labels = _pod_labels(_find_workload(docs, "Deployment", BACKUP_DEPLOY_NAME))

        matching_nps = [
            np for np in _network_policies(docs) if _selector_matches(np["spec"].get("podSelector"), weasy_labels)
        ]

        ingress_rules = [
            rule
            for np in matching_nps
            if "Ingress" in (np["spec"].get("policyTypes") or [])
            for rule in (np["spec"].get("ingress") or [])
        ]
        assert len(ingress_rules) == 1
        rule = ingress_rules[0]
        assert rule.get("ports") == [{"protocol": "TCP", "port": 8080}]
        peers = rule.get("from") or []
        assert len(peers) == 1
        assert "namespaceSelector" not in peers[0]
        peer_selector = peers[0]["podSelector"]
        assert _selector_matches(peer_selector, app_labels)
        assert not _selector_matches(peer_selector, backup_labels)
        assert not _selector_matches(peer_selector, weasy_labels)

    @pytest.mark.parametrize("env", MAIN_ENVS)
    def test_mongodb_isolation(
        self,
        rendered_main: dict[str, list[dict[str, Any]]],
        rendered_main_upgrade: dict[str, list[dict[str, Any]]],
        env: str,
    ) -> None:
        docs = rendered_main[env]
        mongo_labels = _pod_labels(_find_workload(docs, "StatefulSet", MONGODB_NAME))
        arbiter_labels = _pod_labels(_find_workload(docs, "StatefulSet", MONGODB_ARBITER_NAME))
        app_labels = _pod_labels(_find_workload(docs, "Deployment", APP_NAME))
        backup_labels = _pod_labels(_find_workload(docs, "Deployment", BACKUP_DEPLOY_NAME))
        pre_backup_labels = _pod_labels(_find_workload(rendered_main_upgrade[env], "Job", PRE_BACKUP_JOB_NAME))
        weasy_labels = _pod_labels(_find_workload(docs, "Deployment", WEASYPRINT_NAME))

        matching_nps = [
            np for np in _network_policies(docs) if _selector_matches(np["spec"].get("podSelector"), mongo_labels)
        ]
        for np in matching_nps:
            assert _selector_matches(np["spec"].get("podSelector"), arbiter_labels)

        ingress_rules = [
            rule
            for np in matching_nps
            if "Ingress" in (np["spec"].get("policyTypes") or [])
            for rule in (np["spec"].get("ingress") or [])
        ]
        assert (
            len(ingress_rules) == 1
        ), f"Expected single scoped MongoDB ingress rule in {env}, got {len(ingress_rules)}"
        rule = ingress_rules[0]
        assert rule.get("ports") == [{"protocol": "TCP", "port": 27017}]
        peers = rule.get("from") or []
        assert peers, "MongoDB ingress rule must explicitly restrict peers"

        same_ns_selectors = [p["podSelector"] for p in peers if "namespaceSelector" not in p and "podSelector" in p]
        migrations = [_pod_labels(_find_workload(rendered_main_upgrade[env], "Job", name)) for name in MIGRATION_JOBS]
        for allowed_labels in (mongo_labels, arbiter_labels, app_labels, backup_labels, pre_backup_labels, *migrations):
            assert any(_selector_matches(s, allowed_labels) for s in same_ns_selectors)
        assert not any(_selector_matches(s, weasy_labels) for s in same_ns_selectors)

        for blocked_name in (EMAIL_NAME, MAILPIT_NAME, CHES_MOCK_NAME, NATS_NAME, NATS_PROVISION_NAME):
            matches = [
                d for d in docs if d.get("kind") == "Deployment" and d.get("metadata", {}).get("name") == blocked_name
            ]
            for dep in matches:
                labels = _pod_labels(dep)
                assert not any(
                    _selector_matches(s, labels) for s in same_ns_selectors
                ), f"{blocked_name} must not be allowed to reach {MONGODB_NAME}"

        cross_ns_peers = [p for p in peers if "namespaceSelector" in p]
        assert len(cross_ns_peers) == 1
        assert _is_tools_namespace_peer(cross_ns_peers[0])
        assert cross_ns_peers[0]["podSelector"] == {"matchLabels": {"tier": "airflow"}}


# Settings an earlier release saved from the pre-hardening values files. `--reset-then-reuse-values`
# re-applies these on `make upgrade-db`, so the current values files must be passed to override them.
LEGACY_RELEASE_VALUES = {
    "global": {"serviceAccountName": VAULT_SA},
    "mailpit": {"enabled": True, "route": {"enabled": True}},
    "ches-mock": {"enabled": True},
}


def _upgrade_db_recipe() -> str:
    lines = (HELM_MAIN_DIR / "Makefile").read_text(encoding="utf-8").splitlines()
    start = lines.index("upgrade-db:") + 1
    recipe: list[str] = []
    for line in lines[start:]:
        if not line.startswith("\t"):
            break
        recipe.append(line.strip().rstrip("\\").strip())
    return " ".join(recipe)


class TestUpgradeDbReusedValues:
    def test_upgrade_db_reapplies_current_values_files(self) -> None:
        recipe = _upgrade_db_recipe()
        assert "--reset-then-reuse-values" in recipe
        assert "--reuse-values" not in recipe.replace("--reset-then-reuse-values", "")
        values_flag = "-f values.yaml"
        env_flag = '-f "values-${NAMESPACE}.yaml"'
        assert values_flag in recipe
        assert env_flag in recipe
        assert recipe.index(values_flag) < recipe.index(env_flag)

    def test_legacy_release_values_reenable_mailpit_without_current_files(
        self, prepared_main_dir: Path, tmp_path: Path
    ) -> None:
        legacy = tmp_path / "legacy-release-values.yaml"
        legacy.write_text(yaml.safe_dump(LEGACY_RELEASE_VALUES), encoding="utf-8")
        docs = _render_helm("pltsvc", prepared_main_dir, "101ed4-test", [legacy])
        kinds_and_names = {(d.get("kind"), d.get("metadata", {}).get("name")) for d in docs}
        assert ("Route", MAILPIT_NAME) in kinds_and_names

    @pytest.mark.parametrize("env", MAIN_ENVS)
    def test_current_values_files_override_legacy_release_values(
        self, prepared_main_dir: Path, tmp_path: Path, env: str
    ) -> None:
        legacy = tmp_path / "legacy-release-values.yaml"
        legacy.write_text(yaml.safe_dump(LEGACY_RELEASE_VALUES), encoding="utf-8")
        docs = _render_helm(
            "pltsvc",
            prepared_main_dir,
            f"101ed4-{env}",
            [legacy, prepared_main_dir / VALUES_YAML, prepared_main_dir / f"values-101ed4-{env}.yaml"],
            extra_args=[*UPGRADE_ARGS, "--set", "app.migration.enabled=false"],
        )
        kinds_and_names = {(d.get("kind"), d.get("metadata", {}).get("name")) for d in docs}
        assert ("Route", MAILPIT_NAME) not in kinds_and_names
        assert (MAILPIT_NAME, 8025) not in _openshift_routed_targets(docs)
        if env != "dev":
            names = {d.get("metadata", {}).get("name", "") for d in docs}
            assert not any("mailpit" in n or "ches-mock" in n for n in names), f"mock services rendered in {env}"
        for doc in docs:
            if doc["kind"] not in ("Deployment", "StatefulSet", "Job"):
                continue
            name = doc["metadata"]["name"]
            if name in (APP_NAME, BACKUP_DEPLOY_NAME, PRE_BACKUP_JOB_NAME, NATS_PROVISION_NAME):
                continue
            assert _pod_spec(doc).get("serviceAccountName") != VAULT_SA, f"{name} in {env} must not use {VAULT_SA}"
