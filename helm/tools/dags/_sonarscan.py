from __future__ import annotations

from datetime import datetime, timedelta

from airflow import DAG
from airflow.operators.python import PythonOperator
from airflow.providers.cncf.kubernetes.operators.pod import KubernetesPodOperator
from airflow.utils.trigger_rule import TriggerRule
from kubernetes.client import (
    V1EnvVar,
    V1EnvVarSource,
    V1PersistentVolumeClaimVolumeSource,
    V1ResourceRequirements,
    V1SecretKeySelector,
    V1Volume,
    V1VolumeMount,
)

from _projects import fetch_sonarscan_projects_from_env, load_sonarscan_results
from _task_failure_callback import send_alert

DEFAULT_CONCURRENCY = 5
AIRFLOW_VARIABLES_SECRET = "airflow-variables"  # pragma: allowlist secret
SHARED_VOLUME_NAME = "secdash-airflow-shared"
SONARSCAN_IMAGE = "ghcr.io/bcgov/pltsvc-secdashboard-sonarscan:d45cd18c9c1eb5c5fcb4f0e82f47e980092c53a3"
SONARSCAN_SECRET_ENV_VARS = (
    "GH_TOKEN",
    "SONARQUBE_URL",
    "SONARQUBE_TOKEN",
    "SONARQUBE_USER",
    "SONARQUBE_PASS",
)


def _secret_env_var(name: str, key: str | None = None) -> V1EnvVar:
    return V1EnvVar(
        name=name,
        value_from=V1EnvVarSource(
            secret_key_ref=V1SecretKeySelector(
                name=AIRFLOW_VARIABLES_SECRET,
                key=key or name,
            )
        ),
    )


def build_sonarscan_dag(
    env: str,
    schedule: str,
    concurrency: int = DEFAULT_CONCURRENCY,
) -> DAG:
    mongo_conn_id = f"pltsvc-{env}"
    fetch_task_id = f"fetch-sonarscan-projects-{env}"
    start_date = datetime.now() - timedelta(days=1)

    with DAG(
        dag_id=f"sonarscan_{env}",
        schedule=schedule,
        start_date=start_date,
        max_active_tasks=concurrency,
        is_paused_upon_creation=True,
    ) as dag:
        # Step 1. Identify and gather information for all currently active projects, including their host details.
        t1 = PythonOperator(
            task_id=fetch_task_id,
            python_callable=fetch_sonarscan_projects_from_env,
            op_kwargs={"mongo_conn_id": mongo_conn_id, "concurrency": concurrency, "gh_token_env": "GH_TOKEN"},
            on_failure_callback=lambda context: send_alert(context, context["dag"].dag_id),
        )

        shared_volume = V1Volume(
            name=SHARED_VOLUME_NAME,
            persistent_volume_claim=V1PersistentVolumeClaimVolumeSource(claim_name=SHARED_VOLUME_NAME),
        )
        shared_volume_mount = V1VolumeMount(mount_path="/mnt", name=SHARED_VOLUME_NAME)

        # Step 2. Execute one or multiple instances of Sonar scan runners to analyze the identified projects.
        processing_tasks = [
            KubernetesPodOperator(
                task_id=f"sonarscan-{i}",
                name=f"sonarscan-{i}",
                namespace="101ed4-tools",
                image=SONARSCAN_IMAGE,
                env_vars=[
                    V1EnvVar(
                        name="PROJECTS",
                        value=f"{{{{ti.xcom_pull(task_ids='{fetch_task_id}', key='{i}')}}}}",
                    ),
                    V1EnvVar(name="CONTEXT", value=mongo_conn_id),
                    *(_secret_env_var(secret_name) for secret_name in SONARSCAN_SECRET_ENV_VARS),
                ],
                container_resources=V1ResourceRequirements(
                    limits={"memory": "3Gi", "cpu": "1000m"},
                    requests={"memory": "500Mi", "cpu": "50m"},
                ),
                volumes=[shared_volume],
                volume_mounts=[shared_volume_mount],
                on_finish_action="delete_pod",
                in_cluster=True,
                do_xcom_push=False,
                get_logs=True,
            )
            for i in range(1, concurrency + 1)
        ]

        # Step 3. Update or create records in the database with the results obtained from the Sonar scans.
        t3 = PythonOperator(
            task_id="load-sonarscan-results",
            python_callable=load_sonarscan_results,
            op_kwargs={"mongo_conn_id": mongo_conn_id},
            trigger_rule=TriggerRule.ALL_DONE,
            on_failure_callback=lambda context: send_alert(context, context["dag"].dag_id),
            dag=dag,
        )

        t1 >> processing_tasks >> t3

    return dag
