/* ============================================================================
 * hist-shift.js — mutarea hărților istorice peste harta de bază
 * ----------------------------------------------------------------------------
 * TOATE hărțile istorice (gratuite + premium) sunt layere raster Leaflet în
 * pane-uri proprii, construite dintr-o singură sursă: registrul
 * (js/layer-registry.js, grupurile `hist-free` / `hist-premium` / `hist-sat`,
 * inclusiv catalogul CENAGIS). Modulul de față NU reimplementează niciun
 * strat: descoperă layerele istorice ACTIVE pe harta live (prin registrul
 * potrivit pe URL/LAYERS + pane-urile speciale Josephine / iosfree) și le
 * mută prin transformare CSS pe pane-ul lor — deci funcționează identic
 * pentru WMS, WMTS, XYZ, ArcGIS și image-overlay, gratuit sau premium.
 *
 * GESTUL (cerința utilizatorului):
 *   1. ții apăsat (~550 ms) oriunde pe hartă → apare un panou cu un switch;
 *   2. switch ON → „modul mutare": drag-ul pe ecran mișcă HARTA ISTORICĂ
 *      (harta de bază e blocată), cu o limită maximă de deplasare
 *      (MAX_OFFSET_M, ca să nu poți „pierde" harta istorică);
 *   3. ții apăsat din nou (sau oprești switch-ul) → LOCK: poziția actuală
 *      rămâne, salvată în localStorage, iar drag-ul mișcă din nou baza.
 *
 * Deplasarea e păstrată în metri proiectați (EPSG:3857), nu în pixeli, ca să
 * rămână aceeași poziție geografică la orice zoom.
 *
 * Expune window.DetectLabHistShift:
 *   .attach(map) .activeTargets() .setEnabled(on) .isEnabled()
 *   .getOffset(pane) .setOffset(pane, dxM, dyM) .reset(pane) .showPanel()
 * ========================================================================== */
