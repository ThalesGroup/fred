CODE_QUALITY_DIRS := libs/fred-pod libs/fred-core libs/fred-sdk libs/fred-runtime libs/capabilities/fred-capability-writable-document libs/capabilities/fred-capability-word-template libs/capabilities/fred-capability-ppt-filler libs/capabilities/fred-capability-platform-ops libs/capabilities/fred-capability-html-artifact libs/capabilities/fred-capability-spreadsheet libs/capabilities/fred-capability-technical-diagram libs/capabilities/fred-capability-team-wiki libs/capabilities/fred-capability-documents libs/capabilities/fred-capability-document-access libs/capabilities/fred-capability-web-research libs/frontend apps/fred-agents apps/control-plane-backend apps/knowledge-flow-backend apps/frontend
TEST_DIRS := libs/fred-pod libs/fred-core libs/fred-sdk libs/fred-runtime libs/capabilities/fred-capability-writable-document libs/capabilities/fred-capability-word-template libs/capabilities/fred-capability-ppt-filler libs/capabilities/fred-capability-platform-ops libs/capabilities/fred-capability-html-artifact libs/capabilities/fred-capability-spreadsheet libs/capabilities/fred-capability-technical-diagram libs/capabilities/fred-capability-team-wiki libs/capabilities/fred-capability-documents libs/capabilities/fred-capability-document-access libs/capabilities/fred-capability-web-research libs/frontend apps/fred-agents apps/control-plane-backend apps/knowledge-flow-backend apps/frontend
DOCKER_BUILD_DIRS := apps/fred-agents apps/knowledge-flow-backend apps/control-plane-backend apps/frontend
RUN_DIRS := apps/control-plane-backend apps/fred-agents apps/knowledge-flow-backend apps/frontend
ENV_APPS := apps/control-plane-backend apps/fred-agents apps/knowledge-flow-backend

.DEFAULT_GOAL := help

##@ Code quality

.PHONY: update-uv-locks
update-uv-locks: ## Update uv lock state in subprojects except frontend
	@set -e; \
	for dir in $(CODE_QUALITY_DIRS); do \
		case "$$dir" in \
			*frontend*) continue ;; \
		esac; \
		echo "************ Refreshing uv lock state in $$dir ************"; \
		env -u VIRTUAL_ENV $(MAKE) -C $$dir update; \
	done

.PHONY: code-quality
code-quality: migration-tests ## Run code quality checks in all submodules
	@set -e; \
	for dir in $(CODE_QUALITY_DIRS); do \
		echo "************ Running code-quality in $$dir ************"; \
		$(MAKE) -C $$dir code-quality; \
	done

.PHONY: code-quality-fix
code-quality-fix: ## Auto-fix formatting/imports/linting in all submodules
	@set -e; \
	for dir in $(CODE_QUALITY_DIRS); do \
		echo "************ Running code-quality fixes in $$dir ************"; \
		$(MAKE) -C $$dir code-quality-fix; \
	done

.PHONY: clean
clean: ## Clean all submodules
	@set -e; \
	for dir in $(CODE_QUALITY_DIRS); do \
		echo "************ Cleaning $$dir ************"; \
		$(MAKE) -C $$dir clean; \
	done

##@ Tests

