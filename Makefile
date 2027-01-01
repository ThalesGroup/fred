CODE_QUALITY_DIRS := libs/fred-pod libs/fred-core libs/fred-knowledge libs/fred-sdk libs/fred-runtime libs/capabilities/fred-capability-agent-delegation libs/capabilities/fred-capability-business-process libs/capabilities/fred-capability-writable-document libs/capabilities/fred-capability-word-template libs/capabilities/fred-capability-ppt-filler libs/capabilities/fred-capability-html-artifact libs/capabilities/fred-capability-spreadsheet libs/capabilities/fred-capability-technical-diagram libs/capabilities/fred-capability-team-wiki libs/capabilities/fred-capability-memory libs/capabilities/fred-capability-documents libs/capabilities/fred-capability-document-access libs/capabilities/fred-capability-web-research libs/frontend apps/fred-agents apps/control-plane apps/knowledge-flow-backend apps/knowledge-flow-worker apps/frontend
TEST_DIRS := libs/fred-wiki libs/fred-business-process libs/fred-pod libs/fred-core libs/fred-knowledge libs/fred-sdk libs/fred-runtime libs/capabilities/fred-capability-agent-delegation libs/capabilities/fred-capability-business-process libs/capabilities/fred-capability-writable-document libs/capabilities/fred-capability-word-template libs/capabilities/fred-capability-ppt-filler libs/capabilities/fred-capability-html-artifact libs/capabilities/fred-capability-spreadsheet libs/capabilities/fred-capability-technical-diagram libs/capabilities/fred-capability-team-wiki libs/capabilities/fred-capability-memory libs/capabilities/fred-capability-documents libs/capabilities/fred-capability-document-access libs/capabilities/fred-capability-web-research libs/frontend apps/fred-agents apps/control-plane apps/knowledge-flow-backend apps/knowledge-flow-worker apps/frontend
TEST_DIRS += libs/fred-rust-sdk apps/monitor
DOCKER_BUILD_DIRS := apps/fred-agents apps/knowledge-flow-backend apps/knowledge-flow-worker apps/control-plane apps/frontend
RUN_DIRS := apps/control-plane apps/fred-agents apps/knowledge-flow-backend apps/knowledge-flow-worker apps/frontend
ENV_APPS := apps/control-plane apps/fred-agents apps/knowledge-flow-backend apps/knowledge-flow-worker

.DEFAULT_GOAL := help

##@ Provisioning

.PHONY: bundle-demo
bundle-demo: ## Generate the Acme demo bundle offline, without importing it
	$(MAKE) -C apps/control-plane bundle-demo

.PHONY: bundle-migration
bundle-migration: ## Generate the Nova coexistence bundle offline, without importing it
	$(MAKE) -C apps/control-plane bundle-migration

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
	$(MAKE) -C libs/fred-wiki code-quality
	$(MAKE) -C libs/fred-business-process code-quality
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

.PHONY: rust-coverage-tool
rust-coverage-tool:
	@$${CARGO:-$$HOME/.cargo/bin/cargo} llvm-cov --version >/dev/null 2>&1 || { \
		echo "❌ Rust unit tests measure coverage with cargo-llvm-cov. Install it once:"; \
		echo "   cargo install cargo-llvm-cov --locked && rustup component add llvm-tools-preview"; \
		exit 1; }

.PHONY: test-unit
test-unit: rust-coverage-tool k3d-tests pod-chart-tests libs-version-tests publish-libs-tests migration-tests ## Run all unit suites without deployed services or demo data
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
		elif [ -f "$$dir/coverage/lcov.info" ]; then \
			pct=$$(awk -F: '/^LF:/{f+=$$2} /^LH:/{h+=$$2} END{if(f) printf "%d%%", h*100/f + 0.5}' "$$dir/coverage/lcov.info"); \
			printf "  %-44s %s\n" "$$dir" "$${pct:-n/a}"; \
		else \
			printf "  %-44s %s\n" "$$dir" "no data"; \
		fi; \
	done
	@echo "  ───────────────────────────────────────────────────────────────"

