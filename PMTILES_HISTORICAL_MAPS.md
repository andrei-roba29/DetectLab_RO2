# PMTiles-hosted premium historical maps — Supabase Storage archives

*Added in `js/vendor/pmtiles.js`, `js/pmtiles-layer.js`, `js/layer-registry.js`
(`kind: 'pmtiles'`), `js/map-app.js` (`createPmtilesPremiumLayer` + four
creation blocks), `js/map3d-terrain.js` (`pmtiles://` protocol),
`js/layer-panel-rows.js` (preview branch), `js/subscriptions.js`,
`js/vertical-opacity-control.js`, `js/translations.js`, `index.html`, `sw.js`
(cache `detectlab-v423-pmtiles-names`). Regression suites:
`node test-premium-pmtiles-maps.js`, `node test-premium-historical-arcgis-maps.js`,
`node test-layer-panel-rows.js`, `node test-layer-visibility.js`,
`node test-historical-eu-maps.js`, `node test-hist-premium-pwa-accordion.js`.*

## 1. The four archives

All four sheets live in the public Supabase Storage bucket **`Harti`**
(project `dacboefvooxgsngxkavx`), served from
`https://dacboefvooxgsngxkavx.supabase.co/storage/v1/object/public/Harti/…`.
They stay behind the existing premium historical gating (parent toggle
`histPremiumToggle`) — PMTiles is a *delivery format*, not an access change.

| Registry id | Archive | Format | Zooms | Tiles | Header bounds (W,S,E,N) | Attribution |
|---|---|---|---|---|---|---|
| `premium.austro-hungarian` | `austro_hungarian_maps_geo.pmtiles` | JPEG | 0–14 | 516 671 | 10.3271484, 40.2459915, 28.0151367, 53.0015623 | österreichisch-ungarischen Monarchie (1:75 000) · Library of Congress, Geography and Map Division |
| `premium.galicia-1855` | `bukowina1856/Kummerer_1855.pmtiles` | JPEG | 1–14 | 73 654 | 18.3936692, 46.8116094, 26.6844006, 50.8712902 | Harta administrativă a Regatelor Galiției și Lodomeriei (Kummerer, 1855) — digitizare: USV |
| `premium.charta-principatelor` | `bukowina1856/Charta_Principatelor.pmtiles` | JPEG | 1–11 | 3 411 | 21.4526541, 42.9138677, 30.9714402, 48.9559323 | Charta Principatelor Unite ale României (1864) — digitizare: USV |
| `premium.mieg` | `bukowina1856/Mieg.pmtiles` | PNG | 1–15 | 33 737 | 24.3843057, 47.1331195, 26.7342476, 48.8003722 | Harta Districtului Bucovina (Mieg, 1778, 1:28 800) — digitizare: USV |

Archive facts were read from each file's own 127-byte PMTiles header
(spec v3, internal compression gzip, tile compression none, clustered):
Range requests answer `206`, `Access-Control-Allow-Origin: *`, and
`OPTIONS` allows the `range` header — so browsers can read tiles straight
from Supabase Storage with CORS. (Use the **header** bounds, not the JSON
metadata bounds: the Austro-Hungarian metadata rectangle 8,40,30,56 is
broader than the tiles actually cover.)

Pane slots: austrohu z642 (unchanged), galicia z653 (unchanged), charta
z668, mieg z669. Live-tunable native ceilings:
`window.AUSTROHU_TILE_MAX_NATIVE_Z` (14), `GALICIA1855_TILE_MAX_NATIVE_Z`
(14), `CHARTAPRINCIPATELOR_TILE_MAX_NATIVE_Z` (11), `MIEG_TILE_MAX_NATIVE_Z`
(15).

## 2. Why Range reads are needed