.PHONY: test
test: k3d-tests pod-chart-tests libs-version-tests publish-libs-tests ## Run non-integration test suites in all submodules and print coverage summary
	@set -e; \
	for dir in $(TEST_DIRS); do \
		echo "************ Running tests in $$dir ************"; \
		env -u VIRTUAL_ENV $(MAKE) -C $$dir test; \
	done
	@echo ""
	@echo "  ── Coverage summary ───────────────────────────────────────────"
	@for dir in $(TEST_DIRS); do \
		if [ -f "$$dir/.venv/bin/coverage" ] && [ -f "$$dir/.coverage" ]; then \
			pct=$$(cd "$$dir" && .venv/bin/coverage report --skip-empty 2>/dev/null | awk '/^TOTAL/{print $$NF}'); \
			printf "  %-44s %s\n" "$$dir" "$${pct:-n/a}"; \
		elif [ -f "$$dir/coverage/coverage-summary.json" ]; then \
			pct=$$(node -e "const r=require('./$$dir/coverage/coverage-summary.json');const t=r.total;const lines=t.lines;process.stdout.write(Math.round(lines.pct)+'%')" 2>/dev/null); \
			printf "  %-44s %s\n" "$$dir" "$${pct:-n/a}"; \
		else \
			printf "  %-44s %s\n" "$$dir" "no data"; \
		fi; \
	done
	@echo "  ───────────────────────────────────────────────────────────────"

##@ Validation

.PHONY: validation-report integration-test-docker integration-test-k3d
validation-report: ## Run the live cross-app validation suite (requires infra + running apps - see validation/README.md)
	$(MAKE) -C validation validation-report

integration-test-docker: ## Validate running local Docker-backed services and Fred apps using their direct ports
	$(MAKE) -C validation $@

integration-test-k3d: ## Validate an existing local k3d deployment through its ingress (localhost:8088)
	$(MAKE) -C validation $@

##@ Setup

.PHONY: delegation
delegation: ## Prepare local delegation after docker-up, without editing tracked YAML (ARGS=--dry-run or --reset)
	uv run scripts/populate_local_delegation.py $(ARGS)

.PHONY: setup-env
setup-env: ## Create each backend's .env from its .env.template (idempotent), fill in local-dev secrets that docker-compose already fixes to the same value everywhere, prompt once for a model provider API key
	@set -e; \
	for dir in $(ENV_APPS); do \
		if [ ! -f "$$dir/config/.env" ]; then \
			cp "$$dir/config/.env.template" "$$dir/config/.env"; \
			echo "************ Created $$dir/config/.env from template ************"; \
		else \
			echo "************ $$dir/config/.env already exists, leaving it untouched ************"; \
		fi; \
	done
	@# fred-deployment-factory's docker-compose fixes these to the same value everywhere
	@# (Postgres/OpenSearch/OpenFGA/MinIO passwords, every Keycloak client secret) -- only
	@# ever fills a placeholder that's still literally empty, never overwrites a real value.
	@for dir in $(ENV_APPS); do \
		f="$$dir/config/.env"; \
		[ -f "$$f" ] || continue; \
		for key in FRED_POSTGRES_PASSWORD OPENSEARCH_PASSWORD OPENFGA_API_TOKEN MINIO_SECRET_KEY KEYCLOAK_CONTROL_PLANE_CLIENT_SECRET KEYCLOAK_AGENTIC_CLIENT_SECRET KEYCLOAK_KNOWLEDGE_FLOW_CLIENT_SECRET; do \
			if grep -q "^$$key=\"\"" "$$f" 2>/dev/null; then \
				sed -i "s/^$$key=\"\"/$$key=\"Azerty123_\"/" "$$f"; \
			fi; \
		done; \
	done
	@# knowledge-flow-backend's own .env.template still defaults CONFIG_FILE to configuration.yaml
	@# (doc drift vs. the other two apps) -- only fix it if it's still exactly that stale
	@# template default, never touch a value a developer deliberately set to something else.
	@if [ -f apps/knowledge-flow-backend/config/.env ] && grep -qE '^CONFIG_FILE="?\./config/configuration\.yaml"?$$' apps/knowledge-flow-backend/config/.env; then \
		sed -i 's|^CONFIG_FILE=.*|CONFIG_FILE="./config/configuration_prod.yaml"|' apps/knowledge-flow-backend/config/.env; \
		echo "************ Fixed knowledge-flow-backend CONFIG_FILE to configuration_prod.yaml ************"; \
	fi
	@# Prompt once (not per app) for a model provider key, only if neither fred-agents app
	@# already has one -- skipped entirely in a non-interactive shell (no stdin to read).
	@if [ -t 0 ] && ! grep -qE '^(OPENAI_API_KEY|ANTHROPIC_API_KEY)="[^"]+"' apps/fred-agents/config/.env 2>/dev/null; then \
		read -p "Enter an OpenAI API key for local dev (blank to skip, add it later yourself): " api_key; \
		if [ -n "$$api_key" ]; then \
			sed -i "s/^OPENAI_API_KEY=\"\"/OPENAI_API_KEY=\"$$api_key\"/" apps/fred-agents/config/.env; \
			[ -f apps/knowledge-flow-backend/config/.env ] && sed -i "s/^OPENAI_API_KEY=\"\"/OPENAI_API_KEY=\"$$api_key\"/" apps/knowledge-flow-backend/config/.env; \
		fi; \
	fi
	@echo "✓ setup-env done. Review apps/*/config/.env yourself for anything beyond local docker-compose defaults (Azure, proxy, Prometheus, ...)."

