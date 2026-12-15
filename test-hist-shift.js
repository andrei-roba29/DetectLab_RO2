/* Regression: long-press move/lock for historical maps (free + premium).
 * node test-hist-shift.js */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const read = p => fs.readFileSync(path.join(__dirname, p), 'utf8');

class FakeEl {
    constructor(tag) {
        this.tagName = String(tag || 'div').toUpperCase();
        this.nodeType = 1;
        this.id = '';
        this.parentElement = null;
        this.children = [];
        this.style = {};
        this._listeners = {};
        this._qs = {};
        this._classes = new Set();
        this.checked = false; this.disabled = false; this.value = ''; this.textContent = '';
        const self = this;
        this.classList = {
            add(c) { self._classes.add(c); },
            remove(c) { self._classes.delete(c); },
            toggle(c, force) { if (force) self._classes.add(c); else self._classes.delete(c); },
            contains(c) { return self._classes.has(c); }
        };
    }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    set innerHTML(v) { this._html = v; if (v === '') this.children = []; }
    get innerHTML() { return this._html || ''; }
    appendChild(c) { c.parentElement = this; this.children.push(c); return c; }
    addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
    querySelector(sel) {
        if (!this._qs[sel]) this._qs[sel] = new FakeEl(sel.includes('select') ? 'select' : sel.includes('input') || sel.includes('toggle') ? 'input' : 'div');
        return this._qs[sel];
    }
    /* Enough of matches()/closest() for the selector shapes hist-shift uses:
       tag, .class, #id, [class*="…"], [id*="…"], comma lists. */
    matches(sel) {
        return String(sel).split(',').some(part => {
            const s = part.trim();
            if (!s) return false;
            if (s[0] === '.') return this._classes.has(s.slice(1));
            if (s[0] === '#') return this.id === s.slice(1);
            const m = s.match(/^\[(class|id)\*="([^"]*)"\]$/);
            if (m) return (m[1] === 'class' ? this.className : String(this.id)).includes(m[2]);
            return this.tagName === s.toUpperCase();
        });
    }
    closest(sel) {
        let n = this;
        while (n) { if (typeof n.matches === 'function' && n.matches(sel)) return n; n = n.parentElement; }
        return null;
    }
    fire(type, ev) { (this._listeners[type] || []).slice().forEach(fn => fn(ev)); }
}
const documentFake = {
    readyState: 'complete',
    documentElement: { lang: 'ro' },
    createElement(tag) { return new FakeEl(tag); },
    addEventListener() {}
};

const paneEls = {};
function paneEl(name, z) {
    if (!paneEls[name]) { paneEls[name] = new FakeEl('div'); paneEls[name].style.zIndex = String(z); }
    return paneEls[name];
}
let layers = [];
const container = new FakeEl('div');
const dragging = {
    _on: true,
    enabled() { return this._on; },
    disable() { this._on = false; },
    enable() { this._on = true; }
};
const mapHandlers = {};
let mapZoom = 12;
const map = {
    dragging,
    getContainer() { return container; },
    getZoom() { return mapZoom; },
    eachLayer(fn) { layers.slice().forEach(fn); },
    getPane(name) { return paneEls[name] || null; },
    on(evt, fn) { evt.split(' ').forEach(e => { (mapHandlers[e] = mapHandlers[e] || []).push(fn); }); },
    fire(evt, data) { (mapHandlers[evt] || []).slice().forEach(fn => fn(data || {})); }
};
function tileLayer(pane, layersOpt, z) {
    paneEl(pane, z);
    return { options: { pane, layers: layersOpt }, _url: 'https://wms.example.org/wms', getTileUrl() { return 'x'; } };
}
const premiumWig = tileLayer('pane_wig100k', 'ihpan:wig100k_3857', 659);
let requestedBounds;
Object.assign(premiumWig, {
    _map: map, _tileZoom: 12,
    _getTiledPixelBounds() { return { min: { x: 100, y: 200 }, max: { x: 1100, y: 900 } }; },
    _update() { requestedBounds = this._getTiledPixelBounds(); }
});
const freeAustrian = tileLayer('pane_austrian', 'austrian', 640);
const baseLayer = tileLayer('pane_satellite', '', 200);
layers = [baseLayer, freeAustrian, premiumWig];