# Each suite owns its local dependencies and synthetic data. Tests that require
# an operator-supplied database, deployment or account are deliberately separate.
# Keep the steps sequential, including with make -j, and report every failure.
.PHONY: test-integration-standalone
test-integration-standalone: export ENV_FILE := /dev/null
test-integration-standalone: ## Run all self-contained integration suites; no factory or demo import
	@failed_suites=""; \
	trap 'exit 130' INT; trap 'exit 143' TERM; \
	run_suite() { \
		suite_name="$$1"; shift; \
		suite_log="target/test-integration-standalone/$$suite_name.log"; \
		mkdir -p "$$(dirname "$$suite_log")" || exit 1; \
		printf '\n>>> %s\n' "$$suite_name"; \
		if bash -o pipefail -c 'log=$$1; shift; "$$@" 2>&1 | tee "$$log"' _ "$$suite_log" "$$@"; then printf '\nPASS: %s\n' "$$suite_name"; \
		else suite_status=$$?; \
			case $$suite_status in 130|143) exit $$suite_status ;; esac; \
			printf '\nFAIL: %s (exit %s)\n' "$$suite_name" "$$suite_status"; \
			failed_suites="$$failed_suites $$suite_name"; \
		fi; \
	}; \
	run_suite control-plane $(MAKE) -C apps/control-plane test-integration CONTROL_PLANE_IT_PROCESSING=1; \
	run_suite control-plane-temporal $(MAKE) -C apps/control-plane test-lifecycle-temporal; \
	for dir in libs/fred-core libs/fred-runtime apps/knowledge-flow-worker; do \
		run_suite "$$dir" env -u VIRTUAL_ENV $(MAKE) -C "$$dir" test-integration-standalone; \
	done; \
	run_suite knowledge-flow-contracts $(MAKE) test-knowledge-flow-contracts; \
	run_suite frontend-journeys $(MAKE) -C apps/frontend test-integration-standalone; \
	run_suite frontend-packages $(MAKE) -C libs/frontend test-integration-standalone; \
	if [ -n "$$failed_suites" ]; then \
		printf '\nFailed suites:%s\n' "$$failed_suites"; \
		for suite_name in $$failed_suites; do printf 'Log: target/test-integration-standalone/%s.log\n' "$$suite_name"; done; \
		exit 1; \
	fi; \
	printf '\nAll standalone suites completed successfully. Check individual reports for skipped tests.\n'

##@ Setup

.PHONY: delegation
delegation: ## Prepare local delegation after docker-up, without editing tracked YAML (ARGS=--dry-run or --reset)
	uv run scripts/populate_local_delegation.py $(ARGS)

# The local defaults of fred-deployment-factory's Docker Compose services.
LOCAL_PASSWORD := Azerty123_
LOCAL_SECRET_KEYS := FRED_POSTGRES_PASSWORD OPENSEARCH_PASSWORD MINIO_SECRET_KEY \
	KEYCLOAK_CONTROL_PLANE_CLIENT_SECRET KEYCLOAK_AGENTIC_CLIENT_SECRET KEYCLOAK_KNOWLEDGE_FLOW_CLIENT_SECRET \
	MANAGER_WORKER_CLIENT_SECRET FRED_CONTENT_SECRET_KEY KF_ARTIFACT_SECRET_KEY MANAGER_DERIVED_SECRET_KEY
WEAVER_DATABASE := fred_weaver
# Fred reaches that PostgreSQL as its applications do, through the published port and never
# by container name. The client runs in the chart hook's image: the host needs no psql.
LOCAL_POSTGRES_HOST := host.docker.internal
LOCAL_POSTGRES_ADMIN := admin
POSTGRES_BOOTSTRAP_IMAGE := pgvector/pgvector:pg15