.PHONY: setup-mcp-oauth-key
# Serialize writes to .env when both setup targets are requested in parallel.
setup-mcp-oauth-key: $(filter setup-env,$(MAKECMDGOALS)) ## Initialize the MCP OAuth Fernet key in Fred Agents' local .env
	@uv run scripts/setup_mcp_oauth_key.py

##@ Run

.PHONY: run-frontend
run-frontend: ## Run frontend only
	$(MAKE) -C apps/frontend run

.PHONY: run-fred-agents
run-fred-agents: ## Run fred-agents API only
	$(MAKE) -C apps/fred-agents run

.PHONY: run-knowledge-flow
run-knowledge-flow: ## Run knowledge-flow backend API only
	$(MAKE) -C apps/knowledge-flow-backend run

.PHONY: run-control-plane
run-control-plane: ## Run control-plane backend API only
	$(MAKE) -C apps/control-plane-backend run

# Upgrade the database before any API starts. The local services share one
# SQLite writer and Knowledge Flow checks Control Plane tables at startup.
.PHONY: db-upgrade
db-upgrade: ## Upgrade the three services and installed capability schemas in order
	@python3 scripts/with-dev-migration-lock.py "$(MAKE)" _db-upgrade

.PHONY: _db-upgrade
_db-upgrade:
	@set -e; for dir in $(ENV_APPS); do $(MAKE) -C $$dir db-upgrade; done

.PHONY: run
run: db-upgrade ## Start control-plane, fred-agents, knowledge-flow, and frontend together in one terminal (Ctrl+C stops all four)
	@set -e; \
	for dir in $(RUN_DIRS); do \
		echo "************ Starting $$dir ************"; \
		$(MAKE) -C $$dir -o db-upgrade run & \
	done; \
	wait

.PHONY: dev
dev:  ## Start development environment in all submodules
	@set -e; \
	for dir in $(CODE_QUALITY_DIRS); do \
		echo "************ Starting dev environment in $$dir ************"; \
		$(MAKE) -C $$dir dev & \
	done; \
	wait

##@ Docker

.PHONY: sbom
sbom: ## Generate local image CycloneDX SBOMs (IMAGE=name for one, CVES=true for vulnerabilities)
	@bash scripts/generate_image_sboms.sh

.PHONY: docker-build
docker-build: ## Build Docker images for fred-agents, knowledge-flow, control-plane, and frontend
	@set -e; \
	for dir in $(DOCKER_BUILD_DIRS); do \
		echo "************ Building Docker image in $$dir ************"; \
		$(MAKE) -C $$dir docker-build; \
	done

##@ Tools

.PHONY: install-wtf
install-wtf: ## Install the wtf worktree CLI locally (uv tool install, or fallback to pip)
	@if command -v uv >/dev/null 2>&1; then \
		uv tool install --editable scripts/wtf; \
	else \
		pip install --editable scripts/wtf; \
	fi

