# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

from collections import defaultdict
from math import ceil, sqrt
from typing import Annotated, Any, Literal
from xml.etree.ElementTree import Element, SubElement, tostring  # nosec B405  # XML generation only.

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

MAX_NODES = 150
MAX_EDGES = 400
_MARGIN = 28
_HEADER = 40
_GAP = 32
_MAX_DEPTH = 8
_MAX_EXTENT = 20_000
_SQUARE_SHAPES = {"circle", "square"}

ElementId = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z][a-zA-Z0-9_-]{0,47}$")]
HexColor = Annotated[
    str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$", to_lower=True)
]
Spacing = Annotated[int, Field(ge=16, le=192)]
NodeKind = Literal[
    "service", "database", "queue", "external", "decision", "circle", "square", "group"
]
Arrow = Literal["forward", "backward", "both", "none"]
NodeIds = Annotated[list[ElementId], Field(min_length=1, max_length=MAX_NODES)]
_NODE_COLOR_FIELDS = {"fill_color", "stroke_color", "font_color"}
_EDGE_STYLE_FIELDS = {"stroke_color", "font_color", "dashed", "arrow"}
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
    kind: NodeKind = "service"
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
    stroke_color: HexColor | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    font_color: HexColor | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    dashed: bool = Field(default=False, exclude_if=lambda value: not value)
    arrow: Arrow = Field(default="forward", exclude_if=lambda value: value == "forward")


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
    node_ids: NodeIds
    fill_color: HexColor | None = None
    stroke_color: HexColor | None = None
    font_color: HexColor | None = None


class UpdateNodes(BaseModel):
    model_config = ConfigDict(extra="forbid")

    op: Literal["update_nodes"]
    node_ids: NodeIds
    label: Label | None = None
    kind: NodeKind | None = None
    parent: ElementId | None = None
    fill_color: HexColor | None = None
    stroke_color: HexColor | None = None
    font_color: HexColor | None = None


class PutEdge(BaseModel):
    op: Literal["put_edge"]
    edge: Edge


class UpdateEdges(BaseModel):
    model_config = ConfigDict(extra="forbid")

    op: Literal["update_edges"]
    edge_ids: list[ElementId] = Field(min_length=1, max_length=MAX_EDGES)
    source: ElementId | None = None
    target: ElementId | None = None
    label: Label | None = None
    stroke_color: HexColor | None = None
    font_color: HexColor | None = None
    dashed: bool | None = None
    arrow: Arrow | None = None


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


class SetNodeGeometry(BaseModel):
    model_config = ConfigDict(extra="forbid")

    op: Literal["set_node_geometry"]
    node_id: ElementId
    x: Annotated[int, Field(ge=0, le=_MAX_EXTENT)] | None = None
    y: Annotated[int, Field(ge=0, le=_MAX_EXTENT)] | None = None
    width: Annotated[int, Field(ge=48, le=_MAX_EXTENT)] | None = None
    height: Annotated[int, Field(ge=48, le=_MAX_EXTENT)] | None = None


class MoveNode(BaseModel):
    model_config = ConfigDict(extra="forbid")

    op: Literal["move_node"]
    node_id: ElementId
    relative_to: ElementId
    side: Literal["left", "right", "above", "below"]
    gap: Spacing | None = None


class ArrangeNodes(BaseModel):
    model_config = ConfigDict(extra="forbid")

    op: Literal["arrange_nodes"]
    node_ids: list[ElementId] = Field(min_length=2, max_length=MAX_NODES)
    alignment: Literal[
        "left", "center", "right", "top", "middle", "bottom", "row", "column"
    ] = Field(description="Use row or column for an ordered line with equal gaps.")
    gap: Spacing | None = Field(
        default=None, description="Spacing for row or column only."
    )


class Undo(BaseModel):
    model_config = ConfigDict(extra="forbid")

    op: Literal["undo"]


