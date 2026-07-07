/* ————————————————————————————————————————————————————————————————
   Bandwidth — dynamic topo + elevation band viewer
   Elevation: AWS Open Data Terrain Tiles (Terrarium PNG, no key)
   Contours:  maplibre-contour — isolines computed in-browser from
              raw DEM pixels (marching squares), NOT pre-drawn map art
   Band:      MapLibre `color-relief` layer — per-pixel ['elevation']
   ———————————————————————————————————————————————————————————————— */

"use strict";

const FT_PER_M = 3.28084;
const M_PER_FT = 0.3048;
const DEM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
const DEM_ATTR =
  '<a href="https://registry.opendata.aws/terrain-tiles/">Terrain Tiles</a> © Mapzen/AWS, USGS 3DEP, SRTM, GEBCO';
const STREETS_STYLE = "https://tiles.openfreemap.org/styles/bright";
const GLYPHS = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";
const SLIDER_MIN = 0, SLIDER_MAX = 14500;

/* Contour interval schedule, in FEET: zoom → [minor, major].
   Applies at that tile zoom and above, until the next key. */
const THRESHOLDS_FT = {
  0:  [5000, 10000],
  5:  [2000, 10000],
  8:  [1000, 5000],
  9:  [500, 2500],
  10: [200, 1000],
  11: [100, 500],
  12: [50, 250],
  13: [20, 100],
  14: [10, 50],
  15: [5, 25],
};

/* ————— state (URL-persisted) ————— */
const params = new URLSearchParams(location.search);
const state = {
  lo: clampFt(intOr(params.get("lo"), 2000)),
  hi: clampFt(intOr(params.get("hi"), 4000)),
  band: params.get("band") !== "0",
  contours: params.get("contours") !== "0",
  labels: params.get("labels") !== "0",
  hillshade: params.get("hillshade") !== "0",
  streets: params.get("base") !== "topo",
  color: /^#[0-9a-f]{6}$/i.test(params.get("color") || "") ? params.get("color") : "#e5342b",
  alpha: Math.min(90, Math.max(5, intOr(params.get("alpha"), 35))),
};
if (state.lo >= state.hi) state.hi = Math.min(SLIDER_MAX, state.lo + 10);

function intOr(v, d) { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; }
function clampFt(v) { return Math.min(SLIDER_MAX, Math.max(SLIDER_MIN, v)); }

function syncUrl() {
  const p = new URLSearchParams();
  p.set("lo", state.lo); p.set("hi", state.hi);
  if (!state.band) p.set("band", "0");
  if (!state.contours) p.set("contours", "0");
  if (!state.labels) p.set("labels", "0");
  if (!state.hillshade) p.set("hillshade", "0");
  if (!state.streets) p.set("base", "topo");
  if (state.color !== "#e5342b") p.set("color", state.color);
  if (state.alpha !== 35) p.set("alpha", String(state.alpha));
  history.replaceState(null, "", "?" + p.toString() + location.hash);
}

/* ————— DEM protocol (shared cache for contours / hillshade / band) ————— */
const demSource = new mlcontour.DemSource({
  url: DEM_URL,
  encoding: "terrarium",
  maxzoom: 14,          // ~10 m 3DEP over the US; overzoomed w/ bilinear smoothing beyond
  worker: true,
  cacheSize: 150,
  timeoutMs: 10_000,
});
demSource.setupMaplibre(maplibregl);

const contourTilesUrl = demSource.contourProtocolUrl({
  multiplier: FT_PER_M,            // isolines computed in feet
  thresholds: THRESHOLDS_FT,
  contourLayer: "contours",
  elevationKey: "ele",
  levelKey: "level",
  extent: 4096,
  buffer: 1,
});

/* ————— band paint expression (color-relief evaluates meters) ————— */
function hexToRgb(hex) {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}
function bandColorExpression() {
  const [r, g, b] = hexToRgb(state.color);
  const a = state.alpha / 100;
  const lo = state.lo * M_PER_FT;
  const hi = Math.max(state.hi * M_PER_FT, lo + 0.02);
  const on = `rgba(${r},${g},${b},${a})`;
  const off = "rgba(0,0,0,0)";
  // Near-step ramp: transparent below lo, solid band lo→hi, transparent above.
  return ["interpolate", ["linear"], ["elevation"],
    lo - 0.01, off,
    lo, on,
    hi, on,
    hi + 0.01, off,
  ];
}

/* ————— overlay sources + layers, injected into any basemap ————— */
function overlaySources() {
  return {
    dem: {
      type: "raster-dem",
      encoding: "terrarium",
      tiles: [demSource.sharedDemProtocolUrl],
      tileSize: 256,
      maxzoom: 14,
      attribution: DEM_ATTR,
    },
    contours: {
      type: "vector",
      tiles: [contourTilesUrl],
      maxzoom: 16,
    },
  };
}

