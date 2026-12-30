// Smoke test for the four PMTiles-hosted premium historical maps:
//   · premium.austro-hungarian      (austro_hungarian_maps_geo.pmtiles, z0–14, JPEG)
//   · premium.galicia-1855          (Kummerer_1855.pmtiles,            z1–14, JPEG)
//   · premium.charta-principatelor  (Charta_Principatelor.pmtiles,     z1–11, JPEG)
//   · premium.mieg                  (Mieg.pmtiles,                     z1–15, PNG)
//
// All four are single-file PMTiles archives on Supabase Storage (bucket
// `Harti`, public). A `.pmtiles` file is NOT an XYZ tile template — tiles
// are read out of it with HTTP Range requests:
//   · 2D Leaflet: the custom adapter in js/pmtiles-layer.js (vendored
//     protomaps/pmtiles build in js/vendor/pmtiles.js);
//   · 3D MapLibre: the `pmtiles://` protocol registered in
//     js/map3d-terrain.js from the same vendored build;
//   · pane-row previews: tileBlobUrl() from the 2D adapter.
// The registry marks them `kind: 'pmtiles'`, `proxy: 'never',
// guard: false` and turns the archive URL into a `pmtiles://` template;
// the old XYZ endpoints survive as `alt.r2` / `alt.arcgis` rollbacks
// (and still feed the offline-maps panel).
//
// Verifies the registry entries + templates, the map-app.js wiring
// (creation helper, panes, toggles, coverage rects, country gating),
// the index.html rows/scripts, i18n keys, subscriptions wrapping,
// vertical-opacity slider map, the 3D protocol registration, the SW
// pre-cache/passthrough, and that the vendored build + adapter load
// (vm smoke, no network).
//
// Run: node test-premium-pmtiles-maps.js  (from repo root)
'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

function read(rel) {
    return fs.readFileSync(path.join(__dirname, rel), 'utf8');
}

const SUPABASE = 'https://dacboefvooxgsngxkavx.supabase.co/storage/v1/object/public/Harti';

const PMTILES_LAYERS = [
    {
        id: 'premium.austro-hungarian',
        url: SUPABASE + '/austro_hungarian_maps_geo.pmtiles',
        z: 642, minZoom: 0, maxNativeZoom: 14,
        bounds: [[40.2459915, 10.3271484], [53.0015623, 28.0151367]],
        toggle: 'toggleAustrohuMap', var2d: '_austrohuMapLayer', pane: 'pane_austrohu',
        maxNativeGlobal: 'AUSTROHU_TILE_MAX_NATIVE_Z', altKey: 'r2'
    },
    {
        id: 'premium.galicia-1855',
        url: SUPABASE + '/bukowina1856/Kummerer_1855.pmtiles',
        z: 653, minZoom: 1, maxNativeZoom: 14,
        bounds: [[46.8116, 18.3937], [50.8713, 26.6844]],
        toggle: 'toggleGalicia1855Map', var2d: '_galicia1855MapLayer', pane: 'pane_galicia1855',
        maxNativeGlobal: 'GALICIA1855_TILE_MAX_NATIVE_Z', altKey: 'arcgis'
    },
    {
        id: 'premium.charta-principatelor',
        url: SUPABASE + '/bukowina1856/Charta_Principatelor.pmtiles',
        z: 668, minZoom: 1, maxNativeZoom: 11,
        bounds: [[42.9138677, 21.4526541], [48.9559323, 30.9714402]],
        toggle: 'toggleChartaPrincipatelorMap', var2d: '_chartaPrincipatelorMapLayer', pane: 'pane_chartaPrincipatelor',
        maxNativeGlobal: 'CHARTAPRINCIPATELOR_TILE_MAX_NATIVE_Z', altKey: null
    },
    {
        id: 'premium.mieg',
        url: SUPABASE + '/bukowina1856/Mieg.pmtiles',
        z: 669, minZoom: 1, maxNativeZoom: 15,
        bounds: [[47.1331195, 24.3843057], [48.8003722, 26.7342476]],
        toggle: 'toggleMiegMap', var2d: '_miegMapLayer', pane: 'pane_mieg',
        maxNativeGlobal: 'MIEG_TILE_MAX_NATIVE_Z', altKey: null
    }
];

