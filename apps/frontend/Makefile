include ../../scripts/makefiles/config/INFO-frontend.mk

# ---------------------------------------------------------------------------
# Frontend Makefile
#
# Run `make` (or `make help`) to list every target grouped by purpose.
# Day-to-day work needs only a handful of targets — see the "Common workflows"
# block at the top of the help output. Everything else builds container images,
# publishes artifacts, or regenerates the backend API client.
#
# Internal plumbing targets (Node version check, dependency install) run
# automatically as prerequisites of the targets you call, so they are hidden
# from `make` help on purpose. Never invoke them directly.
# ---------------------------------------------------------------------------

.DEFAULT_GOAL := help

include ../../scripts/makefiles/node.mk

# Local theme configuration follows the backend config/.env
# convention. Values already supplied by the invoking environment are restored
# after the include so they keep precedence; make command-line values already do.
FRONTEND_ENV_FILE ?= $(CURDIR)/config/.env
FRONTEND_THEME_URL_ENV_ORIGIN := $(origin FRONTEND_THEME_URL)
FRONTEND_THEME_URL_ENV_VALUE := $(value FRONTEND_THEME_URL)
FRONTEND_THEME_S3_ACCESS_KEY_ENV_ORIGIN := $(origin FRONTEND_THEME_S3_ACCESS_KEY)
FRONTEND_THEME_S3_ACCESS_KEY_ENV_VALUE := $(value FRONTEND_THEME_S3_ACCESS_KEY)
FRONTEND_THEME_S3_SECRET_KEY_ENV_ORIGIN := $(origin FRONTEND_THEME_S3_SECRET_KEY)
FRONTEND_THEME_S3_SECRET_KEY_ENV_VALUE := $(value FRONTEND_THEME_S3_SECRET_KEY)
FRONTEND_THEME_S3_REGION_ENV_ORIGIN := $(origin FRONTEND_THEME_S3_REGION)
FRONTEND_THEME_S3_REGION_ENV_VALUE := $(value FRONTEND_THEME_S3_REGION)
FRONTEND_THEME_REQUIRED_ENV_ORIGIN := $(origin FRONTEND_THEME_REQUIRED)
FRONTEND_THEME_REQUIRED_ENV_VALUE := $(value FRONTEND_THEME_REQUIRED)

-include $(FRONTEND_ENV_FILE)

ifeq ($(FRONTEND_THEME_URL_ENV_ORIGIN),environment)
override FRONTEND_THEME_URL := $(FRONTEND_THEME_URL_ENV_VALUE)
endif
ifeq ($(FRONTEND_THEME_S3_ACCESS_KEY_ENV_ORIGIN),environment)
override FRONTEND_THEME_S3_ACCESS_KEY := $(FRONTEND_THEME_S3_ACCESS_KEY_ENV_VALUE)
endif
ifeq ($(FRONTEND_THEME_S3_SECRET_KEY_ENV_ORIGIN),environment)
override FRONTEND_THEME_S3_SECRET_KEY := $(FRONTEND_THEME_S3_SECRET_KEY_ENV_VALUE)
endif
ifeq ($(FRONTEND_THEME_S3_REGION_ENV_ORIGIN),environment)
override FRONTEND_THEME_S3_REGION := $(FRONTEND_THEME_S3_REGION_ENV_VALUE)
endif
ifeq ($(FRONTEND_THEME_REQUIRED_ENV_ORIGIN),environment)
override FRONTEND_THEME_REQUIRED := $(FRONTEND_THEME_REQUIRED_ENV_VALUE)
endif

# Vite parses theme file values as dotenv; do not export raw Makefile values.

##@ Common workflows
##> The commands you actually use day to day:
##>   make run             start the local dev server on http://localhost:5173
##>   make code-quality    type-check + prettier check + eslint - run this before committing
##>   make test            run the unit test suite with coverage
##>   make update-all-apis regenerate the API client after any backend change
##> First run installs npm dependencies automatically; later runs reuse them.

##@ Build

# check-node and node_modules are INTERNAL prerequisites. They carry no `##`
# description, so they do not appear in `make` help. They run automatically
# before any target that needs Node or installed dependencies — do not run
# them by hand.

