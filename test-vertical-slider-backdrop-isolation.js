'use strict';
// Regression test: vertical opacity slider must keep its frosted-glass
// backdrop-filter isolated on a childless ::before layer (z-index: -1 inside
// isolation: isolate) so Chromium / WebKit cannot draw an empty blurred box
// while dropping or occluding the rotated range slider and × close button.
// Also verifies: no redundant 250 ms --slider-pct / textContent /
// aria-valuetext churn, immediate sync when opening the Satellite pair,
// balanced CSS braces, and matching index.html / sw.js cache tags.
// Usage: node test-vertical-slider-backdrop-isolation.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = rel => fs.readFileSync(path.join(__dirname, rel), 'utf8');
const css = read('css/styles.css');
const voSrc = read('js/vertical-opacity-control.js');
const html = read('index.html');
const sw = read('sw.js');

const TAG = '20261215-vertical-slider-paint';

/* ── 1. CSS syntax sanity (balanced braces outside comments/strings) ────── */
{
    let depth = 0, i = 0, inStr = null;
    while (i < css.length) {
        const ch = css[i], nxt = css[i + 1];
        if (!inStr && ch === '/' && nxt === '*') {
            const end = css.indexOf('*/', i + 2);
            assert(end !== -1, 'unclosed CSS comment in styles.css');
            i = end + 2;
            continue;
        }
        if (inStr) {
            if (ch === '\\') { i += 2; continue; }
            if (ch === inStr) inStr = null;
        } else if (ch === '"' || ch === "'") {
            inStr = ch;
        } else if (ch === '{') {
            depth++;
        } else if (ch === '}') {
            depth--;
            assert(depth >= 0, 'unexpected closing brace in styles.css at offset ' + i);
        }
        i++;
    }
    assert.strictEqual(depth, 0, 'unclosed brace(s) in styles.css: ' + depth);
    console.log('  ✓ css/styles.css braces balanced');
}

/* ── 2. Helper to extract rule body by exact selector (outside @media) ──── */
function ruleBody(selector) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const re = new RegExp('(?:^|\\}|\\*/)\\s*' + escaped + '\\s*\\{([^}]*)\\}');
    const m = css.match(re);
    return m ? m[1] : '';
}

