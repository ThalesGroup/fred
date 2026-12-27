# Agent delegation

Installing this package registers `agent_delegation` through `fred.capabilities`.
An agent with this capability can ask another agent of its space to handle a
task through one tool, `delegate`. The callee runs with its own instructions,
documents, connectors and model, for the same person, in its own child
conversation; only a structured result returns to the caller.

The default scope, `all`, offers agents usable in the conversation's space
(including its readable ancestors), excluding the caller and other runtimes.
`selected` restricts this set to `callable_agents`, each with an instance UUID
and an `invocation_mode`: `autonomous` is always offered; `on_request` requires
an explicit structured `@` mention in that turn. Names and descriptions are
read at turn start. A typed name alone does not select an agent.

The brief is the callee's only input from its caller: no automatic history,
attachment or document-selection transfer. References grant no access. The
runtime port (`ctx.services.agent_delegation`, `fred_runtime/app/agent_delegation.py`)
reuses Control Plane admission and child-session ownership; a callee never
receives that port, so it cannot delegate again. This differs from the SDK's
`invoke_agent` composition API, addressed by code definition under the current
admission rather than another instance's UUID.

The returned projection retains at most 16,000 answer characters and ten
successfully read document references. Pending read correlations and candidate
titles are bounded to 64 each; oversized identifiers are omitted and titles
clipped to 1,024 characters. The child's committed history keeps the full detail.
A repeated call ID reuses its child conversation but executes another turn; this
is not an exactly-once tool-execution guarantee. Usage reporting remains the
runtime's best-effort delivery, without a durable outbox.
