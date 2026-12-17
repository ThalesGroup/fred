# Needs:
# - PIP
# - TARGET
# - VENV

##@ Virtualenv Bootstrap

# Keep the tool outside the venv so an exact sync can remove unused runtime dependencies.
UV_VERSION := 0.13.5
UV_TOOL=$(TARGET)/uv/bin/uv

$(TARGET)/.venv-created:
	@echo "🔧 Creating virtualenv..."
	mkdir -p $(TARGET)
	flock $(TARGET)/.venv.lock sh -c 'test -f $@ || (python3 -m venv $(VENV) && touch $@)'

$(TARGET)/.uv-installed: $(TARGET)/.venv-created _check-uv-version
	@flock $(TARGET)/.uv.lock sh -ec '\
		if ! test -f "$@"; then \
			$(PIP) install --upgrade pip setuptools wheel; \
		fi; \
		if ! test -f "$@" || ! test "$$($(UV_TOOL) --version 2>/dev/null | cut -d " " -f 2)" = "$(UV_VERSION)"; then \
			$(PIP) install --upgrade --target "$(TARGET)/uv" "uv==$(UV_VERSION)"; \
			touch "$@"; \
		fi'

.PHONY: _check-uv-version
_check-uv-version:
