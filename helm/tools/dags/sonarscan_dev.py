from airflow import DAG
from _sonarscan import build_sonarscan_dag

dag: DAG = build_sonarscan_dag(
    env="dev",
    schedule="0 3 * * *",
)