const mapApp = read('js/map-app.js');
const subscriptions = read('js/subscriptions.js');
const translations = read('js/translations.js');
const verticalOpacity = read('js/vertical-opacity-control.js');
const html = read('index.html');
const registry = require('./js/layer-registry.js');

console.log('[Test] Premium historical PMTiles maps (Supabase Storage archives)...');

// ── 1. Registry entries: single-file archives, never proxied ────────
for (const spec of PMTILES_LAYERS) {
    const def = registry.get(spec.id);
    assert.ok(def, spec.id + ' exists in the registry');
    assert.strictEqual(def.kind, 'pmtiles', spec.id + ' is kind pmtiles (Range reads, not XYZ)');
    assert.strictEqual(def.url, spec.url, spec.id + ' points at its Supabase archive');
    assert.strictEqual(def.z, spec.z, spec.id + ' keeps its pane z-order slot');
    assert.strictEqual(def.minZoom, spec.minZoom, spec.id + ' minZoom = archive min zoom');
    assert.strictEqual(def.maxNativeZoom, spec.maxNativeZoom, spec.id + ' maxNativeZoom = archive max zoom');
    assert.strictEqual(def.proxy, 'never', spec.id + ' is never proxied (the proxy would fetch the archive as a tile)');
    assert.strictEqual(def.guard, false, spec.id + ' is guard-exempt (fetch-based tiles, no <img> URL to probe)');
    assert.strictEqual(def.cors, 'yes', spec.id + ' declares CORS (Supabase Storage answers ACAO: *)');
    assert.deepStrictEqual(def.bounds, spec.bounds, spec.id + ' bounds = archive header bounds');
    assert.strictEqual(def.ui.parent, 'histPremiumToggle', spec.id + ' hangs under the premium master toggle');
    assert.strictEqual(def.ui.fn, spec.toggle, spec.id + ' ui.fn wires the toggle function');
    assert.strictEqual(def.ui.var2d, spec.var2d, spec.id + ' ui.var2d names the 2D layer window var');
    assert.strictEqual(def.ui.maxNativeZoomGlobal, spec.maxNativeGlobal, spec.id + ' exposes its live-tunable native-zoom global');
    assert.ok(def.attribution && def.attribution.length > 10, spec.id + ' carries an attribution');
    if (spec.altKey) {
        assert.ok(def.alt && def.alt[spec.altKey], spec.id + ' keeps the retired XYZ endpoint under alt.' + spec.altKey);
    }
    // 2D + 3D template plumbing: the archive URL becomes a pmtiles:// one.
    assert.strictEqual(registry.url2d(spec.id), spec.url, spec.id + ' url2d is the archive URL itself');
    const expectedTemplate = 'pmtiles://' + spec.url + '/{z}/{x}/{y}';
    assert.strictEqual(registry.directTemplate(def), expectedTemplate, spec.id + ' directTemplate is the pmtiles:// template');
    assert.deepStrictEqual(registry.map3dTiles(def), [expectedTemplate], spec.id + ' map3dTiles routes through the pmtiles:// branch (never the proxy)');
    const source = registry.rasterSource(def);
    assert.deepStrictEqual(source.tiles, [expectedTemplate], spec.id + ' rasterSource tiles = pmtiles:// template');
    assert.strictEqual(source.minzoom, spec.minZoom, spec.id + ' rasterSource minzoom');
    assert.strictEqual(source.maxzoom, spec.maxNativeZoom, spec.id + ' rasterSource maxzoom');
    assert.deepStrictEqual(source.bounds,
        [spec.bounds[0][1], spec.bounds[0][0], spec.bounds[1][1], spec.bounds[1][0]],
        spec.id + ' rasterSource bounds are [W,S,E,N]');
}

// The retired endpoints survive untouched as rollbacks.
assert.match(registry.get('premium.austro-hungarian').alt.r2,
    /Galitzien_and_Bukovina-1861-1864\/1869-1912\/\{z\}\/\{x\}\/\{y\}\.jpg/,
    'austro alt.r2 is the retired R2 XYZ pyramid');
assert.match(registry.get('premium.galicia-1855').alt.arcgis,
    /tiles\.arcgis\.com\/tiles\/t2AVhHhEnEvHcPF6\/arcgis\/rest\/services\/Kummerer_1855\/MapServer\/tile\/\{z\}\/\{y\}\/\{x\}/,
    'galicia alt.arcgis is the retired ArcGIS Kummerer_1855 endpoint');
assert.ok(registry.get('premium.austro-hungarian').attribution.includes('Library of Congress'),
    'austro attribution credits the Library of Congress (archive metadata)');
assert.ok(registry.get('premium.austro-hungarian').attribution.includes('österreichisch-ungarischen Monarchie (1:75 000)'),
    'austro attribution carries the requested series title (1:75 000)');
assert.ok(registry.get('premium.galicia-1855').attribution.includes('Harta administrativă a Regatelor Galiției și Lodomeriei (Kummerer, 1855) — digitizare: USV'),
    'galicia attribution is the requested USV line');
assert.ok(registry.get('premium.charta-principatelor').attribution.includes('Charta Principatelor Unite ale României (1864) — digitizare: USV'),
    'charta attribution is the requested USV line');
assert.ok(registry.get('premium.mieg').attribution.includes('Harta Districtului Bucovina (Mieg, 1778, 1:28 800) — digitizare: USV'),
    'mieg attribution is the requested USV line');
assert.strictEqual(registry.get('premium.austro-hungarian').title.ro, 'Austro-Ungaria sec. XIX', 'austro display name');
assert.strictEqual(registry.get('premium.galicia-1855').title.ro, 'Kummerer (1855)', 'galicia display name');
assert.strictEqual(registry.get('premium.charta-principatelor').title.ro, 'Charta Principatelor (1864)', 'charta display name');
assert.strictEqual(registry.get('premium.mieg').title.ro, 'Mieg (1778)', 'mieg display name');
for (const id of ['premium.galicia-1855', 'premium.charta-principatelor', 'premium.mieg']) {
    assert.ok(registry.get(id).attribution.includes('bukowina1856.eu'),
        id + ' attribution names bukowina1856.eu (archive metadata)');
}
console.log('  ✓ registry entries (kind pmtiles, archive URLs, zoom windows, alt rollbacks)');

// ── 2. map-app.js: shared creation helper + per-layer blocks ────────
assert.match(mapApp, /createPmtilesPremiumLayer\s*=\s*function\s*\(\s*defId\s*,\s*extra\s*\)/,
    'map-app.js has the shared PMTiles creation helper');
assert.match(mapApp, /DL\.url2d\(defId\)/, 'the helper reads the archive URL from the registry');
assert.match(mapApp, /DL\.tile2dOptions\(defId,\s*extra\)/, 'the helper merges registry 2D options (attribution included)');
assert.match(mapApp, /DetectLabPMTiles\.createLayer\(url,\s*options\)/, 'the helper builds the Leaflet GridLayer through js/pmtiles-layer.js');
assert.match(mapApp, /EmptyGrid/, 'the helper keeps an invisible fallback layer when the adapter is missing');

for (const spec of PMTILES_LAYERS) {
    assert.ok(mapApp.includes(`createPmtilesPremiumLayer('${spec.id}'`), spec.id + ' is created through the helper');
    assert.ok(mapApp.includes(`window.${spec.var2d}`), spec.var2d + ' is assigned');
    assert.ok(mapApp.includes(`window.${spec.toggle}`), spec.toggle + ' exists');
    assert.match(mapApp, new RegExp(`map\\.createPane\\('${spec.pane}'\\)`), spec.pane + ' pane is created');
    assert.match(mapApp, new RegExp(`style\\.zIndex\\s*=\\s*${spec.z}(?!\\d)`), spec.pane + ' sits at z' + spec.z);
    assert.match(mapApp, new RegExp(`window\\.${spec.maxNativeGlobal}\\s*=.*?:\\s*${spec.maxNativeZoom}(?!\\d)`),
        spec.maxNativeGlobal + ' defaults to the archive max zoom ' + spec.maxNativeZoom);
    const uiToggleId = registry.get(spec.id).ui.toggle;
    assert.match(mapApp, new RegExp(`\\{\\s*id:\\s*'${uiToggleId}'`),
        spec.toggle + ' is in HIST_PREMIUM_SUBLAYER_TOGGLES (master switch turns it off)');
}

for (const fn of ['setAustrohuMapOpacity', 'setGalicia1855MapOpacity', 'setChartaPrincipatelorMapOpacity', 'setMiegMapOpacity']) {
    assert.ok(mapApp.includes('window.' + fn), fn + ' opacity setter exists');
}

// Coverage rectangles follow the archive header bounds + low-zoom tile windows.
assert.match(mapApp, /austrohu:\s*\{[^}]*bounds:\s*\[\[40\.2459915,\s*10\.3271484\],\s*\[53\.0015623,\s*28\.0151367\]\]/,
    'austrohu coverage bounds = archive header bounds (whole monarchy)');
assert.match(mapApp, /austrohu:[\s\S]{0,600}coverageMinZoom:\s*0/, 'austrohu never has a tile-less low zoom (tiles from z0)');
assert.match(mapApp, /chartaPrincipatelor:[\s\S]{0,800}coverageMinZoom:\s*1/, 'chartaPrincipatelor rectangle only marks z0 (tiles from z1)');
assert.match(mapApp, /mieg:[\s\S]{0,800}coverageMinZoom:\s*1/, 'mieg rectangle only marks z0 (tiles from z1)');
assert.ok(!/coverageMaxZoom/.test(mapApp), 'no high-zoom rectangle reappearance above the native ceiling');

// Country gating for the two genuinely new layers.
assert.match(mapApp, /premium_chartaPrincipatelor:\s*\['RO',\s*'MD',\s*'UA',\s*'BG'\]/, 'Charta Principatelor countries');
assert.match(mapApp, /premium_mieg:\s*\['RO',\s*'UA'\]/, 'Mieg countries');
assert.match(mapApp, /premium_austrohu:\s*\['RO',\s*'MD',\s*'UA',\s*'HU',\s*'AT',\s*'CZ',\s*'SK',\s*'PL',\s*'HR',\s*'RS'\]/,
    'austrohu countries cover the whole former monarchy (new empire-wide footprint)');
console.log('  ✓ map-app.js wiring (helper, panes, toggles, coverage, countries)');

// ── 3. index.html: scripts + panel rows + info mapping ──────────────
assert.ok(html.includes('js/vendor/pmtiles.js'), 'index.html loads the vendored pmtiles build');
assert.ok(html.includes('js/pmtiles-layer.js?v=20261230-coverage-low-zoom'), 'index.html loads the PMTiles Leaflet adapter');
assert.ok(html.indexOf('js/vendor/pmtiles.js') > html.indexOf('js/leaflet.js'),
    'the pmtiles scripts load after Leaflet');
assert.ok(html.indexOf('js/pmtiles-layer.js') > html.indexOf('js/vendor/pmtiles.js'),
    'the adapter loads after the vendored build');

for (const [toggleId, setter, pctId, sliderId] of [
    ['chartaPrincipatelorMapToggle', 'setChartaPrincipatelorMapOpacity', 'chartaPrincipatelorMapPct', 'chartaPrincipatelorMapOpacitySlider'],
    ['miegMapToggle', 'setMiegMapOpacity', 'miegMapPct', 'miegMapOpacitySlider']
]) {
    assert.ok(html.includes(`id="${toggleId}"`), toggleId + ' row exists');
    assert.ok(html.includes(`onchange="toggle${toggleId === 'miegMapToggle' ? 'Mieg' : 'ChartaPrincipatelor'}Map(this.checked)"`) ||
              html.includes(`onchange="${toggleId.replace('Toggle', '') === 'miegMap' ? 'toggleMiegMap' : 'toggleChartaPrincipatelorMap'}(this.checked)"`),
        toggleId + ' is wired to its toggle function');
    assert.ok(html.includes(`id="${sliderId}"`), sliderId + ' exists');
    assert.ok(html.includes(`oninput="${setter}(this.value)"`), sliderId + ' drives ' + setter);
    assert.ok(html.includes(`id="${pctId}"`), pctId + ' exists');
}
assert.ok(html.includes('data-preview-layer="premium.charta-principatelor"'), 'Charta row advertises its preview layer');
assert.ok(html.includes('data-preview-layer="premium.mieg"'), 'Mieg row advertises its preview layer');
assert.ok(html.includes("showLayerInfo('Charta Principatelor (1864)'"), 'Charta info button exists');
assert.ok(html.includes("showLayerInfo('Mieg (1778)'"), 'Mieg info button exists');
assert.ok(html.includes('bukowina1856'), 'new rows credit bukowina1856.eu in the info popups');
assert.ok(html.includes("'Charta Principatelor (1864)': 'layer_chartaPrincipatelor'"), 'layer-info title→key mapping for Charta');
assert.ok(html.includes("'Mieg (1778)': 'layer_mieg'"), 'layer-info title→key mapping for Mieg');
assert.ok(html.includes('Library of Congress'), 'austro info button credits the Library of Congress (archive metadata)');
console.log('  ✓ index.html (script tags, panel rows, layer-info mapping)');

// ── 4. Premium gating: subscriptions wrapper + vertical slider map ──
assert.ok(subscriptions.includes("'toggleChartaPrincipatelorMap'"), 'subscriptions.js wraps toggleChartaPrincipatelorMap (premium-only ON)');
assert.ok(subscriptions.includes("'toggleMiegMap'"), 'subscriptions.js wraps toggleMiegMap (premium-only ON)');
assert.match(verticalOpacity, /chartaPrincipatelorMapOpacitySlider:\s*'chartaPrincipatelorMapToggle'/,
    'vertical opacity control maps the Charta slider');
assert.match(verticalOpacity, /miegMapOpacitySlider:\s*'miegMapToggle'/,
    'vertical opacity control maps the Mieg slider');
console.log('  ✓ premium gating (subscriptions wrapper, vertical slider map)');

// ── 5. i18n keys (en + ro; other locales fall back to en) ────────────
assert.match(translations, /layer_chartaPrincipatelor:\s*'Charta of the United Principalities of Romania \(1864\)'/, 'en key for Charta Principatelor (1864)');
assert.match(translations, /layer_chartaPrincipatelor:\s*'Charta Principatelor \(1864\)'/, 'ro key for Charta Principatelor (1864)');
assert.match(translations, /layer_mieg:\s*'Mieg \(1778\)'/, 'en/ro key for Mieg (1778)');
assert.match(translations, /layer_galicia1855:\s*'Kummerer \(1855\)'/, 'en/ro key for Kummerer (1855)');
assert.match(translations, /layer_austrohu:\s*'Austro-Ungaria sec\. XIX'/, 'ro key for Austro-Ungaria sec. XIX');
console.log('  ✓ translations (layer_chartaPrincipatelor, layer_mieg)');

// ── 6. 3D: pmtiles:// protocol registration ─────────────────────────
const terrain3d = read('js/map3d-terrain.js');
assert.ok(terrain3d.includes('new pmtilesLib.Protocol()'), 'map3d-terrain.js builds the vendored Protocol');
assert.ok(terrain3d.includes("maplibre.addProtocol('pmtiles', pmtilesProtocol.tile)"),
    'map3d-terrain.js registers the pmtiles:// protocol');
assert.ok(terrain3d.includes('DetectLabPMTiles.sources()'),
    'the 3D protocol shares the 2D adapter\'s archive instances (one header fetch per archive)');
console.log('  ✓ 3D terrain (pmtiles:// protocol, shared archive cache)');

// ── 7. Panel-row previews read tiles out of the archives ────────────
const panelRows = read('js/layer-panel-rows.js');
assert.match(panelRows, /def\.kind === 'pmtiles'/, 'layer-panel-rows.js has the pmtiles preview branch');
assert.ok(panelRows.includes('READY_BLOBS'), 'preview loader caches resolved blob URLs per pseudo-URL');
assert.ok(panelRows.includes('tileBlobUrl'), 'preview loader resolves tiles through DetectLabPMTiles.tileBlobUrl');
assert.ok(panelRows.includes('premium.charta-principatelor') && panelRows.includes('premium.mieg'),
    'preview anchors exist for the two new layers');
console.log('  ✓ layer-panel-rows.js previews (pmtiles pseudo-URLs → blob URLs)');

// ── 8. Service worker: precache + Range passthrough ─────────────────
const sw = read('sw.js');
assert.ok(sw.includes('detectlab-v424-coverage-low-zoom'), 'CACHE_NAME bumped for the PMTiles release');
assert.ok(sw.includes("'js/vendor/pmtiles.js'"), 'sw.js pre-caches the vendored pmtiles build');
assert.ok(sw.includes("'js/pmtiles-layer.js?v=20261230-coverage-low-zoom'"), 'sw.js pre-caches the PMTiles adapter');
for (const asset of ['layer-registry', 'map-app', 'translations', 'subscriptions', 'offline-maps', 'vertical-opacity-control', 'map3d-terrain', 'layer-panel-rows']) {
    assert.ok(html.includes(`js/${asset}.js?v=20261230-coverage-low-zoom`), 'index.html retags js/' + asset + '.js for the PMTiles release');
    assert.ok(sw.includes(`'js/${asset}.js?v=20261230-coverage-low-zoom'`), 'sw.js pre-caches js/' + asset + '.js with the release tag');
}
assert.match(sw, /\\\.pmtiles\$\/i\.test\(requestURL\.pathname\)\s*\)\s*return;/,
    'sw.js passes .pmtiles Range requests straight to the network (never cached)');
