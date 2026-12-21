import re
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

REPO_ROOT = Path(__file__).resolve().parents[3]
WORKFLOWS_DIR = REPO_ROOT / ".github" / "workflows"
ACTIONS_DIR = REPO_ROOT / ".github" / "actions"

ACTION_MANIFEST = "action.yml"
SETUP_OPENSHIFT_ACTION = "setup-openshift"
NEW_TAG_OUTPUT_EXPR = "${{ steps.new-tag.outputs.tag }}"
RELEASE_WORKFLOW = WORKFLOWS_DIR / "release-tag-changelog.yml"
TAG_STEP = "Determine Tag Version"
CA_DATA_INPUT = "certificate_authority_data"
STEPS_KEY = "steps"

EXPRESSION_RE = re.compile(r"\$\{\{[^}]+\}\}")
UNTRUSTED_RUN_EXPR_RE = re.compile(
    r"\$\{\{\s*(?:inputs\.|github\.event\.inputs\.|github\.event\.release\.|steps\.[^}]+\.outputs\.)"
)
PINNED_ACTION_RE = re.compile(r"@[0-9a-f]{40}$")

HARDENED_WORKFLOWS = [
    RELEASE_WORKFLOW,
    WORKFLOWS_DIR / "terraform-keycloak.yml",
    WORKFLOWS_DIR / "terraform-sysdig.yml",
    WORKFLOWS_DIR / "dispatch-deploy.yml",
    WORKFLOWS_DIR / "deploy-prod.yml",
    WORKFLOWS_DIR / "deploy-test.yml",
    WORKFLOWS_DIR / "mkdocs.yml",
]

HARDENED_ACTIONS = [
    ACTIONS_DIR / "ms-teams-notification" / ACTION_MANIFEST,
    ACTIONS_DIR / SETUP_OPENSHIFT_ACTION / ACTION_MANIFEST,
    ACTIONS_DIR / "setup-tools" / ACTION_MANIFEST,
]

ALL_YAML_FILES = sorted(WORKFLOWS_DIR.glob("*.yml")) + sorted(ACTIONS_DIR.glob(f"*/{ACTION_MANIFEST}"))


def load_yaml(path: Path) -> dict:
    with path.open("r", encoding="utf-8") as handle:
        data = yaml.safe_load(handle)
    assert isinstance(data, dict), f"{path} did not parse to a YAML mapping"
    return data


def iter_steps(doc: dict):
    if "jobs" in doc and isinstance(doc["jobs"], dict):
        for job_name, job in doc["jobs"].items():
            for step in job.get(STEPS_KEY, []):
                yield job_name, step
    runs = doc.get("runs")
    if isinstance(runs, dict):
        for step in runs.get(STEPS_KEY, []):
            yield "composite", step


def find_step(steps: list[dict], name: str) -> dict:
    return next(step for step in steps if step.get("name") == name)


def run_bash(script: str, **env: str):
    bash_path = shutil.which("bash")
    assert bash_path is not None, "bash executable not found on PATH"
    return subprocess.run(
        [bash_path, "-e", "-c", script],
        env=env,
        check=False,
    )


@pytest.mark.parametrize("yaml_path", ALL_YAML_FILES, ids=lambda p: str(p.relative_to(REPO_ROOT)))
def test_all_workflows_and_actions_parse_cleanly(yaml_path: Path):
    doc = load_yaml(yaml_path)
    assert doc


@pytest.mark.parametrize("yaml_path", ALL_YAML_FILES, ids=lambda p: str(p.relative_to(REPO_ROOT)))
def test_all_third_party_actions_are_sha_pinned(yaml_path: Path):
    doc = load_yaml(yaml_path)
    for scope, step in iter_steps(doc):
        uses = step.get("uses")
        if not uses or uses.startswith("./"):
            continue
        assert PINNED_ACTION_RE.search(
            uses
        ), f"{yaml_path.relative_to(REPO_ROOT)} [{scope}] has unpinned action: {uses}"


