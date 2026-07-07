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
const MAX_BANDS = 3;
const BAND_COLORS = ["#e5342b", "#f2b500", "#2b6be5"]; // red, amber, blue

function intOr(v, d) { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; }
function clampFt(v) { return Math.min(SLIDER_MAX, Math.max(SLIDER_MIN, v)); }
function clampAlpha(v) { return Math.min(90, Math.max(5, v)); }

function normalizeBand(b) {
  b.lo = clampFt(b.lo); b.hi = clampFt(b.hi);
  if (b.lo >= b.hi) b.hi = Math.min(SLIDER_MAX, b.lo + 10);
  return b;
}

/* bands URL codec: "lo,hi,rrggbb,alpha,on|lo,hi,rrggbb,alpha,on" */
function parseBands(p) {
  const raw = p.get("bands");
  if (raw) {
    const bands = raw.split("|").slice(0, MAX_BANDS).flatMap((s) => {
      const [lo, hi, color, alpha, on] = s.split(",");
      if (!/^[0-9a-f]{6}$/i.test(color || "")) return [];
      return [normalizeBand({
        lo: intOr(lo, 2000), hi: intOr(hi, 4000),
        color: "#" + color.toLowerCase(),
        alpha: clampAlpha(intOr(alpha, 35)),
        on: on !== "0",
      })];
    });
    if (bands.length) return bands;
  }
  // legacy single-band params (lo/hi/color/alpha/band) from older shared URLs
  return [normalizeBand({
    lo: intOr(p.get("lo"), 2000),
    hi: intOr(p.get("hi"), 4000),
    color: /^#[0-9a-f]{6}$/i.test(p.get("color") || "") ? p.get("color").toLowerCase() : BAND_COLORS[0],
    alpha: clampAlpha(intOr(p.get("alpha"), 35)),
    on: p.get("band") !== "0",
  })];
}

const params = new URLSearchParams(location.search);
const state = {
  bands: parseBands(params),
  contours: params.get("contours") !== "0",
  labels: params.get("labels") !== "0",
  hillshade: params.get("hillshade") !== "0",
  streets: params.get("base") !== "topo",
};

