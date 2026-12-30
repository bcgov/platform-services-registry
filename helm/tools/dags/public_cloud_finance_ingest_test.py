from datetime import datetime, timedelta

from airflow import DAG
from airflow.operators.python import PythonOperator
from _finance_ingest import trigger_finance_ingest_from_env
from _task_failure_callback import send_alert

# TEST_* overrides let local Airflow (sandbox/docker-compose-airflow.yml) run real Forge billing
# against the local registry. In the cluster these are unset and the Silver test defaults apply.
DEFAULT_BASE_URL = "https://test-pltsvc.apps.silver.devops.gov.bc.ca"
DEFAULT_KEYCLOAK_AUTH_URL = "https://test.loginproxy.gov.bc.ca/auth"
DEFAULT_KEYCLOAK_REALM = "platform-services"

with DAG(
    dag_id="public_cloud_finance_ingest_test",
    schedule="15 6 * * *",
    start_date=datetime(2026, 8, 1),
    is_paused_upon_creation=True,
    catchup=False,
    default_args={"retries": 2, "retry_delay": timedelta(minutes=5)},
    tags=["public-cloud", "finance"],
) as dag:
    PythonOperator(
        task_id="ingest-public-cloud-finance-test",
        python_callable=trigger_finance_ingest_from_env,
        op_kwargs={
            "base_url": DEFAULT_BASE_URL,
            "base_url_env": "TEST_REGISTRY_BASE_URL",
            "kc_auth_url": DEFAULT_KEYCLOAK_AUTH_URL,
            "kc_auth_url_env": "TEST_KEYCLOAK_AUTH_URL",
            "kc_realm": DEFAULT_KEYCLOAK_REALM,
            "kc_realm_env": "TEST_KEYCLOAK_REALM",
            "kc_client_id_env": "TEST_FINANCE_SA_ID",
            "kc_client_secret_env": "TEST_FINANCE_SA_SECRET",  # pragma: allowlist secret
            # Keep saves and retries inside the task timeout; leftover months are retried next run.
            "time_budget_seconds": 58 * 60,
            # Reads TEST_FINANCE_AWS_* / TEST_FINANCE_AZURE_* only; see _finance_credentials.
            "billing_env": "TEST",
        },
        execution_timeout=timedelta(minutes=60),
        on_failure_callback=lambda context: send_alert(context, context["dag"].dag_id),
    )
