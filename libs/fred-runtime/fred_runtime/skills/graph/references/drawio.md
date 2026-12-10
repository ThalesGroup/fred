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

For a color change, use `set_node_colors` on the existing node and group IDs.
Specify at least one of `fill_color`, `stroke_color` or `font_color` with a
`#RRGGBB` value. An explicit `null` restores the shape's default for that
color. Omitted colors and positions are retained.

```json
[
  {"op": "set_node_colors", "node_ids": ["platform"], "fill_color": "#eeeeee"},
  {"op": "set_node_colors", "node_ids": ["api", "worker"], "fill_color": "#cccccc", "stroke_color": "#555555"}
]
```

For requests to give blocks or their labels more room, use
`{"op":"set_spacing","pixels":80}` in `edit_technical_diagram`. The usual gap
is 32 pixels. Inspect the current gap before increasing it again. This
operation reflows the same diagram and retains its blocks, connectors and
colors.

Put operations set the complete node or connector, including its existing
properties. Preserve stable IDs. Include all link changes in the same call
as a node removal. Use the returned revision ID as the base for a second
edit in the same response. If validation fails, correct the edit on the same
diagram. Reserve creation for a requested new diagram.
Ask before global re-layout or when restarting work from an old revision.

The completed reply publishes the final revision of each changed diagram.
Summarize the changes confirmed by the tool. The revision card and native
download come from the tool. Further changes are requested in chat.
