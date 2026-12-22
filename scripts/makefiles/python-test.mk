##@ Tests

# Extra options you can pass to pytest, e.g.:
#   make test PYTEST_OPTS=-v          # one line per test
#   make test PYTEST_OPTS="-vv -rA"    # very verbose + report summary
PYTEST_OPTS ?=

.PHONY: test
test: dev ## Run default/offline tests
	@echo "************ TESTING ************"
	# Ensure uv doesn't warn about foreign active VIRTUAL_ENV
	# Enforce offline unit tests in CI (no Keycloak/Temporal/Postgres/MinIO calls).
	VIRTUAL_ENV= ${UV} run pytest $(PYTEST_OPTS) -m "not integration" --disable-socket --allow-unix-socket --cov=. --cov-config=.coveragerc --cov-report=html
	@echo "✅ Coverage report: htmlcov/index.html"
	@if [ "${OPEN_COVERAGE}" = "1" ]; then \
		xdg-open htmlcov/index.html || echo "📎 Open manually htmlcov/index.html"; \
	else \
		echo "📎 Set OPEN_COVERAGE=1 to auto-open coverage in a browser"; \
	fi

.PHONY: list-tests
list-tests: dev ## List all available test names using pytest
	@echo "************ AVAILABLE TESTS ************"
	${UV} run pytest --collect-only -q | grep -v "<Module"

.PHONY: test-one
test-one: dev ## Run a specific test by setting TEST=...
	@if [ -z "$(TEST)" ]; then \
		echo "❌ Please provide a test path using: make test-one TEST=path::to::test"; \
		exit 1; \
	fi
	${UV} run pytest $(PYTEST_OPTS) -v $(subst ::,::,$(TEST))

.PHONY: test-integration-standalone
test-integration-standalone: dev ## Run explicitly self-contained integrations, with no supplied infrastructure
	ENV_FILE=/dev/null VIRTUAL_ENV= ${UV} run pytest $(PYTEST_OPTS) -m integration_standalone -ra

INTEGRATION_COMPOSE := $(CURDIR)/docker-compose.integration.yml

.PHONY: integration-up
integration-up: ## Start integration test dependencies
	docker compose -f $(INTEGRATION_COMPOSE) up -d

.PHONY: integration-down
integration-down: ## Stop integration test dependencies
	docker compose -f $(INTEGRATION_COMPOSE) down -v

.PHONY: test-integration-only
test-integration-only: dev ## Run integration tests that rely on external services already running
	${UV} run pytest -m "integration and not integration_postgres"

.PHONY: test-integration
test-integration: dev ## Run integration tests that rely on external services and start/stop those services automatically
	@set -e; trap 'docker compose -f $(INTEGRATION_COMPOSE) down -v' EXIT; \
		docker compose -f $(INTEGRATION_COMPOSE) up -d; \
		${UV} run pytest -m "integration and not integration_postgres"

.PHONY: test-integration-postgres
test-integration-postgres: dev ## Run the integration tests that need a real PostgreSQL. Start one with `docker compose -f scripts/docker-compose.postgres.yml up -d`, which these tests default to, or point FRED_PG_DSN elsewhere.
	${UV} run pytest -m integration_postgres
