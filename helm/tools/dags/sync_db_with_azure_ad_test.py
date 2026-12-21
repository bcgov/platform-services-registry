from airflow import DAG
from airflow.operators.python import PythonOperator
from datetime import datetime, timedelta
from _task_failure_callback import send_alert
from _sync_azure_ad_with_db import sync_db_users_with_azure_ad_from_env

MONGO_CONN_ID = "pltsvc-test"
MS_GRAPH_API_TENANT_ID_ENV = "DEV_MS_GRAPH_API_TENANT_ID"
MS_GRAPH_API_CLIENT_ID_ENV = "DEV_MS_GRAPH_API_CLIENT_ID"
MS_GRAPH_API_CLIENT_PRIVATE_KEY_ENV = "DEV_MS_GRAPH_API_CLIENT_PRIVATE_KEY"  # pragma: allowlist secret
MS_GRAPH_API_CLIENT_CERTIFICATE_ENV = "DEV_MS_GRAPH_API_CLIENT_CERTIFICATE"

with DAG(
    dag_id="sync_user_dbs_test",
    schedule="0 1 * * *",
    start_date=datetime.now() - timedelta(days=1),
    is_paused_upon_creation=True,
    catchup=False,
) as dag:
    t1 = PythonOperator(
        task_id="sync-db-users-with-azure-ad-test",
        python_callable=sync_db_users_with_azure_ad_from_env,
        op_kwargs={
            "mongo_conn_id": MONGO_CONN_ID,
            "ms_graph_api_tenant_id_env": MS_GRAPH_API_TENANT_ID_ENV,
            "ms_graph_api_client_id_env": MS_GRAPH_API_CLIENT_ID_ENV,
            "ms_graph_api_client_private_key_env": MS_GRAPH_API_CLIENT_PRIVATE_KEY_ENV,
            "ms_graph_api_client_certificate_env": MS_GRAPH_API_CLIENT_CERTIFICATE_ENV,
        },
        on_failure_callback=lambda context: send_alert(context, context["dag"].dag_id),
    )
