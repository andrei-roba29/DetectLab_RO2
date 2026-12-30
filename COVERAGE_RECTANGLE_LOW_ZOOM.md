# Chenarul roșu de extindere — doar la zoom mic, când lipsesc tile-urile

## Problemă

Hărțile istorice premium (**Austro-Ungaria sec. XIX**, **Charta Principatelor (1864)**, **Mieg (1778)**, dar și celelalte foi din același grup) rămân vizibile și la zoomuri mai mari decât rezoluția lor nativă (Leaflet scalează ultimul nivel de tile-uri). `updatePremiumMapCoverageVisibility` folosea însă un interval `[coverageMinZoom, coverageMaxZoom]` și **readucea dreptunghiul roșu de acoperire peste `coverageMaxZoom`**, exact acolo unde harta încă se vedea — un chenar roșiatic enervant peste basemap. În plus, `coverageMinZoom: 0` era tratat ca „nespecificat” (`|| 8`), deci Austro-Ungaria afișa chenarul la z0–7 deși are tile-uri începând de la z0.

## Regulă nouă

Dreptunghiul roșu (`pane_hist_coverage`, `.premium-map-coverage`) este un **indicator de zoom mic**: se afișează doar când stratul e pornit **și** `currentZoom < coverageMinZoom` (primul zoom cu tile-uri al arhivei/serviciului; implicit 8). Odată ce tile-urile există, chenarul nu mai reapare la niciun zoom superior, inclusiv peste `maxNativeZoom` unde foaia e scalată.

## Ce s-a schimbat

- `js/map-app.js`
  - `updatePremiumMapCoverageVisibility`: condiția devine `currentZoom < tilesBeginZoom && !!sourceLayer && map.hasLayer(sourceLayer)`; `coverageMinZoom: 0` e respectat (`!== undefined` în loc de `|| 8`).
  - Toate cele 13 `coverageMaxZoom` au fost eliminate din `premiumMapCoverageBounds` (nu mai există revenire la zoom mare); comentariile asociate au fost actualizate.
  - `coverageMinZoom` aliniat la `minZoom` real al stratului pentru `walachia` (0) și `banat` (11), ca să nu apară chenar acolo unde tile-urile există deja.
- `test-coverage-rectangle-low-zoom.js` (nou): extrage funcția reală și tabelul real din `js/map-app.js` și verifică, pentru fiecare hartă și fiecare zoom 0–20, că dreptunghiul apare **doar** sub primul zoom cu tile-uri și dispare complet când stratul e oprit; include cazurile raportate (Austro-Ungaria, Charta, Mieg).
- Testele existente care verificau revenirea chenarului peste `coverageMaxZoom` au fost actualizate (`test-premium-pmtiles-maps.js`, `test-premium-historical-arcgis-maps.js`, `test-premium-uk-historical-maps.js`, `test-walachia-footprint.js`).
- `index.html` / `sw.js` / testele care pin versiunea: retag `?v=20261230-coverage-low-zoom`, `CACHE_NAME = detectlab-v424-coverage-low-zoom`, ca instalările PWA să primească fixul.

## Verificare

```bash
node test-coverage-rectangle-low-zoom.js
node test-premium-pmtiles-maps.js
node test-premium-historical-arcgis-maps.js
node test-sat60-fetch.js
node test-vegetation-fingerprint.js
```

Manual: pornește Austro-Ungaria / Charta / Mieg, mergi la zoom mare (peste z14 / z11 / z15) și la zoom mediu — harta rămâne vizibilă fără chenar roșu; la zoom foarte mic, sub primul nivel cu tile-uri al unei hărți (ex. sub z7 pentru Transilvania 1859, sub z11 pentru Banat), chenarul indică unde se află foaia cât timp stratul e activ.
