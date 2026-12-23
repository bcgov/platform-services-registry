from kubernetes.client import V1EnvVar, V1EnvVarSource, V1SecretKeySelector

AIRFLOW_VARIABLES_SECRET = "airflow-variables"  # pragma: allowlist secret


def secret_env_var(name: str, key: str | None = None) -> V1EnvVar:
    """Reference a key in the airflow-variables Secret instead of embedding its value in the pod spec."""
    return V1EnvVar(
        name=name,
        value_from=V1EnvVarSource(
            secret_key_ref=V1SecretKeySelector(
                name=AIRFLOW_VARIABLES_SECRET,
                key=key or name,
            )
        ),
    )


SONARSCAN_SECRET_KEYS = ("GH_TOKEN", "SONARQUBE_URL", "SONARQUBE_TOKEN", "SONARQUBE_USER", "SONARQUBE_PASS")


def sonarscan_env_vars(fetch_task_id: str, index: int, context: str) -> list[V1EnvVar]:
    """Env vars for a sonarscan runner pod; secrets come from the airflow-variables Secret."""
    projects = "{{" + "ti.xcom_pull(task_ids='{}', key='{}')".format(fetch_task_id, index) + "}}"
    return [
        V1EnvVar(name="PROJECTS", value=projects),
        V1EnvVar(name="CONTEXT", value=context),
        *(secret_env_var(key) for key in SONARSCAN_SECRET_KEYS),
    ]
