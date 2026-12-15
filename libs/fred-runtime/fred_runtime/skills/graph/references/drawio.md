# Native draw.io diagrams

Use the technical diagram tools for editable draw.io files. Give the tool a
structured graph. It validates links and groups, places the shapes, and
writes plain `mxfile` XML with editable vertices and connectors.

## Create

- Use facts from the question or available sources. Label proposals as such.
- Use short stable IDs and plain-text labels. Group related blocks in zones.
  Use the parent group's ID for each member. Every connector references two
  existing node IDs. Include labels where the flow would otherwise be unclear.
- Use shape kinds `service`, `database`, `queue`, `external`, `decision`,
  `circle`, `square`, and `group`.

Pass this shape to `create_technical_diagram` under `diagram`.
When the conversation already has a diagram, pass `new_tab: true` only for an
explicit request for an additional diagram with distinct content or title.

```json
{
  "title": "Order processing",
  "nodes": [
    {"id": "platform", "label": "Order platform", "kind": "group"},
    {"id": "api", "label": "Order API", "parent": "platform"},
    {"id": "worker", "label": "Order worker", "parent": "platform"}
  ],
  "edges": [
    {"id": "orders", "source": "api", "target": "worker", "label": "New order"}
  ]
}
```

## Revise

Use `inspect_technical_diagram` to resolve IDs and read relevant nodes and
connectors. An explicit name or a clear reference to a different diagram
overrides the displayed tab. Ask which diagram when a reference fits several.
For a generic edit, the displayed diagram is the default.

Send focused operations to `edit_technical_diagram`. For example, replace
the connector `orders` with two connectors through a queue in the same group.

```json
[
  {"op": "remove_edge", "id": "orders"},
  {"op": "put_node", "node": {"id": "queue", "label": "Order queue", "kind": "queue", "parent": "platform"}},
  {"op": "put_edge", "edge": {"id": "enqueue", "source": "api", "target": "queue", "label": "Enqueue"}},
  {"op": "put_edge", "edge": {"id": "consume", "source": "queue", "target": "worker", "label": "Consume"}}
]
```

Use `update_nodes` with `node_ids` to change labels, kinds, parents or colors.
Set `parent` to a group ID to move blocks into it, or to `null` to ungroup.
Use `update_edges` with `edge_ids` for endpoints, labels, colors, `dashed` or
`arrow` (`forward`, `backward`, `both`, `none`). Include only the
properties requested. Use `#RRGGBB` colors and `null` to restore a default color.

```json
[
  {"op": "update_nodes", "node_ids": ["api"], "label": "Gateway", "fill_color": "#eeeeee"},
  {"op": "update_edges", "edge_ids": ["enqueue"], "label": "Retry", "stroke_color": "#be123c", "dashed": true}
]
```

Use `move_node` for placement beside a named block in the same group.
Use `set_node_geometry` for exact `x`, `y`, `width` or `height`. Inspect the
current geometry first. Coordinates are relative to the parent for grouped
blocks. Use `arrange_nodes` for `left`, `center`, `right`, `top`, `middle` or
`bottom` alignment, or for a `row` or `column` in the given ID order.
Set `gap` for the spacing in a row or column. Placement runs after structural edits.

```json
[
  {"op": "set_node_geometry", "node_id": "platform", "width": 620},
  {"op": "move_node", "node_id": "queue", "relative_to": "worker", "side": "right", "gap": 48}
]
```

For requests to give blocks or their labels more room, use
`{"op":"set_spacing","pixels":80}` in `edit_technical_diagram`. The usual gap
is 32 pixels. Inspect the current gap before increasing it again. This
operation reflows the same diagram and retains its blocks, connectors and
colors.

Use `put_node` and `put_edge` for additions. Preserve stable IDs. Include all
link changes in the same call as a node removal. Combine related changes in
one edit. Use the returned revision ID as the base for a later edit in the same
response. If validation fails, correct the edit on the same diagram. Reserve
creation for a requested new diagram.
Ask before global re-layout or when restarting work from an old revision.

For "undo the last edit", send `[{"op":"undo"}]` by itself against the current
published revision. Each undo publishes the previous state in the same tab.
Repeated undo steps back through earlier states.

The completed reply publishes the final revision of each changed diagram.
Summarize the changes confirmed by the tool and refer to the **Open diagram**
button in plain text. Use diagram and revision IDs only in tool calls and omit
links to the diagram from your reply. For downloads, point to the drawer's
download control. Further changes are requested in chat.
