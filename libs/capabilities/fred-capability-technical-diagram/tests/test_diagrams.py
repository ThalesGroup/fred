# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from pathlib import Path
from xml.etree import ElementTree

import pytest
from fred_capability_technical_diagram.capability import _apply, _restore
from fred_capability_technical_diagram.diagram import (
    ArrangeNodes,
    Diagram,
    DiagramError,
    Edge,
    MoveNode,
    Node,
    PutEdge,
    PutNode,
    Remove,
    SetNodeColors,
    SetNodeGeometry,
    SetSpacing,
    UpdateEdges,
    UpdateNodes,
    patch,
    position,
    to_drawio,
)
from fred_capability_technical_diagram.store import payload


def architecture() -> Diagram:
    groups = [Node(id="platform", label="Platform", kind="group")]
    nodes = []
    links = []
    for zone in range(5):
        zone_id = f"zone{zone}"
        groups.append(
            Node(id=zone_id, label=f"Zone {zone}", kind="group", parent="platform")
        )
        for component in range(10):
            component_id = f"service{zone}_{component}"
            nodes.append(
                Node(
                    id=component_id, label=f"Service {zone}.{component}", parent=zone_id
                )
            )
            if component:
                links.append(
                    Edge(
                        id=f"flow{zone}_{component}",
                        source=f"service{zone}_{component - 1}",
                        target=component_id,
                        label="Request",
                    )
                )
        if zone:
            links.append(
                Edge(
                    id=f"between{zone}",
                    source=f"service{zone - 1}_9",
                    target=f"service{zone}_0",
                    label="Cross-zone",
                )
            )
    return Diagram(title="Architecture & flows", nodes=groups + nodes, edges=links)


def test_native_export_and_local_edit_of_fifty_blocks():
    graph = position(architecture())
    edited = patch(
        graph,
        [
            Remove(op="remove_edge", id="flow4_9"),
            PutNode(
                op="put_node",
                node=Node(id="queue", label="Queue", parent="zone4", kind="queue"),
            ),
            PutEdge(
                op="put_edge",
                edge=Edge(id="enqueue", source="service4_8", target="queue"),
            ),
            PutEdge(
                op="put_edge",
                edge=Edge(id="consume", source="queue", target="service4_9"),
            ),
        ],
    )
    for node in graph.diagram.nodes:
        before, after = graph.boxes[node.id], edited.boxes[node.id]
        assert (before.x, before.y) == (after.x, after.y)
        if node.id not in {"platform", "zone4"}:
            assert before == after
    for node in edited.diagram.nodes:
        if node.parent:
            box, parent = edited.boxes[node.id], edited.boxes[node.parent]
            assert box.right < parent.width and box.bottom < parent.height
    root = ElementTree.fromstring(to_drawio(edited))  # nosec B314
    assert root.tag == "mxfile"
    (page,) = root.findall("diagram")
    assert page.get("name") == "Architecture & flows"
    cells = root.findall("./diagram/mxGraphModel/root/mxCell")
    assert len([cell for cell in cells if cell.get("vertex") == "1"]) == 57
    assert any(
        cell.get("source") == "n-queue" and cell.get("target") == "n-service4_9"
        for cell in cells
    )
    assert to_drawio(edited) == to_drawio(edited)


def test_single_page_fixture_has_large_native_shapes():
    fixture = Path(__file__).parent / "fixtures" / "access_request.json"
    positioned = position(Diagram.model_validate_json(fixture.read_bytes()))
    root = ElementTree.fromstring(to_drawio(positioned))  # nosec B314
    (page,) = root.findall("diagram")
    model = page.find("mxGraphModel")
    assert model is not None and model.get("page") == "1"
    cells = {cell.get("id"): cell for cell in model.findall("./root/mxCell")}
    for cell_id, shape in (
        ("start", "ellipse"),
        ("record", "rectangle"),
        ("complete", "rhombus"),
        ("archive", "cylinder3"),
    ):
        assert f"shape={shape};" in cells[f"n-{cell_id}"].get("style", "")
        assert positioned.boxes[cell_id].width >= 112