##@ Release

VERSION ?=
PYPI_UV ?= $(shell command -v uv 2>/dev/null)
PYPI_RELEASE_CHECK ?= python3 scripts/validate_python_release.py $(if $(BASE_TAG),--base-tag "$(BASE_TAG)",)

# The Python packages published to PyPI, in dependency order: the libs, then
# the capabilities. Each pyproject.toml owns its package version.
PYPI_PACKAGES := \
	libs/fred-pod \
	libs/fred-core \
	libs/fred-sdk \
	libs/fred-runtime \
	libs/capabilities/fred-capability-document-access \
	libs/capabilities/fred-capability-documents \
	libs/capabilities/fred-capability-html-artifact \
	libs/capabilities/fred-capability-mcp \
	libs/capabilities/fred-capability-platform-ops \
	libs/capabilities/fred-capability-ppt-filler \
	libs/capabilities/fred-capability-spreadsheet \
	libs/capabilities/fred-capability-technical-diagram \
	libs/capabilities/fred-capability-team-wiki \
	libs/capabilities/fred-capability-web-research \
	libs/capabilities/fred-capability-word-template \
	libs/capabilities/fred-capability-writable-document

# Fred's generic pod charts, released with the fred chart.
POD_CHARTS := agent-pod knowledge-base

BASE_TAG ?=
CAPABILITY_PACKAGES ?=
CAPABILITY_MANIFESTS ?=
POD_CHANGED ?= false
PYTHON_RELEASE_ARGS = --base "$(BASE_TAG)" $(foreach name,$(CAPABILITY_PACKAGES),--capability "$(name)") $(foreach path,$(CAPABILITY_MANIFESTS),--manifest "$(path)") $(if $(filter true,$(POD_CHANGED)),--pod,)

.PHONY: python-release-plan prepare-python-release
python-release-plan: ## Show patch versions and changed capability candidates (BASE_TAG=code/vX.Y.Z)
	@test -n "$(BASE_TAG)" || { echo "BASE_TAG is required."; exit 1; }
	python3 scripts/libs_version.py plan $(PYTHON_RELEASE_ARGS)

prepare-python-release: ## Patch selected Python packages/manifests and relock affected projects
	@test -n "$(BASE_TAG)" || { echo "BASE_TAG is required."; exit 1; }
	python3 scripts/libs_version.py apply $(PYTHON_RELEASE_ARGS)

.PHONY: libs-version-tests
libs-version-tests: ## Test independent Python release preparation offline
	python3 -m unittest discover -s scripts/tests -p 'test_libs_version.py'

.PHONY: publish-libs-tests
publish-libs-tests: ## Test bulk publishing offline with fake packages
	python3 -m unittest discover -s scripts/tests -p 'test_publish_libs.py'

.PHONY: plan-capability-tags
plan-capability-tags: ## List missing Git tags for the capability distributions
	@python3 scripts/capability_tags.py --base "$(BASE_TAG)" $(filter libs/capabilities/%,$(PYPI_PACKAGES))

# PyPI is the reference, not a tag: releases may skip a publication. A package
# whose version is above its major's latest is uploaded; a matching one must
# build the published wheel, or its version was not raised and nothing is
# uploaded. The check needs every package built, so each target builds them all.
.PHONY: _build-libs
_build-libs:
	@test -n "$(PYPI_UV)" || { echo "uv is required to build the PyPI packages."; exit 1; }
	@set -e; \
	for dir in $(PYPI_PACKAGES); do \
		echo "************ Building $$dir ************"; \
		env -u VIRTUAL_ENV $(MAKE) -C $$dir PYTHON=python3 UV="$(PYPI_UV)" publish-dry-run; \
		done