Placement = SetNodeGeometry | MoveNode | ArrangeNodes
Operation = Annotated[
    PutNode
    | SetNodeColors
    | UpdateNodes
    | PutEdge
    | UpdateEdges
    | Remove
    | Rename
    | SetSpacing
    | Placement
    | Undo,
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


class UndoCursor(BaseModel):
    rank: Annotated[int, Field(ge=0)]
    exchange_id: Annotated[str, StringConstraints(max_length=128)]


class PositionedDiagram(BaseModel):
    diagram: Diagram
    boxes: dict[ElementId, Box]
    spacing: Spacing = Field(default=_GAP, exclude_if=lambda value: value == _GAP)
    undo_cursor: UndoCursor | None = Field(
        default=None, exclude_if=lambda value: value is None
    )


def _leaf_size(node: Node) -> tuple[int, int]:
    if node.kind in _SQUARE_SHAPES:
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


def position(
    diagram: Diagram,
    *,
    spacing: Spacing = _GAP,
    sizes: dict[str, tuple[int, int]] | None = None,
) -> PositionedDiagram:
    children = _children(diagram)
    boxes: dict[str, Box] = {}
    preferred = sizes or {}

    def size(node: Node) -> tuple[int, int]:
        existing = preferred.get(node.id)
        if node.kind != "group":
            return existing or _leaf_size(node)
        width, height = place(node.id)
        return (
            (max(width, existing[0]), max(height, existing[1]))
            if existing
            else (width, height)
        )

    def place(parent: str | None) -> tuple[int, int]:
        nodes = _order(children[parent], diagram.edges)
        columns = min(4, ceil(sqrt(len(nodes)))) or 1
        widths = [0] * columns
        rows: dict[int, int] = {}
        slots = []
        for index, node in enumerate(nodes):
            row, column = divmod(index, columns)
            if row % 2:
                column = columns - 1 - column
            width, height = size(node)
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


def _update_elements[T: BaseModel](
    elements: dict[str, T], ids: list[str], changes: dict[str, Any]
) -> None:
    if not changes:
        raise DiagramError("Specify the properties to change.")
    for element_id in ids:
        if (element := elements.get(element_id)) is None:
            raise DiagramError(
                f"Unknown element {element_id}. Inspect the current revision."
            )
        elements[element_id] = type(element).model_validate(
            {**element.model_dump(), **changes}
        )


def patch(
    current: PositionedDiagram, operations: Operations, *, relayout: bool = False
) -> PositionedDiagram:
    nodes = {node.id: node for node in current.diagram.nodes}
    edges = {edge.id: edge for edge in current.diagram.edges}
    title = current.diagram.title
    spacing = current.spacing
    placement: list[Placement] = []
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
                _update_elements(nodes, node_ids, colors)
            case UpdateNodes(node_ids=node_ids):
                _update_elements(
                    nodes,
                    node_ids,
                    operation.model_dump(
                        exclude={"op", "node_ids"}, exclude_unset=True
                    ),
                )
            case PutEdge(edge=edge):
                if before := edges.get(edge.id):
                    edge = edge.model_copy(
                        update={
                            field: getattr(before, field)
                            for field in _EDGE_STYLE_FIELDS - edge.model_fields_set
                        }
                    )
                edges[edge.id] = edge
            case UpdateEdges(edge_ids=edge_ids):
                _update_elements(
                    edges,
                    edge_ids,
                    operation.model_dump(
                        exclude={"op", "edge_ids"}, exclude_unset=True
                    ),
                )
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
            case SetNodeGeometry() | MoveNode() | ArrangeNodes():
                placement.append(operation)
            case Undo():
                raise DiagramError("Undo must be the only operation in its edit.")
    diagram = Diagram(
        title=title, nodes=list(nodes.values()), edges=list(edges.values())
    )
    needs_reflow = relayout or spacing != current.spacing
    if not needs_reflow and (
        diagram == current.diagram
        or all(isinstance(operation, SetNodeColors) for operation in operations)
    ):
        return _place_nodes(
            PositionedDiagram(diagram=diagram, boxes=current.boxes, spacing=spacing),
            placement,
        )

    previous = {node.id: node for node in current.diagram.nodes}
    sizes: dict[str, tuple[int, int]] = {}
    for node in diagram.nodes:
        before = previous.get(node.id)
        if before is None:
            continue
        if (before.kind == "group") != (node.kind == "group") or (
            before.kind in _SQUARE_SHAPES
        ) != (node.kind in _SQUARE_SHAPES):
            continue
        box = current.boxes[node.id]
        width, height = box.width, box.height
        if before.label != node.label and node.kind != "group":
            height = max(height, _label_height(node.label, width))
            if node.kind in _SQUARE_SHAPES:
                width = height
        sizes[node.id] = width, height
    if needs_reflow:
        return _place_nodes(position(diagram, spacing=spacing, sizes=sizes), placement)

    children = _children(diagram)
    boxes = {
        node.id: current.boxes[node.id]
        for node in diagram.nodes
        if node.id in sizes and node.parent == previous[node.id].parent
    }

    def place_changed(parent: str | None) -> None:
        nodes = children[parent]
        occupied: list[Box] = []
        for node in nodes:
            if node.kind == "group":
                place_changed(node.id)
                width, height = _minimum_group_size(children[node.id], boxes)
                previous_width, previous_height = sizes.get(node.id, (0, 0))
                sizes[node.id] = (
                    max(width, previous_width),
                    max(height, previous_height),
                )
            elif node.id not in sizes:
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
            if not placement and max(grown.right, grown.bottom) > _MAX_EXTENT:
                raise DiagramError("The edit exceeds the supported drawing area.")
            if not placement and any(_overlaps(grown, other) for other in occupied):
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
    return _place_nodes(
        PositionedDiagram(diagram=diagram, boxes=boxes, spacing=spacing), placement
    )


def _minimum_group_size(nodes: list[Node], boxes: dict[str, Box]) -> tuple[int, int]:
    return (
        max(224, max((boxes[node.id].right for node in nodes), default=0) + _MARGIN),
        max(108, max((boxes[node.id].bottom for node in nodes), default=0) + _MARGIN),
    )


def _overlaps(a: Box, b: Box) -> bool:
    return a.x < b.right and b.x < a.right and a.y < b.bottom and b.y < a.bottom


def _label_height(label: str, width: int) -> int:
    columns = max(1, (width - 16) // 7)
    lines = sum(max(1, ceil(len(line) / columns)) for line in label.split("\n"))
    return max(48, 24 + 16 * lines)


def _move_box(
    box: Box, anchor: Box, side: str, gap: int, occupied: list[Box], *, top: int
) -> Box:
    horizontal = side in {"left", "right"}
    forward = side in {"right", "below"}
    axis = "x" if horizontal else "y"
    x = max(0, anchor.x + (anchor.width - box.width) // 2)
    y = max(top, anchor.y + (anchor.height - box.height) // 2)
    if horizontal:
        x = anchor.right + gap if forward else anchor.x - box.width - gap
    else:
        y = anchor.bottom + gap if forward else anchor.y - box.height - gap
    candidate = box.model_copy(update={"x": x, "y": y})
    for _ in range(len(occupied) + 1):
        hits = [other for other in occupied if _overlaps(candidate, other)]
        if not hits:
            return candidate
        if horizontal:
            position = (
                max(other.right for other in hits) + gap
                if forward
                else min(other.x for other in hits) - box.width - gap
            )
        else:
            position = (
                max(other.bottom for other in hits) + gap
                if forward
                else min(other.y for other in hits) - box.height - gap
            )
        candidate = candidate.model_copy(update={axis: position})
    raise DiagramError("There is no room on the requested side.")


def _arrange_boxes(boxes: list[Box], alignment: str, gap: int) -> list[Box]:
    left = min(box.x for box in boxes)
    top = min(box.y for box in boxes)
    right = max(box.right for box in boxes)
    bottom = max(box.bottom for box in boxes)
    result: list[Box] = []
    for box in boxes:
        match alignment:
            case "left":
                update = {"x": left}
            case "center":
                update = {"x": (left + right - box.width) // 2}
            case "right":
                update = {"x": right - box.width}
            case "top":
                update = {"y": top}
            case "middle":
                update = {"y": (top + bottom - box.height) // 2}
            case "bottom":
                update = {"y": bottom - box.height}
            case "row":
                update = {"x": left, "y": top}
                left += box.width + gap
            case "column":
                update = {"x": left, "y": top}
                top += box.height + gap
            case _:
                raise DiagramError("Choose a supported alignment.")
        result.append(box.model_copy(update=update))
    return result


def _place_nodes(
    positioned: PositionedDiagram, operations: list[Placement]
) -> PositionedDiagram:
    if not operations:
        return positioned
    nodes = {node.id: node for node in positioned.diagram.nodes}
    children = _children(positioned.diagram)
    boxes = dict(positioned.boxes)
    sized: dict[str, set[str]] = defaultdict(set)

    def siblings(ids: list[str]) -> str | None:
        if any(node_id not in nodes for node_id in ids):
            raise DiagramError(
                "A placement target is missing. Inspect the current revision."
            )
        parents = {nodes[node_id].parent for node_id in ids}
        if len(set(ids)) != len(ids) or len(parents) != 1:
            raise DiagramError(
                "Choose different blocks in the same group for this placement."
            )
        return parents.pop()

    def grow_ancestors(parent: str | None) -> None:
        while parent is not None:
            box = boxes[parent]
            width, height = _minimum_group_size(children[parent], boxes)
            boxes[parent] = box.model_copy(
                update={
                    "width": box.width
                    if "width" in sized[parent]
                    else max(box.width, width),
                    "height": box.height
                    if "height" in sized[parent]
                    else max(box.height, height),
                }
            )
            parent = nodes[parent].parent

    for operation in operations:
        match operation:
            case SetNodeGeometry(node_id=node_id):
                parent = siblings([node_id])
                fields = operation.model_dump(
                    exclude={"op", "node_id"}, exclude_none=True
                )
                if not fields:
                    raise DiagramError("Specify a position or a block size.")
                if nodes[node_id].kind in _SQUARE_SHAPES and (
                    "width" in fields or "height" in fields
                ):
                    side = fields.get("width", fields.get("height"))
                    if fields.get("height", side) != side:
                        raise DiagramError(
                            "Choose equal width and height for circles and squares."
                        )
                    fields.update(width=side, height=side)
                boxes[node_id] = boxes[node_id].model_copy(update=fields)
                sized[node_id].update(fields.keys() & {"width", "height"})
                grow_ancestors(parent)
            case MoveNode(node_id=node_id, relative_to=anchor_id, side=side, gap=gap):
                parent = siblings([node_id, anchor_id])
                boxes[node_id] = _move_box(
                    boxes[node_id],
                    boxes[anchor_id],
                    side,
                    gap or positioned.spacing,
                    [
                        boxes[other.id]
                        for other in children[parent]
                        if other.id != node_id
                    ],
                    top=_HEADER if parent else 0,
                )
                grow_ancestors(parent)
            case ArrangeNodes(node_ids=ids, alignment=alignment, gap=gap):
                parent = siblings(ids)
                aligned = _arrange_boxes(
                    [boxes[node_id] for node_id in ids],
                    alignment,
                    gap or positioned.spacing,
                )
                boxes.update(zip(ids, aligned, strict=True))
                grow_ancestors(parent)

    def fit(parent: str | None) -> None:
        occupied: list[Box] = []
        for node in children[parent]:
            box = boxes[node.id]
            if node.kind == "group":
                fit(node.id)
                width, height = _minimum_group_size(children[node.id], boxes)
                required = {"width": width, "height": height}
                if any(
                    getattr(box, field) < required[field] for field in sized[node.id]
                ):
                    raise DiagramError(
                        f"Group {node.id} needs more room for its blocks."
                    )
                box = box.model_copy(
                    update={
                        "width": max(box.width, width),
                        "height": max(box.height, height),
                    }
                )
                boxes[node.id] = box
            elif sized[node.id] and box.height < _label_height(node.label, box.width):
                raise DiagramError(f"Block {node.id} needs more room for its label.")
            if (
                box.x < 0
                or box.y < (_HEADER if parent else 0)
                or max(box.right, box.bottom) > _MAX_EXTENT
            ):
                raise DiagramError(
                    f"Block {node.id} is outside the available drawing area."
                )
            if any(_overlaps(box, other) for other in occupied):
                raise DiagramError(
                    f"Placement near {node.id} overlaps another block. Try a row, column, or different position."
                )
            occupied.append(box)

    fit(None)
    return positioned.model_copy(update={"boxes": boxes})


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
        start_arrow = "startArrow=block;" if edge.arrow in {"backward", "both"} else ""
        end_arrow = "block" if edge.arrow in {"forward", "both"} else "none"
        dash = "dashed=1;" if edge.dashed else ""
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
                "style": (
                    f"edgeStyle={style};{ports}rounded=1;html=0;"
                    f"{start_arrow}endArrow={end_arrow};{dash}"
                    f"strokeColor={edge.stroke_color or '#526884'};"
                    f"fontColor={edge.font_color or '#14263a'};labelBackgroundColor=#ffffff;"
                ),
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
