from airflow import DAG
from _request_review_reminder import build_request_review_reminder_dag

dag: DAG = build_request_review_reminder_dag(
    env="prod",
    schedule="20 0 * * *",
    app_url="https://registry.developer.gov.bc.ca",
    kc_auth_url="https://loginproxy.gov.bc.ca/auth",
    ches_api_url="https://ches.api.gov.bc.ca/api/v1",
)