A `.pmtiles` file is a single-file tile archive (header + tile directories
+ tile data). There is no `{z}/{x}/{y}` URL an `<img>` could load — the
browser must issue **`Range:` requests** into the file and slice the one
tile it needs. Registering the archive URL as an XYZ template (the old
pattern) would hand Leaflet/MapLibre the *whole archive* as if it were a
tile. Everything below exists to do the Range slicing in three places:
2D Leaflet, 3D MapLibre, and the layer-panel row previews. The same-origin
tile proxy can never serve these layers (it builds XYZ URLs), so the
registry marks them `proxy: 'never'` and `needsProxy()` hard-returns
`false` for `kind: 'pmtiles'` even if the shared `supabase.co` host were
ever put on the heal list by an ordinary XYZ layer.

## 3. The three readers

### 3a. 2D — `js/pmtiles-layer.js` (custom Leaflet adapter)

`js/vendor/pmtiles.js` is the vendored official **protomaps/pmtiles 4.5.0**
browser build (`dist/pmtiles.js`, BSD-3-Clause, global `pmtiles`). It is
loaded right after Leaflet in `index.html`, followed by the repo's own
adapter. The upstream `pmtiles.leafletRasterLayer()` was **not** used: it
calls Leaflet's `done()` before the replacement `<img>` has decoded, which
blanks the 2D→3D mirror's canvas snapshot (`js/map3d-mirror.js`).
The custom `L.GridLayer` subclass instead:

- fetches the tile via `PMTiles.getZxy(z, x, y, signal)` (Range reads),
- sniff-validates the bytes (JPEG/PNG/WebP/AVIF magic) and sets them as a
  blob-URL `<img>`,
- calls `done()` **only after the image loads** — missing tiles become
  invisible *loaded* tiles (Leaflet never retries them), real fetch
  errors surface as `done(err)` for `wms-health` bookkeeping,
- aborts the in-flight fetch and revokes the blob URL on `_removeTile`.

Exposes `window.DetectLabPMTiles`: `available`, `createLayer(url, opts)`,
`sourceFor(url)` / `sources()` (one shared `pmtiles.PMTiles` instance per
archive URL), and `tileBlobUrl(url, z, x, y)` for the previews. If Leaflet
or the vendored build is missing, `map-app.js` falls back to an invisible
empty `GridLayer` (the layer simply draws nothing instead of breaking the
map) and the adapter installs a no-op stub.

`js/map-app.js` builds all four 2D layers through one helper,
`createPmtilesPremiumLayer(defId, extra)`, which takes the archive URL
from `DL.url2d(defId)` and merges `DL.tile2dOptions(defId, extra)`
(attribution included) before handing over to the adapter. The four are
ordinary premium sublayers: own panes, toggles `toggleAustrohuMap` /
`toggleGalicia1855Map` / `toggleChartaPrincipatelorMap` / `toggleMiegMap`,
opacity setters, `HIST_PREMIUM_SUBLAYER_TOGGLES` membership, and the
`subscriptions.js` `PREMIUM_TOGGLE_FNS` wrapper (premium-only ON). The
`hist-shift.js` georeferencing shift works unchanged (it targets live
layers by pane + `_dlDefId`).

### 3b. 3D — the `pmtiles://` MapLibre protocol

In `js/map3d-terrain.js` `registerProtocols()`, a `new pmtiles.Protocol()`
is registered as `maplibre.addProtocol('pmtiles', protocol.tile)` — but
only when the vendored build is present and registration does not throw;
otherwise the `dl2d://` canvas route still drapes the live 2D layer.
Archive instances the 2D adapter already opened are handed to the
protocol (`DetectLabPMTiles.sources()`), so the header/directory cache —
one header fetch per archive, however large the file — is shared between
the views. The registry turns a `kind: 'pmtiles'` definition into
`pmtiles://<archive>/{z}/{x}/{y}` in `directTemplate()`, which
`map3dTiles()` / `rasterSource()` both consume (with the archive's own
zoom window and bounds).

### 3c. Panel previews — `js/layer-panel-rows.js`

