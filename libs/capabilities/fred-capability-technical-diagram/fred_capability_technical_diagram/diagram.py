# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

from collections import defaultdict
from math import ceil, sqrt
from typing import Annotated, Literal
from xml.etree.ElementTree import Element, SubElement, tostring  # nosec B405  # XML generation only.

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

MAX_NODES = 150
MAX_EDGES = 400
_MARGIN = 28
_HEADER = 40
_GAP = 32
_MAX_DEPTH = 8
_MAX_EXTENT = 20_000

ElementId = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z][a-zA-Z0-9_-]{0,47}$")]
HexColor = Annotated[
    str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$", to_lower=True)
]
Spacing = Annotated[int, Field(ge=16, le=192)]
_NODE_COLOR_FIELDS = {"fill_color", "stroke_color", "font_color"}
Label = Annotated[
    str,
    StringConstraints(
        max_length=180, pattern=r"^[^\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]*$"
    ),
]
Title = Annotated[
    Label, StringConstraints(min_length=1, max_length=100, strip_whitespace=True)
]


class DiagramError(ValueError):
    pass


class Node(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: ElementId
    label: Label
    kind: Literal[
        "service",
        "database",
        "queue",
        "external",
        "decision",
        "circle",
        "square",
        "group",
    ] = "service"
    parent: ElementId | None = None
    fill_color: HexColor | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    stroke_color: HexColor | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    font_color: HexColor | None = Field(
        default=None, exclude_if=lambda value: value is None
    )


class Edge(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: ElementId
    source: ElementId
    target: ElementId
    label: Label = ""


class Diagram(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Title
    nodes: list[Node] = Field(min_length=1, max_length=MAX_NODES)
    edges: list[Edge] = Field(default_factory=list, max_length=MAX_EDGES)

    @model_validator(mode="after")
    def validate_references(self) -> Diagram:
        nodes = {node.id: node for node in self.nodes}
        if len(nodes) != len(self.nodes) or len(
            {edge.id for edge in self.edges}
        ) != len(self.edges):
            raise ValueError(
                "Node and connector identifiers must be unique within their kind."
            )
        for node in self.nodes:
            path = {node.id}
            parent_id = node.parent
            while parent_id is not None:
                parent = nodes.get(parent_id)
                if parent is None or parent.kind != "group":
                    raise ValueError(f"{node.id}: parent {parent_id} is not a group.")
                if parent_id in path or len(path) > _MAX_DEPTH:
                    raise ValueError(f"{node.id}: group nesting is cyclic or too deep.")
                path.add(parent_id)
                parent_id = parent.parent
        for edge in self.edges:
            if edge.source not in nodes or edge.target not in nodes:
                raise ValueError(f"{edge.id}: both connector endpoints must exist.")
        return self


class PutNode(BaseModel):
    op: Literal["put_node"]
    node: Node


class SetNodeColors(BaseModel):
    model_config = ConfigDict(extra="forbid")

    op: Literal["set_node_colors"]
    node_ids: list[ElementId] = Field(min_length=1, max_length=MAX_NODES)
    fill_color: HexColor | None = None
    stroke_color: HexColor | None = None
    font_color: HexColor | None = None


class PutEdge(BaseModel):
    op: Literal["put_edge"]
    edge: Edge


class Remove(BaseModel):
    op: Literal["remove_node", "remove_edge"]
    id: ElementId


class Rename(BaseModel):
    op: Literal["rename"]
    title: Title


class SetSpacing(BaseModel):
    model_config = ConfigDict(extra="forbid")

    op: Literal["set_spacing"]
    pixels: Spacing


Operation = Annotated[
    PutNode | SetNodeColors | PutEdge | Remove | Rename | SetSpacing,
    Field(discriminator="op"),
]
Operations = Annotated[list[Operation], Field(max_length=MAX_NODES + MAX_EDGES)]


class Box(BaseModel):
    x: int = Field(ge=0, le=_MAX_EXTENT)
    y: int = Field(ge=0, le=_MAX_EXTENT)
    width: int = Field(gt=0, le=_MAX_EXTENT)
    height: int = Field(gt=0, le=_MAX_EXTENT)

    @property
    def right(self) -> int:
        return self.x + self.width

    @property
    def bottom(self) -> int:
        return self.y + self.height


class PositionedDiagram(BaseModel):
    diagram: Diagram
    boxes: dict[ElementId, Box]
    spacing: Spacing = Field(default=_GAP, exclude_if=lambda value: value == _GAP)


def _leaf_size(node: Node) -> tuple[int, int]:
    if node.kind in {"circle", "square"}:
        side = max(
            112,
            42
            + 16 * sum(max(1, ceil(len(line) / 15)) for line in node.label.split("\n")),
        )
        return side, side
    return 168, max(
        64,
        30 + 16 * sum(max(1, ceil(len(line) / 21)) for line in node.label.split("\n")),
    )


def _children(diagram: Diagram) -> dict[str | None, list[Node]]:
    children: dict[str | None, list[Node]] = defaultdict(list)
    for node in diagram.nodes:
        children[node.parent].append(node)
    return children


def _order(nodes: list[Node], edges: list[Edge]) -> list[Node]:
    ids = {node.id for node in nodes}
    incoming: dict[str, set[str]] = defaultdict(set)
    for edge in edges:
        if edge.source in ids and edge.target in ids and edge.source != edge.target:
            incoming[edge.target].add(edge.source)
    ordered: list[Node] = []
    placed: set[str] = set()
    remaining = list(nodes)
    while remaining:
        next_node = next(
            (node for node in remaining if incoming[node.id] <= placed), remaining[0]
        )
        ordered.append(next_node)
        placed.add(next_node.id)
        remaining.remove(next_node)
    return ordered


def position(diagram: Diagram, *, spacing: Spacing = _GAP) -> PositionedDiagram:
    children = _children(diagram)
    boxes: dict[str, Box] = {}

    def place(parent: str | None) -> tuple[int, int]:
        nodes = _order(children[parent], diagram.edges)
        columns = min(4, ceil(sqrt(len(nodes)))) or 1
        sizes = [
            place(node.id) if node.kind == "group" else _leaf_size(node)
            for node in nodes
        ]
        widths = [0] * columns
        rows: dict[int, int] = {}
        slots = []
        for index, node in enumerate(nodes):
            row, column = divmod(index, columns)
            if row % 2:
                column = columns - 1 - column
            width, height = sizes[index]
            widths[column] = max(widths[column], width)
            rows[row] = max(rows.get(row, 0), height)
            slots.append((node.id, row, column, width, height))
        top = _HEADER if parent else _MARGIN
        for node_id, row, column, width, height in slots:
            x = _MARGIN + sum(widths[:column]) + column * spacing
            y = top + sum(rows[number] for number in range(row)) + row * spacing
            boxes[node_id] = Box(x=x, y=y, width=width, height=height)
        padding = _MARGIN * 2 if parent else _MARGIN
        width = max(224, _MARGIN + sum(widths) + spacing * (columns - 1) + padding)
        height = max(
            108, top + sum(rows.values()) + spacing * max(0, len(rows) - 1) + padding
        )
        if width > _MAX_EXTENT or height > _MAX_EXTENT:
            raise DiagramError("The diagram exceeds the supported canvas size.")
        return width, height

    place(None)
    return PositionedDiagram(diagram=diagram, boxes=boxes, spacing=spacing)


def patch(
    current: PositionedDiagram, operations: Operations, *, relayout: bool = False
) -> PositionedDiagram:
    nodes = {node.id: node for node in current.diagram.nodes}
    edges = {edge.id: edge for edge in current.diagram.edges}
    title = current.diagram.title
    spacing = current.spacing
    for operation in operations:
        match operation:
            case PutNode(node=node):
                if before := nodes.get(node.id):
                    node = node.model_copy(
                        update={
                            field: getattr(before, field)
                            for field in _NODE_COLOR_FIELDS - node.model_fields_set
                        }
                    )
                nodes[node.id] = node
            case SetNodeColors(node_ids=node_ids):
                colors = operation.model_dump(
                    include=_NODE_COLOR_FIELDS, exclude_unset=True
                )
                if not colors:
                    raise DiagramError("Specify at least one node color to change.")
                for node_id in node_ids:
                    if (node := nodes.get(node_id)) is None:
                        raise DiagramError(
                            f"Unknown node {node_id}. Inspect the current revision."
                        )
                    nodes[node_id] = node.model_copy(update=colors)
            case PutEdge(edge=edge):
                edges[edge.id] = edge
            case Remove(op=kind, id=element_id):
                removed = (
                    nodes.pop(element_id, None)
                    if kind == "remove_node"
                    else edges.pop(element_id, None)
                )
                if removed is None:
                    raise DiagramError(
                        f"Unknown element {element_id}. Inspect the current revision."
                    )
            case Rename(title=new_title):
                title = new_title
            case SetSpacing(pixels=pixels):
                spacing = pixels
    diagram = Diagram(
        title=title, nodes=list(nodes.values()), edges=list(edges.values())
    )
    if relayout or spacing != current.spacing:
        return position(diagram, spacing=spacing)
    if diagram == current.diagram or all(
        isinstance(operation, SetNodeColors) for operation in operations
    ):
        return PositionedDiagram(diagram=diagram, boxes=current.boxes, spacing=spacing)

    previous = {node.id: node for node in current.diagram.nodes}
    children = _children(diagram)
    boxes: dict[str, Box] = {}
    for node in diagram.nodes:
        before = previous.get(node.id)
        if (
            before is not None
            and before.parent == node.parent
            and before.kind == node.kind
        ):
            boxes[node.id] = current.boxes[node.id]
    sizes: dict[str, tuple[int, int]] = {}

    def place_changed(parent: str | None) -> None:
        nodes = children[parent]
        occupied: list[Box] = []
        for node in nodes:
            if node.kind == "group":
                place_changed(node.id)
                sizes[node.id] = _minimum_group_size(children[node.id], boxes)
            else:
                sizes[node.id] = _leaf_size(node)
        for node in nodes:
            box = boxes.get(node.id)
            if box is None:
                continue
            width, height = sizes[node.id]
            grown = Box(
                x=box.x,
                y=box.y,
                width=max(width, box.width),
                height=max(height, box.height),
            )
            if any(_overlaps(grown, other) for other in occupied):
                raise DiagramError(
                    "The edit needs more space. Ask before re-laying out the diagram."
                )
            boxes[node.id] = grown
            occupied.append(grown)
        for node in nodes:
            if node.id in boxes:
                continue
            sibling_ids = {sibling.id for sibling in nodes}
            neighbours = [
                boxes[other]
                for edge in diagram.edges
                for other in (edge.target if edge.source == node.id else edge.source,)
                if (edge.source == node.id or edge.target == node.id)
                and other in boxes
                and other in sibling_ids
            ]
            box = _find_slot(
                sizes[node.id],
                occupied,
                neighbours,
                boxes.get(parent) if parent else None,
                spacing,
            )
            boxes[node.id] = box
            occupied.append(box)

    place_changed(None)
    return PositionedDiagram(diagram=diagram, boxes=boxes, spacing=spacing)


def _minimum_group_size(nodes: list[Node], boxes: dict[str, Box]) -> tuple[int, int]:
    return (
        max(224, max((boxes[node.id].right for node in nodes), default=0) + _MARGIN),
        max(108, max((boxes[node.id].bottom for node in nodes), default=0) + _MARGIN),
    )


def _overlaps(a: Box, b: Box) -> bool:
    return a.x < b.right and b.x < a.right and a.y < b.bottom and b.y < a.bottom


def _find_slot(
    size: tuple[int, int],
    occupied: list[Box],
    neighbours: list[Box],
    parent: Box | None,
    spacing: Spacing,
) -> Box:
    width, height = size
    top = _HEADER if parent else _MARGIN
    right = (
        parent.width
        if parent
        else max(900, max((box.right for box in occupied), default=0) + _MARGIN)
    )
    bottom = parent.height if parent else _MAX_EXTENT
    xs = sorted({_MARGIN, *(box.right + spacing for box in occupied)})
    ys = sorted({top, *(box.bottom + spacing for box in occupied)})
    if neighbours:
        center_x = sum(box.x + box.width // 2 for box in neighbours) // len(neighbours)
        center_y = sum(box.y + box.height // 2 for box in neighbours) // len(neighbours)
    else:
        center_x, center_y = _MARGIN, top
    for x, y in sorted(
        (
            (x, y)
            for y in ys
            for x in xs
            if x + width + _MARGIN <= right and y + height + _MARGIN <= bottom
        ),
        key=lambda point: (
            abs(point[0] + width // 2 - center_x)
            + abs(point[1] + height // 2 - center_y)
        ),
    ):
        candidate = Box(x=x, y=y, width=width, height=height)
        if not any(_overlaps(candidate, other) for other in occupied):
            return candidate
    if (
        parent is not None
        and max((box.bottom for box in occupied), default=top) + height + spacing
        < _MAX_EXTENT
    ):
        return Box(
            x=_MARGIN,
            y=max((box.bottom + spacing for box in occupied), default=top),
            width=width,
            height=height,
        )
    raise DiagramError(
        "No free space for this edit. Ask before re-laying out the diagram."
    )


_STYLES = {
    "group": ("swimlane;startSize=32;rounded=1;", "#eff6ff", "#8ca5c3"),
    "service": ("rounded=1;", "#dae8fc", "#6384ac"),
    "database": (
        "shape=cylinder3;boundedLbl=1;backgroundOutline=1;size=14;",
        "#d5e8d4",
        "#6b956a",
    ),
    "queue": ("rounded=1;", "#fff2cc", "#b79844"),
    "external": ("rounded=1;dashed=1;", "#f3f4f6", "#667085"),
    "decision": ("shape=rhombus;perimeter=rhombusPerimeter;", "#fce5cd", "#b57a43"),
    "circle": (
        "shape=ellipse;perimeter=ellipsePerimeter;aspect=fixed;",
        "#dcf5ee",
        "#3e8979",
    ),
    "square": ("shape=rectangle;aspect=fixed;", "#ece4f9", "#8a6ca8"),
}


Point = tuple[int, int]


def _ports(box: Box) -> list[tuple[str, Point, Point]]:
    x, y = box.x + box.width // 2, box.y + box.height // 2
    step = _GAP // 2
    return [
        ("1;exitY=0.5", (box.right, y), (box.right + step, y)),
        ("0;exitY=0.5", (box.x, y), (box.x - step, y)),
        ("0.5;exitY=1", (x, box.bottom), (x, box.bottom + step)),
        ("0.5;exitY=0", (x, box.y), (x, box.y - step)),
    ]


def _clear(a: Point, b: Point, obstacles: list[Box]) -> bool:
    if a[0] == b[0]:
        lo, hi = sorted((a[1], b[1]))
        return not any(
            box.x < a[0] < box.right and box.y < hi and lo < box.bottom
            for box in obstacles
        )
    lo, hi = sorted((a[0], b[0]))
    return not any(
        box.y < a[1] < box.bottom and box.x < hi and lo < box.right for box in obstacles
    )


def _route(source: Box, target: Box, obstacles: list[Box]) -> tuple[str, list[Point]]:
    best: tuple[int, str, list[Point]] | None = None
    for exit_port, start, lead in _ports(source):
        for entry_port, end, tail in _ports(target):
            channels_x = (lead[0], tail[0], (lead[0] + tail[0]) // 2)
            channels_y = (lead[1], tail[1], (lead[1] + tail[1]) // 2)
            paths = [
                *((lead, (x, lead[1]), (x, tail[1]), tail) for x in channels_x),
                *((lead, (lead[0], y), (tail[0], y), tail) for y in channels_y),
            ]
            for path in paths:
                points = [start]
                for point in (*path, end):
                    if point != points[-1]:
                        points.append(point)
                segments = list(zip(points, points[1:]))
                cost = sum(
                    abs(a[0] - b[0]) + abs(a[1] - b[1]) for a, b in segments
                ) + 10 * len(segments)
                if (best is None or cost < best[0]) and all(
                    _clear(a, b, obstacles) for a, b in segments
                ):
                    best = (
                        cost,
                        f"exitX={exit_port};entryX={entry_port.replace('exitY', 'entryY')};",
                        points,
                    )
    return (best[1], best[2]) if best else ("", [])


LabelBounds = tuple[float, float, float, float]


def _label_position(
    path: list[Point], label: str, occupied: list[LabelBounds]
) -> float:
    segments = [
        (a, b, abs(b[0] - a[0]) + abs(b[1] - a[1])) for a, b in zip(path, path[1:])
    ]
    length = sum(size for _, _, size in segments)
    lines = label.splitlines() or [label]
    half_width = 3.5 * max(map(len, lines)) + 3
    half_height = 7 * len(lines) + 3
    default: LabelBounds | None = None
    # Draw.io measures the relative x coordinate along the connector from -1 to 1.
    for relative_x in (0.0, -0.25, 0.25, -0.5, 0.5, -0.75, 0.75):
        distance = (relative_x + 1) * length / 2
        x, y = path[-1]
        for (start_x, start_y), (end_x, end_y), size in segments:
            if distance <= size:
                ratio = distance / size
                x = start_x + ratio * (end_x - start_x)
                y = start_y + ratio * (end_y - start_y)
                break
            distance -= size
        bounds = (x - half_width, y - half_height, x + half_width, y + half_height)
        if default is None:
            default = bounds
        left, top, right, bottom = bounds
        if not any(
            left < other_right
            and right > other_left
            and top < other_bottom
            and bottom > other_top
            for other_left, other_top, other_right, other_bottom in occupied
        ):
            occupied.append(bounds)
            return relative_x
    if default is not None:
        occupied.append(default)
    return 0


def to_drawio(positioned: PositionedDiagram) -> bytes:
    diagram = positioned.diagram
    file = Element("mxfile", {"compressed": "false"})
    page = SubElement(file, "diagram", id="architecture", name=diagram.title)
    model = SubElement(
        page,
        "mxGraphModel",
        {"grid": "1", "gridSize": "10", "page": "1", "pageScale": "1"},
    )
    root = SubElement(model, "root")
    SubElement(root, "mxCell", id="0")
    SubElement(root, "mxCell", {"id": "1", "parent": "0"})
    children = _children(diagram)
    absolute: dict[str, Box] = {}

    def vertices(parent: str | None) -> None:
        for node in children[parent]:
            shape, fill, stroke = _STYLES[node.kind]
            style = (
                f"{shape}fillColor={node.fill_color or fill};"
                f"strokeColor={node.stroke_color or stroke};"
                f"whiteSpace=wrap;html=0;fontSize=13;fontColor={node.font_color or '#14263a'};"
            )
            cell = SubElement(
                root,
                "mxCell",
                {
                    "id": f"n-{node.id}",
                    "value": node.label,
                    "vertex": "1",
                    "parent": f"n-{node.parent}" if node.parent else "1",
                    "style": style,
                },
            )
            box = positioned.boxes[node.id]
            anchor = absolute.get(parent) if parent else None
            absolute[node.id] = (
                box.model_copy(update={"x": anchor.x + box.x, "y": anchor.y + box.y})
                if anchor
                else box
            )
            SubElement(
                cell,
                "mxGeometry",
                {
                    **{key: str(value) for key, value in box.model_dump().items()},
                    "as": "geometry",
                },
            )
            vertices(node.id)

    vertices(None)
    model.set(
        "pageWidth",
        str(max(1169, max(box.right for box in absolute.values()) + _MARGIN)),
    )
    model.set(
        "pageHeight",
        str(max(827, max(box.bottom for box in absolute.values()) + _MARGIN)),
    )
    obstacles = [absolute[node.id] for node in diagram.nodes if node.kind != "group"]
    labels: list[LabelBounds] = []
    for edge in diagram.edges:
        ports, path = (
            _route(absolute[edge.source], absolute[edge.target], obstacles)
            if edge.source != edge.target
            else ("", [])
        )
        points = path[1:-1]
        style = "segmentEdgeStyle" if points else "orthogonalEdgeStyle"
        cell = SubElement(
            root,
            "mxCell",
            {
                "id": f"e-{edge.id}",
                "value": edge.label,
                "edge": "1",
                "parent": "1",
                "source": f"n-{edge.source}",
                "target": f"n-{edge.target}",
                "style": f"edgeStyle={style};{ports}rounded=1;html=0;endArrow=block;strokeColor=#526884;fontColor=#14263a;labelBackgroundColor=#ffffff;",
            },
        )
        geometry = SubElement(cell, "mxGeometry", {"relative": "1", "as": "geometry"})
        if positioned.spacing != _GAP and path and edge.label.strip():
            relative_x = _label_position(path, edge.label, labels)
            if relative_x:
                geometry.set("x", str(relative_x))
        if points:
            waypoints = SubElement(geometry, "Array", {"as": "points"})
            for x, y in points:
                SubElement(waypoints, "mxPoint", x=str(x), y=str(y))
    return tostring(file, encoding="utf-8", xml_declaration=True)
