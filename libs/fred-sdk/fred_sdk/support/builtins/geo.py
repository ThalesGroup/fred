# Copyright Thales 2026
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Build the native geo tool result without requiring an application tool invoker."""

from __future__ import annotations

from fractions import Fraction
from math import inf

from fred_sdk.contracts.context import (
    GeoPart,
    ToolContentBlock,
    ToolContentKind,
    ToolFailure,
    ToolFailureCode,
    ToolInvocationResult,
)

from .catalog import TOOL_REF_GEO_RENDER_POINTS, GeoRenderPointsToolArgs


def _zone_ring(coordinates: set[tuple[float, float]]) -> list[list[float]] | None:
    """Order the vertices around an interior point, or return None for a line."""
    points = sorted(coordinates)
    if points[0][0] == points[-1][0]:
        return None

    # Exact decimal degrees keep collinearity and equal directions stable.
    exact = [(Fraction(str(lon)), Fraction(str(lat))) for lon, lat in points]
    center_lon = sum((lon for lon, _ in exact), Fraction()) / len(exact)
    center_lat = sum((lat for _, lat in exact), Fraction()) / len(exact)
    if (center_lon, center_lat) in exact:
        # Move within the hull to a longitude strictly between two vertices.
        next_lon, next_lat = next(point for point in exact if point[0] > center_lon)
        center_lon = (center_lon + next_lon) / 2
        center_lat = (center_lat + next_lat) / 2

    def direction(point: tuple[Fraction, Fraction]) -> tuple[int, Fraction | float]:
        """Sort counterclockwise by slope within each half-plane."""
        dx, dy = point[0] - center_lon, point[1] - center_lat
        if dx == 0:
            return (0 if dy > 0 else 1), inf
        return (0 if dx > 0 else 1), dy / dx

    directions = [direction(point) for point in exact]
    if len(set(directions)) < 3:
        return None
    ring = [list(point) for _, point in sorted(zip(directions, points, strict=True))]
    return [*ring, ring[0]]


def render_geo_points(payload: dict[str, object]) -> ToolInvocationResult:
    """Convert point coordinates into the typed GeoPart consumed by chat renderers."""
    args = GeoRenderPointsToolArgs.model_validate(payload)
    title = args.title.strip() or "Map results"
    popup_property = (args.popup_property or "").strip() or None

    features: list[dict[str, object]] = []
    point_labels: list[str] = []
    for point in args.points:
        name = (point.name or "").strip() or None
        if name is not None:
            point_labels.append(name)

        properties = dict(point.properties)
        if name is not None:
            properties["name"] = name

        features.append(
            {
                "type": "Feature",
                "geometry": {
                    "type": "Point",
                    "coordinates": [point.longitude, point.latitude],
                },
                "properties": properties,
            }
        )

    if args.connect_as_zone:
        ring = _zone_ring({(point.longitude, point.latitude) for point in args.points})
        if ring is None:
            return ToolInvocationResult(
                tool_ref=TOOL_REF_GEO_RENDER_POINTS,
                blocks=(
                    ToolContentBlock(
                        kind=ToolContentKind.TEXT,
                        text="A zone requires non-collinear GPS coordinates.",
                    ),
                ),
                failure=ToolFailure(code=ToolFailureCode.invalid_arguments),
            )
        features.append(
            {
                "type": "Feature",
                "geometry": {"type": "Polygon", "coordinates": [ring]},
                "properties": {"name": "Zone", "fillOpacity": 0.15},
            }
        )

    summary = f"{title}: displaying {len(args.points)} point(s) on the map"
    if args.connect_as_zone:
        summary += " with a closed zone"
    if point_labels:
        preview = ", ".join(point_labels[:3])
        if len(point_labels) > 3:
            preview += ", ..."
        summary += f" ({preview})"
    summary += "."
    return ToolInvocationResult(
        tool_ref=TOOL_REF_GEO_RENDER_POINTS,
        blocks=(ToolContentBlock(kind=ToolContentKind.TEXT, text=summary),),
        ui_parts=(
            GeoPart(
                geojson={"type": "FeatureCollection", "features": features},
                popup_property=popup_property,
                fit_bounds=args.fit_bounds,
            ),
        ),
    )