function overlayLayers() {
  const vis = (on) => ({ visibility: on ? "visible" : "none" });
  return [
    {
      id: "hillshade",
      type: "hillshade",
      source: "dem",
      layout: vis(state.hillshade),
      paint: {
        "hillshade-exaggeration": 0.35,
        "hillshade-shadow-color": "#5a4a3a",
        "hillshade-highlight-color": "#ffffff",
      },
    },
    {
      id: "elev-band",
      type: "color-relief",
      source: "dem",
      layout: vis(state.band),
      paint: { "color-relief-color": bandColorExpression() },
    },
    {
      id: "contour-lines",
      type: "line",
      source: "contours",
      "source-layer": "contours",
      layout: { ...vis(state.contours), "line-join": "round" },
      paint: {
        "line-color": "#7a5230",
        // majors (level ≥ 1) heavier than minors; both thicken slightly with zoom
        "line-width": ["match", ["get", "level"],
          0, ["interpolate", ["linear"], ["zoom"], 5, 0.35, 12, 0.55, 16, 0.9],
          ["interpolate", ["linear"], ["zoom"], 5, 0.9, 12, 1.3, 16, 2.0],
        ],
        "line-opacity": ["match", ["get", "level"],
          0, ["interpolate", ["linear"], ["zoom"], 5, 0.5, 12, 0.65, 16, 0.75],
          ["interpolate", ["linear"], ["zoom"], 5, 0.75, 12, 0.9, 16, 1.0],
        ],
      },
    },
    {
      id: "contour-labels",
      type: "symbol",
      source: "contours",
      "source-layer": "contours",
      filter: [">", ["get", "level"], 0],
      layout: {
        ...vis(state.contours && state.labels),
        "symbol-placement": "line",
        "text-field": ["concat", ["number-format", ["get", "ele"], {}], " ft"],
        "text-font": ["Noto Sans Regular"],
        "text-size": 10,
      },
      paint: {
        "text-color": "#5c3d21",
        "text-halo-color": "rgba(255,255,255,0.85)",
        "text-halo-width": 1.2,
      },
    },
  ];
}

/* Inject overlay into a style: below the basemap's first symbol layer
   so streets-mode place labels stay on top. */
function injectOverlay(style) {
  const next = { ...style };
  next.sources = { ...(next.sources || {}), ...overlaySources() };
  const layers = [...(next.layers || [])];
  let insertAt = layers.findIndex((l) => l.type === "symbol");
  if (insertAt === -1) insertAt = layers.length;
  layers.splice(insertAt, 0, ...overlayLayers());
  next.layers = layers;
  return next;
}

const MINIMAL_STYLE = {
  version: 8,
  glyphs: GLYPHS,
  sources: {},
  layers: [
    { id: "bg", type: "background", paint: { "background-color": "#f1ede0" } },
  ],
};

function applyBasemap() {
  const base = state.streets ? STREETS_STYLE : MINIMAL_STYLE;
  map.setStyle(base, {
    diff: false,
    transformStyle: (_prev, next) => injectOverlay(next),
  });
}

/* ————— map ————— */
const map = new maplibregl.Map({
  container: "map",
  hash: true,                          // #zoom/lat/lng — shareable views
  center: [-98.5, 39.5],               // CONUS
  zoom: 4,
  maxZoom: 17.4,
  attributionControl: { compact: true },
  style: MINIMAL_STYLE,                // replaced immediately by applyBasemap()
});
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");
map.addControl(new maplibregl.ScaleControl({ unit: "imperial" }), "bottom-right");
applyBasemap();

/* ————— HUD wiring ————— */
const $ = (id) => document.getElementById(id);
const loRange = $("lo-range"), hiRange = $("hi-range");
const loNum = $("lo-num"), hiNum = $("hi-num");
const bandFill = $("band-fill");

function setLayerVisible(id, on) {
  if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
}

function refreshBandPaint() {
  if (map.getLayer("elev-band")) {
    map.setPaintProperty("elev-band", "color-relief-color", bandColorExpression());
  }
}

function renderBandControls() {
  loRange.value = state.lo; hiRange.value = state.hi;
  loNum.value = state.lo; hiNum.value = state.hi;
  const span = SLIDER_MAX - SLIDER_MIN;
  bandFill.style.left = ((state.lo - SLIDER_MIN) / span) * 100 + "%";
  bandFill.style.width = ((state.hi - state.lo) / span) * 100 + "%";
  bandFill.style.background = state.color;
}

function setBand(lo, hi, fromLo) {
  lo = clampFt(lo); hi = clampFt(hi);
  if (lo >= hi) { if (fromLo) hi = Math.min(SLIDER_MAX, lo + 10); else lo = Math.max(SLIDER_MIN, hi - 10); }
  state.lo = lo; state.hi = hi;
  renderBandControls(); refreshBandPaint(); syncUrl();
}

loRange.addEventListener("input", () => setBand(+loRange.value, state.hi, true));
hiRange.addEventListener("input", () => setBand(state.lo, +hiRange.value, false));
loNum.addEventListener("change", () => setBand(intOr(loNum.value, state.lo), state.hi, true));
hiNum.addEventListener("change", () => setBand(state.lo, intOr(hiNum.value, state.hi), false));

