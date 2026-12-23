"""Shared Helm rendering utilities for helm/tools test suites."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path
from typing import Any

import yaml

REPO_ROOT = Path(__file__).resolve().parents[3]
HELM_TOOLS_DIR = REPO_ROOT / "helm" / "tools"
TOOLS_VALUE_FILES = [
    HELM_TOOLS_DIR / "values.yaml",
    HELM_TOOLS_DIR / "values-101ed4-tools.yaml",
]


def stage_tools_chart_without_dependencies(tmp_path: Path) -> Path:
    """Create a self-contained copy of helm/tools without subchart dependencies."""
    staged = tmp_path / "tools"
    staged.mkdir(parents=True, exist_ok=True)

    chart_meta = yaml.safe_load((HELM_TOOLS_DIR / "Chart.yaml").read_text(encoding="utf-8"))
    chart_meta.pop("dependencies", None)
    (staged / "Chart.yaml").write_text(yaml.safe_dump(chart_meta, sort_keys=False), encoding="utf-8")
    shutil.copytree(HELM_TOOLS_DIR / "templates", staged / "templates")
    shutil.copytree(HELM_TOOLS_DIR / "dags", staged / "dags", ignore=shutil.ignore_patterns("__pycache__"))
    return staged


def prepare_tools_chart_with_dependencies(tmp_path: Path) -> Path:
    """Return a helm/tools chart directory with subchart archives resolved."""
    charts_subdir = HELM_TOOLS_DIR / "charts"
    if charts_subdir.is_dir() and any(charts_subdir.glob("*.tgz")):
        return HELM_TOOLS_DIR

    staged = tmp_path / "tools-full"
    shutil.copytree(
        HELM_TOOLS_DIR,
        staged,
        ignore=shutil.ignore_patterns("__pycache__", ".pytest_cache", "charts"),
    )
    subprocess.run(
        ["helm", "dependency", "update", str(staged)],
        check=True,
        capture_output=True,
        text=True,
    )
    return staged


def render_helm_template(
    release_name: str,
    chart_path: Path,
    value_files: list[Path],
    namespace: str | None = None,
    extra_args: list[str] | None = None,
) -> list[dict[str, Any]]:
    """Render a Helm chart and return all non-empty YAML documents."""
    cmd = ["helm", "template", release_name, str(chart_path)]
    if namespace:
        cmd.extend(["-n", namespace])
    for vf in value_files:
        cmd.extend(["-f", str(vf)])
    if extra_args:
        cmd.extend(extra_args)

    result = subprocess.run(cmd, capture_output=True, text=True, check=False)
    assert (
        result.returncode == 0
    ), f"helm template failed:\ncmd: {' '.join(cmd)}\nstdout:\n{result.stdout}\nstderr:\n{result.stderr}"

    return [doc for doc in yaml.safe_load_all(result.stdout) if doc]
