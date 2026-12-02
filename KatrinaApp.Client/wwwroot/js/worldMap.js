// Leaflet-backed world map used by the WorldMap Blazor component.
// Requires the global `L` (wwwroot/lib/leaflet) and, for the vector basemap, `maplibregl` plus the
// Leaflet bridge `L.maplibreGL` (wwwroot/lib/maplibre). Without WebGL it falls back to raster tiles.

import { customColors, luminance, mix, rgba } from './atlas.js';

const THEMES = ['light', 'dark', 'emerald', 'navy', 'blue', 'midnight', 'sand', 'custom'];
// Themes with a pale basemap: markers get a soft outline (matches the .atlas-pale .km-art rule in atlas.css).
const PALE_THEMES = new Set(['light', 'sand']);
// How far out the map can zoom normally (1 ≈ a 5000 km scale bar). Framing an export allows zoom 0.
const MIN_ZOOM = 1;
const LABEL_POSITIONS = new Set(['right', 'left', 'above', 'below']);
const DEFAULT_SETTINGS = {
    showBorders: true, showCountryNames: true, showCityNames: true, showPlaceLabels: true, markerZoom: null,
    customSea: null, customLand: null,
};
// Limits for markers that scale with the map, so they never vanish or swamp the screen.
const MIN_MARKER_SCALE = 0.05;
const MAX_MARKER_SCALE = 8;
// Exports can be stretched sideways ("fill space") by up to this much.
const MAX_EXPORT_STRETCH = 2.5;

// ---------- Vector basemap (OpenFreeMap / OpenMapTiles schema, no API key) ----------

const OFM = 'https://tiles.openfreemap.org';
const NAME = ['coalesce', ['get', 'name:en'], ['get', 'name_en'], ['get', 'name']];

const PALETTES = {
    light: {
        land: '#eceae6', water: '#c6d3dd', ice: '#f7f7f5', park: '#dfe6d8', building: '#e0ddd8',
        road: '#ffffff', roadMinor: '#f7f6f3', border: '#8f8c99', state: '#c2bfc9',
        countryText: '#4f5663', cityText: '#2f343c', townText: '#565c66', halo: 'rgba(255,255,255,0.92)',
    },
    dark: {
        land: '#2e2f33', water: '#18191c', ice: '#3a3b40', park: '#303631', building: '#36373c',
        road: '#45464c', roadMinor: '#3a3b40', border: '#6d6e78', state: '#46474e',
        countryText: '#a2a5ad', cityText: '#d4d6db', townText: '#a9acb3', halo: 'rgba(20,21,24,0.9)',
    },
    emerald: {
        land: '#3daa87', water: '#11523f', ice: '#74c9aa', park: '#47b28f', building: '#4cb592',
        road: '#5dc19f', roadMinor: '#53b895', border: '#1a6e55', state: '#2f8f71',
        countryText: '#e9fff6', cityText: '#f2fffa', townText: '#d3f4e7', halo: 'rgba(12,72,55,0.85)',
    },
    // McKinsey-style deep blue (#051c2c) with slightly lighter navy land.
    navy: {
        land: '#123653', water: '#051c2c', ice: '#1b4467', park: '#143b59', building: '#183f5e',
        road: '#1e4a6d', roadMinor: '#1a4262', border: '#3d6f96', state: '#24506f',
        countryText: '#9db8cf', cityText: '#e3edf5', townText: '#a9c0d3', halo: 'rgba(5,28,44,0.9)',
    },
    // A brighter, lighter take on navy.
    blue: {
        land: '#24609a', water: '#0b3d6e', ice: '#3572aa', park: '#2a679f', building: '#2c6aa3',
        road: '#3474ad', roadMinor: '#2f6ca4', border: '#6fa3d3', state: '#3f7bb3',
        countryText: '#cfe2f3', cityText: '#f0f6fc', townText: '#c3d8ec', halo: 'rgba(11,61,110,0.9)',
    },
    midnight: {
        land: '#1b1e3a', water: '#070818', ice: '#262a4d', park: '#1e2240', building: '#22264a',
        road: '#2b3058', roadMinor: '#252a4f', border: '#4a4f80', state: '#2f3460',
        countryText: '#a9add6', cityText: '#e4e6fa', townText: '#b1b4d8', halo: 'rgba(7,8,24,0.9)',
    },
    sand: {
        land: '#f3ebdd', water: '#c9d8d5', ice: '#fbf8f2', park: '#e6e2cc', building: '#e7dfd1',
        road: '#ffffff', roadMinor: '#f8f3ea', border: '#a08f78', state: '#cbbfae',
        countryText: '#6b5a45', cityText: '#3b3226', townText: '#6e604f', halo: 'rgba(250,246,238,0.92)',
    },
};

// Basemap colours for the user's own sea / land colours, in the same shape as PALETTES entries.
function customPalette(settings) {
    const { sea, land } = customColors(settings?.customSea, settings?.customLand);
    const darkLand = luminance(land) < 0.4;
    const ink = darkLand ? '#ffffff' : '#000000';
    return {
        land, water: sea,
        ice: mix(land, '#ffffff', 0.15), park: mix(land, ink, 0.04), building: mix(land, ink, 0.07),
        road: mix(land, ink, 0.12), roadMinor: mix(land, ink, 0.07), border: mix(land, ink, 0.4), state: mix(land, ink, 0.18),
        countryText: mix(land, ink, 0.65), cityText: mix(land, ink, 0.88), townText: mix(land, ink, 0.7),
        halo: rgba(darkLand ? mix(land, '#000000', 0.45) : mix(land, '#ffffff', 0.6), 0.88),
    };
}

function paletteFor(theme, settings) {
    return theme === 'custom' ? customPalette(settings) : (PALETTES[theme] ?? PALETTES.light);
}

function isPale(theme, settings) {
    return theme === 'custom' ? luminance(customPalette(settings).land) > 0.45 : PALE_THEMES.has(theme);
}

function buildStyle(theme, settings) {
    const p = paletteFor(theme, settings);
    const show = on => (on ? 'visible' : 'none');
    const borders = show(settings.showBorders);
    const countries = show(settings.showCountryNames);
    const cities = show(settings.showCityNames);
    const source = 'openmaptiles';
    const lines = ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false];
    const halo = { 'text-halo-color': p.halo, 'text-halo-width': 1.4, 'text-halo-blur': 0.4 };
    const adminLevel = ['all', ['==', ['typeof', ['get', 'admin_level']], 'number'], ['!=', ['get', 'maritime'], 1]];

    const place = (id, cls, minzoom, sizes, color, font = 'Noto Sans Regular') => ({
        id, type: 'symbol', source, 'source-layer': 'place', minzoom,
        filter: ['==', ['get', 'class'], cls],
        layout: {
            visibility: cities,
            'text-field': NAME,
            'text-font': [font],
            'text-size': ['interpolate', ['linear'], ['zoom'], ...sizes],
            'text-max-width': 8,
            'symbol-sort-key': ['coalesce', ['get', 'rank'], 99],
        },
        paint: { 'text-color': color, ...halo },
    });

    return {
        version: 8,
        name: `atlas-${theme}`,
        glyphs: `${OFM}/fonts/{fontstack}/{range}.pbf`,
        sources: { [source]: { type: 'vector', url: `${OFM}/planet` } },
        layers: [
            { id: 'background', type: 'background', paint: { 'background-color': p.land } },
            {
                id: 'ice', type: 'fill', source, 'source-layer': 'landcover',
                filter: ['==', ['get', 'class'], 'ice'],
                paint: { 'fill-color': p.ice, 'fill-opacity': 0.7 },
            },
            {
                id: 'park', type: 'fill', source, 'source-layer': 'park', minzoom: 7,
                paint: { 'fill-color': p.park, 'fill-opacity': 0.6 },
            },
            {
                id: 'water', type: 'fill', source, 'source-layer': 'water',
                filter: ['!=', ['get', 'brunnel'], 'tunnel'],
                paint: { 'fill-color': p.water },
            },
            {
                id: 'waterway', type: 'line', source, 'source-layer': 'waterway', minzoom: 7,
                filter: ['!=', ['get', 'brunnel'], 'tunnel'],
                paint: { 'line-color': p.water, 'line-width': ['interpolate', ['linear'], ['zoom'], 7, 0.5, 14, 2.5] },
            },
            {
                id: 'roads-minor', type: 'line', source, 'source-layer': 'transportation', minzoom: 10,
                filter: ['all', lines, ['match', ['get', 'class'], ['secondary', 'tertiary', 'minor'], true, false]],
                layout: { 'line-cap': 'round', 'line-join': 'round' },
                paint: { 'line-color': p.roadMinor, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.5, 16, 5] },
            },
            {
                id: 'roads-major', type: 'line', source, 'source-layer': 'transportation', minzoom: 5,
                filter: ['all', lines, ['match', ['get', 'class'], ['motorway', 'trunk', 'primary'], true, false]],
                layout: { 'line-cap': 'round', 'line-join': 'round' },
                paint: { 'line-color': p.road, 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.4, 10, 1.6, 16, 7] },
            },
            {
                id: 'buildings', type: 'fill', source, 'source-layer': 'building', minzoom: 13,
                paint: { 'fill-color': p.building, 'fill-opacity': 0.8 },
            },
            {
                id: 'border-state', type: 'line', source, 'source-layer': 'boundary', minzoom: 3,
                filter: ['all', adminLevel, ['>=', ['get', 'admin_level'], 3], ['<=', ['get', 'admin_level'], 4]],
                layout: { visibility: borders, 'line-join': 'round' },
                paint: {
                    'line-color': p.state,
                    'line-dasharray': [2, 2],
                    'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.5, 10, 1.4],
                },
            },
            {
                id: 'border-disputed', type: 'line', source, 'source-layer': 'boundary',
                filter: ['all', adminLevel, ['==', ['get', 'admin_level'], 2], ['==', ['get', 'disputed'], 1]],
                layout: { visibility: borders, 'line-join': 'round' },
                paint: {
                    'line-color': p.border,
                    'line-dasharray': [3, 3],
                    'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.6, 6, 1.3, 10, 2],
                },
            },
            {
                id: 'border-country', type: 'line', source, 'source-layer': 'boundary',
                filter: ['all', adminLevel, ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'disputed'], 1]],
                layout: { visibility: borders, 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': p.border,
                    'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.6, 6, 1.4, 10, 2.2],
                },
            },
            place('label-village', 'village', 10, [10, 10, 15, 14], p.townText),
            place('label-town', 'town', 6, [6, 10, 12, 15], p.townText),
            place('label-city', 'city', 2, [2, 10, 6, 13, 12, 19], p.cityText),
            // Last so country names win label placement.
            {
                id: 'label-country', type: 'symbol', source, 'source-layer': 'place', maxzoom: 9,
                filter: ['==', ['get', 'class'], 'country'],
                layout: {
                    visibility: countries,
                    'text-field': NAME,
                    'text-font': ['Noto Sans Bold'],
                    'text-transform': 'uppercase',
                    'text-letter-spacing': 0.08,
                    'text-max-width': 7,
                    'text-size': ['interpolate', ['linear'], ['zoom'],
                        1, ['case', ['<=', ['coalesce', ['get', 'rank'], 9], 2], 10, 8],
                        6, ['case', ['<=', ['coalesce', ['get', 'rank'], 9], 2], 17, 13]],
                    'symbol-sort-key': ['coalesce', ['get', 'rank'], 99],
                },
                paint: { 'text-color': p.countryText, ...halo },
            },
        ],
    };
}

function canUseWebGL() {
    if (typeof maplibregl === 'undefined' || typeof L.maplibreGL !== 'function') return false;
    try {
        const canvas = document.createElement('canvas');
        return !!(canvas.getContext('webgl2') || canvas.getContext('webgl'));
    } catch {
        return false;
    }
}

// ---------- Raster fallback (Esri Canvas; only the label overlay can be toggled) ----------

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas';
const ESRI_ATTRIBUTION = 'Tiles &copy; <a href="https://www.esri.com" target="_blank" rel="noopener">Esri</a> &mdash; Esri, HERE, Garmin, &copy; OpenStreetMap contributors';
const RASTER = {
    light: { base: 'World_Light_Gray_Base', labels: 'World_Light_Gray_Reference' },
    dark: { base: 'World_Dark_Gray_Base', labels: 'World_Dark_Gray_Reference' },
    emerald: { base: 'World_Dark_Gray_Base', labels: null },
    navy: { base: 'World_Dark_Gray_Base', labels: 'World_Dark_Gray_Reference' },
    blue: { base: 'World_Dark_Gray_Base', labels: 'World_Dark_Gray_Reference' },
    midnight: { base: 'World_Dark_Gray_Base', labels: 'World_Dark_Gray_Reference' },
    sand: { base: 'World_Light_Gray_Base', labels: 'World_Light_Gray_Reference' },
};
const esriUrl = name => `${ESRI}/${name}/MapServer/tile/{z}/{y}/{x}`;

