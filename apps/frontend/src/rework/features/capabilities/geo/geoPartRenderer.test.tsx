// Copyright Thales 2026
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

// @vitest-environment happy-dom

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CRS } from "leaflet";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { GeoPartRenderer } from "./GeoPartRenderer";

const leaflet = vi.hoisted(() => {
  const map = {
    fitBounds: vi.fn(),
    setView: vi.fn(),
    on: vi.fn(),
    getZoom: vi.fn(() => 9),
    getCenter: vi.fn(() => ({ lat: 43.12, lng: 5.93 })),
    getBounds: vi.fn(() => ({
      pad: vi.fn().mockReturnThis(),
      getWest: () => 5.7,
      getSouth: () => 42.9,
      getEast: () => 6.2,
      getNorth: () => 43.3,
      contains: () => true,
    })),
    createPane: vi.fn(() => ({ style: {} })),
    remove: vi.fn(),
    attributionControl: { addAttribution: vi.fn() },
  };
  const bounds = { isValid: () => true, getSouth: () => 43, getNorth: () => 49, pad: vi.fn().mockReturnThis() };
  const layer = {
    addTo: vi.fn().mockReturnThis(),
    addData: vi.fn().mockReturnThis(),
    clearLayers: vi.fn().mockReturnThis(),
    setStyle: vi.fn().mockReturnThis(),
    getBounds: vi.fn(() => bounds),
  };
  return {
    map,
    layer,
    createMap: vi.fn(() => map),
    tileLayer: vi.fn(() => ({ addTo: vi.fn() })),
    imageOverlay: vi.fn(() => ({ addTo: vi.fn() })),
    geoJSON: vi.fn((_geojson?: unknown, _options?: unknown) => layer),
    circleMarker: vi.fn(),
    marker: vi.fn(),
    divIcon: vi.fn(),
    canvas: vi.fn(() => ({})),
  };
});

vi.mock("leaflet", async (importOriginal) => {
  const { CRS, latLng } = await importOriginal<typeof import("leaflet")>();
  return {
    map: leaflet.createMap,
    tileLayer: leaflet.tileLayer,
    imageOverlay: leaflet.imageOverlay,
    geoJSON: leaflet.geoJSON,
    circleMarker: leaflet.circleMarker,
    marker: leaflet.marker,
    divIcon: leaflet.divIcon,
    canvas: leaflet.canvas,
    latLng,
    CRS,
  };
});
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

// The basemap is fetched from its asset URL: serve the real files from disk.
async function serveBasemap(url: string | URL | Request) {
  const name = String(url).split("/").pop()!;
  return new Response(await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), "offlineBasemap", name)));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn(serveBasemap));
  document.documentElement.dataset.theme = "light";
});

it("updates an open map when the theme changes without replacing its view", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const GeoRenderer = GeoPartRenderer;
  const geojson = {
    type: "FeatureCollection",
    features: [
      { type: "Feature", geometry: { type: "Point", coordinates: [5.93, 43.12] }, properties: { name: "Toulon" } },
    ],
  };
  const tokens = document.documentElement.style;
  tokens.setProperty("--geo-land", "#e8eadb");
  tokens.setProperty("--geo-road", "#b88c65");
  tokens.setProperty("--primary", "#6366f1");

  await act(async () => root.render(<GeoRenderer part={{ type: "geo", geojson }} />));
  await vi.waitFor(() => expect(leaflet.createMap).toHaveBeenCalledOnce());
  const worldOptions = leaflet.geoJSON.mock.calls[1]?.[1] as { style: { fillColor: string } };
  expect(worldOptions.style.fillColor).toBe("#e8eadb");

  await act(async () => {
    tokens.setProperty("--geo-land", "#303b39");
    tokens.setProperty("--geo-road", "#b79a75");
    tokens.setProperty("--primary", "#c8bfff");
    document.documentElement.dataset.theme = "dark";
  });

  await vi.waitFor(() => expect(leaflet.layer.setStyle).toHaveBeenCalled());
  expect(leaflet.layer.setStyle).toHaveBeenCalledWith(expect.objectContaining({ fillColor: "#303b39" }));
  expect(leaflet.layer.setStyle).toHaveBeenCalledWith(expect.objectContaining({ color: "#b79a75" }));
  const featureStyle = leaflet.layer.setStyle.mock.lastCall?.[0] as (feature: { properties: object }) => {
    color: string;
  };
  expect(featureStyle({ properties: {} }).color).toBe("#c8bfff");
  expect(leaflet.createMap).toHaveBeenCalledOnce();
  expect(leaflet.map.remove).not.toHaveBeenCalled();
  expect(leaflet.map.fitBounds).toHaveBeenCalledTimes(1);

  leaflet.layer.setStyle.mockClear();
  await act(async () => {
    tokens.setProperty("--primary", "#a6b8ff");
    document.documentElement.dataset.uiTheme = "cloud";
  });
  await vi.waitFor(() => expect(leaflet.layer.setStyle).toHaveBeenCalled());
  const updatedFeatureStyle = leaflet.layer.setStyle.mock.lastCall?.[0] as (feature: { properties: object }) => {
    color: string;
  };
  expect(updatedFeatureStyle({ properties: {} }).color).toBe("#a6b8ff");

  await act(async () => root.unmount());
  tokens.removeProperty("--geo-land");
  tokens.removeProperty("--geo-road");
  tokens.removeProperty("--primary");
  delete document.documentElement.dataset.uiTheme;
});

