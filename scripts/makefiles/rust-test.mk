##@ Tests

# Extra options you can pass to cargo test, e.g.:
#   make test CARGO_TEST_OPTS="-- --nocapture"   # show test output
CARGO_TEST_OPTS ?=
# Arguments for the libtest harness, after Cargo's -- (e.g. --nocapture).
CARGO_TEST_ARGS ?=

.PHONY: test
test: dev ## Run default/offline tests
	@echo "************ TESTING ************"
	# Offline unit tests only (no Keycloak/Temporal/Postgres calls).
	@mkdir -p coverage
	$(CARGO) llvm-cov --lcov --output-path coverage/lcov.info $(CARGO_TEST_OPTS)

.PHONY: list-tests
list-tests: dev ## List all available test names using cargo
	@echo "************ AVAILABLE TESTS ************"
	$(CARGO) test -- --list --format terse 2>/dev/null | grep ': test$$'

.PHONY: test-one
test-one: dev ## Run a specific test by setting TEST=...
	@if [ -z "$(TEST)" ]; then \
		echo "❌ Please provide a test name using: make test-one TEST=module::tests::name"; \
		exit 1; \
	fi
	$(CARGO) test $(CARGO_TEST_OPTS) $(TEST) -- --exact

INTEGRATION_POSTGRES_IMAGE ?= mirror.gcr.io/postgres:15.12-alpine3.20

.PHONY: test-integration
test-integration: CARGO_TEST_OPTS = --test integration
# Concurrent schema/index builds exceed Docker's default 64 MiB shared-memory mount.
test-integration: dev ## Run integration tests against a throwaway Postgres container, removed afterwards
	@set -e; pg=$(PROJECT_SLUG)-it-pg-$$$$; \
	trap 'docker rm -f $$pg >/dev/null 2>&1 || true' EXIT; \
	docker run -d --name $$pg --shm-size=1g -e POSTGRES_PASSWORD=it -p 127.0.0.1::5432 $(INTEGRATION_POSTGRES_IMAGE) >/dev/null; \
	pg_addr=$$(docker port $$pg 5432/tcp | head -n1); \
	ready=false; for attempt in $$(seq 1 60); do \
		if docker exec $$pg psql -U postgres -h 127.0.0.1 -c 'select 1' >/dev/null 2>&1; then ready=true; break; fi; \
		sleep 1; \
	done; test "$$ready" = true; \
	echo "************ INTEGRATION TESTING ************"; \
	CONTROL_PLANE_IT_POSTGRES=postgres://postgres:it@$$pg_addr \
	$(CARGO) test $(CARGO_TEST_OPTS) -- --ignored $(CARGO_TEST_ARGS)
