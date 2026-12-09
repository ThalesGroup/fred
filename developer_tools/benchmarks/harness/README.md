# Compare ReAct and Deep through managed chat

Start with the [managed evaluation guide](managed/README.md) for local setup,
team enrollment, execution, tracing and replay. Run commands from this directory.

- [Benchmark catalog](managed/benchmarks/README.md) explains how each task
  gets its inputs, uses a team and scores the result.
- [GDPval](managed/benchmarks/gdpval/README.md) covers deliverables and separate rubric judging.
- [ContractNLI](managed/benchmarks/contractnli/README.md) covers delegation and portfolio scaling.

Use `python -m managed list` to see the registered benchmarks without downloading
data. Generated data, saved runs and reports stay under the ignored `runs/` directory.