it("mounts a geo part as a Leaflet map and removes it on unmount", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const GeoRenderer = GeoPartRenderer;
  const geojson = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: [2.3522, 48.8566] },
        properties: { name: "Paris", description: "Capital of France" },
      },
    ],
  };

  await act(async () => {
    root.render(<GeoRenderer part={{ type: "geo", geojson, popup_property: "description" }} />);
  });

  await vi.waitFor(() => expect(leaflet.createMap).toHaveBeenCalledOnce());
  expect(leaflet.geoJSON).toHaveBeenCalledTimes(7);
  const world = leaflet.geoJSON.mock.calls[1]?.[0] as { features: unknown[] };
  expect(world.features).toHaveLength(258);
  expect(leaflet.tileLayer).not.toHaveBeenCalled();
  const roadsInView = leaflet.layer.addData.mock.calls[0]?.[0] as { features: unknown[] };
  expect(roadsInView.features.length).toBeGreaterThan(0);
  expect(roadsInView.features.length).toBeLessThan(100);
  expect(leaflet.imageOverlay).toHaveBeenCalledWith(
    expect.stringMatching(/offlineRelief\.webp$/),
    [
      [-85.05112878, -180],
      [85.05112878, 180],
    ],
    expect.objectContaining({ interactive: false }),
  );
  expect(leaflet.createMap).toHaveBeenCalledWith(
    expect.any(HTMLElement),
    expect.objectContaining({
      crs: CRS.EPSG3857,
      preferCanvas: true,
      scrollWheelZoom: true,
      zoomAnimation: false,
    }),
  );
  expect(leaflet.canvas).toHaveBeenCalledWith({ pane: "geoUserPoints" });
  expect(leaflet.map.attributionControl.addAttribution).toHaveBeenCalledWith(expect.stringContaining("Natural Earth"));
  expect(leaflet.geoJSON).toHaveBeenCalledWith(geojson, expect.any(Object));
  const cityOptions = leaflet.geoJSON.mock.calls[5]?.[1] as {
    pointToLayer: (feature: { properties: { name: string } }, latlng: [number, number]) => unknown;
  };
  cityOptions.pointToLayer({ properties: { name: "<img>" } }, [43.12, 5.93]);
  expect(leaflet.marker).toHaveBeenCalledWith(
    [43.12, 5.93],
    expect.objectContaining({ interactive: false, keyboard: false }),
  );
  expect(leaflet.divIcon.mock.calls[leaflet.divIcon.mock.calls.length - 1]?.[0]?.html).toContain("&lt;img&gt;");
  expect(leaflet.map.fitBounds).toHaveBeenCalledWith(leaflet.layer.getBounds(), {
    padding: [24, 24],
    maxZoom: 13,
  });
  expect(host.textContent).not.toContain("FeatureCollection");
  expect(host.querySelector("ol > li")?.firstChild?.textContent).toBe("Paris");
  expect(host.querySelector("ol li ul li")?.textContent).toBe("Capital of France");
  expect(host.querySelector("details summary")?.textContent).toBe("chatbot.uiParts.geoLocations");
  expect(host.querySelector("details")?.open).toBe(false);
  expect(host.textContent).not.toContain("feature");
  expect(host.querySelector("[aria-busy]")?.getAttribute("aria-busy")).toBe("false");
  const [, options] = leaflet.geoJSON.mock.calls[6] as unknown as [
    unknown,
    {
      onEachFeature: (
        feature: {
          geometry: { type: "Point"; coordinates: number[] };
          properties: { name: string; description?: string };
        },
        layer: {
          bindPopup: (content: HTMLElement) => void;
          bindTooltip: (content: HTMLElement, options: unknown) => void;
          on: (event: string, handler: () => void) => void;
          setTooltipContent: (content: HTMLElement | string) => void;
        },
      ) => void;
    },
  ];
  const bindPopup = vi.fn();
  const bindTooltip = vi.fn();
  const on = vi.fn();
  const setTooltipContent = vi.fn();
  options.onEachFeature(
    {
      geometry: { type: "Point", coordinates: [1, 1] },
      properties: { name: "<img src=x onerror=alert(1)>", description: "<script>alert(1)</script>" },
    },
    { bindPopup, bindTooltip, on, setTooltipContent },
  );
  expect(bindPopup.mock.calls[0][0].textContent).toBe("<img src=x onerror=alert(1)><script>alert(1)</script>");
  expect(bindPopup.mock.calls[0][0].innerHTML).toContain("&lt;img");
  expect(bindPopup.mock.calls[0][0].innerHTML).toContain("&lt;script&gt;");
  expect(bindTooltip).toHaveBeenCalledWith(
    expect.any(HTMLElement),
    expect.objectContaining({ permanent: true, interactive: false }),
  );
  expect(bindTooltip.mock.calls[0][0].textContent).toBe("<img src=x onerror=alert(1)>");
  expect(bindTooltip.mock.calls[0][0].innerHTML).toContain("&lt;img");
  const hover = on.mock.calls.find(([event]) => event === "mouseover")?.[1];
  hover();
  expect(setTooltipContent.mock.calls[0][0].textContent).toContain("<script>alert(1)</script>");
  expect(setTooltipContent.mock.calls[0][0].innerHTML).toContain("&lt;script&gt;");
  const unhover = on.mock.calls.find(([event]) => event === "mouseout")?.[1];
  unhover();
  expect(setTooltipContent.mock.calls[1][0].textContent).toBe("<img src=x onerror=alert(1)>");
  expect(setTooltipContent.mock.calls[1][0].innerHTML).toContain("&lt;img");

  const secondPopup = vi.fn();
  const secondTooltip = vi.fn();
  const secondOn = vi.fn();
  const secondSetTooltipContent = vi.fn();
  const longDescription = "A".repeat(300);
  options.onEachFeature(
    {
      geometry: { type: "Point", coordinates: [2.3522, 48.8566] },
      properties: { name: "Toulon", description: longDescription },
    },
    { bindPopup: secondPopup, bindTooltip: secondTooltip, on: secondOn, setTooltipContent: secondSetTooltipContent },
  );
  expect(secondPopup.mock.calls[0][0].textContent).toContain(longDescription);
  expect(secondTooltip).toHaveBeenCalledOnce();
  expect(secondTooltip.mock.calls[0][0].textContent).toBe("Toulon");
  const secondHover = secondOn.mock.calls.find(([event]) => event === "mouseover")?.[1];
  secondHover();
  expect(secondSetTooltipContent.mock.calls[0][0].textContent.length).toBeLessThan(150);

  const plainLayer = {
    bindPopup: vi.fn(),
    bindTooltip: vi.fn(),
    on: vi.fn(),
    setTooltipContent: vi.fn(),
  };
  options.onEachFeature(
    { geometry: { type: "Point", coordinates: [5.928, 43.1242] }, properties: { name: "Toulon" } },
    plainLayer,
  );
  expect(plainLayer.bindTooltip.mock.calls[0][0].textContent).toBe("Toulon");
  plainLayer.on.mock.calls.find(([event]) => event === "mouseover")?.[1]();
  expect(plainLayer.setTooltipContent.mock.calls[0][0].textContent).toBe("Toulonlat: 43.1242°, lon 5.9280°");
  plainLayer.on.mock.calls.find(([event]) => event === "mouseout")?.[1]();
  expect(plainLayer.setTooltipContent.mock.calls[1][0].textContent).toBe("Toulon");

  const duplicateTooltip = vi.fn();
  options.onEachFeature(
    {
      geometry: { type: "Point", coordinates: [2.3522, 48.8566] },
      properties: { name: "Also Toulon", description: "Same location" },
    },
    { bindPopup: vi.fn(), bindTooltip: duplicateTooltip, on: vi.fn(), setTooltipContent: vi.fn() },
  );
  expect(duplicateTooltip).not.toHaveBeenCalled();

  await act(async () => root.unmount());
  expect(leaflet.map.remove).toHaveBeenCalledOnce();
  host.remove();
});

