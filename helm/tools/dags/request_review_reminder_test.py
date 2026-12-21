from airflow import DAG
from _request_review_reminder import build_request_review_reminder_dag

dag: DAG = build_request_review_reminder_dag(
    env="test",
    schedule="10 0 * * *",
    app_url="https://test-pltsvc.apps.silver.devops.gov.bc.ca",
    kc_auth_url="https://test.loginproxy.gov.bc.ca/auth",
    ches_api_url="https://ches-dev.api.gov.bc.ca/api/v1",
)