# node_modules: install dependencies (reproducibly via `npm ci` when a lockfile
# exists, otherwise `npm install`). A real file target, and check-node is
# order-only, so the install runs when the manifests move — not on every build.
node_modules: package.json $(wildcard package-lock.json) | check-node
	@if [ -f package-lock.json ]; then \
		npm ci --no-audit --no-fund --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000 --fetch-timeout=300000; \
	else \
		npm install --no-audit --no-fund --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000 --fetch-timeout=300000; \
	fi
	@touch node_modules

.PHONY: regen-lockfile
regen-lockfile: check-node ## Regenerate package-lock.json from scratch inside a clean Node container
	docker run --rm -it -v $(CURDIR):/src -w /src node:$(NODE_VERSION) bash -c "npm install --global npm@$(NPM_VERSION) && rm -rf node_modules package-lock.json && npm install"

.PHONY: build
build: check-node node_modules ## Production build (Vite/Rollup) into dist/ — the artifact shipped in the image
	npm run build

# Reads dist/ only: run `make build` first. The limits live in the script.
.PHONY: bundle-budget
bundle-budget: check-node ## Fail when startup JS+CSS or any JS chunk (gzip) exceeds its limit; needs `make build` first
	node scripts/bundle-budget.mjs

.PHONY: helm-package
helm-package: ## Package the frontend Helm chart into a .tgz archive
	helm package helm-chart/

##@ Docker

.PHONY: docker-build
docker-build: ## Build the production frontend Docker image (nginx serving the built dist/)
	docker build --build-arg NODE_VERSION=$(NODE_VERSION) \
		-f $(DOCKERFILE_PATH) \
		-t $(IMAGE_FULL) \
		$(DOCKER_CONTEXT)

.PHONY: docker-push
docker-push: ## Push the built frontend Docker image to the registry
	docker push $(IMAGE_FULL)

.PHONY: run-docker
run-docker: ## Run the built image in a container, proxying backend calls to services on the host
	@echo "🚀 Running frontend in Docker..."
	docker run --rm -it \
		--name $(FRONTEND_CONTAINER_NAME) \
		--network $(FRONTEND_DOCKER_NETWORK) \
		--add-host=host.docker.internal:host-gateway \
		-e FRONTEND_AGENTIC_UPSTREAM=$(FRONTEND_AGENTIC_UPSTREAM) \
		-e FRONTEND_KNOWLEDGE_FLOW_UPSTREAM=$(FRONTEND_KNOWLEDGE_FLOW_UPSTREAM) \
		-e FRONTEND_CONTROL_PLANE_UPSTREAM=$(FRONTEND_CONTROL_PLANE_UPSTREAM) \
		-p $(FRONTEND_HOST_PORT):$(FRONTEND_CONTAINER_PORT) \
		$(IMAGE_FULL)

.PHONY: docker-run
docker-run: run-docker ## Alias for run-docker (kept for backward compatibility)

##@ Run

.PHONY: run
run: check-node node_modules ## Start the local Vite dev server on :5173 (HMR; proxies backend calls) — the everyday command
	VITE_DEV_USERNAME=$(shell whoami) npm run dev

##@ Code quality

.PHONY: type-check
type-check: check-node node_modules ## Type-check with tsc (no files emitted)
	npx tsc --noEmit

.PHONY: format-check
format-check: check-node node_modules ## Check formatting with prettier (fails on unformatted files, writes nothing)
	npx prettier --config .prettierrc --ignore-path .prettierignore --ignore-path .gitignore . --check

.PHONY: format-fix
format-fix: check-node node_modules ## Reformat the codebase in place with prettier
	npx prettier --config .prettierrc --ignore-path .prettierignore --ignore-path .gitignore . --write

.PHONY: lint
lint: check-node node_modules ## Lint frontend source with ESLint
	npx eslint --config eslint.config.mjs --no-error-on-unmatched-pattern "src/**/*.{ts,tsx}" "public/**/*.js"

