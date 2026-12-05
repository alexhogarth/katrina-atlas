/* Pint Point — find the pub, price the pint. */
(() => {
  'use strict';

  const ROUNDS = 10;
  const MAX_PTS = 1000;          // per category per round
  const LOC_SCALE_KM = 180;      // location points = 1000 * e^(-km / 180)
  const PRICE_SCALE = 0.60;      // price points    = 1000 * e^(-|£ off| / 0.60)
  const MIN_SPACING_KM = 40;     // keep a game's pubs spread out
  const DEFAULT_PRICE = 4.5;
  let UK = L.latLngBounds([49.85, -8.3], [60.9, 1.9]);
  const LAUNCH_DAY = Date.UTC(2026, 11, 5);

  const MIXED = ['Guinness', 'Carling', 'Stella Artois', 'San Miguel', 'Coors', 'Strongbow',
    "Sharp's Doom Bar", 'BrewDog Punk IPA', 'Budweiser', "Tennent's", 'Corona Extra',
    'Greene King Abbot Ale', 'Carlsberg Pilsner', 'Madri Excepcional'];
  const MODES = {
    mixed: { label: 'Mixed bag', beers: MIXED, help: 'A different pint every round: lagers, stouts, ales and cider. The hard one.' },
    guinness: { label: 'Guinness', beers: ['Guinness'], help: 'The black stuff, every round. The classic pint-price index.' },
    carling: { label: 'Carling', beers: ['Carling'], help: "Britain's best-selling lager, every round." },
    stella: { label: 'Stella Artois', beers: ['Stella Artois'], help: 'Reassuringly expensive? Find out, every round.' },
  };
  const PUNS = [
    "Round 1 — First round's on you",
    'Round 2 — Hop to it',
    "Round 3 — Ale be seeing you",
    'Round 4 — Lager than life',
    'Round 5 — Half time, half pint',
    'Round 6 — Stout of this world',
    'Round 7 — Pour decisions',
    'Round 8 — Brew-tiful day for it',
    'Round 9 — One for the road',
    'Round 10 — Last orders!',
  ];

  // ---------- helpers ----------
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => Math.round(n).toLocaleString('en-GB');
  const money = (v) => '£' + v.toFixed(2);
  const pence = (d) => (d >= 1 ? money(d) : Math.round(d * 100) + 'p');
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function hashSeed(str) { // cyrb53 -> 32-bit seed
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    return h1 >>> 0;
  }
  function rng(seedStr) { // mulberry32
    let a = hashSeed(seedStr);
    return () => {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function haversineKm(a, b) {
    const R = 6371, toR = Math.PI / 180;
    const dLat = (b.lat - a.lat) * toR, dLng = (b.lng - a.lng) * toR;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  }
  const locPoints = (km, scale = LOC_SCALE_KM) => (km < Math.min(0.5, scale / 40) ? MAX_PTS : Math.round(MAX_PTS * Math.exp(-km / scale)));
  const pricePoints = (off) => (off < 0.005 ? MAX_PTS : Math.round(MAX_PTS * Math.exp(-off / PRICE_SCALE)));
  function distText(km) {
    if (km < 1) return Math.round(km * 1000) + ' m';
    const mi = km * 0.621371;
    return (km < 10 ? km.toFixed(1) : fmt(km)) + ' km (' + (mi < 10 ? mi.toFixed(1) : fmt(mi)) + ' mi)';
  }
  function ukDate() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }
  function store(key, val) {
    try {
      if (val === undefined) return JSON.parse(localStorage.getItem('pintpoint.' + key));
      localStorage.setItem('pintpoint.' + key, JSON.stringify(val));
    } catch (e) { return null; }
    return val;
  }
  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
  }

  // ---------- state ----------
  let DATA = null;
  let PRICE_MIN = 1.5, PRICE_MAX = 8.5;
  const opts = { type: 'full', mode: 'mixed', photos: true, area: 'uk', region: null };
  const TYPES = {
    full: { label: 'Location + price', help: 'Pin the pub on the map, then price the pint. 20,000 points max.' },
    price: { label: 'Price only', help: 'We show you the pub, where it is and a photo. You just price the pint. 10,000 points max.' },
  };
  let game = null;   // { seed, mode, photos, daily, rounds: [...], i, total }
  let challenge = null;
  let map, roundLayer, regionLayer, guessMarker = null, finalMap = null;
  let phase = 'start';

  // ---------- regions ----------
  // A locked region is a polygon of [lat, lng] rounded to 3 d.p. (~100 m), shared in links
  // as an encoded polyline so a mate gets exactly the same area (and so the same pubs).
  function encodePoly(pts) {
    let out = '', pLat = 0, pLng = 0;
    const enc = (v) => {
      v = v < 0 ? ~(v << 1) : v << 1;
      let str = '';
      while (v >= 0x20) { str += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
      return str + String.fromCharCode(v + 63);
    };
    for (const [lat, lng] of pts) {
      const a = Math.round(lat * 1e3), b = Math.round(lng * 1e3);
      out += enc(a - pLat) + enc(b - pLng);
      pLat = a; pLng = b;
    }
    return out;
  }
  function decodePoly(str) {
    const pts = [];
    let i = 0, lat = 0, lng = 0;
    const dec = () => {
      let r = 0, sh = 0, b;
      do {
        if (i >= str.length) throw new Error('bad area');
        b = str.charCodeAt(i++) - 63;
        r |= (b & 0x1f) << sh; sh += 5;
      } while (b >= 0x20);
      return r & 1 ? ~(r >> 1) : r >> 1;
    };
    while (i < str.length) { lat += dec(); lng += dec(); pts.push([lat / 1e3, lng / 1e3]); }
    return pts;
  }
  function inPoly(lat, lng, pts) { // even–odd rule, fine for scribbled loops
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [yi, xi] = pts[i], [yj, xj] = pts[j];
      if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function makeRegion(pts) {
    const bounds = L.latLngBounds(pts);
    return { pts, code: encodePoly(pts), bounds, diagKm: haversineKm(bounds.getSouthWest(), bounds.getNorthEast()) };
  }
  // Location scoring scales with the area so a small patch is as tough as the whole UK.
  const regionScale = (region) => (region ? Math.min(LOC_SCALE_KM, Math.max(2, region.diagKm / 4)) : LOC_SCALE_KM);
  function eligible(mode, photos, region) {
    const pool = MODES[mode].beers;
    return DATA.pubs.filter((p) => pool.some((b) => b in p.pints) && (!photos || p.img.length) &&
      (!region || inPoly(p.lat, p.lng, region.pts)));
  }
  const outlineStyle = { color: '#173d2e', weight: 2, dashArray: '6 6', fillColor: '#d4a537', fillOpacity: 0.06, interactive: false };
  function showRegionOutline(region) {
    regionLayer.clearLayers();
    if (region) L.polygon(region.pts, outlineStyle).addTo(regionLayer);
  }

  // ---------- map ----------
  // Tile seams: Leaflet 1.9 blends tiles with "plus-lighter", which leaves a bright hairline
  // between tiles on 2x/3x phone screens. Use normal blending (style.css) and overlap each
  // tile with its neighbour by 1px instead, so no gap can open either.
  const initTile = L.GridLayer.prototype._initTile;
  L.GridLayer.include({
    _initTile(tile) {
      initTile.call(this, tile);
      const size = this.getTileSize();
      tile.style.width = size.x + 1 + 'px';
      tile.style.height = size.y + 1 + 'px';
    },
  });
  function tiles() {
    return L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, minZoom: 4,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    });
  }
  function initMap() {
    // Whole zoom levels only: at fractional zoom, tile edges show faint seams.
    map = L.map('map', { maxBounds: UK.pad(0.6), maxBoundsViscosity: 0.8, worldCopyJump: false });
    tiles().addTo(map);
    regionLayer = L.layerGroup().addTo(map);
    roundLayer = L.layerGroup().addTo(map);
    fitUK(false);
    map.on('click', (e) => { if (phase === 'guess' && game.type !== 'price') placeGuess(e.latlng); });
    window.addEventListener('resize', () => { map.invalidateSize(); });
  }
  // lastFitZoom: the zoom of the last "show the whole area" fit, so we can tell whether the
  // player has zoomed in themselves (then a resize keeps their view) or not (then we re-fit).
  let lastFitZoom = null;
  function fitBoundsTracked(bounds, animate, pad) {
    map.invalidateSize();
    map.fitBounds(bounds, { animate, padding: [pad, pad] });
    lastFitZoom = map.getBoundsZoom(bounds, false, L.point(pad * 2, pad * 2));
  }
  function fitUK(animate) { fitBoundsTracked(UK, animate, 12); }
  function fitArea(animate) {
    if (game && game.region) fitBoundsTracked(game.region.bounds, animate, 20);
    else fitUK(animate);
  }
  const PIN_SVG = '<svg width="30" height="40" viewBox="0 0 30 40" aria-hidden="true"><path d="M15 38.5S3 24.5 3 15a12 12 0 1 1 24 0c0 9.5-12 23.5-12 23.5z" fill="#a23b2c" stroke="#fff" stroke-width="3"/><circle cx="15" cy="15" r="4.6" fill="#fff"/></svg>';
  const guessIcon = () => L.divIcon({ className: 'pin-guess', html: PIN_SVG, iconSize: [30, 40], iconAnchor: [15, 39] });
  const pubIcon = () => L.divIcon({ className: 'pin-pub', html: '🍺', iconSize: [34, 34], iconAnchor: [17, 17] });
  const numIcon = (n, cls) => L.divIcon({ className: 'pin-num ' + cls, html: String(n), iconSize: [22, 22], iconAnchor: [11, 11] });

  function placeGuess(latlng) {
    if (!guessMarker) {
      guessMarker = L.marker(latlng, { icon: guessIcon(), draggable: true, autoPan: true, keyboard: false }).addTo(roundLayer);
      guessMarker.on('dragend', () => { game.rounds[game.i].guess = guessMarker.getLatLng(); updateFsBars(); });
    } else {
      guessMarker.setLatLng(latlng);
    }
    game.rounds[game.i].guess = latlng;
    updateFsBars();
    $('mapTip').classList.add('gone');
    const btn = $('lockBtn');
    btn.disabled = false;
    btn.textContent = 'Lock in guess';
  }

  // ---------- pub selection ----------
  function pickRounds(seed, mode, photos, region) {
    const r = rng(seed + '|' + mode + '|' + (photos ? 'p' : 'n'));
    const pool = MODES[mode].beers;
    let cands = eligible(mode, photos, region);
    // Fisher–Yates with the seeded RNG
    cands = cands.slice();
    for (let i = cands.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [cands[i], cands[j]] = [cands[j], cands[i]];
    }
    const chosen = [];
    const spacings = region ? [Math.min(MIN_SPACING_KM, region.diagKm / 6), Math.min(15, region.diagKm / 12), 0] : [MIN_SPACING_KM, 15, 0];
    for (const spacing of spacings) {
      for (const p of cands) {
        if (chosen.length >= ROUNDS) break;
        if (chosen.includes(p)) continue;
        if (chosen.every((c) => haversineKm(c, p) >= spacing)) chosen.push(p);
      }
      if (chosen.length >= ROUNDS) break;
    }
    return chosen.slice(0, ROUNDS).map((pub) => {
      const avail = pool.filter((b) => b in pub.pints);
      const beer = avail[Math.floor(r() * avail.length)];
      return { pub, beer, price: pub.pints[beer], guess: null, guessPrice: null, hint: false };
    });
  }

  // ---------- start screen ----------
  function buildStart() {
    const chips = $('modeChips');
    chips.innerHTML = '';
    for (const [key, m] of Object.entries(MODES)) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'chip'; b.textContent = m.label;
      b.setAttribute('role', 'radio'); b.dataset.mode = key;
      b.addEventListener('click', () => setMode(key));
      chips.appendChild(b);
    }
    setMode(opts.mode);
    setType(opts.type);
    for (const c of $('typeChips').children) c.addEventListener('click', () => setType(c.dataset.type));
    $('photosToggle').checked = opts.photos;
    $('photosToggle').addEventListener('change', (e) => { opts.photos = e.target.checked; updateBest(); updateArea(); });
  }
  function setMode(key) {
    opts.mode = key;
    for (const c of $('modeChips').children) c.setAttribute('aria-checked', String(c.dataset.mode === key));
    $('modeHelp').textContent = MODES[key].help;
    updateBest();
    updateArea();
  }
  function updateArea() {
    const isRegion = Boolean(opts.area === 'region' && opts.region);
    for (const c of $('areaChips').children) c.setAttribute('aria-checked', String((c.dataset.area === 'region') === isRegion));
    const help = $('areaHelp');
    if (!DATA) { help.textContent = ''; return; }
    if (!isRegion) {
      help.textContent = 'All ' + fmt(DATA.pubs.length) + ' pubs, from Cornwall to the Highlands. Or lock a region and draw your own patch.';
    } else {
      const n = eligible(opts.mode, opts.photos, opts.region).length;
      const half = regionScale(opts.region) * Math.LN2;
      help.innerHTML = (n >= ROUNDS
        ? '🔒 Locked to your area: <strong>' + n + ' pubs</strong>. ' + (opts.type === 'price' ? '' : 'Half the location points if you’re ' + (half < 10 ? half.toFixed(1) : fmt(half)) + ' km out. ')
        : '<span class="warn">Only ' + n + ' pub' + (n === 1 ? '' : 's') + ' in your area with this pint/photo setting — need ' + ROUNDS + '.</span> ') +
        '<button type="button" class="area-link" id="redrawBtn">Redraw</button>';
      $('redrawBtn').addEventListener('click', enterDraw);
    }
    refreshStartBtn();
  }
  function refreshStartBtn() {
    const sb = $('startBtn');
    if (!DATA) return;
    const short = opts.area === 'region' && opts.region && eligible(opts.mode, opts.photos, opts.region).length < ROUNDS;
    sb.disabled = Boolean(short);
    sb.textContent = short ? 'Need ' + ROUNDS + '+ pubs in your area' : sb.dataset.label || 'New game';
  }
  function setType(t) {
    opts.type = t;
    for (const c of $('typeChips').children) c.setAttribute('aria-checked', String(c.dataset.type === t));
    $('typeHelp').textContent = TYPES[t].help;
    updateBest();
    updateArea();
  }
  function bestKey(mode, photos, type) { return 'best.' + (type === 'price' ? 'price.' : '') + mode + (photos ? '' : '.nophotos'); }
  function updateBest() {
    const b = store(bestKey(opts.mode, opts.photos, opts.type));
    const d = store('daily.' + ukDate());
    const bits = [];
    if (b) bits.push('Your best (' + (opts.type === 'price' ? 'price only, ' : '') + MODES[opts.mode].label + (opts.photos ? '' : ', no photos') + '): ' + fmt(b));
    if (d) bits.push("Today's crawl: " + fmt(d.score));
    $('bestLine').textContent = bits.join(' · ');
  }
  function showStart() {
    setFullscreen(false);
    phase = 'start';
    $('startOverlay').hidden = false;
    $('finalOverlay').hidden = true;
    updateBest();
    updateArea();
    const region = opts.area === 'region' ? opts.region : null;
    if (DATA) {
      roundLayer.clearLayers();
      guessMarker = null;
      showRegionOutline(region);
      requestAnimationFrame(() => {
        map.invalidateSize();
        if (region) map.fitBounds(region.bounds.pad(0.15)); else fitUK(false);
      });
    }
  }

  // ---------- drawing a region ----------
  let drawLayer, dots = [], draft = null, draftPoly = null, drawOn = true;
  let stroke = null, strokeLine = null, lastXY = null;
  const pointers = new Set();
  const draftStyle = { color: '#173d2e', weight: 3, fillColor: '#d4a537', fillOpacity: 0.18, interactive: false };

  function initDrawing() {
    drawLayer = L.layerGroup().addTo(map);
    const el = map.getContainer();
    el.addEventListener('pointerdown', (e) => {
      if (phase !== 'draw') return;
      if (e.isPrimary) pointers.clear();
      pointers.add(e.pointerId);
      if (pointers.size > 1) { cancelStroke(); return; } // second finger: let Leaflet pinch-zoom
      if (!drawOn || e.target.closest('.leaflet-control')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      stroke = [map.mouseEventToLatLng(e)];
      lastXY = [e.clientX, e.clientY];
      strokeLine = L.polyline(stroke, { color: '#a23b2c', weight: 3, interactive: false }).addTo(drawLayer);
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* not capturable */ }
      e.preventDefault();
    });
    el.addEventListener('pointermove', (e) => {
      if (!stroke || pointers.size > 1) return;
      if (Math.hypot(e.clientX - lastXY[0], e.clientY - lastXY[1]) < 4) return;
      lastXY = [e.clientX, e.clientY];
      stroke.push(map.mouseEventToLatLng(e));
      strokeLine.setLatLngs(stroke);
    });
    el.addEventListener('pointerup', (e) => { pointers.delete(e.pointerId); if (stroke) finishStroke(); });
    el.addEventListener('pointercancel', (e) => { pointers.delete(e.pointerId); cancelStroke(); });
  }
  function cancelStroke() {
    if (strokeLine) strokeLine.remove();
    stroke = strokeLine = null;
  }
  function finishStroke() {
    const pts = stroke;
    cancelStroke();
    if (pts.length < 3) return;
    const px = pts.map((ll) => map.latLngToLayerPoint(ll));
    const size = L.bounds(px).getSize();
    if (size.x < 24 && size.y < 24) return; // a tap or a tiny scribble
    let tol = 2, simple;
    do { simple = L.LineUtil.simplify(px, tol); tol *= 1.6; } while (simple.length > 60);
    let ring = simple.map((pt) => map.layerPointToLatLng(pt)).map((ll) => [Math.round(ll.lat * 1e3) / 1e3, Math.round(ll.lng * 1e3) / 1e3]);
    ring = ring.filter((pt, i, a) => i === 0 || pt[0] !== a[i - 1][0] || pt[1] !== a[i - 1][1]);
    const last = ring[ring.length - 1];
    if (ring.length > 1 && last[0] === ring[0][0] && last[1] === ring[0][1]) ring.pop();
    if (ring.length < 3) return;
    setDraft(makeRegion(ring));
  }
  function setDraft(region) {
    draft = region;
    if (draftPoly) draftPoly.remove();
    draftPoly = region ? L.polygon(region.pts, draftStyle).addTo(drawLayer) : null;
    updateDraw();
  }
  function updateDraw() {
    let n = 0;
    for (const d of dots) {
      const on = Boolean(draft) && inPoly(d.pub.lat, d.pub.lng, draft.pts);
      if (on) n++;
      d.m.setStyle(on ? { color: '#173d2e', fillColor: '#f0c75e', radius: 5 } : { color: '#74695b', fillColor: '#c9c1b0', radius: 3 });
    }
    const help = $('drawHelp');
    if (!draft) help.textContent = drawOn ? 'Draw a loop around the area you want to play' : 'Move or zoom the map, then tap ✏️ Draw';
    else if (n >= ROUNDS) help.textContent = '🔒 ' + n + ' pubs inside. Happy? Or draw again to change it.';
    else help.innerHTML = '<span class="warn">Only ' + n + ' pub' + (n === 1 ? '' : 's') + ' inside — need at least ' + ROUNDS + '. Draw a bigger loop.</span>';
    $('drawDone').disabled = !draft || n < ROUNDS;
    $('drawDone').textContent = draft && n >= ROUNDS ? 'Use this area (' + n + ' pubs)' : 'Use this area';
  }
  function setDrawOn(on) {
    drawOn = on;
    if (on) map.dragging.disable(); else map.dragging.enable();
    document.body.classList.toggle('moving', !on);
    $('drawToggle').textContent = on ? '✋ Move map' : '✏️ Draw';
    $('drawToggle').setAttribute('aria-pressed', String(!on));
    updateDraw();
  }
  function enterDraw() {
    if (!DATA) { toast('Still loading the pubs…'); return; }
    phase = 'draw';
    $('startOverlay').hidden = true;
    $('drawBar').hidden = false;
    $('drawActions').hidden = false;
    document.body.classList.add('drawing');
    roundLayer.clearLayers();
    regionLayer.clearLayers();
    guessMarker = null;
    const renderer = L.canvas({ padding: 0.3 });
    dots = eligible(opts.mode, opts.photos, null).map((pub) => ({
      pub, m: L.circleMarker([pub.lat, pub.lng], { renderer, radius: 3, weight: 1, fillOpacity: 0.9, interactive: false }).addTo(drawLayer),
    }));
    map.doubleClickZoom.disable();
    map.boxZoom.disable();
    setDraft(opts.region);
    setDrawOn(true);
    requestAnimationFrame(() => {
      map.invalidateSize();
      if (draft) map.fitBounds(draft.bounds.pad(0.3)); else fitUK(false);
    });
  }
  function exitDraw(apply) {
    if (apply && draft) { opts.region = draft; opts.area = 'region'; } else if (!opts.region) opts.area = 'uk';
    cancelStroke();
    drawLayer.clearLayers();
    dots = []; draft = null; draftPoly = null;
    map.dragging.enable();
    map.doubleClickZoom.enable();
    map.boxZoom.enable();
    document.body.classList.remove('drawing', 'moving');
    $('drawBar').hidden = true;
    $('drawActions').hidden = true;
    showStart();
  }

  // ---------- game flow ----------
  function newSeed() { return Math.random().toString(36).slice(2, 8); }

  function startGame(seed, mode, photos, daily, region, type) {
    region = daily ? null : region || null;
    type = daily ? 'full' : type || 'full';
    game = { seed, mode, photos, daily, region, type, locScale: regionScale(region), rounds: pickRounds(seed, mode, photos, region), i: 0, total: 0 };
    if (game.rounds.length < ROUNDS) { toast('Not enough pubs for that mode — try another'); return; }
    $('startOverlay').hidden = true;
    $('finalOverlay').hidden = true;
    $('hud').hidden = false;
    document.body.classList.toggle('no-photos', !photos);
    const params = new URLSearchParams({ seed, pint: mode });
    if (!photos) params.set('photos', '0');
    if (region) params.set('area', region.code);
    if (type === 'price') params.set('game', 'price');
    history.replaceState(null, '', '?' + params.toString());
    document.body.classList.toggle('price-only', type === 'price');
    showRegionOutline(region);
    startRound();
  }

  function startRound() {
    setFullscreen(false);
    phase = 'guess';
    document.body.classList.remove('revealed');
    const rd = game.rounds[game.i];
    roundLayer.clearLayers();
    guessMarker = null;

    $('roundPun').textContent = (game.daily ? 'Daily crawl · ' : '') + PUNS[game.i];
    $('hudRound').textContent = (game.i + 1) + '/' + ROUNDS;
    $('hudScore').textContent = fmt(game.total);
    const priceOnly = game.type === 'price';
    $('pubName').textContent = rd.pub.name;
    $('pubSub').innerHTML = (priceOnly ? esc(addressOf(rd.pub)) + (rd.pub.hotel ? '<br>' : '') : '') +
      (rd.pub.hotel ? '<span class="pub-badge">Pub &amp; hotel</span>' : '');
    $('hintRow').hidden = priceOnly;
    $('hintBtn').hidden = false;
    $('hintText').hidden = true;
    $('revealExtra').hidden = true;
    setGallery(rd.pub);

    $('beerName').textContent = rd.beer;
    setPrice(DEFAULT_PRICE);
    $('guessControls').hidden = false;
    $('revealControls').hidden = true;
    const btn = $('lockBtn');
    btn.disabled = !priceOnly;
    btn.textContent = priceOnly ? 'Lock in price' : 'Drop a pin on the map first';
    $('mapTip').classList.remove('gone');
    $('card').scrollTop = 0;
    if (priceOnly) {
      L.marker([rd.pub.lat, rd.pub.lng], { icon: pubIcon(), keyboard: false, zIndexOffset: 1000 }).addTo(roundLayer)
        .bindTooltip(esc(rd.pub.name), { direction: 'top', offset: [0, -16] });
      requestAnimationFrame(() => { map.invalidateSize(); map.setView([rd.pub.lat, rd.pub.lng], 12, { animate: false }); });
    } else requestAnimationFrame(() => fitArea(game.i > 0));
    preload(game.rounds[game.i + 1]);
    maybeShowAd();
  }

  function takeHint() {
    const rd = game.rounds[game.i];
    rd.hint = true;
    const p = rd.pub;
    const area = p.county && p.county !== p.town ? p.county : p.town;
    $('hintText').textContent = '📍 ' + [area, p.nation].filter(Boolean).join(', ');
    $('hintText').hidden = false;
    $('hintBtn').hidden = true;
  }

  const addressOf = (p) => [p.street, p.area, p.town, p.postcode].filter(Boolean).join(', ');
  const maxScore = (g) => ROUNDS * MAX_PTS * (g.type === 'price' ? 1 : 2);

  function lockIn() {
    if (phase !== 'guess') return;
    const rd = game.rounds[game.i];
    const priceOnly = game.type === 'price';
    if (!priceOnly && !rd.guess) return;
    rd.guessPrice = Math.round(parseFloat($('priceRange').value) * 100) / 100;
    if (priceOnly) {
      rd.km = null; rd.locRaw = 0; rd.locPts = 0;
    } else {
      rd.km = haversineKm(rd.guess, rd.pub);
      rd.locRaw = locPoints(rd.km, game.locScale);
      rd.locPts = rd.hint ? Math.round(rd.locRaw / 2) : rd.locRaw;
    }
    rd.off = Math.abs(rd.guessPrice - rd.price);
    rd.pricePts = pricePoints(rd.off);
    rd.pts = rd.locPts + rd.pricePts;
    game.total += rd.pts;
    reveal(rd);
  }

  function reveal(rd) {
    phase = 'reveal';
    document.body.classList.add('revealed');
    const p = rd.pub;
    const priceOnly = game.type === 'price';
    if (!priceOnly) {
      if (guessMarker) guessMarker.dragging.disable();
      const actual = L.latLng(p.lat, p.lng);
      L.marker(actual, { icon: pubIcon(), keyboard: false, zIndexOffset: 1000 }).addTo(roundLayer)
        .bindTooltip(esc(p.name), { direction: 'top', offset: [0, -16] });
      const line = L.polyline([rd.guess, actual], { color: '#173d2e', weight: 3, dashArray: '6 8', opacity: 0.85 }).addTo(roundLayer);
      if (rd.km >= 1) {
        line.bindTooltip(distText(rd.km), { permanent: true, direction: 'center', className: 'dist-label' }).openTooltip();
      }
    }

    // card: reveal where it is
    $('pubSub').innerHTML = esc(addressOf(p)) + (p.hotel ? '<br><span class="pub-badge">Pub &amp; hotel</span>' : '');
    $('hintRow').hidden = true;
    const taps = Object.entries(p.pints).sort((a, b) => a[1] - b[1]);
    const featured = taps.find(([b]) => b === rd.beer);
    const others = taps.filter(([b]) => b !== rd.beer).slice(0, 13);
    $('tapList').innerHTML = [featured, ...others].map(([b, v], i) =>
      '<li' + (i === 0 ? ' class="featured"' : '') + '><span>' + esc(b) + '</span><span class="p">' + money(v) + '</span></li>').join('');
    $('osmLink').href = 'https://www.openstreetmap.org/?mlat=' + p.lat + '&mlon=' + p.lng + '#map=17/' + p.lat + '/' + p.lng;
    $('revealExtra').hidden = false;

    // controls: the scores
    $('resLocRow').hidden = priceOnly;
    if (!priceOnly) $('resLoc').innerHTML = (rd.km < 1 ? 'Bang on &mdash; ' + distText(rd.km) + ' away' : distText(rd.km) + ' away') +
      (rd.hint ? ' <span class="muted">(hint: &frac12; pts)</span>' : '');
    $('resLocPts').textContent = '+' + fmt(rd.locPts);
    const diff = rd.guessPrice - rd.price;
    const how = rd.off < 0.005 ? 'spot on!' : pence(rd.off) + (diff > 0 ? ' too high' : ' too low');
    $('resPrice').innerHTML = 'Pint of ' + esc(rd.beer) + ': <strong>' + money(rd.price) + '</strong><br><span class="muted">You said ' + money(rd.guessPrice) + ' &mdash; ' + how + '</span>';
    $('resPricePts').textContent = '+' + fmt(rd.pricePts);
    $('quip').textContent = quip(rd);
    $('hudScore').textContent = fmt(game.total);
    $('guessControls').hidden = true;
    $('revealControls').hidden = false;
    $('nextBtn').textContent = game.i + 1 < ROUNDS ? 'Next pub →' : 'Last orders — see your tab →';
    $('nextBtn').focus({ preventScroll: true });
    updateFsBars();
    requestAnimationFrame(() => { map.invalidateSize(); fitReveal(); });
  }
  function fitReveal() {
    const rd = game.rounds[game.i];
    const actual = L.latLng(rd.pub.lat, rd.pub.lng);
    if (game.type === 'price') { map.setView(actual, Math.max(map.getZoom(), 11), { animate: true }); return; }
    const size = map.getSize();
    const pad = Math.min(60, Math.round(Math.min(size.x, size.y) / 6));
    const extra = fs ? 70 : 0; // room for the floating bars
    if (rd.km < 2) map.setView(actual, 14, { animate: true });
    else map.fitBounds(L.latLngBounds([rd.guess, actual]), { paddingTopLeft: [pad, pad + 40 + extra], paddingBottomRight: [pad, pad + extra], maxZoom: 13, animate: true });
  }

  // ---------- the "sponsor" ----------
  // A spoof ad that drops across the map once per visit. No close button until it's clicked.
  // (Tests set window.PINTPOINT_NO_AD to keep it out of the way.)
  let adShown = false;
  function maybeShowAd() {
    if (adShown || window.PINTPOINT_NO_AD) return;
    adShown = true;
    setTimeout(() => {
      if (phase !== 'guess' && phase !== 'reveal') { adShown = false; return; } // try again next round
      $('adBody').hidden = false;
      $('adClaim').hidden = true;
      $('spoofAd').hidden = false;
    }, 900);
  }
  function claimAd() {
    $('adBody').hidden = true;
    $('adClaim').hidden = false;
    $('adClose').focus({ preventScroll: true });
  }
  const adOpen = () => !$('spoofAd').hidden;
  const closeAd = () => { $('spoofAd').hidden = true; };

  // ---------- full-screen map ----------
  let fs = false;
  const svgIcon = (d) => '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + d + '"/></svg>';
  const FS_OPEN = svgIcon('M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5');
  const FS_CLOSE = svgIcon('M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5');
  function setFullscreen(on) {
    if (on === fs) return;
    fs = on;
    document.body.classList.toggle('fs', on);
    const btn = $('fsBtn');
    btn.innerHTML = on ? FS_CLOSE : FS_OPEN;
    btn.title = on ? 'Exit full screen' : 'Full-screen map';
    btn.setAttribute('aria-label', btn.title);
    updateFsBars();
    // Real browser full screen where it's allowed (hides the address bar on phones); the
    // in-page layout above works on its own where it isn't (e.g. iPhone Safari).
    try {
      const d = document;
      if (on && !d.fullscreenElement && d.documentElement.requestFullscreen) d.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
      else if (!on && d.fullscreenElement && d.exitFullscreen) d.exitFullscreen().catch(() => {});
    } catch (e) { /* not supported */ }
    refitAfterResize();
  }
  // After the map changes size: re-fit the result, or the overview if the player hasn't zoomed in.
  function refitAfterResize() {
    const wasOverview = lastFitZoom !== null && map.getZoom() <= lastFitZoom;
    requestAnimationFrame(() => {
      map.invalidateSize();
      if (phase === 'reveal') { fitReveal(); return; }
      if (phase === 'draw') { if (wasOverview && !draft) fitUK(false); return; }
      if (phase !== 'guess') return;
      if (game.type === 'price') { map.panTo([game.rounds[game.i].pub.lat, game.rounds[game.i].pub.lng], { animate: false }); return; }
      if (wasOverview) fitArea(false);
      const g = game.rounds[game.i].guess;
      if (g && !map.getBounds().contains(g)) map.panTo(g, { animate: false });
    });
  }
  function updateFsBars() {
    const show = fs && game && (phase === 'guess' || phase === 'reveal');
    $('fsTop').hidden = !show;
    $('fsBottom').hidden = !show;
    if (!show) return;
    // keep the map credit above the bottom bar, however tall it wraps
    requestAnimationFrame(() => document.body.style.setProperty('--fsb', $('fsBottom').offsetHeight + 'px'));
    const rd = game.rounds[game.i];
    $('fsTop').innerHTML = esc(rd.pub.name) + '<small>Round ' + (game.i + 1) + ' of ' + ROUNDS +
      (phase === 'reveal' ? ' · ' + esc(rd.pub.town) : '') + '</small>';
    if (game.type === 'price') {
      $('fsStatus').textContent = phase === 'reveal' ? '🍺 ' + money(rd.price) + ' a pint · +' + fmt(rd.pricePts) : '🍺 Here’s the pub. Have a look around';
      $('fsDone').textContent = phase === 'reveal' ? '✓ Back to the results' : '✓ Done: now price the pint';
    } else if (phase === 'reveal') {
      $('fsStatus').textContent = '📍 ' + distText(rd.km) + ' away · +' + fmt(rd.locPts);
      $('fsDone').textContent = '✓ Back to the results';
    } else if (rd.guess) {
      $('fsStatus').textContent = '📍 Pin dropped. Drag it or tap again to move it';
      $('fsDone').textContent = '✓ Done: now price the pint';
    } else {
      $('fsStatus').textContent = 'Tap the map to drop your pin';
      $('fsDone').textContent = '✓ Back';
    }
  }

  function quip(rd) {
    let a; // judged on points, so it works for small locked regions too
    const lp = rd.locRaw;
    if (lp >= 990) a = 'Are you the landlord?';
    else if (lp >= 900) a = 'Practically propping up the bar.';
    else if (lp >= 700) a = 'Close enough to stagger home.';
    else if (lp >= 450) a = 'Right neck of the woods.';
    else if (lp >= 150) a = 'Wrong pub, mate.';
    else a = 'Lost on the pub crawl…';
    const d = rd.guessPrice - rd.price;
    let b;
    if (rd.off < 0.02) b = 'And exact change for the pint!';
    else if (rd.off < 0.2) b = 'You know your round.';
    else if (d >= 1) b = 'Daylight robbery? Not in here.';
    else if (d > 0) b = "It's cheaper than you think.";
    else if (d <= -1) b = 'Dream on — that’s 1990s money.';
    else b = 'Cheeky — it costs a bit more than that.';
    return game.type === 'price' ? b : a + ' ' + b;
  }

  function next() {
    if (phase !== 'reveal') return;
    if (game.i + 1 < ROUNDS) { game.i++; startRound(); } else finish();
  }

  // ---------- final ----------
  function band(pts) { return pts >= 850 ? '🟩' : pts >= 600 ? '🟨' : pts >= 300 ? '🟧' : '🟥'; }
  function title(total, max) {
    const pct = total / max;
    if (pct >= 0.9) return 'Landlord of the Year 🏆';
    if (pct >= 0.75) return 'Pub Quiz Champion 🧠';
    if (pct >= 0.6) return 'Proper Regular 🍻';
    if (pct >= 0.45) return 'Weekend Wanderer 🚶';
    if (pct >= 0.3) return 'Lost on the Pub Crawl 🗺️';
    return 'Barred! 🚫';
  }

  function finish() {
    setFullscreen(false);
    phase = 'done';
    const rs = game.rounds;
    const loc = rs.reduce((s, r) => s + r.locPts, 0);
    const pr = rs.reduce((s, r) => s + r.pricePts, 0);
    const priceOnly = game.type === 'price';
    $('finalScore').textContent = fmt(game.total);
    $('finalMax').textContent = ' / ' + fmt(maxScore(game));
    $('finalTitle').textContent = title(game.total, maxScore(game));
    document.querySelector('.rounds').classList.toggle('price-only', priceOnly);
    $('finalSplit').textContent = (priceOnly ? '💷 Price only' : '📍 Location ' + fmt(loc) + ' · 🍺 Price ' + fmt(pr)) + ' · ' + MODES[game.mode].label + (game.photos ? '' : ' · no photos') + (game.region ? ' · 🔒 your area' : '');
    $('roundsBody').innerHTML = rs.map((r, i) =>
      '<tr><td>' + (i + 1) + '</td><td>' + esc(r.pub.name) + '<div class="town">' + esc(r.pub.town) + '</div></td>' +
      '<td class="num">' + (priceOnly ? '' : distText(r.km).replace(/ \(.*\)/, '') + (r.hint ? '*' : '') + '<div class="town">' + fmt(r.locPts) + ' pts</div>') + '</td>' +
      '<td class="num">' + money(r.price) + ' <span class="town">(' + money(r.guessPrice) + ')</span><div class="town">' + esc(r.beer) + ' · ' + fmt(r.pricePts) + ' pts</div></td>' +
      '<td>' + fmt(r.pts) + '</td></tr>').join('');

    // records
    let bestMsg = '';
    if (game.region) bestMsg = 'Locked-region games don’t count towards your whole-UK personal bests.';
    else {
      const k = bestKey(game.mode, game.photos, game.type);
      const prev = store(k) || 0;
      if (game.total > prev) { store(k, game.total); bestMsg = prev ? 'New personal best! (was ' + fmt(prev) + ')' : 'First game in this mode logged.'; }
      else bestMsg = 'Your best in this mode: ' + fmt(prev);
    }
    if (game.daily && !store('daily.' + game.seed.replace('daily-', ''))) store('daily.' + game.seed.replace('daily-', ''), { score: game.total });
    if (challenge && challenge.seed === game.seed && challenge.score) {
      bestMsg = (game.total > challenge.score ? '🏆 You beat your mate (' + fmt(challenge.score) + ')! ' :
        game.total === challenge.score ? '🤝 Dead heat with your mate! ' : '😬 Your mate wins (' + fmt(challenge.score) + '). ') + bestMsg;
    }
    $('finalBest').textContent = bestMsg;

    $('finalOverlay').hidden = false;
    $('finalOverlay').scrollTop = 0;
    $('hud').hidden = true;

    // summary map
    if (!finalMap) {
      finalMap = L.map('finalMap', { zoomControl: false, attributionControl: true, scrollWheelZoom: false, zoomSnap: 0.25 });
      tiles().addTo(finalMap);
      finalMap._pp = L.layerGroup().addTo(finalMap);
    }
    finalMap._pp.clearLayers();
    if (game.region) L.polygon(game.region.pts, outlineStyle).addTo(finalMap._pp);
    const pts = [];
    rs.forEach((r, i) => {
      const a = L.latLng(r.pub.lat, r.pub.lng);
      if (!priceOnly) {
        L.polyline([r.guess, a], { color: '#173d2e', weight: 2, dashArray: '4 6', opacity: 0.8 }).addTo(finalMap._pp);
        L.marker(r.guess, { icon: numIcon(i + 1, 'g'), keyboard: false }).addTo(finalMap._pp);
        pts.push(r.guess);
      }
      L.marker(a, { icon: numIcon(i + 1, 'a'), keyboard: false }).addTo(finalMap._pp)
        .bindTooltip(esc(r.pub.name + ', ' + r.pub.town) + (priceOnly ? ' · ' + money(r.price) : ''));
      pts.push(a);
    });
    setTimeout(() => {
      finalMap.invalidateSize();
      finalMap.fitBounds(L.latLngBounds(pts), { padding: [20, 20] });
    }, 50);
  }

  function shareUrl(withScore) {
    const u = new URL(location.href.split('?')[0]);
    u.searchParams.set('seed', game.seed);
    u.searchParams.set('pint', game.mode);
    if (!game.photos) u.searchParams.set('photos', '0');
    if (game.region) u.searchParams.set('area', game.region.code);
    if (game.type === 'price') u.searchParams.set('game', 'price');
    if (withScore) u.searchParams.set('s', String(game.total));
    return u.toString();
  }
  function shareText() {
    const head = 'Pint Point 🍺 ' + (game.daily ? 'Daily crawl #' + dailyNumber(game.seed.replace('daily-', '')) :
      (game.type === 'price' ? 'Price only · ' : '') + MODES[game.mode].label + (game.region ? ' · 🔒 locked area' : '')) +
      ' — ' + fmt(game.total) + '/' + fmt(maxScore(game));
    return head + (game.type === 'price' ? '' : '\n📍' + game.rounds.map((r) => band(r.locPts)).join('')) +
      '\n🍺' + game.rounds.map((r) => band(r.pricePts)).join('') + '\n' + title(game.total, maxScore(game));
  }
  async function share(text, url) {
    const full = text + '\n' + url;
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
      try { await navigator.share({ text, url }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    try { await navigator.clipboard.writeText(full); toast('Copied — paste it to your mates'); }
    catch (e) { window.prompt('Copy this:', full); }
  }
  function dailyNumber(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return Math.max(1, Math.round((Date.UTC(y, m - 1, d) - LAUNCH_DAY) / 86400000) + 1);
  }

  // ---------- gallery ----------
  let gal = { urls: [], i: 0 };
  function setGallery(pub) {
    gal = { urls: pub.img.map((u) => DATA.imgBase + u), i: 0 };
    showPhoto(0);
  }
  function showPhoto(i) {
    const img = $('photo');
    const n = gal.urls.length;
    $('photoFallback').hidden = n > 0;
    img.hidden = n === 0;
    ['galPrev', 'galNext'].forEach((id) => { $(id).hidden = n < 2; });
    $('galZoom').hidden = n === 0;
    $('galDots').innerHTML = n > 1 ? gal.urls.map((_, k) => '<span' + (k === (i + n) % n ? ' class="on"' : '') + '></span>').join('') : '';
    if (!n) return;
    gal.i = (i + n) % n;
    const url = gal.urls[gal.i];
    $('gallery').classList.add('loading');
    img.onload = () => { $('gallery').classList.remove('loading'); };
    img.onerror = () => { // drop broken photos and move on
      gal.urls.splice(gal.i, 1);
      $('gallery').classList.remove('loading');
      showPhoto(gal.i);
    };
    img.alt = 'Photo ' + (gal.i + 1) + ' of the mystery pub';
    img.src = url;
    if (!$('lightbox').hidden) $('lightboxImg').src = url;
  }
  function preload(rd) {
    if (!rd || !game.photos) return;
    rd.pub.img.slice(0, 2).forEach((u) => { const im = new Image(); im.referrerPolicy = 'no-referrer'; im.src = DATA.imgBase + u; });
  }
  function openLightbox() {
    if (!gal.urls.length) return;
    $('lightboxImg').src = gal.urls[gal.i];
    $('lightbox').hidden = false;
    $('lbPrev').hidden = $('lbNext').hidden = gal.urls.length < 2;
  }

  // ---------- price ----------
  function setPrice(v) {
    v = Math.min(PRICE_MAX, Math.max(PRICE_MIN, Math.round(v * 100) / 100));
    $('priceRange').value = v.toFixed(2);
    $('priceOut').textContent = money(v);
  }
  function nudger(btn, delta) {
    let timer, rep;
    const step = () => setPrice(parseFloat($('priceRange').value) + delta);
    const stop = () => { clearTimeout(timer); clearInterval(rep); };
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault(); step();
      timer = setTimeout(() => { rep = setInterval(step, 60); }, 380);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => btn.addEventListener(ev, stop));
    btn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); step(); } });
  }

  // ---------- wiring ----------
  function wire() {
    $('priceRange').addEventListener('input', (e) => setPrice(parseFloat(e.target.value)));
    nudger($('priceDown'), -0.01);
    nudger($('priceUp'), 0.01);
    $('lockBtn').addEventListener('click', lockIn);
    $('nextBtn').addEventListener('click', next);
    $('hintBtn').addEventListener('click', takeHint);
    $('galPrev').addEventListener('click', () => showPhoto(gal.i - 1));
    $('galNext').addEventListener('click', () => showPhoto(gal.i + 1));
    $('galZoom').addEventListener('click', openLightbox);
    $('photo').addEventListener('click', openLightbox);
    $('lbClose').addEventListener('click', () => { $('lightbox').hidden = true; });
    $('lightbox').addEventListener('click', (e) => { if (e.target.id === 'lightbox') $('lightbox').hidden = true; });
    $('lbPrev').addEventListener('click', () => showPhoto(gal.i - 1));
    $('lbNext').addEventListener('click', () => showPhoto(gal.i + 1));

    $('startBtn').addEventListener('click', () => {
      const region = opts.area === 'region' ? opts.region : null;
      const same = challenge && challenge.mode === opts.mode && challenge.photos === opts.photos &&
        challenge.area === (region ? region.code : '') && challenge.type === opts.type;
      const s = same ? challenge.seed : newSeed();
      startGame(s, opts.mode, opts.photos, s.startsWith('daily-'), region, opts.type);
    });
    $('dailyBtn').addEventListener('click', () => startGame('daily-' + ukDate(), 'mixed', true, true, null, 'full'));
    for (const c of $('areaChips').children) {
      c.addEventListener('click', () => {
        if (c.dataset.area === 'region') enterDraw();
        else { opts.area = 'uk'; showStart(); }
      });
    }
    $('adBody').addEventListener('click', claimAd);
    $('adClose').addEventListener('click', closeAd);
    $('fsBtn').innerHTML = FS_OPEN;
    $('fsBtn').addEventListener('click', () => setFullscreen(!fs));
    $('fsDone').addEventListener('click', () => setFullscreen(false));
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && fs) setFullscreen(false); // Esc / back gesture
      else refitAfterResize();
    });
    $('drawToggle').addEventListener('click', () => setDrawOn(!drawOn));
    $('drawClear').addEventListener('click', () => setDraft(null));
    $('drawCancel').addEventListener('click', () => exitDraw(false));
    $('drawDone').addEventListener('click', () => exitDraw(true));
    $('againBtn').addEventListener('click', () => {
      challenge = null;
      $('challengeNote').hidden = true;
      delete $('startBtn').dataset.label;
      $('startBtn').textContent = 'New game';
      history.replaceState(null, '', location.pathname);
      showStart();
    });
    $('shareBtn').addEventListener('click', () => share(shareText(), shareUrl(true)));
    $('challengeBtn').addEventListener('click', () => share('Pint Point 🍺 I scored ' + fmt(game.total) + ' on these 10 pubs — can you beat me?', shareUrl(true)));

    document.addEventListener('keydown', (e) => {
      if (!$('lightbox').hidden) {
        if (e.key === 'Escape') $('lightbox').hidden = true;
        else if (e.key === 'ArrowLeft') showPhoto(gal.i - 1);
        else if (e.key === 'ArrowRight') showPhoto(gal.i + 1);
        return;
      }
      if (adOpen() && e.key === 'Escape' && !$('adClaim').hidden) { closeAd(); return; }
      if (fs && (e.key === 'Escape' || (e.key === 'Enter' && !e.target.closest('button, a, input, summary')))) { setFullscreen(false); return; }
      if (phase === 'draw') { if (e.key === 'Escape') exitDraw(false); return; }
      if (e.key !== 'Enter' || e.target.closest('button, a, input, summary')) return;
      if (phase === 'guess') lockIn(); else if (phase === 'reveal') next();
    });
  }

  function readChallenge() {
    const q = new URLSearchParams(location.search);
    const seed = q.get('seed');
    if (!seed || !/^[\w-]{1,40}$/.test(seed)) return;
    const mode = MODES[q.get('pint')] ? q.get('pint') : 'mixed';
    const photos = q.get('photos') !== '0';
    const score = parseInt(q.get('s') || '', 10);
    let region = null;
    if (q.get('area') && !seed.startsWith('daily-')) {
      try {
        const pts = decodePoly(q.get('area'));
        if (pts.length >= 3 && pts.length <= 200 && pts.every(([a, b]) => a > 49 && a < 61.5 && b > -9 && b < 2.5)) region = makeRegion(pts);
      } catch (e) { region = null; }
    }
    const type = q.get('game') === 'price' && !seed.startsWith('daily-') ? 'price' : 'full';
    challenge = { seed, mode, photos, type, score: Number.isFinite(score) ? score : null, area: region ? region.code : '' };
    opts.mode = mode; opts.photos = photos; opts.type = type;
    if (region) { opts.region = region; opts.area = 'region'; }
    const where = (type === 'price' ? ', price only' : '') + (region ? ', in their 🔒 locked area' : '');
    const note = $('challengeNote');
    note.textContent = seed.startsWith('daily-')
      ? '📅 Daily crawl for ' + seed.replace('daily-', '') + (challenge.score ? ' — your mate scored ' + fmt(challenge.score) + '. Beat that!' : '')
      : challenge.score ? '🍻 A mate scored ' + fmt(challenge.score) + ' on this crawl (' + MODES[mode].label + where + '). Beat that!'
        : '🍻 Shared crawl: same 10 pubs as your mate (' + MODES[mode].label + where + ').';
    note.hidden = false;
    $('startBtn').dataset.label = 'Take the challenge';
  }

  async function init() {
    initMap();
    initDrawing();
    readChallenge();
    buildStart();
    wire();
    try {
      const res = await fetch('data/pubs.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error(res.status);
      DATA = await res.json();
    } catch (e) {
      $('startBtn').textContent = "Couldn't load the pubs — refresh?";
      return;
    }
    // opening view: just the area the pubs cover
    const lats = DATA.pubs.map((p) => p.lat), lngs = DATA.pubs.map((p) => p.lng);
    UK = L.latLngBounds([Math.min(...lats) - 0.15, Math.min(...lngs) - 0.3], [Math.max(...lats) + 0.15, Math.max(...lngs) + 0.3]);
    fitUK(false);
    // slider range: every candidate pint, rounded out to 50p
    let lo = Infinity, hi = -Infinity;
    for (const p of DATA.pubs) for (const b of MIXED) if (b in p.pints) { lo = Math.min(lo, p.pints[b]); hi = Math.max(hi, p.pints[b]); }
    if (Number.isFinite(lo)) { PRICE_MIN = Math.max(0.5, Math.floor(lo * 2) / 2 - 0.5); PRICE_MAX = Math.ceil(hi * 2) / 2 + 0.5; }
    const r = $('priceRange');
    r.min = PRICE_MIN; r.max = PRICE_MAX;
    $('rangeMin').textContent = money(PRICE_MIN);
    $('rangeMax').textContent = money(PRICE_MAX);

    const when = DATA.fetched ? new Date(DATA.fetched + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : 'recently';
    $('credit').innerHTML = 'Every pub is one of the ' + fmt(DATA.pubs.length) + ' UK Wetherspoons, and every price is the real one from the ' +
      'Wetherspoon ordering app, checked ' + esc(when) + '. Photos &copy; J D Wetherspoon. Map &copy; OpenStreetMap contributors. ' +
      'A fan-made game, not affiliated with J D Wetherspoon.';
    $('dailyBtn').disabled = false;
    $('dailyBtn').textContent = "Today's crawl #" + dailyNumber(ukDate());
    showStart();
  }

  init();
})();