console.log('  ✓ service worker (v422, precache, .pmtiles passthrough)');

// ── 9. Vendored build + adapter actually load (vm smoke) ────────────
(function vmSmoke() {
    const sandbox = {};
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.globalThis = sandbox;
    sandbox.console = console;
    vm.createContext(sandbox);
    vm.runInContext(read('js/vendor/pmtiles.js'), sandbox, { filename: 'js/vendor/pmtiles.js' });
    assert.ok(sandbox.pmtiles, 'vendored build exposes the global pmtiles');
    assert.strictEqual(typeof sandbox.pmtiles.PMTiles, 'function', 'pmtiles.PMTiles is a constructor');
    assert.strictEqual(typeof sandbox.pmtiles.Protocol, 'function', 'pmtiles.Protocol is a constructor (3D)');
    assert.strictEqual(typeof sandbox.pmtiles.bytesToHeader, 'function', 'pmtiles.bytesToHeader exists (header parser)');

    // The adapter without Leaflet must install the no-op stub, not throw —
    // map-app.js then falls back to an invisible layer instead of breaking.
    vm.runInContext(read('js/pmtiles-layer.js'), sandbox, { filename: 'js/pmtiles-layer.js' });
    assert.ok(sandbox.DetectLabPMTiles, 'adapter exposes window.DetectLabPMTiles');
    assert.strictEqual(sandbox.DetectLabPMTiles.available, false, 'adapter reports unavailable without Leaflet');
    assert.strictEqual(sandbox.DetectLabPMTiles.createLayer('https://example.invalid/x.pmtiles', {}), null,
        'stub createLayer returns null');
    assert.strictEqual(sandbox.DetectLabPMTiles.sourceFor('https://example.invalid/x.pmtiles'), null,
        'stub sourceFor returns null');
    assert.strictEqual(sandbox.DetectLabPMTiles.sources().length, 0, 'stub sources() is empty');
})();
console.log('  ✓ vendored pmtiles build + adapter load (vm smoke, stub fallback)');

// ── 10. Runtime: vendored lib + adapter read a real archive over HTTP Range ──
/* Builds a minimal PMTiles v3 fixture (clustered, gzip directory/metadata,
 * uncompressed tiles — one of them PNG bytes inside a JPEG archive, like the
 * bukowina1856 sheets), serves it from a localhost Range server, and drives
 * the adapter with a fake Leaflet/DOM. This is the one behaviour static
 * assertions cannot prove: that tiles actually come out of an archive, that
 * a missing tile is invisible-loaded rather than an error, and that the
 * GridLayer contract holds (done() only after the <img> load event — the
 * reason the upstream leafletRasterLayer could not be used). */