(function (root, document) {
    'use strict';
    if (!root || !document) return;

    var LONG_PRESS_MS = 550;
    var MOVE_TOLERANCE_PX = 10;
    var MAX_OFFSET_M = 12000;               /* 12 km projected: double the previous alignment range */
    var STORAGE_KEY = 'dlHistShift.v1';
    var HIST_GROUPS = { 'hist-free': true, 'hist-premium': true, 'hist-sat': true };
    /* Layers that are historical but whose live URL is not the registry URL
     * (Josephine switches Cloudflare ⇄ Supabase tiles; the free Josephine
     * sheet is an image overlay, not a tile service at all). */
    var EXTRA_PANES = { 'pane_josephine': true, 'iosfreePane': true };
    var M_PER_PX_Z0 = 156543.03392;       /* EPSG:3857 metres per pixel at z0 */

    var COPY = {
        ro: {
            title: 'Mută harta istorică',
            move: 'Mod mutare',
            locked: 'Blocat pe poziție',
            hintOn: 'Trage pe hartă ca să aliniezi harta istorică. Ține apăsat din nou ca să o blochezi.',
            hintOff: 'Ține apăsat pe hartă ca să reiei mutarea.',
            noLayer: 'Niciun strat istoric activ. Pornește o hartă istorică (gratuită sau premium) din panoul de straturi.',
            reset: 'Resetează poziția',
            offset: 'Deplasare'
        },
        en: {
            title: 'Move the historical map',
            move: 'Move mode',
            locked: 'Locked in place',
            hintOn: 'Drag on the map to align the historical map. Long-press again to lock it.',
            hintOff: 'Long-press the map to move it again.',
            noLayer: 'No historical layer is on. Switch on a historical map (free or premium) in the layers panel.',
            reset: 'Reset position',
            offset: 'Offset'
        }
    };
    function lang() {
        try {
            if (root._currentLang) return /^en/i.test(String(root._currentLang)) || root._currentLang === 'en' ? 'en' : 'ro';
            return /^en/i.test(document.documentElement.lang || '') ? 'en' : 'ro';
        } catch (e) { return 'ro'; }
    }
    function t(key) { return (COPY[lang()] || COPY.ro)[key] || COPY.en[key] || key; }

    var shiftRevision = 0;
    var state = {
        map: null,
        enabled: false,
        offsets: loadOffsets(),       /* pane → {x, y} metres (EPSG:3857) */
        targets: {},                  /* pane → {pane, label, defId, z} */
        selectedPane: null,
        panel: null,
        drag: null,                   /* {id, startX, startY, baseX, baseY} */
        press: null,                  /* long-press bookkeeping */
        suppressContextMenu: false
    };
    /* If the viewer grouped layers before this module loaded, a non-zero
     * saved offset still forces its first post-load collect to rebuild them. */
    if (Object.keys(state.offsets).some(function (pane) {
        var offset = state.offsets[pane] || {};
        return (Number(offset.x) || 0) !== 0 || (Number(offset.y) || 0) !== 0;
    })) shiftRevision = 1;

    function loadOffsets() {
        try {
            var raw = root.localStorage && root.localStorage.getItem(STORAGE_KEY);
            var parsed = raw ? JSON.parse(raw) : {};
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (e) { return {}; }
    }
    function saveOffsets() {
        try { if (root.localStorage) root.localStorage.setItem(STORAGE_KEY, JSON.stringify(state.offsets)); }
        catch (e) { /* private mode: the offset still applies this session */ }
    }

    function registry() { return root.DetectLabLayers || null; }

    var defCache = new WeakMap();
    function defOf(layer) {
        if (!layer || typeof layer !== 'object') return null;
        var reg = registry();
        if (!reg) return null;
        var opts = layer.options;
        var id = layer._dlDefId || (opts && opts.dlDefId) || '';
        var url = layer._url || (opts && opts.url) || '';
        if (!id && !url) return null;
        var layersOpt = opts && (opts.layers || opts.layer);
        var version = opts && opts.version;
        var cached = defCache.get(layer);
        if (cached && cached.reg === reg && cached.id === id && cached.url === url &&
            cached.layers === layersOpt && cached.version === version) {
            return cached.def;
        }
        var def = null;
        if (id) { try { def = reg.get(id); } catch (e) { def = null; } }
        if (!def && reg.matchDef && url) {
            try {
                def = reg.matchDef({ url: url, layers: layersOpt, version: version }) || null;
            } catch (e) { def = null; }
        }
        defCache.set(layer, { reg: reg, id: id, url: url, layers: layersOpt, version: version, def: def });
        return def;
    }

    function defTitle(def) {
        if (!def) return '';
        if (typeof def.title === 'string') return def.title;
        return (def.title && (def.title[lang()] || def.title.en || def.title.ro)) || def.id || '';
    }

    function isPotentialTarget(layer) {
        if (!layer || typeof layer !== 'object') return false;
        if (typeof layer.eachLayer === 'function') return true;
        var opts = layer.options;
        if (opts && opts.pane && EXTRA_PANES[opts.pane]) return true;
        if (layer._dlDefId || (opts && (opts.dlDefId || opts.url)) || layer._url) return true;
        if (typeof layer.getTileUrl === 'function' || typeof layer._getTiledPixelBounds === 'function') return true;
        return !!(root.L && root.L.ImageOverlay && layer instanceof root.L.ImageOverlay);
    }

    function collectLeaves(layer, seen, visit) {
        if (!layer || typeof layer !== 'object' || seen.has(layer)) return;
        seen.add(layer);
        if (typeof layer.eachLayer === 'function' && typeof layer.getTileUrl !== 'function' &&
            !(root.L && root.L.ImageOverlay && layer instanceof root.L.ImageOverlay)) {
            var kids = 0;
            try { layer.eachLayer(function (child) { kids += 1; collectLeaves(child, seen, visit); }); } catch (e) { /* leaf */ }
            if (kids) return;
        }
        visit(layer);
    }

    // CSS moves the pane, but Leaflet still requests the unshifted viewport.
    // Translate the existing (possibly rotation-expanded) bounds back to source
    // pixels at the grid's native zoom, not the fractional display zoom.
    var shiftedGrids = new WeakSet();
    function trackGrid(layer, pane) {
        var original = layer._getTiledPixelBounds;
        if (typeof original !== 'function' || shiftedGrids.has(layer)) return;
        shiftedGrids.add(layer);
        layer._getTiledPixelBounds = function (center) {
            var bounds = original.call(this, center);
            var offset = getOffset(pane);
            if (!offset.x && !offset.y) return bounds;
            var scale = metersPerPixel(this._tileZoom);
            var dx = offset.x / scale, dy = offset.y / scale;
            bounds.min.x -= dx;
            bounds.max.x -= dx;
            bounds.min.y -= dy;
            bounds.max.y -= dy;
            return bounds;
        };
        // A restored layer may already have requested its first tiles.
        var saved = getOffset(pane);
        if (saved.x || saved.y) refreshGrid(layer);
    }
    function refreshGrid(layer) {
        if (layer._map === state.map && layer._tileZoom != null && typeof layer._update === 'function') {
            layer._update();
        }
    }

    /** Historical targets currently ON the map, one per pane, topmost first. */
    function discover() {
        var targets = {};
        var map = state.map;
        if (!map || typeof map.eachLayer !== 'function') { state.targets = targets; return targets; }
        var seen = new WeakSet();
        map.eachLayer(function (rootLayer) {
            collectLeaves(rootLayer, seen, function (layer) {
                var opts = layer.options;
                var pane = opts && opts.pane;
                if (!pane) return;
                var isExtra = !!EXTRA_PANES[pane];
                var hasIdentity = !!(layer._dlDefId || layer._url || (opts && (opts.dlDefId || opts.url)));
                if (!isExtra && !hasIdentity) return;
                var def = hasIdentity ? defOf(layer) : null;
                var isHist = (def && HIST_GROUPS[def.group]) || isExtra;
                if (!isHist) return;
                trackGrid(layer, pane);
                var z = 0;
                try {
                    var el = map.getPane(pane);
                    z = el ? (parseInt(el.style.zIndex, 10) || 0) : 0;
                } catch (e) { z = 0; }
                if (!targets[pane] || (def && !targets[pane].defId)) {
                    targets[pane] = {
                        pane: pane,
                        defId: def ? def.id : null,
                        label: (def && defTitle(def)) || (opts && opts.name) || pane.replace(/^pane_/, '').replace(/_/g, ' '),
                        z: z
                    };
                }
            });
        });
        state.targets = targets;
        if (!state.selectedPane || !targets[state.selectedPane]) {
            var sorted = sortedTargets();
            state.selectedPane = sorted.length ? sorted[0].pane : null;
        }
        return targets;
    }

    function sortedTargets() {
        return Object.keys(state.targets).map(function (k) { return state.targets[k]; })
            .sort(function (a, b) { return b.z - a.z; });
    }

    function activeTargets() {
        discover();
        return sortedTargets();
    }

    /* ── offsets ─────────────────────────────────────────────────────────── */
    function clampOffset(x, y) {
        var len = Math.sqrt(x * x + y * y);
        if (len <= MAX_OFFSET_M || len === 0) return { x: x, y: y };
        var s = MAX_OFFSET_M / len;
        return { x: x * s, y: y * s };
    }
    function getOffset(pane) {
        var o = state.offsets[pane];
        return o ? { x: Number(o.x) || 0, y: Number(o.y) || 0 } : { x: 0, y: 0 };
    }
    function metersPerPixel(zoom) {
        var map = state.map;
        var z = zoom != null && isFinite(Number(zoom)) ? Number(zoom)
            : (map && typeof map.getZoom === 'function' ? Number(map.getZoom()) : 0);
        if (!isFinite(z)) z = 0;
        return M_PER_PX_Z0 / Math.pow(2, z);
    }
    function setZooming(pane, enabled) {
        var map = state.map;
        if (!map || typeof map.getPane !== 'function') return;
        var el = map.getPane(pane);
        if (!el || !el.classList) return;
        if (enabled) el.classList.add('hist-shift-zooming');
        else el.classList.remove('hist-shift-zooming');
    }
    function applyPane(pane, zoom) {
        var map = state.map;
        if (!map || typeof map.getPane !== 'function') return;
        var el = map.getPane(pane);
        if (!el) return;
        var o = getOffset(pane);
        var mpp = metersPerPixel(zoom);
        var dx = o.x / mpp, dy = o.y / mpp;
        el.style.transform = (dx || dy)
            ? 'translate(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px)' : '';
    }
    function eachPane(fn) {
        var panes = {};
        Object.keys(state.offsets).forEach(function (pane) { panes[pane] = true; });
        Object.keys(state.targets).forEach(function (pane) { panes[pane] = true; });
        Object.keys(panes).forEach(fn);
    }
    function applyAll() {
        eachPane(function (pane) { applyPane(pane); });
    }
    function onZoom(ev) {
        /* Leaflet's touch handler changes the map zoom continuously and fires
         * `zoom` with { pinch: true }; it does not emit zoomanim for every
         * finger move. Keep the projected offset in step with that live scale. */
        if (!(ev && ev.pinch)) return;
        var map = state.map;
        var zoom = map && typeof map.getZoom === 'function' ? Number(map.getZoom()) : NaN;
        if (!isFinite(zoom)) return;
        eachPane(function (pane) {
            setZooming(pane, false);
            applyPane(pane, zoom);
        });
    }
    function onZoomAnim(ev) {
        var zoom = ev && Number(ev.zoom);
        if (!isFinite(zoom)) return;
        /* Animated wheel/double-click zooms ease the pane's translation from
         * the old pixel offset to the new one in lockstep with Leaflet's tile
         * transform. Any pinch-settle animation uses the same path after its
         * continuous `zoom` events have tracked the finger position. */
        var animate = !(ev && ev.pinch);
        eachPane(function (pane) {
            setZooming(pane, animate);
            applyPane(pane, zoom);
        });
    }
    function onZoomEnd() {
        eachPane(function (pane) { setZooming(pane, false); });
        applyAll();
    }
    function setOffset(pane, dxM, dyM) {
        if (!pane) return null;
        var clamped = clampOffset(Number(dxM) || 0, Number(dyM) || 0);
        var previous = getOffset(pane);
        var changed = previous.x !== clamped.x || previous.y !== clamped.y;
        state.offsets[pane] = clamped;
        if (changed) shiftRevision += 1;
        saveOffsets();
        applyPane(pane);
        paintPanel();
        if (changed) {
            if (state.map) state.map.eachLayer(function (layer) {
                if (shiftedGrids.has(layer) && layer.options.pane === pane) refreshGrid(layer);
            });
            announceShift(pane);
        }
        return clamped;
    }
    function announceShift(pane) {
        try {
            var EventCtor = root.CustomEvent || (typeof CustomEvent === 'function' ? CustomEvent : null);
            if (!EventCtor || typeof root.dispatchEvent !== 'function') return;
            root.dispatchEvent(new EventCtor('detectlab:historical-shift', {
                detail: { pane: pane, revision: shiftRevision }
            }));
        } catch (e) { /* a missing CustomEvent never blocks the 2D map */ }
    }
    function reset(pane) { return setOffset(pane || state.selectedPane, 0, 0); }

    /* ── panel ───────────────────────────────────────────────────────────── */
    function ensurePanel() {
        if (state.panel) return state.panel;
        var map = state.map;
        var container = map && typeof map.getContainer === 'function' ? map.getContainer() : null;
        if (!container) return null;
        var panel = document.createElement('div');
        panel.id = 'histShiftPanel';
        panel.className = 'hist-shift-panel';
        panel.style.display = 'none';
        panel.innerHTML =
            '<div class="hist-shift-head"><span class="hist-shift-title"></span>' +
            '<button type="button" class="hist-shift-close" aria-label="Close">×</button></div>' +
            '<select class="hist-shift-select" aria-label="Historical layer"></select>' +
            '<div class="hist-shift-row"><span class="hist-shift-state"></span>' +
            '<label class="apm-toggle-switch hist-shift-switch"><input type="checkbox" class="hist-shift-toggle">' +
            '<span class="apm-toggle-track"></span></label></div>' +
            '<div class="hist-shift-meta"><span class="hist-shift-offset"></span>' +
            '<button type="button" class="hist-shift-reset"></button></div>' +
            '<div class="hist-shift-hint"></div>' +
            '<div class="hist-shift-nolayer" style="display:none"></div>';
        container.appendChild(panel);
        panel.querySelector('.hist-shift-close').addEventListener('click', function () {
            if (state.enabled) setEnabled(false);      /* closing = lock in place */
            hidePanel();
        });
        panel.querySelector('.hist-shift-toggle').addEventListener('change', function (ev) {
            setEnabled(!!ev.target.checked);
        });
        panel.querySelector('.hist-shift-select').addEventListener('change', function (ev) {
            state.selectedPane = ev.target.value || null;
            paintPanel();
        });
        panel.querySelector('.hist-shift-reset').addEventListener('click', function () { reset(); });
        /* Dragging on the panel must never start a map drag / long-press. */
        panel.addEventListener('pointerdown', function (ev) { ev.stopPropagation(); });
        state.panel = panel;
        return panel;
    }

    function paintPanel(reuseTargets) {
        var panel = state.panel;
        if (!panel) return;
        var targets = reuseTargets ? sortedTargets() : activeTargets();
        panel.querySelector('.hist-shift-title').textContent = t('title');
        panel.querySelector('.hist-shift-reset').textContent = t('reset');
        var select = panel.querySelector('.hist-shift-select');
        var current = state.selectedPane;
        select.innerHTML = '';
        targets.forEach(function (target) {
            var opt = document.createElement('option');
            opt.value = target.pane;
            opt.textContent = target.label;
            select.appendChild(opt);
        });
        if (current && targets.some(function (x) { return x.pane === current; })) select.value = current;
        var hasTargets = targets.length > 0;
        select.style.display = hasTargets ? '' : 'none';
        panel.querySelector('.hist-shift-nolayer').style.display = hasTargets ? 'none' : '';
        panel.querySelector('.hist-shift-nolayer').textContent = hasTargets ? '' : t('noLayer');
        var toggle = panel.querySelector('.hist-shift-toggle');
        toggle.checked = state.enabled;
        toggle.disabled = !hasTargets;
        panel.querySelector('.hist-shift-state').textContent = state.enabled ? t('move') : t('locked');
        panel.querySelector('.hist-shift-hint').textContent = state.enabled ? t('hintOn') : t('hintOff');
        var o = current ? getOffset(current) : { x: 0, y: 0 };
        panel.querySelector('.hist-shift-offset').textContent =
            t('offset') + ': ' + Math.round(o.x) + ' m, ' + Math.round(-o.y) + ' m';
        panel.classList.toggle('is-active', state.enabled);
    }

    function showPanel() {
        var panel = ensurePanel();
        if (!panel) return;
        discover();
        paintPanel(true);
        panel.style.display = '';
    }
    function hidePanel() { if (state.panel) state.panel.style.display = 'none'; }

    /* ── move mode ───────────────────────────────────────────────────────── */
    function setEnabled(on) {
        var targets = activeTargets();
        state.enabled = !!on && targets.length > 0;
        var map = state.map;
        if (map) {
            try {
                if (state.enabled && map.dragging && map.dragging.enabled()) map.dragging.disable();
                else if (!state.enabled && map.dragging && !map.dragging.enabled()) map.dragging.enable();
            } catch (e) { /* handler state is best-effort */ }
            var container = typeof map.getContainer === 'function' ? map.getContainer() : null;
            if (container) container.classList.toggle('hist-shift-active', state.enabled);
        }
        paintPanel();
        return state.enabled;
    }
    function isEnabled() { return state.enabled; }

    /* ── gestures: long-press to reveal/lock, drag to shift ──────────────── */
    var UI_TARGET_SELECTOR = 'button, a, input, select, textarea, label, .leaflet-control, ' +
        '.leaflet-marker-icon, .leaflet-popup, .leaflet-bar, #histShiftPanel, ' +
        '[class*="panel"], [class*="dock"], [id*="Panel"], [id*="panel"]';

    /* O apăsare e „pe UI" doar dacă elementul interactiv e ÎN containerul
     * hărții (controale Leaflet, markere, popup-uri, propriul panou).
     * Căutarea se oprește la container: clasele de stare puse pe <body> de
     * oglinzile de pe ecranul principal — `vo-josephine-docked` (sliderul
     * Hărții Iosefine adăugat pe ecran), `layer-dock-open` (dock-ul unui
     * slider de distanță), `transp-panel-open` (panoul de straturi deschis)
     * — conțin „dock"/„panel", deci un closest() nelegat le potrivea pe
     * <body> pentru ORICE țintă din hartă și long-press-ul (și drag-ul din
     * modul mutare) nu mai pornea deloc cât timp sliderul era pe ecran.
     * Vezi HIST_SHIFT_DOCKED_SLIDER.md. */
    function isUiTarget(el) {
        if (!el) return false;
        var node = el.nodeType === 1 ? el : (el.parentElement || null);
        if (!node) return false;
        var container = null;
        try {
            container = state.map && typeof state.map.getContainer === 'function'
                ? state.map.getContainer() : null;
        } catch (e) { container = null; }
        while (node) {
            if (typeof node.matches === 'function') {
                try { if (node.matches(UI_TARGET_SELECTOR)) return true; }
                catch (e) { /* selector neacceptat de motor: continuă urcarea */ }
            }
            if (container && node === container) break;
            node = node.parentElement || null;
            /* Fără container cunoscut, closest() clasic rămâne rezerva:
             * urcarea din nod în nod s-a terminat fără potrivire. */
            if (!node && !container && typeof el.closest === 'function') {
                try { return !!el.closest(UI_TARGET_SELECTOR); } catch (e) { return false; }
            }
        }
        return false;
    }

    function cancelPress() {
        if (state.press && state.press.timer) root.clearTimeout(state.press.timer);
        state.press = null;
    }

    function onPointerDown(ev) {
        if (ev.isPrimary === false) return;
        if (state.enabled) {
            /* In move mode any drag on the map shifts the historical layer —
             * the base map dragging handler is disabled, so this is the drag. */
            if (isUiTarget(ev.target) || !state.selectedPane) return;
            var o = getOffset(state.selectedPane);
            state.drag = { id: ev.pointerId, startX: ev.clientX, startY: ev.clientY, baseX: o.x, baseY: o.y };
            return;
        }
        if (isUiTarget(ev.target)) return;
        cancelPress();
        var press = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, timer: null };
        press.timer = root.setTimeout(function () {
            if (!state.press || state.press.id !== press.id) return;
            state.suppressContextMenu = true;
            showPanel();               /* long-press: reveal the switch */
        }, LONG_PRESS_MS);
        state.press = press;
    }

    function onPointerMove(ev) {
        if (state.drag && ev.pointerId === state.drag.id) {
            var mpp = metersPerPixel();
            setOffset(state.selectedPane,
                state.drag.baseX + (ev.clientX - state.drag.startX) * mpp,
                state.drag.baseY + (ev.clientY - state.drag.startY) * mpp);
            return;
        }
        if (state.press && ev.pointerId === state.press.id) {
            var dx = ev.clientX - state.press.x, dy = ev.clientY - state.press.y;
            if (dx * dx + dy * dy > MOVE_TOLERANCE_PX * MOVE_TOLERANCE_PX) cancelPress();
        }
    }

    function onPointerUp(ev) {
        if (state.drag && ev.pointerId === state.drag.id) state.drag = null;
        if (state.press && ev.pointerId === state.press.id) cancelPress();
    }

    function attach(map) {
        if (!map || state.map === map) return state.map === map;
        state.map = map;
        var container = typeof map.getContainer === 'function' ? map.getContainer() : null;
        if (!container) return false;
        container.addEventListener('pointerdown', onPointerDown);
        container.addEventListener('pointermove', onPointerMove);
        container.addEventListener('pointerup', onPointerUp);
        container.addEventListener('pointercancel', onPointerUp);
        container.addEventListener('contextmenu', function (ev) {
            if (state.suppressContextMenu) { ev.preventDefault(); state.suppressContextMenu = false; }
            else if (state.enabled) ev.preventDefault();
        });
        if (typeof map.on === 'function') {
            var layerSyncScheduled = false;
            var flushLayerSync = function () {
                layerSyncScheduled = false;
                if (state.map !== map) return;
                discover();
                applyAll();
                if (state.panel && state.panel.style.display !== 'none') paintPanel(true);
            };
            var scheduleLayerSync = function (ev) {
                if (ev && ev.layer && !isPotentialTarget(ev.layer)) return;
                if (layerSyncScheduled) return;
                layerSyncScheduled = true;
                if (typeof root.queueMicrotask === 'function') root.queueMicrotask(flushLayerSync);
                else if (typeof queueMicrotask === 'function') queueMicrotask(flushLayerSync);
                else root.setTimeout(flushLayerSync, 0);
            };
            map.on('layeradd layerremove', scheduleLayerSync);
            /* Keep the projected-metre offset attached throughout Leaflet's
             * zoom animation, not just after zoomend. Pinch emits live `zoom`
             * events; wheel/double-click transitions use `zoomanim`. */
            map.on('zoom', onZoom);
            map.on('zoomanim', onZoomAnim);
            map.on('zoomend', onZoomEnd);
            map.on('moveend', applyAll);
        }
        discover();
        applyAll();
        return true;
    }

    function boot() {
        if (state.map) return;
        var map = root._dlMap || root.map || null;
        if (map && typeof map.getContainer === 'function') attach(map);
    }

    var api = {
        VERSION: '2026-12-12-hist-shift-v6-zoom-animation',
        MAX_OFFSET_M: MAX_OFFSET_M,
        LONG_PRESS_MS: LONG_PRESS_MS,
        attach: attach,
        activeTargets: activeTargets,
        setEnabled: setEnabled,
        isEnabled: isEnabled,
        getOffset: getOffset,
        getRevision: function () { return shiftRevision; },
        setOffset: setOffset,
        reset: reset,
        showPanel: showPanel,
        hidePanel: hidePanel,
        clampOffset: clampOffset,
        _state: state
    };
    root.DetectLabHistShift = api;

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
    var attempts = 0;
    var timer = root.setInterval(function () {
        attempts += 1;
        if (state.map || attempts > 60) { root.clearInterval(timer); return; }
        boot();
    }, 250);
}(typeof window !== 'undefined' ? window : this, typeof document !== 'undefined' ? document : null));