it("uses an unclipped projection for polar locations", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const GeoRenderer = GeoPartRenderer;
  const geojson = {
    type: "FeatureCollection",
    features: [
      { type: "Feature", geometry: { type: "Point", coordinates: [0, 86] }, properties: { name: "North 86" } },
      { type: "Feature", geometry: { type: "Point", coordinates: [0, 89] }, properties: { name: "North 89" } },
    ],
  };
  leaflet.layer.getBounds.mockReturnValueOnce({
    isValid: () => true,
    getSouth: () => 86,
    getNorth: () => 89,
    pad: vi.fn().mockReturnThis(),
  });

  await act(async () => root.render(<GeoRenderer part={{ type: "geo", geojson }} />));

  expect(leaflet.createMap).toHaveBeenCalledWith(
    expect.any(HTMLElement),
    expect.objectContaining({ crs: CRS.EPSG4326 }),
  );
  expect(leaflet.imageOverlay).not.toHaveBeenCalled();
  expect(host.querySelectorAll("ol > li")).toHaveLength(2);

  await act(async () => root.unmount());
});

it("keeps a valid five-point zone from crossing in the map projection", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const GeoRenderer = GeoPartRenderer;
  const geojson = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [9, 13],
              [16, 31],
              [-6, 65],
              [-16, 64],
              [-30, 80],
              [9, 13],
            ],
          ],
        },
      },
    ],
  };
  await act(async () => root.render(<GeoRenderer part={{ type: "geo", geojson }} />));

  expect(leaflet.createMap).toHaveBeenCalledWith(
    expect.any(HTMLElement),
    expect.objectContaining({ crs: CRS.EPSG4326 }),
  );
  expect(leaflet.geoJSON).toHaveBeenCalledWith(geojson, expect.any(Object));

  await act(async () => root.unmount());
});

