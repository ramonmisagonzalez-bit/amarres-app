/* AMARRES · app web v0 (prueba local)
   Todo se guarda en este navegador: el estado en localStorage y las fotos en IndexedDB.
   Sin servidor todavía. */
(function () {
  'use strict';

  // ---------- utilidades ----------
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = () => ymd(new Date());
  const monthOf = (dateStr) => dateStr.slice(0, 7);
  const fmtDate = (s) => { const [y, m, d] = s.split('-'); return `${d}/${m}/${y}`; };
  const fmtTime = (iso) => iso ? new Date(iso).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }) : '';
  const fmtDT = (iso) => iso ? new Date(iso).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  const eur = (n) => (Math.round(n * 100) / 100).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
  const pantalanOf = (berth) => (String(berth).split(/[-\s]/)[0] || '?').toUpperCase();
  const berthNum = (berth) => parseInt(String(berth).replace(/^\D+/, ''), 10) || 0;
  const WEEKDAYS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

  const STATES = {
    observado: 'Observado sin anomalías visibles',
    incidencia: 'Incidencia',
    no_comprobado: 'No comprobado',
    acceso_no_disponible: 'Acceso no disponible',
  };
  const STATE_SHORT = { observado: 'Sin anomalías visibles', incidencia: 'Incidencia', no_comprobado: 'No comprobado', acceso_no_disponible: 'Acceso no disponible' };
  const LEVELS = {
    basica: { label: 'Básica', desc: 'Desde el muelle, sin subir al barco.' },
    completa: { label: 'Completa', desc: 'Subiendo a bordo, solo por fuera: todas las amarras, el costado que no da al muelle y la cubierta. Necesita tu autorización.' },
  };
  const AUTH_TEXT = 'Autorizo al personal del puerto a subir a bordo de mi barco solo para revisar el exterior (amarras, costado exterior y cubierta) en las revisiones programadas. No se entrará al interior ni se tocará ningún equipo. Puedo retirar esta autorización cuando quiera desde la app.';
  const VISIT_STATUS = { pendiente: 'Pendiente', en_curso: 'En curso', hecha: 'Hecha', con_incidencia: 'Con incidencia' };

  const CFG = window.AMARRES_CONFIG || {};
  const CLOUD = !!(CFG.supabaseUrl && CFG.supabaseAnonKey);
  let sb = null;            // cliente Supabase
  let ME = null;            // { user, port_id, role, name }
  let synced = {};          // kind -> { id: json } último estado guardado en la nube
  let syncTimer = null, syncing = false, dirty = false;
  const KINDS = ['boats', 'workers', 'visits', 'incidents', 'quotes', 'prefs', 'boatopts'];
  const token = () => { const a = new Uint8Array(18); crypto.getRandomValues(a); return Array.from(a, (x) => x.toString(16).padStart(2, '0')).join(''); };
  const reportLink = (v) => `${location.origin}${location.pathname}#informe/${v.reportToken}`;
  function setStatus(txt, warn) { const b = $('#banner'); if (!b) return; b.textContent = txt; b.style.background = warn ? '#fbe4e2' : (CLOUD ? '#e3f4ea' : ''); b.style.color = warn ? '#8a1c15' : (CLOUD ? '#155c3b' : ''); }

  function toast(msg, ms = 2600) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms);
  }

  // ---------- fotos en IndexedDB ----------
  const DB_NAME = 'amarres-v0';
  let dbp = null;
  function db() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('photos', { keyPath: 'id' });
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function putPhoto(rec) { const d = await db(); return new Promise((res, rej) => { const tx = d.transaction('photos', 'readwrite'); tx.objectStore('photos').put(rec); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); }
  async function getPhoto(id) { const d = await db(); return new Promise((res, rej) => { const r = d.transaction('photos').objectStore('photos').get(id); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
  async function delPhoto(id) { const d = await db(); return new Promise((res) => { const tx = d.transaction('photos', 'readwrite'); tx.objectStore('photos').delete(id); tx.oncomplete = res; }); }
  async function clearPhotos() { const d = await db(); return new Promise((res) => { const tx = d.transaction('photos', 'readwrite'); tx.objectStore('photos').clear(); tx.oncomplete = res; }); }
  const urlCache = new Map();
  async function photoURL(id) {
    if (urlCache.has(id)) return urlCache.get(id);
    const rec = await getPhoto(id); if (!rec) return '';
    const u = URL.createObjectURL(rec.blob); urlCache.set(id, u); return u;
  }
  // Rellena <img data-photo="id"> tras cada render
  async function hydratePhotos(root = document) {
    for (const img of root.querySelectorAll('img[data-photo]')) {
      if (img.getAttribute('src')) continue;
      img.src = img.dataset.url || await photoURL(img.dataset.photo);
    }
  }
  function compress(file, max = 1400) {
    return new Promise((res, rej) => {
      const img = new Image(); const u = URL.createObjectURL(file);
      img.onload = () => {
        const k = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(u);
        c.toBlob((b) => b ? res(b) : rej(new Error('No se pudo procesar la foto')), 'image/jpeg', 0.72);
      };
      img.onerror = () => { URL.revokeObjectURL(u); rej(new Error('Formato de imagen no válido')); };
      img.src = u;
    });
  }

  // ---------- estado ----------
  const KEY = 'amarres-v0-state';
  let S = null;
  const save = () => {
    localStorage.setItem(CLOUD ? KEY + '-cloud-' + (ME && ME.port_id) : KEY, JSON.stringify(S));
    if (CLOUD && ME && ME.role !== 'propietario') { dirty = true; clearTimeout(syncTimer); syncTimer = setTimeout(syncUp, 700); }
  };
  const ui = JSON.parse(localStorage.getItem('amarres-v0-ui') || '{}');
  const saveUI = () => localStorage.setItem('amarres-v0-ui', JSON.stringify(ui));

  // Puntos de revisión. «muelle» se hace siempre; «abordo» solo en la Completa y con autorización del propietario.
  // Todos los puntos llevan foto obligatoria.
  const DEFAULT_CHECKLIST = {
    muelle: [
      { key: 'general', label: 'Vista general del barco (flotación, escora)' },
      { key: 'amarras', label: 'Amarras y defensas del lado del muelle' },
      { key: 'casco', label: 'Casco visible desde el muelle' },
      { key: 'lona', label: 'Lonas, fundas y escotillas (cierre visible)' },
    ],
    abordo: [
      { key: 'amarras_todas', label: 'Todas las amarras y cornamusas (proa, popa y esprings)' },
      { key: 'costado', label: 'Costado exterior (el que no da al muelle) y sus defensas' },
      { key: 'cubierta', label: 'Cubierta y bañera (agua acumulada, objetos sueltos)' },
    ],
  };
  // Pone al día datos guardados con versiones anteriores de la app
  function normalize(st) {
    st.prefs ||= []; st.boatopts ||= []; st.ratings ||= []; st.signups ||= [];
    const p = st.port || (st.port = {});
    const cl = p.checklist || {};
    if (!cl.muelle) p.checklist = { muelle: (cl.exterior || DEFAULT_CHECKLIST.muelle).map(({ key, label }) => ({ key, label })), abordo: DEFAULT_CHECKLIST.abordo };
    p.prices ||= {};
    if (p.prices.basica == null) p.prices.basica = p.prices.exterior ?? 30;
    if (p.prices.completa == null) p.prices.completa = p.prices.interior ?? 30;
    if (p.prices.temporal == null) p.prices.temporal = 12;
    if (p.prices.vat == null) { p.prices.vat = 21; p.prices.vatIncluded = true; }
    return st;
  }

  function seed() {
    const workers = [{ id: uid(), name: 'Luis (marinería)' }, { id: uid(), name: 'Ana (marinería)' }];
    const names = ['Mar Azul', 'Brisa', 'Nerea', 'Levante', 'Gaviota', 'Ola', 'Siroco', 'Alba', 'Marola', 'Ardora', 'Xeito', 'Lúa', 'Cíes', 'Ons'];
    const berths = ['A-03', 'A-07', 'A-09', 'A-12', 'B-14', 'B-18', 'B-22', 'B-27', 'B-31', 'C-02', 'C-04', 'C-08', 'C-11', 'C-15'];
    const esl = [5.8, 7.2, 8.5, 9.9, 10.4, 11.7, 12.0, 6.5, 13.8, 8.0, 9.2, 14.5, 7.9, 11.0];
    const boats = names.map((n, i) => ({
      id: uid(), name: n, model: '', eslora: esl[i], berth: berths[i],
      owner: `Propietario ${i + 1}`, contact: '', matricula: `7ª-VI-${i + 1}-${10 + i}-25`, active: i < 11,
    }));
    const boatopts = boats.filter((_, i) => i % 3 !== 0).map((b, i) => ({ id: b.id, boatId: b.id, nivel: 'completa',
      auth: i % 4 === 3 ? null : { at: new Date().toISOString(), name: b.owner, email: '', via: 'ejemplo' } }));
    S = {
      version: 1,
      port: {
        name: 'Marina de ejemplo',
        reviewDays: [1, 3, 5],
        prices: { basica: 30, completa: 30, temporal: 12, vatIncluded: true, vat: 21 },
        berthsByPantalan: { A: 14, B: 32, C: 16 },
        checklist: DEFAULT_CHECKLIST,
        hasMap: false,
      },
      workers, boats, boatopts, visits: [], incidents: [], quotes: [], prefs: [], ratings: [], signups: [],
    };
    planMonth(monthOf(today()));
    save();
  }

  function load() {
    try { S = JSON.parse(localStorage.getItem(KEY)); } catch (e) { S = null; }
    if (!S || !S.port) seed();
    normalize(S);
  }

  const boatById = (id) => S.boats.find((b) => b.id === id);
  const workerById = (id) => S.workers.find((w) => w.id === id);
  const visitById = (id) => S.visits.find((v) => v.id === id);

  const optsFor = (boatId) => (S.boatopts || []).find((o) => o.id === boatId);
  const levelOf = (b) => (b && (optsFor(b.id)?.nivel || b.nivel)) || 'basica';
  const authOf = (b) => (b && optsFor(b.id)?.auth) || null;
  const aboard = (b) => levelOf(b) === 'completa' && !!authOf(b);   // se sube a bordo en esta revisión
  function setOpts(boatId, patch) {
    let o = optsFor(boatId);
    if (!o) { o = { id: boatId, boatId, nivel: 'basica', auth: null }; S.boatopts.push(o); }
    Object.assign(o, patch, { updatedAt: new Date().toISOString() });
    return o;
  }
  function levelText(b) {
    const lv = levelOf(b);
    if (lv === 'basica') return 'Básica · desde el muelle';
    return authOf(b) ? 'Completa · a bordo (autorizado)' : 'Completa · FALTA autorización: solo desde el muelle';
  }
  function zonesFor(boat) {
    const cl = S.port.checklist;
    const pts = cl.muelle.map((p) => ({ ...p, zone: 'muelle' }));
    if (aboard(boat)) cl.abordo.forEach((p) => pts.push({ ...p, zone: 'abordo' }));
    return pts;
  }
  function pointsFor(boat) {
    return zonesFor(boat).map((p) => ({ key: p.key, label: p.label, zone: p.zone, photoRequired: true, state: null, note: '', photos: [] }));
  }
  const ZONE_LABEL = { muelle: 'Desde el muelle', abordo: 'A bordo', exterior: 'Exterior', interior: 'Interior' };
  const normBerth = (x) => { const t = String(x || '').toUpperCase().replace(/\s+/g, '').replace(/[_./]/g, '-'); const m = t.match(/^([A-Z]+)-?0*(\d+)$/); return m ? `${m[1]}-${pad(+m[2])}` : t; };
  const normMat = (x) => String(x || '').toUpperCase().replace(/[\s.\-ªº]/g, '');
  const normName = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
  const mapsLink = (g) => g ? `https://maps.google.com/?q=${g.lat.toFixed(6)},${g.lng.toFixed(6)}` : '';
  const minutesBetween = (a, b) => (a && b) ? Math.max(0, Math.round((new Date(b) - new Date(a)) / 60000)) : null;
  // Ubicación del móvil (para las fotos y el inicio de la revisión)
  let lastGeo = null;
  function getGeo() {
    return new Promise((res) => {
      if (!navigator.geolocation) return res(null);
      let done = false;
      const fin = (g) => { if (!done) { done = true; res(g); } };
      setTimeout(() => fin(lastGeo && Date.now() - lastGeo.t < 120000 ? lastGeo : null), 12000);
      navigator.geolocation.getCurrentPosition(
        (p) => { lastGeo = { lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy), t: Date.now() }; fin(lastGeo); },
        () => fin(lastGeo && Date.now() - lastGeo.t < 120000 ? lastGeo : null),
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 });
    });
  }
  const geoOf = (g) => g ? { lat: g.lat, lng: g.lng, acc: g.acc } : null;
  const GEO_HELP = 'No se pudo registrar la ubicación. Activa la ubicación del móvil y permite que Safari la use (Ajustes › Privacidad › Localización › Sitios web de Safari › «Al usar la app»), y vuelve a intentarlo.';

  // ---------- planificación ----------
  function reviewDatesOfMonth(month) {
    const [y, m] = month.split('-').map(Number);
    const out = []; const d = new Date(y, m - 1, 1);
    const ov = S.port.dayOverrides || {};
    while (d.getMonth() === m - 1) { const k = ymd(d); if (k in ov ? ov[k] : S.port.reviewDays.includes(d.getDay())) out.push(k); d.setDate(d.getDate() + 1); }
    return out;
  }
  // Dos revisiones ordinarias por barco activo: una en cada quincena.
  // Agrupa por pantalán (mismo día) y reparte pantalanes entre trabajadores.
  function planMonth(month) {
    const dates = reviewDatesOfMonth(month);
    const first = dates.filter((d) => +d.slice(8) <= 15), second = dates.filter((d) => +d.slice(8) > 15);
    if (!first.length || !second.length) return { created: 0, error: 'No hay días de revisión en las dos quincenas. Revisa los días en Ajustes.' };
    const groups = {};
    S.boats.filter((b) => b.active).forEach((b) => { (groups[pantalanOf(b.berth)] ||= []).push(b); });
    const pans = Object.keys(groups).sort();
    let created = 0, moved = 0;
    pans.forEach((p, i) => {
      const worker = S.workers.length ? S.workers[i % S.workers.length].id : null;
      [first, second].forEach((half, h) => {
        const date = half[i % half.length];
        groups[p].sort((a, b) => berthNum(a.berth) - berthNum(b.berth)).forEach((b) => {
          // Si el propietario eligió día para esta quincena, se respeta
          const pref = (prefsFor(b.id, month)?.dates || []).find((d) => half.includes(d));
          const target = pref || date;
          const ex = S.visits.find((v) => v.boatId === b.id && v.type === 'ordinaria' && monthOf(v.date) === month && v.half === h);
          if (ex) { if (ex.status === 'pendiente' && ex.date !== target) { ex.date = target; moved++; } return; }
          S.visits.push({ id: uid(), boatId: b.id, date: target, half: h, type: 'ordinaria', workerId: worker, status: 'pendiente', points: null, startedAt: null, closedAt: null });
          created++;
        });
      });
    });
    return { created, moved };
  }
  const prefsFor = (boatId, month) => (S.prefs || []).find((x) => x.boatId === boatId && x.month === month);
  const nextMonth = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + 1); return monthOf(ymd(d)); };
  function prefsDeadline(month) { const [y, m] = month.split('-').map(Number); const cut = S.port.prefsCutoffDay || 25; return ymd(new Date(y, m - 2, cut)); }
  const prefsOpen = (month) => today() <= prefsDeadline(month);

  // ---------- navegación ----------
  function go(hash) { location.hash = hash; }
  function route() {
    const R = ME ? ME.role : null;
    const home = R === 'revisor' ? 'revisor' : R === 'propietario' ? 'propietario' : (R === 'admin' && !ME.port_id) ? 'admin' : 'oficina';
    let h = location.hash.replace(/^#\/?/, '') || home;
    if (R === 'revisor' && !/^revisor/.test(h)) h = 'revisor';
    if (R === 'propietario' && !/^propietario/.test(h)) h = 'propietario';
    if (/^admin/.test(h) && !(ME && ME.isAdmin)) h = home;
    if (ME && !ME.port_id && !/^admin/.test(h)) h = 'admin';
    if (/^alta\//.test(h)) { signupView(CLOUD ? h.split('/')[1] : 'local'); return; }
    $('#roleNav').hidden = false; $('#banner').hidden = false;
    const [role, ...rest] = h.split('/');
    const allowed = { revisor: ['revisor'], propietario: ['propietario'] }[R] || ['oficina', 'revisor', 'propietario'];
    document.querySelectorAll('#roleNav button').forEach((b) => {
      b.hidden = b.dataset.role === 'admin' ? !(ME && ME.isAdmin) : (!allowed.includes(b.dataset.role) || !!(ME && !ME.port_id));
    });
    if (role === 'admin') { document.querySelectorAll('#roleNav button').forEach((b) => b.classList.toggle('on', b.dataset.role === 'admin')); $('#portName').textContent = 'Administración'; viewAdmin(); return; }
    document.querySelectorAll('#roleNav button').forEach((b) => b.classList.toggle('on', b.dataset.role === role));
    $('#portName').textContent = S.port.name;
    const app = $('#app');
    if (role === 'revisor') app.innerHTML = rest[0] === 'visita' ? viewVisit(rest[1]) : viewRevisor();
    else if (role === 'propietario') app.innerHTML = rest[0] === 'informe' ? viewReport(rest[1]) : viewOwner();
    else app.innerHTML = viewOffice(rest[0] || 'panel');
    hydratePhotos(app);
    if (ME && ME.options) portSwitcher(ME.options);
    if (CLOUD && $('#memberList')) fillMembers();
    if ($('#signupQR')) { if (CLOUD && !route._sgLoaded) { route._sgLoaded = true; loadSignups().then(() => { if ($('#signupQR')) route(); }); } else drawQR($('#signupQR'), signupLink()); }
    if (!$('#signupQR')) route._sgLoaded = false;
    if ($('#workerStats')) loadRatings();
    if ($('#rateBox')) fillRateBox();
    window.scrollTo(0, 0);
  }

  // ---------- vista: plano ----------
  function planHTML(visitFilter, clickTo) {
    const byBerth = {};
    S.boats.forEach((b) => { byBerth[b.berth.toUpperCase()] = b; });
    const pans = { ...S.port.berthsByPantalan };
    S.boats.forEach((b) => { const p = pantalanOf(b.berth); pans[p] = Math.max(pans[p] || 0, berthNum(b.berth)); });
    const rows = Object.keys(pans).sort().map((p) => {
      const cells = [];
      for (let n = 1; n <= pans[p]; n++) {
        const code = `${p}-${pad(n)}`;
        const b = byBerth[code];
        let cls = 'berth', title = code, attrs = '';
        if (b) {
          cls += b.active ? ' sub' : '';
          title += ` · ${b.name}`;
          const v = visitFilter ? S.visits.filter((x) => x.boatId === b.id && visitFilter(x)) : [];
          if (v.some((x) => x.status === 'pendiente' || x.status === 'en_curso')) cls += ' pend';
          else if (v.some((x) => x.status === 'con_incidencia')) cls += ' inc';
          else if (v.some((x) => x.status === 'hecha')) cls += ' done';
          const target = clickTo && v.length ? clickTo(v[0]) : '';
          if (target) attrs = ` data-go="${esc(target)}"`;
        }
        cells.push(`<div class="${cls}" title="${esc(title)}"${attrs}>${esc(code.split('-')[1])}${b ? '<br><small>' + esc(b.name.slice(0, 7)) + '</small>' : ''}</div>`);
      }
      return `<div class="pantalan"><span class="lbl">${esc(p)}</span>${cells.join('')}</div>`;
    }).join('');
    return `<div class="plan">${rows}</div>
      <div class="legend"><span style="--c:#e8f1f5">Con servicio</span><span style="--c:#fff3d6">Pendiente</span><span style="--c:#e3f4ea">Hecha</span><span style="--c:#fbe4e2">Con incidencia</span></div>
      ${S.port.mapUrl ? `<img class="mapimg" data-photo="map" data-url="${esc(S.port.mapUrl)}" alt="Plano del puerto">` : S.port.hasMap ? '<img class="mapimg" data-photo="map" alt="Plano del puerto">' : ''}`;
  }

  // ---------- vista: oficina ----------
  function viewOffice(tab) {
    const nAltas = (S.signups || []).filter((x) => x.status === 'pendiente').length;
    const tabs = [['panel', 'Panel'], ['barcos', 'Barcos'], ['altas', 'Altas' + (nAltas ? ` (${nAltas})` : '')], ['calendario', 'Calendario'], ['revisores', 'Revisores'], ['incidencias', 'Incidencias'], ['facturacion', 'Facturación'], ['ajustes', 'Ajustes']];
    const nav = `<div class="tabs">${tabs.map(([k, l]) => `<button class="${k === tab ? 'on' : ''}" data-go="oficina/${k}">${l}</button>`).join('')}</div>`;
    const body = { panel: officePanel, barcos: officeBoats, altas: officeSignups, calendario: officeCalendar, revisores: officeWorkers, incidencias: officeIncidents, facturacion: officeBilling, ajustes: officeSettings }[tab] || officePanel;
    return nav + body();
  }

  function officePanel() {
    const m = ui.month || monthOf(today());
    const vs = S.visits.filter((v) => monthOf(v.date) === m);
    const done = vs.filter((v) => v.status === 'hecha' || v.status === 'con_incidencia').length;
    const openInc = S.incidents.filter((i) => i.status === 'abierta').length;
    const active = S.boats.filter((b) => b.active).length;
    const todayV = S.visits.filter((v) => v.date === today());
    const planDate = todayV.length ? today() : (nextVisitDate(today()) || today());
    return `<h1>Panel · ${esc(monthLabel(m))}</h1>
      <div class="kpis">
        <div class="kpi"><span class="muted">Barcos con servicio</span><b>${active}</b><span class="muted">de ${S.boats.length} registrados</span></div>
        <div class="kpi"><span class="muted">Revisiones del mes</span><b>${done} / ${vs.length}</b><span class="muted">hechas / previstas</span></div>
        <div class="kpi"><span class="muted">Hoy</span><b>${todayV.filter((v) => v.status === 'pendiente').length}</b><span class="muted">pendientes de ${todayV.length}</span></div>
        <div class="kpi"><span class="muted">Incidencias abiertas</span><b>${openInc}</b><span class="muted">${S.quotes.filter((q) => q.status === 'pedido').length} presupuestos pedidos</span></div>
      </div>
      <div class="card"><h2>Plano · revisiones ${planDate === today() ? 'de hoy' : 'del próximo día de revisión'} (${fmtDate(planDate)})</h2>${planHTML((v) => v.date === planDate, (v) => 'revisor/visita/' + v.id)}</div>
      <div class="card"><h2>Últimas revisiones cerradas</h2>${
        S.visits.filter((v) => v.closedAt).sort((a, b) => b.closedAt.localeCompare(a.closedAt)).slice(0, 8).map((v) => {
          const b = boatById(v.boatId) || {};
          return `<div class="row"><div><b>${esc(b.berth)} · ${esc(b.name)}</b><div class="muted">${fmtDT(v.closedAt)} · ${esc(workerById(v.workerId)?.name || '')}${minutesBetween(v.startedAt, v.closedAt) != null ? ' · ' + minutesBetween(v.startedAt, v.closedAt) + ' min' : ''}</div></div>
            <div><span class="pill s-${v.status}">${VISIT_STATUS[v.status]}</span> <button class="btn small ghost" data-go="propietario/informe/${v.id}">Informe</button></div></div>`;
        }).join('') || '<div class="empty">Todavía no hay revisiones cerradas.</div>'
      }</div>`;
  }

  function nextVisitDate(from) {
    const ds = S.visits.filter((v) => v.date >= from && !v.closedAt).map((v) => v.date).sort();
    return ds[0] || null;
  }
  function monthLabel(m) { const [y, mm] = m.split('-').map(Number); return new Date(y, mm - 1, 1).toLocaleDateString('es-ES', { month: 'long', year: 'numeric' }); }

  function officeBoats() {
    const toCheck = S.boats.filter((b) => b.revisar).length;
    const rows = [...S.boats].sort((a, b) => a.berth.localeCompare(b.berth, 'es', { numeric: true })).map((b) => {
      const lv = levelOf(b), au = authOf(b);
      return `
      <tr${b.revisar ? ' class="revisar"' : ''}>
        <td><b>${esc(b.berth)}</b></td>
        <td>${esc(b.name)}<div class="muted">${esc(b.matricula || 'sin matrícula')}${b.eslora ? ' · ' + esc(b.eslora) + ' m' : ''}</div>
          ${b.revisar ? `<div class="warnbox">Revisar: ${esc(b.revisar)} <button class="btn small ghost" data-act="clearCheck" data-id="${b.id}">Ya está bien</button></div>` : ''}</td>
        <td>${esc(b.owner)}<div class="muted">${esc(b.contact)}${b.email ? ' · ' + esc(b.email) : ''}</div></td>
        <td><select data-level="${b.id}"><option value="basica"${lv === 'basica' ? ' selected' : ''}>Básica</option><option value="completa"${lv === 'completa' ? ' selected' : ''}>Completa</option></select></td>
        <td>${lv === 'completa' ? (au ? `<span class="pill s-hecha">Autorizado</span><div class="muted">${esc(au.name || au.email || '')} · ${fmtDT(au.at)}</div>` : '<span class="pill s-con_incidencia">Falta autorización</span><div class="muted">La da el propietario en la app</div>') : '<span class="muted">No hace falta</span>'}</td>
        <td><label><input type="checkbox" data-boat="${b.id}" data-field="active"${b.active ? ' checked' : ''} style="width:auto"> activo</label></td>
        <td><button class="btn small ghost" data-act="editBoat" data-id="${b.id}">Editar</button> <button class="btn small ghost" data-act="temporal" data-id="${b.id}">Extra temporal</button></td>
      </tr>`;
    }).join('');
    const e = ui.editBoat ? boatById(ui.editBoat) : null;
    const f = e || { name: '', model: '', eslora: '', berth: '', matricula: '', owner: '', contact: '' };
    return `<h1>Barcos</h1>
      ${toCheck ? `<div class="card warnbox"><b>${toCheck} barco(s) para revisar</b>: los datos no cuadran. Están marcados en la tabla.</div>` : ''}
      <div class="card" style="overflow-x:auto"><table><tr><th>Atraque</th><th>Barco</th><th>Propietario</th><th>Nivel</th><th>Subir a bordo</th><th>Servicio</th><th></th></tr>${rows || '<tr><td colspan="7" class="empty">Aún no hay barcos. Importa la lista del puerto o añádelos a mano.</td></tr>'}</table></div>
      <div class="grid">
        <div class="card"><h2>${e ? 'Editar barco' : 'Añadir barco'}</h2>
          <form id="boatForm">
            <label class="f">Nombre</label><input name="name" required value="${esc(f.name)}">
            <label class="f">Atraque (ej. B-18)</label><input name="berth" required value="${esc(f.berth)}">
            <label class="f">Matrícula</label><input name="matricula" value="${esc(f.matricula || '')}">
            <label class="f">Modelo</label><input name="model" value="${esc(f.model)}">
            <label class="f">Eslora (m)</label><input name="eslora" type="number" step="0.1" value="${esc(f.eslora)}">
            <label class="f">Propietario</label><input name="owner" value="${esc(f.owner)}">
            <label class="f">Teléfono (para WhatsApp)</label><input name="contact" value="${esc(f.contact)}">
            <label class="f">Correo del propietario (recibe los informes automáticamente)</label><input name="email" type="email" value="${esc(f.email || '')}">
            <div class="actions"><button class="btn">${e ? 'Guardar' : 'Añadir'}</button>${e ? '<button type="button" class="btn ghost" data-act="cancelEdit">Cancelar</button> <button type="button" class="btn danger" data-act="delBoat" data-id="' + e.id + '">Borrar</button>' : ''}</div>
          </form></div>
        <div class="card"><h2>Importar la lista de atraques del puerto</h2>
          <p class="muted">En Excel o Numbers: <b>Archivo › Guardar como (o Exportar) › CSV</b>. La primera fila debe tener los títulos de las columnas; la app reconoce: <b>atraque, nombre, matrícula, modelo, eslora, propietario, teléfono, correo, nivel</b> (en cualquier orden; solo atraque y nombre son obligatorias).</p>
          <p class="muted">Se cruza por número de atraque y matrícula. Si algo no cuadra (matrícula distinta, atraque repetido…) no se pisa nada: el barco queda marcado <b>«Revisar»</b>.</p>
          <input type="file" id="csvFile" accept=".csv,text/csv">
          <div class="actions"><button class="btn ghost" data-act="csvTemplate">Descargar plantilla</button></div>
        </div>
      </div>`;
  }

  // ---------- oficina: altas de propietarios ----------
  function signupMatch(sg) {
    const d = sg.data || {};
    const berth = normBerth(d.berth);
    const b = S.boats.find((x) => normBerth(x.berth) === berth);
    if (!b) return { status: 'revisar', boat: null, why: `El atraque ${berth} no está en la lista del puerto.` };
    if (b.matricula && d.matricula && normMat(b.matricula) !== normMat(d.matricula)) return { status: 'revisar', boat: b, why: `La matrícula no coincide (lista del puerto: ${b.matricula}; alta: ${d.matricula}).` };
    if (!(b.matricula && d.matricula) && normName(b.name) !== normName(d.boatName)) return { status: 'revisar', boat: b, why: `El nombre no coincide (lista del puerto: ${b.name}; alta: ${d.boatName}).` };
    if (b.email && d.email && b.email.toLowerCase() !== d.email.toLowerCase()) return { status: 'revisar', boat: b, why: `El barco ya tiene otro correo (${b.email}).` };
    return { status: 'ok', boat: b, why: 'Cuadra con la lista del puerto.' };
  }
  function signupLink() {
    const code = CLOUD ? ui.signupCode : 'local';
    return code ? `${location.origin}${location.pathname}#alta/${code}` : '';
  }
  function officeSignups() {
    const list = [...(S.signups || [])].sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
    const pend = list.filter((x) => x.status === 'pendiente');
    const done = list.filter((x) => x.status !== 'pendiente').slice(0, 30);
    const link = signupLink();
    return `<h1>Altas de propietarios</h1>
      <div class="grid">
        <div class="card"><h2>Enlace y QR para los propietarios</h2>
          <p class="muted">Ponlo en un cartel en la oficina o mándalo por WhatsApp o correo. El propietario rellena su barco, atraque, matrícula, correo, el nivel de revisión y, si quiere la Completa, autoriza subir a bordo. Tú lo apruebas aquí.</p>
          <div id="signupQR" class="qr">${link ? '' : '<span class="muted">Cargando…</span>'}</div>
          <div class="linkbox" id="signupLinkTxt">${esc(link)}</div>
          <div class="actions"><button class="btn ghost small" data-act="copyLink" data-link="${esc(link)}" ${link ? '' : 'disabled'}>Copiar enlace</button><button class="btn ghost small" data-act="printPoster" ${link ? '' : 'disabled'}>Imprimir cartel</button><a class="btn ghost small" target="_blank" rel="noopener" href="${esc(link)}">Abrir el formulario</a></div>
        </div>
        <div class="card"><h2>Cómo se cruzan los datos</h2>
          <p class="muted">Cada alta se compara con la lista de atraques del puerto (pestaña Barcos) por <b>número de atraque</b> y <b>matrícula</b> (o nombre, si falta la matrícula).</p>
          <p><span class="pill s-hecha">Cuadra</span> <span class="muted">se aprueba con un clic.</span></p>
          <p><span class="pill s-con_incidencia">Revisar</span> <span class="muted">algo no coincide: compruébalo antes de aprobar.</span></p>
        </div>
      </div>
      <div class="card"><h2>Pendientes de aprobar (${pend.length})</h2>${pend.map((sg) => {
        const d = sg.data || {}; const m = signupMatch(sg);
        return `<div class="row"><div><b>${esc(normBerth(d.berth))} · ${esc(d.boatName)}</b> <span class="pill ${m.status === 'ok' ? 's-hecha' : 's-con_incidencia'}">${m.status === 'ok' ? 'Cuadra' : 'Revisar'}</span>
            <div>${esc(d.ownerName)} · ${esc(d.email)}${d.phone ? ' · ' + esc(d.phone) : ''} · matrícula ${esc(d.matricula || '—')}</div>
            <div class="muted">Nivel ${esc(LEVELS[d.nivel]?.label || 'Básica')}${d.nivel === 'completa' ? (d.authorize ? ' · autoriza subir a bordo' : ' · NO autoriza subir a bordo') : ''} · enviado ${fmtDT(sg.created_at)}</div>
            <div class="muted"${m.status === 'ok' ? '' : ' style="color:var(--bad)"'}>${esc(m.why)}</div></div>
          <div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn small" data-act="approveSignup" data-id="${sg.id}">${m.boat ? (m.status === 'ok' ? 'Aprobar' : 'Aprobar igualmente') : 'Crear barco y aprobar'}</button><button class="btn small ghost" data-act="rejectSignup" data-id="${sg.id}">Rechazar</button></div></div>`;
      }).join('') || '<div class="empty">No hay altas pendientes.</div>'}</div>
      ${done.length ? `<div class="card"><h2>Últimas tramitadas</h2>${done.map((sg) => `<div class="row"><div>${esc(normBerth(sg.data?.berth))} · ${esc(sg.data?.boatName)} <span class="muted">· ${esc(sg.data?.ownerName)}</span></div><span class="pill ${sg.status === 'aprobada' ? 's-hecha' : 's-pendiente'}">${sg.status === 'aprobada' ? 'Aprobada' : 'Rechazada'}</span></div>`).join('')}</div>` : ''}`;
  }
  function drawQR(el, text, cell = 6) {
    if (!el || !text || !window.qrcode) return;
    const q = window.qrcode(0, 'M'); q.addData(text); q.make();
    el.innerHTML = q.createSvgTag({ cellSize: cell, margin: 2, scalable: true });
  }
  async function loadSignups() {
    if (!CLOUD) return;
    if (!ui.signupCode) { const c = await sb.rpc('port_signup_code', { p_port: ME.port_id }); if (!c.error) { ui.signupCode = c.data; saveUI(); } }
    const r = await sb.from('signups').select('*').eq('port_id', ME.port_id).order('created_at', { ascending: false }).limit(200);
    if (!r.error) S.signups = r.data;
  }
  async function approveSignup(id) {
    const sg = S.signups.find((x) => x.id === id); if (!sg) return;
    const d = sg.data || {}; const m = signupMatch(sg);
    let b = m.boat;
    if (!b) { b = { id: uid(), name: d.boatName, berth: normBerth(d.berth), model: '', eslora: '', matricula: d.matricula || '', owner: '', contact: '', email: '', active: true }; S.boats.push(b); }
    if (!b.matricula && d.matricula) b.matricula = d.matricula;
    b.owner = d.ownerName || b.owner; b.email = (d.email || '').toLowerCase(); if (d.phone) b.contact = d.phone;
    b.active = true; delete b.revisar;
    setOpts(b.id, { nivel: d.nivel === 'completa' ? 'completa' : 'basica', auth: d.nivel === 'completa' && d.authorize ? { at: sg.created_at, name: d.ownerName, email: d.email, via: 'alta' } : (optsFor(b.id)?.auth || null) });
    sg.status = 'aprobada'; sg.boat_id = b.id;
    save();
    if (CLOUD) {
      const r = await sb.from('signups').update({ status: 'aprobada', boat_id: b.id, decided_at: new Date().toISOString(), decided_by: ME.user.id }).eq('id', id);
      if (r.error) toast(r.error.message);
      const am = await sb.rpc('add_member', { p_port: ME.port_id, p_email: d.email, p_role: 'propietario', p_name: d.ownerName, p_boat_id: b.id });
      toast(am.data === 'ok' ? 'Alta aprobada. El propietario ya puede entrar en la app.' : 'Alta aprobada. Recibirá los informes por correo; si crea cuenta con ese correo, verá su barco en la app.', 5000);
    } else toast('Alta aprobada.');
    route();
  }

  // ---------- oficina: revisores y valoraciones ----------
  function officeWorkers() {
    return `<h1>Revisores</h1>
      <p class="muted">El propietario ve en su informe el nombre y la foto de quien revisó su barco. Las notas y los comentarios de los propietarios solo los ve la oficina del puerto (no los revisores ni otros propietarios).</p>
      <div id="workerStats">${workersHTML(CLOUD ? null : S.ratings)}</div>
      <div class="card"><h2>Añadir revisor</h2><div class="actions" style="margin-top:0"><input id="newWorker" placeholder="Nombre (ej. Pedro, marinería)"><button class="btn small" data-act="addWorker">Añadir</button></div>
        ${CLOUD ? '<p class="muted">Para que entre en la app con su móvil, dale acceso en Ajustes › Personas con acceso, con el perfil «Revisor» y el mismo nombre.</p>' : ''}</div>`;
  }
  function workersHTML(ratings) {
    const m = monthOf(today());
    return S.workers.map((w) => {
      const rs = ratings ? ratings.filter((r) => r.worker_id === w.id) : [];
      const avg = rs.length ? rs.reduce((a, r) => a + r.stars, 0) / rs.length : null;
      const done = S.visits.filter((v) => v.workerId === w.id && v.closedAt && monthOf(v.date) === m);
      const mins = done.map((v) => minutesBetween(v.startedAt, v.closedAt)).filter((x) => x != null);
      const avgMin = mins.length ? Math.round(mins.reduce((a, x) => a + x, 0) / mins.length) : null;
      const recent = rs.filter((r) => r.comment).sort((a, b) => (b.created_at || '').localeCompare(a.created_at || '')).slice(0, 5);
      return `<div class="card"><div class="row" style="border:0;padding-top:0">
          <div style="display:flex;gap:12px;align-items:center">${avatar(w, 56)}<div><b>${esc(w.name)}</b>
            <div class="muted">${ratings ? (avg != null ? `${stars(avg)} ${avg.toFixed(1).replace('.', ',')} de 5 · ${rs.length} valoración(es)` : 'Sin valoraciones todavía') : 'Cargando valoraciones…'}</div>
            <div class="muted">Este mes: ${done.length} revisiones${avgMin != null ? ` · ${avgMin} min de media` : ''}</div></div></div>
          <div style="display:flex;gap:6px;flex-wrap:wrap"><label class="btn small ghost">Cambiar foto<input type="file" accept="image/*" data-workerphoto="${w.id}" hidden></label><button class="btn small ghost" data-act="delWorker" data-id="${w.id}">Quitar</button></div></div>
        ${recent.map((r) => `<div class="comment"><span>${stars(r.stars)}</span> ${esc(r.comment)} <span class="muted">· ${esc(boatById(r.boat_id)?.name || '')} · ${r.created_at ? fmtDate(r.created_at.slice(0, 10)) : ''}</span></div>`).join('')}
      </div>`;
    }).join('') || '<div class="card empty">Aún no hay revisores.</div>';
  }
  const stars = (n) => { const k = Math.round(n); return `<span class="stars">${'★'.repeat(k)}${'☆'.repeat(5 - k)}</span>`; };
  function avatar(w, size = 40) {
    const s = `width:${size}px;height:${size}px`;
    if (w && (w.photoUrl || w.hasPhoto)) return `<img class="avatar" style="${s}" data-photo="worker-${esc(w.id)}" data-url="${esc(w.photoUrl || '')}" alt="">`;
    const ini = (String(w?.name || '').match(/\p{L}+/gu) || ['?']).map((x) => x[0]).slice(0, 2).join('').toUpperCase();
    return `<span class="avatar ini" style="${s};font-size:${Math.round(size / 2.6)}px">${esc(ini)}</span>`;
  }
  async function loadRatings() {
    const box = $('#workerStats'); if (!box || !CLOUD) return;
    const r = await sb.from('ratings').select('*').eq('port_id', ME.port_id).order('created_at', { ascending: false }).limit(1000);
    if (r.error) { box.innerHTML = `<div class="card">${esc(r.error.message)}</div>`; return; }
    box.innerHTML = workersHTML(r.data); hydratePhotos(box);
  }

  function officeCalendar() {
    const m = ui.month || monthOf(today());
    const vs = S.visits.filter((v) => monthOf(v.date) === m).sort((a, b) => a.date.localeCompare(b.date) || (boatById(a.boatId)?.berth || '').localeCompare(boatById(b.boatId)?.berth || '', 'es', { numeric: true }));
    const byDate = {};
    vs.forEach((v) => (byDate[v.date] ||= []).push(v));
    const days = Object.keys(byDate).map((d) => {
      const list = byDate[d];
      const dt = new Date(d + 'T12:00');
      return `<div class="card"><h2>${WEEKDAYS[dt.getDay()]} ${fmtDate(d)} · ${list.length} visitas</h2>${list.map((v) => {
        const b = boatById(v.boatId) || {};
        return `<div class="row"><div><b>${esc(b.berth)} · ${esc(b.name)}</b> <span class="muted">${v.type === 'temporal' ? '· extra temporal' : ''}</span></div>
          <div style="display:flex;gap:6px;align-items:center"><select data-visit="${v.id}" data-field="workerId" style="width:auto">${S.workers.map((w) => `<option value="${w.id}"${w.id === v.workerId ? ' selected' : ''}>${esc(w.name)}</option>`).join('')}</select>
          <input type="date" data-visit="${v.id}" data-field="date" value="${v.date}" style="width:auto"${v.closedAt ? ' disabled' : ''}>
          <span class="pill s-${v.status}">${VISIT_STATUS[v.status]}</span></div></div>`;
      }).join('')}</div>`;
    }).join('');
    const [cy, cm] = m.split('-').map(Number);
    const first = new Date(cy, cm - 1, 1); const lead = (first.getDay() + 6) % 7;
    const active = new Set(reviewDatesOfMonth(m));
    const cells = [];
    for (let i = 0; i < lead; i++) cells.push('<div></div>');
    for (let d = new Date(first); d.getMonth() === cm - 1; d.setDate(d.getDate() + 1)) {
      const k = ymd(d); const n = (byDate[k] || []).length;
      cells.push(`<button class="calday${active.has(k) ? ' on' : ''}" data-act="toggleDay" data-day="${k}" title="${active.has(k) ? 'Día de revisión: pulsa para quitarlo' : 'Pulsa para hacerlo día de revisión'}">${d.getDate()}${n ? `<small>${n}</small>` : ''}</button>`);
    }
    const calGrid = `<div class="calgrid">${['L', 'M', 'X', 'J', 'V', 'S', 'D'].map((x) => `<div class="muted" style="text-align:center">${x}</div>`).join('')}${cells.join('')}</div>`;
    return `<h1>Calendario</h1>
      <div class="card"><h2>Días de revisión de ${esc(monthLabel(m))}</h2>
        <p class="muted">Pulsa un día para activarlo o quitarlo. Los propietarios solo pueden elegir entre los días marcados. Por defecto se marcan los días de la semana fijados en Ajustes; aquí puedes cambiar días concretos (festivos, temporales, falta de personal…).</p>
        ${calGrid}</div>
      <div class="card"><div class="actions" style="margin-top:0;align-items:center">
        <input type="month" id="monthPick" value="${m}" style="width:auto">
        <button class="btn" data-act="plan">Planificar el mes</button>
        <span class="muted">Días de revisión: ${S.port.reviewDays.map((d) => WEEKDAYS[d]).join(', ')} (cámbialos en Ajustes). Crea dos revisiones por barco activo, una en cada quincena, agrupadas por pantalán. Respeta los días que haya elegido cada propietario y no duplica las que ya existen. Puedes volver a pulsarlo cuando lleguen nuevas preferencias.</span>
        <span class="muted"><b>${S.boats.filter((b) => b.active && prefsFor(b.id, m)).length} de ${S.boats.filter((b) => b.active).length}</b> propietarios han elegido sus días para ${esc(monthLabel(m))} (plazo: ${fmtDate(prefsDeadline(m))}).</span>
      </div></div>
      ${days || '<div class="card empty">No hay revisiones planificadas este mes. Pulsa «Planificar el mes».</div>'}`;
  }

  function officeIncidents() {
    const list = [...S.incidents].sort((a, b) => (a.status === b.status ? b.createdAt.localeCompare(a.createdAt) : a.status === 'abierta' ? -1 : 1));
    const quotes = [...S.quotes].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return `<h1>Incidencias</h1>
      <div class="card">${list.map((i) => {
        const b = boatById(i.boatId) || {};
        return `<div class="row"><div><b>${esc(b.berth)} · ${esc(b.name)}</b> <span class="pill s-${i.kind}">${STATE_SHORT[i.kind]}</span><div>${esc(i.text)}</div><div class="muted">${fmtDT(i.createdAt)} · ${esc(i.pointLabel)}</div></div>
          <div style="min-width:220px">${i.status === 'abierta'
            ? `<input placeholder="Responsable" data-inc="${i.id}" data-field="responsable" value="${esc(i.responsable)}"><div class="actions"><button class="btn small" data-act="closeInc" data-id="${i.id}">Cerrar</button> <button class="btn small ghost" data-go="propietario/informe/${i.visitId}">Informe</button></div>`
            : `<span class="pill s-hecha">Cerrada</span><div class="muted">${esc(i.responsable)} · ${fmtDT(i.closedAt)}</div>`}</div></div>`;
      }).join('') || '<div class="empty">Sin incidencias.</div>'}</div>
      <div class="card"><h2>Presupuestos pedidos por propietarios</h2>${quotes.map((q) => {
        const b = boatById(q.boatId) || {};
        return `<div class="row"><div><b>${esc(b.berth)} · ${esc(b.name)}</b><div>${esc(q.text)}</div><div class="muted">${fmtDT(q.createdAt)}</div></div>
          <div>${q.status === 'pedido' ? `<button class="btn small" data-act="quoteDone" data-id="${q.id}">Marcar enviado</button>` : '<span class="pill s-hecha">Enviado</span>'}</div></div>`;
      }).join('') || '<div class="empty">Ninguno todavía.</div>'}</div>`;
  }

  function billingRows(m) {
    const P = S.port.prices;
    const active = S.boats.filter((b) => b.active);
    const bas = active.filter((b) => levelOf(b) === 'basica').length;
    const com = active.filter((b) => levelOf(b) === 'completa').length;
    const temp = S.visits.filter((v) => v.type === 'temporal' && monthOf(v.date) === m && v.closedAt).length;
    return [
      ['Cuota revisión · Básica (desde el muelle)', bas, P.basica],
      ['Cuota revisión · Completa (a bordo, exterior)', com, P.completa],
      ['Revisión extra tras temporal (realizadas)', temp, P.temporal],
    ];
  }
  function officeBilling() {
    const m = ui.month || monthOf(today());
    const P = S.port.prices;
    const rows = billingRows(m);
    const total = rows.reduce((s, r) => s + r[1] * r[2], 0);
    const base = P.vatIncluded ? total / (1 + P.vat / 100) : total;
    return `<h1>Facturación · ${esc(monthLabel(m))}</h1>
      <div class="card"><input type="month" id="monthPick" value="${m}" style="width:auto">
        <table style="margin-top:10px"><tr><th>Concepto</th><th>Uds.</th><th>Precio</th><th>Importe</th></tr>
        ${rows.map((r) => `<tr><td>${esc(r[0])}</td><td>${r[1]}</td><td>${eur(r[2])}</td><td>${eur(r[1] * r[2])}</td></tr>`).join('')}
        <tr><td><b>Total a cobrar a propietarios</b></td><td></td><td></td><td><b>${eur(total)}</b></td></tr>
        <tr><td class="muted">${P.vatIncluded ? `Base sin IVA (${P.vat} %)` : 'Precios sin IVA'}</td><td></td><td></td><td class="muted">${eur(base)}</td></tr></table>
        <p class="muted">Los precios son de prueba y se cambian en Ajustes. La cuota que el puerto paga a AMARRES está pendiente de definir y no se calcula aquí.</p>
        <div class="actions"><button class="btn ghost" data-act="exportBilling">Exportar detalle por barco (CSV)</button></div></div>`;
  }

  function officeSettings() {
    const p = S.port;
    return `<h1>Ajustes</h1><div class="grid">
      <div class="card"><h2>Puerto</h2>
        <label class="f">Nombre del puerto</label><input data-port="name" value="${esc(p.name)}">
        <label class="f">Los propietarios pueden elegir sus días del mes siguiente hasta el día</label><input type="number" min="1" max="28" data-port="prefsCutoffDay" value="${p.prefsCutoffDay || 25}">
        <label class="f">Días de revisión habituales (puedes cambiar días concretos en Calendario)</label><div class="actions" style="margin-top:0">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<label><input type="checkbox" data-reviewday="${d}" style="width:auto"${p.reviewDays.includes(d) ? ' checked' : ''}> ${WEEKDAYS[d]}</label>`).join('')}</div>
        <label class="f">Atraques por pantalán (para el plano), ej. A:14, B:32, C:16</label><input data-port="berthsByPantalan" value="${esc(Object.entries(p.berthsByPantalan).map(([k, v]) => k + ':' + v).join(', '))}">
        <label class="f">Plano del puerto (imagen, opcional)</label><input type="file" id="mapFile" accept="image/*">
      </div>
      <div class="card"><h2>Precios de prueba</h2>
        <label class="f">Cuota mensual · Básica (€)</label><input type="number" step="0.01" data-price="basica" value="${p.prices.basica}">
        <label class="f">Cuota mensual · Completa (€)</label><input type="number" step="0.01" data-price="completa" value="${p.prices.completa}">
        <label class="f">Extra tras temporal (€)</label><input type="number" step="0.01" data-price="temporal" value="${p.prices.temporal}">
        <label><input type="checkbox" data-price="vatIncluded" style="width:auto"${p.prices.vatIncluded ? ' checked' : ''}> Precios con IVA incluido (${p.prices.vat} %)</label>
      </div>
      <div class="card"><h2>Puntos de revisión</h2>
        <p class="muted">Cada punto lleva siempre una foto hecha con la cámara, con hora y ubicación.</p>
        ${['muelle', 'abordo'].map((z) => `<h3>${z === 'muelle' ? 'Básica y Completa · desde el muelle' : 'Solo Completa · a bordo (con autorización)'}</h3>${p.checklist[z].map((pt, i) => `<div class="row"><span>${esc(pt.label)}</span><button class="btn small ghost" data-act="delPoint" data-zone="${z}" data-i="${i}">Quitar</button></div>`).join('')}
          <div class="actions"><input placeholder="Nuevo punto" data-newpoint="${z}"><button class="btn small" data-act="addPoint" data-zone="${z}">Añadir</button></div>`).join('')}
        <p class="muted">Los cambios se aplican a las revisiones que aún no se han empezado.</p></div>
      ${CLOUD ? `<div class="card"><h2>Personas con acceso</h2>
        <div id="memberList" class="muted">Cargando…</div>
        <h3>Añadir</h3>
        <p class="muted">La persona entra primero en la app y crea su cuenta con su correo. Después la añades aquí.</p>
        <input id="mEmail" type="email" placeholder="correo@ejemplo.com"><input id="mName" placeholder="Nombre" style="margin-top:6px">
        <select id="mRole" style="margin-top:6px"><option value="revisor">Revisor</option><option value="oficina">Oficina</option><option value="propietario">Propietario</option></select>
        <select id="mBoat" style="margin-top:6px"><option value="">(solo propietarios) elige su barco</option>${S.boats.map((b) => `<option value="${b.id}">${esc(b.berth)} · ${esc(b.name)}</option>`).join('')}</select>
        <div class="actions"><button class="btn small" data-act="addMember">Añadir</button><button class="btn small ghost" data-act="logout">Cerrar sesión</button></div></div>` : ''}
      <div class="card"><h2>Copia de seguridad</h2>
        <p class="muted">Mientras no haya nube, los datos solo están en este navegador. Exporta una copia de vez en cuando (no incluye fotos).</p>
        <div class="actions"><button class="btn ghost" data-act="backup">Exportar copia</button><label class="btn ghost">Importar copia<input type="file" id="restoreFile" accept=".json" hidden></label><button class="btn danger" data-act="reset">Borrar todo y cargar datos de ejemplo</button></div></div>
    </div>`;
  }

  // ---------- vista: revisor ----------
  function viewRevisor() {
    const date = ui.revDate || today();
    // Un revisor con cuenta ve por defecto su propia ruta
    if (ME && ME.role === 'revisor' && ui.worker === undefined) { const w = S.workers.find((x) => normName(x.name) === normName(ME.name)); if (w) ui.worker = w.id; }
    const me = ui.worker && workerById(ui.worker) ? ui.worker : '';
    const list = S.visits.filter((v) => v.date === date && (!me || v.workerId === me))
      .sort((a, b) => (boatById(a.boatId)?.berth || '').localeCompare(boatById(b.boatId)?.berth || '', 'es', { numeric: true }));
    const pend = list.filter((v) => v.status === 'pendiente' || v.status === 'en_curso').length;
    return `<h1>Ruta del día</h1>
      <div class="card"><div class="actions" style="margin-top:0">
        <select id="workerPick" style="width:auto"><option value="">Todos los revisores</option>${S.workers.map((w) => `<option value="${w.id}"${w.id === me ? ' selected' : ''}>${esc(w.name)}</option>`).join('')}</select>
        <input type="date" id="revDate" value="${date}" style="width:auto">
      </div><p class="muted">${list.length} visitas · ${pend} pendientes. Solo se observa y fotografía: no se toca, acciona ni mide ningún equipo.</p></div>
      <div class="card"><h2>Plano</h2>${planHTML((v) => list.includes(v), (v) => 'revisor/visita/' + v.id)}</div>
      <div class="card">${list.map((v) => {
        const b = boatById(v.boatId) || {};
        return `<div class="row" data-go="revisor/visita/${v.id}" style="cursor:pointer"><div><b>${esc(b.berth)} · ${esc(b.name)}</b>${v.type === 'temporal' ? ' <span class="pill s-no_comprobado">Tras temporal</span>' : ''}
          <div class="lvl lvl-${aboard(b) ? 'completa' : 'basica'}">${esc(levelText(b))}</div>
          <div class="muted">${(v.points || pointsFor(b)).map((p) => esc(p.label)).join(' · ')}</div></div>
          <span class="pill s-${v.status}">${VISIT_STATUS[v.status]}${v.closedAt ? ' ' + fmtTime(v.closedAt) : ''}</span></div>`;
      }).join('') || emptyDay(date)}</div>`;
  }
  function emptyDay(date) {
    const n = nextVisitDate(date);
    return `<div class="empty">No hay visitas para este día.${n ? ` <button class="btn small" data-act="gotoDate" data-date="${n}">Ir al ${fmtDate(n)}</button>` : ''}</div>`;
  }

  function viewVisit(id) {
    const v = visitById(id);
    if (!v) return '<div class="card empty">Visita no encontrada.</div>';
    const b = boatById(v.boatId) || {};
    const closed = !!v.closedAt;
    const started = !!v.points;
    const nivelTxt = started ? (v.abordo ? 'Completa · a bordo (autorizado)' : (v.nivel === 'completa' ? 'Completa sin autorización · solo desde el muelle' : 'Básica · desde el muelle')) : levelText(b);
    const pts = started ? v.points.map((p, i) => `
      <div class="point">
        <div style="display:flex;justify-content:space-between;gap:8px"><b>${esc(p.label)}</b><span class="muted">${ZONE_LABEL[p.zone] || ''} · foto obligatoria</span></div>
        ${closed ? `<span class="pill s-${p.state}">${STATE_SHORT[p.state] || 'Sin marcar'}</span>${p.note ? '<div>' + esc(p.note) + '</div>' : ''}` : `
        <div class="seg">${Object.keys(STATES).map((k) => `<button class="${k}${p.state === k ? ' on' : ''}" data-act="setState" data-v="${v.id}" data-i="${i}" data-s="${k}">${STATE_SHORT[k]}</button>`).join('')}</div>
        ${p.state && p.state !== 'observado' ? `<label class="f">${p.state === 'incidencia' ? 'Qué se ve (obligatorio)' : 'Motivo (obligatorio)'}</label><input data-note="${i}" data-v="${v.id}" value="${esc(p.note)}">` : ''}
        <div class="actions"><label class="btn small${p.photos.length ? ' ghost' : ''}">📷 Hacer foto<input type="file" accept="image/*" capture="environment" data-photo-for="${i}" data-v="${v.id}" hidden></label>${p.photos.length ? '' : '<span class="muted" style="align-self:center">Falta la foto</span>'}</div>`}
        <div class="photos">${p.photos.map((ph) => `<figure><img data-photo="${ph.id}" data-url="${esc(ph.url || '')}" alt=""><figcaption>${fmtTime(ph.takenAt)}${ph.geo ? ' · 📍' : ''}${ph.pending ? ' · sin subir' : ''}</figcaption>${closed ? '' : `<button class="btn small ghost" style="padding:0 6px" data-act="delPhoto" data-v="${v.id}" data-i="${i}" data-ph="${ph.id}">×</button>`}</figure>`).join('')}</div>
      </div>`).join('') : '';
    const preview = zonesFor(b);
    return `<div class="actions" style="margin:0 0 10px"><button class="btn ghost small" data-go="revisor">← Ruta</button></div>
      <div class="card"><h1 style="margin:0">${esc(b.berth)} · ${esc(b.name)}</h1>
        <div class="muted">${esc(b.matricula || '')} ${b.eslora ? '· ' + esc(b.eslora) + ' m' : ''} · ${v.type === 'temporal' ? 'Extra tras temporal' : 'Revisión ordinaria'} · ${fmtDate(v.date)}</div>
        <div class="lvl lvl-${(started ? v.abordo : aboard(b)) ? 'completa' : 'basica'}">${esc(nivelTxt)}</div>
        <div class="muted">Revisor: ${esc(workerById(v.workerId)?.name || 'sin asignar')}${v.startedAt ? ' · inicio ' + fmtTime(v.startedAt) : ''}${v.closedAt ? ' · fin ' + fmtTime(v.closedAt) + ' (' + minutesBetween(v.startedAt, v.closedAt) + ' min)' : ''}</div>
        ${!started && levelOf(b) === 'completa' && !authOf(b) ? '<p style="color:var(--bad)"><b>El propietario aún no ha autorizado subir a bordo: haz la revisión solo desde el muelle.</b></p>' : ''}
        ${closed ? `<p><span class="pill s-${v.status}">${VISIT_STATUS[v.status]}</span> cerrada a las ${fmtTime(v.closedAt)}</p><div class="actions"><button class="btn" data-go="propietario/informe/${v.id}">Ver informe</button></div>${shareBox(v)}` : ''}
      </div>
      ${started ? pts : `<div class="card"><h2>Puntos a revisar (${preview.length})</h2>${preview.map((p) => `<div class="row"><span>${esc(p.label)}</span><span class="muted">${ZONE_LABEL[p.zone]}</span></div>`).join('')}
        <p class="muted">Normas: una foto hecha con la cámara en cada punto (se guardan la hora y la ubicación); no se puede cerrar con puntos sin revisar. Solo se observa y fotografía: no se toca, acciona ni mide ningún equipo.</p>
        <div class="actions"><button class="btn" data-act="startVisit" data-v="${v.id}">Empezar revisión</button></div></div>`}
      ${started && !closed ? `<div class="card"><div class="actions" style="margin-top:0">
        ${v.abordo ? `<button class="btn ghost" data-act="noEntry" data-v="${v.id}">No pude subir a bordo</button>` : ''}
        <button class="btn" data-act="closeVisit" data-v="${v.id}">Cerrar y generar informe</button></div>
        ${v.abordo ? '<p class="muted">Si no puedes subir a bordo (mar, barco cerrado, peligro…), pulsa «No pude subir a bordo» y haz una foto del motivo. Nunca se cerrará como «sin anomalías».</p>' : ''}</div>` : ''}`;
  }
  async function startVisit(v) {
    const b = boatById(v.boatId) || {};
    const btn = $('[data-act="startVisit"]'); if (btn) { btn.disabled = true; btn.textContent = 'Obteniendo ubicación…'; }
    const g = await getGeo();
    if (!g && CLOUD) { toast(GEO_HELP, 7000); if (btn) { btn.disabled = false; btn.textContent = 'Empezar revisión'; } return; }
    v.points = pointsFor(b);
    v.nivel = levelOf(b); v.abordo = aboard(b);
    if (v.abordo) { const au = authOf(b); v.authSnapshot = { at: au.at, name: au.name || '', email: au.email || '' }; }
    v.startedAt = new Date().toISOString(); v.startGeo = geoOf(g); v.status = 'en_curso';
    if (ME && ME.role === 'revisor' && ui.worker && workerById(ui.worker)) v.workerId = ui.worker;
    save(); route();
  }

  // ---------- vista: propietario ----------
  function viewOwner() {
    const bid = ui.ownerBoat && boatById(ui.ownerBoat) ? ui.ownerBoat : S.boats[0]?.id;
    const b = boatById(bid);
    const reps = S.visits.filter((v) => v.boatId === bid && v.closedAt).sort((a, c) => c.closedAt.localeCompare(a.closedAt));
    const next = S.visits.filter((v) => v.boatId === bid && !v.closedAt && v.date >= today()).sort((a, c) => a.date.localeCompare(c.date))[0];
    return `<h1>Vista del propietario</h1>
      <div class="card"><label class="f">${ME && ME.role === 'propietario' ? 'Tu barco:' : 'Simular como propietario de:'}</label><select id="ownerPick">${S.boats.map((x) => `<option value="${x.id}"${x.id === bid ? ' selected' : ''}>${esc(x.berth)} · ${esc(x.name)}</option>`).join('')}</select>
      ${ME && ME.role === 'propietario' ? '' : '<p class="muted">Cada propietario recibe un enlace privado por informe y, si se le da acceso, entra con su cuenta y solo ve sus barcos.</p>'}</div>
      ${b ? `<div class="card"><h2>${esc(b.name)} · ${esc(b.berth)}</h2>
        <div class="row"><span>Servicio</span><b>${b.active ? 'Revisión ' + esc(LEVELS[levelOf(b)].label) : 'No contratado'}</b></div>
        <div class="row"><span>Próxima revisión</span><b>${next ? fmtDate(next.date) : '—'}</b></div>
        ${b.active ? levelHTML(b) + prefsHTML(b) : ''}
        <h3>Informes</h3>${reps.map((v) => `<div class="row" data-go="propietario/informe/${v.id}" style="cursor:pointer"><span>${fmtDT(v.closedAt)} · ${v.type === 'temporal' ? 'extra tras temporal' : 'ordinaria'}</span><span class="pill s-${v.status}">${VISIT_STATUS[v.status]}</span></div>`).join('') || '<div class="empty">Aún no hay informes.</div>'}
      </div>` : ''}`;
  }

  function levelHTML(b) {
    const lv = levelOf(b), au = authOf(b);
    const canSign = !CLOUD || (ME && ME.role === 'propietario');
    return `<h3>Nivel de revisión</h3>
      ${Object.entries(LEVELS).map(([k, L]) => `<label class="choice${lv === k ? ' on' : ''}"><input type="radio" name="ownerLevel" value="${k}"${lv === k ? ' checked' : ''}> <b>${L.label}</b><div class="muted">${L.desc}</div></label>`).join('')}
      <div class="actions"><button class="btn small" data-act="saveLevel" data-boat="${b.id}">Guardar nivel</button></div>
      ${lv === 'completa' ? `<div class="authbox">${au
        ? `<b>✅ Has autorizado subir a bordo</b><div class="muted">${esc(au.name || au.email || '')} · ${fmtDT(au.at)}</div><div class="muted">${esc(AUTH_TEXT)}</div>${canSign ? `<div class="actions"><button class="btn small ghost" data-act="revokeAuth" data-boat="${b.id}">Retirar autorización</button></div>` : ''}`
        : `<b>Falta tu autorización para subir a bordo.</b> Mientras tanto, tu barco se revisa solo desde el muelle.
           ${canSign ? `<label style="display:block;margin-top:8px"><input type="checkbox" id="authCheck" style="width:auto"> ${esc(AUTH_TEXT)}</label><div class="actions"><button class="btn small" data-act="grantAuth" data-boat="${b.id}">Autorizar</button></div>` : '<div class="muted">Solo el propietario puede autorizarlo, desde su cuenta.</div>'}`}</div>` : ''}`;
  }

  function prefsHTML(b) {
    const m = nextMonth();
    const dates = reviewDatesOfMonth(m);
    const halves = [dates.filter((d) => +d.slice(8) <= 15), dates.filter((d) => +d.slice(8) > 15)];
    const pr = prefsFor(b.id, m);
    const chosen = pr?.dates || [];
    const open = prefsOpen(m) || (ME ? ME.role !== 'propietario' : true);
    const opt = (list, i) => `<select data-prefhalf="${i}"${open ? '' : ' disabled'}><option value="">Me da igual (lo decide el puerto)</option>${list.map((d) => { const dt = new Date(d + 'T12:00'); return `<option value="${d}"${chosen.includes(d) ? ' selected' : ''}>${WEEKDAYS[dt.getDay()]} ${fmtDate(d)}</option>`; }).join('')}</select>`;
    return `<h3>Tus días de revisión · ${esc(monthLabel(m))}</h3>
      <p class="muted">${open ? `Puedes elegir hasta el ${fmtDate(prefsDeadline(m))}. Después el puerto cierra el calendario del mes.` : 'El plazo para elegir ha terminado: el calendario de ese mes ya está cerrado.'}</p>
      <label class="f">Primera quincena</label>${opt(halves[0], 0)}
      <label class="f">Segunda quincena</label>${opt(halves[1], 1)}
      ${open ? `<div class="actions"><button class="btn small" data-act="savePrefs" data-boat="${b.id}" data-month="${m}">Guardar mis días</button></div>` : ''}
      ${pr ? `<p class="muted">Guardado el ${fmtDT(pr.updatedAt)}.</p>` : ''}`;
  }

  function viewReport(id) {
    const v = visitById(id);
    if (!v || !v.closedAt) return '<div class="card empty">Informe no disponible.</div>';
    return `<div class="actions" style="margin:0 0 10px"><button class="btn ghost small" data-go="propietario">← Volver</button></div>` +
      renderReport({ visit: v, boat: boatById(v.boatId) || {}, port: S.port.name, workers: S.workers, quoted: S.quotes.some((x) => x.visitId === v.id),
        rateToken: (!CLOUD || (ME && ME.role === 'propietario')) ? (v.reportToken || v.id) : null, rated: !CLOUD && S.ratings.some((x) => x.visit_id === v.id) }, `data-act="quote" data-v="${v.id}"`);
  }
  function renderReport(r, quoteAttrs) {
    const v = r.visit, b = r.boat || {};
    const worker = (r.workers || []).find((w) => w.id === v.workerId);
    const hasIssue = v.points.some((p) => p.state !== 'observado');
    const mins = minutesBetween(v.startedAt, v.closedAt);
    const nivel = v.abordo ? `Revisión Completa: subiendo a bordo (solo exterior)${v.authSnapshot ? `, autorizada por ${esc(v.authSnapshot.name || v.authSnapshot.email || 'el propietario')} el ${fmtDT(v.authSnapshot.at)}` : ''}` : v.nivel === 'completa' ? 'Revisión desde el muelle (falta tu autorización para subir a bordo)' : v.nivel ? 'Revisión Básica: desde el muelle' : '';
    return `<div class="actions" style="margin:0 0 10px"><button class="btn ghost small" onclick="window.print()">Imprimir / PDF</button></div>
      <div class="card"><div class="report-head"><h1 style="margin:0">Informe de revisión visual</h1>
        <div><b>${esc(b.name)}</b> · atraque ${esc(b.berth)} · ${esc(r.port)}</div>
        <div class="muted">${fmtDate(v.date)} · de ${fmtTime(v.startedAt)} a ${fmtTime(v.closedAt)}${mins != null ? ` (${mins} min)` : ''} · ${v.type === 'temporal' ? 'Revisión extra tras temporal' : 'Revisión ordinaria'}</div>
        ${nivel ? `<div class="muted">${nivel}</div>` : ''}</div>
        ${worker ? `<div class="revby">${avatar(worker, 48)}<div><span class="muted">Revisado por</span><br><b>${esc(worker.name)}</b></div></div>` : ''}
        <p><span class="pill s-${v.status}">${hasIssue ? 'Hay puntos que requieren tu atención' : 'Sin anomalías visibles en los puntos revisados'}</span></p>
        ${v.points.map((p) => `<div class="point"><div style="display:flex;justify-content:space-between;gap:8px"><b>${esc(p.label)}</b><span class="pill s-${p.state}">${STATE_SHORT[p.state]}</span></div>
          ${p.note ? `<div>${esc(p.note)}</div>` : ''}
          <div class="photos">${p.photos.map((ph) => `<figure><img data-photo="${ph.id}" data-url="${esc(ph.url || '')}" alt=""><figcaption>${fmtDT(ph.takenAt)}${ph.geo ? ` · <a href="${mapsLink(ph.geo)}" target="_blank" rel="noopener">📍 ubicación</a>` : ''}</figcaption></figure>`).join('')}</div></div>`).join('')}
        ${hasIssue ? `<div class="actions">${r.quoted ? '<span class="pill s-hecha">Presupuesto pedido al puerto</span>' : `<button class="btn" ${quoteAttrs}>Pedir presupuesto al taller del puerto</button>`}</div>` : ''}
        ${r.rateToken ? `<div class="ratebox" id="rateBox" data-token="${esc(r.rateToken)}">${rateBoxHTML(r.rated)}</div>` : ''}
        <div class="disclaimer">Revisión visual de lo observado en esta visita. No es una inspección técnica, no incluye manipulación de equipos y no garantiza la ausencia de problemas no visibles. Las fotos se tomaron con la cámara de la aplicación en el momento indicado, con su hora y ubicación.</div>
      </div>`;
  }

  function rateBoxHTML(rated) {
    if (rated) return '<b>Gracias por tu valoración.</b> <span class="muted">Solo la ve la oficina del puerto y nos ayuda a mejorar.</span>';
    return `<b>¿Qué te ha parecido esta revisión?</b>
      <div class="starpick">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-act="pickStar" data-n="${n}" aria-label="${n} estrellas">☆</button>`).join('')}</div>
      <textarea id="rateComment" rows="2" placeholder="Comentario (opcional)"></textarea>
      <div class="actions"><button class="btn small" data-act="sendRating">Enviar valoración</button></div>
      <div class="muted">Tu nota y tu comentario solo los ve la oficina del puerto, no el revisor.</div>`;
  }
  async function fillRateBox() {
    const box = $('#rateBox'); if (!box || !CLOUD || box.dataset.checked) return;
    box.dataset.checked = '1';
    const r = await sb.rpc('get_report', { p_token: box.dataset.token });
    if (!r.error && r.data && r.data.rated) box.innerHTML = rateBoxHTML(true);
  }

  function shareBox(v) {
    if (!v.reportToken) return '';
    if (!CLOUD) return '<p class="muted">El enlace para el propietario funcionará cuando la app esté en la nube.</p>';
    const b = boatById(v.boatId) || {};
    const link = reportLink(v);
    const msg = encodeURIComponent(`Hola, te enviamos el informe de revisión visual de ${b.name} (${fmtDate(v.date)}): ${link}`);
    const phone = String(b.contact || '').replace(/\D/g, '');
    const mail = b.email ? `<p class="muted">✉️ El informe se envía automáticamente por correo a <b>${esc(b.email)}</b>.</p>` : '<p class="muted">Este barco no tiene correo del propietario: envía el informe con estos botones.</p>';
    return mail + `<div class="actions"><button class="btn ghost" data-act="copyLink" data-link="${esc(link)}">Copiar enlace del informe</button>
      <a class="btn ghost" target="_blank" rel="noopener" href="https://wa.me/${phone.length >= 9 ? (phone.length === 9 ? '34' + phone : phone) : ''}?text=${msg}">Enviar por WhatsApp</a></div>`;
  }

  // ---------- acciones ----------
  async function onPhoto(input) {
    const file = input.files[0]; if (!file) return;
    const v = visitById(input.dataset.v); const i = +input.dataset.photoFor;
    // Una web no puede bloquear del todo la galería: rechazamos fotos que no se acaban de hacer.
    const age = Date.now() - (file.lastModified || 0);
    if (age > 3 * 60 * 1000) { toast('Esa foto no se acaba de hacer. Hazla ahora con la cámara.', 3500); input.value = ''; return; }
    const g = await getGeo();
    if (!g && CLOUD) { toast(GEO_HELP, 7000); input.value = ''; return; }
    try {
      const blob = await compress(file);
      const id = uid(); const takenAt = new Date().toISOString();
      // Copia en el dispositivo (para subirla luego si no hay cobertura). Algunos navegadores no la permiten al abrir la app como archivo.
      let keptLocal = true;
      try { await putPhoto({ id, blob, takenAt, visitId: v.id }); } catch (_) { keptLocal = false; }
      if (!keptLocal) urlCache.set(id, URL.createObjectURL(blob));
      if (!keptLocal && !CLOUD) toast('Este navegador no guarda fotos al abrir la app como archivo. Prueba la versión publicada.', 4500);
      if (!v.startedAt) { v.startedAt = takenAt; v.status = 'en_curso'; }
      const ph = { id, takenAt, geo: geoOf(g) };
      if (CLOUD) { const url = await uploadBlob(blob, `${id}.jpg`); if (url) ph.url = url; else if (keptLocal) ph.pending = true; else { toast('No se pudo subir la foto. Revisa la conexión y repítela.', 4500); return; } }
      v.points[i].photos.push(ph);
      save(); route();
    } catch (e) { toast(e.message); }
  }

  function closeVisit(v) {
    const b = boatById(v.boatId);
    const missing = [];
    v.points.forEach((p) => {
      if (!p.state) missing.push(`«${p.label}»: sin marcar`);
      else if (p.state !== 'observado' && !p.note.trim()) missing.push(`«${p.label}»: falta descripción o motivo`);
      else if (p.state !== 'acceso_no_disponible' && !p.photos.length) missing.push(`«${p.label}»: falta la foto`);
    });
    // Si no se pudo acceder, basta una foto del motivo para todos esos puntos
    const access = v.points.filter((p) => p.state === 'acceso_no_disponible');
    if (access.length && !access.some((p) => p.photos.length)) missing.push('Haz una foto del motivo por el que no se pudo acceder');
    if (missing.length) { alertBox(missing); return; }
    const now = new Date().toISOString();
    v.closedAt = now; if (!v.startedAt) v.startedAt = now; v.reportToken = v.reportToken || token();
    getGeo().then((g) => { if (g && !v.endGeo) { v.endGeo = geoOf(g); save(); } });
    v.status = v.points.some((p) => p.state !== 'observado') ? 'con_incidencia' : 'hecha';
    v.points.filter((p) => p.state !== 'observado').forEach((p) => {
      S.incidents.push({ id: uid(), visitId: v.id, boatId: b.id, kind: p.state, pointLabel: p.label, text: p.note, createdAt: now, status: 'abierta', responsable: '', closedAt: null });
    });
    save();
    toast(v.status === 'hecha' ? 'Informe generado.' : 'Informe generado con incidencias. La oficina las verá en «Incidencias».', 3500);
    go('revisor/visita/' + v.id);
  }
  function alertBox(lines) {
    const app = $('#app');
    const box = document.createElement('div'); box.className = 'card'; box.style.borderColor = 'var(--bad)';
    box.innerHTML = '<h2 style="color:var(--bad)">Antes de cerrar falta:</h2>' + lines.map((l) => `<div>• ${esc(l)}</div>`).join('');
    app.appendChild(box); box.scrollIntoView({ behavior: 'smooth' });
  }

  // Columnas reconocidas en la lista de atraques del puerto (por el título de la columna)
  const CSV_COLS = {
    berth: /^(atraque|amarre|plaza|puesto|pantalan|n.?\s*atraque|berth)/, name: /^(nombre|barco|embarcacion|nombre.*barco)/, matricula: /^(matricula|folio|registro|n.?\s*matricula)/,
    model: /^(modelo|tipo)/, eslora: /^eslora/, owner: /^(propietario|titular|armador|dueno|cliente)/, contact: /^(telefono|movil|tlf|tel)/, email: /^(correo|e.?mail|mail)/, nivel: /^(nivel|modalidad)/,
  };
  const plain = (h) => String(h || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[ºª°]/g, '').trim();
  function importCSV(text) {
    const rows = text.replace(/^\uFEFF/, '').replace(/\r/g, '').split('\n').filter((l) => l.trim());
    if (!rows.length) return { error: 'El archivo está vacío.' };
    const n = (c) => rows[0].split(c).length;
    const sep = n(';') > n(',') && n(';') >= n('\t') ? ';' : n('\t') > n(',') ? '\t' : ',';
    const cells = rows.map((l) => l.split(sep).map((c) => c.trim().replace(/^"|"$/g, '').trim()));
    const head = cells[0].map(plain);
    const idx = {};
    if (head.some((h) => CSV_COLS.berth.test(h))) {
      Object.entries(CSV_COLS).forEach(([k, re]) => { const i = head.findIndex((h, j) => re.test(h) && !Object.values(idx).includes(j)); if (i >= 0) idx[k] = i; });
      cells.shift();
    } else ['berth', 'name', 'matricula', 'model', 'eslora', 'owner', 'contact', 'email', 'nivel'].forEach((k, i) => (idx[k] = i));
    if (idx.berth == null || idx.name == null) return { error: 'No encuentro las columnas «atraque» y «nombre». Revisa la primera fila.' };
    let added = 0, updated = 0, check = 0; const seen = {};
    cells.forEach((r) => {
      const get = (k) => (idx[k] != null ? r[idx[k]] || '' : '');
      const berth = normBerth(get('berth')), name = get('name');
      if (!berth || !name) return;
      const data = { berth, name, matricula: get('matricula'), model: get('model'), eslora: parseFloat(get('eslora').replace(',', '.')) || '', owner: get('owner'), contact: get('contact'), email: get('email').toLowerCase() };
      Object.keys(data).forEach((k) => { if (data[k] === '' && k !== 'name' && k !== 'berth') delete data[k]; });
      const ex = S.boats.find((b) => normBerth(b.berth) === berth);
      let why = '';
      if (seen[berth]) why = `El atraque ${berth} aparece dos veces en el Excel (${seen[berth]} y ${name}).`;
      else if (ex && ex.matricula && data.matricula && normMat(ex.matricula) !== normMat(data.matricula)) why = `La matrícula del Excel (${data.matricula}) no coincide con la registrada (${ex.matricula}).`;
      else if (ex && !(ex.matricula && data.matricula) && normName(ex.name) !== normName(name)) why = `El nombre del Excel (${name}) no coincide con el registrado (${ex.name}).`;
      seen[berth] = seen[berth] || name;
      let b = ex;
      if (why) { if (ex) { ex.revisar = why; check++; } else { b = { id: uid(), ...data, active: true, revisar: why }; S.boats.push(b); added++; check++; } }
      else if (ex) { Object.assign(ex, data); updated++; }
      else { b = { id: uid(), ...data, active: true }; S.boats.push(b); added++; }
      const nv = get('nivel'); if (b && !why && nv) setOpts(b.id, { nivel: /complet|bordo|int/i.test(nv) ? 'completa' : 'basica' });
    });
    return { added, updated, check };
  }
  function download(name, text, type = 'text/csv;charset=utf-8') {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + text], { type })); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  document.addEventListener('click', async (e) => {
    const g = e.target.closest('[data-go]');
    const a = e.target.closest('[data-act]');
    if (a) {
      e.preventDefault();
      const d = a.dataset; const v = d.v ? visitById(d.v) : null;
      switch (d.act) {
        case 'setState': { const p = v.points[+d.i]; p.state = d.s; save(); route(); break; }
        case 'startVisit': await startVisit(v); break;
        case 'pickStar': { const n = +d.n; a.parentElement.dataset.n = n; [...a.parentElement.children].forEach((x, i) => { x.textContent = i < n ? '★' : '☆'; x.classList.toggle('on', i < n); }); break; }
        case 'sendRating': {
          const box = $('#rateBox'); const n = +($('.starpick', box)?.dataset.n || 0);
          if (!n) { toast('Elige de 1 a 5 estrellas.'); break; }
          const comment = $('#rateComment').value.trim();
          if (CLOUD) { const r = await sb.rpc('rate_report', { p_token: box.dataset.token, p_stars: n, p_comment: comment }); if (r.error || !r.data) { toast('No se pudo enviar. Inténtalo más tarde.'); break; } }
          else { const vv = S.visits.find((x) => (x.reportToken || x.id) === box.dataset.token); if (vv) { S.ratings = S.ratings.filter((x) => x.visit_id !== vv.id); S.ratings.push({ visit_id: vv.id, worker_id: vv.workerId, boat_id: vv.boatId, stars: n, comment, created_at: new Date().toISOString() }); save(); } }
          box.innerHTML = rateBoxHTML(true); toast('¡Gracias!'); break;
        }
        case 'saveLevel': case 'grantAuth': case 'revokeAuth': {
          const b = boatById(d.boat); const lv = (document.querySelector('[name="ownerLevel"]:checked') || {}).value || levelOf(b);
          if (d.act === 'grantAuth' && !$('#authCheck')?.checked) { toast('Marca la casilla para autorizar.'); break; }
          const authorize = d.act === 'grantAuth' ? true : d.act === 'revokeAuth' ? false : null;
          if (CLOUD && ME.role === 'propietario') {
            const r = await sb.rpc('owner_set_options', { p_port: ME.port_id, p_boat: b.id, p_nivel: d.act === 'saveLevel' ? lv : levelOf(b), p_authorize: authorize });
            if (r.error) { toast(r.error.message); break; }
            await refresh(true);
          } else {
            const patch = { nivel: d.act === 'saveLevel' ? lv : levelOf(b) };
            if (authorize === true) patch.auth = { at: new Date().toISOString(), name: b.owner || '', email: b.email || '', via: 'app' };
            if (authorize === false) { patch.auth = null; patch.authRevokedAt = new Date().toISOString(); }
            setOpts(b.id, patch); save(); route();
          }
          toast(authorize === true ? 'Autorización guardada. Gracias.' : authorize === false ? 'Autorización retirada: tu barco se revisará desde el muelle.' : 'Nivel guardado.', 3500); break;
        }
        case 'clearCheck': { const b = boatById(d.id); delete b.revisar; save(); route(); break; }
        case 'approveSignup': await approveSignup(d.id); break;
        case 'rejectSignup': {
          if (!confirm('¿Rechazar esta alta?')) break;
          const sg = S.signups.find((x) => x.id === d.id); sg.status = 'rechazada';
          if (CLOUD) { const r = await sb.from('signups').update({ status: 'rechazada', decided_at: new Date().toISOString(), decided_by: ME.user.id }).eq('id', d.id); if (r.error) toast(r.error.message); } else save();
          route(); break;
        }
        case 'printPoster': {
          const link = signupLink(); const w = window.open('', '_blank'); if (!w) break;
          const q = window.qrcode(0, 'M'); q.addData(link); q.make();
          w.document.write(`<!DOCTYPE html><meta charset="utf-8"><title>Alta AMARRES</title><body style="font-family:system-ui,sans-serif;text-align:center;padding:40px;color:#14202b"><h1 style="color:#0f5c7a">${esc(S.port.name)}</h1><h2>Revisión de tu barco mientras no estás</h2><p style="font-size:20px">Escanea el código con la cámara del móvil y date de alta en un minuto.</p><div style="width:320px;margin:20px auto">${q.createSvgTag({ cellSize: 8, margin: 2, scalable: true })}</div><p style="font-size:13px;color:#5b6b78;word-break:break-all">${esc(link)}</p><p style="margin-top:30px;color:#5b6b78">AMARRES · revisiones visuales con fotos</p><script>setTimeout(()=>print(),300)<\/script></body>`);
          w.document.close(); break;
        }
        case 'delPhoto': { const p = v.points[+d.i]; p.photos = p.photos.filter((x) => x.id !== d.ph); await delPhoto(d.ph); save(); route(); break; }
        case 'noEntry': {
          const why = prompt('¿Por qué no pudiste subir a bordo?', 'Estado del mar / barco cerrado');
          if (why === null) break;
          v.points.forEach((p) => { if (p.zone === 'abordo') { p.state = 'acceso_no_disponible'; p.note = why.trim() || 'No se pudo subir a bordo'; } });
          save(); route(); toast('Puntos de a bordo marcados. Haz una foto del motivo y completa los del muelle.', 4000); break;
        }
        case 'closeVisit': closeVisit(v); break;
        case 'copyLink': { try { await navigator.clipboard.writeText(d.link); toast('Enlace copiado.'); } catch (_) { prompt('Copia el enlace:', d.link); } break; }
        case 'pubQuote': { const ok = await sb.rpc('request_quote', { p_token: d.token }); if (ok.error || !ok.data) toast('No se pudo enviar. Inténtalo más tarde.'); else { toast('Petición enviada al puerto.'); route(); } break; }
        case 'logout': await sb.auth.signOut(); location.hash = ''; location.reload(); break;
        case 'addMember': {
          const email = $('#mEmail').value.trim(), name = $('#mName').value.trim(), role = $('#mRole').value, boat = $('#mBoat').value;
          if (!email || !name) { toast('Pon correo y nombre.'); break; }
          if (role === 'propietario' && !boat) { toast('Elige el barco del propietario.'); break; }
          const r = await sb.rpc('add_member', { p_port: ME.port_id, p_email: email, p_role: role, p_name: name, p_boat_id: role === 'propietario' ? boat : null });
          if (r.error) toast(r.error.message);
          else if (r.data === 'no_registrado') toast('Esa persona aún no se ha registrado en la app. Pídele que entre y cree su cuenta con ese correo.', 5000);
          else { if (role === 'revisor' && !S.workers.some((w) => w.name === name)) { S.workers.push({ id: uid(), name }); save(); } toast('Añadido.'); route(); }
          break;
        }
        case 'removeMember': { if (!confirm('¿Quitar el acceso a esta persona?')) break; const r = await sb.rpc('remove_member', { p_port: ME.port_id, p_user: d.id }); if (r.error) toast(r.error.message); else route(); break; }
        case 'enterPort': ui.port = d.id; saveUI(); location.hash = d.view || 'oficina'; await start(); break;
        case 'createPort': {
          const n = $('#newPort').value.trim(); if (!n) break;
          const r = await sb.rpc('create_port', { p_name: n }); if (r.error) { toast(r.error.message); break; }
          ui.port = r.data; saveUI(); location.hash = 'oficina/ajustes'; await start(); toast('Puerto creado. Configúralo y añade a su oficina.', 4000); break;
        }
        case 'savePrefs': {
          const dates = [...document.querySelectorAll('[data-prefhalf]')].map((x) => x.value).filter(Boolean);
          if (CLOUD) {
            const r = await sb.rpc('set_preferences', { p_port: ME.port_id, p_boat: d.boat, p_month: d.month, p_dates: dates });
            if (r.error) { toast(r.error.message); break; }
            if (r.data === 'cerrado') { toast('El plazo para elegir ya ha terminado.'); break; }
            if (ME.role === 'propietario') { await refresh(true); toast('Tus días se han guardado.'); break; }
          }
          const pid = d.boat + ':' + d.month;
          const rec = { id: pid, boatId: d.boat, month: d.month, dates, updatedAt: new Date().toISOString() };
          const i = S.prefs.findIndex((x) => x.id === pid); if (i >= 0) S.prefs[i] = rec; else S.prefs.push(rec);
          if (CLOUD) { synced.prefs = synced.prefs || {}; synced.prefs[pid] = JSON.stringify(rec); }
          save(); route(); toast('Días guardados.'); break;
        }
        case 'toggleDay': {
          const k = d.day; const dt = new Date(k + 'T12:00');
          const isOn = reviewDatesOfMonth(monthOf(k)).includes(k);
          const def = S.port.reviewDays.includes(dt.getDay());
          S.port.dayOverrides = S.port.dayOverrides || {};
          if (!isOn === def) delete S.port.dayOverrides[k]; else S.port.dayOverrides[k] = !isOn;
          if (isOn && S.visits.some((v) => v.date === k && !v.closedAt)) toast('Ojo: ese día ya tiene revisiones planificadas. Muévelas o vuelve a planificar el mes.', 4500);
          save(); route(); break;
        }
        case 'gotoDate': ui.revDate = d.date; saveUI(); route(); break;
        case 'quote': {
          if (CLOUD) { const r = await sb.rpc('request_quote', { p_token: v.reportToken }); if (r.error || !r.data) toast('No se pudo enviar.'); else { toast('Petición enviada al puerto.'); dirty = false; await refresh(true); } break; }
          const issues = v.points.filter((p) => p.state === 'incidencia').map((p) => p.label + (p.note ? ': ' + p.note : '')).join(' · ') || 'Revisar puntos no comprobados';
          S.quotes.push({ id: uid(), visitId: v.id, boatId: v.boatId, text: issues, createdAt: new Date().toISOString(), status: 'pedido' });
          save(); route(); toast('Petición enviada al puerto.'); break;
        }
        case 'plan': { const r = planMonth(ui.month || monthOf(today())); save(); route(); toast(r.error || `${r.created} revisiones creadas${r.moved ? `, ${r.moved} movidas a la fecha elegida por el propietario` : ''}.`); break; }
        case 'temporal': {
          const b = boatById(d.id); const dt = new Date(); dt.setDate(dt.getDate() + 1);
          S.visits.push({ id: uid(), boatId: b.id, date: ymd(dt), type: 'temporal', workerId: S.workers[0]?.id || null, status: 'pendiente', points: null, startedAt: null, closedAt: null });
          save(); toast(`Extra tras temporal creada para ${b.name} el ${fmtDate(ymd(dt))}.`); break;
        }
        case 'editBoat': ui.editBoat = d.id; saveUI(); route(); break;
        case 'cancelEdit': ui.editBoat = null; saveUI(); route(); break;
        case 'delBoat': {
          if (S.visits.some((x) => x.boatId === d.id && x.closedAt)) { toast('Tiene informes guardados: desactívalo en lugar de borrarlo.', 3500); break; }
          S.boats = S.boats.filter((x) => x.id !== d.id); S.visits = S.visits.filter((x) => x.boatId !== d.id); ui.editBoat = null; saveUI(); save(); route(); break;
        }
        case 'csvTemplate': download('plantilla_atraques.csv', 'atraque;nombre;matrícula;modelo;eslora;propietario;teléfono;correo;nivel\nB-18;Mar Azul;7ª-VI-1-123-25;Bavaria 38;11.7;Nombre Apellido;600000000;propietario@ejemplo.com;basica\n'); break;
        case 'closeInc': { const i = S.incidents.find((x) => x.id === d.id); i.status = 'cerrada'; i.closedAt = new Date().toISOString(); save(); route(); break; }
        case 'quoteDone': { const q = S.quotes.find((x) => x.id === d.id); q.status = 'enviado'; save(); route(); break; }
        case 'exportBilling': {
          const P = S.port.prices;
          const lines = ['atraque;barco;propietario;nivel;cuota;extras_temporal;importe_extras;total'];
          const m = ui.month || monthOf(today());
          S.boats.filter((b) => b.active).forEach((b) => {
            const cuota = levelOf(b) === 'completa' ? P.completa : P.basica;
            const ex = S.visits.filter((x) => x.boatId === b.id && x.type === 'temporal' && monthOf(x.date) === m && x.closedAt).length;
            lines.push([b.berth, b.name, b.owner, levelOf(b), cuota, ex, ex * P.temporal, cuota + ex * P.temporal].join(';'));
          });
          download(`facturacion_${m}.csv`, lines.join('\n')); break;
        }
        case 'addWorker': { const n = $('#newWorker').value.trim(); if (n) { S.workers.push({ id: uid(), name: n }); save(); route(); } break; }
        case 'delWorker': { S.workers = S.workers.filter((w) => w.id !== d.id); save(); route(); break; }
        case 'addPoint': {
          const z = d.zone; const label = $(`[data-newpoint="${z}"]`).value.trim(); if (!label) break;
          S.port.checklist[z].push({ key: uid(), label }); save(); route(); break;
        }
        case 'delPoint': { S.port.checklist[d.zone].splice(+d.i, 1); save(); route(); break; }
        case 'backup': download(`amarres_copia_${today()}.json`, JSON.stringify(S, null, 1), 'application/json'); break;
        case 'reset': {
          if (CLOUD) { toast('En la versión en la nube no se puede borrar todo desde aquí.'); break; }
          if (!confirm('Se borrarán todos los datos y fotos de este navegador. ¿Seguro?')) break;
          localStorage.removeItem(KEY); await clearPhotos(); urlCache.clear(); load(); route(); break;
        }
      }
      return;
    }
    if (g) { e.preventDefault(); go(g.dataset.go); }
  });

  document.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.matches('[data-photo-for]')) return onPhoto(t);
    if (t.matches('[data-level]')) { const b = boatById(t.dataset.level); setOpts(b.id, { nivel: t.value }); save(); route(); if (t.value === 'completa' && !authOf(b)) toast('Para subir a bordo hace falta que el propietario lo autorice en la app.', 4500); return; }
    if (t.matches('[data-workerphoto]') && t.files[0]) {
      const w = workerById(t.dataset.workerphoto); const blob = await compress(t.files[0], 500);
      try { await putPhoto({ id: 'worker-' + w.id, blob, takenAt: new Date().toISOString() }); } catch (_) { /* sin almacenamiento local */ }
      urlCache.delete('worker-' + w.id); urlCache.set('worker-' + w.id, URL.createObjectURL(blob)); w.hasPhoto = true;
      if (CLOUD) { const u = await uploadBlob(blob, `revisor-${w.id}-${uid()}.jpg`); if (u) w.photoUrl = u; else toast('No se pudo subir la foto. Revisa la conexión.'); }
      save(); route(); toast('Foto guardada.'); return;
    }
    if (t.matches('[data-boat]')) {
      const b = boatById(t.dataset.boat); const f = t.dataset.field;
      b[f] = t.type === 'checkbox' ? t.checked : t.value; save(); route(); return;
    }
    if (t.matches('[data-visit]')) { const v = visitById(t.dataset.visit); v[t.dataset.field] = t.value; save(); route(); return; }
    if (t.matches('[data-inc]')) { const i = S.incidents.find((x) => x.id === t.dataset.inc); i[t.dataset.field] = t.value; save(); return; }
    if (t.matches('[data-note]')) { const v = visitById(t.dataset.v); v.points[+t.dataset.note].note = t.value; save(); return; }
    if (t.id === 'portSwitch') { ui.port = t.value; saveUI(); location.hash = ''; await start(); return; }
    if (t.id === 'monthPick') { ui.month = t.value; saveUI(); route(); return; }
    if (t.id === 'revDate') { ui.revDate = t.value; saveUI(); route(); return; }
    if (t.id === 'workerPick') { ui.worker = t.value; saveUI(); route(); return; }
    if (t.id === 'ownerPick') { ui.ownerBoat = t.value; saveUI(); route(); return; }
    if (t.matches('[data-port]')) {
      if (t.dataset.port === 'berthsByPantalan') {
        const o = {}; t.value.split(',').forEach((s) => { const [k, n] = s.split(':'); if (k && +n) o[k.trim().toUpperCase()] = Math.min(+n, 200); });
        S.port.berthsByPantalan = o;
      } else S.port[t.dataset.port] = t.type === 'number' ? +t.value : t.value;
      save(); route(); return;
    }
    if (t.matches('[data-reviewday]')) {
      const d = +t.dataset.reviewday; const set = new Set(S.port.reviewDays); t.checked ? set.add(d) : set.delete(d);
      S.port.reviewDays = [...set].sort(); save(); return;
    }
    if (t.matches('[data-price]')) { const k = t.dataset.price; S.port.prices[k] = t.type === 'checkbox' ? t.checked : +t.value; save(); return; }
    if (t.id === 'mapFile' && t.files[0]) { const blob = await compress(t.files[0], 2000); await putPhoto({ id: 'map', blob, takenAt: new Date().toISOString() }); urlCache.delete('map'); S.port.hasMap = true; if (CLOUD) { const u = await uploadBlob(blob, `plano-${uid()}.jpg`); if (u) S.port.mapUrl = u; } save(); toast('Plano guardado.'); return; }
    if (t.id === 'csvFile' && t.files[0]) {
      const r = importCSV(await t.files[0].text()); t.value = '';
      save(); route(); toast(r.error || `${r.added} barcos añadidos, ${r.updated} actualizados${r.check ? `, ${r.check} para revisar` : ''}.`, 5000); return;
    }
    if (t.id === 'restoreFile' && t.files[0]) {
      try { const d = JSON.parse(await t.files[0].text()); if (!d.port) throw 0; S = d; save(); route(); toast('Copia restaurada (sin fotos).'); } catch (_) { toast('Ese archivo no es una copia válida.'); }
    }
  });

  document.addEventListener('submit', (e) => {
    if (e.target.id !== 'boatForm') return;
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    f.berth = normBerth(f.berth); f.eslora = f.eslora ? +f.eslora : ''; f.email = (f.email || '').trim().toLowerCase();
    const dup = S.boats.find((b) => normBerth(b.berth) === f.berth && b.id !== ui.editBoat);
    if (dup) { toast(`El atraque ${f.berth} ya lo ocupa ${dup.name}.`); return; }
    if (ui.editBoat) Object.assign(boatById(ui.editBoat), f);
    else S.boats.push({ id: uid(), ...f, active: true });
    ui.editBoat = null; saveUI(); save(); route(); toast('Barco guardado.');
  });

  // ---------- nube ----------
  function rowsToState(rows) {
    const st = { version: 1, port: null, boats: [], workers: [], visits: [], incidents: [], quotes: [], prefs: [], boatopts: [] };
    synced = {}; KINDS.forEach((k) => (synced[k] = {})); synced.settings = {};
    rows.forEach((r) => {
      if (r.kind === 'settings') { st.port = r.data; synced.settings[r.id] = JSON.stringify(r.data); }
      else if (st[r.kind]) { st[r.kind].push(r.data); synced[r.kind][r.id] = JSON.stringify(r.data); }
    });
    if (S && S.signups) st.signups = S.signups;
    if (st.port) normalize(st); else { st.boatopts ||= []; st.ratings = []; st.signups ||= []; }
    return st;
  }
  async function fetchAll() {
    const r = await sb.from('items').select('kind,id,data').eq('port_id', ME.port_id);
    if (r.error) throw r.error;
    return r.data;
  }
  async function syncUp() {
    if (syncing) { clearTimeout(syncTimer); syncTimer = setTimeout(syncUp, 800); return; }
    syncing = true; dirty = false;
    try {
      await retryPending();
      const ups = [], dels = [];
      const portJson = JSON.stringify(S.port);
      if (synced.settings.port !== portJson) ups.push({ port_id: ME.port_id, kind: 'settings', id: 'port', data: S.port });
      KINDS.forEach((k) => {
        const seen = new Set();
        S[k].forEach((it) => { seen.add(it.id); const j = JSON.stringify(it); if (synced[k][it.id] !== j) ups.push({ port_id: ME.port_id, kind: k, id: it.id, data: it }); });
        Object.keys(synced[k]).forEach((id) => { if (!seen.has(id)) dels.push({ k, id }); });
      });
      if (ups.length) {
        const r = await sb.from('items').upsert(ups.map((u) => ({ ...u, updated_at: new Date().toISOString() })));
        if (r.error) throw r.error;
        ups.forEach((u) => { (u.kind === 'settings' ? synced.settings : synced[u.kind])[u.id] = JSON.stringify(u.data); });
      }
      for (const d of dels) {
        const r = await sb.from('items').delete().eq('port_id', ME.port_id).eq('kind', d.k).eq('id', d.id);
        if (r.error) throw r.error; delete synced[d.k][d.id];
      }
      setStatus(`Guardado en la nube · ${new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })} · ${ME.name || ME.user.email} (${ME.role})`);
    } catch (e) {
      dirty = true;
      setStatus('Sin conexión: los cambios se guardan en este móvil y se subirán al volver la cobertura.', true);
      clearTimeout(syncTimer); syncTimer = setTimeout(syncUp, 15000);
    } finally { syncing = false; }
  }
  async function refresh(force) {
    if (!ME || !ME.port_id || ((dirty || syncing) && !force)) return;
    try {
      const st = rowsToState(await fetchAll());
      if (st.port || ME.role === 'propietario') { if (!st.port) { st.port = S.port; normalize(st); } S = st; localStorage.setItem(KEY + '-cloud-' + ME.port_id, JSON.stringify(S)); if (!document.querySelector('input:focus, select:focus')) { route(); } }
    } catch (_) { /* sin red: seguimos con la copia local */ }
  }
  async function uploadBlob(blob, name) {
    try {
      const path = `${ME.port_id}/${name}`;
      const r = await sb.storage.from('fotos').upload(path, blob, { contentType: 'image/jpeg', upsert: true });
      if (r.error) throw r.error;
      return sb.storage.from('fotos').getPublicUrl(path).data.publicUrl;
    } catch (_) { return null; }
  }
  async function retryPending() {
    for (const v of S.visits) for (const p of v.points || []) for (const ph of p.photos) {
      if (!ph.pending) continue;
      const rec = await getPhoto(ph.id); if (!rec) continue;
      const url = await uploadBlob(rec.blob, `${ph.id}.jpg`);
      if (url) { ph.url = url; delete ph.pending; }
    }
  }

  function authView(msg) {
    $('#roleNav').hidden = true; setStatus('Versión en la nube · inicia sesión para continuar.');
    $('#app').innerHTML = `<div class="card" style="max-width:420px;margin:30px auto"><h1>Entrar en AMARRES</h1>
      ${msg ? `<p class="muted">${esc(msg)}</p>` : ''}
      <form id="loginForm"><label class="f">Correo</label><input name="email" type="email" required autocomplete="email">
      <label class="f">Contraseña (mínimo 6 caracteres)</label><input name="password" type="password" required minlength="6" autocomplete="current-password">
      <div class="actions"><button class="btn" name="mode" value="in">Entrar</button><button class="btn ghost" name="mode" value="up">Crear cuenta</button></div></form></div>`;
    $('#loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(e.target); const mode = e.submitter?.value;
      const creds = { email: f.get('email'), password: f.get('password') };
      if (mode === 'up' && /^https?:/.test(location.protocol)) creds.options = { emailRedirectTo: location.origin + location.pathname };
      const r = mode === 'up' ? await sb.auth.signUp(creds) : await sb.auth.signInWithPassword(creds);
      if (r.error) { toast(r.error.message, 4000); return; }
      if (mode === 'up' && !r.data.session) { authView('Te hemos enviado un correo para confirmar la cuenta. Ábrelo y vuelve a entrar.'); return; }
      start();
    });
  }
  const ROLE_LABEL = { oficina: 'Oficina', revisor: 'Revisor', propietario: 'Propietario', admin: 'Administrador' };
  async function fillMembers() {
    const box = $('#memberList'); if (!box) return;
    const r = await sb.rpc('list_members', { p_port: ME.port_id });
    if (r.error) { box.textContent = r.error.message; return; }
    box.innerHTML = r.data.map((m) => `<div class="row"><div><b>${esc(m.name)}</b> <span class="pill s-pendiente">${ROLE_LABEL[m.role]}</span><div class="muted">${esc(m.email)}${m.boats?.length ? ' · ' + m.boats.map((id) => esc(boatById(id)?.name || id)).join(', ') : ''}</div></div>
      <button class="btn small ghost" data-act="removeMember" data-id="${m.user_id}">Quitar</button></div>`).join('') || 'Nadie todavía.';
  }
  async function viewAdmin() {
    const app = $('#app');
    app.innerHTML = '<h1>Administración de AMARRES</h1><div class="card muted">Cargando puertos…</div>';
    const r = await sb.rpc('admin_overview');
    if (r.error) { app.innerHTML = `<div class="card">${esc(r.error.message)}</div>`; return; }
    const rows = r.data || [];
    const tot = (k) => rows.reduce((s, x) => s + Number(x[k] || 0), 0);
    app.innerHTML = `<h1>Administración de AMARRES</h1>
      <div class="kpis"><div class="kpi"><span class="muted">Puertos</span><b>${rows.length}</b></div>
        <div class="kpi"><span class="muted">Barcos con servicio</span><b>${tot('active_boats')}</b><span class="muted">de ${tot('boats')}</span></div>
        <div class="kpi"><span class="muted">Revisiones este mes</span><b>${tot('visits_done_month')} / ${tot('visits_month')}</b></div>
        <div class="kpi"><span class="muted">Incidencias abiertas</span><b>${tot('open_incidents')}</b></div></div>
      <div class="card" style="overflow-x:auto"><table><tr><th>Puerto</th><th>Barcos activos</th><th>Revisiones mes</th><th>Incidencias</th><th>Personas</th><th></th></tr>
        ${rows.map((x) => `<tr><td><b>${esc(x.name)}</b><div class="muted">desde ${new Date(x.created_at).toLocaleDateString('es-ES')}</div></td><td>${x.active_boats} / ${x.boats}</td><td>${x.visits_done_month} / ${x.visits_month}</td><td>${x.open_incidents}</td><td>${x.people}</td>
          <td><div style="display:flex;gap:4px;flex-wrap:wrap"><button class="btn small" data-act="enterPort" data-id="${x.port_id}" data-view="oficina">Oficina</button><button class="btn small ghost" data-act="enterPort" data-id="${x.port_id}" data-view="revisor">Revisor</button><button class="btn small ghost" data-act="enterPort" data-id="${x.port_id}" data-view="propietario">Propietario</button></div></td></tr>`).join('') || '<tr><td colspan="6" class="empty">Aún no hay puertos.</td></tr>'}</table></div>
      <div class="card"><h2>Nuevo puerto</h2><div class="actions" style="margin-top:0"><input id="newPort" placeholder="Nombre del puerto"><button class="btn" data-act="createPort">Crear</button></div>
        <p class="muted">Con los botones de cada puerto lo ves como lo vería su oficina, su revisor o un propietario. Dentro, arriba a la derecha puedes cambiar de vista y volver a Admin.</p>
        <p class="muted">Después de crear un puerto, entra como Oficina, ve a Ajustes y añade a su oficina (la persona tiene que haber creado antes su cuenta).</p>
        <div class="actions"><button class="btn small ghost" data-act="logout">Cerrar sesión</button></div></div>`;
  }
  function noPortView() {
    $('#roleNav').hidden = true;
    $('#app').innerHTML = `<div class="card" style="max-width:460px;margin:30px auto"><h1>Cuenta creada</h1>
      <p>Tu cuenta todavía no está asociada a ningún puerto. Pide a la oficina de tu puerto que te añada con este correo: <b>${esc(ME.user.email)}</b>. Después vuelve a entrar.</p>
      <div class="actions"><button class="btn" onclick="location.reload()">Volver a comprobar</button><button class="btn ghost" data-act="logout">Cerrar sesión</button></div></div>`;
  }
  function portSwitcher(options) {
    const el = $('#portName');
    if (options.length < 2) return;
    el.innerHTML = `<select id="portSwitch" style="width:auto;padding:3px 6px;font-size:13px">${options.map((o) => `<option value="${o.id}"${o.id === ME.port_id ? ' selected' : ''}>${esc(o.name)}${o.role ? ' · ' + ROLE_LABEL[o.role] : ''}</option>`).join('')}</select>`;
  }

  async function publicReport(tok) {
    $('#roleNav').hidden = true; $('#banner').hidden = true;
    const r = await sb.rpc('get_report', { p_token: tok });
    if (r.error || !r.data) { $('#app').innerHTML = '<div class="card empty">Este informe no existe o el enlace no es correcto.</div>'; return; }
    $('#portName').textContent = r.data.port;
    $('#app').innerHTML = renderReport({ ...r.data, rateToken: tok }, `data-act="pubQuote" data-token="${esc(tok)}"`);
    hydratePhotos($('#app'));
  }

  // ---------- alta del propietario (enlace o QR del puerto, sin cuenta) ----------
  async function signupView(code) {
    $('#roleNav').hidden = true; $('#banner').hidden = true;
    let portName = '';
    if (code === 'local') portName = S.port.name;
    else { const r = await sb.rpc('signup_port', { p_code: code }); portName = r.data || ''; }
    if (!portName) { $('#app').innerHTML = '<div class="card empty">Este enlace de alta no es válido. Pide uno nuevo a la oficina del puerto.</div>'; return; }
    $('#portName').textContent = portName;
    $('#app').innerHTML = `<div class="card" style="max-width:560px;margin:10px auto"><h1>Alta en el servicio de revisión de tu barco</h1>
      <p class="muted">${esc(portName)} revisa tu barco mientras no estás y te manda un informe con fotos por correo. Rellena tus datos y la oficina del puerto confirmará el alta.</p>
      <form id="signupForm">
        <label class="f">Nombre del barco</label><input name="boatName" required maxlength="120">
        <label class="f">Atraque (ej. B-18)</label><input name="berth" required maxlength="20">
        <label class="f">Matrícula</label><input name="matricula" maxlength="40">
        <label class="f">Tu nombre y apellidos</label><input name="ownerName" required maxlength="120" autocomplete="name">
        <label class="f">Tu correo (aquí recibirás los informes)</label><input name="email" type="email" required maxlength="120" autocomplete="email">
        <label class="f">Teléfono (opcional)</label><input name="phone" type="tel" maxlength="30" autocomplete="tel">
        <h3>Nivel de revisión</h3>
        ${Object.entries(LEVELS).map(([k, L]) => `<label class="choice${k === 'basica' ? ' on' : ''}"><input type="radio" name="nivel" value="${k}"${k === 'basica' ? ' checked' : ''}> <b>${L.label}</b><div class="muted">${L.desc}</div></label>`).join('')}
        <div id="authWrap" class="authbox" hidden><label><input type="checkbox" name="authorize" style="width:auto"> ${esc(AUTH_TEXT)}</label></div>
        <label style="display:block;margin-top:12px"><input type="checkbox" name="privacy" required style="width:auto"> Acepto que el puerto use estos datos solo para prestarme el servicio de revisión y enviarme los informes.</label>
        <div class="actions"><button class="btn">Enviar alta</button></div>
      </form></div>`;
    const form = $('#signupForm');
    form.addEventListener('change', () => {
      const lv = form.nivel.value; $('#authWrap').hidden = lv !== 'completa';
      form.querySelectorAll('.choice').forEach((c) => c.classList.toggle('on', c.querySelector('input').checked));
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      const data = { boatName: f.get('boatName'), berth: f.get('berth'), matricula: f.get('matricula'), ownerName: f.get('ownerName'), email: f.get('email'), phone: f.get('phone'), nivel: f.get('nivel'), authorize: f.get('nivel') === 'completa' && !!f.get('authorize'), privacy: !!f.get('privacy') };
      if (data.nivel === 'completa' && !data.authorize && !confirm('Has elegido la revisión Completa pero no has autorizado subir a bordo. Hasta que lo autorices, se revisará solo desde el muelle. ¿Enviar así?')) return;
      const btn = form.querySelector('button'); btn.disabled = true;
      let res = 'ok';
      if (code === 'local') { S.signups.push({ id: uid(), data, status: 'pendiente', created_at: new Date().toISOString() }); save(); }
      else { const r = await sb.rpc('submit_signup', { p_code: code, p_data: data }); res = r.error ? 'error' : r.data; }
      if (res !== 'ok') { btn.disabled = false; toast(res === 'faltan_datos' ? 'Revisa los datos: falta algo o el correo no es válido.' : 'No se pudo enviar. Inténtalo más tarde.', 4500); return; }
      $('#app').innerHTML = `<div class="card" style="max-width:560px;margin:10px auto"><h1>¡Recibido!</h1><p>Gracias, ${esc(data.ownerName)}. La oficina de ${esc(portName)} revisará tus datos y confirmará el alta de <b>${esc(data.boatName)}</b>.</p><p class="muted">Los informes te llegarán a <b>${esc(data.email)}</b>. Si quieres verlos también en la app, crea una cuenta con ese mismo correo.</p></div>`;
    });
  }

  let listenersOn = false;
  async function start() {
    if (!CLOUD) {
      load();
      window.addEventListener('hashchange', () => (/^#\/?alta\//.test(location.hash) ? signupView('local') : route()));
      if (/^#\/?alta\//.test(location.hash)) return signupView('local');
      route(); return;
    }
    if (!window.supabase) { setStatus('No se pudo cargar la conexión con la nube. Revisa internet y recarga.', true); return; }
    sb = sb || window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey);
    const pub = location.hash.match(/^#\/?informe\/([0-9a-f]{20,})/);
    if (pub) return publicReport(pub[1]);
    const alta = location.hash.match(/^#\/?alta\/([0-9a-z]{12,})/);
    if (alta) return signupView(alta[1]);
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return authView();
    try { await sb.rpc('claim_owner_boats'); } catch (_) { /* sin red */ }
    let mem, isAdmin = false;
    try {
      const [m, a] = await Promise.all([
        sb.from('members').select('port_id,role,name,ports(name)').eq('user_id', session.user.id),
        sb.from('platform_admins').select('user_id').eq('user_id', session.user.id),
      ]);
      if (m.error) throw m.error;
      mem = m.data.map((x) => ({ id: x.port_id, role: x.role, name: x.ports?.name || '', myName: x.name }));
      isAdmin = !!(a.data && a.data.length);
      localStorage.setItem(KEY + '-me', JSON.stringify({ mem, isAdmin }));
    } catch (e) {
      const c = JSON.parse(localStorage.getItem(KEY + '-me') || 'null');
      if (!c) { setStatus('Sin conexión. Conéctate a internet la primera vez.', true); return; }
      ({ mem, isAdmin } = c);
    }
    let options = mem;
    if (isAdmin) {
      const all = await sb.from('ports').select('id,name').order('created_at');
      const extra = (all.data || []).filter((p) => !mem.some((m) => m.id === p.id)).map((p) => ({ id: p.id, name: p.name, role: null }));
      options = [...mem, ...extra];
    }
    if (!options.length && !isAdmin) { ME = { user: session.user }; return noPortView(); }
    const chosen = options.find((o) => o.id === ui.port) || (isAdmin ? null : options[0]);
    ME = { user: session.user, isAdmin, port_id: chosen ? chosen.id : null, role: chosen ? (chosen.role || 'admin') : 'admin', name: chosen?.myName || '' };
    if (isAdmin && ME.role !== 'propietario') ME.role = chosen && chosen.role === 'revisor' ? 'revisor' : (chosen ? 'oficina' : 'admin');
    $('#roleNav').hidden = false;
    if (!listenersOn) {
      listenersOn = true;
      window.addEventListener('hashchange', route);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
      window.addEventListener('online', () => { dirty = true; syncUp(); });
      setInterval(refresh, 60000);
    }
    if (!ME.port_id) { S = normalize({ port: { name: 'AMARRES', reviewDays: [], berthsByPantalan: {} }, boats: [], workers: [], visits: [], incidents: [], quotes: [], prefs: [] }); setStatus(`Administrador · ${session.user.email}`); route(); return; }
    try {
      const rows = await fetchAll();
      if (!rows.length && ME.role !== 'propietario') {
        // Puerto nuevo: ajustes iniciales, sin barcos de ejemplo
        S = normalize({ version: 1, port: { name: chosen.name || 'Mi puerto', reviewDays: [1, 3, 5], prices: { basica: 30, completa: 30, temporal: 12, vatIncluded: true, vat: 21 }, berthsByPantalan: {}, checklist: DEFAULT_CHECKLIST, hasMap: false }, boats: [], workers: [], visits: [], incidents: [], quotes: [], prefs: [], boatopts: [] });
        synced = {}; KINDS.forEach((k) => (synced[k] = {})); synced.settings = {};
        save();
      } else {
        S = rowsToState(rows);
        if (!S.port) S.port = normalize({ port: { name: chosen.name, reviewDays: [], prices: {}, berthsByPantalan: {}, checklist: DEFAULT_CHECKLIST } }).port;
      }
      localStorage.setItem(KEY + '-cloud-' + ME.port_id, JSON.stringify(S));
    } catch (e) {
      const cached = localStorage.getItem(KEY + '-cloud-' + ME.port_id);
      if (!cached) { setStatus('Sin conexión y sin datos guardados en este dispositivo.', true); return; }
      S = normalize(JSON.parse(cached)); synced = {}; KINDS.forEach((k) => (synced[k] = {})); synced.settings = {};
      setStatus('Sin conexión: trabajando con la copia de este móvil.', true);
    }
    setStatus(`Conectado · ${ME.name || ME.user.email} · ${ROLE_LABEL[ME.role]}${isAdmin ? ' (admin)' : ''}`);
    ME.options = options;
    route();
  }
  start();
})();