.PHONY: publish-libs-dry-run
publish-libs-dry-run: ## Build every PyPI package in order and check it against PyPI, upload nothing
	@$(MAKE) --no-print-directory _build-libs
	@$(MAKE) --no-print-directory validate-python-release

.PHONY: validate-python-release
validate-python-release: ## Check the built PyPI packages against PyPI: what is new, and that nothing changed under a published version
	$(PYPI_RELEASE_CHECK) --pypi $(PYPI_PACKAGES) >/dev/null

.PHONY: publish-libs
publish-libs: ## Build, check against PyPI, then upload in order the packages with a new version (requires PYPI_TOKEN)
	@test -n "$$PYPI_TOKEN" || { echo "PYPI_TOKEN is not set: nothing was built or uploaded."; exit 1; }
	@$(MAKE) --no-print-directory _build-libs
	@$(MAKE) --no-print-directory publish-built-libs

.PHONY: publish-built-libs
publish-built-libs: ## Recheck and publish the exact archives from publish-libs-dry-run
	@test -n "$(PYPI_UV)" || { echo "uv is required to publish the PyPI packages."; exit 1; }
	@set -e; \
	pending=$$($(PYPI_RELEASE_CHECK) --pypi $(PYPI_PACKAGES)); \
	if test -n "$$pending" && test -z "$$PYPI_TOKEN"; then echo "Missing PYPI_TOKEN for pending packages."; exit 1; fi; \
	for dir in $$pending; do \
		echo "************ Publishing $$dir ************"; \
		env -u VIRTUAL_ENV $(MAKE) -C $$dir PYTHON=python3 UV="$(PYPI_UV)" publish; \
	done; \
	echo "Every PyPI package is published."

.PHONY: set-version
set-version: ## Update the chart and application versions; Python packages have prepare-python-release (usage: make set-version VERSION=x.y.z)
	@if [ -z "$(VERSION)" ]; then echo "ERROR: VERSION is required. Usage: make set-version VERSION=x.y.z"; exit 1; fi
	$(eval PY_VERSION := $(shell echo "$(VERSION)" | sed 's/-/+/'))
	@echo "Setting version to $(VERSION) (Python: $(PY_VERSION))..."
	@echo "--- Helm chart ---"
	sed -i 's/^version: .*/version: $(VERSION)/' deploy/charts/fred/Chart.yaml
	sed -i 's/^appVersion: .*/appVersion: $(VERSION)/' deploy/charts/fred/Chart.yaml
	sed -i 's/^version: .*/version: $(VERSION)/' $(POD_CHARTS:%=deploy/charts/%/Chart.yaml)
	@echo "--- fred-agents ---"
	sed -i 's/^version = .*/version = "$(PY_VERSION)"/' apps/fred-agents/pyproject.toml
	cd apps/fred-agents && uv lock
	@echo "--- knowledge-flow-backend ---"
	sed -i 's/^version = .*/version = "$(PY_VERSION)"/' apps/knowledge-flow-backend/pyproject.toml
	cd apps/knowledge-flow-backend && uv lock
	@echo "--- control-plane-backend ---"
	sed -i 's/^version = .*/version = "$(PY_VERSION)"/' apps/control-plane-backend/pyproject.toml
	cd apps/control-plane-backend && uv lock
	@echo "--- frontend ---"
	cd apps/frontend && npm version $(VERSION) --no-git-tag-version
	@echo "Version updated to $(VERSION) in all components."

##@ Migration Schema Snapshots

SNAPSHOTS_DIR ?= $(CURDIR)/target/migration-snapshots

.PHONY: db-snapshots
db-snapshots: ## Dump schema after each migration for migratable backends into target/migration-snapshots/
	@set -e; \
	for dir in apps/control-plane-backend apps/knowledge-flow-backend; do \
		echo "************ Snapshotting $$dir ************"; \
		$(MAKE) -C $$dir db-snapshots DB_SNAPSHOTS_DIR=$(SNAPSHOTS_DIR); \
	done

