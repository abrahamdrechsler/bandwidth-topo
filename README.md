# Bandwidth — dynamic topo & elevation band viewer

A pan/zoom map of the US (works globally) with **dynamic contour intervals** and a live
**elevation band highlighter**: lock a lower and upper elevation limit and everything in
between gets a translucent highlight, updated instantly as you drag the sliders.

**Live site:** enable GitHub Pages on this repo (Settings → Pages → Deploy from branch →
`main` / root) and it serves at `https://<user>.github.io/<repo>/`.

## Why the contours here are real

Every contour line is computed **in your browser, from raw elevation measurements** —
not fetched from a pre-drawn, generalized contour layer:

1. Elevation comes from the [AWS Open Data Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)
   (Terrarium-encoded PNGs, public S3 bucket, **no API key**). Each pixel encodes an
   elevation: `(R·256 + G + B/256) − 32768` meters. US coverage is primarily USGS 3DEP.
2. [`maplibre-contour`](https://github.com/onthegomap/maplibre-contour) decodes those
   pixels and runs marching-squares isoline generation in a web worker, emitting vector
   tiles on the fly.
3. The band highlighter is MapLibre's native `color-relief` layer, which evaluates a
   per-pixel `['elevation']` expression against the *same* DEM tiles — so the shading and
   the contours always agree.

## Features

- Contour intervals adapt to zoom, from 5,000 ft at continental scale down to **5 ft**
  minors at street scale, with heavier index (major) lines and elevation labels in feet.
- Elevation bands: up to three independent bands, each with dual slider + numeric
  inputs (ft), color picker, and opacity control. Bands render as separate layers, so
  they stack (e.g. yellow 1,000–2,000 ft under red 2,000–8,000 ft). Band edges are hard
  cutoffs (a near-step color ramp), rendered per-pixel.
- Basemap toggle: OpenFreeMap streets/labels or a clean quad-paper minimal mode.
- Hillshade, contour, and label toggles; live cursor elevation readout (decoded directly
  from Terrarium pixels); current-interval readout.
- Shareable URLs: view in the `#hash`, band/layer settings in the query string.
- Preset: **Cass, WV · 2,000–4,000 ft**.

## Accuracy caveat (read this)

The free US DEM is ~10 m horizontal posting with roughly 1.5–3 m vertical RMSE.
5-ft and 10-ft contours at max zoom are honest interpolations of that data — smooth and
topologically consistent, but **not lidar-grade**. Treat sub-20-ft intervals as
indicative. A future upgrade path is self-hosting USGS 3DEP 1 m lidar as PMTiles for
regions of interest.

## Stack

- [MapLibre GL JS](https://maplibre.org/) 5.24.0 (pinned, CDN)
- [maplibre-contour](https://github.com/onthegomap/maplibre-contour) 0.1.0 (pinned, CDN)
- AWS Open Data Terrain Tiles (Terrarium) — elevation
- [OpenFreeMap](https://openfreemap.org/) — streets basemap + label glyphs

No build step, no keys, no backend. Three files: `index.html`, `style.css`, `app.js`.

## Local development

Any static server works:

```bash
python3 -m http.server 8000
# → http://localhost:8000
```

## Attribution

Terrain Tiles © Mapzen/AWS Open Data (USGS 3DEP, SRTM, GEBCO, and others);
basemap © OpenFreeMap / OpenMapTiles / OpenStreetMap contributors.
