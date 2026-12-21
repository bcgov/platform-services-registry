from airflow import DAG
from _request_review_reminder import build_request_review_reminder_dag

dag: DAG = build_request_review_reminder_dag(
    env="dev",
    schedule="0 0 * * *",
    app_url="https://dev-pltsvc.apps.silver.devops.gov.bc.ca",
    kc_auth_url="https://dev.loginproxy.gov.bc.ca/auth",
    ches_api_url="http://pltsvc-ches-mock.101ed4-dev.svc.cluster.local:3025",
)
