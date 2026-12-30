"""Dev finance ingest. Dev has no cloud bill: rows are generated from registry
account IDs (see _finance_ingest_dev_data) and persisted through the normal API.
Also runs local Airflow via sandbox/docker-compose-airflow.yml with DEV_* overrides."""

from datetime import datetime, timedelta

from airflow import DAG
from airflow.operators.python import PythonOperator
from _finance_ingest import trigger_finance_ingest_from_env
from _task_failure_callback import send_alert

DEFAULT_BASE_URL = "https://dev-pltsvc.apps.silver.devops.gov.bc.ca"
DEFAULT_KEYCLOAK_AUTH_URL = "https://dev.loginproxy.gov.bc.ca/auth"
DEFAULT_KEYCLOAK_REALM = "platform-services"

with DAG(
    dag_id="public_cloud_finance_ingest_dev",
    schedule="15 6 * * *",
    start_date=datetime(2026, 8, 1),
    is_paused_upon_creation=True,
    catchup=False,
    default_args={"retries": 2, "retry_delay": timedelta(minutes=5)},
    tags=["public-cloud", "finance"],
) as dag:
    PythonOperator(
        task_id="ingest-public-cloud-finance-dev",
        python_callable=trigger_finance_ingest_from_env,
        op_kwargs={
            "base_url": DEFAULT_BASE_URL,
            "base_url_env": "DEV_REGISTRY_BASE_URL",
            "kc_auth_url": DEFAULT_KEYCLOAK_AUTH_URL,
            "kc_auth_url_env": "DEV_KEYCLOAK_AUTH_URL",
            "kc_realm": DEFAULT_KEYCLOAK_REALM,
            "kc_realm_env": "DEV_KEYCLOAK_REALM",
            "kc_client_id_env": "DEV_FINANCE_SA_ID",
            "kc_client_secret_env": "DEV_FINANCE_SA_SECRET",  # pragma: allowlist secret
            # Keep saves and retries inside the task timeout; leftover months are retried next run.
            "time_budget_seconds": 18 * 60,
            "use_dev_data": True,
        },
        execution_timeout=timedelta(minutes=20),
        on_failure_callback=lambda context: send_alert(context, context["dag"].dag_id),
    )