##@ Database Migrations (combined)

MIGRATION_COMPOSE    := scripts/docker-compose.postgres.yml
PG_COMBINED_URL      := postgresql+asyncpg://test:test@localhost:5433/test_migrations
SQLITE_COMBINED_DB   := /tmp/fred_combined_migrations.db
# One entry per Alembic tree. These lists are hardcoded, not discovery: a new
# tree is exercised by nothing until it is added to all three targets below.
CP_DIR               := apps/control-plane-backend
KF_DIR               := apps/knowledge-flow-backend
RT_DIR               := libs/fred-runtime
WD_DIR               := libs/capabilities/fred-capability-writable-document
WT_DIR               := libs/capabilities/fred-capability-word-template
PB_DIR               := libs/capabilities/fred-capability-ppt-filler
SS_DIR               := libs/capabilities/fred-capability-spreadsheet
TD_DIR               := libs/capabilities/fred-capability-technical-diagram
CP_UV                := $(CP_DIR)/.venv/bin/uv
KF_UV                := $(KF_DIR)/.venv/bin/uv
RT_UV                := $(RT_DIR)/.venv/bin/uv
WD_UV                := $(WD_DIR)/.venv/bin/uv
WT_UV                := $(WT_DIR)/.venv/bin/uv
PB_UV                := $(PB_DIR)/.venv/bin/uv
SS_UV                := $(SS_DIR)/.venv/bin/uv
TD_UV                := $(TD_DIR)/.venv/bin/uv

.PHONY: db-check-combined-heads
db-check-combined-heads: ## assert each Alembic tree has exactly one head (no branch conflicts)
	$(MAKE) -C $(CP_DIR) db-check-heads
	$(MAKE) -C $(KF_DIR) db-check-heads
	$(MAKE) -C $(RT_DIR) db-check-heads
	$(MAKE) -C $(WD_DIR) db-check-heads
	$(MAKE) -C $(WT_DIR) db-check-heads
	$(MAKE) -C $(PB_DIR) db-check-heads
	$(MAKE) -C $(SS_DIR) db-check-heads
	$(MAKE) -C $(TD_DIR) db-check-heads

.PHONY: db-check-combined-postgres-up
db-check-combined-postgres-up: ## start the PostgreSQL container for combined migration checks
	docker compose -f $(MIGRATION_COMPOSE) up -d --wait

.PHONY: db-check-combined-postgres-down
db-check-combined-postgres-down: ## stop and wipe the PostgreSQL container for combined migration checks
	docker compose -f $(MIGRATION_COMPOSE) down -v

.PHONY: db-check-combined-sqlite
db-check-combined-sqlite: ## upgrade every Alembic tree against the same SQLite DB, check for drift, then downgrade
	@echo "=== Combined SQLite migration check: upgrade ==="
	@rm -f $(SQLITE_COMBINED_DB)
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(CP_UV) run --directory $(CP_DIR) alembic upgrade head
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(KF_UV) run --directory $(KF_DIR) alembic upgrade head
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(RT_UV) run --directory $(RT_DIR) alembic upgrade head
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(WD_UV) run --directory $(WD_DIR) alembic upgrade head
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(WT_UV) run --directory $(WT_DIR) alembic upgrade head
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(PB_UV) run --directory $(PB_DIR) alembic upgrade head
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(SS_UV) run --directory $(SS_DIR) alembic upgrade head
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(TD_UV) run --directory $(TD_DIR) alembic upgrade head
	@echo "=== Combined SQLite migration check: drift check ==="
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(CP_UV) run --directory $(CP_DIR) alembic check
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(KF_UV) run --directory $(KF_DIR) alembic check
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(RT_UV) run --directory $(RT_DIR) alembic check
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(WD_UV) run --directory $(WD_DIR) alembic check
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(WT_UV) run --directory $(WT_DIR) alembic check
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(PB_UV) run --directory $(PB_DIR) alembic check
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(SS_UV) run --directory $(SS_DIR) alembic check
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(TD_UV) run --directory $(TD_DIR) alembic check
	@echo "=== Combined SQLite migration check: downgrade ==="
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(TD_UV) run --directory $(TD_DIR) alembic downgrade base
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(SS_UV) run --directory $(SS_DIR) alembic downgrade base
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(PB_UV) run --directory $(PB_DIR) alembic downgrade base
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(WT_UV) run --directory $(WT_DIR) alembic downgrade base
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(WD_UV) run --directory $(WD_DIR) alembic downgrade base
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(KF_UV) run --directory $(KF_DIR) alembic downgrade base
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(CP_UV) run --directory $(CP_DIR) alembic downgrade base
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(RT_UV) run --directory $(RT_DIR) alembic downgrade base
	@rm -f $(SQLITE_COMBINED_DB)
	@echo "=== Combined SQLite migration check passed ==="

