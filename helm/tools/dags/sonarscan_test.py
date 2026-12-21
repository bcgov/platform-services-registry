from airflow import DAG
from _sonarscan import build_sonarscan_dag

dag: DAG = build_sonarscan_dag(
    env="test",
    schedule="0 6 * * *",
)