const DEFS = {
    'ihpan:wig100k_3857': { id: 'cenagis.wig100k', group: 'hist-premium', title: { ro: 'WIG 1:100 000', en: 'WIG 1:100,000' } },
    'austrian': { id: 'hist.austrian', group: 'hist-free', title: { ro: 'Harta Austriacă', en: 'Austrian Map' } }
};
const store = {};
const shiftEvents = [];
const win = {
    _dlMap: map,
    _currentLang: 'ro',
    L: { ImageOverlay: class ImageOverlay {} },
    DetectLabLayers: {
        get(id) { return Object.values(DEFS).find(d => d.id === id) || null; },
        matchDef(probe) { return DEFS[probe.layers] || null; }
    },
    localStorage: {
        getItem(k) { return store[k] || null; },
        setItem(k, v) { store[k] = v; }
    },
    CustomEvent: class FakeCustomEvent { constructor(type, options) { this.type = type; this.detail = options && options.detail; } },
    dispatchEvent(event) { shiftEvents.push(event); return true; },
    setTimeout, clearTimeout, setInterval, clearInterval
};
const sandbox = { window: win, document: documentFake, console };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(read('js/hist-shift.js'), sandbox, { filename: 'js/hist-shift.js' });
const HS = win.DetectLabHistShift;
assert.ok(HS, 'DetectLabHistShift exported');

// Persisted offsets must be visible to the mirror even when hist-shift.js is
// loaded after the 3D deck has already created a cached descriptor.
const restoredWin = Object.assign({}, win, {
    _dlMap: null,
    setInterval() { return 0; },
    clearInterval() {},
    localStorage: {
        getItem(k) { return k === 'dlHistShift.v1' ? JSON.stringify({ pane_austrian: { x: 125, y: -75 } }) : null; },
        setItem() {}
    }
});
const restoredSandbox = { window: restoredWin, document: documentFake, console };
restoredSandbox.globalThis = restoredSandbox;
vm.createContext(restoredSandbox);
vm.runInContext(read('js/hist-shift.js'), restoredSandbox, { filename: 'js/hist-shift-restored.js' });
assert.strictEqual(restoredWin.DetectLabHistShift.getOffset('pane_austrian').x, 125);
assert.ok(restoredWin.DetectLabHistShift.getRevision() > 0,
    'an existing non-zero saved offset seeds a non-zero mirror revision');

