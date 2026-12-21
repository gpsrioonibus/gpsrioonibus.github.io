/*
 * Ônibus do Rio ao vivo
 * Mapa com a posição dos ônibus de uma linha (feed GTFS-Realtime da SMTR) e
 * histórico de tempos de viagem (viagens.json, gerado por preprocessar.py).
 */
(function () {
  'use strict';

  /* ------------------------------------------------------------ configuração */
  var LOCAL = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  var CONFIG = {
    // Para usar um servidor intermediário (ver README, seção CORS), troque este endereço.
    //feedUrl: 'https://gpsrioonibus.hcboaro.workers.dev/',
    // feedUrl: (location.hostname === 'localhost' || location.hostname === '127.0.0.1')
    //  ? '/feed'
    //  : 'https://gpsrioonibus.hcboaro.workers.dev',
    feedUrl: LOCAL ? '/feed' : 'https://gpsrioonibus.hcboaro.workers.dev',
    feedBrtUrl: LOCAL ? '/feed-brt' : 'https://gpsrioonibus.hcboaro.workers.dev/brt',
    refreshMs: 30000,       // intervalo entre atualizações
    staleSec: 300,          // acima disso o carro é mostrado como "sem sinal"
    feedOldSec: 180,        // acima disso o feed inteiro é considerado parado
    fetchTimeoutMs: 25000,
    center: [-22.92, -43.45],
    zoom: 11,
    tz: 'America/Sao_Paulo'
  };

  /* ---------------------------------------------------------------- utilidades */
  var $ = function (id) { return document.getElementById(id); };
  var els = {
    q: $('q'), form: $('search-form'), suggest: $('suggest'), theme: $('theme'),
    sheet: $('sheet'), drag: $('drag'), grip: $('grip'), sign: $('sign'), routes: $('routes'),
    status: $('status'), progress: $('progress'),
    tabs: $('tabs'), tabNow: $('tab-now'), tabTrip: $('tab-trip'), tabEta: $('tab-eta'),
    body: $('body'), panelEmpty: $('panel-empty'), panelNow: $('panel-now'), panelTrip: $('panel-trip'), panelEta: $('panel-eta'),
    toast: $('toast')
  };
  var desktopMQ = matchMedia('(min-width: 900px)');
  var reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
  function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function normalize(s) { return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }
  function squash(s) { return String(s).toUpperCase().replace(/\s+/g, ''); }

  var clockFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: CONFIG.tz, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  function fmtClock(ms) { return clockFmt.format(new Date(ms)); }
  function fmtAge(sec) {
    sec = Math.max(0, Math.round(sec));
    if (sec < 60) return sec + ' s';
    if (sec < 3600) return Math.round(sec / 60) + ' min';
    return Math.floor(sec / 3600) + ' h ' + pad2(Math.round((sec % 3600) / 60)) + ' min';
  }
  function fmtKm(m) { return (m / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' km'; }
  function mmss(sec) { return pad2(Math.floor(sec / 60)) + ':' + pad2(Math.round(sec % 60)); }
  function fmtDur(min) {
    min = Math.round(min);
    if (min < 60) return min + ' min';
    var h = Math.floor(min / 60), m = min % 60;
    return h + ' h' + (m ? ' ' + pad2(m) + ' min' : '');
  }
  function fmtTick(min) {
    if (min < 60) return String(min);
    var h = Math.floor(min / 60), m = min % 60;
    return h + 'h' + (m ? pad2(m) : '');
  }
  function fmtDate(iso) { var p = String(iso || '').split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : iso; }
  function currentHour() {
    return parseInt(new Intl.DateTimeFormat('en-GB', { timeZone: CONFIG.tz, hour: 'numeric', hourCycle: 'h23' }).format(new Date()), 10) % 24;
  }
  function pickTipoDia(tipos) {
    var wd = new Intl.DateTimeFormat('en-US', { timeZone: CONFIG.tz, weekday: 'short' }).format(new Date());
    var want = wd === 'Sun' ? 'dom' : wd === 'Sat' ? 'sab' : 'util';
    return tipos.filter(function (t) { return normalize(t).indexOf(want) >= 0; })[0] || tipos[0];
  }

  var toastTimer = null;
  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.classList.remove('show'); }, 3800);
  }

  /* -------------------------------------------------------------------- estado */
  var S = {
    itins: null, viagens: null, keys: [], keyIndex: {},
    linha: null, trechos: [], bounds: null,
    feed: null, kind:'onibus', vehicles: [], lastOk: null, fetching: false, error: null, timer: null,
    hidden: { 0: false, 1: false },
    tab: 'now', tipoDia: null, sentido: 0, hora: null,
    snap: 'peek', vis: 200, theme: 'light', signIdx: 0, signTimer: null
  };

  /* ---------------------------------------------------------------------- mapa */
  var map = L.map('map', { zoomControl: false, zoomSnap: 0.5 }).setView(CONFIG.center, CONFIG.zoom);
  L.control.zoom({ position: 'bottomright', zoomInTitle: 'Aproximar', zoomOutTitle: 'Afastar' }).addTo(map);
  map.attributionControl.setPrefix(false);
  var ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
  var OSM = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  var tiles = {
  light: L.tileLayer(OSM, { maxZoom: 19, attribution: ATTR }),
  dark:  L.tileLayer(OSM, { maxZoom: 19, attribution: ATTR, className: 'tiles-dark' })
  };
  var routeGroup = L.layerGroup().addTo(map);
  var routeLayers = [];
  var busLayer = L.layerGroup().addTo(map);
  var markers = new Map();

  /* ---------------------------------------------------------------------- tema */
  function applyTheme(t, persist) {
    S.theme = t;
    document.documentElement.setAttribute('data-theme', t);
    var other = t === 'dark' ? 'light' : 'dark';
    if (map.hasLayer(tiles[other])) map.removeLayer(tiles[other]);
    if (!map.hasLayer(tiles[t])) tiles[t].addTo(map);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', css('--bg'));
    routeLayers.forEach(function (r) {
      r.casing.setStyle({ color: css('--casing') });
      r.line.setStyle({ color: dirColor(r.dir) });
    });
    if (persist) { try { localStorage.setItem('theme', t); } catch (e) { /* sem armazenamento */ } }
  }

  /* -------------------------------------------------------------- trajetos */
  function dirColor(i) { return i === 0 ? css('--ida') : i === 1 ? css('--volta') : css('--muted'); }

  function drawRoute() {
    routeGroup.clearLayers();
    routeLayers = [];
    var all = [];
    S.trechos.forEach(function (t, i) {
      var lines = (t.linhas || []).map(function (l) {
        return l.map(function (p) { all.push([p[1], p[0]]); return [p[1], p[0]]; });
      });
      var base = { lineJoin: 'round', lineCap: 'round', interactive: false };
      routeLayers.push({
        dir: i,
        casing: L.polyline(lines, Object.assign({ color: css('--casing'), weight: 9, opacity: 0.95 }, base)),
        line: L.polyline(lines, Object.assign({ color: dirColor(i), weight: 5, opacity: 0.95 }, base))
      });
    });
    syncRouteVisibility();
    S.bounds = all.length ? L.latLngBounds(all) : null;
  }

  function syncRouteVisibility() {
    routeGroup.clearLayers();
    routeLayers.forEach(function (r) {
      if (!S.hidden[r.dir]) { routeGroup.addLayer(r.casing); routeGroup.addLayer(r.line); }
    });
  }

  function fitLine() {
    if (!S.bounds) return;
    var d = desktopMQ.matches;
    // painel quase em tela cheia: não sobra mapa para enquadrar
    if (!d && map.getSize().y - 84 - (S.vis + 24) < 120) return;
    map.fitBounds(S.bounds, {
      paddingTopLeft: d ? [440, 84] : [24, 84],
      paddingBottomRight: d ? [24, 24] : [24, S.vis + 24],
      maxZoom: 16,
      animate: !reduceMotion
    });
  }

  /* ------------------------------------------------------------ veículos */
    var GEO = { maxDist: 80, minSpeed: 3, maxAngle: 70, tie: 15 };

  function angDiff(a, b) { var d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; }

  // melhor segmento do trajeto (o mais próximo) cujo rumo difere do rumo do carro em até maxAngle
  function nearestAligned(v, linhas) {
    var kx = Math.cos(v.lat * Math.PI / 180) * 111320, ky = 110540, best = null;
    for (var j = 0; j < linhas.length; j++) {
      var l = linhas[j];
      for (var k = 0; k + 1 < l.length; k++) {
        var ax = (l[k][0] - v.lon) * kx, ay = (l[k][1] - v.lat) * ky;
        var bx = (l[k + 1][0] - v.lon) * kx, by = (l[k + 1][1] - v.lat) * ky;
        var dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
        if (len2 === 0) continue;
        var t = clamp(-(ax * dx + ay * dy) / len2, 0, 1);
        var px = ax + t * dx, py = ay + t * dy, dist = Math.sqrt(px * px + py * py);
        if (dist > GEO.maxDist || (best && dist >= best.dist)) continue;
        var brg = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
        var ad = angDiff(brg, v.bearing);
        if (ad <= GEO.maxAngle) best = { dist: dist, ang: ad };
      }
    }
    return best;
  }

  // 0 ou 1 pelo trajeto; null quando o carro está parado, sem rumo, longe do trajeto ou ambíguo
  function geoDir(v) {
    if (v.bearing == null || v.speedKmh == null || v.speedKmh < GEO.minSpeed) return null;
    var c = S.trechos.slice(0, 2).map(function (t) { return nearestAligned(v, t.linhas || []); });
    if (c[0] && c[1]) {
      // dois trajetos sobrepostos e no mesmo sentido: a geometria não decide
      if (Math.abs(c[0].dist - c[1].dist) < GEO.tie && Math.abs(c[0].ang - c[1].ang) < 30) return null;
      return (c[0].dist + c[0].ang * 0.5) <= (c[1].dist + c[1].ang * 0.5) ? 0 : 1;
    }
    return c[0] ? 0 : c[1] ? 1 : null;
  }

  function assignDirections(list) {
    var agree = 0, differ = 0;
    list.forEach(function (v) {
      v.geo = geoDir(v);
      if (v.geo != null && (v.directionId === 0 || v.directionId === 1)) {
        if (v.geo === v.directionId) agree++; else differ++;
      }
    });
    // se na maioria dos carros em movimento o feed contradiz a geometria, a ordem dos trajetos
    // está invertida nesta linha: o direction_id dos carros parados também é invertido
    var flip = differ >= 2 && differ > agree;
    S.dirStats = { agree: agree, differ: differ, flip: flip };
    list.forEach(function (v) {
      var feedDir = (v.directionId === 0 || v.directionId === 1) ? (flip ? 1 - v.directionId : v.directionId) : null;
      v.dir = v.geo != null ? v.geo : feedDir;
    });
  }
  
  
  //function dirIdx(v) { return v.directionId === 0 || v.directionId === 1 ? v.directionId : 'x'; }
  function dirIdx(v) { return v.dir === 0 || v.dir === 1 ? v.dir : 'x'; }
  function refTime() { return S.feed && S.feed.timestamp ? S.feed.timestamp : Date.now() / 1000; }
  function vehAge(v) { return v.timestamp ? Math.max(0, refTime() - v.timestamp) : null; }
  function vehStatus(v) {
    var age = vehAge(v);
    if (age != null && age > CONFIG.staleSec) return 'stale';
    return (v.speedKmh || 0) > 0 ? 'moving' : 'stopped';
  }
  function visibleVehicles() {
    return S.vehicles.filter(function (v) { var d = dirIdx(v); return d === 'x' || !S.hidden[d]; });
  }
  //function destinoDe(v) {
  //  var t = S.trechos[v.directionId];
  // return t && t.destino ? t.destino : null;
  //}
  function destinoDe(v) {
    var d = dirIdx(v), t = d === 'x' ? null : S.trechos[d];
    return t && t.destino ? t.destino : null;
  }

  function busSvg(status, bearing, cls) {
    var rot = bearing == null ? 0 : Math.round(bearing);
    return '<svg class="' + (cls || '') + '" viewBox="0 0 28 28" aria-hidden="true" style="transform:rotate(' + rot + 'deg)">' +
      '<circle class="disc" cx="14" cy="14" r="' + (status === 'stopped' ? 7 : 10) + '"/>' +
      '<path class="chev" d="M14 6.5 L19.2 16.5 L14 13.8 L8.8 16.5 Z"/></svg>';
  }

  function popupHtml(v) {
    var st = vehStatus(v), age = vehAge(v), dest = destinoDe(v);
    var l2 = dest ? 'Sentido ' + esc(dest) : 'Sentido não informado';
    var l3 = st === 'stale'
      ? 'Sem sinal há ' + fmtAge(age)
      : (v.speedKmh == null ? 'Velocidade não informada' : Math.round(v.speedKmh) + ' km/h');
    var l4 = st !== 'stale' && age != null ? 'Posição de ' + fmtAge(age) + ' atrás' : '';
    return '<div class="pop"><b>' + esc(v.id) + '</b><span>' + l2 + '</span><span>' + l3 + '</span>' +
      (l4 ? '<span>' + l4 + '</span>' : '') + (v._etaTxt ? '<span><b>' + esc(v._etaTxt) + '</b></span>' : '') + '</div>';
  }

  function makeMarker(v) {
    var icon = L.divIcon({ className: 'bus', html: '', iconSize: [30, 30], iconAnchor: [15, 15] });
    var m = L.marker([v.lat, v.lon], { icon: icon, keyboard: false, riseOnHover: true });
    m.bindPopup(function () { return popupHtml(m._veh); }, { closeButton: false, offset: [0, -6] });
    return m;
  }

  function styleMarker(m, v) {
    var el = m.getElement();
    if (!el) return;
    var st = vehStatus(v);
    Array.prototype.slice.call(el.classList).forEach(function (c) {
      if (/^(is|dir)-/.test(c)) el.classList.remove(c);
    });
    el.classList.add('is-' + st, 'dir-' + dirIdx(v));
    el.innerHTML = busSvg(st, v.bearing);
    m.setZIndexOffset(st === 'moving' ? 200 : st === 'stopped' ? 100 : 0);
  }

  function glide(m, to) {
    var from = m.getLatLng();
    if (Math.abs(from.lat - to[0]) < 1e-7 && Math.abs(from.lng - to[1]) < 1e-7) return;
    if (m._raf) cancelAnimationFrame(m._raf);
    if (reduceMotion) { m.setLatLng(to); return; }
    var t0 = performance.now(), D = 1400, dl = to[0] - from.lat, dn = to[1] - from.lng;
    (function step(t) {
      var k = Math.min(1, (t - t0) / D), e = 1 - Math.pow(1 - k, 3);
      m.setLatLng([from.lat + dl * e, from.lng + dn * e]);
      m._raf = k < 1 ? requestAnimationFrame(step) : 0;
    })(t0);
  }

  function clearMarkers() {
    markers.forEach(function (m) { if (m._raf) cancelAnimationFrame(m._raf); });
    busLayer.clearLayers();
    markers.clear();
  }

  function syncMarkers() {
    var seen = new Set();
    visibleVehicles().forEach(function (v) {
      var key = v.id || v.tripId;
      seen.add(key);
      var m = markers.get(key);
      if (!m) {
        m = makeMarker(v);
        m._veh = v;
        markers.set(key, m);
        busLayer.addLayer(m);
      } else {
        m._veh = v;
        glide(m, [v.lat, v.lon]);
        if (m.isPopupOpen()) m.getPopup().setContent(popupHtml(v));
      }
      styleMarker(m, v);
    });
    markers.forEach(function (m, key) {
      if (!seen.has(key)) {
        if (m._raf) cancelAnimationFrame(m._raf);
        busLayer.removeLayer(m);
        markers.delete(key);
      }
    });
  }

  function focusVehicle(id) {
    var m = markers.get(id);
    if (!m) return;
    var desktop = desktopMQ.matches;
    if (!desktop) setSnap('peek');
    var z = Math.max(map.getZoom(), 15), pt = map.project(m.getLatLng(), z);
    if (desktop) pt.x -= 206; else pt.y += (S.vis - 76) / 2;
    map.setView(map.unproject(pt, z), z, { animate: !reduceMotion });
    m.openPopup();
  }

  /* ----------------------------------------------------------------- painel */
  var SNAPS = ['peek', 'half', 'full'];
  function peekVis() { return els.body.offsetTop || 200; }
  function visFor(snap) {
    var vh = window.innerHeight, full = Math.round(vh * 0.9), peek = Math.min(peekVis(), full);
    if (snap === 'peek') return peek;
    if (snap === 'half') return Math.min(full, Math.max(peek + 120, Math.round(vh * 0.55)));
    return full;
  }
  function setVis(px) {
    S.vis = px;
    document.documentElement.style.setProperty('--vis', px + 'px');
  }
  var reframeTimer = null;
  function setSnap(snap, reframe) {
    S.snap = snap;
    els.sheet.dataset.snap = snap;
    setVis(visFor(snap));
    if (reframe && S.linha && !desktopMQ.matches) {
      clearTimeout(reframeTimer);
      reframeTimer = setTimeout(fitLine, 340); // depois da animação do painel
    }
  }
  var fitPending = false;
  function scheduleFit() {
    if (fitPending) return;
    fitPending = true;
    requestAnimationFrame(function () { fitPending = false; setSnap(S.snap); });
  }
  function cycleSnap() { setSnap(SNAPS[(SNAPS.indexOf(S.snap) + 1) % SNAPS.length], true); }

  function initSheet() {
    var drag = null;
    els.drag.addEventListener('pointerdown', function (e) {
      if (desktopMQ.matches || e.target.closest('.chip')) return;
      drag = { y0: e.clientY, vis0: S.vis, t0: performance.now(), moved: false };
      try { els.drag.setPointerCapture(e.pointerId); } catch (err) { /* ignora */ }
      els.sheet.classList.add('dragging');
    });
    els.drag.addEventListener('pointermove', function (e) {
      if (!drag) return;
      var dy = drag.y0 - e.clientY;
      if (Math.abs(dy) > 4) drag.moved = true;
      if (drag.moved) setVis(clamp(drag.vis0 + dy, visFor('peek'), visFor('full')));
    });
    function end(e) {
      if (!drag) return;
      var d = drag;
      drag = null;
      els.sheet.classList.remove('dragging');
      if (!d.moved) { cycleSnap(); return; }
      var dy = d.y0 - e.clientY, v = dy / Math.max(1, performance.now() - d.t0);
      var idx = SNAPS.indexOf(S.snap), target;
      if (Math.abs(v) > 0.4) {
        target = SNAPS[clamp(idx + (v > 0 ? 1 : -1), 0, SNAPS.length - 1)];
      } else {
        target = SNAPS.slice().sort(function (a, b) { return Math.abs(visFor(a) - S.vis) - Math.abs(visFor(b) - S.vis); })[0];
      }
      setSnap(target, true);
    }
    els.drag.addEventListener('pointerup', end);
    els.drag.addEventListener('pointercancel', end);
    els.grip.addEventListener('keydown', function (e) {
      var idx = SNAPS.indexOf(S.snap);
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cycleSnap(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setSnap(SNAPS[Math.min(idx + 1, 2)], true); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); setSnap(SNAPS[Math.max(idx - 1, 0)], true); }
    });
    window.addEventListener('resize', scheduleFit);
  }

  /* -------------------------------------------------------------- renderização */
  /* letreiro: número da linha e destino em pontos luminosos */
  function ledWords(text, base, step) {
    var i = base - 1;
    return String(text).split(' ').filter(Boolean).map(function (w) {
      return '<span class="w">' + w.split('').map(function (c) {
        i++;
        return '<span aria-hidden="true" style="--d:' + (i * step) + 'ms">' + esc(c) + '</span>';
      }).join('') + '</span>';
    }).join(' ');
  }
  function destList() {
    var out = [];
    S.trechos.slice(0, 2).forEach(function (t, i) { if (t.destino && !S.hidden[i]) out.push(t.destino); });
    return out;
  }
  function paintDest() {
    var el = els.sign.querySelector('.sign-dest');
    if (!el || !S.linha) return;
    var list = destList();
    var txt = list.length ? list[S.signIdx % list.length] : '';
    el.hidden = !txt;
    el.dataset.size = txt.length <= 8 ? 's' : txt.length <= 14 ? 'm' : 'l';
    el.innerHTML = ledWords(txt, 0, 40);
  }
  function tickSign() {
    if (!S.linha || document.hidden || reduceMotion || destList().length < 2) return;
    S.signIdx++;
    paintDest();
  }
  function renderSign() {
    var empty = !S.linha;
    var num = empty ? '---' : S.linha.toUpperCase();
    var n = num.replace(/\s/g, '').length;
    var ds = destList();
    var label = empty ? 'Nenhuma linha escolhida' : 'Linha ' + S.linha + (ds.length ? ', sentido ' + ds.join(' e ') : '');
    els.sign.innerHTML = '<div class="sign-plate' + (empty ? ' off' : '') + '" role="img" aria-label="' + esc(label) + '">' +
      '<span class="sign-num" data-size="' + (n <= 3 ? 's' : n <= 5 ? 'm' : 'l') + '" aria-hidden="true">' + ledWords(num, 0, empty ? 0 : 110) + '</span>' +
      '<span class="sign-dest" aria-hidden="true"></span></div>';
    if (empty) {
      var d = els.sign.querySelector('.sign-dest');
      d.dataset.size = 'm';
      d.innerHTML = ledWords('ESCOLHA A LINHA', 3, 45);
    } else {
      paintDest();
    }
  }

  function renderChips() {
    if (!S.linha) { els.routes.hidden = true; els.routes.innerHTML = ''; els.routes.dataset.k = ''; return; }
    els.routes.hidden = false;
    var c = { 0: 0, 1: 0 };
    S.vehicles.forEach(function (v) { var d = dirIdx(v); if (d === 0 || d === 1) c[d]++; });
    var nomes = S.trechos.slice(0, 2).map(function (t, i) { return t.destino || ('Sentido ' + (i + 1)); });
    var k = S.linha + '|' + nomes.join('|');
    if (els.routes.dataset.k !== k) {            // só reconstrói se a linha ou os nomes mudaram
      els.routes.dataset.k = k;
      els.routes.innerHTML = nomes.map(function (nome, i) {
        return '<button class="chip dir-' + i + '" type="button" data-dir="' + i + '" title="' + esc(nome) + '">' +
          '<i class="dot"></i><span class="chip-t"><span class="chip-m">' + esc(nome) + '</span></span>' +
          '<span class="chip-s"></span></button>';
      }).join('');
    }
    Array.prototype.forEach.call(els.routes.children, function (b, i) {   // o que muda a cada atualização
      var n = c[i];
      b.setAttribute('aria-pressed', String(!S.hidden[i]));
      if (S.feed) b.setAttribute('aria-label', nomes[i] + ', ' + n + (n === 1 ? ' carro' : ' carros'));
      else b.removeAttribute('aria-label');
      b.querySelector('.chip-s').textContent = S.feed ? n : '';
    });
    ajustarChips();
  }
  
  function ajustarChips() {                       // desliza só o nome que não cabe
    Array.prototype.forEach.call(els.routes.querySelectorAll('.chip-t'), function (t) {
      var dif = t.clientWidth - t.firstChild.offsetWidth;   // negativo = sobra texto
      if (dif < -1) {
        t.style.setProperty('--d', dif + 'px');
        t.style.setProperty('--t', Math.round(4 + (-dif) / 18) + 's');
        t.classList.add('roda');
      } else {
        t.classList.remove('roda');
      }
    });
  }

  var ERRORS = {
    net: {
      short: 'Sem acesso ao feed.',
      title: 'Não foi possível acessar o feed',
      text: 'O navegador não conseguiu falar com o serviço da Prefeitura. Pode ser falta de internet, uma falha temporária ou o bloqueio de acesso entre sites (CORS). Se o problema continuar com a internet funcionando, veja a seção "CORS" do README.'
    },
    timeout: {
      short: 'O feed demorou para responder.',
      title: 'O feed demorou demais para responder',
      text: 'O serviço não respondeu a tempo. O app tenta de novo sozinho.'
    },
    decode: {
      short: 'O feed veio em formato inesperado.',
      title: 'O feed veio em formato inesperado',
      text: 'A resposta não é um arquivo GTFS-Realtime válido. O endereço do serviço pode ter mudado.'
    }
  };
  function errorInfo(err) {
    if (err.kind === 'http') {
      return {
        short: 'O feed respondeu com erro ' + err.status + '.',
        title: 'O feed respondeu com erro ' + err.status,
        text: 'Costuma ser temporário, e o app tenta de novo sozinho. Se continuar por vários minutos, o endereço do serviço pode ter mudado.'
      };
    }
    return ERRORS[err.kind] || ERRORS.net;
  }

  function renderStatus() {
    var el = els.status;
    el.className = 'status';
    if (S.error) {
      el.hidden = false;
      el.classList.add('err');
      el.innerHTML = '<span>' + esc(errorInfo(S.error).short) + '</span><button class="link" type="button" data-act="retry">Tentar de novo</button>';
    } else if (!S.linha) {
      el.hidden = true;
      el.innerHTML = '';
    } else if (!S.lastOk) {
      el.hidden = false;
      el.textContent = 'Carregando posições…';
    } else {
      el.hidden = false;
      var old = S.feed && S.feed.timestamp && (Date.now() / 1000 - S.feed.timestamp) > CONFIG.feedOldSec;
      if (old) {
        el.classList.add('err');
        el.textContent = 'O feed está parado desde as ' + fmtClock(S.feed.timestamp * 1000) + '.';
      } else if (!S.vehicles.length) {
        el.textContent = 'Nenhum carro da linha aparece no feed agora.';
      } else {
        var c = { moving: 0, stopped: 0, stale: 0 };
        visibleVehicles().forEach(function (v) { c[vehStatus(v)]++; });
        var parts = [c.moving + ' em movimento', c.stopped + (c.stopped === 1 ? ' parado' : ' parados')];
        if (c.stale) parts.push(c.stale + ' sem sinal');
        el.innerHTML = '<b>' + parts.join(', ') + '</b><small>Atualizado às ' + fmtClock(S.lastOk) + '</small>';
      }
    }
    scheduleFit();
  }

  function noticeHtml(title, text, err) {
    return '<p class="notice' + (err ? ' err' : '') + '"><b>' + esc(title) + '</b>' + esc(text) + '</p>';
  }

  function legendHtml() {
    return '<ul class="legend">' +
      '<li>' + busSvg('moving', 45, 'glyph is-moving') + '<span>Em movimento. A seta aponta para onde o carro está indo.</span></li>' +
      '<li>' + busSvg('stopped', 0, 'glyph is-stopped') + '<span>Parado.</span></li>' +
      '<li>' + busSvg('stale', 0, 'glyph is-stale') + '<span>Sem sinal há mais de ' + Math.round(CONFIG.staleSec / 60) + ' minutos.</span></li></ul>';
  }

  function renderEmpty() {
    els.panelEmpty.innerHTML =
      '<h2>Onde está o seu ônibus?</h2>' +
      '<p>Busque pelo número da linha. O mapa mostra cada carro em tempo real, e você vê quanto tempo a viagem costuma levar em cada horário.</p>' +
      legendHtml() +
      '<p class="credits">Posições: feed GTFS-Realtime da SMTR, Prefeitura da Cidade do Rio de Janeiro. Atualizadas a cada ' + Math.round(CONFIG.refreshMs / 1000) + ' segundos enquanto uma linha está aberta.</p>';
  }

  function renderNow() {
    if (!S.linha) return;
    var out = [];
    var total = S.feed ? S.feed.vehicles.length : 0;
    if (S.error) {
      var info = errorInfo(S.error);
      out.push(noticeHtml(info.title, info.text, true));
    }
    var km = S.trechos.slice(0, 2).filter(function (t) { return t.extensao_m; }).map(function (t) {
      return fmtKm(t.extensao_m) + (t.destino ? ' até ' + esc(t.destino) : '');
    });
    if (km.length) out.push('<p class="fine">Trajeto de ' + km.join(' e ') + '.</p>');
    if (S.feed && !S.vehicles.length) {
      out.push(noticeHtml('Nenhum carro da linha ' + S.linha + ' no feed agora',
        total ? 'A linha pode estar fora de operação neste horário. O feed traz ' + total.toLocaleString('pt-BR') + ' veículos no total.' : 'O feed está vazio no momento.'));
    } else if (S.vehicles.length) {
      var order = { moving: 0, stopped: 1, stale: 2 };
      var list = visibleVehicles().slice().sort(function (a, b) {
        return order[vehStatus(a)] - order[vehStatus(b)] || String(a.id).localeCompare(String(b.id), 'pt-BR', { numeric: true });
      });
      out.push('<ul class="veh-list">' + list.map(function (v) {
        var st = vehStatus(v), age = vehAge(v), dest = destinoDe(v);
        var meta = st === 'stale' ? 'sem sinal' : (v.speedKmh == null ? '' : Math.round(v.speedKmh) + ' km/h');
        return '<li><button class="veh" type="button" data-id="' + esc(v.id || v.tripId) + '">' +
          busSvg(st, v.bearing, 'glyph is-' + st + ' dir-' + dirIdx(v)) +
          '<span class="veh-main"><b>' + esc(v.id) + '</b><span>' + (dest ? 'Sentido ' + esc(dest) : 'Sentido não informado') + '</span></span>' +
          '<span class="veh-meta">' + esc(meta) + (age != null ? '<small>há ' + fmtAge(age) + '</small>' : '') + '</span></button></li>';
      }).join('') + '</ul>');
      out.push(legendHtml());
    } else if (!S.error) {
      out.push('<p class="fine">Carregando posições…</p>');
    }

    if (S.feed) {
      var samples = GTFS.sampleRouteIds(S.feed.vehicles, 12);
      out.push('<details class="diag"' + (S.feed && !S.vehicles.length && total ? ' open' : '') + '><summary>Diagnóstico do feed</summary>' +
        '<p>Veículos no feed: <code>' + total + '</code>. Da linha ' + esc(S.linha) + ': <code>' + S.vehicles.length + '</code>.<br>' +
        (S.feed.timestamp ? 'Hora do feed: <code>' + fmtClock(S.feed.timestamp * 1000) + '</code>.<br>' : '') +
        'Exemplos de route_id: <code>' + (samples.length ? esc(samples.join(', ')) : 'nenhum') + '</code></p>' +
        (!S.vehicles.length && total ? '<p>Se a linha deveria aparecer, o route_id pode usar outro padrão de nome. Veja a seção "route_id" do README.</p>' : '') +
        '<p>Endereço: <code>' + esc(feedUrlFor(S.kind)) + '</code></p></details>');
    }
    out.push('<p class="credits">Posições: SMTR, Prefeitura da Cidade do Rio de Janeiro. Mapa: &copy; OpenStreetMap.</p>');
    els.panelNow.innerHTML = out.join('');
  }

  /* --------------------------------------------------- aba "Tempo de viagem" */
  function chartSvg(horas, dir, topMin, step) {
    var W = 360, H = 200, ml = 42, mr = 6, mt = 8, mb = 22;
    var iw = W - ml - mr, ih = H - mt - mb, cw = iw / 24, bw = cw * 0.64;
    function y(min) { return mt + ih * (1 - min / topMin); }
    var s = '<svg class="chart dir-' + dir + '" viewBox="0 0 ' + W + ' ' + H + '" role="group" aria-label="Tempo de viagem por hora de partida">';
    for (var m = 0; m <= topMin + 0.01; m += step) {
      s += '<line class="grid" x1="' + ml + '" x2="' + (W - mr) + '" y1="' + y(m).toFixed(1) + '" y2="' + y(m).toFixed(1) + '"/>' +
        '<text x="' + (ml - 6) + '" y="' + (y(m) + 3.5).toFixed(1) + '" text-anchor="end">' + fmtTick(m) + (m === topMin && m < 60 ? ' min' : '') + '</text>';
    }
    for (var i = 0; i < 24; i++) {
      var b = horas && horas[i], x = ml + i * cw;
      var label = i + 'h às ' + (i + 1) + 'h: ' + (b ? 'entre ' + fmtDur(b[0]) + ' e ' + fmtDur(b[1]) : 'sem viagens');
      s += '<g class="col' + (i === S.hora ? ' sel' : '') + '" data-h="' + i + '" tabindex="0" role="button" aria-label="' + esc(label) + '">' +
        '<rect class="hit" x="' + x.toFixed(1) + '" y="' + mt + '" width="' + cw.toFixed(1) + '" height="' + ih + '"/>';
      if (b) {
        var yt = y(b[1]), yb = y(b[0]), h = Math.max(3, yb - yt);
        s += '<rect class="bar" x="' + (x + (cw - bw) / 2).toFixed(1) + '" y="' + yt.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="2"/>';
      }
      s += '</g>';
      if (i % 3 === 0) s += '<text x="' + (x + cw / 2).toFixed(1) + '" y="' + (H - 6) + '" text-anchor="middle">' + i + 'h</text>';
    }
    return s + '</svg>';
  }

  function readoutHtml(horas, h) {
    var b = horas && horas[h];
    var faixa = h + 'h às ' + (h + 1) + 'h' + (h === currentHour() ? ', horário atual' : '');
    if (!b) return 'Sem viagens nesse horário<small>' + faixa + '</small>';
    var a = fmtDur(b[0]), z = fmtDur(b[1]);
      return (a === z ? 'Cerca de ' + a : 'Entre ' + a + ' e ' + z) +
      '<small>' + faixa + '. ' + b[2].toLocaleString('pt-BR') + ' viagens.</small>';
  }

  function renderTrip() {
    var root = els.panelTrip;
    if (!S.linha) { root.innerHTML = ''; return; }
    if (!S.viagens) {
      root.innerHTML = noticeHtml('Histórico indisponível', 'O arquivo viagens.json não foi carregado. Gere-o com preprocessar.py e publique junto com o site.');
      return;
    }
    var dados = S.viagens.linhas[S.linha];
    if (!dados) {
      root.innerHTML = noticeHtml('Sem histórico para a linha ' + S.linha, 'Não há viagens dessa linha no período coberto pelo histórico.');
      return;
    }
    var tipos = Object.keys(dados);
    if (tipos.indexOf(S.tipoDia) < 0) S.tipoDia = pickTipoDia(tipos);
    if (S.hora == null) S.hora = currentHour();
    var dd = dados[S.tipoDia] || {}, keys = ['I', 'V'];

    var max = 0;
    keys.forEach(function (k) { (dd[k] || []).forEach(function (b) { if (b && b[1] > max) max = b[1]; }); });
    var maxMin = max, steps = [5, 10, 15, 20, 30, 60, 120, 240];
    var step = steps.filter(function (s) { return maxMin / s <= 5; })[0] || 240;
    var topMin = Math.max(step, Math.ceil(maxMin / step) * step);

    var horas = dd[keys[S.sentido]] || [];
    root.innerHTML =
      '<h2>Quanto tempo leva</h2>' +
      '<div class="seg" role="group" aria-label="Tipo de dia">' + tipos.map(function (t) {
        return '<button type="button" data-tipo="' + esc(t) + '" aria-pressed="' + (t === S.tipoDia) + '"><span>' + esc(t) + '</span></button>';
      }).join('') + '</div>' +
      '<div class="seg" role="group" aria-label="Sentido">' + S.trechos.slice(0, 2).map(function (t, i) {
        return '<button type="button" class="dir-' + i + '" data-sent="' + i + '" aria-pressed="' + (i === S.sentido) + '"><i class="dot"></i><span>' + esc(t.destino || ('Sentido ' + (i + 1))) + '</span></button>';
      }).join('') + '</div>' +
      chartSvg(horas, S.sentido, topMin, step) +
      '<p class="readout" id="readout" aria-live="polite">' + readoutHtml(horas, S.hora) + '</p>';
  }

  function selectHour(h) {
    S.hora = h;
    var cols = els.panelTrip.querySelectorAll('.col');
    Array.prototype.forEach.call(cols, function (c) { c.classList.toggle('sel', parseInt(c.dataset.h, 10) === h); });
    var dd = (S.viagens.linhas[S.linha] || {})[S.tipoDia] || {};
    $('readout').innerHTML = readoutHtml(dd[['I', 'V'][S.sentido]], h);
  }

  /* -------------------------------------------------------------------- abas */
  function setTab(name, quiet) {
    if (name === 'eta' && !etaDisponivel()) name = 'now';
    S.tab = name;
    var now = name === 'now', trip = name === 'trip', eta = name === 'eta';
    els.tabNow.setAttribute('aria-selected', now);
    // els.tabTrip.setAttribute('aria-selected', trip);
    if (els.tabTrip) els.tabTrip.setAttribute('aria-selected', String(tab === 'trip'));
    if (els.tabEta) els.tabEta.setAttribute('aria-selected', eta);
    els.panelNow.hidden = !(S.linha && now);
    els.panelTrip.hidden = !(S.linha && trip);
    if (els.panelEta) els.panelEta.hidden = !(S.linha && eta);
    els.panelEmpty.hidden = !!S.linha;
    els.tabs.hidden = !S.linha;
    if (!eta) etaArm(null);
    if (eta) renderEta();
    etaSyncPins();
    if (!quiet && S.linha && !desktopMQ.matches) setSnap(trip ? 'full' : 'half', true);
    els.body.scrollTop = 0;
    scheduleFit();
  }

  function renderAll() {
    renderSign();
    renderChips();
    renderStatus();
    renderEmpty();
    renderNow();
    renderTrip();
    setTab(S.tab, true);
  }

  /* -------------------------------------------------------------- feed ao vivo */
  function classify(err) {
    if (err && err.kind) return err;
    if (err && err.name === 'AbortError') return { kind: 'timeout', message: String(err) };
    return { kind: 'net', message: String(err) };
  }

  function matchLine() {
    var byId = new Map();
    GTFS.filterLine(S.feed.vehicles, S.linha).forEach(function (v) {
      var k = v.id || v.tripId, o = byId.get(k);
      if (!o || (v.timestamp || 0) > (o.timestamp || 0)) byId.set(k, v);
    });
    return Array.from(byId.values());
  }

  function applyFeed() {
    if (!S.feed || !S.linha) return;
    S.vehicles = matchLine();
    assignDirections(S.vehicles);
    etaAtualizar();
    syncMarkers();
    renderChips();
    renderStatus();
    renderNow();
  }

  function schedule() {
    clearTimeout(S.timer);
    els.progress.classList.remove('run');
    if (!S.linha || document.hidden) return;
    els.progress.style.setProperty('--refresh', CONFIG.refreshMs + 'ms');
    void els.progress.offsetWidth;
    els.progress.classList.add('run');
    S.timer = setTimeout(refresh, CONFIG.refreshMs);
  }

  // function refresh() {
  //   if (S.fetching || !S.linha) return;
  //   S.fetching = true;
  //   clearTimeout(S.timer);
  //   var ctrl = new AbortController();
  //   var to = setTimeout(function () { ctrl.abort(); }, CONFIG.fetchTimeoutMs);
  //   fetch(CONFIG.feedUrl, { cache: 'no-store', signal: ctrl.signal })
  //     .then(function (r) {
  //       if (!r.ok) { var e = new Error('HTTP ' + r.status); e.kind = 'http'; e.status = r.status; throw e; }
  //       return r.arrayBuffer();
  //     })
  //     .then(function (buf) {
  //       try { S.feed = GTFS.decodeFeed(buf); }
  //       catch (err) { var e = new Error(String(err && err.message || err)); e.kind = 'decode'; throw e; }
  //       S.lastOk = Date.now();
  //       S.error = null;
  //       applyFeed();
  //     })
  //     .catch(function (err) {
  //       S.error = classify(err);
  //       renderStatus();
  //       renderNow();
  //     })
  //     .then(function () {
  //       clearTimeout(to);
  //       S.fetching = false;
  //       schedule();
  //     });
  // }

  function feedUrlFor(kind) { return kind === 'brt' ? CONFIG.feedBrtUrl : CONFIG.feedUrl; }

  function refresh() {
    if (S.fetching || !S.linha) return;
    S.fetching = true;
    clearTimeout(S.timer);
    var kind = S.kind;
    var ctrl = new AbortController();
    var to = setTimeout(function () { ctrl.abort(); }, CONFIG.fetchTimeoutMs);
    fetch(feedUrlFor(kind), { cache: 'no-store', signal: ctrl.signal })
      .then(function (r) {
        if (!r.ok) { var e = new Error('HTTP ' + r.status); e.kind = 'http'; e.status = r.status; throw e; }
        return r.arrayBuffer();
      })
      .then(function (buf) {
        var feed;
        try { feed = GTFS.decodeFeed(buf); }
        catch (err) { var e = new Error(String(err && err.message || err)); e.kind = 'decode'; throw e; }
        if (kind !== S.kind) return; // a linha escolhida mudou de tipo durante a consulta
        S.feed = feed;
        S.lastOk = Date.now();
        S.error = null;
        applyFeed();
      })
      .catch(function (err) {
        if (kind !== S.kind) return;
        S.error = classify(err);
        renderStatus();
        renderNow();
      })
      .then(function () {
        clearTimeout(to);
        S.fetching = false;
        if (kind !== S.kind) refresh(); else schedule();
      });
  }

  /* ------------------------------------------------- estimativa de tempo (eta.js) */
  // Usa eta/indice.json e eta/<linha>.json (gerados por exportar_eta.py) e o módulo eta.js.
  // Sem eles, ou se a linha não tiver estimativa, a aba "Chegada" não aparece e o resto do app
  // funciona como antes. Todas as distâncias são em metros ao longo do trajeto do sentido.
  var E = {
    ind: null, doc: null, ok: false, keys: {}, geo: {}, sentido: 0, modo: 'chegada',
    alvo: { chegada: null, a: null, b: null }, armed: null, pins: {}
  };
  var ETA_MAX_D = 100;     // m: mais longe que isso do traçado, o ponto não é projetado
  var ETA_PASSOU = 30;     // m: o ônibus que passou do ponto por mais que isso sai da lista
  var ETA_PIN = { chegada: 'P', a: 'A', b: 'B' };

  function etaDisponivel() { return !!(window.ETA && E.ok && E.doc && E.ind); }

  function etaReset() {
    E.doc = null; E.ok = false; E.keys = {}; E.geo = {}; E.sentido = 0; E.armed = null;
    E.alvo = { chegada: null, a: null, b: null };
    etaArm(null);
    etaSyncPins();
    if (els.tabEta) els.tabEta.hidden = true;
    if (els.panelEta) els.panelEta.innerHTML = '';
  }

  function etaLoad(key) {
    etaReset();
    if (!window.ETA || !els.tabEta) return;
    Promise.all([ETA.indice(), ETA.linha(key)]).then(function (res) {
      if (S.linha !== key) return;                       // a pessoa já trocou de linha
      E.ind = res[0]; E.doc = res[1];
      S.trechos.slice(0, 2).forEach(function (t, i) {
        var s = E.doc.sentidos[String(t.direcao)];
        // só usa o sentido se o traçado do site tem o mesmo comprimento do traçado do exportar_eta.py
        if (s && etaGeo(i) && Math.abs(s.extensao_m - (t.extensao_m || s.extensao_m)) <= 0.03 * s.extensao_m) E.keys[i] = String(t.direcao);
      });
      E.ok = Object.keys(E.keys).length > 0;
      if (!E.ok) return;
      E.sentido = E.keys[0] != null ? 0 : parseInt(Object.keys(E.keys)[0], 10);
      els.tabEta.hidden = false;
      renderEta();
    }).catch(function () { /* sem estimativa para esta linha, ou arquivos não publicados */ });
  }

  /* --- geometria: projeção do ponto no trajeto, na mesma medida (m) do exportar_eta.py --- */
  function etaGeo(i) {
    var t = S.trechos[i];
    if (!t) return null;
    var c = E.geo[i];
    if (c && c.t === t) return c;
    var P = [], k;
    (t.linhas || []).forEach(function (l) { l.forEach(function (p) { P.push(p); }); });
    if (P.length < 2) return null;
    var lat0 = 0;
    for (k = 0; k < P.length; k++) lat0 += P[k][1];
    lat0 /= P.length;
    var kx = Math.cos(lat0 * Math.PI / 180) * 111320, ky = 110540, X = [], Y = [], cum = [0];
    for (k = 0; k < P.length; k++) {
      X.push(P[k][0] * kx); Y.push(P[k][1] * ky);
      if (k) cum.push(cum[k - 1] + Math.hypot(X[k] - X[k - 1], Y[k] - Y[k - 1]));
    }
    var total = cum[P.length - 1];
    // o traçado do site é simplificado (0,2 a 0,5% mais curto): ajusta ao comprimento oficial
    var f = t.extensao_m && total > 0 && Math.abs(t.extensao_m / total - 1) < 0.1 ? t.extensao_m / total : 1;
    var circ = total > 2000 && Math.hypot(X[0] - X[P.length - 1], Y[0] - Y[P.length - 1]) < 200;
    return (E.geo[i] = { t: t, X: X, Y: Y, cum: cum, kx: kx, ky: ky, f: f, len: total * f, circ: circ });
  }

  // { s: metros desde o início, d: distância ao traçado (m), x: lon, y: lat do ponto no traçado }
  function etaProject(lat, lon, bearing, moving, g) {
    var x = lon * g.kx, y = lat * g.ky, best = null, aligned = null;
    for (var k = 0; k + 1 < g.X.length; k++) {
      var dx = g.X[k + 1] - g.X[k], dy = g.Y[k + 1] - g.Y[k], l2 = dx * dx + dy * dy;
      if (l2 === 0) continue;
      var t = clamp(((x - g.X[k]) * dx + (y - g.Y[k]) * dy) / l2, 0, 1);
      var px = g.X[k] + t * dx, py = g.Y[k] + t * dy, d = Math.hypot(px - x, py - y);
      var c = { d: d, s: (g.cum[k] + t * Math.sqrt(l2)) * g.f, x: px / g.kx, y: py / g.ky };
      if (!best || d < best.d) best = c;
      if (moving && bearing != null) {                 // em trechos que se sobrepõem, prefere o rumo certo
        var brg = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
        if (angDiff(brg, bearing) <= 90 && (!aligned || d < aligned.d)) aligned = c;
      }
    }
    return aligned && best && aligned.d <= Math.max(best.d + 25, 50) ? aligned : best;
  }

  function etaPointAt(s, g) {
    var q = clamp(s, 0, g.len) / g.f, lo = 0, hi = g.cum.length - 1;
    while (hi - lo > 1) { var m = (lo + hi) >> 1; if (g.cum[m] <= q) lo = m; else hi = m; }
    var seg = g.cum[hi] - g.cum[lo], u = seg > 0 ? (q - g.cum[lo]) / seg : 0;
    return { lat: (g.Y[lo] + u * (g.Y[hi] - g.Y[lo])) / g.ky, lon: (g.X[lo] + u * (g.X[hi] - g.X[lo])) / g.kx };
  }

  /* --- cálculo --- */
  function etaCtx() { return ETA.contexto(new Date(), E.ind.feriados || []); }
  function etaCond(ctx) {
    return (E.ind.tipos_dia[ctx.tipo] || ctx.tipo) + ', ' + String(E.ind.faixas[ctx.faixa]).replace('-', ' às ');
  }
  function etaMin(sec) {
    if (sec == null) return '';
    if (sec < 60) return 'menos de 1 min';
    var m = Math.round(sec / 60);
    return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + pad2(m % 60) + ' min';
  }
  function etaFaixaTxt(r) {                              // "entre 9 e 16 min"
    if (!r.p10_s || !r.p90_s) return '';
    var a = Math.max(1, Math.round(r.p10_s / 60)), b = Math.max(a, Math.round(r.p90_s / 60));
    if (b < 60) return 'entre ' + a + ' e ' + b + ' min';
    return 'entre ' + etaMin(r.p10_s) + ' e ' + etaMin(r.p90_s);
  }

  // tempo do ônibus v (no sentido i) até a posição sB; null se longe do trajeto; {passou:true} se já passou
  function etaPara(v, i, sB) {
    var g = etaGeo(i), doc = E.doc, key = E.keys[i];
    var p = etaProject(v.lat, v.lon, v.bearing, (v.speedKmh || 0) >= GEO.minSpeed, g);
    if (!p || p.d > ETA_MAX_D) return null;
    var ctx = etaCtx(), r;
    if (p.s < sB - ETA_PASSOU) {
      r = ETA.tempoEntre(doc, key, p.s, sB, ctx);
      r.falta_m = sB - p.s;
      return r;
    }
    if (!g.circ) return { passou: true };
    var ext = doc.sentidos[key].extensao_m;              // circular: segue até o terminal e dá a volta
    var a = ext - p.s > 1 ? ETA.tempoEntre(doc, key, p.s, ext, ctx) : { eta_s: 0, trechos_sem_dado: 0, n_min: 1e9 };
    var b = sB > 1 ? ETA.tempoEntre(doc, key, 0, sB, ctx) : { eta_s: 0, trechos_sem_dado: 0, n_min: 1e9 };
    var eta = a.eta_s + b.eta_s, falta = (ext - p.s) + sB, inc = ETA.intervalo(doc, eta, falta);
    return { eta_s: eta, p10_s: inc.p10_s, p90_s: inc.p90_s, falta_m: falta, volta: true,
             trechos_sem_dado: a.trechos_sem_dado + b.trechos_sem_dado, n_min: Math.min(a.n_min, b.n_min) };
  }

  function etaLista() {
    var al = E.alvo.chegada, out = { itens: [], passaram: 0, semSinal: 0, fora: 0 };
    S.vehicles.forEach(function (v) { v._etaTxt = null; });
    if (!al || !etaDisponivel() || S.tab !== 'eta' || E.modo !== 'chegada') return out;
    S.vehicles.forEach(function (v) {
      if (v.dir !== E.sentido) return;
      if (vehStatus(v) === 'stale') { out.semSinal++; return; }
      var r = etaPara(v, E.sentido, al.s);
      if (!r) { out.fora++; return; }
      if (r.passou) { out.passaram++; return; }
      var f = etaFaixaTxt(r);
      v._etaTxt = 'Chega ao seu ponto em ' + etaMin(r.eta_s) + (f ? ' (' + f + ')' : '');
      out.itens.push({ v: v, r: r });
    });
    out.itens.sort(function (a, b) { return a.r.eta_s - b.r.eta_s; });
    return out;
  }

  /* --- interface --- */
  function etaKm(m) { return (m / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 }); }

  function etaPontoHtml(chave, rotulo) {
    var p = E.alvo[chave], armed = E.armed === chave, ext = E.doc.sentidos[E.keys[E.sentido]].extensao_m;
    var head = '<div class="eta-point-h"><span>' + rotulo + '</span>' + (p ? '<b>km ' + etaKm(p.s) + '</b>' : '') + '</div>';
    if (!p) {
      return '<div class="eta-point">' + head + '<p class="fine">Toque no mapa, sobre o trajeto.</p>' +
        '<button type="button" class="eta-btn primary" data-marcar="' + chave + '" aria-pressed="' + armed + '">' +
        (armed ? 'Toque no trajeto, no mapa…' : 'Marcar no mapa') + '</button></div>';
    }
    return '<div class="eta-point">' + head +
      '<input class="eta-range" type="range" min="0" max="' + Math.round(ext) + '" step="50" value="' + Math.round(p.s) +
      '" data-ponto="' + chave + '" aria-label="' + esc(rotulo) + ': posição no trajeto, em metros">' +
      '<div class="eta-actions"><button type="button" class="eta-btn" data-marcar="' + chave + '" aria-pressed="' + armed + '">' +
      (armed ? 'Toque no mapa…' : 'Mudar no mapa') + '</button>' +
      '<button type="button" class="eta-btn" data-limpar="' + chave + '">Remover</button></div></div>';
  }

  //Função mantida para preservar histórico de funcionalidades, no entanto foi retirada dos pontos onde era chamada
  function etaAvisoDados(n_min, semDado) {
    if (semDado > 0) return '<p class="fine">Parte desse trecho quase não tem histórico neste horário; a estimativa é menos segura.</p>';
    if (n_min < 30) return '<p class="fine">Poucas observações neste horário; a estimativa é menos segura.</p>';
    return '';
  }

  function etaResultadoHtml() {
    var ctx = etaCtx(), key = E.keys[E.sentido];
    if (E.modo === 'chegada') {
      if (!E.alvo.chegada) return '<p class="fine">Marque o ponto onde você vai esperar o ônibus e veja quanto falta para cada carro chegar.</p>';
      var l = etaLista(), html = '';
      if (l.itens.length) {
        html += '<ul class="veh-list">' + l.itens.map(function (it) {
          var f = etaFaixaTxt(it.r).replace('entre ', '').replace(' e ', ' a ');
          return '<li><button class="veh" type="button" data-id="' + esc(it.v.id || it.v.tripId) + '">' +
            busSvg(vehStatus(it.v), it.v.bearing, 'glyph is-' + vehStatus(it.v) + ' dir-' + dirIdx(it.v)) +
            '<span class="veh-main"><b>' + esc(it.v.id) + '</b><span>a ' + etaKm(it.r.falta_m) + ' km do ponto' + (it.r.volta ? ' (dá a volta)' : '') + '</span></span>' +
            '<span class="veh-meta">' + etaMin(it.r.eta_s) + (f ? '<small>' + f + '</small>' : '') + '</span></button></li>';
        }).join('') + '</ul>';
        var pior = l.itens.reduce(function (a, it) { return { n: Math.min(a.n, it.r.n_min), s: a.s + it.r.trechos_sem_dado }; }, { n: 1e9, s: 0 });
        //html += etaAvisoDados(pior.n, pior.s);
      } else if (S.feed && !S.vehicles.length) {
        html += '<p class="fine">Nenhum carro da linha no feed agora.</p>';
      } else if (S.feed) {
        html += '<p class="fine">Nenhum ônibus a caminho desse ponto agora.</p>';
      } else {
        html += '<p class="fine">Carregando posições…</p>';
      }
      var notas = [];
      if (l.passaram) notas.push(l.passaram + (l.passaram === 1 ? ' ônibus já passou' : ' ônibus já passaram') + ' por esse ponto');
      if (l.semSinal) notas.push(l.semSinal + ' sem sinal');
      if (notas.length) html += '<p class="fine">' + notas.join('; ') + '.</p>';
      return html;
    }
    var a = E.alvo.a, b = E.alvo.b;
    if (!a || !b) return '<p class="fine">Marque a partida (A) e a chegada (B). Mostramos o tempo que o ônibus costuma levar entre os dois.</p>';
    var lo = Math.min(a.s, b.s), hi = Math.max(a.s, b.s);
    if (hi - lo < 100) return '<p class="fine">Os pontos estão muito próximos. Afaste um do outro.</p>';
    var r = ETA.tempoEntre(E.doc, key, lo, hi, ctx), f = etaFaixaTxt(r);
    var tempos = [0, 1, 2, 3, 4].map(function (k) { return ETA.tempoEntre(E.doc, key, lo, hi, { tipo: ctx.tipo, faixa: k }).eta_s; });
    var max = Math.max.apply(null, tempos);
    return '<div class="eta-card"><div class="eta-big">' + etaMin(r.eta_s) + '</div>' +
      (f ? '<p>Em 8 de cada 10 viagens, leva ' + f + '.</p>' : '') +
      '<p class="fine">' + etaKm(hi - lo) + ' km, ' + esc(etaCond(ctx)) + '.</p>' + '</div>' +
      '<h3 class="eta-h3">Por horário (' + esc(E.ind.tipos_dia[ctx.tipo] || ctx.tipo) + ')</h3><ul class="eta-faixas">' +
      tempos.map(function (t, k) {
        return '<li' + (k === ctx.faixa ? ' class="now"' : '') + '><span>' + esc(String(E.ind.faixas[k]).replace('-', ' às ')) + '</span>' +
          '<span class="bar"><i style="width:' + Math.max(4, Math.round(100 * t / max)) + '%"></i></span><span>' + etaMin(t) + '</span></li>';
      }).join('') + '</ul>';
  }

  function etaNotaHtml() {
    var t = E.ind.treino || {};
    return '<p class="fine eta-nota">Estimativa pelo histórico de ' + esc(fmtDate(t.de)) + ' a ' + esc(fmtDate(t.ate)) +
      ', sem o trânsito de agora. O intervalo mostra o que costuma acontecer, não uma garantia.</p>';
  }

  function renderEta() {
    if (!els.panelEta) return;
    if (!etaDisponivel()) { els.panelEta.innerHTML = ''; return; }
    var ks = Object.keys(E.keys), out = ['<h2>Tempo no trajeto</h2>'];
    out.push('<div class="seg" role="group" aria-label="O que calcular">' +
      [['chegada', 'Chegada do ônibus'], ['entre', 'Tempo entre pontos']].map(function (m) {
        return '<button type="button" data-modo="' + m[0] + '" aria-pressed="' + (E.modo === m[0]) + '"><span>' + m[1] + '</span></button>';
      }).join('') + '</div>');
    if (ks.length > 1) {
      out.push('<div class="seg" role="group" aria-label="Sentido">' + ks.map(function (k) {
        var t = S.trechos[k];
        return '<button type="button" class="dir-' + k + '" data-sent="' + k + '" aria-pressed="' + (parseInt(k, 10) === E.sentido) + '"><i class="dot"></i><span>' + esc(t.destino || ('Sentido ' + (+k + 1))) + '</span></button>';
      }).join('') + '</div>');
    }
    var pontos = E.modo === 'chegada' ? etaPontoHtml('chegada', 'Seu ponto') : etaPontoHtml('a', 'Partida (A)') + etaPontoHtml('b', 'Chegada (B)');
    var res = '<div id="eta-resultado">' + etaResultadoHtml() + '</div>';
    out.push(E.modo === 'chegada' ? pontos + res : res + pontos);   // no modo "entre", o número fica acima das barras que o mudam
    out.push(etaNotaHtml());
    els.panelEta.innerHTML = out.join('');
    etaSyncPins();
  }

  // atualização leve (barra de posição e novo feed): só o resultado, sem refazer os controles
  function etaAtualizar() {
    if (!etaDisponivel()) return;
    var box = $('eta-resultado');
    if (S.tab === 'eta' && box) box.innerHTML = etaResultadoHtml(); else etaLista();
    if (S.tab === 'eta') S.vehicles.forEach(function (v) { var m = markers.get(v.id || v.tripId); if (m && m.isPopupOpen()) m.getPopup().setContent(popupHtml(v)); });
  }

  /* --- mapa: marcar pontos --- */
  function etaArm(chave) {
    E.armed = chave;
    map.getContainer().classList.toggle('eta-armed', !!chave);
  }

  function etaSetPoint(chave, latlng) {
    var g = etaGeo(E.sentido), mpp = 156543 * Math.cos(latlng.lat * Math.PI / 180) / Math.pow(2, map.getZoom());
    var p = g && etaProject(latlng.lat, latlng.lng, null, false, g);
    if (!p || p.d > Math.max(30 * mpp, 40)) {
      toast('Toque mais perto do trajeto, ou use a barra de posição.');
      etaSyncPins();
      return;
    }
    E.alvo[chave] = { s: p.s, lat: p.y, lon: p.x };
    etaArm(null);
    renderEta();
    if (!desktopMQ.matches) {                          // no celular, devolve o painel e leva o resultado à vista
      if (S.snap === 'peek') setSnap('half', true);
      setTimeout(function () {
        var box = $('eta-resultado');
        if (box && S.tab === 'eta') els.body.scrollTop += box.getBoundingClientRect().top - els.body.getBoundingClientRect().top - 8;
      }, 380);
    }
  }

  function etaSyncPins() {
    var ver = etaDisponivel() && S.tab === 'eta', quais = E.modo === 'chegada' ? ['chegada'] : ['a', 'b'];
    ['chegada', 'a', 'b'].forEach(function (k) {
      var p = E.alvo[k], m = E.pins[k];
      if (!(ver && p && quais.indexOf(k) >= 0)) { if (m) { map.removeLayer(m); delete E.pins[k]; } return; }
      if (m) { m.setLatLng([p.lat, p.lon]); return; }
      m = L.marker([p.lat, p.lon], {
        draggable: true, keyboard: false, zIndexOffset: 1000, title: 'Arraste ao longo do trajeto',
        icon: L.divIcon({ className: 'eta-pin eta-pin-' + k, html: '<span>' + ETA_PIN[k] + '</span>', iconSize: [30, 30], iconAnchor: [15, 15] })
      });
      m.on('dragend', function () { etaSetPoint(k, m.getLatLng()); });
      m.addTo(map);
      E.pins[k] = m;
    });
  }

  function etaTrocarSentido(novo) {
    E.sentido = novo;
    var g = etaGeo(novo), perdeu = false;
    ['chegada', 'a', 'b'].forEach(function (k) {       // mantém cada ponto no mesmo lugar do mapa
      var p = E.alvo[k];
      if (!p) return;
      var q = etaProject(p.lat, p.lon, null, false, g);
      if (q && q.d <= 150) E.alvo[k] = { s: q.s, lat: q.y, lon: q.x }; else { E.alvo[k] = null; perdeu = true; }
    });
    if (perdeu) toast('Um ponto ficou fora do trajeto deste sentido e foi removido.');
    etaArm(null);
    renderEta();
  }

  function initEta() {
    if (!els.panelEta) return;
    map.on('click', function (e) { if (E.armed) etaSetPoint(E.armed, e.latlng); });
    els.panelEta.addEventListener('click', function (e) {
      var b;
      if ((b = e.target.closest('[data-modo]'))) { E.modo = b.dataset.modo; etaArm(null); renderEta(); }
      else if ((b = e.target.closest('[data-sent]'))) etaTrocarSentido(parseInt(b.dataset.sent, 10));
      else if ((b = e.target.closest('[data-marcar]'))) {
        etaArm(E.armed === b.dataset.marcar ? null : b.dataset.marcar);
        if (E.armed && !desktopMQ.matches) setSnap('peek', true);   // deixa o mapa à vista
        renderEta();
      }
      else if ((b = e.target.closest('[data-limpar]'))) { E.alvo[b.dataset.limpar] = null; etaArm(null); renderEta(); }
      else if ((b = e.target.closest('.veh'))) focusVehicle(b.dataset.id);
    });
    els.panelEta.addEventListener('input', function (e) {
      var r = e.target.closest('.eta-range');
      if (!r) return;
      var k = r.dataset.ponto, g = etaGeo(E.sentido), s = parseFloat(r.value), q = etaPointAt(s, g);
      E.alvo[k] = { s: s, lat: q.lat, lon: q.lon };
      var h = r.parentNode.querySelector('.eta-point-h b');
      if (h) h.textContent = 'km ' + etaKm(s);
      etaSyncPins();
      etaAtualizar();
    });
  }

  /* ------------------------------------------------------------ escolha da linha */
  function selectLinha(input) {
    var key = S.keyIndex[squash(input)];
    if (!key) { toast('Não encontramos a linha ' + input + '. Confira o número e tente de novo.'); return false; }
    S.linha = key;
    S.trechos = S.itins[key].trechos || [];
    var kind = S.itins[key].brt ? 'brt' : 'onibus';
    if (kind !== S.kind) { S.kind = kind; S.feed = null; S.lastOk = null; }
    S.hidden = { 0: false, 1: false };
    S.vehicles = [];
    S.tipoDia = null; S.hora = null; S.sentido = 0;
    S.error = null;
    S.signIdx = 0;
    etaLoad(key);
    els.q.value = key;
    document.title = 'Linha ' + key + ' - Ônibus do Rio ao vivo';
    try { history.replaceState(null, '', '#' + encodeURIComponent(key)); } catch (e) { /* ignora */ }

    clearMarkers();
    drawRoute();
    renderAll();
    setTab('now', true);
    fitLine();
    if (S.feed) applyFeed();
    if (!S.lastOk || Date.now() - S.lastOk > 5000) refresh(); else schedule();
    return true;
  }

  /* ----------------------------------------------------------------------- busca */
  var sug = { list: [], idx: -1 };

  /* texto sem acento, maiúsculo, só letras e números: "Praça Tiradentes" -> "PRACA TIRADENTES" */
  function norm(s) {
    return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  }

  function matchKeys(q) {
    var Q = squash(q);
    if (!Q) return S.keys.slice(0, 400);
    var starts = [], inc = [], nomes = [];
    var texto = norm(q);
    var palavras = texto.split(' ').filter(Boolean);
    S.keys.forEach(function (k) {
      var K = squash(k);
      if (K.indexOf(Q) === 0) starts.push(k);
      else if (K.indexOf(Q) > 0) inc.push(k);
      else if (texto.length >= 2 && palavras.every(function (p) { return S.nomes[k].indexOf(p) >= 0; })) nomes.push(k);
    });
    return starts.concat(inc, nomes).slice(0, 80);
  }
  function destinosDe(k) {
    return (S.itins[k].trechos || []).map(function (t) { return t.destino; }).filter(Boolean).join(' / ');
  }
  function showSuggest() {
    if (!S.itins) return;
    sug.list = matchKeys(els.q.value);
    sug.idx = -1;
    els.suggest.innerHTML = sug.list.length
      ? sug.list.map(function (k, i) {
          return '<li role="option" id="opt-' + i + '" data-l="' + esc(k) + '"><b>' + esc(k) + '</b><span>' + esc(destinosDe(k)) + '</span></li>';
        }).join('')
      : '<li class="none">Nenhuma linha com esse número ou nome.</li>';
    els.suggest.hidden = false;
    els.q.setAttribute('aria-expanded', 'true');
  }
  function hideSuggest() {
    els.suggest.hidden = true;
    els.q.setAttribute('aria-expanded', 'false');
    els.q.removeAttribute('aria-activedescendant');
  }
  function moveSuggest(d) {
    if (els.suggest.hidden) showSuggest();
    if (!sug.list.length) return;
    sug.idx = (sug.idx + d + sug.list.length) % sug.list.length;
    Array.prototype.forEach.call(els.suggest.children, function (li, i) { li.setAttribute('aria-selected', i === sug.idx); });
    var cur = els.suggest.children[sug.idx];
    els.q.setAttribute('aria-activedescendant', cur.id);
    cur.scrollIntoView({ block: 'nearest' });
  }

  function initSearch() {
    els.q.addEventListener('focus', function () { els.q.select(); showSuggest(); });
    els.q.addEventListener('input', showSuggest);
    els.q.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); moveSuggest(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); moveSuggest(-1); }
      else if (e.key === 'Escape') { hideSuggest(); els.q.blur(); }
    });
    els.form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!S.itins) return;
      var typed = els.q.value.trim();
      var pick = sug.idx >= 0 ? sug.list[sug.idx] : (S.keyIndex[squash(typed)] || (sug.list.length === 1 ? sug.list[0] : null));
      if (!typed && !pick) return;
      if (pick) { hideSuggest(); els.q.blur(); selectLinha(pick); }
      else toast('Não encontramos "' + typed + '". Confira o número ou o nome e tente de novo.');
    });
    // pointerdown (e não click) para o campo não perder o foco antes da escolha
    els.suggest.addEventListener('pointerdown', function (e) {
      var li = e.target.closest('li[data-l]');
      if (!li) return;
      e.preventDefault();
      hideSuggest();
      els.q.blur();
      selectLinha(li.dataset.l);
    });
    document.addEventListener('pointerdown', function (e) {
      if (!e.target.closest('.search-wrap')) hideSuggest();
    });
  }

  /* ---------------------------------------------------------------- eventos */
  // function initEvents() {
  //   els.theme.addEventListener('click', function () { applyTheme(S.theme === 'dark' ? 'light' : 'dark', true); });
  //   els.tabNow.addEventListener('click', function () { setTab('now'); });
  //   els.tabTrip.addEventListener('click', function () { setTab('trip'); });
  //   if (els.tabEta) els.tabEta.addEventListener('click', function () { setTab('eta'); });
  //   initEta();

  function initEvents() {
    els.theme.addEventListener('click', function () { applyTheme(S.theme === 'dark' ? 'light' : 'dark', true); });
    els.tabNow.addEventListener('click', function () { setTab('now'); });
    if (els.tabTrip) els.tabTrip.addEventListener('click', function () { setTab('trip'); });
    if (els.tabEta) els.tabEta.addEventListener('click', function () { setTab('eta'); });
    initEta();


    window.addEventListener('resize', ajustarChips);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(ajustarChips);

    els.routes.addEventListener('click', function (e) {
      var b = e.target.closest('.chip');
      if (!b) return;
      var d = parseInt(b.dataset.dir, 10);
      S.hidden[d] = !S.hidden[d];
      if (S.hidden[0] && S.hidden[1]) S.hidden[1 - d] = false; // sempre sobra um sentido visível
      S.signIdx = 0;
      renderChips();
      paintDest();
      syncRouteVisibility();
      syncMarkers();
      renderStatus();
      renderNow();
    });

    els.status.addEventListener('click', function (e) {
      if (e.target.closest('[data-act="retry"]')) refresh();
    });
    els.panelNow.addEventListener('click', function (e) {
      var b = e.target.closest('.veh');
      if (b) focusVehicle(b.dataset.id);
    });
    els.panelTrip.addEventListener('click', function (e) {
      var col = e.target.closest('.col'), tipo = e.target.closest('[data-tipo]'), sent = e.target.closest('[data-sent]');
      if (col) selectHour(parseInt(col.dataset.h, 10));
      else if (tipo) { S.tipoDia = tipo.dataset.tipo; renderTrip(); }
      else if (sent) { S.sentido = parseInt(sent.dataset.sent, 10); renderTrip(); }
    });
    els.panelTrip.addEventListener('keydown', function (e) {
      var col = e.target.closest('.col');
      if (col && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); selectHour(parseInt(col.dataset.h, 10)); }
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { clearTimeout(S.timer); els.progress.classList.remove('run'); }
      else if (S.linha) {
        if (!S.lastOk || Date.now() - S.lastOk > CONFIG.refreshMs) refresh(); else schedule();
      }
    });
    window.addEventListener('online', function () { if (S.linha) refresh(); });
    window.addEventListener('hashchange', function () {
      var h = decodeURIComponent(location.hash.slice(1));
      if (h && squash(h) !== squash(S.linha || '')) selectLinha(h);
    });
  }

  /* ----------------------------------------------------------------- início */
  function loadJson(url) {
    return fetch(url, { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error(url + ': HTTP ' + r.status);
      return r.json();
    });
  }

  // O app trabalha com tempos em minutos. Se o viagens.json trouxer segundos (valores cerca de
  // 60 vezes maiores), converte uma única vez ao carregar. Sem isso, 75 min aparece como "75 h".
  // Se o arquivo tiver meta.unidade ("s" ou "min"), ela decide; senão, a mediana dos limites
  // superiores decide (em minutos fica perto de 60 a 120; em segundos, acima de 3.000).
  function normalizeViagens(v) {
    if (!v || !v.linhas) return v;
    var q3 = [];
    Object.keys(v.linhas).forEach(function (l) {
      var tipos = v.linhas[l];
      Object.keys(tipos).forEach(function (t) {
        ['I', 'V'].forEach(function (k) {
          (tipos[t][k] || []).forEach(function (b) { if (b && b[1] > 0) q3.push(b[1]); });
        });
      });
    });
    if (!q3.length) return v;
    q3.sort(function (a, b) { return a - b; });
    var unidade = v.meta && v.meta.unidade;
    var emSegundos = unidade ? unidade === 's' : q3[q3.length >> 1] > 360;
    if (!emSegundos) return v;
    Object.keys(v.linhas).forEach(function (l) {
      var tipos = v.linhas[l];
      Object.keys(tipos).forEach(function (t) {
        ['I', 'V'].forEach(function (k) {
          (tipos[t][k] || []).forEach(function (b) { if (b) { b[0] = b[0] / 60; b[1] = b[1] / 60; } });
        });
      });
    });
    return v;
  }

  function fatal(title, text) {
    els.panelEmpty.innerHTML = noticeHtml(title, text, true);
    scheduleFit();
  }

  function init() {
    var saved = document.documentElement.getAttribute('data-theme');
    applyTheme(saved === 'dark' ? 'dark' : 'light', false);
    initSheet();
    initSearch();
    initEvents();
    renderAll();
    setSnap('peek');
    S.signTimer = setInterval(tickSign, 4500);

    try { GTFS.init(); }
    catch (e) { fatal('Não foi possível iniciar o leitor do feed', 'O arquivo protobuf.min.js não foi carregado. Confira se ele foi publicado junto com o site.'); return; }

    Promise.all([loadJson('itinerarios.json'), loadJson('viagens.json').catch(function () { return null; })])
      .then(function (res) {
        S.itins = res[0];
        S.viagens = normalizeViagens(res[1]);
        S.keys = Object.keys(S.itins).sort(function (a, b) { return a.localeCompare(b, 'pt-BR', { numeric: true }); });
        S.keys.forEach(function (k) { S.keyIndex[squash(k)] = k; });
        S.nomes = {};
        S.keys.forEach(function (k) { S.nomes[k] = norm(destinosDe(k)); });
        var h = decodeURIComponent(location.hash.slice(1));
        if (h) selectLinha(h);
      })
      .catch(function (err) {
        fatal('Não foi possível carregar os trajetos',
          'O arquivo itinerarios.json não foi encontrado. Gere-o com preprocessar.py e publique junto com o site. ' +
          'Se você abriu o index.html direto do computador, use um servidor (por exemplo, python -m http.server) ou o GitHub Pages. (' + err.message + ')');
      });
  }

  init();
})();
