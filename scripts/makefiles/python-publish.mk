# Publishes a Python package to PyPI using uv.
#
# Requires:
# - UV          (from python-vars.mk)
# - TARGET      (from python-vars.mk)
# - VERSION     (optional; defaults to pyproject.toml [project].version)
# - PYPI_TOKEN  (environment variable — never hardcode). Read by the shell and
#                 handed to uv as UV_PUBLISH_TOKEN, so no command line make
#                 echoes ever carries it.

# Always read VERSION from pyproject.toml to avoid duplication and env overrides.
override VERSION := $(shell $(PYTHON) -c "import tomllib; print(tomllib.load(open('pyproject.toml','rb'))['project']['version'])")
RELEASE_VALIDATOR ?= $(shell git rev-parse --show-toplevel)/scripts/validate_python_release.py

##@ Publish

.PHONY: build
# A supplied uv builds in isolation without installing every project's dev extras.
ifeq ($(UV),$(VENV)/bin/uv)
build: dev
endif
build: ## Build sdist and wheel into target/dist/
	@echo "🔨 Building $(PROJECT_NAME) $(VERSION)..."
	@rm -rf $(TARGET)/dist
	$(UV) build --out-dir $(TARGET)/dist
	@echo "✅ Artifacts in $(TARGET)/dist/"

.PHONY: publish
publish: ## Publish already-built, validated artifacts to PyPI (requires PYPI_TOKEN env var)
	@if [ -z "$$PYPI_TOKEN" ]; then \
		echo "❌ PYPI_TOKEN is not set. Export it before running make publish."; \
		exit 1; \
	fi
	@python3 "$(RELEASE_VALIDATOR)" .
	@echo "🚀 Publishing $(PROJECT_NAME) $(VERSION) to PyPI..."
	UV_PUBLISH_TOKEN="$$PYPI_TOKEN" $(UV) publish $(TARGET)/dist/*
	@echo "✅ Published $(PROJECT_NAME) $(VERSION)"

.PHONY: publish-dry-run
publish-dry-run: build ## Build only — verify artifacts without uploading
	@echo "📦 Dry-run — artifacts ready in $(TARGET)/dist/:"
	@ls -lh $(TARGET)/dist/
