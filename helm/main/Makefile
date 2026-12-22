SHELL := /usr/bin/env bash

NAME := pltsvc

NAMESPACE=
IMAGE_TAG=
HELM_TIMEOUT ?= 40m

ifndef NAMESPACE
$(error NAMESPACE is not set)
endif

define arguments
	"${NAME}" . -n "${NAMESPACE}" -f values.yaml -f "values-${NAMESPACE}.yaml" \
	--set app.image.tag="${IMAGE_TAG}" \
	--set app.prePrismaImage.tag="${IMAGE_TAG}" \
	--set app.preDataMigrationsImage.tag="${IMAGE_TAG}" \
	--set email.image.tag="${IMAGE_TAG}" \
	--set nats-provision.image.tag="${IMAGE_TAG}"
endef

define curr-image-tag
	helm get values "${NAME}" | yq e '.app.image.tag'"
endef

.PHONY: check-image-tag
check-image-tag:
ifndef IMAGE_TAG
	$(error IMAGE_TAG is not set)
endif

.PHONY: helm-dep
helm-dep:
	helm dependency update

.PHONY: install
install: helm-dep
install: check-image-tag
install:
	@helm install $(call arguments) --timeout $(HELM_TIMEOUT) --wait

.PHONY: upgrade
upgrade: helm-dep
upgrade: check-image-tag
upgrade:
	@helm upgrade --install $(call arguments) --timeout $(HELM_TIMEOUT) --wait

.PHONY: upgrade-db
upgrade-db: helm-dep
upgrade-db:
	@helm upgrade --reset-then-reuse-values "${NAME}" . -n "${NAMESPACE}" -f values.yaml -f "values-${NAMESPACE}.yaml" \
	--set app.migration.enabled=false --timeout $(HELM_TIMEOUT)

.PHONY: lint
lint: helm-dep
lint:
	@helm upgrade --dry-run --install $(call arguments) --timeout $(HELM_TIMEOUT)

.PHONY: uninstall
uninstall: helm-dep
uninstall:
	@helm uninstall ${NAME} -n ${NAMESPACE} --timeout $(HELM_TIMEOUT)

.PHONY: template
template: helm-dep
template: check-image-tag
template:
	@helm template $(call arguments) > template.yaml

.PHONY: force-install
force-install: uninstall
force-install: install
