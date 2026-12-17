# Run from developer_tools/evals or use make -C developer_tools/evals.
PYTHON ?= ../../apps/fred-agents/.venv/bin/python
KNOWLEDGE_PYTHON ?= ../../apps/knowledge-flow-backend/.venv/bin/python
MODEL ?= small
REPEAT ?= 1

.DEFAULT_GOAL := help
.PHONY: help list plan index knowledge pod run compare dashboard test

help:
	@echo 'make list                                     Show benchmarks and team requirements'
	@echo 'make knowledge MODEL=gemma-or                 Start matching Knowledge Flow for extraction'
	@echo 'make pod MODEL=gemma-or                       Serve one models.yaml alias locally'
	@echo 'make plan BENCHMARK=gdpval                    Inspect inputs and prompts'
	@echo 'make index TEAM=id CASE=contractnli-64 LIBRARY=runs/nda.json'
	@echo 'make run TEAM=id CASE=contractnli-4 LIBRARY=runs/nda.json MODEL=sol OUT=runs/first'
	@echo 'make compare RUNS="runs/first runs/second"     Compare saved results'
	@echo 'make dashboard                                Rebuild the saved baseline reports'
	@echo 'make test                                     Run the Python and dashboard tests'
	@echo 'Select BENCHMARK or CASE. Omit both for the default baseline.'
	@echo 'Optional run settings include AGENT=deep and REPEAT=3. See README.md for costs.'

runner = "$(PYTHON)" -m runner
selection = $(if $(BENCHMARK),--benchmark "$(BENCHMARK)") $(if $(CASE),--case "$(CASE)")
team = --team "$(TEAM)" $(if $(LIBRARY),--library "$(LIBRARY)")
require = $(if $(strip $($(1))),,$(error Set $(1). See make help))

list:
	@$(runner) list

plan:
	@$(runner) plan $(selection)

index:
	$(call require,TEAM)
	@$(runner) index $(team) $(selection)

knowledge: export FRED_LOCAL_DELEGATION_FILE ?= $(abspath $(wildcard ../../apps/knowledge-flow-backend/config/.delegation.local.json))
knowledge:
	@"$(KNOWLEDGE_PYTHON)" -m runner.knowledge --model "$(MODEL)"

pod: export FRED_LOCAL_DELEGATION_FILE ?= $(abspath $(wildcard ../../apps/fred-agents/config/.delegation.local.json))
pod:
	@"$(PYTHON)" -m runner.pod --model "$(MODEL)"

run:
	$(call require,TEAM)
	$(call require,OUT)
	@$(runner) run $(team) $(selection) --model "$(MODEL)" --repeat "$(REPEAT)" $(if $(AGENT),--agent "$(AGENT)") "$(OUT)"

compare:
	$(call require,RUNS)
	@$(runner) compare $(RUNS)

dashboard:
	@"$(PYTHON)" -m dashboard

test:
	"$(PYTHON)" -m pytest -q tests benchmarks
	node --test dashboard/charts.test.cjs
