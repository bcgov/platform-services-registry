
SHELL := /usr/bin/env bash
NAME := secdash

NAMESPACE=

HELM_TIMEOUT ?= 40m

POSTGRES_IMAGE_REGISTRY ?= docker.io
POSTGRES_IMAGE_REPOSITORY ?= bitnami/postgresql
POSTGRES_IMAGE_DIGEST ?=
RSYNC_IMAGE_DIGEST ?=

ifndef NAMESPACE
$(error NAMESPACE is not set)
endif

# Get the allowed UID that is allowed in the namespace
UID := $(shell oc get project "${NAMESPACE}" -o json | jq -r '.metadata.annotations."openshift.io/sa.scc.uid-range"' | cut -d'/' -f1)

# Calculate the SHA256 sum of the 'dags' directory to trigger deployment when changes occur
SHA := $(shell find ./dags -type f -exec sha256sum {} + | sha256sum | cut -d' ' -f1)

define arguments
	"${NAME}" . -n "${NAMESPACE}" -f values.yaml -f "values-${NAMESPACE}.yaml" \
	--set airflow.uid="${UID}" \
	--set airflow.gid="0" \
	--set airflow.securityContexts.pod.runAsUser="${UID}" \
	--set airflow.securityContexts.pod.runAsGroup="0" \
	--set airflow.securityContexts.pod.runAsNonRoot=true \
	--set airflow.securityContexts.containers.runAsUser="${UID}" \
	--set airflow.securityContexts.containers.runAsGroup="0" \
	--set airflow.securityContexts.containers.runAsNonRoot=true \
	--set sonarqube.securityContext.fsGroup="${UID}" \
	--set sonarqube.containerSecurityContext.runAsUser="${UID}" \
	--set sonarqube.containerSecurityContext.runAsGroup="0" \
	--set sonarqube.initContainers.securityContext.runAsUser="${UID}" \
	--set sonarqube.initContainers.securityContext.runAsGroup="0" \
	--set dags.sha="${SHA}" \
	$(if $(RSYNC_IMAGE_DIGEST),--set-string dags.rsyncImage.digest="$(RSYNC_IMAGE_DIGEST)",) \
	$(if $(POSTGRES_IMAGE_DIGEST),\
	  --set postgresql.image.registry="$(POSTGRES_IMAGE_REGISTRY)" \
	  --set postgresql.image.repository="$(POSTGRES_IMAGE_REPOSITORY)" \
	  --set postgresql.image.tag="" \
	  --set postgresql.image.digest="$(POSTGRES_IMAGE_DIGEST)",)
endef

.PHONY: clean-job
clean-job:
	kubectl delete job secdash-airflow-dags-copy || true

.PHONY: helm-dep
helm-dep:
	helm dependency update

.PHONY: install
install: helm-dep
install:
	@helm install $(call arguments) --timeout $(HELM_TIMEOUT) --wait

.PHONY: upgrade
upgrade: helm-dep
upgrade:
	@helm upgrade --install $(call arguments) --timeout $(HELM_TIMEOUT) --wait

.PHONY: lint
lint: helm-dep
lint:
	@helm upgrade --dry-run --install $(call arguments)

.PHONY: uninstall
uninstall: helm-dep
uninstall:
	@helm uninstall ${NAME} -n ${NAMESPACE}

.PHONY: template
template: helm-dep
template:
	@helm template $(call arguments) --debug > template.yaml

# Use when syncing only DAG files
.PHONY: dags
dags: helm-dep
dags:
	@helm upgrade $(call arguments) --set airflow.migrateDatabaseJob.enabled="false" --set airflow.createUserJob.enabled="false" --set airflow.webserver.defaultUser.enabled="false"

.PHONY: force-install
force-install: uninstall
force-install: install

.PHONY: arguments
arguments:
	@echo "$(call arguments)"
