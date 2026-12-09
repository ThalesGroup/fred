# fred-capability-memory

The `memory` agent capability: short notes an agent instance keeps across the
conversations that use it, including inherited use from projects. Notes belong
to the instance in its owning space. There, the agent remembers a work fact,
preference or choice the user stated, and forgets a note on request; editors
manage notes and approve members' proposals.

An inherited agent reads those same notes but cannot change or propose changes
to them, even for an editor of its owning space. Enrich the memory through a
conversation or authorized management in that space. A project can give its own
agent instance Memory for separate local notes. Called agents and native
sub-agents always receive memory as read-only context, without memory tools.

The capability reaches the notes only through `RuntimeServices.memory` (a
`MemoryPort`, fred-sdk); the Control Plane owns them and checks every call.

Installing this package registers the capability — the `fred-agents` pod
discovers it at boot through the `fred.capabilities` entry point. Nothing else
to wire.
