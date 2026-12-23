from airflow import DAG
from airflow.operators.python import PythonOperator
from datetime import datetime, timedelta
from _update_mailchimp_list import update_mailchimp_segment_from_env
from _task_failure_callback import send_alert

MONGO_CONN_ID = "pltsvc-prod"
MAILCHIMP_LIST_ID_ENV = "MAILCHIMP_LIST_ID"
MAILCHIMP_API_KEY_ENV = "MAILCHIMP_API_KEY"  # pragma: allowlist secret
MAILCHIMP_SERVER_PREFIX_ENV = "MAILCHIMP_SERVER_PREFIX"
MAILCHIMP_REGISTRY_PRIVATE_TAG_ID_ENV = "MAILCHIMP_REGISTRY_PRIVATE_TAG_ID"

with DAG(
    dag_id="mailchimp_prod",
    description="A DAG to update Mailchimp segment",
    schedule="0 3 * * *",
    start_date=datetime.now() - timedelta(weeks=1),
    is_paused_upon_creation=True,
    catchup=False,
) as dag:
    t1 = PythonOperator(
        task_id="fetch-and-update-mailchimp-segment-prod",
        python_callable=update_mailchimp_segment_from_env,
        op_kwargs={
            "api_key_env": MAILCHIMP_API_KEY_ENV,
            "server_prefix_env": MAILCHIMP_SERVER_PREFIX_ENV,
            "list_id_env": MAILCHIMP_LIST_ID_ENV,
            "tag_id_env": MAILCHIMP_REGISTRY_PRIVATE_TAG_ID_ENV,
            "mongo_conn_id": MONGO_CONN_ID,
        },
        on_failure_callback=lambda context: send_alert(context, context["dag"].dag_id),
    )
