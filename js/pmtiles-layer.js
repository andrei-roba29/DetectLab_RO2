/* =====================================================================
 * pmtiles-layer.js — Leaflet raster layer for PMTiles archives
 * ---------------------------------------------------------------------
 * The premium historical sheets (Austro-Hungarian 1869–1912, Kummerer /
 * Galicia 1855, Charta Principatelor, Mieg) are served as single-file
 * PMTiles archives on Supabase Storage instead of one HTTP request per
 * XYZ tile. A PMTiles archive is NOT a tile template: the browser must
 * read the header (127 B), the root/leaf directories and finally the
 * tile bytes, each with its own HTTP Range request. That is exactly
 * what the vendored protomaps/pmtiles build (js/vendor/pmtiles.js,
 * global `pmtiles`) does — this module is the thin Leaflet adapter
 * around it, in the same shape as the other country layer modules
 * (js/ahn-layer.js & friends).
 *
 * Why not upstream's `pmtiles.leafletRasterLayer`? It calls Leaflet's
 * done() callback synchronously after assigning the blob URL, before
 * the <img> has decoded. That is fine for a tile that stays in the DOM
 * (Leaflet paints it when it loads) but the 2D→3D mirror
 * (js/map3d-mirror.js renderTile) snapshots the element to a canvas —
 * it would snapshot a not-yet-decoded image and drape blanks. This
 * adapter follows the GridLayer contract properly: done() fires from
 * the <img> `load` event, errors go through done(err) (→ `tileerror`),
 * and a tile that simply does not exist in the archive is reported as
 * an invisible loaded tile (the sheet's ragged edges are not outages).
 *
 * Fetching notes (verified against the live bucket, see
 * PMTILES_HISTORICAL_MAPS.md): the public `Harti` bucket answers
 * `Range` requests with 206 + Content-Range, sends
 * `Access-Control-Allow-Origin: *` on both the GET and the OPTIONS
 * preflight (including the `range` request header), and stores the
 * archives as `application/vnd.pmtiles`. Tile compression in these
 * archives is "none"; the gzip-compressed directories/metadata are
 * decompressed by the pmtiles library (DecompressionStream).
 *
 * Exposes `window.DetectLabPMTiles`:
 *   .available                 → true when Leaflet + pmtiles are loaded
 *   .createLayer(url, options) → L.GridLayer instance for one archive
 *   .sourceFor(url)            → the shared pmtiles.PMTiles instance
 *   .sources()                 → every shared instance created so far
 *                                (the 3D view hands these to its
 *                                MapLibre `pmtiles://` protocol so the
 *                                header/directory cache is shared)
 *   .tileBlobUrl(url, z, x, y) → Promise<blob URL | null> for one tile
 *                                (layer-panel row previews)
 * Options are ordinary Leaflet GridLayer options (pane, opacity,
 * minZoom, maxZoom, maxNativeZoom, bounds, tileSize, attribution…)
 * plus `dlDefId` (registry id, read by the 3D mirror / health guard)
 * and `pmtilesUrl` (set from the createLayer url argument).
 *
 * Must load after js/leaflet.js and js/vendor/pmtiles.js, before
 * js/map-app.js. No build step, no dependencies beyond those two.
 * ===================================================================== */
(function (root) {
    'use strict';

    function available() {
        return !!(root.L && root.pmtiles && typeof root.pmtiles.PMTiles === 'function');
    }

    /* ── shared archive instances ────────────────────────────────────────
     * One pmtiles.PMTiles per archive URL: its header + directory cache
     * is then fetched once whether the tiles end up in the 2D Leaflet
     * layer, a panel-row preview or the 3D MapLibre protocol. */
    var sources = {};

    function sourceFor(url) {
        if (!available() || !url) return null;
        if (!sources[url]) sources[url] = new root.pmtiles.PMTiles(url);
        return sources[url];
    }

    function sourcesList() {
        return Object.keys(sources).map(function (url) { return sources[url]; });
    }

    /* ── header (mime + vector check), fetched once per archive ──────── */
    var HEADER_MIME = { 2: 'image/png', 3: 'image/jpeg', 4: 'image/webp', 5: 'image/avif' };
    var headers = {};
    var vectorWarned = {};

    function headerFor(source, url) {
        if (!headers[url]) {
            headers[url] = source.getHeader().then(function (header) {
                /* TileType 1 = MVT, 6 = MLT: vector archives cannot be
                 * drawn as raster <img> tiles. Say so once, loudly,
                 * instead of leaving silent blank rows. */
                if ((header.tileType === 1 || header.tileType === 6) && !vectorWarned[url]) {
                    vectorWarned[url] = true;
                    if (root.console && console.error) {
                        console.error('[PMTiles] ' + url + ' contains vector tiles; ' +
                            'DetectLabPMTiles draws raster archives only.');
                    }
                }
                return header;
            });
        }
        return headers[url];
    }

    /* The declared tile type is not always the whole story (the
     * bukowina1856 archives hold a PNG placeholder tile at z1 inside a
     * JPEG archive), so sniff the magic bytes and trust them first —
     * the <img> decoder sniffs too, this only keeps the Blob honest. */
    function sniffMime(data) {
        if (!data) return '';
        var b = data instanceof Uint8Array ? data : new Uint8Array(data.slice ? data.slice(0, 16) : []);
        if (b.length >= 2 && b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
        if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
        if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) return 'image/webp';
        return '';
    }

    function revoke(url) {
        if (url && root.URL && typeof root.URL.revokeObjectURL === 'function') {
            try { root.URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
        }
    }

    /* One tile of one archive as a blob URL (panel-row previews), or
     * null when the archive holds no tile there / the library is absent. */
    function tileBlobUrl(url, z, x, y) {
        var source = sourceFor(url);
        if (!source) return Promise.resolve(null);
        return headerFor(source, url).then(function (header) {
            return source.getZxy(z, x, y).then(function (resp) {
                if (!resp || !resp.data) return null;
                var mime = sniffMime(resp.data) || HEADER_MIME[header.tileType] || '';
                return root.URL.createObjectURL(new root.Blob([resp.data], { type: mime }));
            });
        }).catch(function () { return null; });
    }

    var L = root.L;
    if (!L || !L.GridLayer) {
        /* Not fatal: map-app.js checks .available and falls back to an
         * empty grid layer, so the toggles still exist in test rigs
         * that load map-app.js without Leaflet/pmtiles. */
        root.DetectLabPMTiles = {
            available: false,
            createLayer: function () { return null; },
            sourceFor: function () { return null; },
            sources: function () { return []; },
            tileBlobUrl: function () { return Promise.resolve(null); },
            _sniffMime: sniffMime
        };
        return;
    }

    var PmtilesGridLayer = L.GridLayer.extend({
        createTile: function (coords, done) {
            var doc = root.document;
            var el = doc.createElement('img');
            el.alt = '';
            var url = this.options.pmtilesUrl;
            var source = sourceFor(url);
            var settled = false;
            function finish(err) {
                if (settled) return;
                settled = true;
                done(err, el);
            }
            if (!source) {
                el.style.display = 'none';
                finish(new Error('[PMTiles] pmtiles library (js/vendor/pmtiles.js) is not loaded'));
                return el;
            }
            var controller = typeof AbortController === 'function' ? new AbortController() : null;
            el._dlPmtilesAbort = controller;
            headerFor(source, url).then(function (header) {
                return source.getZxy(coords.z, coords.x, coords.y,
                    controller ? controller.signal : undefined).then(function (resp) {
                    if (!resp || !resp.data) {
                        /* No tile in the archive for this z/x/y (outside
                         * the sheet) — an invisible tile, not an error:
                         * the coverage rectangle already tells that story. */
                        el.style.display = 'none';
                        finish(undefined);
                        return;
                    }
                    var mime = sniffMime(resp.data) || HEADER_MIME[header.tileType] || '';
                    var blobUrl = root.URL.createObjectURL(new root.Blob([resp.data], { type: mime }));
                    el._dlPmtilesBlobUrl = blobUrl;
                    function onload() {
                        el.removeEventListener('load', onload);
                        el.removeEventListener('error', onerror);
                        finish(undefined);
                    }
                    function onerror() {
                        el.removeEventListener('load', onload);
                        el.removeEventListener('error', onerror);
                        revoke(blobUrl);
                        el._dlPmtilesBlobUrl = null;
                        finish(new Error('[PMTiles] tile image failed to decode: ' +
                            coords.z + '/' + coords.x + '/' + coords.y));
                    }
                    el.addEventListener('load', onload);
                    el.addEventListener('error', onerror);
                    el.src = blobUrl;
                });
            }).catch(function (err) {
                /* Aborted because Leaflet removed the tile — the tile is
                 * already gone from _tiles, so there is nobody to settle. */
                if (err && err.name === 'AbortError') return;
                finish(err instanceof Error ? err : new Error(String(err)));
            });
            return el;
        },

        _removeTile: function (key) {
            var tile = this._tiles && this._tiles[key];
            if (tile && tile.el) {
                if (tile.el._dlPmtilesAbort) {
                    try { tile.el._dlPmtilesAbort.abort(); } catch (e) { /* ignore */ }
                }
                revoke(tile.el._dlPmtilesBlobUrl);
                tile.el._dlPmtilesBlobUrl = null;
            }
            return L.GridLayer.prototype._removeTile.call(this, key);
        }
    });

    function createLayer(url, options) {
        var opts = {};
        Object.keys(options || {}).forEach(function (key) { opts[key] = options[key]; });
        opts.pmtilesUrl = url;
        var layer = new PmtilesGridLayer(opts);
        if (opts.dlDefId) layer._dlDefId = opts.dlDefId;
        /* Start the header + root directory fetch now, so the first
         * tiles the user asks for already know the archive's mime type
         * (and a dead archive URL fails in the console immediately,
         * not one tile at a time). */
        var source = sourceFor(url);
        if (source) {
            headerFor(source, url).catch(function (err) {
                if (root.console && console.warn) {
                    console.warn('[PMTiles] could not read archive header for ' + url + ':', err);
                }
            });
        }
        return layer;
    }

    root.DetectLabPMTiles = {
        available: available(),
        createLayer: createLayer,
        sourceFor: sourceFor,
        sources: sourcesList,
        tileBlobUrl: tileBlobUrl,
        Layer: PmtilesGridLayer,
        _sniffMime: sniffMime,
        _headerMime: HEADER_MIME
    };
}(typeof window !== 'undefined' ? window : globalThis));