// ---------- Markers ----------

function makeIcon(m, extraClass) {
    const classes = ['km-marker'];
    if (m.animate) classes.push('km-animate');
    if (m.selected) classes.push('km-selected');
    if (extraClass) classes.push(extraClass);

    const inner = document.createElement('div');
    inner.className = 'km-inner';
    inner.style.setProperty('--km-hit', `${m.hit}px`);
    inner.style.setProperty('--km-ax', `${m.ax}px`);
    inner.style.setProperty('--km-ay', `${m.ay}px`);
    inner.style.setProperty('--km-hx', `${m.hx}px`);
    inner.style.setProperty('--km-hy', `${m.hy}px`);
    inner.style.setProperty('--km-color', m.color);

    const art = document.createElement('div');
    art.className = 'km-art';
    art.innerHTML = m.svg; // Generated by MarkerSvgRenderer (no user text).
    inner.appendChild(art);

    if (m.label) {
        const label = document.createElement('span');
        const pos = LABEL_POSITIONS.has(m.labelPos) ? m.labelPos : 'right';
        label.className = `km-label km-label-${pos}`;
        label.textContent = m.label;
        inner.appendChild(label);
    }

    return L.divIcon({
        className: classes.join(' '),
        html: inner,
        iconSize: [m.w, m.h],
        iconAnchor: [m.ax, m.ay],
    });
}

function iconKey(m) {
    return JSON.stringify([m.svg, m.animate, m.selected, m.label, m.labelPos, m.color]);
}

const tooltipOffset = m => [m.hx, m.hy - Math.max(m.hit, 8)];

// ---------- Shooting-star tails under a sideways stretch ----------
// Pins are drawn unstretched, but a tail should still end at the same spot on the map (e.g. from Chicago to
// London). Stretching the map by s turns the tail's direction d into (s·dx, dy), so the tail is re-aimed along
// that direction and lengthened to match, keeping its width. Returns the SVG transform for the .km-tail group.
function tailTransform(rotation, stretch) {
    if (!(stretch > 1.0001)) return `rotate(${rotation})`;
    const rad = rotation * Math.PI / 180;
    const dx = Math.cos(rad) * stretch;
    const dy = Math.sin(rad);
    const angle = Math.atan2(dy, dx) * 180 / Math.PI;
    const k = Math.hypot(dx, dy);
    return `rotate(${angle.toFixed(3)}) scale(${k.toFixed(4)},1)`;
}

function stretchTails(root, stretch) {
    for (const g of root.querySelectorAll('.km-tail')) {
        g.setAttribute('transform', tailTransform(parseFloat(g.dataset.rot) || 0, stretch));
    }
}

// The marker's SVG with its tail re-aimed for `stretch`, and the viewBox grown to fit the longer tail.
// Returns { svg, w, h, ax, ay } in the same units as the marker data (1 = designed pixel).
function stretchedMarker(m, stretch) {
    const same = { svg: m.svg, w: m.w, h: m.h, ax: m.ax, ay: m.ay };
    const tail = m.svg.match(/<g class="km-tail" transform="[^"]*" data-rot="([^"]*)" data-box="([^"]*)">/);
    if (!tail || !(stretch > 1.0001)) return same;
    const rot = parseFloat(tail[1]) || 0;
    const [x0, y0, x1, y1] = tail[2].split(',').map(Number);
    const rad = rot * Math.PI / 180;
    const dx = Math.cos(rad) * stretch;
    const dy = Math.sin(rad);
    const k = Math.hypot(dx, dy);
    const cos = dx / k;
    const sin = dy / k;
    let minX = -m.ax;
    let minY = -m.ay;
    let maxX = m.w - m.ax;
    let maxY = m.h - m.ay;
    for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
        const sx = x * k;
        const px = sx * cos - y * sin;
        const py = sx * sin + y * cos;
        minX = Math.min(minX, px); maxX = Math.max(maxX, px);
        minY = Math.min(minY, py); maxY = Math.max(maxY, py);
    }
    minX = Math.floor(minX); minY = Math.floor(minY); maxX = Math.ceil(maxX); maxY = Math.ceil(maxY);
    const w = maxX - minX;
    const h = maxY - minY;
    const svg = m.svg
        .replace(tail[0], tail[0].replace(/transform="[^"]*"/, `transform="${tailTransform(rot, stretch)}"`))
        .replace(/viewBox="[^"]*"/, `viewBox="${minX} ${minY} ${w} ${h}"`)
        .replace(/width="[^"]*" height="[^"]*"/, `width="${w}" height="${h}"`);
    return { svg, w, h, ax: -minX, ay: -minY };
}

