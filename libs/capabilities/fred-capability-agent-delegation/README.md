# Agent delegation

Installing this package registers `agent_delegation` through `fred.capabilities`.
An agent with this capability can ask another agent of its space to handle a
task through one tool, `delegate`. The callee runs with its own instructions,
documents, connectors and model, for the same person, in its own child
conversation; only a structured result returns to the caller.

The configuration lists the callable agents (`callable_agents`, each with an
`agent_instance_id` and an `invocation_mode`; only `autonomous` is offered to the
model for now). Names and descriptions are read at the start of each turn.

Admission, the child conversation, limits and depth are owned by the runtime
port (`ctx.services.agent_delegation`, `fred_runtime/app/agent_delegation.py`):
a callee is never offered the port, so it cannot delegate again.
