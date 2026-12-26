import {
  type ExpressionSpecification,
  type GeoJSONSource,
  type LngLatBoundsLike,
  Map as MLMap,
  Marker,
  NavigationControl,
  setWorkerUrl,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { FAILED, NEAR, PASSED } from "./filter";

setWorkerUrl(workerUrl);

export interface Parcels {
  type: "FeatureCollection";
  features: { type: "Feature"; id: number; properties: object; geometry: { type: string; coordinates: unknown } }[];
}

const COUNTY: LngLatBoundsLike = [[-117.6, 32.53], [-116.08, 33.51]];
const PAN_LIMIT: LngLatBoundsLike = [[-121.5, 28.5], [-112.2, 37.5]];
const RELIEF = "https://basemap.nationalmap.gov/arcgis/rest/services/USGSShadedReliefOnly/MapServer/tile/{z}/{y}/{x}";
const TOWNS: [string, number, number][] = [
  ["San Diego", -117.161, 32.716],
  ["Oceanside", -117.38, 33.196],
  ["Escondido", -117.086, 33.119],
  ["Ramona", -116.868, 33.042],
  ["Julian", -116.602, 33.079],
  ["Borrego Springs", -116.375, 33.256],
  ["Alpine", -116.766, 32.835],
  ["Campo", -116.469, 32.607],
];

const css = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const calm = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Pick a paint value from the parcel's status. */
const byStatus = <T extends string | number>(passed: T, near: T, failed: T, small: T): ExpressionSpecification => [
  "match", ["coalesce", ["feature-state", "s"], 0], PASSED, passed, NEAR, near, FAILED, failed, small,
];

export class ParcelMap {
  private map: MLMap;
  private shown: Uint8Array;
  private moved = false;
  private selected: number | null = null;

  constructor(container: HTMLElement, private parcels: Parcels, onPick: (id: number | null) => void, onReady: () => void) {
    this.shown = new Uint8Array(parcels.features.length);
    this.map = new MLMap({
      container,
      bounds: COUNTY,
      fitBoundsOptions: { padding: 20 },
      maxBounds: PAN_LIMIT,
      minZoom: 6.5,
      maxZoom: 16,
      dragRotate: false,
      pitchWithRotate: false,
      attributionControl: { compact: true },
      style: {
        version: 8,
        sources: {
          county: { type: "geojson", data: new URL("data/county.json", location.href).href, attribution: "Boundary: U.S. Census Bureau" },
          // The USGS service has no level 9 tiles here, so one source stops at 8 and the next starts at 10.
          reliefFar: { type: "raster", tiles: [RELIEF], tileSize: 256, maxzoom: 8, attribution: "Relief: USGS The National Map" },
          reliefNear: { type: "raster", tiles: [RELIEF], tileSize: 256, minzoom: 10, maxzoom: 13, attribution: "Relief: USGS The National Map" },
        },
        layers: [
          { id: "bg", type: "background", paint: { "background-color": css("--ground") } },
          { id: "land", type: "fill", source: "county", paint: { "fill-color": css("--paper") } },
          { id: "relief-far", type: "raster", source: "reliefFar", maxzoom: 8.5, paint: { "raster-opacity": 0.38, "raster-saturation": -1 } },
          { id: "relief-near", type: "raster", source: "reliefNear", minzoom: 8.5, paint: { "raster-opacity": 0.38, "raster-saturation": -1 } },
          { id: "county-line", type: "line", source: "county", paint: { "line-color": css("--faint"), "line-width": 1.2 } },
        ],
      },
    });
    // Keep the county in frame if the window changes size before anyone moves the map.
    this.map.on("resize", () => { if (!this.moved) this.map.fitBounds(COUNTY, { padding: 20, animate: false }); });
    this.map.on("movestart", (e) => { if (e.originalEvent) this.moved = true; });
    this.map.touchZoomRotate.disableRotation();
    this.map.addControl(new NavigationControl({ showCompass: false }), "top-right");
    if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__map = this.map;

    // style.load, not load: load also waits for the relief tiles, which come from another server.
    this.map.once("style.load", () => {
      this.addParcels();
      onReady();
    });
    // On a narrow map the open credits box covers the bottom edge, so fold it to its button once drawn.
    this.map.once("idle", () => {
      if (container.clientWidth < 600) container.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
    });
    this.map.on("click", (e) => {
      const hits = this.map.queryRenderedFeatures(e.point, { layers: ["fill"] })
        .map((f) => f.id as number)
        .filter((id) => this.shown[id] !== 0);
      // Parcels rarely overlap; when they do, prefer one that passes.
      onPick(hits.sort((a, b) => this.shown[b] - this.shown[a])[0] ?? null);
    });
    this.map.on("mousemove", "fill", (e) => {
      const live = e.features?.some((f) => this.shown[f.id as number] !== 0);
      this.map.getCanvas().style.cursor = live ? "pointer" : "";
    });
    this.map.on("mouseleave", "fill", () => (this.map.getCanvas().style.cursor = ""));
  }

  private addParcels(): void {
    const pass = css("--pass");
    const near = css("--near");
    const line = css("--faint");
    this.map.addSource("parcels", {
      type: "geojson",
      data: this.parcels as unknown as Parameters<GeoJSONSource["setData"]>[0],
      tolerance: 0.2,
      attribution: "Parcels: SanGIS",
    });
    this.map.addLayer({
      id: "fill", type: "fill", source: "parcels",
      paint: {
        "fill-color": byStatus(pass, near, line, line), "fill-antialias": false,
        // Lighter up close, so the terrain and parcel edges show through.
        "fill-opacity": ["interpolate", ["linear"], ["zoom"], 9, byStatus(0.9, 0.6, 0.07, 0), 13, byStatus(0.45, 0.3, 0.05, 0)],
      },
    });
    this.map.addLayer({
      id: "line", type: "line", source: "parcels",
      paint: {
        "line-color": byStatus(pass, near, line, line),
        "line-opacity": byStatus(1, 0.7, 0.45, 0),
        // Passing parcels get a heavier edge when zoomed out, where 20 acres is only a pixel or two.
        "line-width": ["interpolate", ["linear"], ["zoom"], 8, byStatus(1.6, 0.4, 0.3, 0), 13, byStatus(1.2, 0.8, 0.8, 0)],
      },
    });
    this.map.addLayer({
      id: "selected", type: "line", source: "parcels",
      paint: {
        "line-color": css("--ink"),
        "line-width": ["case", ["boolean", ["feature-state", "sel"], false], 3, 0],
      },
    });
    for (const [name, lng, lat] of TOWNS) {
      const el = document.createElement("span");
      el.className = "town";
      el.textContent = name;
      new Marker({ element: el }).setLngLat([lng, lat]).addTo(this.map);
    }
  }

  /** Recolor only the parcels whose status changed. */
  show(status: Uint8Array): void {
    for (let i = 0; i < status.length; i++) {
      if (status[i] !== this.shown[i]) this.map.setFeatureState({ source: "parcels", id: i }, { s: status[i] });
    }
    this.shown = status;
  }

  select(id: number | null): void {
    if (this.selected !== null) this.map.setFeatureState({ source: "parcels", id: this.selected }, { sel: false });
    if (id !== null) this.map.setFeatureState({ source: "parcels", id }, { sel: true });
    this.selected = id;
  }

  zoomTo(id: number): void {
    this.moved = true;
    let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
    const walk = (c: unknown[]): void => {
      if (typeof c[0] === "number") {
        const [x, y] = c as [number, number];
        w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y);
      } else c.forEach((d) => walk(d as unknown[]));
    };
    walk(this.parcels.features[id].geometry.coordinates as unknown[]);
    this.map.fitBounds([[w, s], [e, n]], { padding: 90, maxZoom: 13.5, animate: !calm() });
  }
}