it("enlarges the map in Fred's dialog and restores the current view", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const GeoRenderer = GeoPartRenderer;
  const geojson = {
    type: "FeatureCollection",
    features: [
      { type: "Feature", geometry: { type: "Point", coordinates: [5.93, 43.12] }, properties: { name: "Toulon" } },
    ],
  };

  await act(async () => root.render(<GeoRenderer part={{ type: "geo", geojson }} />));
  const enlarge = host.querySelector<HTMLButtonElement>('button[aria-label="chatbot.uiParts.geoEnlarge"]');
  expect(enlarge).not.toBeNull();
  await act(async () => enlarge?.click());

  const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]');
  const titleId = dialog?.getAttribute("aria-labelledby");
  expect(document.getElementById(titleId ?? "")?.textContent).toBe("chatbot.uiParts.geoAria");
  expect(dialog?.querySelector('[aria-label="chatbot.uiParts.geoAria"]')).not.toBeNull();
  expect(dialog?.textContent).toContain("Toulon");
  expect(leaflet.createMap).toHaveBeenCalledTimes(2);
  expect(leaflet.map.setView).toHaveBeenCalledWith(leaflet.map.getCenter(), 9);
  expect(leaflet.map.remove).toHaveBeenCalledTimes(1);

  const close = [...(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (button) => button.textContent === "chatbot.uiParts.geoClose",
  );
  close?.focus();
  const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  await act(async () => window.dispatchEvent(tab));
  expect(tab.defaultPrevented).toBe(true);
  expect(dialog?.contains(document.activeElement)).toBe(true);
  await act(async () => close?.click());
  expect(document.querySelector('[role="dialog"][aria-modal="true"]')).toBeNull();
  expect(leaflet.createMap).toHaveBeenCalledTimes(3);
  expect(leaflet.map.remove).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(enlarge);

  await act(async () => root.unmount());
  host.remove();
});