# Diagnostic only; version pinned, fetched through npm's cache on first use.
# Nonzero exit means findings OR execution failure: inspect output and stderr.
.PHONY: knip
knip: check-node node_modules ## Report unused-code candidates; never auto-fix
	npm exec --yes --package=knip@6.38.0 -- knip

# TODO: add `knip` to the prerequisites below once it is wired in.
.PHONY: code-quality
code-quality: type-check format-check lint  ## Run all checks (type-check + prettier + eslint) — the gate to pass before committing
	@echo "All frontend code quality checks completed"

# Automatic removal is deliberately excluded: candidates need consumer review.
.PHONY: code-quality-fix
code-quality-fix: format-fix  ## Auto-fix what code-quality flags (currently prettier formatting)
	@echo "Frontend auto-fix tasks completed"

##@ Tests

.PHONY: test
test: check-node node_modules ## Run all tests with coverage, or targeted Vitest files with TEST_FILES="path ..."
	$(if $(TEST_FILES),npx --no-install vitest run $(TEST_FILES),npm run test:coverage)

.PHONY: application-container-smoke
application-container-smoke: ## Verify /apps and /app-services routing in an already-built frontend image
	FRONTEND_IMAGE=$(IMAGE_FULL) sh tests/application-container-smoke.sh

.PHONY: theme-container-smoke
theme-container-smoke: ## Verify the deployment theme overlay (FRONTEND_THEME_URL) in an already-built frontend image
	FRONTEND_IMAGE=$(IMAGE_FULL) sh tests/theme-container-smoke.sh

# theme/ is a complete, working example with per-theme and shared folders. Point THEME_SRC
# at your own directory to bundle a real one.
THEME_SRC ?= theme
THEME_ZIP ?= theme.zip

.PHONY: theme-bundle
theme-bundle: ## Package THEME_SRC into THEME_ZIP, the archive a deployment serves as its theme
	sh scripts/build-theme-archive.sh "$(THEME_SRC)" "$(THEME_ZIP)"

##@ Browser acceptance

.PHONY: install-test-browser test-provisioning-browser
install-test-browser: check-node node_modules ## Install Chromium for automated browser journeys
	npx --no-install playwright install chromium

test-provisioning-browser: check-node node_modules ## Test provisioning through the UI with disposable real manager dependencies
	$(MAKE) -C ../control-plane test-browser

.PHONY: test-integration-standalone
test-integration-standalone: install-test-browser ## Run provisioning, prompt and document journeys with disposable services
	@failed_suites=""; \
	for journey in provisioning prompts documents; do \
		printf '\n>>> Browser journey: %s\n' "$$journey"; \
		if CONTROL_PLANE_BROWSER_PROMPTS_ONLY=$$([ "$$journey" = prompts ] && echo 1 || echo 0) \
		   CONTROL_PLANE_BROWSER_DOCUMENTS_ONLY=$$([ "$$journey" = documents ] && echo 1 || echo 0) \
		   $(MAKE) -C ../control-plane test-browser; then \
			printf 'PASS: %s\n' "$$journey"; \
		else journey_status=$$?; \
			case $$journey_status in 130|143) exit $$journey_status ;; esac; \
			failed_suites="$$failed_suites $$journey"; \
		fi; \
	done; \
	if [ -n "$$failed_suites" ]; then printf 'Failed browser journeys:%s\n' "$$failed_suites"; exit 1; fi

##@ API client generation

# The frontend RTK Query client and TypeScript types are GENERATED from each
# backend's OpenAPI spec — never hand-edit them. Re-run the matching target
# after changing a backend controller or model, and commit the regenerated
# *OpenApi.ts alongside the backend change.
.PHONY: update-all-apis
update-all-apis: update-knowledge-flow-api update-control-plane-api update-runtime-api update-monitor-api ## Regenerate the API client for ALL backends at once
	@echo "All backend API clients regenerated"

.PHONY: update-knowledge-flow-api
update-knowledge-flow-api: check-node node_modules ## Regenerate the API client for the knowledge-flow backend only
	@echo "🔧 Generating knowledge-flow backend OpenAPI specification..."
	cd ../../apps/knowledge-flow-backend && make generate-openapi
	@echo "🎯 Generating RTK Query hooks for knowledge-flow backend..."
	npx --no-install @rtk-query/codegen-openapi src/slices/knowledgeFlow/knowledgeFlowOpenApiConfig.json

