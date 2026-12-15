/*
 * test-world-hillshade-toggle.js
 * ──────────────────────────────────────────────────────────────────────────
 * Field report (Android PWA): “The hillshade base layer stays active even
 * though it is turned off. It might be related to 3D and back to 2D. Some
 * say they even deleted it from the background apps and it kept showing up.”
 *
 * The defect was a state/UI split-brain in the World Hillshade overlay
 * (js/romania-lock.js) and its ONLY piece of UI, the #arcgisBasemapHillshade
 * checkbox inside the ArcGIS basemap control (js/map-app.js):
 *
 *   1. THE BOOT RESTORE RAN AFTER THE CHECKBOX HAD ALREADY SYNCED.
 *      attach() (map-app.js, early in initMap) scheduled the persisted
 *      restore of detectlab_world_hillshade_v1 in a setTimeout(0), while the
 *      basemap control — created LATER in the same synchronous run — reads
 *      isHillshadeOn() exactly once, at creation. The timeout therefore fired
 *      after that sync: a stored “on” put the tiles on the map with the box
 *      still reading “off”. Killing the app from recents never helped,
 *      because localStorage survives it and replayed the same race on every
 *      launch.
 *
 *   2. NOTHING FOLLOWED LATER STATE CHANGES EITHER.
 *      setHillshade() never told anyone; the box only re-read the map on a
 *      basemap switch or a language change, so any state change from another
 *      caller (the restore, a scriptable toggle) left the UI lying.
 *
 * The fix:
 *   • js/romania-lock.js — the restore is SYNCHRONOUS inside attach(), so
 *     the control's creation-time sync already sees the truth; every
 *     setHillshade() announces detectlab:hillshade-change; isHillshadeOn()
 *     now reads the map (hasLayer), not the last requested state.
 *   • js/map-app.js — the control listens for detectlab:hillshade-change and
 *     keeps the checkbox in step (assigning .checked never fires 'change',
 *     so it cannot loop); a failed toggle is logged and snaps the box back to
 *     the real state instead of swallowing the error.
 *
 * Part A pins the wiring statically. Part B boots the REAL romania-lock.js
 * and the REAL basemap block + control sliced out of map-app.js in a vm, in
 * the exact production order (attach → control creation → deferred timers),
 * and replays the reported user flow: stored “on” boots consistent, the user
 * turns it off, and a reboot (the “killed from recents” case) keeps it off.
 *
 * Run:  node test-world-hillshade-toggle.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

console.log('[Test] World Hillshade — the checkbox can never disagree with the map...');

const read = (p) => fs.readFileSync(path.join(__dirname, p), 'utf8');
const lockSrc = read('js/romania-lock.js');
const appSrc = read('js/map-app.js');
const indexHtml = read('index.html');
const swJs = read('sw.js');

const TAG = '20261210-hillshade-sync';
const HS_KEY = 'detectlab_world_hillshade_v1';

/* ══════════════════════════════════════════════════════════════════════════
 * A. The wiring, statically
 * ══════════════════════════════════════════════════════════════════════════ */
{
    /* — js/romania-lock.js: announce, truth, synchronous restore — */
    const setBody = lockSrc.slice(
        lockSrc.indexOf('function setHillshade'),
        lockSrc.indexOf('window.toggleWorldHillshade = setHillshade'));
    assert(setBody.includes('announceHillshadeChange()'),
        'every setHillshade() announces the change to the UI');
    assert(setBody.indexOf('announceHillshadeChange()') > setBody.indexOf('safeSet(HS_STORAGE_KEY'),
        'the announcement happens after the state (and the tiles) were applied');

    assert(/detectlab:hillshade-change/.test(lockSrc),
        'romania-lock dispatches detectlab:hillshade-change');
    assert(/isHillshadeOn: function \(\) \{ return hillshadeActuallyOn\(\); \}/.test(lockSrc),
        'isHillshadeOn() is the shared truth function');
    assert(/map\.hasLayer\(layer\)/.test(lockSrc),
        'isHillshadeOn() reads the map, not the last requested state');

    const attachBody = lockSrc.slice(
        lockSrc.indexOf('attach: function (map)'),
        lockSrc.indexOf('isLocked:'));
    const restoreIdx = attachBody.indexOf("safeGet(HS_STORAGE_KEY) === '1'");
    const timeoutIdx = attachBody.indexOf('setTimeout(');
    assert(restoreIdx > -1, 'attach() still restores the persisted preference');
    assert(timeoutIdx > -1 && restoreIdx < timeoutIdx,
        'the restore runs SYNCHRONOUSLY in attach(), before the deferred work — ' +
        'the control (created later in the same init run) must sync its checkbox ' +
        'onto a layer that is already there');
    assert(/setTimeout\(function \(\) \{[\s\S]*filterLayersForCountry/.test(attachBody),
        'filterLayersForCountry() stays deferred (its original reason for the timeout)');

    /* — js/map-app.js: follow the event, never swallow a failed toggle — */
    assert(/detectlab:hillshade-change/.test(appSrc),
        'the basemap control listens for detectlab:hillshade-change');
    const listenerIdx = appSrc.indexOf("document.addEventListener('detectlab:hillshade-change'");
    assert(listenerIdx > -1, 'the listener is registered on document');
    const listenerBody = appSrc.slice(listenerIdx, listenerIdx + 600);
    assert(/hsBox\.checked = !!window\.DetectLabRomaniaLock\.isHillshadeOn\(\)/.test(listenerBody),
        'the listener writes the REAL state into #arcgisBasemapHillshade');

    const changeIdx = appSrc.indexOf("hsBox.addEventListener('change'");
    assert(changeIdx > -1, 'the checkbox still drives toggleWorldHillshade');
    const changeBody = appSrc.slice(changeIdx, listenerIdx);
    assert(changeBody.includes("console.warn('[ArcGIS] world hillshade toggle failed:'"),
        'a failed toggle is logged, not swallowed silently');
    assert(/hsBox\.checked = !!\(window\.DetectLabRomaniaLock/.test(changeBody),
        'a failed toggle snaps the box back to the real overlay state');

    /* The creation-time sync and the event listener are two independent
     * paths to the same value — both must exist. */
    const syncs = appSrc.match(/hsBox\.checked = !!window\.DetectLabRomaniaLock\.isHillshadeOn\(\)/g) || [];
    assert(syncs.length >= 2,
        'the box is synced at creation AND on every announced change (found ' + syncs.length + ')');

    /* — shell wiring: installed PWAs must receive the fix — */
    assert(indexHtml.includes('js/romania-lock.js?v=' + TAG),
        'index.html loads js/romania-lock.js?v=' + TAG);
    const mapAppTagMatch = indexHtml.match(/js\/map-app\.js\?v=([^"' >]+)/);
    assert(mapAppTagMatch && mapAppTagMatch[1] >= TAG,
        'index.html loads js/map-app.js?v=' + TAG + ' or newer');
    assert(swJs.includes("'js/romania-lock.js?v=" + TAG + "'"),
        'sw.js precaches the romania-lock build index.html asks for');
    assert(swJs.includes("'js/map-app.js?v=" + mapAppTagMatch[1] + "'"),
        'sw.js precaches the map-app build index.html asks for');
    const shell = Number((swJs.match(/const CACHE_NAME = 'detectlab-v(\d+)-/) || [])[1] || 0);
    assert(shell >= 414, 'the shell cache moved to v414 (found v' + shell + ')');
    assert(/v414: World Hillshade/.test(swJs), 'sw.js logs the re-tag');
    console.log('  ✓ wiring: announce + truth + sync restore + listener + ?v=' + TAG + ', shell v' + shell);
}

/* ══════════════════════════════════════════════════════════════════════════
 * B–E. The real boot, in production order, replaying the field report
 * ══════════════════════════════════════════════════════════════════════════ */

/* The exact block map-app.js runs: everything from the ArcGIS basemap stack
 * through the end of addArcgisBasemapControl() — the setter, the labels, the
 * one-time creation sync and the change/event listeners, verbatim. */
const sliceStart = appSrc.indexOf('var SATELLITE_LAST_NATIVE_Z');
const sliceEnd = appSrc.indexOf('// ── SATELIT / ISTORIC');
assert(sliceStart > 0 && sliceEnd > sliceStart, 'the ArcGIS basemap block is where it was');
const controlIdx = appSrc.indexOf('(function addArcgisBasemapControl()');
assert(controlIdx > sliceStart && controlIdx < sliceEnd, 'the block contains the basemap control');
const basemapSlice = appSrc.slice(sliceStart, sliceEnd);
assert(basemapSlice.includes("id = 'arcgisBasemapHillshade'"),
    'the slice builds the real hillshade checkbox');

function makeEnv(store) {
    const created = [];

    function makeClassList() {
        const set = new Set();
        return {
            add(...c) { c.forEach((x) => set.add(x)); },
            remove(...c) { c.forEach((x) => set.delete(x)); },
            toggle(c, force) {
                const on = force === undefined ? !set.has(c) : !!force;
                on ? set.add(c) : set.delete(c);
                return on;
            },
            contains(c) { return set.has(c); }
        };
    }

    function match(el, sel) {
        sel = String(sel).trim();
        const attr = sel.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
        if (attr) {
            if (!(attr[1] in el.attrs)) return false;
            return attr[2] === undefined || el.attrs[attr[1]] === attr[2];
        }
        if (sel.charAt(0) === '.') return el.classList.contains(sel.slice(1));
        return el.tagName === sel.toUpperCase();
    }

    function queryAll(root, sel) {
        const out = [];
        (function walk(node) {
            (node.children || []).forEach((ch) => {
                if (match(ch, sel)) out.push(ch);
                walk(ch);
            });
        })(root);
        return out;
    }

    function makeEl(tag) {
        const el = {
            tagName: String(tag || 'div').toUpperCase(),
            children: [],
            parentNode: null,
            style: {},
            attrs: {},
            className: '',
            id: '',
            type: '',
            title: '',
            textContent: '',
            innerHTML: '',
            checked: false,
            _listeners: {},
            classList: makeClassList(),
            appendChild(ch) { ch.parentNode = el; el.children.push(ch); return ch; },
            setAttribute(k, v) { el.attrs[k] = String(v); if (k === 'id') el.id = String(v); },
            getAttribute(k) { return k in el.attrs ? el.attrs[k] : null; },
            addEventListener(t, fn) { (el._listeners[t] = el._listeners[t] || []).push(fn); },
            removeEventListener() {},
            dispatchEvent(ev) {
                ev = typeof ev === 'string' ? { type: ev } : ev;
                ev.target = ev.target || el;
                (el._listeners[ev.type] || []).slice().forEach((fn) => fn.call(el, ev));
                return true;
            },
            querySelector(sel) { return queryAll(el, sel)[0] || null; },
            querySelectorAll(sel) { return queryAll(el, sel); },
            focus() {}
        };
        created.push(el);
        return el;
    }

    const doc = {
        _listeners: {},
        body: makeEl('body'),
        createElement: makeEl,
        getElementById(id) { return created.find((el) => el.id === id) || null; },
        addEventListener(t, fn) { (doc._listeners[t] = doc._listeners[t] || []).push(fn); },
        removeEventListener() {},
        dispatchEvent(ev) {
            ev = typeof ev === 'string' ? { type: ev } : ev;
            (doc._listeners[ev.type] || []).slice().forEach((fn) => fn(ev));
            return true;
        }
    };

    const L = {
        tileLayer(url, opts) {
            return {
                url,
                opts: opts || {},
                addTo(map) { map.addLayer(this); return this; },
                setOpacity() {}
            };
        },
        DomUtil: {
            create(tag, cls, parent) {
                const el = doc.createElement(tag);
                if (cls) el.className = cls;
                if (parent) parent.appendChild(el);
                return el;
            }
        },
        control(opts) {
            return {
                options: opts,
                onAdd: null,
                addTo(map) {
                    const el = this.onAdd(map);
                    if (map && map._container) map._container.appendChild(el);
                    return this;
                }
            };
        },
        latLngBounds(b) { return { _b: b, pad() { return this; } }; }
    };

    const layers = new Set();
    const panes = {};
    const map = {
        options: {},
        _container: doc.createElement('div'),
        _layers: layers,
        createPane(name) { const p = doc.createElement('div'); p.style = {}; panes[name] = p; return p; },
        getPane(name) { return panes[name] || null; },
        addLayer(l) { layers.add(l); l._map = map; },
        removeLayer(l) { layers.delete(l); l._map = null; },
        hasLayer(l) { return layers.has(l); },
        getMinZoom() { return 2; },
        getMaxZoom() { return 20; },
        setMinZoom() {},
        setMaxZoom() {},
        setMaxBounds() {},
        fitBounds() {},
        getBoundsZoom() { return 6; },
        stop() {},
        whenReady(fn) { fn(); return map; }
    };

    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        CustomEvent: function CustomEvent(type, opts) {
            this.type = type;
            this.detail = opts && opts.detail;
        },
        document: doc,
        L,
        localStorage: {
            getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
            setItem: (k, v) => { store[k] = String(v); },
            removeItem: (k) => { delete store[k]; }
        },
        navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/120.0 Mobile' }
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.globalThis = sandbox;
    /* map-app.js's initMap() closes over the Leaflet map; the sliced basemap
     * block references it as a bare `map`, so it must be a global here too. */
    sandbox.map = map;

    return { ctx: vm.createContext(sandbox), doc, map, store };
}

function hillshadeOnMap(map) {
    return [...map._layers].some((l) => /World_Hillshade/.test(String(l.url || '')));
}

/* map-app.js's production order: attach() early in initMap (line ~1614), the
 * basemap block + control later in the SAME synchronous run (line ~3292+),
 * deferred work (the old restore, filterLayersForCountry) only afterwards. */
async function boot(store) {
    const env = makeEnv(store);
    vm.runInContext(lockSrc, env.ctx);

    env.ctx.DetectLabRomaniaLock.attach(env.map);

    vm.runInContext(basemapSlice, env.ctx);
    await new Promise((r) => setTimeout(r, 25));   // flush every deferred task
    env.box = env.doc.getElementById('arcgisBasemapHillshade');
    return env;
}

(async function run() {
    /* ── B. Stored “on”: the boot the field report describes ── */
    const store = { [HS_KEY]: '1' };
    const env = makeEnv(store);
    vm.runInContext(lockSrc, env.ctx);

    // map-app.js calls attach() FIRST (line ~1614)…
    env.ctx.DetectLabRomaniaLock.attach(env.map);
    // …and the control's creation sync reads isHillshadeOn() right after. The
    // layer must already be there — the restore may not hide in a timeout.
    assert.strictEqual(env.ctx.DetectLabRomaniaLock.isHillshadeOn(), true,
        'after attach(), isHillshadeOn() is already true (the creation sync depends on it)');
    assert.strictEqual(hillshadeOnMap(env.map), true,
        'after attach(), the World Hillshade tiles are on the map');

    // The basemap control is built later in the same synchronous run.
    vm.runInContext(basemapSlice, env.ctx);
    await new Promise((r) => setTimeout(r, 25));   // deferred tasks (old restore, filters)

    const box = env.doc.getElementById('arcgisBasemapHillshade');
    assert(box, 'the control built #arcgisBasemapHillshade');
    assert.strictEqual(box.checked, true,
        'THE FIELD REPORT: after a full boot with a stored “on”, the checkbox reads ON — ' +
        'it used to read OFF while the tiles were on screen');
    assert.strictEqual(hillshadeOnMap(env.map), true,
        'the tiles are on the map — the box and the map agree');
    assert.strictEqual(env.ctx.DetectLabRomaniaLock.isHillshadeOn(), true,
        'the queried state matches the map');
    console.log('  ✓ stored “on” boots with checkbox ON and tiles ON — no split-brain');

    /* ── C. The user turns it off (the real change handler runs) ── */
    box.checked = false;
    box.dispatchEvent({ type: 'change' });
    await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(hillshadeOnMap(env.map), false,
        'unchecking removes the World Hillshade tiles from the map');
    assert.strictEqual(box.checked, false,
        'the box stays OFF after the round-trip through the toggle and its announcement');
    assert.strictEqual(store[HS_KEY], '0',
        'the OFF state is persisted (a silent write failure used to leave “1” behind)');
    console.log('  ✓ one tap on the checkbox turns the hillshade off and persists it');

    /* ── D. “Deleted from the background apps” — a reboot keeps it off ── */
    const reboot = await boot(store);
    assert.strictEqual(hillshadeOnMap(reboot.map), false,
        'a reboot with the stored “off” does NOT bring the hillshade back');
    assert.strictEqual(reboot.box.checked, false,
        'and the checkbox agrees on the reboot too');
    console.log('  ✓ killing the app from recents and reopening keeps it off');

    /* ── E. A scriptable toggle (no checkbox involved) still syncs the UI ── */
    const store2 = { [HS_KEY]: '0' };
    const env2 = await boot(store2);
    env2.ctx.toggleWorldHillshade(true);
    await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(env2.box.checked, true,
        'a scriptable toggleWorldHillshade(true) checks the box (change-event listener)');
    assert.strictEqual(hillshadeOnMap(env2.map), true, '…and puts the tiles on the map');
    env2.ctx.toggleWorldHillshade(false);
    await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(env2.box.checked, false,
        'toggleWorldHillshade(false) unchecks the box again');
    assert.strictEqual(hillshadeOnMap(env2.map), false, '…and removes the tiles');
    assert.strictEqual(store2[HS_KEY], '0', 'the last state wins in localStorage');
    console.log('  ✓ every state change — restore, tap, scriptable call — reaches the checkbox');

    console.log('OK: the World Hillshade checkbox and the map can no longer disagree.');
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