function syncUrl() {
  const p = new URLSearchParams();
  p.set("bands", state.bands
    .map((b) => [b.lo, b.hi, b.color.slice(1), b.alpha, b.on ? 1 : 0].join(","))
    .join("|"));
  if (!state.contours) p.set("contours", "0");
  if (!state.labels) p.set("labels", "0");
  if (!state.hillshade) p.set("hillshade", "0");
  if (!state.streets) p.set("base", "topo");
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
function bandColorExpression(band) {
  const [r, g, b] = hexToRgb(band.color);
  const a = band.alpha / 100;
  const lo = band.lo * M_PER_FT;
  const hi = Math.max(band.hi * M_PER_FT, lo + 0.02);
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

/* One color-relief layer per band, so bands stack and overlap visually. */
function bandLayerDef(i) {
  const band = state.bands[i];
  return {
    id: "elev-band-" + i,
    type: "color-relief",
    source: "dem",
    layout: { visibility: band.on ? "visible" : "none" },
    paint: { "color-relief-color": bandColorExpression(band) },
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
    ...state.bands.map((_b, i) => bandLayerDef(i)),
    {
      id: "contour-lines",
      type: "line",
      source: "contours",
      "source-layer": "contours",
      layout: { ...vis(state.contours), "line-join": "round" },
      paint: {
        "line-color": "#7a5230",
        // majors (level ≥ 1) heavier than minors; both thicken slightly with zoom.
        // Zoom interpolate must be the outermost expression, so match on level per stop.
        "line-width": ["interpolate", ["linear"], ["zoom"],
          5, ["match", ["get", "level"], 0, 0.35, 0.9],
          12, ["match", ["get", "level"], 0, 0.55, 1.3],
          16, ["match", ["get", "level"], 0, 0.9, 2.0],
        ],
        "line-opacity": ["interpolate", ["linear"], ["zoom"],
          5, ["match", ["get", "level"], 0, 0.5, 0.75],
          12, ["match", ["get", "level"], 0, 0.65, 0.9],
          16, ["match", ["get", "level"], 0, 0.75, 1.0],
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

function setLayerVisible(id, on) {
  if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
}

function refreshBandPaint(i) {
  if (map.getLayer("elev-band-" + i)) {
    map.setPaintProperty("elev-band-" + i, "color-relief-color", bandColorExpression(state.bands[i]));
  }
}

/* Band layer ids are index-based, so on add/remove drop them all and re-add. */
function rebuildBandLayers() {
  const style = map.getStyle();
  if (!style) return;
  for (const l of style.layers) {
    if (l.id.startsWith("elev-band-")) map.removeLayer(l.id);
  }
  const before = map.getLayer("contour-lines") ? "contour-lines" : undefined;
  for (let i = 0; i < state.bands.length; i++) map.addLayer(bandLayerDef(i), before);
}

function bandCard(band, i) {
  const card = document.createElement("div");
  card.className = "band-card";
  card.innerHTML = `
    <div class="band-card-head">
      <label class="switch-row"><input type="checkbox" class="b-on" /> band ${i + 1}</label>
      ${state.bands.length > 1 ? '<button class="b-remove" title="Remove this band">×</button>' : ""}
    </div>
    <div class="band-slider">
      <div class="track"><div class="fill"></div></div>
      <input type="range" class="b-lo" min="${SLIDER_MIN}" max="${SLIDER_MAX}" step="10" aria-label="Band ${i + 1} lower limit, feet" />
      <input type="range" class="b-hi" min="${SLIDER_MIN}" max="${SLIDER_MAX}" step="10" aria-label="Band ${i + 1} upper limit, feet" />
    </div>
    <div class="band-numbers">
      <label>low <input type="number" class="b-lo-num" min="${SLIDER_MIN}" max="${SLIDER_MAX}" step="10" /> ft</label>
      <label>high <input type="number" class="b-hi-num" min="${SLIDER_MIN}" max="${SLIDER_MAX}" step="10" /> ft</label>
    </div>
    <div class="band-style">
      <label title="Band color">color <input type="color" class="b-color" /></label>
      <label title="Band opacity">opacity <input type="range" class="b-alpha" min="5" max="90" step="5" /></label>
    </div>`;
  const q = (sel) => card.querySelector(sel);
  const fill = q(".fill");

  const syncCard = () => {
    q(".b-lo").value = band.lo; q(".b-hi").value = band.hi;
    q(".b-lo-num").value = band.lo; q(".b-hi-num").value = band.hi;
    const span = SLIDER_MAX - SLIDER_MIN;
    fill.style.left = ((band.lo - SLIDER_MIN) / span) * 100 + "%";
    fill.style.width = ((band.hi - band.lo) / span) * 100 + "%";
    fill.style.background = band.color;
  };
  const setRange = (lo, hi, fromLo) => {
    lo = clampFt(lo); hi = clampFt(hi);
    if (lo >= hi) { if (fromLo) hi = Math.min(SLIDER_MAX, lo + 10); else lo = Math.max(SLIDER_MIN, hi - 10); }
    band.lo = lo; band.hi = hi;
    syncCard(); refreshBandPaint(i); syncUrl();
  };

  q(".b-on").checked = band.on;
  q(".b-on").addEventListener("change", (e) => {
    band.on = e.target.checked; setLayerVisible("elev-band-" + i, band.on); syncUrl();
  });
  q(".b-lo").addEventListener("input", (e) => setRange(+e.target.value, band.hi, true));
  q(".b-hi").addEventListener("input", (e) => setRange(band.lo, +e.target.value, false));
  q(".b-lo-num").addEventListener("change", (e) => setRange(intOr(e.target.value, band.lo), band.hi, true));
  q(".b-hi-num").addEventListener("change", (e) => setRange(band.lo, intOr(e.target.value, band.hi), false));
  q(".b-color").value = band.color;
  q(".b-color").addEventListener("input", (e) => {
    band.color = e.target.value; syncCard(); refreshBandPaint(i); syncUrl();
  });
  q(".b-alpha").value = band.alpha;
  q(".b-alpha").addEventListener("input", (e) => {
    band.alpha = +e.target.value; refreshBandPaint(i); syncUrl();
  });
  const rm = q(".b-remove");
  if (rm) rm.addEventListener("click", () => {
    state.bands.splice(i, 1);
    rebuildBandLayers(); renderBands(); syncUrl();
  });

  syncCard();
  return card;
}

function renderBands() {
  $("bands").replaceChildren(...state.bands.map(bandCard));
  $("band-add").style.display = state.bands.length >= MAX_BANDS ? "none" : "";
}

$("band-add").addEventListener("click", () => {
  if (state.bands.length >= MAX_BANDS) return;
  const prev = state.bands[state.bands.length - 1];
  const color = BAND_COLORS.find((c) => !state.bands.some((b) => b.color === c)) ||
    BAND_COLORS[state.bands.length % BAND_COLORS.length];
  // stack the new band on top of the previous one, same width
  state.bands.push(normalizeBand({
    lo: prev.hi, hi: prev.hi + (prev.hi - prev.lo), color, alpha: prev.alpha, on: true,
  }));
  rebuildBandLayers(); renderBands(); syncUrl();
});

const toggles = [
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
  const b = state.bands[0];
  b.lo = 2000; b.hi = 4000; b.on = true;
  renderBands(); refreshBandPaint(0); setLayerVisible("elev-band-0", true); syncUrl();
  map.flyTo({ center: [-79.916, 38.397], zoom: 11.3, duration: 2500 });
});

$("hud-collapse").addEventListener("click", () => {
  const hud = $("hud");
  hud.classList.toggle("collapsed");
  $("hud-collapse").textContent = hud.classList.contains("collapsed") ? "+" : "–";
});

/* On phones the expanded HUD covers half the map — start collapsed.
   Match the CSS mobile query: real touch devices, not narrow desktop windows. */
if (window.matchMedia("(pointer: coarse) and (max-width: 820px)").matches) {
  $("hud").classList.add("collapsed");
  $("hud-collapse").textContent = "+";
}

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
function updateReadout(e) {
  if (readoutBusy) return;
  readoutBusy = true;
  setTimeout(() => (readoutBusy = false), 90);
  elevationAt(e.lngLat, map.getZoom()).then((m) => {
    $("readout-ele").textContent =
      m == null ? "— ft" : Math.round(m * FT_PER_M).toLocaleString() + " ft";
    $("readout-ll").textContent =
      e.lngLat.lat.toFixed(4) + ", " + e.lngLat.lng.toFixed(4);
  });
}
map.on("mousemove", updateReadout);
map.on("click", updateReadout); // touch devices: tap to sample elevation

renderBands();
syncUrl();
