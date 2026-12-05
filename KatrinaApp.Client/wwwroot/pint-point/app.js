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
  const locPoints = (km) => (km < 0.5 ? MAX_PTS : Math.round(MAX_PTS * Math.exp(-km / LOC_SCALE_KM)));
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
  const opts = { mode: 'mixed', photos: true };
  let game = null;   // { seed, mode, photos, daily, rounds: [...], i, total }
  let challenge = null;
  let map, roundLayer, guessMarker = null, finalMap = null;
  let phase = 'start';

  // ---------- map ----------
  function tiles() {
    return L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, minZoom: 4,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    });
  }
  function initMap() {
    map = L.map('map', { zoomSnap: 0.25, maxBounds: UK.pad(0.6), maxBoundsViscosity: 0.8, worldCopyJump: false });
    tiles().addTo(map);
    roundLayer = L.layerGroup().addTo(map);
    fitUK(false);
    map.on('click', (e) => { if (phase === 'guess') placeGuess(e.latlng); });
    window.addEventListener('resize', () => { map.invalidateSize(); });
  }
  function fitUK(animate) {
    map.invalidateSize();
    map.fitBounds(UK, { animate, padding: [12, 12] });
  }
  const PIN_SVG = '<svg width="30" height="40" viewBox="0 0 30 40" aria-hidden="true"><path d="M15 38.5S3 24.5 3 15a12 12 0 1 1 24 0c0 9.5-12 23.5-12 23.5z" fill="#a23b2c" stroke="#fff" stroke-width="3"/><circle cx="15" cy="15" r="4.6" fill="#fff"/></svg>';
  const guessIcon = () => L.divIcon({ className: 'pin-guess', html: PIN_SVG, iconSize: [30, 40], iconAnchor: [15, 39] });
  const pubIcon = () => L.divIcon({ className: 'pin-pub', html: '🍺', iconSize: [34, 34], iconAnchor: [17, 17] });
  const numIcon = (n, cls) => L.divIcon({ className: 'pin-num ' + cls, html: String(n), iconSize: [22, 22], iconAnchor: [11, 11] });

  function placeGuess(latlng) {
    if (!guessMarker) {
      guessMarker = L.marker(latlng, { icon: guessIcon(), draggable: true, autoPan: true, keyboard: false }).addTo(roundLayer);
      guessMarker.on('dragend', () => { game.rounds[game.i].guess = guessMarker.getLatLng(); });
    } else {
      guessMarker.setLatLng(latlng);
    }
    game.rounds[game.i].guess = latlng;
    $('mapTip').classList.add('gone');
    const btn = $('lockBtn');
    btn.disabled = false;
    btn.textContent = 'Lock in guess';
  }

  // ---------- pub selection ----------
  function pickRounds(seed, mode, photos) {
    const r = rng(seed + '|' + mode + '|' + (photos ? 'p' : 'n'));
    const pool = MODES[mode].beers;
    let cands = DATA.pubs.filter((p) => pool.some((b) => b in p.pints) && (!photos || p.img.length));
    // Fisher–Yates with the seeded RNG
    cands = cands.slice();
    for (let i = cands.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [cands[i], cands[j]] = [cands[j], cands[i]];
    }
    const chosen = [];
    for (const spacing of [MIN_SPACING_KM, 15, 0]) {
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
    $('photosToggle').checked = opts.photos;
    $('photosToggle').addEventListener('change', (e) => { opts.photos = e.target.checked; updateBest(); });
  }
  function setMode(key) {
    opts.mode = key;
    for (const c of $('modeChips').children) c.setAttribute('aria-checked', String(c.dataset.mode === key));
    $('modeHelp').textContent = MODES[key].help;
    updateBest();
  }
  function bestKey(mode, photos) { return 'best.' + mode + (photos ? '' : '.nophotos'); }
  function updateBest() {
    const b = store(bestKey(opts.mode, opts.photos));
    const d = store('daily.' + ukDate());
    const bits = [];
    if (b) bits.push('Your best (' + MODES[opts.mode].label + (opts.photos ? '' : ', no photos') + '): ' + fmt(b));
    if (d) bits.push("Today's crawl: " + fmt(d.score));
    $('bestLine').textContent = bits.join(' · ');
  }
  function showStart() {
    phase = 'start';
    $('startOverlay').hidden = false;
    $('finalOverlay').hidden = true;
    updateBest();
  }

  // ---------- game flow ----------
  function newSeed() { return Math.random().toString(36).slice(2, 8); }

  function startGame(seed, mode, photos, daily) {
    game = { seed, mode, photos, daily, rounds: pickRounds(seed, mode, photos), i: 0, total: 0 };
    if (game.rounds.length < ROUNDS) { toast('Not enough pubs for that mode — try another'); return; }
    $('startOverlay').hidden = true;
    $('finalOverlay').hidden = true;
    $('hud').hidden = false;
    document.body.classList.toggle('no-photos', !photos);
    const params = new URLSearchParams({ seed, pint: mode });
    if (!photos) params.set('photos', '0');
    history.replaceState(null, '', '?' + params.toString());
    startRound();
  }

  function startRound() {
    phase = 'guess';
    document.body.classList.remove('revealed');
    const rd = game.rounds[game.i];
    roundLayer.clearLayers();
    guessMarker = null;

    $('roundPun').textContent = (game.daily ? 'Daily crawl · ' : '') + PUNS[game.i];
    $('hudRound').textContent = (game.i + 1) + '/' + ROUNDS;
    $('hudScore').textContent = fmt(game.total);
    $('pubName').textContent = rd.pub.name;
    $('pubSub').innerHTML = rd.pub.hotel ? '<span class="pub-badge">Pub &amp; hotel</span>' : '';
    $('hintRow').hidden = false;
    $('hintBtn').hidden = false;
    $('hintText').hidden = true;
    $('revealExtra').hidden = true;
    setGallery(rd.pub);

    $('beerName').textContent = rd.beer;
    setPrice(DEFAULT_PRICE);
    $('guessControls').hidden = false;
    $('revealControls').hidden = true;
    const btn = $('lockBtn');
    btn.disabled = true;
    btn.textContent = 'Drop a pin on the map first';
    $('mapTip').classList.remove('gone');
    $('card').scrollTop = 0;
    requestAnimationFrame(() => fitUK(game.i > 0));
    preload(game.rounds[game.i + 1]);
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

  function lockIn() {
    if (phase !== 'guess') return;
    const rd = game.rounds[game.i];
    if (!rd.guess) return;
    rd.guessPrice = Math.round(parseFloat($('priceRange').value) * 100) / 100;
    rd.km = haversineKm(rd.guess, rd.pub);
    rd.locPts = locPoints(rd.km);
    if (rd.hint) rd.locPts = Math.round(rd.locPts / 2);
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
    if (guessMarker) guessMarker.dragging.disable();
    const actual = L.latLng(p.lat, p.lng);
    L.marker(actual, { icon: pubIcon(), keyboard: false, zIndexOffset: 1000 }).addTo(roundLayer)
      .bindTooltip(esc(p.name), { direction: 'top', offset: [0, -16] });
    const line = L.polyline([rd.guess, actual], { color: '#173d2e', weight: 3, dashArray: '6 8', opacity: 0.85 }).addTo(roundLayer);
    if (rd.km >= 1) {
      line.bindTooltip(distText(rd.km), { permanent: true, direction: 'center', className: 'dist-label' }).openTooltip();
    }

    // card: reveal where it is
    const addr = [p.street, p.area, p.town, p.postcode].filter(Boolean).join(', ');
    $('pubSub').innerHTML = esc(addr) + (p.hotel ? '<br><span class="pub-badge">Pub &amp; hotel</span>' : '');
    $('hintRow').hidden = true;
    const taps = Object.entries(p.pints).sort((a, b) => a[1] - b[1]);
    const featured = taps.find(([b]) => b === rd.beer);
    const others = taps.filter(([b]) => b !== rd.beer).slice(0, 13);
    $('tapList').innerHTML = [featured, ...others].map(([b, v], i) =>
      '<li' + (i === 0 ? ' class="featured"' : '') + '><span>' + esc(b) + '</span><span class="p">' + money(v) + '</span></li>').join('');
    $('osmLink').href = 'https://www.openstreetmap.org/?mlat=' + p.lat + '&mlon=' + p.lng + '#map=17/' + p.lat + '/' + p.lng;
    $('revealExtra').hidden = false;

    // controls: the scores
    $('resLoc').innerHTML = (rd.km < 1 ? 'Bang on &mdash; ' + distText(rd.km) + ' away' : distText(rd.km) + ' away') +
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
    requestAnimationFrame(() => {
      map.invalidateSize();
      const pad = Math.min(60, Math.round(Math.min(map.getSize().x, map.getSize().y) / 6));
      if (rd.km < 2) map.setView(actual, 14, { animate: true });
      else map.fitBounds(L.latLngBounds([rd.guess, actual]), { paddingTopLeft: [pad, pad + 40], paddingBottomRight: [pad, pad], maxZoom: 13, animate: true });
    });
  }

  function quip(rd) {
    let a;
    if (rd.km < 1) a = 'Are you the landlord?';
    else if (rd.km < 10) a = 'Practically propping up the bar.';
    else if (rd.km < 50) a = 'Close enough to stagger home.';
    else if (rd.km < 150) a = 'Right neck of the woods.';
    else if (rd.km < 350) a = "Wrong pub, mate.";
    else a = 'Lost on the pub crawl…';
    const d = rd.guessPrice - rd.price;
    let b;
    if (rd.off < 0.02) b = 'And exact change for the pint!';
    else if (rd.off < 0.2) b = 'You know your round.';
    else if (d >= 1) b = 'Daylight robbery? Not in here.';
    else if (d > 0) b = "It's cheaper than you think.";
    else if (d <= -1) b = 'Dream on — that’s 1990s money.';
    else b = 'Cheeky — it costs a bit more than that.';
    return a + ' ' + b;
  }

  function next() {
    if (phase !== 'reveal') return;
    if (game.i + 1 < ROUNDS) { game.i++; startRound(); } else finish();
  }

  // ---------- final ----------
  function band(pts) { return pts >= 850 ? '🟩' : pts >= 600 ? '🟨' : pts >= 300 ? '🟧' : '🟥'; }
  function title(total) {
    const pct = total / (ROUNDS * 2 * MAX_PTS);
    if (pct >= 0.9) return 'Landlord of the Year 🏆';
    if (pct >= 0.75) return 'Pub Quiz Champion 🧠';
    if (pct >= 0.6) return 'Proper Regular 🍻';
    if (pct >= 0.45) return 'Weekend Wanderer 🚶';
    if (pct >= 0.3) return 'Lost on the Pub Crawl 🗺️';
    return 'Barred! 🚫';
  }

  function finish() {
    phase = 'done';
    const rs = game.rounds;
    const loc = rs.reduce((s, r) => s + r.locPts, 0);
    const pr = rs.reduce((s, r) => s + r.pricePts, 0);
    $('finalScore').textContent = fmt(game.total);
    $('finalTitle').textContent = title(game.total);
    $('finalSplit').textContent = '📍 Location ' + fmt(loc) + ' · 🍺 Price ' + fmt(pr) + ' · ' + MODES[game.mode].label + (game.photos ? '' : ' · no photos');
    $('roundsBody').innerHTML = rs.map((r, i) =>
      '<tr><td>' + (i + 1) + '</td><td>' + esc(r.pub.name) + '<div class="town">' + esc(r.pub.town) + '</div></td>' +
      '<td class="num">' + distText(r.km).replace(/ \(.*\)/, '') + (r.hint ? '*' : '') + '<div class="town">' + fmt(r.locPts) + ' pts</div></td>' +
      '<td class="num">' + money(r.price) + ' <span class="town">(' + money(r.guessPrice) + ')</span><div class="town">' + esc(r.beer) + ' · ' + fmt(r.pricePts) + ' pts</div></td>' +
      '<td>' + fmt(r.pts) + '</td></tr>').join('');

    // records
    const k = bestKey(game.mode, game.photos);
    const prev = store(k) || 0;
    let bestMsg = '';
    if (game.total > prev) { store(k, game.total); bestMsg = prev ? 'New personal best! (was ' + fmt(prev) + ')' : 'First game in this mode logged.'; }
    else bestMsg = 'Your best in this mode: ' + fmt(prev);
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
    const pts = [];
    rs.forEach((r, i) => {
      const a = L.latLng(r.pub.lat, r.pub.lng);
      L.polyline([r.guess, a], { color: '#173d2e', weight: 2, dashArray: '4 6', opacity: 0.8 }).addTo(finalMap._pp);
      L.marker(r.guess, { icon: numIcon(i + 1, 'g'), keyboard: false }).addTo(finalMap._pp);
      L.marker(a, { icon: numIcon(i + 1, 'a'), keyboard: false }).addTo(finalMap._pp).bindTooltip(esc(r.pub.name + ', ' + r.pub.town));
      pts.push(r.guess, a);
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
    if (withScore) u.searchParams.set('s', String(game.total));
    return u.toString();
  }
  function shareText() {
    const head = 'Pint Point 🍺 ' + (game.daily ? 'Daily crawl #' + dailyNumber(game.seed.replace('daily-', '')) : MODES[game.mode].label) +
      ' — ' + fmt(game.total) + '/20,000';
    return head + '\n📍' + game.rounds.map((r) => band(r.locPts)).join('') +
      '\n🍺' + game.rounds.map((r) => band(r.pricePts)).join('') + '\n' + title(game.total);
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
      const s = challenge && challenge.mode === opts.mode && challenge.photos === opts.photos ? challenge.seed : newSeed();
      startGame(s, opts.mode, opts.photos, s.startsWith('daily-'));
    });
    $('dailyBtn').addEventListener('click', () => startGame('daily-' + ukDate(), 'mixed', true, true));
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
    challenge = { seed, mode, photos, score: Number.isFinite(score) ? score : null };
    opts.mode = mode; opts.photos = photos;
    const note = $('challengeNote');
    note.textContent = seed.startsWith('daily-')
      ? '📅 Daily crawl for ' + seed.replace('daily-', '') + (challenge.score ? ' — your mate scored ' + fmt(challenge.score) + '. Beat that!' : '')
      : challenge.score ? '🍻 A mate scored ' + fmt(challenge.score) + ' on this crawl (' + MODES[mode].label + '). Beat that!'
        : '🍻 Shared crawl: same 10 pubs as your mate (' + MODES[mode].label + ').';
    note.hidden = false;
    $('startBtn').dataset.label = 'Take the challenge';
  }

  async function init() {
    initMap();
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
    const sb = $('startBtn');
    sb.disabled = false;
    sb.textContent = sb.dataset.label || 'New game';
    $('dailyBtn').disabled = false;
    $('dailyBtn').textContent = "Today's crawl #" + dailyNumber(ukDate());
    showStart();
  }

  init();
})();
