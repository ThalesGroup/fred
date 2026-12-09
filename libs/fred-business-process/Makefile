CARGO ?= $(HOME)/.cargo/bin/cargo

.PHONY: code-quality test
code-quality: ## Check the pure workspace library
	$(CARGO) fmt -p fred-business-process --check
	$(CARGO) clippy --locked -p fred-business-process --all-targets -- -D warnings

test: ## Run workspace regressions without services
	$(CARGO) test --locked -p fred-business-process
