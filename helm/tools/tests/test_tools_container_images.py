"""Tests verifying org-controlled container images for helm/tools."""

from __future__ import annotations

import re
from pathlib import Path

import yaml

from _helm_test_utils import (
    HELM_TOOLS_DIR,
    REPO_ROOT,
    TOOLS_VALUE_FILES,
    render_helm_template,
    stage_tools_chart_without_dependencies,
)

RSYNC_DOCKERFILE = REPO_ROOT / "tools" / "rsync" / "Dockerfile"
LEGACY_RSYNC_DOCKERFILE = REPO_ROOT / "app" / "Dockerfile.rsync"
BUILD_TOOLS_WORKFLOW = REPO_ROOT / ".github" / "workflows" / "build-push-tools.yml"

DISALLOWED_IMAGE_PREFIXES = ("junminahn/", "ghcr.io/egose/")
SAMPLE_DIGEST = "sha256:" + ("a" * 64)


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


def test_no_latest_tag_in_rsync_template_and_values():
    job_template = (HELM_TOOLS_DIR / "templates" / "job.yaml").read_text(encoding="utf-8")
    assert ":latest" not in job_template

    tools_values = yaml.safe_load((HELM_TOOLS_DIR / "values.yaml").read_text(encoding="utf-8"))
    rsync_image = tools_values["dags"]["rsyncImage"]
    assert rsync_image["registry"] == "ghcr.io"
    assert rsync_image["repository"].startswith("bcgov/")
    assert str(rsync_image["tag"]).strip() not in ("", "latest")


def test_rsync_dockerfile_and_workflow_are_configured():
    assert RSYNC_DOCKERFILE.is_file(), "tools/rsync/Dockerfile must exist"
    assert not LEGACY_RSYNC_DOCKERFILE.exists(), "Legacy app/Dockerfile.rsync should be removed"

    dockerfile = RSYNC_DOCKERFILE.read_text(encoding="utf-8")
    assert re.search(
        r"^FROM\s+alpine:\d+\.\d+\.\d+", dockerfile, re.MULTILINE
    ), "tools/rsync/Dockerfile must pin an explicit alpine patch version"
    assert ":latest" not in dockerfile
    assert "rsync" in dockerfile
    assert re.search(
        r"^USER\s+[1-9]\d*(?::\d+)?$", dockerfile, re.MULTILINE
    ), "tools/rsync/Dockerfile must run as a numeric non-root USER"

    workflow = yaml.safe_load(BUILD_TOOLS_WORKFLOW.read_text(encoding="utf-8"))
    rsync_job = workflow["jobs"]["build-push-rsync"]
    build_step = next(step for step in rsync_job["steps"] if step.get("name") == "Build and Push")
    assert build_step["with"]["image-name"] == "bcgov/pltsvc-tools-rsync"
    assert build_step["with"]["docker-context"] == "tools/rsync"
    assert build_step["with"]["docker-file"] == "tools/rsync/Dockerfile"


def _render_dags_copy_container(tmp_path: Path, extra_args: list[str] | None = None) -> dict:
    staged = stage_tools_chart_without_dependencies(tmp_path)
    docs = render_helm_template(
        "secdash",
        staged,
        TOOLS_VALUE_FILES,
        extra_args=["--is-upgrade", "--set", "dags.sha=testsha", *(extra_args or [])],
    )
    jobs = [
        doc
        for doc in docs
        if doc.get("kind") == "Job" and doc.get("metadata", {}).get("name") == "secdash-airflow-dags-copy"
    ]
    assert len(jobs) == 1, "Expected secdash-airflow-dags-copy Job to render"
    containers = _get_job_containers(jobs[0])
    assert len(containers) == 1
    return containers[0]


def test_helm_tools_renders_org_rsync_image(tmp_path: Path):
    container = _render_dags_copy_container(tmp_path)
    image = container["image"]
    assert image.startswith("ghcr.io/bcgov/pltsvc-tools-rsync:")
    assert not image.endswith(":latest")
    assert container["imagePullPolicy"] == "IfNotPresent"


def test_helm_tools_renders_rsync_image_digest(tmp_path: Path):
    container = _render_dags_copy_container(
        tmp_path,
        extra_args=[
            "--set",
            f"dags.rsyncImage.digest={SAMPLE_DIGEST}",
            "--set",
            "dags.rsyncImage.pullPolicy=Always",
        ],
    )
    assert container["image"] == f"ghcr.io/bcgov/pltsvc-tools-rsync@{SAMPLE_DIGEST}"
    assert container["imagePullPolicy"] == "Always"
