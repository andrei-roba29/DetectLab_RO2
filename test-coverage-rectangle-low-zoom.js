// The red "where is this map" extension frame is a LOW-ZOOM indicator only:
// it appears while the premium layer is on and tiles for the current zoom do
// NOT exist (z < coverageMinZoom). Once tiles exist — including above the
// archive's native max zoom, where Leaflet scales the last native level and
// the sheet stays visible — the frame must stay hidden over the basemap.
const assert = require('assert');
const fs = require('fs');

const app = fs.readFileSync('js/map-app.js', 'utf8');

assert.ok(!/coverageMaxZoom/.test(app),
    'no coverageMaxZoom: the red frame must never reappear above the native zoom ceiling');

// Extract the real visibility function from map-app.js.
const fnStart = app.indexOf('window.updatePremiumMapCoverageVisibility = function()');
const fnEnd = app.indexOf("map.on('zoomend', window.updatePremiumMapCoverageVisibility);");
assert.ok(fnStart > -1 && fnEnd > fnStart, 'updatePremiumMapCoverageVisibility found');
const fnSource = app.slice(fnStart, fnEnd);
assert.ok(app.slice(fnEnd).includes("map.on('layerremove'"),
    'coverage visibility also refreshes when a premium layer is removed');

// Parse the real per-map zoom windows from premiumMapCoverageBounds.
const blockStart = app.indexOf('var premiumMapCoverageBounds = {');
const blockEnd = app.indexOf('\n            };', blockStart);
assert.ok(blockStart > -1 && blockEnd > blockStart, 'premiumMapCoverageBounds found');
const boundsSource = app.slice(blockStart, blockEnd);
const entries = {};
const entryRe = /^\s{16}(\w+):\s*\{([\s\S]*?)^\s{16}\}/gm;
let m;
while ((m = entryRe.exec(boundsSource)) !== null) {
    const key = m[1];
    const body = m[2];
    if (/noCoverageRect:\s*true/.test(body)) continue;
    const layerVar = (body.match(/layerVar:\s*'(\w+)'/) || [])[1];
    const minZoom = (body.match(/coverageMinZoom:\s*(\d+)/) || [])[1];
    assert.ok(layerVar, key + ' has a layerVar');
    entries[key] = { layerVar: layerVar, coverageMinZoom: minZoom === undefined ? 8 : Number(minZoom) };
}
assert.ok(Object.keys(entries).length >= 30, 'parsed the premium coverage table');

// Named in the user's report + a few other per-map zoom windows.
for (const key of ['austrohu', 'chartaPrincipatelor', 'mieg', 'transylvania1859',
                   'galicia1855', 'ukOsLondon1893', 'ukBaire1940', 'vegfpPpi']) {
    assert.ok(entries[key], 'coverage entry present for ' + key);
}
assert.strictEqual(entries.austrohu.coverageMinZoom, 0);
assert.strictEqual(entries.chartaPrincipatelor.coverageMinZoom, 1);
assert.strictEqual(entries.mieg.coverageMinZoom, 1);
assert.strictEqual(entries.transylvania1859.coverageMinZoom, 7);

// Run the real function against a fake map whose rectangles add/remove like Leaflet.
function runCoverageSim(zoom, layerOn) {
    const win = {};
    const premiumMapCoverageBounds = {};
    const premiumMapCoveragePolygons = {};
    const layersOnMap = new Set();
    const shown = new Set();
    for (const [key, cfg] of Object.entries(entries)) {
        win[cfg.layerVar] = { __id: cfg.layerVar };
        if (layerOn) layersOnMap.add(cfg.layerVar);
        premiumMapCoverageBounds[key] = { layerVar: cfg.layerVar, coverageMinZoom: cfg.coverageMinZoom };
        const polygon = { __id: 'rect_' + key, added: false };
        polygon.addTo = function () { this.added = true; shown.add(key); return this; };
        premiumMapCoveragePolygons[key] = polygon;
    }
    const map = {
        getZoom() { return zoom; },
        hasLayer(l) { return layersOnMap.has(l.__id) || !!l.added; },
        removeLayer(l) { l.added = false; shown.delete(l.__id.slice(5)); }
    };
    // eslint-disable-next-line no-new-func
    const runner = new Function('window', 'map', 'premiumMapCoverageBounds', 'premiumMapCoveragePolygons',
        fnSource + '\nwindow.updatePremiumMapCoverageVisibility();');
    runner(win, map, premiumMapCoverageBounds, premiumMapCoveragePolygons);
    return shown;
}

// Every configured map: frame only below its first native zoom, at every zoom 0..20.
for (let z = 0; z <= 20; z++) {
    const shown = runCoverageSim(z, true);
    for (const [key, cfg] of Object.entries(entries)) {
        const expected = z < cfg.coverageMinZoom;
        assert.strictEqual(shown.has(key), expected,
            key + ' red extension frame at z' + z + ' (first native z' + cfg.coverageMinZoom + ', expected ' + expected + ')');
    }
    assert.strictEqual(runCoverageSim(z, false).size, 0,
        'no red frame at z' + z + ' when the layer is off');
}

// The reported maps stay free of the red frame at and above their native zoom
// ranges (Austro-Ungaria z14, Charta z11, Mieg z15), where tiles are scaled.
for (const [key, min] of [['austrohu', 0], ['chartaPrincipatelor', 1], ['mieg', 1]]) {
    for (let z = min; z <= 20; z++) {
        assert.strictEqual(runCoverageSim(z, true).has(key), false,
            key + ' has no red frame at z' + z);
    }
}

// Zooming out from a high zoom brings the low-zoom placeholder back only once
// the map drops below its first tile level.
const chartaLow = [0, 1, 10, 11, 12, 15, 20, 5, 1, 0].map(z => ({ z, shown: runCoverageSim(z, true).has('chartaPrincipatelor') }));
assert.deepStrictEqual(chartaLow.map(x => x.shown), [true, false, false, false, false, false, false, false, false, true],
    'Charta Principatelor frame is shown only at z0, never at higher zooms');

console.log('OK — red extension frame only at low zooms where map tiles are missing.');