.PHONY: db-check-combined-postgres
db-check-combined-postgres: db-check-combined-postgres-down db-check-combined-postgres-up ## upgrade every Alembic tree against the same DB, check for drift, then downgrade
	@echo "=== Combined migration check: upgrade ==="
	DATABASE_URL="$(PG_COMBINED_URL)" $(CP_UV) run --directory $(CP_DIR) alembic upgrade head
	DATABASE_URL="$(PG_COMBINED_URL)" $(KF_UV) run --directory $(KF_DIR) alembic upgrade head
	DATABASE_URL="$(PG_COMBINED_URL)" $(RT_UV) run --directory $(RT_DIR) alembic upgrade head
	DATABASE_URL="$(PG_COMBINED_URL)" $(WD_UV) run --directory $(WD_DIR) alembic upgrade head
	DATABASE_URL="$(PG_COMBINED_URL)" $(WT_UV) run --directory $(WT_DIR) alembic upgrade head
	DATABASE_URL="$(PG_COMBINED_URL)" $(PB_UV) run --directory $(PB_DIR) alembic upgrade head
	DATABASE_URL="$(PG_COMBINED_URL)" $(SS_UV) run --directory $(SS_DIR) alembic upgrade head
	DATABASE_URL="$(PG_COMBINED_URL)" $(TD_UV) run --directory $(TD_DIR) alembic upgrade head
	@echo "=== Combined migration check: drift check ==="
	DATABASE_URL="$(PG_COMBINED_URL)" $(CP_UV) run --directory $(CP_DIR) alembic check
	DATABASE_URL="$(PG_COMBINED_URL)" $(KF_UV) run --directory $(KF_DIR) alembic check
	DATABASE_URL="$(PG_COMBINED_URL)" $(RT_UV) run --directory $(RT_DIR) alembic check
	DATABASE_URL="$(PG_COMBINED_URL)" $(WD_UV) run --directory $(WD_DIR) alembic check
	DATABASE_URL="$(PG_COMBINED_URL)" $(WT_UV) run --directory $(WT_DIR) alembic check
	DATABASE_URL="$(PG_COMBINED_URL)" $(PB_UV) run --directory $(PB_DIR) alembic check
	DATABASE_URL="$(PG_COMBINED_URL)" $(SS_UV) run --directory $(SS_DIR) alembic check
	DATABASE_URL="$(PG_COMBINED_URL)" $(TD_UV) run --directory $(TD_DIR) alembic check
	@echo "=== Combined migration check: downgrade ==="
	DATABASE_URL="$(PG_COMBINED_URL)" $(TD_UV) run --directory $(TD_DIR) alembic downgrade base
	DATABASE_URL="$(PG_COMBINED_URL)" $(SS_UV) run --directory $(SS_DIR) alembic downgrade base
	DATABASE_URL="$(PG_COMBINED_URL)" $(PB_UV) run --directory $(PB_DIR) alembic downgrade base
	DATABASE_URL="$(PG_COMBINED_URL)" $(WT_UV) run --directory $(WT_DIR) alembic downgrade base
	DATABASE_URL="$(PG_COMBINED_URL)" $(WD_UV) run --directory $(WD_DIR) alembic downgrade base
	DATABASE_URL="$(PG_COMBINED_URL)" $(KF_UV) run --directory $(KF_DIR) alembic downgrade base
	DATABASE_URL="$(PG_COMBINED_URL)" $(CP_UV) run --directory $(CP_DIR) alembic downgrade base
	DATABASE_URL="$(PG_COMBINED_URL)" $(RT_UV) run --directory $(RT_DIR) alembic downgrade base
	@echo "=== Combined migration check passed ==="
	$(MAKE) db-check-combined-postgres-down

