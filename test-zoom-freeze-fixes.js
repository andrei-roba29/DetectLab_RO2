#!/usr/bin/env node
'use strict';
/* Regression tests for the v420 zoom-in UI freeze fixes:
 *   1. js/hist-shift.js: layeradd/layerremove coalescing, non-target fast skip,
 *      collectLeaves deduplication, and defOf() caching.
 *   2. js/geopackage-reader.js + js/romania-heritage.js: time-sliced WKB decode
 *      yielding, mid-polygon abort on stale views, decoded feature LRU cache,
 *      and skipping re-queries when zooming strictly inside a complete bbox.
 *   3. js/patrimoniu-clustering.js: integer-keyed Map + inlined BFS parity and
 *      negative/large coordinates.
 *   4. js/lidar-photo-filter.js: cached ancestor tile paint in composeParents,
 *      invalidation on update(), and effect() output parity.
 *   5. js/map-app.js: L.RotatedImageOverlay viewport clipping, off-screen hide,
 *      and rAF coalescing for zoomend+moveend; static checks for OSM Places,
 *      Patrimoniu polygon diffing, and UAT willReadFrequently.
 *   6. index.html / sw.js: matching v20261215-zoom-freeze-fix tags + v420 cache.
 *
 * Run: node test-zoom-freeze-fixes.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = rel => fs.readFileSync(path.join(__dirname, rel), 'utf8');
const TAG = '20261215-zoom-freeze-fix';

async function testHistShift() {
    let matchCalls = 0;
    const layers = [];
    const handlers = {};
    const group = { options: {}, _layers: [], eachLayer(fn) { for (const l of this._layers) fn(l); } };
    const tile = { _url: 'https://tiles.example/{z}/{x}/{y}.png', options: { pane: 'tilePane' } };
    const histTile = { _url: 'https://hist.example/{z}/{x}/{y}.png', options: { pane: 'pane_austrian', layers: 'austrian' } };
    layers.push(group, tile, histTile);

    let eachLayerCalls = 0;
    const panes = {
        pane_austrian: { style: { zIndex: '640' }, classList: { add() {}, remove() {} } },
        tilePane: { style: { zIndex: '200' }, classList: { add() {}, remove() {} } }
    };
    const map = {
        getContainer() { return { addEventListener() {}, classList: { toggle() {} } }; },
        on(ev, fn) { ev.split(' ').forEach(e => (handlers[e] = handlers[e] || []).push(fn)); },
        eachLayer(fn) { eachLayerCalls++; layers.forEach(fn); },
        getPane(n) { return panes[n] || null; },
        getZoom: () => 12
    };
    const win = {
        _dlMap: map,
        L: { ImageOverlay: class {} },
        DetectLabLayers: {
            matchDef(probe) {
                matchCalls++;
                return probe.layers === 'austrian'
                    ? { id: 'hist.austrian', group: 'hist-free', title: { ro: 'Austriacă' } }
                    : null;
            }
        },
        setInterval: () => 0, clearInterval() {}, setTimeout, clearTimeout, queueMicrotask
    };
    const sb = { window: win, globalThis: win, document: { readyState: 'complete', documentElement: { lang: 'ro' }, addEventListener() {} }, console };
    vm.createContext(sb);
    vm.runInContext(read('js/hist-shift.js'), sb, { filename: 'js/hist-shift.js' });

    const initialMatches = matchCalls;
    const initialScans = eachLayerCalls;
    assert.equal(initialMatches, 2, 'initial discover resolves each distinct tile layer once');

    // Adding 1000 plain vector leaves (markers/polygons/tooltips) must not scan or matchDef.
    for (let i = 0; i < 1000; i++) {
        const poly = { options: { pane: 'pane_patrimoniu' } };
        group._layers.push(poly);
        layers.push(poly);
        handlers.layeradd.forEach(fn => fn({ layer: poly }));
    }
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(eachLayerCalls, initialScans, 'plain vector leaf layeradd skips full map scan');
    assert.equal(matchCalls, initialMatches, 'plain vector leaf layeradd does not call matchDef');

    // Adding 500 nested GeoJSON FeatureGroups in one tick must coalesce into ONE scan,
    // and cached tile layers must NOT re-call matchDef.
    for (let i = 0; i < 500; i++) {
        const leaf = { options: { pane: 'pane_patrimoniu' } };
        const fg = { options: {}, eachLayer(fn) { fn(leaf); } };
        group._layers.push(fg);
        layers.push(fg, leaf);
        handlers.layeradd.forEach(fn => fn({ layer: fg }));
    }
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(eachLayerCalls, initialScans + 1, '500 FeatureGroup layeradds coalesce into 1 discover()');
    assert.equal(matchCalls, initialMatches, 'defOf() cache prevents redundant matchDef() on unchanged tile layers');

    // A newly added historical layer is still discovered on the next microtask.
    panes.pane_new = { style: { zIndex: '650' }, classList: { add() {}, remove() {} } };
    const newHist = { _url: 'https://hist.example/new/{z}/{x}/{y}.png', options: { pane: 'pane_new', layers: 'austrian' } };
    layers.push(newHist);
    handlers.layeradd.forEach(fn => fn({ layer: newHist }));
    await Promise.resolve();
    await Promise.resolve();
    assert.ok(win.DetectLabHistShift._state.targets.pane_new, 'new historical tile layer is discovered after microtask');
    assert.equal(matchCalls, initialMatches + 1, 'only the new tile layer triggers matchDef()');
    console.log('  ✓ hist-shift.js coalescing, fast-skip, deduplication, and defOf cache');
}

function makeGpkgLineString(count) {
    // GP header (8 bytes, flags=1 little-endian, no envelope) + WKB LineString (5 + 4 + 16*count)
    const buf = Buffer.alloc(8 + 9 + count * 16);
    buf.write('GP\x00', 0, 'latin1');
    buf[3] = 1;
    buf.writeInt32LE(3844, 4);
    let o = 8;
    buf[o++] = 1; // LE
    buf.writeUInt32LE(2, o); o += 4; // LineString
    buf.writeUInt32LE(count, o); o += 4;
    for (let i = 0; i < count; i++) {
        buf.writeDoubleLE(500000 + i, o); o += 8;
        buf.writeDoubleLE(500000 + (i % 100), o); o += 8;
    }
    return new Uint8Array(buf);
}

async function testGeoPackageAndHeritage() {
    // 1. GeoPackage async decode yielding, stale abort, and feature cache via mocked Comlink worker.
    const sqliteHeader = Buffer.alloc(100);
    sqliteHeader.write('SQLite format 3\0', 0, 'latin1');
    sqliteHeader.writeUInt16BE(4096, 16);
    const bigBlob = makeGpkgLineString(9000);
    // Construct a minimal header with envelope so reader uses the non-rtree path without shadow nodes.
    let selectFullCount = 0;
    const envelopeBuf = Buffer.alloc(8 + 32);
    envelopeBuf.write('GP\x00', 0, 'latin1');
    envelopeBuf[3] = 1 | (1 << 1); // LE + XY envelope
    envelopeBuf.writeDoubleLE(499000, 8);
    envelopeBuf.writeDoubleLE(510000, 16);
    envelopeBuf.writeDoubleLE(499000, 24);
    envelopeBuf.writeDoubleLE(501000, 32);

    const db = {
        async exec(sql) {
            if (sql.includes('PRAGMA query_only')) return [];
            if (sql.includes('gpkg_geometry_columns')) return [{ columns: ['table_name', 'column_name', 'srs_id'], values: [['areas', 'geom', 3844]] }];
            if (sql.includes('PRAGMA table_info')) return [{ columns: ['name', 'type', 'pk'], values: [['id', 'INTEGER', 1], ['geom', 'BLOB', 0]] }];
            if (sql.includes('gpkg_spatial_ref_sys')) return [{ columns: ['organization', 'organization_coordsys_id', 'definition'], values: [['EPSG', 4326, '']] }];
            if (sql.includes('sqlite_master')) return [];
            if (sql.includes('substr(')) return [{ columns: ['id', 'header'], values: [[1, new Uint8Array(envelopeBuf)]] }];
            if (sql.includes('length(')) return [{ columns: ['id', 'size'], values: [[1, bigBlob.byteLength]] }];
            selectFullCount++;
            return [{ columns: ['id', 'name', 'geom'], values: [[1, 'Apuseni', bigBlob]] }];
        }
    };

    let fakeClock = 0;
    let yields = 0;
    const gpkgWin = {
        performance: { now: () => (fakeClock += 5) },
        Comlink: {
            transferHandlers: new Map(),
            wrap: () => ({ SplitFileHttpDatabase: async () => db, getStats: async () => ({}) })
        }
    };
    const gpkgSb = {
        window: gpkgWin, globalThis: gpkgWin, console,
        Uint8Array, DataView, Map, Set, Promise, Array, Object, Number, String, Math, Error, Infinity,
        AbortController,
        Worker: class { addEventListener() {} terminate() {} },
        fetch: async () => ({ status: 206, arrayBuffer: async () => sqliteHeader.buffer.slice(sqliteHeader.byteOffset, sqliteHeader.byteOffset + 100) }),
        setTimeout: (fn, ms) => { if (ms === 0) yields++; return setTimeout(fn, 0); },
        clearTimeout
    };
    vm.createContext(gpkgSb);
    vm.runInContext(read('js/geopackage-reader.js'), gpkgSb, { filename: 'js/geopackage-reader.js' });
    const reader = await gpkgWin.DetectLabGeoPackage.open('https://example.test/a.gpkg', { workerUrl: 'w.js', wasmUrl: 'w.wasm' });

    const fc1 = await reader.features([499500, 499500, 500500, 500500], 250);
    assert.equal(fc1.features.length, 1);
    assert.equal(fc1.features[0].geometry.coordinates.length, 9000);
    assert.ok(yields >= 2, 'large WKB geometry yields cooperatively during decode (yields=' + yields + ')');
    assert.equal(selectFullCount, 1);

    // Second query for the same feature uses the decoded LRU cache (no blob re-fetch).
    const fc2 = await reader.features([499500, 499500, 500500, 500500], 250);
    assert.equal(fc2.features.length, 1);
    assert.equal(selectFullCount, 1, 'cached decoded feature skips SQLite blob SELECT');
    reader.close();

    // Mid-polygon abort when isStale becomes true during decode.
    const reader2 = await gpkgWin.DetectLabGeoPackage.open('https://example.test/a.gpkg', { workerUrl: 'w.js', wasmUrl: 'w.wasm' });
    let staleChecks = 0;
    await assert.rejects(
        () => reader2.features([499500, 499500, 500500, 500500], 250, { isStale: () => ++staleChecks >= 3 }),
        err => err && err.name === 'AbortError',
        'stale viewport aborts decoding mid-polygon with AbortError'
    );
    reader2.close();

    // 2. romania-heritage.js skips re-query when zooming strictly inside an already-complete bbox,
    //    re-queries when the previous result was truncated, and re-queries on refresh().
    const hooks = {}, members = new Set();
    let curBounds = [22, 47, 23, 48], curZoom = 9, queryCount = 0;
    const timers = new Map(); let tid = 0;
    const doc = { documentElement: { lang: 'ro' }, baseURI: 'https://test.example/', getElementById: () => null, addEventListener() {} };
    const map = {
        on(names, cb) { names.split(' ').forEach(n => { hooks[n] = cb; }); },
        getZoom: () => curZoom,
        getBounds: () => ({ getWest: () => curBounds[0], getSouth: () => curBounds[1], getEast: () => curBounds[2], getNorth: () => curBounds[3] }),
        getPane: () => ({ style: {} }), createPane() {},
        removeLayer(l) { members.delete(l); }, hasLayer: l => members.has(l)
    };
    const nextResponses = [
        { type: 'FeatureCollection', features: [{ type: 'Feature', id: 'a/1', properties: {}, geometry: null }], truncated: false },
        { type: 'FeatureCollection', features: [{ type: 'Feature', id: 'a/2', properties: {}, geometry: null }], truncated: true },
        { type: 'FeatureCollection', features: [{ type: 'Feature', id: 'a/3', properties: {}, geometry: null }], truncated: false }
    ];
    let lastQueryOpts = null;
    const hWin = {
        document: doc, _dlMap: map, console: { warn() {} },
        L: { canvas: () => ({}), geoJSON: () => ({ options: {}, addTo() { members.add(this); return this; }, clearLayers() {}, addData() {}, setStyle() {}, eachLayer() {} }) },
        Comlink: {}, proj4() {}, togglePatrimoniuLayer() {}, setPatrimoniuOpacity() {},
        DetectLabGeoPackage: {
            open: async () => ({
                close() {},
                features: async (_bbox, _limit, opts) => { queryCount++; lastQueryOpts = opts; return nextResponses.shift(); }
            })
        }
    };
    vm.runInNewContext(read('js/romania-heritage.js'), {
        window: hWin, document: doc, URL, AbortController, Uint8Array,
        clearTimeout: id => timers.delete(id), setTimeout: cb => { timers.set(++tid, cb); return tid; }
    });
    const flush = async () => { const fns = [...timers.values()]; timers.clear(); fns.forEach(f => f()); for (let i = 0; i < 10; i++) await Promise.resolve(); };
    hWin.toggleNaturalProtectedSites(true);
    await flush();
    assert.equal(queryCount, 1);
    assert.equal(typeof lastQueryOpts.isStale, 'function', 'passes isStale cancellation callback');

    // Zoom strictly inside [22,47,23,48] -> must skip re-query.
    curZoom = 12; curBounds = [22.3, 47.3, 22.6, 47.6];
    hooks.zoomend(); hooks.moveend();
    await flush();
    assert.equal(queryCount, 1, 'zooming strictly inside a complete bbox does not re-query or rebuild');

    // Explicit refresh clears coveredBbox; response is truncated.
    hWin.DetectLabRomanianHeritage.refresh();
    await flush();
    assert.equal(queryCount, 2, 'refresh() forces a re-query');

    // Zoom strictly inside a TRUNCATED bbox -> MUST re-query to reveal omitted features.
    curZoom = 14; curBounds = [22.4, 47.4, 22.5, 47.5];
    hooks.zoomend();
    await flush();
    assert.equal(queryCount, 3, 'zooming inside a truncated bbox still re-queries');
    console.log('  ✓ geopackage-reader.js yielding/cache + romania-heritage.js contained-bbox skip');
}

function testPatrimoniuClustering() {
    const sb = { window: {}, Map };
    vm.runInNewContext(read('js/patrimoniu-clustering.js'), sb);
    const PC = sb.window.DetectLabPatrimoniuClustering;
    const idx = new PC.SpatialIndex(PC.CONFIG.indexCellSizeM);
    const recs = [
        { latlng: { lat: 46.77, lng: 23.60 } },
        { latlng: { lat: 46.775, lng: 23.605 } }, // ~700 m away -> clustered at z10 (1 km)
        { latlng: { lat: 46.90, lng: 23.60 } },   // ~14 km away -> separate
        { latlng: { lat: -12.3, lng: -45.6 } },   // negative coords check
        { latlng: { lat: -12.301, lng: -45.601 } }
    ];
    recs.forEach(r => idx.add(r));
    const clusters = PC.clusterRecords(recs, 10, idx, PC.CONFIG);
    assert.equal(clusters.length, 3);
    assert.deepEqual(Array.from(clusters, c => c.count).sort(), [1, 2, 2]);
    // Also verify batch isolation (only subset passed with global index).
    const sub = PC.clusterRecords([recs[0], recs[2]], 10, idx, PC.CONFIG);
    assert.equal(sub.length, 2, 'batch marker keeps unrequested neighbors out of clusters');
    console.log('  ✓ patrimoniu-clustering.js numeric-key Map + inlined BFS');
}

async function testLidarPhotoFilter() {
    let putCalls = 0;
    const makeCanvas = () => ({
        width: 0, height: 0,
        getContext: () => ({
            drawImage() {},
            putImageData() { putCalls++; },
            getImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(200) })
        })
    });
    const captured = {};
    function GridLayer() {}
    GridLayer.prototype.addTo = function () { return this; };
    GridLayer.prototype.on = function () { return this; };
    GridLayer.prototype.getContainer = () => ({ style: {} });
    GridLayer.extend = proto => {
        captured.proto = proto;
        const Sub = function () { Object.assign(this, proto); };
        Sub.prototype = Object.create(GridLayer.prototype);
        return Sub;
    };
    const map = {
        createPane() {}, getPane: () => ({ style: {} }), getContainer: () => ({ style: {} }),
        getZoom: () => 16, on() {}, off() {}, removeLayer() {}, hasLayer: () => true, addLayer() {},
        project({ lat, lng }, z) {
            const s = 256 * 2 ** z, sin = Math.sin(lat * Math.PI / 180);
            return { x: (lng + 180) / 360 * s, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * s };
        }
    };
    const entry = { key: 'lidar.ro1m', tagKey: 'lidar.ro1m', minzoom: 16, maxzoom: 16, layer: { options: { maxNativeZoom: 16, opacity: 1 }, _tiles: {}, on() {}, off() {} } };
    const win = {
        _dlMap: map, innerWidth: 1280, addEventListener() {}, dispatchEvent() {}, setTimeout: fn => fn(),
        L: { GridLayer, circle: () => ({ addTo() { return this; } }) },
        DetectLabLidar3D: { activeLayers: () => [entry] },
        DetectLabMirror: { tileUrlFor: (_l, z, x, y) => `t://${z}/${x}/${y}` },
        DetectLabMap3D: { _fetchTile: () => new Promise(() => {}) }
    };
    let resolvePrepareFetch = true;
    win.DetectLabMap3D._fetchTile = url => resolvePrepareFetch ? Promise.resolve({ data: new ArrayBuffer(8) }) : new Promise(() => {});
    vm.runInNewContext(read('js/lidar-photo-filter.js'), {
        window: win, document: { createElement: makeCanvas }, console,
        CustomEvent: class {}, Map, Set, WeakMap, Math, Number, Promise, String, Array, Object, JSON, Error, Infinity,
        Uint8ClampedArray, Float32Array, Float64Array, ArrayBuffer,
        ImageData: class { constructor(w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); } },
        Blob: class {},
        createImageBitmap: () => Promise.resolve({ width: 256, height: 256, close() {} }),
        AbortController: class { constructor() { this.signal = { aborted: false, addEventListener() {} }; } abort() { this.signal.aborted = true; } },
        requestAnimationFrame: () => 0, setTimeout, clearTimeout, queueMicrotask: fn => fn()
    });
    const api = win.DLPhotoFilter;
    // Effect parity spot checks
    assert.deepEqual(Array.from(api._test.effect(100, 90, 80, 3, 4, 'slope')), [60]);
    assert.deepEqual(Array.from(api._test.effect(100, 90, 80, 3, 4, 'mstp')), [148, 148, 108]);

    await api.prepare('ro1m', { lat: 46.77, lng: 23.6 }, 'hillshade', {});
    resolvePrepareFetch = false;
    putCalls = 0;
    const p16 = map.project({ lat: 46.77, lng: 23.6 }, 16);
    const px = Math.floor(p16.x / 256), py = Math.floor(p16.y / 256);
    const inst = Object.assign(Object.create(GridLayer.prototype), captured.proto);
    // All 4 z17 children share ONE z16 parent tile -> paint() must run ONCE, not 4 times.
    for (let dx = 0; dx < 2; dx++) for (let dy = 0; dy < 2; dy++) {
        inst.createTile({ z: 17, x: px * 2 + dx, y: py * 2 + dy }, () => {});
    }
    assert.equal(putCalls, 1, '4 sibling deep-zoom tiles paint their shared ancestor once (got ' + putCalls + ')');
    // Updating filter controls invalidates the parent cache.
    api.update('slope', { contrast: 15 });
    inst.createTile({ z: 17, x: px * 2, y: py * 2 }, () => {});
    assert.equal(putCalls, 2, 'update() invalidates cached painted parent tile');
    console.log('  ✓ lidar-photo-filter.js cached ancestor paint + update() invalidation');
}

function testRotatedImageOverlayAndWiring() {
    const mapApp = read('js/map-app.js');
    const start = mapApp.indexOf('L.RotatedImageOverlay = L.Layer.extend({');
    const end = mapApp.indexOf('L.rotatedImageOverlay = function', start);
    assert.ok(start > 0 && end > start, 'L.RotatedImageOverlay definition found');

    let rafQueue = [];
    let drawCalls = 0;
    const canvases = [];
    const sb = {
        L: {
            Layer: { extend: proto => function (...a) { Object.assign(this, proto); this.initialize(...a); } },
            latLngBounds: (sw, ne) => ({
                getSouthWest: () => sw, getNorthEast: () => ne,
                getCenter: () => ({ lat: (sw.lat + ne.lat) / 2, lng: (sw.lng + ne.lng) / 2 })
            }),
            setOptions() {}
        },
        document: {
            createElement: () => {
                const c = {
                    width: 0, height: 0, style: {},
                    getContext: () => ({
                        clearRect() {}, save() {}, restore() {}, translate() {}, rotate() {},
                        setLineDash() {}, strokeRect() {}, drawImage() { drawCalls++; }
                    })
                };
                canvases.push(c);
                return c;
            }
        },
        Image: class { set src(v) { this._src = v; } },
        Math, requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length; },
        cancelAnimationFrame: () => { rafQueue = []; }
    };
    vm.runInNewContext(mapApp.slice(start, end), sb);
    const bounds = sb.L.latLngBounds({ lat: 46, lng: 23 }, { lat: 47, lng: 24 });
    const overlay = new sb.L.RotatedImageOverlay('img.jpg', bounds, { rotation: -12 });
    const listeners = {};
    let zoomScale = 10000; // huge image (~30,000 px outer rect)
    const map = {
        _animatingZoom: false,
        getPane: () => ({ appendChild() {} }),
        getPanes: () => ({ overlayPane: { appendChild() {} } }),
        getSize: () => ({ x: 400, y: 800 }),
        containerPointToLayerPoint: () => ({ x: 0, y: 0 }),
        latLngToLayerPoint: ll => ({ x: (ll.lng - 23.5) * zoomScale, y: (46.5 - ll.lat) * zoomScale }),
        on(ev, fn, ctx) { ev.split(' ').forEach(e => (listeners[e] = listeners[e] || []).push([fn, ctx])); },
        off() {}
    };
    overlay.onAdd(map);
    overlay._imgLoaded = true;
    // zoomend + moveend in the same tick must coalesce to 1 redraw.
    listeners.zoomend.forEach(([fn, ctx]) => fn.call(ctx));
    listeners.moveend.forEach(([fn, ctx]) => fn.call(ctx));
    assert.equal(drawCalls, 0, 'redraw deferred to rAF');
    assert.equal(rafQueue.length, 1, 'zoomend + moveend coalesced into a single rAF');
    rafQueue.shift()();
    assert.equal(drawCalls, 1);
    const c = canvases[0];
    assert.ok(c.width <= 700 && c.height <= 1100, `canvas clipped to viewport+margin, got ${c.width}x${c.height}`);

    // Completely off-screen overlay hides canvas instead of allocating/drawing.
    map.containerPointToLayerPoint = () => ({ x: 999999, y: 999999 });
    overlay._redraw();
    assert.equal(c.style.display, 'none', 'off-screen overlay hides canvas');
    assert.equal(drawCalls, 1, 'off-screen overlay skips drawImage');

    // Static checks for other map-app.js + shell cache wiring
    assert.ok(mapApp.includes("_osmPlacesGroup.removeLayer(entry.marker)"), 'OSM Places prunes off-screen markers');
    assert.ok(mapApp.includes("var _heritagePolygonActive = new Map();"), 'Patrimoniu diffs active polygons in place');
    assert.ok(mapApp.includes("f._dlRepPoint = _representativePoint(f.geometry)"), 'loadSiteCircles caches representative point');
    assert.ok(mapApp.includes("getContext('2d', { willReadFrequently: true })"), 'UatCanvasLayer requests willReadFrequently');

    const index = read('index.html'), sw = read('sw.js'), heritage = read('js/romania-heritage.js');
    const cacheMatch = sw.match(/const CACHE_NAME = 'detectlab-v(\d+)-/);
    assert.ok(cacheMatch && Number(cacheMatch[1]) >= 420, 'sw cache bumped to v420+');
    assert.ok(heritage.includes(`READER_TAG = '${TAG}'`), 'romania-heritage loads updated geopackage-reader');
    for (const asset of ['js/map-app.js', 'js/romania-heritage.js', 'js/patrimoniu-clustering.js', 'js/lidar-photo-filter.js', 'js/hist-shift.js']) {
        /* map-app.js was retagged by the later PMTiles release; the rest
         * still carry this release's tag. */
        const assetTag = asset === 'js/map-app.js' ? '20261230-coverage-low-zoom' : TAG;
        assert.ok(index.includes(`${asset}?v=${assetTag}`), `index.html loads ${asset}?v=${assetTag}`);
        assert.ok(sw.includes(`'${asset}?v=${assetTag}'`), `sw.js precaches ${asset}?v=${assetTag}`);
    }
    assert.ok(sw.includes(`'js/geopackage-reader.js?v=${TAG}'`), 'sw.js precaches geopackage-reader');
    console.log('  ✓ L.RotatedImageOverlay viewport clipping + rAF coalescing + wiring');
}

(async () => {
    await testHistShift();
    await testGeoPackageAndHeritage();
    testPatrimoniuClustering();
    await testLidarPhotoFilter();
    testRotatedImageOverlayAndWiring();
    console.log('✅ test-zoom-freeze-fixes.js passed');
})().catch(err => { console.error(err); process.exit(1); });