$("band-color").value = state.color;
$("band-color").addEventListener("input", (e) => {
  state.color = e.target.value; renderBandControls(); refreshBandPaint(); syncUrl();
});
$("band-alpha").value = state.alpha;
$("band-alpha").addEventListener("input", (e) => {
  state.alpha = +e.target.value; refreshBandPaint(); syncUrl();
});

const toggles = [
  ["band-on", "band", () => setLayerVisible("elev-band", state.band)],
  ["contours-on", "contours", () => {
    setLayerVisible("contour-lines", state.contours);
    setLayerVisible("contour-labels", state.contours && state.labels);
  }],
  ["labels-on", "labels", () => setLayerVisible("contour-labels", state.contours && state.labels)],
  ["hillshade-on", "hillshade", () => setLayerVisible("hillshade", state.hillshade)],
];
for (const [id, key, apply] of toggles) {
  const el = $(id);
  el.checked = state[key];
  el.addEventListener("change", () => { state[key] = el.checked; apply(); syncUrl(); });
}
$("streets-on").checked = state.streets;
$("streets-on").addEventListener("change", (e) => {
  state.streets = e.target.checked; applyBasemap(); syncUrl();
});

$("preset-cass").addEventListener("click", () => {
  setBand(2000, 4000, true);
  if (!state.band) { state.band = true; $("band-on").checked = true; setLayerVisible("elev-band", true); syncUrl(); }
  map.flyTo({ center: [-79.916, 38.397], zoom: 11.3, duration: 2500 });
});

$("hud-collapse").addEventListener("click", () => {
  const hud = $("hud");
  hud.classList.toggle("collapsed");
  $("hud-collapse").textContent = hud.classList.contains("collapsed") ? "+" : "–";
});

/* current contour interval readout */
function currentInterval(zoom) {
  const keys = Object.keys(THRESHOLDS_FT).map(Number).sort((a, b) => a - b);
  let chosen = keys[0];
  for (const k of keys) if (zoom >= k) chosen = k;
  return THRESHOLDS_FT[chosen];
}
function updateIntervalReadout() {
  const [minor, major] = currentInterval(Math.floor(map.getZoom()));
  $("interval-readout").textContent =
    `interval ${minor.toLocaleString()} ft · index ${major.toLocaleString()} ft · z${map.getZoom().toFixed(1)}`;
}
map.on("zoom", updateIntervalReadout);
map.on("load", updateIntervalReadout);

/* ————— cursor elevation sampler (decodes Terrarium pixels directly) ————— */
const tileCache = new Map(); // key → ImageData | "pending" | "failed"
const TILE_CACHE_MAX = 48;

function tileKey(z, x, y) { return z + "/" + x + "/" + y; }

async function loadTile(z, x, y) {
  const key = tileKey(z, x, y);
  const cached = tileCache.get(key);
  if (cached) return cached instanceof ImageData ? cached : null;
  tileCache.set(key, "pending");
  try {
    const url = DEM_URL.replace("{z}", z).replace("{x}", x).replace("{y}", y);
    const resp = await fetch(url, { mode: "cors" });
    if (!resp.ok) throw new Error(resp.status);
    const bmp = await createImageBitmap(await resp.blob());
    const canvas = document.createElement("canvas");
    canvas.width = bmp.width; canvas.height = bmp.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    const data = ctx.getImageData(0, 0, bmp.width, bmp.height);
    if (tileCache.size >= TILE_CACHE_MAX) tileCache.delete(tileCache.keys().next().value);
    tileCache.set(key, data);
    return data;
  } catch {
    tileCache.set(key, "failed");
    return null;
  }
}

function elevationAt(lngLat, zoom) {
  const z = Math.min(14, Math.max(0, Math.floor(zoom)));
  const n = 2 ** z;
  const xf = ((lngLat.lng + 180) / 360) * n;
  const latRad = (lngLat.lat * Math.PI) / 180;
  const yf = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  if (yf < 0 || yf >= n) return Promise.resolve(null);
  const tx = Math.floor(xf), ty = Math.floor(yf);
  return loadTile(z, ((tx % n) + n) % n, ty).then((img) => {
    if (!img) return null;
    const px = Math.min(img.width - 1, Math.floor((xf - tx) * img.width));
    const py = Math.min(img.height - 1, Math.floor((yf - ty) * img.height));
    const i = (py * img.width + px) * 4;
    const [r, g, b] = [img.data[i], img.data[i + 1], img.data[i + 2]];
    return r * 256 + g + b / 256 - 32768; // Terrarium decode, meters
  });
}

let readoutBusy = false;
map.on("mousemove", (e) => {
  if (readoutBusy) return;
  readoutBusy = true;
  setTimeout(() => (readoutBusy = false), 90);
  elevationAt(e.lngLat, map.getZoom()).then((m) => {
    $("readout-ele").textContent =
      m == null ? "— ft" : Math.round(m * FT_PER_M).toLocaleString() + " ft";
    $("readout-ll").textContent =
      e.lngLat.lat.toFixed(4) + ", " + e.lngLat.lng.toFixed(4);
  });
});

renderBandControls();
syncUrl();