(async function () {
    // Discovery: free + premium historical layers, basemap excluded, topmost first
    const targets = HS.activeTargets();
    assert.strictEqual(targets.length, 2, 'free + premium discovered, basemap excluded: ' + JSON.stringify(targets));
    assert.strictEqual(targets[0].pane, 'pane_wig100k', 'topmost (highest pane z) selected first');
    assert.strictEqual(targets[1].defId, 'hist.austrian');
    console.log('  ✓ free + premium historical layers discovered from the live map');

    // The historical-map alignment range is doubled from 6 km to 12 km.
    assert.strictEqual(HS.MAX_OFFSET_M, 12000, 'alignment range doubled to 12 km');
    const revisionBefore = HS.getRevision();
    const eventCountBeforeMove = shiftEvents.length;
    const larger = HS.setOffset('pane_wig100k', 8000, 0);
    assert.strictEqual(JSON.stringify(larger), JSON.stringify({ x: 8000, y: 0 }),
        'a correction beyond the old 6 km cap is accepted');
    assert.ok(HS.getRevision() > revisionBefore, 'a real offset change increments the mirror revision');
    assert.strictEqual(shiftEvents.length, eventCountBeforeMove + 1,
        'a real offset change notifies an open 3D mirror');
    assert.strictEqual(shiftEvents[eventCountBeforeMove].type, 'detectlab:historical-shift');
    assert.strictEqual(shiftEvents[eventCountBeforeMove].detail.pane, 'pane_wig100k');
    assert.strictEqual(shiftEvents[eventCountBeforeMove].detail.revision, HS.getRevision());
    const shiftPx = 8000 / (156543.03392804097 / 2 ** 12);
    assert.ok(Math.abs(requestedBounds.min.x - (100 - shiftPx)) < 1e-5, 'shift fetches exposed tiles without panning');
    premiumWig._tileZoom = 14;
    const zoomBounds = premiumWig._getTiledPixelBounds();
    assert.ok(Math.abs(zoomBounds.max.x - (1100 - shiftPx * 4)) < 1e-5, 'zoom requests source pixels at tile zoom');
    assert.strictEqual(zoomBounds.min.y, 200);
    premiumWig._tileZoom = 12;
    const revisionAfterMove = HS.getRevision();
    HS.setOffset('pane_wig100k', 8000, 0);
    assert.strictEqual(HS.getRevision(), revisionAfterMove, 'writing the same offset does not churn the mirror revision');
    assert.strictEqual(shiftEvents.length, eventCountBeforeMove + 1,
        'writing the same offset does not send a redundant 3D notification');
    assert.strictEqual(JSON.stringify(JSON.parse(store['dlHistShift.v1'])['pane_wig100k']),
        JSON.stringify(larger), 'larger correction persists without truncation');
    const diagonal = HS.setOffset('pane_wig100k', -12000, 16000);
    assert.ok(Math.abs(diagonal.x + 7200) < 1e-9 && Math.abs(diagonal.y - 9600) < 1e-9,
        'diagonal clamp preserves direction and caps magnitude at 12 km, not individual axes');
    for (const file of ['index.html', 'sw.js']) {
        assert.ok(read(file).includes('js/hist-shift.js?v=20261215-zoom-freeze-fix'),
            file + ' loads the extended-range module');
    }

    // Excessive offsets are still capped at MAX_OFFSET_M.
    const clamped = HS.setOffset('pane_wig100k', 20000, 0);
    assert.ok(Math.abs(Math.hypot(clamped.x, clamped.y) - HS.MAX_OFFSET_M) < 1e-9, 'offset clamped to 12 km');
    HS.setOffset('pane_wig100k', 100, -50);
    const saved = JSON.parse(store['dlHistShift.v1']);
    assert.strictEqual(JSON.stringify(saved['pane_wig100k']), JSON.stringify({ x: 100, y: -50 }), 'offset persisted to localStorage');
    const mpp = 156543.03392 / Math.pow(2, 12);
    const shiftedPane = paneEls['pane_wig100k'];
    assert.ok(shiftedPane.style.transform.includes('translate(' + (100 / mpp).toFixed(1) + 'px'),
        'metre offset becomes a pixel pane transform at current zoom: ' + shiftedPane.style.transform);

    const mpp13 = 156543.03392 / Math.pow(2, 13);
    map.fire('zoomanim', { zoom: 13 });
    assert.ok(shiftedPane.classList.contains('hist-shift-zooming'),
        'animated Leaflet zoom marks shifted panes for the matching CSS transition');
    assert.ok(shiftedPane.style.transform.includes('translate(' + (100 / mpp13).toFixed(1) + 'px'),
        'zoomanim targets the offset in pixels for the destination zoom before zoomend');
    mapZoom = 13;
    map.fire('zoomend');
    assert.ok(!shiftedPane.classList.contains('hist-shift-zooming'),
        'zoomend removes the temporary transition class after Leaflet settles');
    assert.ok(shiftedPane.style.transform.includes('translate(' + (100 / mpp13).toFixed(1) + 'px'),
        'settled pane offset agrees with the animated destination');

    const pinchZoom = 13.5;
    const mppPinch = 156543.03392 / Math.pow(2, pinchZoom);
    mapZoom = pinchZoom;
    map.fire('zoom', { pinch: true });
    assert.ok(!shiftedPane.classList.contains('hist-shift-zooming'),
        'live pinch zoom updates immediately without a competing CSS transition');
    assert.ok(shiftedPane.style.transform.includes('translate(' + (100 / mppPinch).toFixed(1) + 'px'),
        'live pinch zoom scales the offset at the current fractional zoom');
    const mpp14 = 156543.03392 / Math.pow(2, 14);
    map.fire('zoomanim', { zoom: 14 });
    assert.ok(shiftedPane.classList.contains('hist-shift-zooming'),
        'pinch settle uses the regular transition to the snapped zoom level');
    assert.ok(shiftedPane.style.transform.includes('translate(' + (100 / mpp14).toFixed(1) + 'px'),
        'pinch settle targets the final zoom offset');
    mapZoom = 14;
    map.fire('zoomend');
    mapZoom = 12;
    map.fire('zoomend');
    console.log('  ✓ offset clamped, persisted, and held at the same projected position through zoom transitions');

    // Long-press reveals the panel/switch
    const tileTarget = new FakeEl('div');
    container.fire('pointerdown', { isPrimary: true, pointerId: 1, clientX: 100, clientY: 100, target: tileTarget });
    await new Promise(r => setTimeout(r, HS.LONG_PRESS_MS + 80));
    const panel = HS._state.panel;
    assert.ok(panel && panel.style.display !== 'none', 'long-press shows the switch panel');
    console.log('  ✓ long-press (≈550 ms, no move) reveals the switch');

    // Switch ON: base dragging disabled, drag shifts the historical map
    assert.strictEqual(HS.setEnabled(true), true);
    assert.strictEqual(map.dragging.enabled(), false, 'base map drag locked while moving historical map');
    container.fire('pointerdown', { isPrimary: true, pointerId: 2, clientX: 100, clientY: 100, target: tileTarget });
    container.fire('pointermove', { pointerId: 2, clientX: 105, clientY: 100 });
    container.fire('pointerup', { pointerId: 2 });
    const moved = HS.getOffset(HS._state.selectedPane);
    assert.ok(Math.abs(moved.x - (100 + 5 * mpp)) < 0.01 && Math.abs(moved.y - (-50)) < 0.01,
        '5 px drag shifts overlay by 5 px worth of metres: ' + JSON.stringify(moved));
    console.log('  ✓ switch ON: drag moves the historical map, not the base');

    // A huge drag still cannot lose the map
    container.fire('pointerdown', { isPrimary: true, pointerId: 3, clientX: 0, clientY: 0, target: tileTarget });
    container.fire('pointermove', { pointerId: 3, clientX: 100000, clientY: 0 });
    container.fire('pointerup', { pointerId: 3 });
    const hugeDragOffset = HS.getOffset(HS._state.selectedPane);
    assert.ok(Math.abs(Math.hypot(hugeDragOffset.x, hugeDragOffset.y) - HS.MAX_OFFSET_M) < 1e-9,
        'huge drag reaches the 12 km limit without exceeding it');
    console.log('  ✓ excessive drags are clamped — the sheet cannot be lost');

    // Lock: switch OFF keeps the position, base dragging returns
    const lockedAt = HS.getOffset(HS._state.selectedPane);
    assert.strictEqual(HS.setEnabled(false), false);
    assert.strictEqual(map.dragging.enabled(), true, 'base map drag restored on lock');
    assert.strictEqual(JSON.stringify(HS.getOffset(HS._state.selectedPane)), JSON.stringify(lockedAt), 'lock keeps the current position');
    HS.reset(HS._state.selectedPane);
    assert.strictEqual(JSON.stringify(HS.getOffset(HS._state.selectedPane)), JSON.stringify({ x: 0, y: 0 }), 'reset returns to true position');
    console.log('  ✓ lock keeps position; reset restores true position');

    // ── Regression: the layer's slider added on the main screen ──
    // js/vertical-opacity-control.js puts state classes on <body> while a
    // mirror is on screen — `vo-josephine-docked` when the Josephine
    // historical map's slider is docked, `layer-dock-open` for a distance
    // dock — and js/map-app.js adds `transp-panel-open`. isUiTarget() used
    // to run an unbounded closest('[class*="dock"], [class*="panel"], …'),
    // which matched <body> itself for every map target: with the slider on
    // screen the long-press never started, the „Mută harta istorică" panel
    // never appeared, and move-mode drags never began. The UI test must
    // stop at the map container.
    if (HS._state.press) container.fire('pointerup', { pointerId: HS._state.press.id });
    assert.ok(!HS._state.press, 'no stale press entering the docked-slider scenario');
    const bodyEl = new FakeEl('body');
    const frameEl = new FakeEl('div'); frameEl.className = 'map-frame';
    bodyEl.appendChild(frameEl); frameEl.appendChild(container);
    const tileInMap = new FakeEl('div'); container.appendChild(tileInMap);
    for (const cls of ['vo-josephine-docked', 'vo-josephine-docked-secondary', 'layer-dock-open', 'transp-panel-open']) {
        bodyEl.className = 'is-pwa ' + cls;
        HS.hidePanel();
        container.fire('pointerdown', { isPrimary: true, pointerId: 10, clientX: 50, clientY: 50, target: tileInMap });
        assert.ok(HS._state.press, 'long-press starts with body.' + cls + ' (slider on the main screen)');
        container.fire('pointerup', { pointerId: 10 });
        assert.ok(!HS._state.press, 'press cleared on pointerup');
    }
    // …and the panel really appears on hold while the Josephine slider class is set
    bodyEl.className = 'is-pwa vo-josephine-docked';
    HS.hidePanel();
    container.fire('pointerdown', { isPrimary: true, pointerId: 11, clientX: 50, clientY: 50, target: tileInMap });
    await new Promise(r => setTimeout(r, HS.LONG_PRESS_MS + 80));
    assert.ok(HS._state.panel && HS._state.panel.style.display !== 'none',
        'long-press reveals the panel while the historical slider is on screen');
    container.fire('pointerup', { pointerId: 11 });
    // Genuine UI inside the map still blocks the gesture
    const controlEl = new FakeEl('div'); controlEl.className = 'leaflet-control'; container.appendChild(controlEl);
    const innerPanelEl = new FakeEl('div'); innerPanelEl.className = 'some-panel'; container.appendChild(innerPanelEl);
    const buttonEl = new FakeEl('button'); container.appendChild(buttonEl);
    HS.hidePanel();
    for (const uiEl of [controlEl, innerPanelEl, buttonEl]) {
        container.fire('pointerdown', { isPrimary: true, pointerId: 12, clientX: 50, clientY: 50, target: uiEl });
        assert.ok(!HS._state.press, 'press on in-map UI (' + (uiEl.className || uiEl.tagName) + ') does not start a long-press');
    }
    // Move-mode drag works with the docked body class, but not from a control
    HS.reset(HS._state.selectedPane);
    assert.strictEqual(HS.setEnabled(true), true);
    container.fire('pointerdown', { isPrimary: true, pointerId: 13, clientX: 100, clientY: 100, target: tileInMap });
    container.fire('pointermove', { pointerId: 13, clientX: 105, clientY: 100 });
    container.fire('pointerup', { pointerId: 13 });
    const dragged = HS.getOffset(HS._state.selectedPane);
    assert.ok(Math.abs(dragged.x - 5 * mpp) < 0.01 && Math.abs(dragged.y) < 0.01,
        'move-mode drag shifts the map with the slider on screen: ' + JSON.stringify(dragged));
    container.fire('pointerdown', { isPrimary: true, pointerId: 14, clientX: 100, clientY: 100, target: controlEl });
    assert.ok(!HS._state.drag, 'drag does not start from an in-map control');
    HS.setEnabled(false);
    console.log('  ✓ slider on the main screen (body *-docked / *-panel-open classes) no longer kills long-press or drag; in-map UI still blocks');

    // Static wiring
    const index = read('index.html'), sw = read('sw.js'), css = read('css/hist-shift.css');
    assert.ok(index.includes('js/hist-shift.js?v=20261215-zoom-freeze-fix'), 'index loads hist-shift');
    assert.ok(index.includes('css/hist-shift.css?v=20261212-hist-shift-zoom'), 'index loads hist-shift css');
    assert.ok(sw.includes("'js/hist-shift.js?v=20261215-zoom-freeze-fix'"), 'sw precaches hist-shift');
    assert.ok(sw.includes("'css/hist-shift.css?v=20261212-hist-shift-zoom'"), 'sw precaches zoom-transition styles');
    const cacheMatch = sw.match(/const CACHE_NAME = 'detectlab-v(\d+)-/);
    assert.ok(cacheMatch && Number(cacheMatch[1]) >= 420,
        'the PWA shell cache is bumped to v420+ for the zoom-freeze fix');
    assert.ok(css.includes('.hist-shift-panel'), 'panel styles present');
    assert.ok(css.includes('.leaflet-zoom-anim .hist-shift-zooming') &&
        css.includes('transform 0.25s cubic-bezier(0, 0, 0.25, 1)'),
        'shifted panes follow Leaflet zoom transitions with the same timing and easing');
    console.log('  ✓ wiring (index / service worker / css)');
    console.log('✅ test-hist-shift.js passed');
})().catch(e => { console.error(e); process.exit(1); });