.PHONY: update-runtime-api
update-runtime-api: check-node node_modules ## Regenerate the API client for fred-runtime only
	@echo "🔧 Generating fred-runtime OpenAPI specification..."
	cd ../../libs/fred-runtime && make generate-openapi
	@echo "🎯 Generating RTK Query hooks for fred-runtime..."
	npx --no-install @rtk-query/codegen-openapi src/slices/runtime/runtimeOpenApiConfig.json

.PHONY: update-control-plane-api
update-control-plane-api: check-node node_modules ## Regenerate the control-plane API client and types
	$(MAKE) -C ../control-plane generate-openapi
	npx --no-install @rtk-query/codegen-openapi src/slices/controlPlane/controlPlaneOpenApiConfig.json

# Per-capability client (AGENT-CAPABILITY-RFC §9.1, #1979): each capability's
# router has its OWN OpenAPI document (dumped by the runtime CLI) and its OWN
# generated slice under features/capabilities/<id>/api/. Repo rule extends
# verbatim: touched a capability router → regenerate that capability's slice.
# writable_document (#1905) is installed in the fred-agents pod (not fred-runtime),
# so its OpenAPI dump must run from apps/fred-agents' venv — the same entry-point
# discovery the pod uses at boot.
.PHONY: update-writable-document-capability-api
update-writable-document-capability-api: check-node node_modules ## Regenerate the writable_document capability client only
	@echo "🔧 Dumping writable_document capability OpenAPI document..."
	cd ../fred-agents && $(MAKE) --no-print-directory dev >/dev/null && \
		.venv/bin/python -m fred_runtime dump-openapi writable_document \
		> ../frontend/src/rework/features/capabilities/writable_document/api/openapi.json
	@echo "🎯 Generating RTK Query hooks for writable_document capability..."
	npx --no-install @rtk-query/codegen-openapi src/rework/features/capabilities/writable_document/api/writableDocumentCapabilityOpenApiConfig.json

# ppt_filler (#1903) is installed in the fred-agents pod (not fred-runtime),
# so its OpenAPI dump runs from apps/fred-agents' environment — the same
# entry-point discovery the pod uses at boot.
.PHONY: update-ppt-filler-capability-api
update-ppt-filler-capability-api: check-node node_modules ## Regenerate the ppt_filler capability client only
	@echo "🔧 Dumping ppt_filler capability OpenAPI document..."
	cd ../fred-agents && $(MAKE) --no-print-directory dev >/dev/null && \
		.venv/bin/python -m fred_runtime dump-openapi ppt_filler \
		> ../frontend/src/rework/features/capabilities/ppt_filler/api/openapi.json
	@echo "🎯 Generating RTK Query hooks for ppt_filler capability..."
	npx --no-install @rtk-query/codegen-openapi src/rework/features/capabilities/ppt_filler/api/pptFillerCapabilityOpenApiConfig.json

# word_template is installed in the fred-agents pod (not fred-runtime),
# so its OpenAPI dump runs from apps/fred-agents' environment - the same
# entry-point discovery the pod uses at boot.
.PHONY: update-word-template-capability-api
update-word-template-capability-api: check-node node_modules ## Regenerate the word_template capability client only
	@echo "🔧 Dumping word_template capability OpenAPI document..."
	cd ../fred-agents && $(MAKE) --no-print-directory dev >/dev/null && \
		.venv/bin/python -m fred_runtime dump-openapi word_template \
		> ../frontend/src/rework/features/capabilities/word_template/api/openapi.json
	@echo "🎯 Generating RTK Query hooks for word_template capability..."
	npx --no-install @rtk-query/codegen-openapi src/rework/features/capabilities/word_template/api/wordTemplateCapabilityOpenApiConfig.json