/* ── 3. Backdrop-filter isolation & stacking order ──────────────────────── */
{
    const base = ruleBody('.vertical-opacity-control');
    assert(base, '.vertical-opacity-control base rule exists');
    assert(/isolation:\s*isolate/.test(base), 'base card establishes isolation: isolate');
    assert(/transform:\s*translate3d\(16px,\s*-50%,\s*0\)/.test(base),
        'base card slides via translate3d without fractional scale()');

    const visible = ruleBody('.vertical-opacity-control.visible');
    assert(/transform:\s*translate3d\(0,\s*-50%,\s*0\)/.test(visible),
        'visible card settles at translate3d(0, -50%, 0)');
    assert(/transition-delay:\s*0s/.test(visible), 'visible card clears visibility delay');

    const liveShell = ruleBody('.map-frame .vertical-opacity-control');
    assert(liveShell, '.map-frame .vertical-opacity-control shell rule exists');
    assert(/background:\s*transparent/.test(liveShell), 'live shell background is transparent');
    assert(/border-color:\s*transparent/.test(liveShell), 'live shell border-color is transparent (preserves 1px padding box)');
    assert(/box-shadow:\s*none/.test(liveShell), 'live shell shadow is delegated to ::before');
    assert(/backdrop-filter:\s*none/.test(liveShell) && /-webkit-backdrop-filter:\s*none/.test(liveShell),
        'live shell carries no backdrop-filter of its own (no nested backdrop root)');
    assert(!/\btransition\s*:/.test(liveShell),
        'live shell does not declare transition shorthand (keeps .visible transition-delay and prefers-reduced-motion)');

    const liveHover = ruleBody('.map-frame .vertical-opacity-control:hover');
    assert(/border-color:\s*transparent/.test(liveHover),
        'live shell stays transparent on hover (no double border)');

    const backing = ruleBody('.map-frame .vertical-opacity-control::before');
    assert(backing, '.map-frame .vertical-opacity-control::before backing rule exists');
    assert(/content:\s*''/.test(backing), '::before is rendered');
    assert(/position:\s*absolute/.test(backing), '::before is out-of-flow (does not consume a grid cell)');
    assert(/inset:\s*-1px/.test(backing), '::before covers the full outer border box');
    assert(/z-index:\s*-1/.test(backing), '::before sits strictly behind all card children');
    assert(/pointer-events:\s*none/.test(backing), '::before never blocks slider or close button hits');
    assert(/background:\s*var\(--ctl-bg\)/.test(backing) &&
           /border:\s*1px\s+solid\s+var\(--ctl-border\)/.test(backing) &&
           /border-radius:\s*var\(--ctl-radius\)/.test(backing) &&
           /box-shadow:\s*var\(--ctl-shadow\)/.test(backing),
        '::before preserves the exact --ctl-* material');
    assert(/backdrop-filter:\s*none/.test(backing) && /-webkit-backdrop-filter:\s*none/.test(backing),
        '::before keeps backdrop-filter disabled while the card is hidden');

    const backingVisible = ruleBody('.map-frame .vertical-opacity-control.visible:not(.auth-hidden)::before');
    assert(/backdrop-filter:\s*var\(--ctl-blur\)/.test(backingVisible) &&
           /-webkit-backdrop-filter:\s*var\(--ctl-blur\)/.test(backingVisible),
        '::before enables --ctl-blur only when the card is visible and not auth-hidden');

    const backingHover = ruleBody('.map-frame .vertical-opacity-control:hover::before');
    assert(/border-color:\s*var\(--ctl-border-hover\)/.test(backingHover),
        'hover highlights ::before border');

    const closeBtn = ruleBody('.vertical-opacity-close');
    assert(/z-index:\s*2/.test(closeBtn) &&
           /transform:\s*translateZ\(0\)/.test(closeBtn) &&
           /backface-visibility:\s*hidden/.test(closeBtn),
        '× close button is promoted strictly above ::before (z-index: 2 + translateZ(0))');

    const sliderWrap = ruleBody('.vertical-opacity-slider-wrap');
    assert(/position:\s*relative/.test(sliderWrap) &&
           /z-index:\s*1/.test(sliderWrap) &&
           /transform:\s*translateZ\(0\)/.test(sliderWrap) &&
           /backface-visibility:\s*hidden/.test(sliderWrap),
        'slider wrapper sits above ::before (z-index: 1 + translateZ(0)) and below × (z-index: 2)');

    const slider = ruleBody('.vertical-opacity-slider');
    assert(/transform:\s*translate3d\(-50%,\s*-50%,\s*0\)\s*rotate\(-90deg\)/.test(slider) &&
           /backface-visibility:\s*hidden/.test(slider),
        'rotated range input uses translate3d + backface-visibility: hidden');

    const title = ruleBody('.vertical-opacity-title');
    assert(/position:\s*relative/.test(title) && /z-index:\s*1/.test(title),
        'layer title wrapper has explicit z-index above ::before');

    const value = ruleBody('.vertical-opacity-value');
    assert(/position:\s*relative/.test(value) && /z-index:\s*1/.test(value),
        'value chip has explicit z-index above ::before');

    const caption = ruleBody('.vertical-opacity-caption');
    assert(/z-index:\s*3/.test(caption), 'caption chip has explicit z-index above ::before');

    const gestureDefrost = css.match(/body\.lidar-distance-dragging \.map-frame \.vertical-opacity-control::before,\s*body\.arch-distance-dragging \.map-frame \.vertical-opacity-control::before,\s*body\.map-gesturing \.map-frame \.vertical-opacity-control::before\s*\{([^}]*)\}/);
    assert(gestureDefrost, 'map-gesturing and distance-drag defrost rule targets ::before');
    assert(/background:\s*rgba\(24,\s*19,\s*40,\s*0\.72\)/.test(gestureDefrost[1]) &&
           /backdrop-filter:\s*none\s*!important/.test(gestureDefrost[1]) &&
           /-webkit-backdrop-filter:\s*none\s*!important/.test(gestureDefrost[1]),
        'gesture/drag defrosts ::before and thickens its fallback tint');

    assert(/\.map-frame \.vertical-opacity-control::before\s*\{\s*transition:\s*none;\s*\}/.test(css),
        'prefers-reduced-motion disables ::before transition');

    console.log('  ✓ backdrop-filter isolated on ::before with explicit child stacking & gesture defrost');
}