.PHONY: setup-env
setup-env: ## Create each backend's .env from its .env.template, add the variables a newer template introduced (existing values kept), and fill in the local Docker Compose secrets and the model keys exported in the shell (MISTRAL_API_KEY, OPENAI_API_KEY)
	@set -e; \
	for dir in $(ENV_APPS); do \
		if [ ! -f "$$dir/config/.env" ]; then \
			cp "$$dir/config/.env.template" "$$dir/config/.env"; \
			echo "************ Created $$dir/config/.env from template ************"; \
		else \
			missing=$$(grep -oE '^[A-Za-z_][A-Za-z0-9_]*=' "$$dir/config/.env.template" | tr -d = \
				| while read -r key; do grep -qE "^$$key=" "$$dir/config/.env" || echo "$$key"; done); \
			if [ -n "$$missing" ]; then \
				printf '\n# Added by make setup-env from .env.template\n' >> "$$dir/config/.env"; \
				for key in $$missing; do grep -m1 -E "^$$key=" "$$dir/config/.env.template" >> "$$dir/config/.env"; done; \
				echo "************ $$dir/config/.env: added from template: "$$missing" ************"; \
			else \
				echo "************ $$dir/config/.env is up to date with its template ************"; \
			fi; \
		fi; \
	done
	@# fred-deployment-factory's docker-compose fixes these to the same value everywhere
	@# (Postgres/OpenSearch/S3 passwords, every Keycloak client secret) -- only
	@# ever fills a placeholder that's still literally empty, never overwrites a real value.
	@for dir in $(ENV_APPS); do \
		f="$$dir/config/.env"; \
		[ -f "$$f" ] || continue; \
		for key in $(LOCAL_SECRET_KEYS); do \
			sed -i -E "s/^$$key=(\"\")?$$/$$key=\"$(LOCAL_PASSWORD)\"/" "$$f"; \
		done; \
	done
	@# The root platform-admin bootstrap secret: generated once, at least 16 characters.
	@f=apps/control-plane/config/.env; \
	if grep -qE '^FRED_BOOTSTRAP_TOKEN=("")?$$' "$$f" 2>/dev/null; then \
		sed -i -E "s/^FRED_BOOTSTRAP_TOKEN=(\"\")?$$/FRED_BOOTSTRAP_TOKEN=\"$$(openssl rand -hex 24)\"/" "$$f"; \
		echo "************ Generated FRED_BOOTSTRAP_TOKEN in $$f ************"; \
	fi
	@# knowledge-flow-backend's own .env.template still defaults CONFIG_FILE to configuration.yaml
	@# (doc drift vs. the other two apps) -- only fix it if it's still exactly that stale
	@# template default, never touch a value a developer deliberately set to something else.
	@if [ -f apps/knowledge-flow-backend/config/.env ] && grep -qE '^CONFIG_FILE="?\./config/configuration\.yaml"?$$' apps/knowledge-flow-backend/config/.env; then \
		sed -i 's|^CONFIG_FILE=.*|CONFIG_FILE="./config/configuration_prod.yaml"|' apps/knowledge-flow-backend/config/.env; \
		echo "************ Fixed knowledge-flow-backend CONFIG_FILE to configuration_prod.yaml ************"; \
	fi
	@# Model keys, the same in every application: each one exported in the shell
	@# replaces the one in every .env.
	@for key in MISTRAL_API_KEY OPENAI_API_KEY; do \
		value="$$(printenv $$key || true)"; \
		[ -n "$$value" ] || continue; \
		for dir in $(ENV_APPS); do sed -i -E "s|^$$key=.*|$$key=\"$$value\"|" "$$dir/config/.env"; done; \
		echo "************ $$key copied from the shell ************"; \
	done
	@# The local organizations Acme and Globex use Mistral (apps/control-plane/config/
	@# configuration_prod.yaml): without its key, their provisioning stops at model discovery.
	@grep -qE '^MISTRAL_API_KEY="?[^"]+' apps/control-plane/config/.env \
		|| { echo "Missing MISTRAL_API_KEY: the local organizations Acme and Globex use Mistral. export MISTRAL_API_KEY=..., then rerun." >&2; exit 1; }
	@echo "✓ setup-env done. Review apps/*/config/.env yourself for anything beyond local docker-compose defaults (Azure, proxy, Prometheus, ...)."