@pytest.mark.parametrize(
    "yaml_path",
    HARDENED_WORKFLOWS + HARDENED_ACTIONS,
    ids=lambda p: str(p.relative_to(REPO_ROOT)),
)
def test_no_expression_interpolation_in_hardened_scripts_and_runs(yaml_path: Path):
    doc = load_yaml(yaml_path)
    for scope, step in iter_steps(doc):
        run_cmd = step.get("run")
        if isinstance(run_cmd, str):
            assert not EXPRESSION_RE.search(run_cmd), (
                f"{yaml_path.relative_to(REPO_ROOT)} [{scope}] step '{step.get('name', '')}' "
                f"interpolates GitHub expressions directly in run:"
            )
            assert not UNTRUSTED_RUN_EXPR_RE.search(run_cmd)

        uses = step.get("uses", "")
        with_block = step.get("with", {})
        if "actions/github-script" in uses and isinstance(with_block, dict):
            script = with_block.get("script", "")
            assert not EXPRESSION_RE.search(script), (
                f"{yaml_path.relative_to(REPO_ROOT)} [{scope}] step '{step.get('name', '')}' "
                f"interpolates GitHub expressions directly in actions/github-script script:"
            )


def test_release_tag_changelog_uses_env_in_bash_and_github_script():
    doc = load_yaml(RELEASE_WORKFLOW)
    steps = doc["jobs"]["tag-changelog"][STEPS_KEY]
    by_name = {step.get("name"): step for step in steps if step.get("name")}

    determine = by_name[TAG_STEP]
    assert determine["env"]["INPUT_TAG"] == "${{ github.event.inputs.tag }}"
    assert '"$INPUT_TAG"' in determine["run"]

    create_tag = by_name["Create a tag and update changelog"]
    assert create_tag["env"]["NEW_TAG"] == NEW_TAG_OUTPUT_EXPR
    assert '"$NEW_TAG"' in create_tag["run"]

    set_vars = by_name["Set output variables"]
    assert set_vars["env"]["NEW_TAG"] == NEW_TAG_OUTPUT_EXPR
    assert "openssl rand" in set_vars["run"]

    create_pr = by_name["Create Pull Request"]
    assert create_pr["env"]["PR_BODY"] == "${{ steps.vars.outputs.pr_body }}"
    assert create_pr["env"]["NEW_TAG"] == NEW_TAG_OUTPUT_EXPR
    assert create_pr["env"]["BASE_BRANCH"] == "${{ steps.vars.outputs.base }}"
    script = create_pr["with"]["script"]
    assert "process.env.PR_BODY" in script
    assert "process.env.NEW_TAG" in script
    assert "process.env.BASE_BRANCH" in script
    assert not EXPRESSION_RE.search(script)


@pytest.mark.parametrize("tag", ["1.2.3", "1.2.3\n", "1.2.3\ntag=4.5.6", "extra\n1.2.3", "1x2x3"])
def test_release_tag_writes_only_a_single_version(tmp_path: Path, tag: str):
    steps = load_yaml(RELEASE_WORKFLOW)["jobs"]["tag-changelog"][STEPS_KEY]
    output = tmp_path / "output"
    result = run_bash(find_step(steps, TAG_STEP)["run"], INPUT_TAG=tag, GITHUB_OUTPUT=str(output))
    if tag == "1.2.3":
        assert result.returncode == 0
        assert output.read_text() == "tag=1.2.3\n"
    else:
        assert result.returncode != 0
        assert not output.exists()


def test_dispatch_deploy_validates_image_tag_and_uses_env():
    doc = load_yaml(WORKFLOWS_DIR / "dispatch-deploy.yml")
    deploy_step = find_step(doc["jobs"]["deploy"][STEPS_KEY], "Deploy apps with Helm chart")

    assert deploy_step["env"]["IMAGE_TAG"] == "${{ inputs.imageTag }}"
    assert deploy_step["env"]["TARGET_NAMESPACE"] == "${{ vars.OPENSHIFT_NAMESPACE }}"
    run_script = deploy_step["run"]
    assert 'NAMESPACE="$TARGET_NAMESPACE"' in run_script
    assert 'IMAGE_TAG="$IMAGE_TAG"' in run_script

    valid_tags = [
        "1.2.3",
        "0.0.1-rc.1",
        "12.34.56-beta-1.2",
        "a" * 40,
        "0123456789abcdef" * 2 + "01234567",
    ]
    invalid_tags = [
        "",
        "v1.2.3",
        "1.2.3; whoami",
        "1.2.3 $(id)",
        "1.2.3\n2.3.4",
        "A" * 40,
        "g" * 40,
        "latest",
    ]

    for tag in valid_tags + invalid_tags:
        result = run_bash("make() { :; }\n" + run_script, IMAGE_TAG=tag)
        assert (result.returncode == 0) == (tag in valid_tags), tag