/* ── 4. JS behaviour: no redundant 250 ms churn + immediate sat pair sync ─ */
{
    const byId = new Map();
    const intervals = [];
    const counters = { setProp: 0, textSet: 0, attrSet: 0 };

    function makeClassList(initial) {
        const set = new Set(initial || []);
        return {
            add: (...ns) => ns.forEach(n => set.add(n)),
            remove: (...ns) => ns.forEach(n => set.delete(n)),
            contains: n => set.has(n),
            toggle: (n, f) => { const on = f === undefined ? !set.has(n) : !!f; if (on) set.add(n); else set.delete(n); return on; }
        };
    }

    function makeEl(id, tag, opts) {
        opts = opts || {};
        const props = Object.create(null);
        const attrs = Object.assign(Object.create(null), opts.attrs || {});
        let _text = opts.text || '';
        const el = {
            id,
            tagName: (tag || 'DIV').toUpperCase(),
            type: opts.type || '',
            min: opts.min !== undefined ? String(opts.min) : '0',
            max: opts.max !== undefined ? String(opts.max) : '100',
            step: opts.step !== undefined ? String(opts.step) : '1',
            value: opts.value !== undefined ? String(opts.value) : '80',
            parentElement: opts.parent || null,
            classList: makeClassList(opts.classes),
            dataset: Object.create(null),
            style: {
                setProperty(k, v) { if (opts.track) counters.setProp++; props[k] = String(v); },
                getPropertyValue(k) { return props[k] || ''; }
            },
            get textContent() { return _text; },
            set textContent(v) { if (opts.track) counters.textSet++; _text = String(v); },
            getAttribute: k => (k in attrs ? attrs[k] : null),
            setAttribute(k, v) { if (opts.track && k === 'aria-valuetext') counters.attrSet++; attrs[k] = String(v); },
            removeAttribute: k => { delete attrs[k]; },
            addEventListener() {},
            dispatchEvent() { return true; },
            querySelectorAll: () => [],
            querySelector: () => null,
            contains: () => false,
            focus() {}
        };
        if (id) byId.set(id, el);
        return el;
    }

    const row = makeEl('satRow', 'DIV');
    const satOpacity = makeEl('satOpacitySlider', 'INPUT', { type: 'range', min: 0, max: 100, value: 42, parent: row });
    const satPeriod = makeEl('satPeriodSlider', 'INPUT', { type: 'range', min: 0, max: 3, value: 2, parent: row });
    const wrap = makeEl('wrap', 'DIV');

    makeEl('verticalOpacityControl', 'DIV', { classes: ['vertical-opacity-control'] });
    const vSlider = makeEl('verticalOpacitySlider', 'INPUT', { type: 'range', min: 0, max: 100, value: 80, parent: wrap, track: true });
    const vOutput = makeEl('verticalOpacityValue', 'OUTPUT', { text: '80%', track: true });
    makeEl('verticalOpacityLayer', 'SPAN');
    makeEl('verticalOpacityCaption', 'SPAN');
    makeEl('verticalOpacityClose', 'BUTTON');
    makeEl('verticalOpacityActions', 'DIV');

    makeEl('verticalSatPeriodControl', 'DIV', { classes: ['vertical-opacity-control', 'vertical-period-control'] });
    const pSlider = makeEl('verticalSatPeriodSlider', 'INPUT', { type: 'range', min: 0, max: 3, value: 3, track: true });
    const pOutput = makeEl('verticalSatPeriodValue', 'OUTPUT', { text: '2025', track: true });
    makeEl('verticalSatPeriodCaption', 'SPAN');
    makeEl('verticalSatPeriodLayer', 'SPAN');

    const sandbox = {
        window: null,
        document: {
            readyState: 'complete',
            documentElement: { classList: makeClassList() },
            body: { classList: makeClassList() },
            getElementById: id => byId.get(id) || null,
            querySelectorAll: sel => {
                if (sel.includes('transp-slider')) return [satOpacity];
                if (sel === 'input[type="range"]') return [satOpacity, satPeriod, vSlider, pSlider];
                if (sel === '#satPeriodTicks span') return ['2012', '2018', '2021', '2025'].map(t => ({ textContent: t }));
                return [];
            },
            querySelector: sel => sel === '#satPeriodTicks span:last-child' ? { textContent: '2025' } : null,
            addEventListener() {}
        },
        Event: function (t) { this.type = t; },
        setInterval: fn => { intervals.push(fn); return intervals.length; },
        clearInterval() {},
        setTimeout: () => 1,
        clearTimeout() {},
        console
    };
    sandbox.window = sandbox;
    vm.runInNewContext(voSrc, sandbox, { filename: 'vertical-opacity-control.js' });

    // Opening Satellite pair syncs primary opacity fill immediately (before the 250 ms interval ticks).
    sandbox.DetectLabVerticalOpacity.select('satOpacitySlider');
    assert.strictEqual(vSlider.style.getPropertyValue('--slider-pct'), '42.00%',
        'showSatellitePair immediately syncs primary opacity slider --slider-pct');
    assert.strictEqual(vOutput.textContent, '42%', 'primary opacity output synced immediately');
    assert.strictEqual(pSlider.style.getPropertyValue('--slider-pct'), '66.67%',
        'period slider fill synced immediately');
    assert.strictEqual(pOutput.textContent, '2021', 'period output synced immediately');
    assert(intervals.length > 0, 'programmatic sync interval started');

    // Subsequent 250 ms ticks with unchanged values must perform zero style/DOM writes.
    const snap = { ...counters };
    const tick = intervals[intervals.length - 1];
    tick(); tick(); tick();
    assert.deepStrictEqual(counters, snap,
        'idle 250 ms sync ticks skip redundant --slider-pct / textContent / aria-valuetext writes');

    // A real external value change does write once and stabilizes again.
    satOpacity.value = '75';
    tick();
    assert.strictEqual(vSlider.style.getPropertyValue('--slider-pct'), '75.00%');
    assert.strictEqual(vOutput.textContent, '75%');
    const snap2 = { ...counters };
    assert(snap2.setProp === snap.setProp + 1 && snap2.textSet === snap.textSet + 1 && snap2.attrSet === snap.attrSet + 1,
        'changed value updates --slider-pct, textContent, and aria-valuetext exactly once');
    tick();
    assert.deepStrictEqual(counters, snap2, 'stays quiet after catching up');

    console.log('  ✓ Satellite pair syncs immediately and idle 250 ms ticks cause zero DOM/style churn');
}

/* ── 5. PWA cache-busting & precache wiring ─────────────────────────────── */
{
    for (const asset of ['css/styles.css', 'js/vertical-opacity-control.js']) {
        /* The stylesheet keeps this release's tag; the control script was
         * retagged by the PMTiles release (slider map gained two layers). */
        const url = asset + '?v=' + (asset === 'js/vertical-opacity-control.js' ? '20261227-pmtiles-hist' : TAG);
        assert(html.includes(url), 'index.html loads ' + url);
        assert(sw.includes("'" + url + "'"), 'sw.js precaches ' + url);
    }
    assert(sw.includes("const CACHE_NAME = 'detectlab-v422-pmtiles-historical-maps'"),
        'sw.js CACHE_NAME bumped to v422-pmtiles-historical-maps');
    console.log('  ✓ cache wiring (?v=' + TAG + ', detectlab-v422-pmtiles-historical-maps)');
}

console.log('✅ test-vertical-slider-backdrop-isolation.js passed.');