def test_recolor_existing_nodes_preserves_layout_and_connectors():
    original = position(
        Diagram(
            title="Architecture",
            nodes=[
                Node(id="system", label="System", kind="group"),
                Node(id="api", label="API", parent="system"),
                Node(id="db", label="Database", kind="database", parent="system"),
            ],
            edges=[Edge(id="reads", source="api", target="db")],
        )
    )
    operation = SetNodeColors(
        op="set_node_colors",
        node_ids=["system", "db"],
        fill_color="#DFDFDF",
        stroke_color="#525252",
    )
    edited, (graph, xml) = _apply(original, [operation], False)

    assert edited.boxes == original.boxes
    assert edited.diagram.edges == original.diagram.edges
    assert '"fill_color":"#dfdfdf"' in graph
    root = ElementTree.fromstring(xml)  # nosec B314
    cells = {
        cell.get("id"): cell
        for cell in root.findall("./diagram/mxGraphModel/root/mxCell")
    }
    assert "fillColor=#dfdfdf;strokeColor=#525252;" in cells["n-system"].get(
        "style", ""
    )
    assert "shape=cylinder3;" in cells["n-db"].get("style", "")
    assert "fillColor=#dfdfdf;" in cells["n-db"].get("style", "")
    assert "fillColor=#dae8fc;" in cells["n-api"].get("style", "")

    with pytest.raises(DiagramError, match="unchanged"):
        _apply(edited, [operation], False)


def test_spacing_reflows_existing_blocks_and_survives_later_edits():
    original = position(
        Diagram(
            title="Architecture",
            nodes=[Node(id="api", label="API"), Node(id="worker", label="Worker")],
            edges=[Edge(id="jobs", source="api", target="worker", label="Jobs")],
        )
    )
    wider, (persisted, _) = _apply(
        original, [SetSpacing(op="set_spacing", pixels=96)], False
    )
    assert wider.diagram == original.diagram
    assert wider.boxes["worker"].x - wider.boxes["api"].right == 96
    restored = type(wider).model_validate_json(persisted)
    recolored = patch(
        restored,
        [SetNodeColors(op="set_node_colors", node_ids=["api"], fill_color="#e5e5e5")],
    )
    assert recolored.spacing == 96
    assert recolored.boxes == restored.boxes
    assert "spacing" not in original.model_dump()

    single = position(Diagram(title="Single", nodes=[Node(id="api", label="API")]))
    with pytest.raises(DiagramError, match="unchanged"):
        _apply(single, [SetSpacing(op="set_spacing", pixels=96)], False)


def test_targeted_updates_keep_element_ids_and_emit_native_connector_styles():
    original = position(
        Diagram(
            title="Architecture",
            nodes=[
                Node(id="backend", label="Backend", kind="group"),
                Node(id="api", label="API", fill_color="#ebf8ff"),
                Node(id="cache", label="Cache", parent="backend"),
                Node(id="queue", label="Queue", kind="queue", parent="backend"),
            ],
            edges=[Edge(id="requests", source="api", target="cache", label="Read")],
        )
    )
    edited = patch(
        original,
        [
            UpdateNodes(
                op="update_nodes", node_ids=["api"], label="Gateway", parent="backend"
            ),
            UpdateNodes(op="update_nodes", node_ids=["cache"], kind="database"),
            UpdateEdges(
                op="update_edges",
                edge_ids=["requests"],
                target="queue",
                label="Enqueue",
                stroke_color="#be123c",
                dashed=True,
                arrow="both",
            ),
            PutEdge(
                op="put_edge", edge=Edge(id="consume", source="queue", target="cache")
            ),
        ],
    )
    nodes = {node.id: node for node in edited.diagram.nodes}
    assert nodes["api"].label == "Gateway" and nodes["api"].parent == "backend"
    assert nodes["api"].fill_color == "#ebf8ff"
    assert nodes["cache"].kind == "database"
    assert edited.boxes["cache"] == original.boxes["cache"]
    root = ElementTree.fromstring(to_drawio(edited))  # nosec B314
    connector = root.find(".//mxCell[@id='e-requests']")
    assert connector is not None
    assert (connector.get("target"), connector.get("value")) == ("n-queue", "Enqueue")
    style = connector.get("style", "")
    assert "startArrow=block;endArrow=block;dashed=1;strokeColor=#be123c;" in style