include scripts/makefiles/help.mk
include scripts/makefiles/chart-schema.mk

# k3d: fred-deployment-factory deploys this chart on its local k3d instance
# (`make k3d-up`, then `make k3d-app APP=fred DIR=<this checkout>`), with the
# images deploy/k3d/build makes from this checkout.

.PHONY: k3d-tests
k3d-tests: ## Test local k3d image preparation without a cluster
	python3 -m unittest discover -s deploy/k3d -p 'test_*.py'

.PHONY: pod-chart-tests
pod-chart-tests: ## Render the agent-pod and knowledge-base charts with helm (skipped without helm)
	python3 -m unittest deploy/charts/test_pod_charts.py

##@ Migration notes and release preparation

MIGRATION_BASE ?= origin/swift
MIGRATION_GUIDES = uv run --project libs/fred-pod --locked --no-dev python scripts/migration_guides.py

.PHONY: migration-check release-plan release-guide migration-tests
migration-check: ## Check this PR's migration note, including uncommitted edits
	@$(MIGRATION_GUIDES) check-pr --base "$(MIGRATION_BASE)" --worktree

release-plan: ## Report release impact, minimum version and missing migration notes
	@$(MIGRATION_GUIDES) plan

release-guide: ## Generate and validate the DevOps guide: make release-guide RELEASE_VERSION=X.Y.Z
	@test -n "$(RELEASE_VERSION)" || { echo "Usage: make release-guide RELEASE_VERSION=X.Y.Z"; exit 1; }
	@$(MIGRATION_GUIDES) generate --worktree --version "$(RELEASE_VERSION)"
	@$(MIGRATION_GUIDES) verify --worktree --version "$(RELEASE_VERSION)"

migration-tests: ## Validate release migration tooling offline with synthetic Git histories
	uv run --project libs/fred-pod --locked --no-dev python -m unittest discover -s scripts/tests -p 'test_migration_guides.py' -v
	python3 -m unittest discover -s scripts/tests -p 'test_alembic_release_inventory.py' -v

# Compatibility matrix: the server versions a release supports, derived from its
# locked client libraries (deploy/compatibility/README.md).
COMPATIBILITY_UV ?= $(shell command -v uv 2>/dev/null)
COMPATIBILITY_DEPS := --with 'jsonschema>=4.18,<5' --with 'pyyaml>=6.0'

.PHONY: compatibility-matrix
compatibility-matrix: ## Show the server versions this checkout is compatible with
	@test -n "$(COMPATIBILITY_UV)" || { echo "uv is required for the compatibility matrix."; exit 1; }
	$(COMPATIBILITY_UV) run scripts/compatibility_matrix.py check

.PHONY: compatibility-matrix-tests
compatibility-matrix-tests: ## Test the compatibility matrix derivation offline
	@test -n "$(COMPATIBILITY_UV)" || { echo "uv is required for the compatibility matrix."; exit 1; }
	$(COMPATIBILITY_UV) run --no-project $(COMPATIBILITY_DEPS) python -m unittest discover -s scripts/tests -p 'test_compatibility_matrix.py' -v
