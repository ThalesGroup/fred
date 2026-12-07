# Work organization capability

**Beta:** an opt-in capability for team evaluation. The agent editor marks it
with the existing Beta badge in Simple and Advanced views. This is a maturity
indicator, not a separate feature switch or a change to authorization.

The `business_process` capability helps a person turn supplied documents into a
saved organization of work through conversation. It bundles no business method,
example catalogue or fixed review sequence. Its tools validate the generic
`WorkspaceDefinition` and resolve real source versions. Human Wiki confirmation
publishes the proposal under `x-fred-workspace`; the UI renders that saved data.
In a project, that same authenticated confirmation also adopts the organization
and creates its planned folders and pages atomically. Members still need an
Editor to accept their proposal. In a team, confirmation only publishes a reusable
definition. One project holds at most one adopted organization. Confirming an edit
to its pinned source procedure updates it while retaining the register and decisions.
The Editor-only reset action clears that organization and register, preserving all
project content; recreation reuses matching folders/pages. See the lifecycle rules
in the linked reference below.

The UI pack supplies attachment/shared-document reading and Wiki proposals. Agent
memory remains optional. Read the original reference before publishing a source
copy; Wiki file reading supports text formats, not PDF. Source identities do not
prove reading or interpretation. Shared Drive documents can serve as project
evidence; Wiki copies serve as framework sources only.

See the [product intent, journey and limits](../../../apps/control-plane/README.md#business-process-work-organization-mvp).
