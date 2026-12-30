"""Tests verifying org-controlled container images for helm/tools."""

from __future__ import annotations

import re
from pathlib import Path

from _helm_test_utils import (
    HELM_TOOLS_DIR,
    REPO_ROOT,
    TOOLS_VALUE_FILES,
    render_helm_template,
    stage_tools_chart_without_dependencies,
)

DISALLOWED_IMAGE_PREFIXES = ("ghcr.io/egose/",)
RSYNC_IMAGE_REPOSITORY = "junminahn/rsync"
DIGEST_PINNED_RSYNC_IMAGE = re.compile(rf"^{re.escape(RSYNC_IMAGE_REPOSITORY)}@sha256:[a-f0-9]{{64}}$")


def _get_job_containers(manifest: dict) -> list[dict]:
    return manifest["spec"]["template"]["spec"]["containers"]


def _collect_tools_chart_files() -> list[Path]:
    files = [p for p in (HELM_TOOLS_DIR / "templates").rglob("*") if p.is_file()]
    files.extend(sorted(HELM_TOOLS_DIR.glob("values*.yaml")))
    return sorted(files)


def test_no_personal_container_images_in_tools_chart():
    offenders: list[str] = []
    for path in _collect_tools_chart_files():
        content = path.read_text(encoding="utf-8")
        for prefix in DISALLOWED_IMAGE_PREFIXES:
            if prefix in content:
                offenders.append(f"{path.relative_to(REPO_ROOT)} contains {prefix!r}")
    assert not offenders, "Personal container image references found:\n" + "\n".join(offenders)


def test_no_latest_tag_in_rsync_template():
    job_template = (HELM_TOOLS_DIR / "templates" / "job.yaml").read_text(encoding="utf-8")
    assert ":latest" not in job_template


def _render_upgrade(tmp_path: Path, extra_args: list[str] | None = None) -> list[dict]:
    staged = stage_tools_chart_without_dependencies(tmp_path)
    return render_helm_template(
        "secdash",
        staged,
        TOOLS_VALUE_FILES,
        extra_args=["--is-upgrade", "--set", "dags.sha=testsha", *(extra_args or [])],
    )


def _dags_copy_container(docs: list[dict]) -> dict:
    jobs = [
        doc
        for doc in docs
        if doc.get("kind") == "Job" and doc.get("metadata", {}).get("name") == "secdash-airflow-dags-copy"
    ]
    assert len(jobs) == 1, "Expected secdash-airflow-dags-copy Job to render"
    containers = _get_job_containers(jobs[0])
    assert len(containers) == 1
    return containers[0]


def test_helm_tools_renders_digest_pinned_rsync_image(tmp_path: Path):
    container = _dags_copy_container(_render_upgrade(tmp_path))
    assert DIGEST_PINNED_RSYNC_IMAGE.match(container["image"]), container["image"]


def test_upgrade_mounts_the_bundled_dags_and_propagates_rsync_exit_status(tmp_path: Path):
    docs = _render_upgrade(tmp_path)
    container = _dags_copy_container(docs)
    assert container["command"] == ["rsync"]
    assert container["args"][-2:] == ["/newdags/", "/dags"]
    config = next(d for d in docs if d["kind"] == "ConfigMap" and d["metadata"]["name"] == "secdash-airflow-dags")
    mounts = {m["mountPath"]: m for m in container["volumeMounts"]}
    assert not mounts["/dags"].get("readOnly")
    for path in (HELM_TOOLS_DIR / "dags").glob("*"):
        if path.suffix not in {".py", ".html"}:
            continue
        assert config["data"][path.name] == path.read_text(encoding="utf-8")
        mount = mounts[f"/newdags/{path.name}"]
        assert mount["readOnly"] is True
        assert mount["subPath"] == path.name