`urlsFor()` has a `pmtiles` branch that emits `pmtiles://<archive>/<z>/<x>/<y>`
candidates (bounds-clipped, closest-first, same walk as XYZ). The loader
resolves each candidate through `DetectLabPMTiles.tileBlobUrl()` to a blob
URL before assigning it to the preview `<img>`; a missing tile there is
just an error for that candidate, exactly like a 404 XYZ tile. Anchors for
the two sheets without a single-point centre: charta (46.017, 26.212),
mieg (47.973, 25.559).

## 4. What changed for the two existing layers

- **Austro-Hungarian** (`premium.austro-hungarian`): the old Cloudflare R2
  XYZ pyramid is replaced by the empire-wide LOC archive. Bounds grow from
  the Galicia–Bukovina R2 footprint to the archive header bounds
  (10.33E–28.02E, 40.25N–53.00N); `LAYER_COUNTRIES` grows to
  RO, MD, UA, HU, AT, CZ, SK, PL, HR, RS; zoom window z0–14. The info
  button now credits the Library of Congress (the archive's own metadata
  attribution; the old `© K. u. K. Militargeographisches Institut` line
  is gone). The R2 pyramid survives as `alt.r2` and is still what
  `js/offline-maps.js` downloads — a Range-sliced archive cannot be
  downloaded tile by tile.
- **Galicia 1855 / Kummerer** (`premium.galicia-1855`): the same sheet,
  repacked. The ArcGIS `Kummerer_1855` service endpoint survives as
  `alt.arcgis` (still used by the offline panel); bounds are unchanged
  (they were the service fullExtent = the archive header bounds), but the
  archive starts at z1 instead of the service's LOD 6, so overviews now
  render and the red coverage rectangle hides from z1. Id, toggle, and
  USV/bukowina1856.eu attribution are unchanged.

All eight touched scripts are retagged `?v=20261227-pmtiles-names` in both
`index.html` and the `sw.js` pre-cache, so an installed PWA can never pair a
stale cached `layer-registry.js`/`map-app.js` with the new code (the new
map-app reads the archive URL from the registry; an old registry would hand
it the retired R2 XYZ template and every tile would fail). `sw.js` gained
both scripts in the pre-cache, the v422 `CACHE_NAME`, and an explicit
guard: any request whose pathname ends in `.pmtiles` bypasses the service
worker entirely (a `206` partial response must never be looked up in, or
stored in, a cache). Supabase Storage was already a passthrough host.

## 5. Updating / rolling back an archive

1. Upload the new `.pmtiles` to the same `Harti/…` path (Supabase object
   storage is immutable per path in practice — overwrite replaces it).
2. If zooms/limits/bounds changed, update the registry entry
   (`minZoom`, `maxNativeZoom`, `bounds`), the `premiumMapCoverageBounds`
   entry in `js/map-app.js`, and the `window.<NAME>_TILE_MAX_NATIVE_Z`
   default next to its creation block.
3. Run `node test-premium-pmtiles-maps.js` (update its expectations).
4. Bump the `?v=` tags / `CACHE_NAME` per the usual release notes in
   `sw.js`.

Rollback: point `url` back at the `alt` endpoint and flip `kind` to
`xyz` (austro: `alt.r2`; galicia: `alt.arcgis`) — the 2D creation helper
is the only PMTiles-specific code path, so reverting those two blocks to
plain `L.tileLayer(DL.url2d(...))` restores the old behaviour.

## 6. Verified facts (probed from the live bucket)

Direct `curl` from the build sandbox cannot reach
`*.supabase.co` (TLS reset), so the archives were probed through a
temporary Supabase Edge Function (created for the probe, deleted after):
all four headers answer `206` with `Access-Control-Allow-Origin: *`;
`OPTIONS` allows `range`. Center tiles decoded as valid images:
austro z8 (17 282-byte JPEG), charta z11 (27 014-byte JPEG),
kummerer z14 (10 257-byte JPEG), mieg z15 (149 417-byte PNG). The
vendored build was verified loadable in a Node `vm` context (exports
`PMTiles`, `Protocol`, `bytesToHeader`, …).