function buildFixtureArchive(pmtiles) {
    const jpeg = (tag) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tag), Buffer.from([0xff, 0xd9])]);
    const png = (tag) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(tag)]);
    const tiles = [
        { z: 2, x: 1, y: 1, data: jpeg('JPEG-TILE-A') },
        { z: 2, x: 2, y: 1, data: png('PNG-TILE-B') },
        { z: 2, x: 1, y: 2, data: jpeg('JPEG-TILE-C') }
    ].map(t => ({ ...t, id: pmtiles.zxyToTileId(t.z, t.x, t.y) })).sort((a, b) => a.id - b.id);
    let cursor = 0;
    for (const t of tiles) { t.offset = cursor; cursor += t.data.length; }

    const varint = (n) => {
        const out = [];
        do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 0x80; out.push(b); } while (n > 0);
        return Buffer.from(out);
    };
    /* Columnar directory, exactly as serializeIndex writes it: entry count,
     * tileId deltas, runLengths, lengths, offsets (0 after the first entry
     * means "contiguous"; otherwise the offset is stored plus one). */
    const parts = [varint(tiles.length)];
    let prevId = 0;
    for (const t of tiles) { parts.push(varint(t.id - prevId)); prevId = t.id; }
    for (const t of tiles) parts.push(varint(1));
    for (const t of tiles) parts.push(varint(t.data.length));
    for (const t of tiles) parts.push(varint(t.offset + 1));
    const rootDir = zlib.gzipSync(Buffer.concat(parts));
    const metadata = zlib.gzipSync(Buffer.from(JSON.stringify({ name: 'fixture' })));
    const tileData = Buffer.concat(tiles.map(t => t.data));

    const header = Buffer.alloc(127);
    header.write('PMTiles', 0, 'ascii');
    header.writeUInt8(3, 7);
    const u64 = (off, val) => { header.writeUInt32LE(val >>> 0, off); header.writeUInt32LE(Math.floor(val / 4294967296), off + 4); };
    const rootOff = 127, metaOff = rootOff + rootDir.length, dataOff = metaOff + metadata.length;
    u64(8, rootOff); u64(16, rootDir.length);
    u64(24, metaOff); u64(32, metadata.length);
    u64(40, 0); u64(48, 0);
    u64(56, dataOff); u64(64, tileData.length);
    u64(72, tiles.length); u64(80, tiles.length); u64(88, tiles.length);
    header.writeUInt8(1, 96);   // clustered
    header.writeUInt8(2, 97);   // internal compression: gzip
    header.writeUInt8(1, 98);   // tile compression: none
    header.writeUInt8(3, 99);   // tile type: JPEG
    header.writeUInt8(2, 100);  // minZoom
    header.writeUInt8(2, 101);  // maxZoom
    header.writeInt32LE(Math.round(-10 * 1e7), 102);
    header.writeInt32LE(Math.round(40 * 1e7), 106);
    header.writeInt32LE(Math.round(30 * 1e7), 110);
    header.writeInt32LE(Math.round(53 * 1e7), 114);
    header.writeUInt8(8, 118);
    header.writeInt32LE(Math.round(19 * 1e7), 119);
    header.writeInt32LE(Math.round(46.6 * 1e7), 123);
    return { archive: Buffer.concat([header, rootDir, metadata, tileData]), tiles };
}

const fetchGlobals = { fetch, Headers, Request, Response, URL, Blob, DecompressionStream, CompressionStream, AbortController, TextDecoder, TextEncoder, queueMicrotask, setTimeout, clearTimeout };

function loadLibAndAdapter() {
    const sb = { console, ...fetchGlobals };
    sb.window = sb; sb.self = sb; sb.globalThis = sb;
    vm.createContext(sb);
    vm.runInContext(read('js/vendor/pmtiles.js'), sb, { filename: 'js/vendor/pmtiles.js' });
    function FakeGridLayer(options) { this.options = options || {}; this._tiles = {}; }
    FakeGridLayer.prototype._removeTile = function () {};
    FakeGridLayer.extend = function (def) {
        function Ctor(options) { FakeGridLayer.call(this, options); }
        Ctor.prototype = Object.create(FakeGridLayer.prototype);
        Object.assign(Ctor.prototype, def);
        return Ctor;
    };
    sb.L = { GridLayer: FakeGridLayer };
    sb.document = {
        createElement(tag) {
            const el = {
                tag, alt: '', style: {}, _src: null, _handlers: {},
                addEventListener(ev, fn) { this._handlers[ev] = fn; },
                removeEventListener(ev) { delete this._handlers[ev]; }
            };
            Object.defineProperty(el, 'src', {
                get() { return this._src; },
                set(v) { this._src = v; queueMicrotask(() => { if (this._handlers.load) this._handlers.load(); }); }
            });
            return el;
        }
    };
    vm.runInContext(read('js/pmtiles-layer.js'), sb, { filename: 'js/pmtiles-layer.js' });
    return sb;
}

