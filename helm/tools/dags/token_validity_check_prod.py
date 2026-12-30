from datetime import datetime, timedelta

from airflow import DAG
from airflow.operators.python import PythonOperator
from _task_failure_callback import send_alert
from _token_check import call_token_check_api_from_env

# Environment-specific defaults (credentials and overrides are resolved at task execution time)
BASE_URL = "https://registry.developer.gov.bc.ca"
KEYCLOAK_AUTH_URL = "https://loginproxy.gov.bc.ca/auth"
KEYCLOAK_REALM = "platform-services"

with DAG(
    dag_id="token_validity_check_prod",
    description="Daily credentials and tokens check for production environment",
    schedule="0 3 * * *",
    start_date=datetime.now() - timedelta(days=1),
    is_paused_upon_creation=True,
    catchup=False,
) as dag:

    token_check_task = PythonOperator(
        task_id="call-token-check-api-production",
        python_callable=call_token_check_api_from_env,
        op_kwargs={
            "default_base_url": BASE_URL,
            "base_url_env_var": "PROD_REGISTRY_BASE_URL",
            "default_kc_auth_url": KEYCLOAK_AUTH_URL,
            "kc_auth_url_env_var": "PROD_KEYCLOAK_AUTH_URL",
            "default_kc_realm": KEYCLOAK_REALM,
            "kc_realm_env_var": "PROD_KEYCLOAK_REALM",
            "client_id_env_vars": ("PROD_TOKEN_CHECK_SA_ID", "PROD_REGISTRY_SA_ID"),
            "client_secret_env_vars": ("PROD_TOKEN_CHECK_SA_SECRET", "PROD_REGISTRY_SA_SECRET"),
        },
        on_failure_callback=lambda context: send_alert(context, context["dag"].dag_id),
    )
