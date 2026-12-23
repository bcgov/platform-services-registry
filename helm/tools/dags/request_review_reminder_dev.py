from airflow import DAG
from airflow.operators.python import PythonOperator
from datetime import datetime, timedelta
from _request_review_reminder import send_request_review_reminders_from_env
from _task_failure_callback import send_alert

APP_URL = "https://dev-pltsvc.apps.silver.devops.gov.bc.ca"
MONGO_CONN_ID = "pltsvc-dev"

KC_AUTH_URL = "https://dev.loginproxy.gov.bc.ca/auth"
KC_REALM = "platform-services"
KC_SA_ID_ENV = "DEV_KEYCLOAK_ADMIN_CLIENT_ID"
KC_SA_SECRET_ENV = "DEV_KEYCLOAK_ADMIN_CLIENT_SECRET"  # pragma: allowlist secret

CHES_AUTH_URL = "https://dev.loginproxy.gov.bc.ca/auth"
CHES_REALM = "comsvcauth"
CHES_SA_ID_ENV = "DEV_CHES_SA_ID"
CHES_SA_SECRET_ENV = "DEV_CHES_SA_SECRET"  # pragma: allowlist secret
CHES_API_URL = "http://pltsvc-ches-mock.101ed4-dev.svc.cluster.local:3025"

with DAG(
    dag_id="request_review_reminder_dev",
    description="A DAG to send reminders for review of private cloud requests",
    schedule="0 0 * * *",
    start_date=datetime.now() - timedelta(weeks=1),
    is_paused_upon_creation=True,
    catchup=False,
) as dag:
    t1 = PythonOperator(
        task_id="request-review-reminder",
        python_callable=send_request_review_reminders_from_env,
        op_kwargs={
            "app_url": APP_URL,
            "mongo_conn_id": MONGO_CONN_ID,
            "kc_auth_url": KC_AUTH_URL,
            "kc_realm": KC_REALM,
            "kc_client_id_env": KC_SA_ID_ENV,
            "kc_client_secret_env": KC_SA_SECRET_ENV,
            "ches_api_url": CHES_API_URL,
            "ches_auth_url": CHES_AUTH_URL,
            "ches_realm": CHES_REALM,
            "ches_client_id_env": CHES_SA_ID_ENV,
            "ches_client_secret_env": CHES_SA_SECRET_ENV,
        },
        on_failure_callback=lambda context: send_alert(context, context["dag"].dag_id),
    )