function startRangeServer(archive) {
    return new Promise(resolve => {
        const server = http.createServer((req, res) => {
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.setHeader('Access-Control-Allow-Headers', 'range');
            res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length');
            const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
            if (m) {
                const start = Number(m[1]);
                const end = m[2] === '' ? archive.length - 1 : Math.min(Number(m[2]), archive.length - 1);
                const slice = archive.subarray(start, end + 1);
                res.writeHead(206, {
                    'Content-Type': 'application/vnd.pmtiles',
                    'Content-Range': 'bytes ' + start + '-' + end + '/' + archive.length,
                    'Content-Length': slice.length, 'Accept-Ranges': 'bytes'
                });
                return res.end(slice);
            }
            res.writeHead(200, { 'Content-Type': 'application/vnd.pmtiles', 'Content-Length': archive.length });
            res.end(archive);
        });
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}

(async function runtimeProbe() {
    const probeSandbox = loadLibAndAdapter();
    const { archive, tiles } = buildFixtureArchive(probeSandbox.pmtiles);
    const server = await startRangeServer(archive);
    const url = 'http://127.0.0.1:' + server.address().port + '/fixture.pmtiles';
    try {
        const lib = probeSandbox.pmtiles;
        const source = new lib.PMTiles(url);
        const header = await source.getHeader();
        assert.strictEqual(header.tileType, 3, 'fixture header tileType is JPEG');
        assert.strictEqual(header.minZoom, 2, 'fixture header minZoom');
        assert.ok(Math.abs(header.minLon - (-10)) < 1e-6 && Math.abs(header.maxLat - 53) < 1e-6, 'fixture header bounds');
        const jpegTile = tiles.find(t => t.x === 1 && t.y === 1).data;
        const pngTile = tiles.find(t => t.x === 2 && t.y === 1).data;
        assert.ok(Buffer.from((await source.getZxy(2, 1, 1)).data).equals(jpegTile), 'Range read returns the exact JPEG tile bytes');
        assert.ok(Buffer.from((await source.getZxy(2, 2, 1)).data).equals(pngTile), 'Range read returns the exact PNG tile bytes');
        assert.strictEqual(await source.getZxy(2, 3, 3), undefined, 'missing tile reads as undefined');

        const api = probeSandbox.DetectLabPMTiles;
        assert.strictEqual(api.available, true, 'adapter available with Leaflet present');
        assert.strictEqual(api._sniffMime(jpegTile), 'image/jpeg', 'sniffMime sees JPEG magic');
        assert.strictEqual(api._sniffMime(pngTile), 'image/png', 'sniffMime sees PNG magic inside a JPEG archive');
        assert.strictEqual(api.sourceFor(url), api.sourceFor(url), 'one shared archive instance per URL');
        assert.strictEqual(api.sources().length, 1, 'sources() lists the shared instance (3D protocol hands these over)');
        const blobUrl = await api.tileBlobUrl(url, 2, 1, 1);
        assert.ok(typeof blobUrl === 'string' && blobUrl.startsWith('blob:'), 'tileBlobUrl resolves a present tile to a blob URL');
        assert.strictEqual(await api.tileBlobUrl(url, 2, 3, 3), null, 'tileBlobUrl resolves a missing tile to null');

        const layer = api.createLayer(url, { pane: 'pane_test', dlDefId: 'premium.test' });
        assert.strictEqual(layer._dlDefId, 'premium.test', 'createLayer stamps _dlDefId for the mirror/guard');
        const delegate = Object.create(api.Layer.prototype);
        delegate.options = layer.options;
        const doneCalls = [];
        const el = delegate.createTile({ z: 2, x: 1, y: 1 }, (err, elm) => doneCalls.push({ err, elm }));
        assert.strictEqual(doneCalls.length, 0, 'done() is NOT called before the tile image loads');
        await new Promise(r => setTimeout(r, 400));
        assert.strictEqual(doneCalls.length, 1, 'done() fires once the tile image loads');
        assert.strictEqual(doneCalls[0].err, undefined, 'loaded tile settles without error');
        assert.strictEqual(doneCalls[0].elm, el, 'done() receives the tile element');
        assert.ok(el.src && el.src.startsWith('blob:'), 'the tile img carries the archive blob URL');

        const missCalls = [];
        const missEl = delegate.createTile({ z: 2, x: 3, y: 3 }, (err, elm) => missCalls.push({ err, elm }));
        await new Promise(r => setTimeout(r, 400));
        assert.strictEqual(missCalls.length, 1, 'missing tile still settles done()');
        assert.strictEqual(missCalls[0].err, undefined, 'missing tile is invisible-loaded, not an error (ragged sheet edge)');
        assert.strictEqual(missEl.style.display, 'none', 'missing tile is hidden');
    } finally {
        server.close();
    }
    console.log('  ✓ runtime Range reads: header/tile bytes, missing-tile rule, load-gated done()');
    console.log('OK — PMTiles premium historical maps wired correctly.');
})().catch(err => {
    console.error('FAIL — PMTiles runtime probe:', err && err.stack || err);
    process.exit(1);
});