@pytest.mark.parametrize("workflow_name", ["deploy-prod.yml", "deploy-test.yml"])
def test_deploy_workflows_avoid_inline_expressions(workflow_name: str, tmp_path: Path):
    doc = load_yaml(WORKFLOWS_DIR / workflow_name)
    deploy_steps = doc["jobs"]["deploy"][STEPS_KEY]
    deploy_step = find_step(deploy_steps, "Deploy apps with Helm chart")
    assert "TARGET_NAMESPACE" in deploy_step["env"]
    assert 'NAMESPACE="$TARGET_NAMESPACE"' in deploy_step["run"]
    if "set-tag" in doc["jobs"]:
        assert deploy_step["env"]["IMAGE_TAG"] == "${{ needs.set-tag.outputs.image_tag }}"
        assert 'IMAGE_TAG="$IMAGE_TAG"' in deploy_step["run"]
        script = find_step(doc["jobs"]["set-tag"][STEPS_KEY], "Set IMAGE_TAG")["run"]
    else:
        assert deploy_step["env"]["RELEASE_TAG"] == "${{ github.event.release.tag_name }}"
        script = (
            'make() { echo "image_tag=${3#IMAGE_TAG=}" > "$GITHUB_OUTPUT"; }\nkubectl() { :; }\n' + deploy_step["run"]
        )

    output = tmp_path / "output"
    for tag in ['v1.2.3"bad', "v1.2.3$bad", "v1.2.3\nextra"]:
        assert run_bash(script, RELEASE_TAG=tag, GITHUB_OUTPUT=str(output)).returncode != 0
        assert not output.exists()
    assert run_bash(script, RELEASE_TAG="v1.2.3-rc.1", GITHUB_OUTPUT=str(output)).returncode == 0
    assert output.read_text() == "image_tag=1.2.3-rc.1\n"

    notify_success = find_step(deploy_steps, "Notify MS Teams on Success")
    assert "github.event.release" not in str(notify_success.get("with", {}).get("data", ""))
    assert "github.ref_name" not in str(notify_success.get("with", {}).get("data", ""))


def test_ms_teams_notification_sends_literal_payload():
    doc = load_yaml(ACTIONS_DIR / "ms-teams-notification" / ACTION_MANIFEST)
    steps = doc["runs"][STEPS_KEY]
    assert len(steps) == 1
    step = steps[0]
    assert step["env"]["WEBHOOK_URL"] == "${{ inputs.webhook-url }}"
    assert step["env"]["PAYLOAD_DATA"] == "${{ inputs.data }}"
    assert '--data-raw "$PAYLOAD_DATA" -- "$WEBHOOK_URL"' in step["run"]
    assert not EXPRESSION_RE.search(step["run"])