.PHONY: docker-prepare
docker-prepare: ## What k3d's install hooks do, against Docker Compose: database roles and schemas, Control Plane schema, worker contract (replayable)
	@# The chart's postgresBootstrap hook: the same image and SQL files, as the administrator.
	cat deploy/postgres/bootstrap.sql deploy/postgres/role-passwords.sql | docker run --rm -i \
		--add-host=host.docker.internal:host-gateway \
		-e PGHOST=$(LOCAL_POSTGRES_HOST) -e PGPORT=5432 -e PGDATABASE=$(WEAVER_DATABASE) \
		-e PGUSER=$(LOCAL_POSTGRES_ADMIN) -e PGPASSWORD=$(LOCAL_PASSWORD) \
		-e PGOPTIONS='-c client_min_messages=warning' \
		$(foreach role,CP KF RUNTIME MONITOR,-e $(role)_PASSWORD=$(LOCAL_PASSWORD)) \
		$(POSTGRES_BOOTSTRAP_IMAGE) psql -X -q -o /dev/null -v ON_ERROR_STOP=1 -v database=$(WEAVER_DATABASE) -f -
	@# Then the chart's migration Jobs.
	DATABASE_URL=postgresql://fred_cp:$(LOCAL_PASSWORD)@localhost:5432/$(WEAVER_DATABASE) \
		$(MAKE) -C apps/control-plane initialize-schema
	$(MAKE) -C apps/knowledge-flow-worker dev
	@mkdir -p apps/control-plane/config
	cd apps/knowledge-flow-worker && .venv/bin/python -m knowledge_flow_worker.features.scheduler.export_contract \
		--configuration config/configuration_worker.yaml > ../control-plane/config/worker-contract.json
	@echo "✓ docker-prepare done."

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
	$(MAKE) -C apps/control-plane run

.PHONY: run
run: ## Start every Fred application, the workers included, in one terminal (Ctrl+C stops them all)
	@set -e; \
	for dir in $(RUN_DIRS); do \
		echo "************ Starting $$dir ************"; \
		$(MAKE) -C $$dir run & \
	done; \
	$(MAKE) -C apps/fred-agents run-worker & \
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
	libs/fred-knowledge \
	libs/fred-runtime \
	libs/capabilities/fred-capability-agent-delegation \
	libs/capabilities/fred-capability-business-process \
	libs/capabilities/fred-capability-document-access \
	libs/capabilities/fred-capability-documents \
	libs/capabilities/fred-capability-html-artifact \
	libs/capabilities/fred-capability-mcp \
	libs/capabilities/fred-capability-memory \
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
	sed -i 's/^version = .*/version = "$(PY_VERSION)"/' apps/knowledge-flow-worker/pyproject.toml
	cd apps/knowledge-flow-worker && uv lock
	@echo "--- frontend ---"
	cd apps/frontend && npm version $(VERSION) --no-git-tag-version
	@echo "Version updated to $(VERSION) in all components."

##@ Database Migrations (combined)

MIGRATION_COMPOSE    := scripts/docker-compose.postgres.yml
FRED_MIGRATION_PG_PORT ?= 5433
export FRED_MIGRATION_PG_PORT
PG_COMBINED_URL      := postgresql+asyncpg://fred_runtime:test@localhost:$(FRED_MIGRATION_PG_PORT)/test_migrations
PG_COMBINED_ADMIN    := postgresql+asyncpg://test:test@localhost:$(FRED_MIGRATION_PG_PORT)/test_migrations
MIGRATION_CARGO      ?= cargo
SQLITE_COMBINED_DB   := /tmp/fred_combined_migrations.db
# One entry per Alembic tree. These lists are hardcoded, not discovery: a new
# tree is exercised by nothing until it is added to all three targets below.
RT_DIR               := libs/fred-runtime
WD_DIR               := libs/capabilities/fred-capability-writable-document
WT_DIR               := libs/capabilities/fred-capability-word-template
PB_DIR               := libs/capabilities/fred-capability-ppt-filler
TD_DIR               := libs/capabilities/fred-capability-technical-diagram
RT_UV                := $(or $(UV),$(RT_DIR)/.venv/bin/uv)
WD_UV                := $(or $(UV),$(WD_DIR)/.venv/bin/uv)
WT_UV                := $(or $(UV),$(WT_DIR)/.venv/bin/uv)
PB_UV                := $(or $(UV),$(PB_DIR)/.venv/bin/uv)
TD_UV                := $(or $(UV),$(TD_DIR)/.venv/bin/uv)

.PHONY: db-check-combined-heads
db-check-combined-heads: ## assert each Alembic tree has exactly one head (no branch conflicts)
	$(MAKE) -C $(RT_DIR) db-check-heads
	$(MAKE) -C $(WD_DIR) db-check-heads
	$(MAKE) -C $(WT_DIR) db-check-heads
	$(MAKE) -C $(PB_DIR) db-check-heads
	$(MAKE) -C $(TD_DIR) db-check-heads