def test_placement_is_local_and_preserves_sizes_in_later_reflows():
    original = position(
        Diagram(
            title="Architecture",
            nodes=[
                Node(id="backend", label="Backend", kind="group"),
                Node(id="api", label="API", parent="backend"),
                Node(id="db", label="DB", kind="database", parent="backend"),
                Node(id="cache", label="Cache", parent="backend"),
                Node(id="notes", label="Notes"),
            ],
        )
    )
    edited = patch(
        original,
        [
            SetNodeGeometry(op="set_node_geometry", node_id="api", width=120),
            ArrangeNodes(
                op="arrange_nodes", node_ids=["api", "db"], alignment="column", gap=48
            ),
            MoveNode(
                op="move_node", node_id="cache", relative_to="db", side="right", gap=64
            ),
            SetNodeGeometry(op="set_node_geometry", node_id="backend", height=370),
        ],
    )
    api, db, cache = (edited.boxes[node_id] for node_id in ("api", "db", "cache"))
    assert api.width == 120
    assert api.x == db.x and db.y - api.bottom == 48
    assert cache.x - db.right == 64 and cache.y == db.y
    assert cache.right < edited.boxes["backend"].width
    assert edited.boxes["backend"].height == 370
    assert edited.boxes["notes"] == original.boxes["notes"]

    reflow = patch(edited, [SetSpacing(op="set_spacing", pixels=80)])
    assert reflow.boxes["api"].width == 120
    assert reflow.boxes["backend"].height == 370
    with pytest.raises(DiagramError, match="overlaps"):
        patch(
            edited, [SetNodeGeometry(op="set_node_geometry", node_id="cache", x=db.x)]
        )
    assert edited.boxes["cache"] == cache


def test_undo_keeps_the_exact_snapshot_and_its_original_history_position():
    original = position(
        Diagram(title="Architecture", nodes=[Node(id="api", label="API")])
    )
    graph, xml = payload(original)
    restored, (restored_graph, restored_xml) = _restore(3, graph, xml)
    assert restored_xml == xml
    assert restored.boxes == original.boxes
    again, (_, again_xml) = _restore(9, restored_graph, restored_xml)
    assert again_xml == xml
    assert again.undo_cursor is not None
    assert again.undo_cursor.rank == 3


def test_capacity_bounds_keep_native_elements():
    from pydantic import ValidationError

    nodes = [Node(id=f"node{i}", label=f"Node {i}") for i in range(150)]
    edges = [
        Edge(id=f"edge{i}", source=f"node{i % 150}", target=f"node{(i + 1) % 150}")
        for i in range(400)
    ]
    graph = Diagram(title="Capacity", nodes=nodes, edges=edges)
    xml = to_drawio(position(graph))
    cells = ElementTree.fromstring(xml).findall("./diagram/mxGraphModel/root/mxCell")  # nosec B314
    assert sum(cell.get("vertex") == "1" for cell in cells) == 150
    assert sum(cell.get("edge") == "1" for cell in cells) == 400
    with pytest.raises(ValidationError):
        Diagram(title="Too many nodes", nodes=[*nodes, Node(id="extra", label="Extra")])
    with pytest.raises(ValidationError):
        Diagram(
            title="Too many edges",
            nodes=nodes,
            edges=[*edges, Edge(id="extra", source="node0", target="node1")],
        )