@pytest.mark.parametrize(
    ("workflow_name", "expected_env", "expected_secret_marker"),
    [
        ("terraform-keycloak.yml", "tf-keycloak", "CLIENT_SECRET"),
        ("terraform-sysdig.yml", "tf-sysdig", "SYSDIG"),
    ],
)
def test_terraform_workflows_isolate_pr_validation_from_secrets(
    workflow_name: str,
    expected_env: str,
    expected_secret_marker: str,
):
    path = WORKFLOWS_DIR / workflow_name
    doc = load_yaml(path)

    jobs = doc["jobs"]
    assert set(jobs.keys()) == {"validate", "apply"}

    validate_job = jobs["validate"]
    assert validate_job.get("if") == "github.event_name == 'pull_request'"
    assert validate_job.get("permissions") == {"contents": "read"}
    assert "environment" not in validate_job

    validate_serialized = yaml.safe_dump(validate_job)
    for forbidden in ("secrets.", "OPENSHIFT_TOKEN", "CLIENT_SECRET", "SYSDIG", SETUP_OPENSHIFT_ACTION):
        assert forbidden not in validate_serialized, f"{workflow_name} validate job must not reference {forbidden}"

    validate_runs = "\n".join(s.get("run", "") for s in validate_job[STEPS_KEY])
    assert "terraform fmt -check" in validate_runs
    assert "terraform init -backend=false" in validate_runs
    assert "terraform validate" in validate_runs

    apply_job = jobs["apply"]
    apply_if = apply_job.get("if", "")
    assert "pull_request" not in apply_if
    assert "github.event_name == 'push'" in apply_if
    assert "github.event_name == 'workflow_dispatch'" in apply_if
    assert "refs/heads/main" in apply_if
    assert apply_job.get("environment", {}).get("name") == expected_env

    apply_serialized = yaml.safe_dump(apply_job)
    assert "OPENSHIFT_TOKEN" in apply_serialized
    assert expected_secret_marker in apply_serialized

    apply_runs = "\n".join(s.get("run", "") for s in apply_job[STEPS_KEY])
    assert "terraform fmt -check" in apply_runs
    assert "terraform init" in apply_runs
    assert "GITHUB_ENV" not in apply_runs
    plan = find_step(apply_job[STEPS_KEY], "Terraform Plan")
    assert plan["run"] == "terraform plan -no-color -out=tfplan"
    assert not plan.get("continue-on-error")
    assert expected_secret_marker in str(plan["env"])
    apply = find_step(apply_job[STEPS_KEY], "Terraform Apply")
    assert apply["run"] == "terraform apply -auto-approve tfplan"
    assert "env" not in apply


def test_setup_openshift_enables_tls_verification_and_supports_custom_ca():
    doc = load_yaml(ACTIONS_DIR / SETUP_OPENSHIFT_ACTION / ACTION_MANIFEST)
    ca_input = doc["inputs"][CA_DATA_INPUT]
    assert ca_input["required"] is False

    oc_login_steps = [step for step in doc["runs"][STEPS_KEY] if "redhat-actions/oc-login" in step.get("uses", "")]
    assert len(oc_login_steps) == 2

    for step in oc_login_steps:
        assert step["with"].get("insecure_skip_tls_verify") is False

    without_ca = [s for s in oc_login_steps if CA_DATA_INPUT not in s["with"]]
    with_ca = [s for s in oc_login_steps if CA_DATA_INPUT in s["with"]]
    assert len(without_ca) == 1
    assert len(with_ca) == 1
    assert f"{CA_DATA_INPUT} == ''" in without_ca[0].get("if", "")
    assert f"{CA_DATA_INPUT} != ''" in with_ca[0].get("if", "")


def test_setup_tools_pins_pnpm_and_custom_asdf_plugins():
    doc = load_yaml(ACTIONS_DIR / "setup-tools" / ACTION_MANIFEST)
    steps = doc["runs"][STEPS_KEY]

    pnpm_step = next(s for s in steps if s.get("uses", "").startswith("pnpm/setup@"))
    assert PINNED_ACTION_RE.search(pnpm_step["uses"])

    cache_step = next(s for s in steps if s.get("with", {}).get("path") == "~/.asdf")
    pin_step = find_step(steps, "Pin custom asdf plugins")
    install_step = find_step(steps, "Install asdf tools")
    assert steps.index(cache_step) < steps.index(pin_step) < steps.index(install_step)
    assert not any("egose/actions/asdf-tools@" in s.get("uses", "") for s in steps)
    assert 'asdf install "$tool" "$version"' in install_step["run"]
    pin_run = pin_step["run"]
    assert re.search(
        r"pin_plugin\s+sonarscanner\s+https://github\.com/virtualstaticvoid/asdf-sonarscanner\.git\s+[0-9a-f]{40}",
        pin_run,
    )
    assert "for plugin in database-tools mongodb-database-tools" in pin_run
    assert re.search(
        r'pin_plugin\s+"\$plugin"\s+https://github\.com/egose/asdf-database-tools\.git\s+[0-9a-f]{40}',
        pin_run,
    )


def test_mkdocs_pins_github_pages_deploy_action():
    doc = load_yaml(WORKFLOWS_DIR / "mkdocs.yml")
    deploy_step = next(
        s for s in doc["jobs"]["mkdocs"][STEPS_KEY] if "JamesIves/github-pages-deploy-action@" in s.get("uses", "")
    )
    assert PINNED_ACTION_RE.search(deploy_step["uses"])