# ppt_builder ships in the same package as ppt_filler; same pod environment.
.PHONY: update-web-research-capability-api
update-web-research-capability-api: check-node node_modules ## Regenerate the web_research capability client only
	@echo "🔧 Dumping web_research capability OpenAPI document..."
	cd ../fred-agents && $(MAKE) --no-print-directory dev >/dev/null && \
		.venv/bin/python -m fred_runtime dump-openapi web_research \
		> ../frontend/src/rework/features/capabilities/web_research/api/openapi.json
	@echo "🎯 Generating RTK Query hooks for web_research capability..."
	npx --no-install @rtk-query/codegen-openapi src/rework/features/capabilities/web_research/api/webResearchCapabilityOpenApiConfig.json

.PHONY: update-ppt-builder-capability-api
update-ppt-builder-capability-api: check-node node_modules ## Regenerate the ppt_builder capability client only
	@echo "🔧 Dumping ppt_builder capability OpenAPI document..."
	cd ../fred-agents && $(MAKE) --no-print-directory dev >/dev/null && \
		.venv/bin/python -m fred_runtime dump-openapi ppt_builder \
		> ../frontend/src/rework/features/capabilities/ppt_builder/api/openapi.json
	@echo "🎯 Generating RTK Query hooks for ppt_builder capability..."
	npx --no-install @rtk-query/codegen-openapi src/rework/features/capabilities/ppt_builder/api/pptBuilderCapabilityOpenApiConfig.json

##@ Clean

.PHONY: clean
clean: ## Remove build output (build/, dist/) and installed node_modules
	rm -rf $(CURDIR)/build
	rm -rf $(CURDIR)/dist
	rm -rf $(CURDIR)/node_modules
	rm -rf node_modules

.PHONY: clean-docker
clean-docker: ## Remove the frontend container and prune dangling Docker images
	docker rm -f $(FRONTEND_CONTAINER_NAME) || true
	docker image prune -f

.PHONY: full-clean
full-clean: clean clean-docker ## Full cleanup: local build output + Docker artifacts

##@ Image and Helm chart publishing

.PHONY: helm-push
helm-push: ## Push the packaged Helm chart to the GitLab chart registry
	curl --fail-with-body --request POST \
         --form "chart=@${HELM_ARCHIVE}" \
         --user ${GITLAB_USER}:${GITLAB_TOKEN} \
         https://gitlab.thalesdigital.io/api/v4/projects/${PROJECT_ID}/packages/helm/api/release/charts


include ../../scripts/makefiles/help.mk

# Docker runtime defaults
FRONTEND_CONTAINER_NAME ?= frontend
FRONTEND_DOCKER_NETWORK ?= bridge
FRONTEND_HOST_PORT ?= 5173
FRONTEND_CONTAINER_PORT ?= 8080
FRONTEND_AGENTIC_UPSTREAM ?= http://host.docker.internal:8000
FRONTEND_KNOWLEDGE_FLOW_UPSTREAM ?= http://host.docker.internal:8111
FRONTEND_CONTROL_PLANE_UPSTREAM ?= http://host.docker.internal:8222

.PHONY: swift-preview
swift-preview: check-node node_modules ## Browse preserved Swift screens with local fixtures, no backend
	npx vite --config vite.swift-preview.config.ts --mode swift-preview --open /swift-preview.html

.PHONY: update-monitor-api
update-monitor-api: check-node node_modules ## Regenerate the monitor API client and types
	$(MAKE) -C ../monitor generate-openapi
	npx --no-install @rtk-query/codegen-openapi src/slices/monitor/monitorOpenApiConfig.json
	npx --no-install prettier --write src/slices/monitor/monitorOpenApi.ts

.PHONY: update-technical-diagram-capability-api
update-technical-diagram-capability-api: check-node node_modules ## Regenerate the technical diagram capability client
	cd ../fred-agents && $(MAKE) --no-print-directory dev >/dev/null && \
		.venv/bin/python -m fred_runtime dump-openapi technical_diagram \
		> ../frontend/src/rework/features/capabilities/technical_diagram/api/openapi.json
	npx --no-install @rtk-query/codegen-openapi src/rework/features/capabilities/technical_diagram/api/technicalDiagramCapabilityOpenApiConfig.json
