# Business process capabilities

**Beta:** the process editor, project process and agent capability use the existing
Beta badge. This maturity indicator grants no additional authorization.

This package registers two capabilities:

- `process_authoring` supplies the process assistant's instructions for reading
  and editing a team's or project's YAML draft through Control Plane.
- `project_process` lets project agents read process state and guidance and
  propose deliverable links. People approve those links and retain all decisions
  about finishing work and checkpoints.

The [Control Plane reference](../../../apps/control-plane/README.md#business-processes-beta)
links the process model and implementation owners. The package shares the existing
runtime instruction and native MCP mechanisms; it owns no process persistence.