it("passes a requested zone to Leaflet while keeping point labels and locations", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const GeoRenderer = GeoPartRenderer;
  const points = [
    { type: "Feature", geometry: { type: "Point", coordinates: [5.928, 43.1242] }, properties: { name: "Toulon" } },
    { type: "Feature", geometry: { type: "Point", coordinates: [5.95, 43.08] }, properties: { name: "At sea" } },
    { type: "Feature", geometry: { type: "Point", coordinates: [6.132, 43.119] }, properties: { name: "Hyères" } },
  ];
  const polygon = {
    type: "Feature",
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [5.928, 43.1242],
          [5.95, 43.08],
          [6.132, 43.119],
          [5.928, 43.1242],
        ],
      ],
    },
    properties: { name: "Zone", fillOpacity: 0.15 },
  };
  const geojson = { type: "FeatureCollection", features: [...points, polygon] };

  await act(async () => root.render(<GeoRenderer part={{ type: "geo", geojson }} />));

  expect(leaflet.createMap).toHaveBeenCalledWith(
    expect.any(HTMLElement),
    expect.objectContaining({ crs: CRS.EPSG3857 }),
  );
  const [, options] = leaflet.geoJSON.mock.calls[6] as unknown as [
    unknown,
    {
      pointToLayer: (feature: unknown, latlng: [number, number]) => void;
      style: (feature: { properties: object }) => { fillOpacity: number };
      onEachFeature: (
        feature: (typeof points)[number],
        layer: {
          bindPopup: ReturnType<typeof vi.fn>;
          bindTooltip: ReturnType<typeof vi.fn>;
          on: ReturnType<typeof vi.fn>;
          setTooltipContent: ReturnType<typeof vi.fn>;
        },
      ) => void;
    },
  ];
  expect(leaflet.geoJSON).toHaveBeenCalledWith(geojson, expect.any(Object));
  expect(options.style(polygon)).toMatchObject({ fillOpacity: 0.15 });
  options.pointToLayer(points[0], [43.1242, 5.928]);
  expect(leaflet.circleMarker).toHaveBeenCalledWith([43.1242, 5.928], expect.objectContaining({ radius: 7 }));
  const pointLayer = { bindPopup: vi.fn(), bindTooltip: vi.fn(), on: vi.fn(), setTooltipContent: vi.fn() };
  options.onEachFeature(points[0], pointLayer);
  expect(pointLayer.bindTooltip).toHaveBeenCalled();
  expect([...host.querySelectorAll("ol > li")].map((item) => item.firstChild?.textContent)).toEqual([
    "Toulon",
    "At sea",
    "Hyères",
    "Zone",
  ]);

  await act(async () => root.unmount());
});

it("keeps feature text available if updated GeoJSON cannot be drawn", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const GeoRenderer = GeoPartRenderer;
  leaflet.geoJSON.mockImplementation((data: unknown) => {
    if ((data as { features?: { geometry?: unknown }[] } | undefined)?.features?.some((feature) => !feature.geometry)) {
      throw new Error("Invalid GeoJSON");
    }
    return leaflet.layer;
  });

  await act(async () => {
    root.render(<GeoRenderer part={{ type: "geo", geojson: { type: "FeatureCollection", features: [] } }} />);
  });
  await vi.waitFor(() => expect(host.querySelector("[aria-busy]")?.getAttribute("aria-busy")).toBe("false"));

  await act(async () => {
    root.render(<GeoRenderer part={{ type: "geo", geojson: { type: "FeatureCollection", features: [{}] } }} />);
  });
  await vi.waitFor(() => expect(host.querySelector("[aria-busy]")?.getAttribute("aria-busy")).toBe("false"));
  expect(host.querySelector("[role=status]")?.textContent).toBe("chatbot.uiParts.geoUnavailable");
  expect(host.querySelectorAll("ol li")).toHaveLength(1);
  expect(host.querySelector("details")?.open).toBe(true);

  await act(async () => root.unmount());
});

it("says the basemap could not be loaded, then retries it with the next map", async () => {
  // A fresh module: earlier tests already hold the basemap in its page-load cache.
  vi.resetModules();
  const { GeoPartRenderer: FreshRenderer } = await import("./GeoPartRenderer");
  const host = document.createElement("div");
  const root = createRoot(host);
  const part = {
    type: "geo",
    geojson: {
      type: "FeatureCollection",
      features: [
        { type: "Feature", geometry: { type: "Point", coordinates: [5.93, 43.12] }, properties: { name: "Toulon" } },
      ],
    },
  };
  let failNext = true;
  let release = () => {};
  const unavailable = new Promise<Response>((resolve) => {
    release = () => resolve(new Response(null, { status: 503 }));
  });
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => (failNext ? unavailable : serveBasemap(url))),
  );

  await act(async () => root.render(<FreshRenderer part={part} />));
  expect(host.textContent).toContain("chatbot.uiParts.geoBasemapLoading");
  await act(async () => release());
  await vi.waitFor(() =>
    expect(host.querySelector("[role=status]")?.textContent).toBe("chatbot.uiParts.geoBasemapUnavailable"),
  );
  expect(host.textContent).not.toContain("chatbot.uiParts.geoBasemapLoading");
  expect(host.querySelector("details")?.open).toBe(true);
  expect(host.querySelector("ol li")?.textContent).toBe("Toulon");
  expect(leaflet.createMap).not.toHaveBeenCalled();
  await act(async () => root.unmount());

  failNext = false;
  const retryRoot = createRoot(host);
  await act(async () => retryRoot.render(<FreshRenderer part={part} />));
  await vi.waitFor(() => expect(leaflet.createMap).toHaveBeenCalledOnce());
  expect(host.querySelector("[role=status]")).toBeNull();
  await act(async () => retryRoot.unmount());
});