.PHONY: db-check-combined-postgres-up
db-check-combined-postgres-up: ## start the PostgreSQL container for combined migration checks
	docker compose -f $(MIGRATION_COMPOSE) up -d --wait

.PHONY: db-check-combined-postgres-down
db-check-combined-postgres-down: ## stop and wipe the PostgreSQL container for combined migration checks
	docker compose -f $(MIGRATION_COMPOSE) down -v

.PHONY: db-check-combined-sqlite
db-check-combined-sqlite: ## initialize every Alembic tree in one fresh SQLite DB and check for drift
	@echo "=== Combined SQLite migration check: upgrade ==="
	@rm -f $(SQLITE_COMBINED_DB)
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(RT_UV) run --directory $(RT_DIR) alembic upgrade head
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(WD_UV) run --directory $(WD_DIR) alembic upgrade head
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(WT_UV) run --directory $(WT_DIR) alembic upgrade head
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(PB_UV) run --directory $(PB_DIR) alembic upgrade head
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(TD_UV) run --directory $(TD_DIR) alembic upgrade head
	@echo "=== Combined SQLite migration check: drift check ==="
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(RT_UV) run --directory $(RT_DIR) alembic check
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(WD_UV) run --directory $(WD_DIR) alembic check
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(WT_UV) run --directory $(WT_DIR) alembic check
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(PB_UV) run --directory $(PB_DIR) alembic check
	DATABASE_URL="sqlite+aiosqlite:///$(SQLITE_COMBINED_DB)" $(TD_UV) run --directory $(TD_DIR) alembic check
	# Weaver validates fresh installations; retained editing inputs forbid downgrade.
	@rm -f $(SQLITE_COMBINED_DB)
	@echo "=== Combined SQLite migration check passed ==="

.PHONY: db-check-combined-postgres
db-check-combined-postgres: db-check-combined-postgres-down db-check-combined-postgres-up ## verify the real CP root, runtime migrations and concurrent cascades
	@set -e; trap '$(MAKE) db-check-combined-postgres-down' EXIT; \
	docker compose -f $(MIGRATION_COMPOSE) exec -T postgres psql -X -v ON_ERROR_STOP=1 -v database=test_migrations -U test -d test_migrations < deploy/postgres/bootstrap.sql; \
	docker compose -f $(MIGRATION_COMPOSE) exec -T postgres psql -X -v ON_ERROR_STOP=1 -U test -d test_migrations -c "ALTER ROLE fred_cp PASSWORD 'test'; ALTER ROLE fred_runtime PASSWORD 'test'"; \
	DATABASE_URL="postgresql://fred_cp:test@localhost:$(FRED_MIGRATION_PG_PORT)/test_migrations" $(MIGRATION_CARGO) run --locked -p control-plane -- initialize-schema; \
	DATABASE_URL="$(PG_COMBINED_URL)" DATABASE_SCHEMA=runtime $(RT_UV) run --directory $(RT_DIR) alembic upgrade head; \
	DATABASE_URL="$(PG_COMBINED_URL)" DATABASE_SCHEMA=runtime $(WD_UV) run --directory $(WD_DIR) alembic upgrade head; \
	DATABASE_URL="$(PG_COMBINED_URL)" DATABASE_SCHEMA=runtime $(WT_UV) run --directory $(WT_DIR) alembic upgrade head; \
	DATABASE_URL="$(PG_COMBINED_URL)" DATABASE_SCHEMA=runtime $(PB_UV) run --directory $(PB_DIR) alembic upgrade head; \
	DATABASE_URL="$(PG_COMBINED_URL)" DATABASE_SCHEMA=runtime $(TD_UV) run --directory $(TD_DIR) alembic upgrade head; \
	DATABASE_URL="$(PG_COMBINED_URL)" DATABASE_SCHEMA=runtime $(RT_UV) run --directory $(RT_DIR) alembic check; \
	DATABASE_URL="$(PG_COMBINED_URL)" DATABASE_SCHEMA=runtime $(WD_UV) run --directory $(WD_DIR) alembic check; \
	DATABASE_URL="$(PG_COMBINED_URL)" DATABASE_SCHEMA=runtime $(WT_UV) run --directory $(WT_DIR) alembic check; \
	DATABASE_URL="$(PG_COMBINED_URL)" DATABASE_SCHEMA=runtime $(PB_UV) run --directory $(PB_DIR) alembic check; \
	DATABASE_URL="$(PG_COMBINED_URL)" DATABASE_SCHEMA=runtime $(TD_UV) run --directory $(TD_DIR) alembic check; \
	FRED_TEST_POSTGRES_URL="$(PG_COMBINED_ADMIN)" FRED_TEST_ROLE_PASSWORD=test $(RT_UV) run --directory $(RT_DIR) pytest tests/test_session_ownership.py tests/test_session_filesystem_postgres.py -q; \
	FRED_TEST_POSTGRES_URL="$(PG_COMBINED_ADMIN)" $(TD_UV) run --directory $(TD_DIR) pytest tests/test_persistence.py -q; \
	FRED_TEST_POSTGRES_URL="$(PG_COMBINED_ADMIN)" FRED_TEST_ROLE_PASSWORD=test $(TD_UV) run --directory $(TD_DIR) pytest ../../fred-runtime/tests/test_diagram_resume.py -m integration_postgres -q

