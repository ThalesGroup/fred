CARGO ?= $(HOME)/.cargo/bin/cargo

.PHONY: code-quality test
code-quality: ## Check the pure process library
	$(CARGO) fmt -p fred-business-process --check
	$(CARGO) clippy --locked -p fred-business-process --all-targets -- -D warnings

test: ## Run process regressions without services
	@mkdir -p coverage
	$(CARGO) llvm-cov --locked -p fred-business-process --lcov --output-path coverage/lcov.info
