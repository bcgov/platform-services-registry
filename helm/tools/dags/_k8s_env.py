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