include scripts/makefiles/help.mk
include scripts/makefiles/chart-schema.mk

# k3d: fred-deployment-factory deploys this chart on its local k3d instance
# (`make k3d-up`, then `make k3d-app FRED=weaver APP=fred DIR=<this checkout>`), with the
# images deploy/k3d/build makes from this checkout.

.PHONY: k3d-tests k3d-reset-storage-tests
k3d-tests: ## Test local k3d image preparation and reset safeguards without a cluster
	python3 -m unittest discover -s deploy/k3d -p 'test_*.py'

k3d-reset-storage-tests: ## Verify reset storage operations on disposable Docker services (no k3d mutation)
	RESET_STORAGE_TESTS=1 python3 -m unittest discover -s deploy/k3d -p 'test_reset_storage.py'

.PHONY: pod-chart-tests
pod-chart-tests: ## Render the agent-pod and knowledge-base charts with helm (skipped without helm)
	python3 -m unittest deploy/charts/test_pod_charts.py

##@ Migration notes and release preparation

MIGRATION_BASE ?= origin/weaver
MIGRATION_GUIDES = uv run --project libs/fred-pod --locked --no-dev python scripts/migration_guides.py

.PHONY: migration-check release-plan release-guide migration-tests
migration-check: ## Check this PR's migration note, including uncommitted edits
	@$(MIGRATION_GUIDES) check-pr --base "$(MIGRATION_BASE)" --worktree

release-plan: ## Report release impact and missing notes (first release: RELEASE_VERSION=5.0.0-alpha.1)
	@$(MIGRATION_GUIDES) plan --worktree $(if $(RELEASE_VERSION),--version "$(RELEASE_VERSION)",)

release-guide: ## Generate and validate the DevOps guide: make release-guide RELEASE_VERSION=X.Y.Z
	@test -n "$(RELEASE_VERSION)" || { echo "Usage: make release-guide RELEASE_VERSION=X.Y.Z"; exit 1; }
	@$(MIGRATION_GUIDES) generate --worktree --version "$(RELEASE_VERSION)"
	@$(MIGRATION_GUIDES) verify --worktree --version "$(RELEASE_VERSION)"

migration-tests: ## Validate release migration tooling offline with synthetic Git histories
	uv run --project libs/fred-pod --locked --no-dev python -m unittest discover -s scripts/tests -p 'test_migration_guides.py' -v
	python3 -m unittest discover -s scripts/tests -p 'test_alembic_release_inventory.py' -v

.PHONY: test-knowledge-flow-contracts
test-knowledge-flow-contracts:
	$(MAKE) -C apps/knowledge-flow-worker dev
	PYTHONPATH=$(CURDIR)/validation/knowledge_flow:$(CURDIR)/apps/knowledge-flow-backend:$(CURDIR)/apps/knowledge-flow-worker apps/knowledge-flow-worker/.venv/bin/python -m pytest validation/knowledge_flow/tests --confcutdir=validation/knowledge_flow --allow-hosts=127.0.0.1 --allow-unix-socket
