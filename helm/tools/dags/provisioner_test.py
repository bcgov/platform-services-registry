from airflow import DAG
from airflow.operators.python import PythonOperator
from datetime import datetime, timedelta
from _mark_provisioned import fetch_products_mark_completed_from_env
from _task_failure_callback import send_alert

MONGO_CONN_ID = "pltsvc-test"
PROV_API_URL_ENV = "TEST_PROVISIONER_URL"
MARK_PROV_URL = "https://test-pltsvc.apps.silver.devops.gov.bc.ca/api/v1/private-cloud/products"
KEYCLOAK_AUTH_URL = "https://test.loginproxy.gov.bc.ca/auth"
KEYCLOAK_REALM = "platform-services"
REGISTRY_PROVISION_SA_ID_ENV = "TEST_PROVISION_SA_ID"
REGISTRY_PROVISION_SA_SECRET_ENV = "TEST_PROVISION_SA_SECRET"  # pragma: allowlist secret

with DAG(
    dag_id="provisioner_test",
    schedule="*/7 * * * *",
    start_date=datetime.now() - timedelta(minutes=8),
    is_paused_upon_creation=True,
) as dag:
    t1 = PythonOperator(
        task_id="fetch-products-mark-completed-test",
        python_callable=fetch_products_mark_completed_from_env,
        op_kwargs={
            "provisioner_api_url_env": PROV_API_URL_ENV,
            "mark_provisioned_url": MARK_PROV_URL,
            "mongo_conn_id": MONGO_CONN_ID,
            "kc_auth_url": KEYCLOAK_AUTH_URL,
            "kc_realm": KEYCLOAK_REALM,
            "kc_client_id_env": REGISTRY_PROVISION_SA_ID_ENV,
            "kc_client_secret_env": REGISTRY_PROVISION_SA_SECRET_ENV,
        },
        on_failure_callback=lambda context: send_alert(context, context["dag"].dag_id),
    )
