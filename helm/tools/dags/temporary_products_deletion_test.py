from airflow import DAG
from airflow.operators.python import PythonOperator
from datetime import datetime, timedelta
from _temporary_products_deletion import send_temp_products_deletion_request_from_env
from _task_failure_callback import send_alert

MONGO_CONN_ID = "pltsvc-test"
KEYCLOAK_AUTH_URL = "https://test.loginproxy.gov.bc.ca/auth"
KEYCLOAK_REALM = "platform-services"
REGISTRY_SA_ID_ENV = "TEST_REGISTRY_SA_ID"
REGISTRY_SA_SECRET_ENV = "TEST_REGISTRY_SA_SECRET"  # pragma: allowlist secret
REGISTRY_DELETE_URL_TEMPLATE = (
    "https://test-pltsvc.apps.silver.devops.gov.bc.ca/api/v1/private-cloud/products/{}/archive"
)

with DAG(
    dag_id="temporary_products_deletion_test",
    description="A DAG to create delete request for old temporary products",
    schedule="0 1 * * *",
    start_date=datetime.now() - timedelta(weeks=1),
    is_paused_upon_creation=True,
    catchup=False,
) as dag:
    t1 = PythonOperator(
        task_id="send-temp-products-deletion-request",
        python_callable=send_temp_products_deletion_request_from_env,
        op_kwargs={
            "kc_auth_url": KEYCLOAK_AUTH_URL,
            "kc_realm": KEYCLOAK_REALM,
            "kc_client_id_env": REGISTRY_SA_ID_ENV,
            "kc_client_secret_env": REGISTRY_SA_SECRET_ENV,
            "mongo_conn_id": MONGO_CONN_ID,
            "product_deletion_url_template": REGISTRY_DELETE_URL_TEMPLATE,
        },
        on_failure_callback=lambda context: send_alert(context, context["dag"].dag_id),
    )
