# Business process capabilities

**Beta:** the process editor, project process and agent capability use the existing
Beta badge. This maturity indicator grants no additional authorization.

This package registers two capabilities:

- `process_authoring` supplies the process assistant's instructions for reading
  and editing a team's or project's YAML draft through Control Plane.
- `project_process` lets project agents read process state and guidance and
  propose deliverable links, YAML edits and completion or reopening of work.
  Changes require explicit acceptance. A checkpoint decision requires its own
  card and the same deciding role as in the project. It can stay configured on a team or
  organization agent: Control Plane offers its tools only when the conversation
  belongs to a readable project with a process. Its instructions follow that
  tool inventory, refreshed each turn; the agent's owning space is irrelevant.
  This does not restrict `process_authoring` in the team's process editor.

The [Control Plane reference](../../../apps/control-plane/README.md#business-processes-beta)
links the process model and implementation owners. The package shares the existing
runtime instruction and native MCP mechanisms; it owns no process persistence.