export function createMap(element, dotnet, options) {
    const map = L.map(element, {
        worldCopyJump: true,
        minZoom: MIN_ZOOM,
        maxZoom: 18,
        zoomSnap: 0.25,
        zoomDelta: 0.5,
        wheelPxPerZoomLevel: 90,
        zoomControl: false,
        maxBounds: [[-85.05, -100000], [85.05, 100000]],
        maxBoundsViscosity: 1.0,
    }).setView(options?.center ?? [25, 10], options?.zoom ?? 2.5);

    L.control.zoom({ position: 'bottomleft' }).addTo(map);
    L.control.scale({ position: 'bottomleft', imperial: false }).addTo(map);

    let theme = THEMES.includes(options?.theme) ? options.theme : 'light';
    let settings = { ...DEFAULT_SETTINGS, ...(options?.settings ? JSON.parse(options.settings) : {}) };
    let glLayer = null;
    let raster = null; // { theme, base, labels }
    let pickMode = false;
    const markers = new Map(); // id -> { marker, key, data }
    let draft = null; // { marker, key }

    map.createPane('labels');
    map.getPane('labels').style.zIndex = 350;
    map.getPane('labels').style.pointerEvents = 'none';

    if (canUseWebGL()) {
        try {
            glLayer = L.maplibreGL({ style: buildStyle(theme, settings) }).addTo(map);
            glLayer.getMaplibreMap().on('error', e => console.warn('Basemap:', e?.error?.message ?? e));
        } catch (err) {
            console.warn('Vector basemap unavailable, using raster tiles.', err);
            try { glLayer?.remove(); } catch { /* half-initialised */ }
            glLayer = null;
        }
    }
    element.classList.toggle('atlas-raster', !glLayer);

    function applyBasemap() {
        for (const t of THEMES) element.classList.toggle(`theme-${t}`, t === theme);
        element.classList.toggle('atlas-hide-labels', !settings.showPlaceLabels);
        element.classList.toggle('atlas-pale', isPale(theme, settings));

        if (glLayer) {
            glLayer.getMaplibreMap().setStyle(buildStyle(theme, settings));
            return;
        }

        const config = RASTER[theme] ?? (isPale(theme, settings) ? RASTER.light : RASTER.dark);
        const tileOptions = { maxNativeZoom: 16, maxZoom: 18 };
        if (raster?.theme !== theme) {
            raster?.base.remove();
            raster?.labels?.remove();
            raster = {
                theme,
                base: L.tileLayer(esriUrl(config.base), { ...tileOptions, attribution: ESRI_ATTRIBUTION }).addTo(map),
                labels: config.labels ? L.tileLayer(esriUrl(config.labels), { ...tileOptions, pane: 'labels' }) : null,
            };
        }
        if (raster.labels) {
            if (settings.showCityNames) raster.labels.addTo(map);
            else raster.labels.remove();
        }
    }

    function setTheme(next) {
        next = THEMES.includes(next) ? next : 'light';
        if (next === theme) return;
        theme = next;
        applyBasemap();
        updateWorldMask();
    }

    function setSettings(json) {
        settings = { ...DEFAULT_SETTINGS, ...JSON.parse(json) };
        applyBasemap();
        updateWorldMask();
        applyMarkerScale();
    }

    // ---------- Marker size relative to the map ----------

    // 1 = the marker's designed pixel size. With `markerZoom` set, markers grow/shrink with the map.
    function markerScaleAt(zoom) {
        if (typeof settings.markerZoom !== 'number') return 1;
        return Math.min(MAX_MARKER_SCALE, Math.max(MIN_MARKER_SCALE, Math.pow(2, zoom - settings.markerZoom)));
    }

    function applyMarkerScale(zoom = map.getZoom()) {
        element.style.setProperty('--km-scale', String(markerScaleAt(zoom)));
    }

    map.on('zoomanim', e => applyMarkerScale(e.zoom));
    map.on('zoom', () => applyMarkerScale());
    applyMarkerScale();

    function setMarkers(json, fit) {
        const list = JSON.parse(json);
        const seen = new Set();
        for (const m of list) {
            seen.add(m.id);
            const key = iconKey(m);
            const existing = markers.get(m.id);
            if (existing) {
                existing.marker.setLatLng([m.lat, m.lng]);
                if (existing.key !== key) {
                    existing.marker.setIcon(makeIcon(m));
                    existing.key = key;
                }
                existing.marker.setZIndexOffset(m.selected ? 1000 : 0);
                const tooltip = existing.marker.getTooltip();
                tooltip.options.offset = tooltipOffset(m);
                existing.marker.setTooltipContent(tooltipContent(m.name));
                existing.data = m;
                continue;
            }

            const marker = L.marker([m.lat, m.lng], {
                icon: makeIcon(m),
                keyboard: true,
                title: '',
                riseOnHover: true,
                zIndexOffset: m.selected ? 1000 : 0,
            });
            marker.bindTooltip(tooltipContent(m.name), {
                direction: 'top',
                offset: tooltipOffset(m),
                className: 'km-tooltip',
            });
            marker.on('click', e => {
                const oe = e.originalEvent;
                const additive = !!(oe && (oe.ctrlKey || oe.metaKey || oe.shiftKey));
                dotnet.invokeMethodAsync('OnMarkerClick', m.id, additive);
            });
            marker.addTo(map);
            markers.set(m.id, { marker, key, data: m });
        }

        for (const [id, entry] of markers) {
            if (!seen.has(id)) {
                entry.marker.remove();
                markers.delete(id);
            }
        }

        stretchTails(element, currentStretch);
        if (fit) fitToMarkers();
    }

    function setDraft(json) {
        const m = json ? JSON.parse(json) : null;
        if (!m) {
            if (draft) draft.marker.remove();
            draft = null;
            return;
        }
        queueMicrotask(() => stretchTails(element, currentStretch));

        const key = iconKey(m);
        if (draft) {
            const current = draft.marker.getLatLng();
            if (current.lat !== m.lat || current.lng !== m.lng) draft.marker.setLatLng([m.lat, m.lng]);
            if (draft.key !== key) {
                draft.marker.setIcon(makeIcon(m, 'km-draft'));
                draft.key = key;
            }
            return;
        }

        const marker = L.marker([m.lat, m.lng], {
            icon: makeIcon(m, 'km-draft'),
            draggable: true,
            autoPan: true,
            zIndexOffset: 2000,
        }).addTo(map);
        marker.on('dragend', () => {
            const ll = marker.getLatLng().wrap();
            dotnet.invokeMethodAsync('OnDraftMoved', ll.lat, ll.lng);
        });
        draft = { marker, key };
    }

    function setPickMode(on) {
        pickMode = !!on;
        element.classList.toggle('atlas-picking', pickMode);
    }

    function flyTo(lat, lng, zoom) {
        const target = zoom ?? Math.max(map.getZoom(), 5);
        // Shift so the point lands in the middle of the visible (unobstructed) part of the map.
        const { right, bottom } = obstruction();
        const point = map.project([lat, lng], target).add([right / 2, bottom / 2]);
        map.flyTo(map.unproject(point, target), target, { duration: 1.2 });
    }

    function fitToMarkers() {
        map.invalidateSize({ pan: false });
        const points = [...markers.values()].map(e => e.marker.getLatLng());
        if (points.length === 0) return;
        const { right, bottom } = obstruction();
        map.fitBounds(L.latLngBounds(points), {
            paddingTopLeft: [50, 50],
            paddingBottomRight: [50 + right, 50 + bottom],
            maxZoom: points.length === 1 ? 5 : 6,
        });
    }

    // How much of the map's right/bottom edge is covered by an overlay (e.g. the mobile bottom sheet).
    function obstruction() {
        const panel = options?.obstructionSelector ? document.querySelector(options.obstructionSelector) : null;
        if (!panel) return { right: 0, bottom: 0 };
        // Measure the map as laid out, without the export's stretch preview.
        const transform = element.style.transform;
        element.style.transform = '';
        const m = element.getBoundingClientRect();
        element.style.transform = transform;
        const p = panel.getBoundingClientRect();
        const overlapsX = p.left < m.right && p.right > m.left;
        const overlapsY = p.top < m.bottom && p.bottom > m.top;
        if (!overlapsX || !overlapsY) return { right: 0, bottom: 0 };
        const bottom = p.left <= m.left + 1 && p.top > m.top ? Math.max(0, m.bottom - p.top) : 0;
        const right = bottom === 0 && p.left > m.left ? Math.max(0, m.right - p.left) : 0;
        return { right, bottom };
    }

    function invalidateSize() {
        map.invalidateSize({ pan: false });
    }

    map.on('click', e => {
        if (!pickMode) return;
        const ll = e.latlng.wrap();
        dotnet.invokeMethodAsync('OnMapClick', ll.lat, ll.lng);
    });

    const resizeObserver = new ResizeObserver(() => invalidateSize());
    resizeObserver.observe(element);

    if (glLayer) {
        for (const t of THEMES) element.classList.toggle(`theme-${t}`, t === theme);
        element.classList.toggle('atlas-hide-labels', !settings.showPlaceLabels);
        element.classList.toggle('atlas-pale', isPale(theme, settings));
    } else {
        applyBasemap();
    }

    // ---------- Shift + drag: select every marker inside a box ----------

    // Replaces Leaflet's shift-drag box zoom.
    map.boxZoom.disable();
    element.addEventListener('pointerdown', e => {
        if (!e.shiftKey || e.button !== 0 || pickMode || exportFrame) return;
        if (e.target.closest('.leaflet-marker-icon, .leaflet-control, .atlas-export-frame')) return;
        e.preventDefault();
        e.stopPropagation();
        map.dragging.disable();
        const start = map.mouseEventToContainerPoint(e);
        const box = L.DomUtil.create('div', 'atlas-select-box', element);
        let end = start;
        const move = ev => {
            end = map.mouseEventToContainerPoint(ev);
            const b = L.bounds(start, end);
            Object.assign(box.style, {
                left: `${b.min.x}px`, top: `${b.min.y}px`,
                width: `${b.max.x - b.min.x}px`, height: `${b.max.y - b.min.y}px`,
            });
        };
        const up = () => {
            document.removeEventListener('pointermove', move);
            document.removeEventListener('pointerup', up);
            document.removeEventListener('pointercancel', up);
            box.remove();
            map.dragging.enable();
            const b = L.bounds(start, end);
            if (b.getSize().x < 4 && b.getSize().y < 4) return;
            const ids = [];
            for (const [id, entry] of markers) {
                // Markers are drawn on one copy of the world; check the copy nearest the box too.
                const ll = entry.marker.getLatLng();
                const p = map.latLngToContainerPoint(ll);
                if (b.contains(p)) ids.push(id);
            }
            dotnet.invokeMethodAsync('OnBoxSelect', ids);
        };
        document.addEventListener('pointermove', move);
        document.addEventListener('pointerup', up);
        document.addEventListener('pointercancel', up);
    }, true);

    // ---------- PNG export ----------

    // base: the largest frame of the export's shape; rect: the part actually captured (narrower when stretching to fill).
    let exportFrame = null; // { el, world, badge, aspect, centerLng, fill, base, rect }
    let currentStretch = 1; // the stretch preview currently shown (1 = none)

    // The part of the map not covered by the side panel / bottom sheet.
    function visibleArea() {
        const size = map.getSize();
        const { right, bottom } = obstruction();
        return { x: 0, y: 0, w: size.x - right, h: size.y - bottom };
    }

    // Largest rectangle with the export's aspect ratio that fits the visible map, with room for the controls.
    function frameRect(aspect) {
        const area = visibleArea();
        const margin = { top: 24, side: 24, bottom: 110 };
        const maxW = Math.max(80, area.w - margin.side * 2);
        const maxH = Math.max(40, area.h - margin.top - margin.bottom);
        let w = maxW;
        let h = w / aspect;
        if (h > maxH) {
            h = maxH;
            w = h * aspect;
        }
        return {
            x: Math.round(area.x + (area.w - w) / 2),
            y: Math.round(margin.top + (maxH - h) / 2),
            w: Math.round(w),
            h: Math.round(h),
        };
    }

    function layoutFrame() {
        if (!exportFrame) return;
        exportFrame.base = frameRect(exportFrame.aspect);
        updateFrameWidth();
    }

    // "Fill space": the picture is stretched sideways by exportFrame.stretch. Only the middle 1/stretch of the frame
    // is captured, then widened to the full size. While framing, the whole map is shown stretched the same way
    // (markers are counter-scaled, as they are drawn unstretched), so the frame shows exactly the final image.
    function updateFrameWidth() {
        if (!exportFrame?.base) return;
        const base = exportFrame.base;
        const w = Math.max(1, Math.floor(base.w / exportFrame.stretch));
        const r = { x: base.x + Math.round((base.w - w) / 2), y: base.y, w, h: base.h };
        exportFrame.rect = r;
        Object.assign(exportFrame.el.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
        const stretch = base.w / r.w;
        exportFrame.badge.hidden = stretch < 1.005;
        exportFrame.badge.textContent = `↔ stretched ${stretch.toFixed(2)}×`;
        applyStretchPreview(stretch, r.x + r.w / 2);
        updateWorldMask();
    }

    function applyStretchPreview(stretch, originX) {
        const on = stretch >= 1.005;
        currentStretch = on ? stretch : 1;
        stretchTails(element, currentStretch);
        element.classList.toggle('atlas-stretched', on);
        element.style.transform = on ? `scaleX(${stretch})` : '';
        element.style.transformOrigin = on ? `${originX}px 50%` : '';
        element.style.setProperty('--export-stretch', on ? String(stretch) : '1');
    }

    // The stretch at which one copy of the world exactly fills the frame's width at the current zoom.
    function fillStretch() {
        if (!exportFrame?.base) return 1;
        const worldPx = 256 * Math.pow(2, map.getZoom());
        return Math.min(MAX_EXPORT_STRETCH, Math.max(1, exportFrame.base.w / worldPx));
    }

    // The export shows one copy of the world, from centerLng - 180° to centerLng + 180°.
    // Inside the frame, everything outside that copy is covered in plain sea colour.
    // Which copy: the one covering most of the frame. When several do equally (a world smaller than the frame),
    // the one already showing (worldX) is kept, so it can be dragged around inside the frame.
    function worldRectInContainer() {
        const r = exportFrame.rect;
        const frameLng = map.containerPointToLatLng([r.x + r.w / 2, r.y + r.h / 2]).lng;
        const base = nearestLng(exportFrame.centerLng, frameLng);
        const worldPx = 256 * Math.pow(2, map.getZoom());
        const baseX = map.latLngToContainerPoint([0, base]).x;
        const last = exportFrame.worldX ?? r.x + r.w / 2;
        let lng = base;
        let best = null;
        for (let k = -2; k <= 2; k++) {
            const cx = baseX + k * worldPx;
            const overlap = Math.max(0, Math.min(cx + worldPx / 2, r.x + r.w) - Math.max(cx - worldPx / 2, r.x));
            const score = [Math.round(overlap), -Math.abs(cx - last)];
            if (!best || score[0] > best[0] || (score[0] === best[0] && score[1] > best[1])) {
                best = score;
                lng = base + k * 360;
            }
        }
        const nw = map.latLngToContainerPoint([85.0511, lng - 180]);
        const se = map.latLngToContainerPoint([-85.0511, lng + 180]);
        return { x: nw.x, y: nw.y, w: se.x - nw.x, h: se.y - nw.y, centerX: (nw.x + se.x) / 2, lng };
    }

    function updateWorldMask() {
        if (!exportFrame?.rect) return;
        const r = exportFrame.rect;
        const w = worldRectInContainer();
        exportFrame.worldX = w.centerX;
        exportFrame.el.style.setProperty('--export-sea', paletteFor(theme, settings).water);
        Object.assign(exportFrame.world.style, {
            left: `${w.x - r.x}px`, top: `${w.y - r.y}px`, width: `${w.w}px`, height: `${w.h}px`,
        });
    }

    // Puts the chosen centre longitude in the middle of the frame (used when framing starts or the centre changes).
    function snapToCenter(animate = true) {
        if (!exportFrame?.rect) return;
        const r = exportFrame.rect;
        exportFrame.worldX = null;
        const dx = worldRectInContainer().centerX - (r.x + r.w / 2);
        if (Math.abs(dx) > 0.5) map.panBy([dx, 0], { animate, duration: 0.3 });
    }

    // The picture can be dragged freely, but it always shows a single copy of the world: when the world is wider
    // than the frame, the frame must stay inside it (so the cut at centreLng ± 180° never shows); when it's
    // narrower, the world must stay inside the frame. This nudges the map back if a drag went past those limits.
    function clampToWorld(animate = true) {
        if (!exportFrame?.rect) return;
        const r = exportFrame.rect;
        const w = worldRectInContainer();
        const left = w.x - r.x;
        const right = w.x + w.w - (r.x + r.w);
        let dx = 0;
        if (w.w >= r.w) {
            if (left > 0) dx = left;
            else if (right < 0) dx = right;
        } else if (left < 0) {
            dx = left;
        } else if (right > 0) {
            dx = right;
        }
        if (Math.abs(dx) > 0.5) map.panBy([dx, 0], { animate, duration: 0.3 });
    }

    // Deferred: panning from inside Leaflet's own moveend (e.g. while drag inertia stops) would recurse.
    let snapTimer = 0;
    const onExportMoveEnd = () => {
        clearTimeout(snapTimer);
        snapTimer = setTimeout(() => clampToWorld(true), 80);
    };

    function startExport(aspect, centerLng, stretch) {
        if (!exportFrame) {
            const el = document.createElement('div');
            el.className = 'atlas-export-frame';
            const world = document.createElement('div');
            world.className = 'atlas-export-world';
            el.appendChild(world);
            const badge = document.createElement('div');
            badge.className = 'atlas-export-badge';
            badge.hidden = true;
            el.appendChild(badge);
            element.appendChild(el);
            exportFrame = { el, world, badge, aspect, centerLng: 0, stretch: 1 };
            // Let the map zoom out far enough to fit the whole world into a wide banner.
            map.setMinZoom(0);
            map.on('resize', layoutFrame);
            map.on('move zoom', updateWorldMask);
            map.on('moveend', onExportMoveEnd);
        }
        exportFrame.aspect = aspect;
        exportFrame.centerLng = normalizeLng(centerLng ?? 0);
        exportFrame.stretch = clampStretch(stretch);
        layoutFrame();
        snapToCenter(false);
    }

    function clampStretch(s) {
        return Number.isFinite(s) ? Math.min(MAX_EXPORT_STRETCH, Math.max(1, s)) : 1;
    }

    function setExportStretch(stretch) {
        if (!exportFrame) return;
        exportFrame.stretch = clampStretch(stretch);
        updateFrameWidth();
        clampToWorld(false);
    }

    function setExportCenter(centerLng) {
        if (!exportFrame) return;
        exportFrame.centerLng = normalizeLng(centerLng);
        updateWorldMask();
        snapToCenter(true);
    }

    function endExport() {
        if (!exportFrame) return;
        map.off('resize', layoutFrame);
        map.off('move zoom', updateWorldMask);
        map.off('moveend', onExportMoveEnd);
        clearTimeout(snapTimer);
        exportFrame.el.remove();
        exportFrame = null;
        applyStretchPreview(1, 0);
        map.setMinZoom(MIN_ZOOM);
        if (map.getZoom() < MIN_ZOOM) map.setZoom(MIN_ZOOM);
    }

    // Fit every saved place inside the export frame.
    // Zooms so every place fits inside the frame, with the chosen longitude kept in the middle.
    function fitToFrame() {
        const points = [...markers.values()].map(e => e.marker.getLatLng());
        if (!exportFrame || points.length === 0) return;
        exportFrame.worldX = null; // the view jumps to the chosen centre; pick the copy found there
        // Places must fit in the captured part of the frame (narrower than the box when stretching).
        const r = exportFrame.rect;
        const c = exportFrame.centerLng;
        const pad = Math.min(60, r.w * 0.06, r.h * 0.14);

        // Positions as fractions of the world's width/height (independent of zoom).
        const xs = points.map(p => Math.abs(normalizeLng(p.lng - c)) / 360);
        const ys = points.map(p => mercatorY(p.lat));
        const yMin = Math.min(...ys);
        const yMax = Math.max(...ys);
        const halfW = Math.max(...xs);
        const worldForWidth = halfW > 0 ? (r.w / 2 - pad) / halfW : Infinity;
        const worldForHeight = yMax > yMin ? (r.h - pad * 2) / (yMax - yMin) : Infinity;
        // Never zoom out so far that the world is smaller than the frame's height, nor in past zoom 6.
        let worldPx = Math.min(worldForWidth, worldForHeight, 256 * Math.pow(2, 6));
        if (!Number.isFinite(worldPx)) worldPx = 256 * Math.pow(2, 4);
        const zoom = Math.max(0, Math.log2(worldPx / 256));

        // Put the middle of the places at the frame's centre, then shift for the frame's offset in the map.
        const midY = (yMin + yMax) / 2;
        const scale = 256 * Math.pow(2, zoom);
        const frameCenter = L.point(r.x + r.w / 2, r.y + r.h / 2);
        const offset = map.getSize().divideBy(2).subtract(frameCenter);
        const target = L.point((normalizeLng(c) + 180) / 360 * scale, midY * scale).add(offset);
        map.setView(map.unproject(target, zoom), zoom, { animate: true });
    }

    // Renders exactly what is inside the export frame to a width×height PNG and downloads it.
    async function exportPng(width, height, fileName) {
        const r = exportFrame?.rect ?? { ...visibleArea() };
        // The frame's contents are drawn at renderW × height, then stretched sideways to width × height
        // ("fill space"; renderW = width otherwise). Markers and labels are drawn afterwards, unstretched.
        const factor = height / r.h;
        const renderW = Math.max(1, Math.min(width, Math.round(r.w * factor)));
        const sx = width / renderW;
        const zoom = map.getZoom() + Math.log2(factor);
        const frameCenter = map.containerPointToLatLng([r.x + r.w / 2, r.y + r.h / 2]);
        const center = L.latLng(frameCenter.lat, normalizeLng(frameCenter.lng));
        // The picture shows the one copy of the world that runs from worldLng - 180° to worldLng + 180°.
        const worldLng = exportFrame ? worldRectInContainer().lng - (frameCenter.lng - center.lng) : center.lng;
        // Markers keep their on-screen proportions to the map, just at the export's resolution.
        const markerScale = factor * markerScaleAt(map.getZoom());
        const palette = paletteFor(theme, settings);

        const baseCanvas = document.createElement('canvas');
        baseCanvas.width = renderW;
        baseCanvas.height = height;
        const bctx = baseCanvas.getContext('2d');
        bctx.fillStyle = palette.water;
        bctx.fillRect(0, 0, renderW, height);

        let baseProject;
        let warning = null;
        if (glLayer) {
            const rendered = await renderBasemap(renderW, height, center, zoom, buildStyle(theme, settings));
            bctx.drawImage(rendered.canvas, 0, 0, renderW, height);
            baseProject = rendered.project;
            rendered.dispose();
        } else {
            warning = 'This browser could not draw the map tiles, so the image only shows your places.';
            // Plain Web Mercator maths, matching Leaflet's projection.
            const worldSize = 256 * Math.pow(2, zoom);
            const toPx = (lat, lng) => {
                const s = Math.sin(lat * Math.PI / 180);
                return {
                    x: (lng + 180) / 360 * worldSize,
                    y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * worldSize,
                };
            };
            const c = toPx(center.lat, center.lng);
            baseProject = (lat, lng) => {
                const p = toPx(lat, lng);
                return { x: p.x - c.x + renderW / 2, y: p.y - c.y + height / 2 };
            };
        }

        if (exportFrame) {
            // Cover the repeated copies of the world (and anything past the poles) with sea.
            const worldSize = 256 * Math.pow(2, zoom);
            const left = renderW / 2 + (worldLng - 180 - center.lng) / 360 * worldSize;
            const top = height / 2 - mercatorY(center.lat) * worldSize;
            bctx.fillStyle = palette.water;
            bctx.fillRect(0, 0, Math.max(0, left), height);
            bctx.fillRect(left + worldSize, 0, Math.max(0, renderW - left - worldSize), height);
            bctx.fillRect(0, 0, renderW, Math.max(0, top));
            bctx.fillRect(0, top + worldSize, renderW, Math.max(0, height - top - worldSize));
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(baseCanvas, 0, 0, width, height);
        const project = (lat, lng) => {
            const p = baseProject(lat, lng);
            return { x: p.x * sx, y: p.y };
        };

        const list = [...markers.values()].map(e => e.data)
            .sort((a, b) => Number(a.selected) - Number(b.selected));
        const rootStyle = getComputedStyle(document.documentElement);
        const labelStyle = {
            text: rootStyle.getPropertyValue('--atlas-text').trim() || '#1d232b',
            bg: rootStyle.getPropertyValue('--atlas-panel-solid').trim() || '#ffffff',
            font: getComputedStyle(element).fontFamily || 'sans-serif',
        };

        for (const m of list) {
            const p = nearestCopy(project, m.lat, m.lng, worldLng);
            await drawMarker(ctx, stretchedMarker(m, sx), p, markerScale);
        }
        if (settings.showPlaceLabels) {
            for (const m of list) {
                if (!m.label) continue;
                const p = nearestCopy(project, m.lat, m.lng, worldLng);
                drawLabel(ctx, m, p, markerScale, factor, labelStyle);
            }
        }
        drawAttribution(ctx, width, height, glLayer ? '© OpenStreetMap contributors · OpenFreeMap' : '© Esri, OpenStreetMap contributors', palette);

        const blob = await new Promise((resolve, reject) =>
            canvas.toBlob(b => (b ? resolve(b) : reject(new Error('The browser could not create the image.'))), 'image/png'));
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName || 'katrinas-atlas.png';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        return warning;
    }

    // Draws a marker's SVG at the export scale, with its glow (and the pale-theme outline) via canvas filters.
    async function drawMarker(ctx, m, p, scale) {
        const shadows = [];
        let svg = m.svg.replace(/filter:([^;"]*);/, (_, f) => {
            for (const match of f.matchAll(/drop-shadow\(0 0 ([\d.]+)px (#[0-9a-fA-F]{6})\)/g)) {
                shadows.push(`drop-shadow(0 0 ${(parseFloat(match[1]) * scale).toFixed(2)}px ${match[2]})`);
            }
            return '';
        });
        if (isPale(theme, settings)) {
            shadows.push(`drop-shadow(0 0 ${(0.6 * scale).toFixed(2)}px rgba(20,28,40,0.75))`);
            shadows.push(`drop-shadow(0 ${(1 * scale).toFixed(2)}px ${(2 * scale).toFixed(2)}px rgba(20,28,40,0.35))`);
        }
        const w = m.w * scale;
        const h = m.h * scale;
        svg = svg.replace(/width="[^"]*" height="[^"]*"/, `width="${w.toFixed(2)}" height="${h.toFixed(2)}"`);
        // Pad the image so glows aren't clipped at its edges.
        const glowPad = Math.ceil(Math.max(m.w, m.h) * scale * 0.5);

        const img = await loadSvg(svg);
        const buffer = document.createElement('canvas');
        buffer.width = Math.ceil(w + glowPad * 2);
        buffer.height = Math.ceil(h + glowPad * 2);
        const bctx = buffer.getContext('2d');
        bctx.filter = shadows.length ? shadows.join(' ') : 'none';
        bctx.drawImage(img, glowPad, glowPad, w, h);
        ctx.drawImage(buffer, p.x - m.ax * scale - glowPad, p.y - m.ay * scale - glowPad);
    }

    function drawLabel(ctx, m, p, markerScale, factor, style) {
        const fontSize = 12.5 * factor;
        const padX = 8 * factor;
        const height = fontSize * 1.25 + 4 * factor;
        ctx.save();
        ctx.font = `600 ${fontSize}px ${style.font}`;
        let text = m.label;
        const maxText = 240 * factor - padX * 2;
        if (ctx.measureText(text).width > maxText) {
            while (text.length > 1 && ctx.measureText(`${text}…`).width > maxText) text = text.slice(0, -1);
            text = `${text}…`;
        }
        const width = ctx.measureText(text).width + padX * 2;
        const cx = p.x + m.hx * markerScale;
        const cy = p.y + m.hy * markerScale;
        const gap = m.hit * markerScale + 6 * factor;
        const pos = LABEL_POSITIONS.has(m.labelPos) ? m.labelPos : 'right';
        let x = cx + gap;
        let y = cy - height / 2;
        if (pos === 'left') x = cx - gap - width;
        if (pos === 'above') { x = cx - width / 2; y = cy - gap - height; }
        if (pos === 'below') { x = cx - width / 2; y = cy + gap; }

        ctx.shadowColor = 'rgba(0,0,0,0.22)';
        ctx.shadowBlur = 8 * factor;
        ctx.shadowOffsetY = 2 * factor;
        ctx.beginPath();
        ctx.roundRect(x, y, width, height, height / 2);
        ctx.globalAlpha = 0.86;
        ctx.fillStyle = style.bg;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.shadowColor = 'transparent';
        ctx.lineWidth = 1 * factor;
        ctx.strokeStyle = `${m.color}99`;
        ctx.stroke();
        ctx.fillStyle = style.text;
        ctx.textBaseline = 'middle';
        ctx.fillText(text, x + padX, y + height / 2 + fontSize * 0.04);
        ctx.restore();
    }

    // Small, faint credit: 7px on a 1584px-wide banner, scaled with the image width.
    function drawAttribution(ctx, width, height, text, palette) {
        ctx.save();
        const size = Math.max(6, 7 * width / 1584);
        ctx.font = `${size}px sans-serif`;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillStyle = palette.countryText;
        ctx.globalAlpha = 0.45;
        ctx.fillText(text, width - size * 0.6, height - size * 0.4);
        ctx.restore();
    }

    return {
        getZoom: () => map.getZoom(),
        startExport,
        setExportStretch,
        fillStretch,
        setExportCenter,
        endExport,
        fitToFrame,
        exportPng,
        setTheme,
        setSettings,
        setMarkers,
        setDraft,
        setPickMode,
        flyTo,
        fitToMarkers,
        invalidateSize,
        dispose() {
            endExport();
            resizeObserver.disconnect();
            map.remove();
            markers.clear();
        },
    };
}

function tooltipContent(name) {
    const span = document.createElement('span');
    span.textContent = name;
    return span;
}

// Picks the copy of a point (lng ± 360°) closest to the view centre, so places near the date line still show.
function nearestCopy(project, lat, lng, centerLng) {
    const shift = Math.round((centerLng - lng) / 360) * 360;
    return project(lat, lng + shift);
}

function loadSvg(svg) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Could not draw a marker.'));
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    });
}

// Draws the vector basemap off-screen at exactly width×height pixels.
function renderBasemap(width, height, center, leafletZoom, style) {
    return new Promise((resolve, reject) => {
        const container = document.createElement('div');
        Object.assign(container.style, {
            position: 'fixed', left: '-100000px', top: '0', width: `${width}px`, height: `${height}px`,
            pointerEvents: 'none',
        });
        document.body.appendChild(container);

        let glMap;
        const dispose = () => {
            try { glMap?.remove(); } catch { /* already gone */ }
            container.remove();
        };
        try {
            glMap = new maplibregl.Map({
                container,
                style,
                center: [center.lng, center.lat],
                // MapLibre uses 512px tiles, Leaflet 256px.
                zoom: leafletZoom - 1,
                interactive: false,
                attributionControl: false,
                preserveDrawingBuffer: true,
                pixelRatio: 1,
                fadeDuration: 0,
                renderWorldCopies: true,
                maxCanvasSize: [8192, 8192],
            });
        } catch (err) {
            dispose();
            reject(err);
            return;
        }

        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve({
                canvas: glMap.getCanvas(),
                project: (lat, lng) => glMap.project([lng, lat]),
                dispose,
            });
        };
        // Tiles normally load in a second or two; don't hang forever on a slow connection.
        const timer = setTimeout(finish, 30000);
        glMap.once('idle', finish);
        glMap.on('error', e => console.warn('Export basemap:', e?.error?.message ?? e));
    });
}

function normalizeLng(lng) {
    return ((((lng + 180) % 360) + 360) % 360) - 180;
}

// The copy of `lng` (± 360°) closest to `near`.
function nearestLng(lng, near) {
    return lng + Math.round((near - lng) / 360) * 360;
}

// Web Mercator y as a fraction of the world's height (0 = top, 1 = bottom).
function mercatorY(lat) {
    const s = Math.sin(Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI / 180);
    return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
}
