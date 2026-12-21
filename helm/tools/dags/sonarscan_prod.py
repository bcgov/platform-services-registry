from airflow import DAG
from _sonarscan import build_sonarscan_dag

dag: DAG = build_sonarscan_dag(
    env="prod",
    schedule="0 9 * * *",
)
