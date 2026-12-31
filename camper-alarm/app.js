'use strict';
const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const DAY = 864e5, KEEP = 3 * DAY, MAX_PHOTOS = 1000, STAY_GAP = 20000, LONG_STAY = 600000, IDLE_BLACK = 30000;

/* ---------- Einstellungen ---------- */
const DEF = { token: '', chat: '', cmd: true, beat: true, min: 60, exit: 30, entry: 0, rep: 5, pin: '', lens: '', move: true, armed: false, offset: 0, lastBeat: '', api: false, key: '', apiId: 0 };
let S = { ...DEF };
try { S = { ...DEF, ...JSON.parse(localStorage.getItem('camper') || '{}') }; } catch (e) {}
const save = () => { try { localStorage.setItem('camper', JSON.stringify(S)); } catch (e) {} };

/* ---------- Start: Browser oder App ---------- */
const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches;
if ('serviceWorker' in navigator) {
  const had = !!navigator.serviceWorker.controller, t0 = Date.now();
  navigator.serviceWorker.register('sw.js').catch(() => {});
  // Neue Version: kurz nach dem Start gleich neu laden, sonst gilt sie ab dem nächsten Start
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && Date.now() - t0 < 30000 && mode === 'off' && !S.armed) location.reload(); });
}

/* ---------- Hilfen ---------- */
let toastT;
function toast(t) { const d = document.createElement('div'); d.textContent = t; $('toast').replaceChildren(d); clearTimeout(toastT); toastT = setTimeout(() => $('toast').replaceChildren(), 4200); }
const p2 = n => String(n).padStart(2, '0');
const hm = t => { const d = new Date(t); return p2(d.getHours()) + ':' + p2(d.getMinutes()); };
const hms = t => hm(t) + ':' + p2(new Date(t).getSeconds());
const dmy = t => { const d = new Date(t); return p2(d.getDate()) + '.' + p2(d.getMonth() + 1) + '.' + d.getFullYear(); };
function dayName(t) { const a = new Date(); a.setHours(0, 0, 0, 0); return t >= +a ? 'Heute' : t >= a - DAY ? 'Gestern' : dmy(t).slice(0, 6); }
const coord = p => p.lat.toFixed(5) + ', ' + p.lon.toFixed(5);
const mapUrl = p => 'https://maps.apple.com/?ll=' + p.lat.toFixed(6) + ',' + p.lon.toFixed(6) + '&q=Camper';
function el(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
function icon(n) { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('class', 'i'); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#' + n); s.append(u); return s; }

/* ---------- Speicher für Aufnahmen ---------- */
let dbP;
function db() {
  return dbP || (dbP = new Promise((ok, no) => {
    const r = indexedDB.open('camper', 2);
    r.onupgradeneeded = v => {
      const d = r.result;
      if (v.oldVersion < 1) d.createObjectStore('ev', { keyPath: 'id' });
      const img = d.createObjectStore('img', { keyPath: 'id' });
      if (v.oldVersion === 1) r.transaction.objectStore('ev').openCursor().onsuccess = q => {
        const c = q.target.result; if (!c) return;
        const { full, face, ...m } = c.value; img.put({ id: m.id, full, face }); c.update({ ...m, serie: m.id }); c.continue();
      };
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => { dbP = null; no(r.error); };
  }));
}
async function tx(mode, stores, fn) {
  const d = await db();
  return new Promise((ok, no) => { const t = d.transaction(stores, mode), q = fn(...stores.map(n => t.objectStore(n))); t.oncomplete = () => ok(q && q.result); t.onerror = t.onabort = () => no(t.error); });
}
const evAll = () => tx('readonly', ['ev'], s => s.getAll());
const evGet = id => tx('readonly', ['ev'], s => s.get(id));
const evPut = e => tx('readwrite', ['ev'], s => s.put(e));
const evAdd = (e, im) => tx('readwrite', ['ev', 'img'], (s, i) => { s.put(e); i.put({ id: e.id, ...im }); });
const evDel = ids => tx('readwrite', ['ev', 'img'], (s, i) => { [].concat(ids).forEach(id => { s.delete(id); i.delete(id); }); });
const imgGet = id => tx('readonly', ['img'], s => s.get(id));
async function patchEv(id, o) { const e = await evGet(id); if (e) { Object.assign(e, o); await evPut(e); } }
async function purge() {
  const all = (await evAll()).sort((a, b) => b.t - a.t), old = all.filter((e, i) => e.t < Date.now() - KEEP || i >= MAX_PHOTOS).map(e => e.id);
  if (old.length) await evDel(old);
}
const toBlob = (c, q = .82) => new Promise(r => c.toBlob(r, 'image/jpeg', q));
const toBuf = async c => new Response(await toBlob(c)).arrayBuffer();

/* ---------- Kamera ---------- */
const vid = $('vid'), ov = $('ov');
let stream = null, camOk = false, camBusy = false, lastFrameT = 0, lastVidTime = -1, camFailSent = false;
const camSize = () => ({ width: { ideal: 1280 }, height: { ideal: 960 }, frameRate: { ideal: $('black').hidden ? 30 : 10 } });
function setRate() { const t = stream && stream.getVideoTracks()[0]; if (t && t.readyState === 'live' && t.applyConstraints) t.applyConstraints(camSize()).catch(() => {}); }
async function startCam() {
  if (camBusy) return; camBusy = true;
  try {
    if (stream) stream.getTracks().forEach(t => t.stop());
    const size = camSize();
    const get = v => navigator.mediaDevices.getUserMedia({ audio: false, video: v });
    try { stream = await get(S.lens ? { deviceId: { exact: S.lens }, ...size } : { facingMode: { ideal: 'environment' }, ...size }); }
    catch (e) { if (!S.lens || e.name === 'NotAllowedError') throw e; stream = await get({ facingMode: { ideal: 'environment' }, ...size }); }
    vid.srcObject = stream;
    await vid.play().catch(() => {});
    camOk = true; lastFrameT = Date.now(); lastVidTime = -1; camFailSent = false; prevGray = null;
    $('camMsg').hidden = true;
    fillLens();
  } catch (e) {
    camOk = false; $('camMsg').hidden = false;
    $('camMsgT').textContent = e.name === 'NotAllowedError' ? 'Die Kamera ist nicht erlaubt. Tippe auf «Kamera starten» und wähle «Erlauben».' : 'Die Kamera startet nicht. Schliesse andere Kamera-Apps und versuche es noch einmal.';
  }
  camBusy = false; paint();
}
async function fillLens() {
  const list = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput' && !/front|vorder|facetime/i.test(d.label));
  const s = $('sLens'); s.length = 1;
  list.forEach(d => s.add(new Option(d.label || 'Kamera', d.deviceId)));
  s.value = [...s.options].some(o => o.value === S.lens) ? S.lens : '';
  const tr = stream && stream.getVideoTracks()[0];
  $('camName').textContent = S.lens && tr && tr.label ? tr.label : 'Rückkamera';
}
vid.addEventListener('resize', () => { if (vid.videoWidth) $('cam').style.aspectRatio = vid.videoWidth + '/' + vid.videoHeight; });
function grab() {
  const c = document.createElement('canvas'); c.width = vid.videoWidth; c.height = vid.videoHeight;
  c.getContext('2d').drawImage(vid, 0, 0); return c;
}

/* ---------- Personenerkennung ---------- */
let model = null, modelErr = 0, modelLoading = false;
const script = u => new Promise((ok, no) => { const s = document.createElement('script'); s.src = u; s.onload = ok; s.onerror = no; document.head.append(s); });
function workerModel() {
  return new Promise((ok, no) => {
    if (!window.Worker || !window.OffscreenCanvas) return no(new Error('kein OffscreenCanvas'));
    const w = new Worker('worker.js'), open = new Map(); let n = 0;
    const fail = m => { clearTimeout(t); w.terminate(); open.forEach(o => o.no(new Error(m))); open.clear(); no(new Error(m)); };
    const t = setTimeout(() => fail('Worker antwortet nicht'), 60000);
    w.onerror = e => fail(e.message || 'Worker-Fehler');
    w.onmessage = ({ data: d }) => {
      if (d.type === 'ready') { clearTimeout(t); ok({ worker: true, stop: () => w.terminate(), detect: c => new Promise((ok, no) => { const id = ++n, k = setTimeout(() => { open.delete(id); no(new Error('Zeit abgelaufen')); }, 15000); open.set(id, { ok: r => { clearTimeout(k); ok(r); }, no: e => { clearTimeout(k); no(e); } }); const img = c.getContext('2d').getImageData(0, 0, c.width, c.height); w.postMessage({ id, img }, [img.data.buffer]); }) }); }
      else if (d.type === 'fail') fail(d.msg);
      else { const o = open.get(d.id); open.delete(d.id); if (o) d.type === 'err' ? o.no(new Error(d.msg)) : o.ok(d.r); }
    };
    w.postMessage({ type: 'load' });
  });
}
let workerBad = false;
async function loadModel() {
  if (modelLoading) return; modelLoading = true;
  while (!model) {
    try {
      if (!workerBad) { try { model = await workerModel(); modelErr = 0; break; } catch (e) { console.warn('Worker', e.message); workerBad = true; } }
      if (!window.tf) await script('tf.min.js');
      if (!window.cocoSsd) await script('coco-ssd.min.js');
      await tf.ready();
      const m = await cocoSsd.load({ base: 'lite_mobilenet_v2', modelUrl: 'modell.json' });
      const w = document.createElement('canvas'); w.width = 320; w.height = 240; w.getContext('2d').fillRect(0, 0, 320, 240);
      await m.detect(w);
      model = m; modelErr = 0;
    } catch (e) { console.warn('Modell', e); $('pModel').hidden = false; await sleep(8000); }
  }
  modelLoading = false; paint();
}
const small = document.createElement('canvas'), tiny = document.createElement('canvas');
tiny.width = 48; tiny.height = 36;
const tctx = tiny.getContext('2d', { willReadFrequently: true });
let prevGray = null, motionT = 0, detectT = 0, bright = 128, persons = [];
function look() {
  tctx.drawImage(vid, 0, 0, 48, 36);
  const d = tctx.getImageData(0, 0, 48, 36).data, g = new Float32Array(1728); let sum = 0;
  for (let i = 0; i < 1728; i++) { g[i] = d[i * 4] * .3 + d[i * 4 + 1] * .59 + d[i * 4 + 2] * .11; sum += g[i]; }
  bright = sum / 1728;
  let n = 0; if (prevGray) for (let i = 0; i < 1728; i++) if (Math.abs(g[i] - prevGray[i]) > 14) n++;
  prevGray = g;
  if (n > 14) motionT = Date.now();
}
// Genau das geprüfte Bild festhalten: Bis das Ergebnis da ist, kann die Person schon weg sein
const frame = document.createElement('canvas');
let frameT = 0;
function copy(c) { const o = document.createElement('canvas'); o.width = c.width; o.height = c.height; o.getContext('2d').drawImage(c, 0, 0); return o; }
const free = c => { if (c) c.width = c.height = 0; };
async function detect() {
  const W = vid.videoWidth, H = vid.videoHeight, k = 320 / Math.max(W, H);
  small.width = Math.round(W * k); small.height = Math.round(H * k);
  if (frame.width !== W || frame.height !== H) { frame.width = W; frame.height = H; }
  const g = small.getContext('2d', { willReadFrequently: true });
  if (mode === 'armed') { frame.getContext('2d').drawImage(vid, 0, 0); frameT = Date.now(); g.drawImage(frame, 0, 0, small.width, small.height); }
  else g.drawImage(vid, 0, 0, small.width, small.height);
  const r = await model.detect(small, 12, .3);
  detectT = Date.now();
  persons = r.filter(p => p.class === 'person').map(p => ({ s: p.score, x: p.bbox[0] / small.width, y: p.bbox[1] / small.height, w: p.bbox[2] / small.width, h: p.bbox[3] / small.height })).sort((a, b) => b.s - a.s);
}
let shown = [], shownT = 0;
function drawBoxes() {
  let hit = persons.filter(p => p.s * 100 >= S.min); const b = $('badge');
  // Einzelne Aussetzer überbrücken, damit die Markierung nicht flackert
  if (hit.length) { shown = hit; shownT = Date.now(); } else if (Date.now() - shownT < 1500) hit = shown;
  const cw = ov.clientWidth, ch = ov.clientHeight, dpr = Math.min(devicePixelRatio || 1, 2);
  if (cw && (ov.width !== Math.round(cw * dpr) || ov.height !== Math.round(ch * dpr))) { ov.width = Math.round(cw * dpr); ov.height = Math.round(ch * dpr); }
  const c = ov.getContext('2d'); c.clearRect(0, 0, ov.width, ov.height);
  b.hidden = !camOk; b.className = 'badge' + (hit.length ? ' hit' : '');
  b.textContent = hit.length ? (hit.length > 1 ? hit.length + ' Personen · ' : 'Person · ') + Math.round(hit[0].s * 100) + ' %' : 'Niemand erkannt';
  if (!vid.videoWidth) return;
  const k = Math.max(ov.width / vid.videoWidth, ov.height / vid.videoHeight), w = vid.videoWidth * k, h = vid.videoHeight * k, ox = (ov.width - w) / 2, oy = (ov.height - h) / 2;
  c.lineWidth = 3 * dpr; c.strokeStyle = '#ff453a';
  hit.forEach(p => { c.beginPath(); const a = [ox + p.x * w, oy + p.y * h, p.w * w, p.h * h]; c.roundRect ? c.roundRect(...a, 14 * dpr) : c.rect(...a); c.stroke(); });
}

/* ---------- Hauptschleife ---------- */
let hits = 0, best = null, collectUntil = 0, visit = null, touchT = Date.now(), stopped = false;
async function loop() {
  for (;;) {
    let wait = mode === 'armed' ? 700 : 400;
    try {
      const now = Date.now();
      if (camOk && vid.videoWidth && !document.hidden) {
        if (vid.currentTime !== lastVidTime) { lastVidTime = vid.currentTime; lastFrameT = now; }
        look();
        const lively = now - motionT < 8000 || collectUntil || hits || visit;
        const due = mode === 'armed' ? (visit && !collectUntil ? now - detectT > 900 : lively || now - detectT > 10000) : (!$('vHome').hidden && now - detectT > (now - touchT > 180000 ? 3000 : 150));
        if (model && due) {
          const armed = mode === 'armed';
          await detect(); modelErr = 0;
          if (armed && mode === 'armed') judge();
          if ($('black').hidden) drawBoxes();
          wait = mode === 'armed' ? 200 : 120;
        }
        $('pDark').hidden = bright > 22;
      }
    } catch (e) {
      console.warn(e);
      if (++modelErr === 6) { if (model && model.stop) { model.stop(); workerBad = true; } model = null; loadModel(); if (mode === 'armed') say('⚠️ Camper-Alarm: Die Personenerkennung ist ausgefallen und startet neu.'); }
      wait = 1000;
    }
    await sleep(wait);
  }
}
// Ein «Besuch» beginnt mit dem ersten Alarm und endet, wenn 20 s niemand zu sehen ist.
function judge() {
  const now = Date.now(), all = persons.filter(q => q.s * 100 >= S.min), p = all[0];
  if (visit) {
    if (p) {
      visit.seen = now;
      // Nach 10 min nur noch 1 Foto pro Minute, falls die App z. B. eine Jacke für eine Person hält
      const every = now - visit.start > LONG_STAY ? 60000 : S.rep * 1000;
      if (now - visit.last >= every - 300) { visit.last = now; record('alarm', { p, n: all.length, c: copy(frame), t: frameT }, visit).catch(console.warn); }
    } else if (now - visit.seen > STAY_GAP) { visit = null; hits = 0; }
    return;
  }
  if (p) {
    hits++;
    const v = p.s * Math.sqrt(p.w * p.h);
    if (!best || v > best.v) { if (best) free(best.c); best = { v, p, n: all.length, c: copy(frame), t: frameT }; }
    if (hits >= 2 && !collectUntil) collectUntil = now + 1500;
  } else { hits = Math.max(0, Math.min(hits, 2) - 1); if (!hits && !collectUntil) best = null; }
  if (collectUntil && now >= collectUntil) {
    const b = best; collectUntil = 0; best = null; hits = 0;
    if (b) { visit = { id: null, start: now, last: now, seen: now }; record('alarm', b, visit).catch(console.warn); }
  }
}
function crop(c, p) {
  const m = .12, W = c.width, H = c.height;
  const x = Math.max(0, (p.x - p.w * m) * W), y = Math.max(0, (p.y - p.h * m) * H);
  const w = Math.max(8, Math.min(W - x, p.w * (1 + 2 * m) * W)), h = Math.max(8, Math.min(H - y, p.h * (1 + 2 * m) * H));
  const k = Math.max(1, 480 / Math.max(w, h)), o = document.createElement('canvas');
  o.width = Math.round(w * k); o.height = Math.round(h * k);
  o.getContext('2d').drawImage(c, x, y, w, h, 0, 0, o.width, o.height); return o;
}
function thumb(c) {
  const o = document.createElement('canvas'), k = Math.max(320 / c.width, 320 / c.height); o.width = o.height = 320;
  o.getContext('2d').drawImage(c, (320 - c.width * k) / 2, Math.min(0, (320 - c.height * k) / 4), c.width * k, c.height * k); return o;
}
function stamp(c, t) {
  const g = c.getContext('2d'), f = Math.round(Math.max(c.width, c.height) / 38);
  g.font = '600 ' + f + 'px Figtree, sans-serif';
  const s = dmy(t) + '  ' + hms(t);
  g.fillStyle = 'rgba(0,0,0,.6)'; g.fillRect(0, c.height - f * 2, g.measureText(s).width + f * 2, f * 2);
  g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.fillText(s, f, c.height - f);
}
async function record(kind, b, v) {
  const id = b.t + '-' + Math.random().toString(36).slice(2, 6), first = !v || !v.id;
  if (v && first) v.id = id;
  const face = b.p ? crop(b.c, b.p) : null, th = thumb(face || b.c);
  stamp(b.c, b.t);
  const im = { full: await toBuf(b.c), face: face ? await toBuf(face) : null };
  const e = { id, serie: v ? v.id : id, first, t: b.t, kind, score: b.p ? Math.round(b.p.s * 100) : 0, n: b.n || 0, pos, thumb: await toBuf(th), state: S.token && S.chat ? 'offen' : 'lokal', due: kind === 'alarm' ? Math.max(b.t, (v ? v.start : b.t) + S.entry * 1000) : b.t };
  free(b.c); free(face); free(th);
  // Alarm wurde inzwischen ausgeschaltet
  if (kind === 'alarm' && mode !== 'armed') { if (first) e.state = 'entschärft'; else return; }
  // Klemmt der Speicher, direkt senden
  try { await evAdd(e, im); } catch (x) { console.warn('Speicher', x); if (e.state === 'offen') await sendEv(e, im); return; }
  pending = true; renderLog(); flush(); if (first || Math.random() < .1) purge().catch(() => {});
}

/* ---------- Telegram ---------- */
let teleErr = '';
async function tg(method, body, signal) {
  const form = body instanceof FormData;
  const r = await fetch('https://api.telegram.org/bot' + S.token.trim() + '/' + method, { method: 'POST', body: form ? body : JSON.stringify(body || {}), headers: form ? undefined : { 'Content-Type': 'application/json' }, signal });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) { const e = new Error(j.description || 'HTTP ' + r.status); e.code = j.error_code || r.status; e.retry = j.parameters && j.parameters.retry_after; throw e; }
  return j.result;
}
async function say(text, quiet, extra) {
  if (!S.token || !S.chat) return false;
  try { await tg('sendMessage', { chat_id: S.chat, text, disable_notification: !!quiet, ...extra }); teleErr = ''; paint(); return true; }
  catch (e) { teleErr = e.message; paint(); return false; }
}
const place = p => p ? '📍 ' + coord(p) + ' (±' + Math.round(p.acc) + ' m, ' + hm(p.t) + ')\n' + mapUrl(p) : '📍 Kein GPS';
async function sendEv(e, im) {
  const cap = (e.kind !== 'alarm' ? '📷 Foto aus dem Camper' : (e.first ? '🚨 ' : '🔴 Noch da: ') + (e.n > 1 ? e.n + ' Personen' : 'Person') + (e.first ? ' im Camper' : '') + ' (' + e.score + ' %)') + '\n🕒 ' + dmy(e.t) + ', ' + hms(e.t);
  const f = new FormData(), jpg = b => new Blob([b], { type: 'image/jpeg' });
  f.append('chat_id', S.chat);
  if (im.face && e.first) {
    f.append('media', JSON.stringify([{ type: 'photo', media: 'attach://full', caption: cap }, { type: 'photo', media: 'attach://face' }]));
    f.append('full', jpg(im.full), 'camper.jpg'); f.append('face', jpg(im.face), 'person.jpg');
    await tg('sendMediaGroup', f);
  } else { f.append('caption', cap); f.append('photo', jpg(im.full), 'camper.jpg'); await tg('sendPhoto', f); }
}
let flushing = false, holdUntil = 0, pending = true;
async function flush() {
  if (flushing || !pending || !S.token || !S.chat || Date.now() < holdUntil) return; flushing = true;
  try {
    pending = false;
    const all = (await evAll()).filter(e => e.state === 'offen'), open = all.filter(e => e.due <= Date.now());
    if (all.length > open.length) pending = true;
    // Erste Alarmfotos vor den Folgebildern, Neues vor Altem
    open.sort((a, b) => (b.first ? 1 : 0) - (a.first ? 1 : 0) || b.t - a.t);
    for (const e of open.slice(0, 4)) {
      const now = await evGet(e.id); if (!now || now.state !== 'offen') continue;
      const im = await imgGet(e.id); if (!im) { await patchEv(e.id, { state: 'lokal' }); continue; }
      try { await sendEv(e, im); await patchEv(e.id, { state: 'gesendet' }); teleErr = ''; renderLog(); }
      catch (x) { teleErr = x.message; pending = true; holdUntil = Date.now() + (x.retry ? x.retry * 1000 : 10000); break; }
    }
    if (open.length > 4) pending = true;
  } catch (e) { console.warn(e); pending = true; }
  flushing = false; paint();
}
let pollCtl = null, pollPause = false;
async function poll() {
  for (;;) {
    if (!S.cmd || !S.token || !S.chat || pollPause || document.hidden) { await sleep(1500); continue; }
    try {
      pollCtl = new AbortController(); const kill = setTimeout(() => pollCtl.abort(), 65000);
      const ups = await tg('getUpdates', { offset: S.offset, timeout: 50, allowed_updates: ['message'] }, pollCtl.signal).finally(() => clearTimeout(kill));
      for (const u of ups) {
        S.offset = u.update_id + 1; save();
        const m = u.message;
        if (m && String(m.chat.id) === String(S.chat) && Date.now() / 1000 - m.date < 600) await command((m.text || '').trim().toLowerCase().replace(/^\//, '').split(/[@\s]/)[0]);
      }
    } catch (e) { if (e.name !== 'AbortError' && e.code) { teleErr = e.code === 409 ? 'Ein anderes Gerät benutzt denselben Bot.' : e.message; paint(); } await sleep(12000); }
  }
}
async function command(c) {
  if (c === 'scharf') {
    if (mode === 'armed') return say('🛡 Alarm ist schon scharf.');
    if (!camOk || !model) return say('⚠️ Geht nicht: ' + (camOk ? 'Die Erkennung lädt noch.' : 'Die Kamera läuft nicht.'));
    if (mode === 'off') arm(S.exit);
  }
  else if (c === 'aus') { if (mode === 'armed') disarm(true); else { if (mode === 'exit') disarm(true); say('Alarm ist aus.'); } }
  else if (c === 'foto') { if (camOk && vid.videoWidth) snap(); else say('⚠️ Die Kamera läuft nicht.'); }
  else if (c === 'status') say(statusText());
  else if (c === 'start' || c === 'hilfe') say('Befehle: /scharf, /aus, /foto, /status');
}
/* ---------- Kurzbefehle über die eigene Netlify-API ---------- */
const newKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
const apiUrl = d => location.origin + '/api/alarm?k=' + S.key + (d ? '&do=' + d : '');
async function apiGet() {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 9000);
  try { const r = await fetch(apiUrl(), { cache: 'no-store', signal: c.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); } finally { clearTimeout(t); }
}
async function apiPoll() {
  for (;;) {
    await sleep(20000);
    if (!S.api || !S.key || document.hidden) continue;
    try {
      const k = S.key, m = await apiGet();
      if (k !== S.key || !m.id || m.id === S.apiId) continue;
      S.apiId = m.id; save();
      if (m.age < 600000) await command(m.cmd === 'wechseln' ? (mode === 'off' ? 'scharf' : 'aus') : m.cmd);
    } catch (e) {}
  }
}
const statusText = () => (mode === 'armed' ? '🛡 Alarm ist scharf.' : 'Alarm ist aus.') + '\nKamera: ' + (camOk ? 'läuft' : 'aus') + (camOk && bright <= 22 ? ', aber zu dunkel' : '') + '\nErkennung: ' + (model ? 'bereit' : 'lädt') + '\n' + place(pos);
const snap = () => record('foto', { c: grab(), t: Date.now(), p: null });

/* ---------- Standort ---------- */
let pos = null, anchor = null, far = 0, moveT = 0, gpsErr = false;
function locate() {
  return new Promise(r => {
    if (!navigator.geolocation) { gpsErr = true; return r(null); }
    navigator.geolocation.getCurrentPosition(g => { pos = { lat: g.coords.latitude, lon: g.coords.longitude, acc: g.coords.accuracy, t: Date.now() }; gpsErr = false; paint(); r(pos); }, () => { gpsErr = true; paint(); r(null); }, { enableHighAccuracy: true, timeout: 25000, maximumAge: 5000 });
  });
}
function dist(a, b) { const k = Math.PI / 180, x = (b.lon - a.lon) * k * Math.cos((a.lat + b.lat) / 2 * k), y = (b.lat - a.lat) * k; return Math.hypot(x, y) * 6371000; }
async function gpsTick() {
  const p = await locate();
  if (mode !== 'armed' || !p || p.acc > 150) return;
  if (!anchor) { anchor = p; return; }
  if (!S.move) return;
  if (dist(anchor, p) > Math.max(200, 2 * (anchor.acc + p.acc))) {
    if (++far >= 2 && Date.now() - moveT > 110000) { if (await say('🚨 Der Camper bewegt sich! ' + Math.round(dist(anchor, p)) + ' m vom Standort entfernt.\n' + place(p))) moveT = Date.now(); }
  } else far = 0;
}

/* ---------- Scharf / Unscharf ---------- */
let mode = 'off', countI = 0, lock = null, bar = null;
async function wake() { try { if (navigator.wakeLock && !document.hidden && (!lock || lock.released)) lock = await navigator.wakeLock.request('screen'); } catch (e) {} }
function arm(delay) {
  if (!camOk) return toast('Starte zuerst die Kamera.');
  if (!model) return toast('Die Erkennung lädt noch. Warte einen Moment.');
  stopBar();
  if (delay > 0) {
    mode = 'exit'; const end = Date.now() + delay * 1000;
    const step = () => { const n = Math.ceil((end - Date.now()) / 1000); if (n <= 0) return goArmed(); armLabel('Scharf in ' + n + ' s · abbrechen'); };
    show('home'); step(); countI = setInterval(step, 250);
    if ($('armFill').animate) bar = $('armFill').animate([{ clipPath: 'inset(0 100% 0 0 round 99px)' }, { clipPath: 'inset(0 0% 0 0 round 99px)' }], { duration: delay * 1000, fill: 'forwards' });
    $('armFill').hidden = false;
  } else goArmed();
  paint();
}
function stopBar() { clearInterval(countI); if (bar) bar.cancel(); bar = null; $('armFill').hidden = true; }
const armLabel = t => { $('armTxt').textContent = $('armTxt2').textContent = t; };
async function tellArmed(text) { for (let i = 0; i < 20 && mode === 'armed' && S.token && S.chat; i++) { if (await say(text)) return; await sleep(6000); } }
function goArmed(text) {
  stopBar(); closePin(); $('detail').hidden = true;
  mode = 'armed'; S.armed = true; save();
  hits = 0; best = null; collectUntil = 0; visit = null; anchor = null; far = 0; moveT = 0;
  show('home'); black(true); wake(); gpsTick(); paint();
  tellArmed(text || '🛡 Alarm ist scharf.');
}
async function disarm(quiet) {
  const was = mode; stopBar(); closePin();
  mode = 'off'; S.armed = false; save(); collectUntil = 0; best = null; hits = 0; visit = null; black(false); paint();
  if (was === 'armed') say('Alarm ist aus.');
  if (!quiet) toast(was === 'exit' ? 'Abgebrochen.' : 'Alarm ist aus.');
  try { for (const e of await evAll()) if (e.state === 'offen' && e.kind === 'alarm' && e.due > Date.now()) await patchEv(e.id, { state: 'entschärft' }); } catch (e) {}
  renderLog();
}
function black(on) { const chg = $('black').hidden === on; $('black').hidden = !on; if (chg) setRate(); document.documentElement.style.overflow = on ? 'hidden' : ''; if (!on) { touchT = Date.now(); if (logStale) renderLog(); } }

/* ---------- Code ---------- */
let pinIn = '', pinOk = null;
function guard(fn) { if (mode === 'armed' && S.pin) { pinOk = fn; pinIn = ''; $('stars').textContent = ''; $('pinBox').hidden = false; } else fn(); }
function closePin() { $('pinBox').hidden = true; pinOk = null; pinIn = ''; }
let pinMiss = 0, pinBlock = 0;
function key(k) {
  if (k === 'Zurück') return closePin();
  if (Date.now() < pinBlock) return toast('Zu viele Versuche. Warte 30 Sekunden.');
  pinIn = k === '⌫' ? pinIn.slice(0, -1) : pinIn + k;
  $('stars').textContent = '•'.repeat(pinIn.length);
  if (pinIn.length < S.pin.length) return;
  if (pinIn === S.pin) { const f = pinOk; pinMiss = 0; closePin(); f(); }
  else { pinIn = ''; $('stars').textContent = ''; toast('Falscher Code.'); if (++pinMiss >= 5) { pinMiss = 0; pinBlock = Date.now() + 30000; } }
}

/* ---------- Anzeige ---------- */
function show(v) {
  $('vHome').hidden = v === 'set'; $('vSet').hidden = v !== 'set';
  $('nCam').className = v === 'home' ? 'on' : ''; $('nLog').className = v === 'log' ? 'on' : ''; $('nSet').className = v === 'set' ? 'on' : '';
  if (v === 'log') $('logH').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' }); else scrollTo(0, 0);
}
function paint() {
  const a = mode === 'armed', t = S.token && S.chat;
  if (mode !== 'exit') armLabel(a ? 'Scharf · ausschalten' : 'Scharf stellen'); $('bArm').className = 'big' + (a ? ' on' : '');
  $('camCard').className = 'card' + (a ? ' dark' : ''); $('camChip').textContent = !camOk ? 'Kamera aus' : a ? 'Scharf' : 'Live';
  if (camOk && !model) { $('badge').hidden = false; $('badge').className = 'badge'; $('badge').textContent = 'Erkennung lädt …'; }
  if (model) $('pModel').hidden = true;
  $('pGps').hidden = !!pos || !gpsErr;
  $('pTele').hidden = !!t && !teleErr; $('pTele').textContent = t ? 'Telegram-Fehler' : 'Telegram einrichten';
}
let onlyAlarm = false, urls = [], logRun = 0, logStale = false, logMax = 40;
const STATE = { offen: 'Telegram ausstehend', gesendet: 'An Telegram gesendet', lokal: 'Nur auf dem iPhone', 'entschärft': 'Rechtzeitig entschärft' };
const title = e => e.kind === 'alarm' ? (e.n > 1 ? e.n + ' Personen erkannt' : 'Person erkannt') : 'Testfoto';
const fotos = n => n === 1 ? '1 Foto' : n + ' Fotos';
function visits(all) {
  const m = new Map();
  all.sort((a, b) => a.t - b.t).forEach(e => { const k = e.serie || e.id; m.has(k) ? m.get(k).push(e) : m.set(k, [e]); });
  return [...m.values()].sort((a, b) => b[0].t - a[0].t);
}
const gState = g => { const o = g.filter(e => e.state === 'offen').length; return o ? o + ' von ' + g.length + ' ausstehend' : STATE[g[0].state]; };
const span = g => hms(g[0].t) + (g.length > 1 ? ' bis ' + hms(g[g.length - 1].t) : '');
async function renderLog() {
  if (!$('black').hidden) { logStale = true; return; }
  logStale = false;
  const run = ++logRun; let all = [];
  try { all = visits((await evAll()).filter(e => e.t > Date.now() - KEEP && (!onlyAlarm || e.kind === 'alarm'))); } catch (e) {}
  if (run !== logRun) return;
  urls.forEach(u => URL.revokeObjectURL(u)); urls = [];
  const box = $('log'); box.replaceChildren();
  if (!all.length) { box.append(el('div', 'empty', onlyAlarm ? 'Keine Alarme in den letzten 3 Tagen.' : 'Noch keine Aufnahmen. Sobald der Alarm scharf ist und jemand erkannt wird, erscheint das Foto hier.')); return; }
  all.slice(0, logMax).forEach(g => {
    const e = g[0], c = el('button', 'card' + (e.kind === 'alarm' ? ' dark' : '')), top = el('div', 'top'), tab = el('div', 'tab'), chip = el('span', 'chip'), b = el('div', 'bod ev'), im = el('img'), x = el('div');
    chip.append(icon(e.kind === 'alarm' ? 'person' : 'snap'), hm(e.t)); tab.append(chip);
    top.append(tab, el('span', 'r', dayName(e.t) + ' · ' + fotos(g.length)));
    if (e.thumb) { const u = URL.createObjectURL(new Blob([e.thumb], { type: 'image/jpeg' })); urls.push(u); im.src = u; }
    im.alt = '';
    x.append(el('div', 't', title(e)), el('div', 's', e.pos ? coord(e.pos) : 'Kein GPS'), el('div', 's', gState(g)));
    b.append(im, x); c.append(top, b); c.onclick = () => openEv(g); box.append(c);
  });
  if (all.length > logMax) { const m = el('button', 'pill', 'Mehr zeigen'); m.style.margin = '0 auto 14px'; m.onclick = () => { logMax += 40; renderLog(); }; box.append(m); }
  box.append(el('p', 'foot', 'Fotos werden nach 3 Tagen gelöscht (höchstens ' + MAX_PHOTOS + ' Stück).'));
}
let dUrls = [], dRun = 0;
async function openEv(g) {
  const run = ++dRun, e = g[0];
  dUrls.forEach(u => URL.revokeObjectURL(u)); dUrls = [];
  const img = (b, alt) => { const i = el('img'), u = URL.createObjectURL(new Blob([b], { type: 'image/jpeg' })); dUrls.push(u); i.src = u; i.alt = alt; return i; };
  const hd = el('div', 'hd'), x = el('button', 'rnd'); x.setAttribute('aria-label', 'Schliessen'); x.append(icon('x')); x.onclick = () => { dRun++; $('detail').hidden = true; };
  hd.append(el('span', '', title(e)), x);
  const b = el('div', 'btns');
  if (e.pos) { const a = el('a', 'pill', 'In Karten öffnen'); a.href = mapUrl(e.pos); a.target = '_blank'; a.rel = 'noopener'; b.append(a); }
  const del = el('button', 'pill', 'Löschen'); let sure = false;
  del.onclick = () => { if (!sure) { sure = true; del.textContent = 'Wirklich löschen?'; return; } guard(async () => { await evDel(g.map(q => q.id)); dRun++; $('detail').hidden = true; renderLog(); }); };
  b.append(del);
  const list = el('div'), more = el('button', 'pill', 'Weitere Fotos'); let at = 0;
  const load = async () => {
    more.hidden = true;
    for (const q of g.slice(at, at + 12)) {
      const im = await imgGet(q.id).catch(() => null); if (run !== dRun) return;
      if (im) { list.append(img(im.full, 'Kamerabild ' + hms(q.t))); if (im.face && q === e) list.append(img(im.face, 'Ausschnitt der Person')); }
    }
    at += 12; more.hidden = at >= g.length;
  };
  more.onclick = load; more.style.color = '#fff'; more.hidden = true;
  $('detailIn').replaceChildren(hd, el('p', '', dmy(e.t) + ', ' + span(g) + ' · ' + fotos(g.length)), el('p', '', e.pos ? coord(e.pos) + ' (±' + Math.round(e.pos.acc) + ' m)' : 'Kein GPS'), el('p', '', gState(g)), b, list, more);
  $('detail').hidden = false; $('detail').scrollTop = 0; load();
}

/* ---------- Einstellungen verdrahten ---------- */
function bindSettings() {
  const txt = (id, k, f) => { $(id).value = S[k]; $(id).onchange = () => { S[k] = f ? f($(id).value) : $(id).value.trim(); $(id).value = S[k]; save(); teleErr = ''; paint(); }; };
  txt('sToken', 'token'); txt('sChat', 'chat');
  $('sToken').addEventListener('change', () => { S.offset = 0; save(); });
  $('sPin').value = S.pin; $('sPin').onchange = () => { const v = $('sPin').value.replace(/\D/g, ''); if (v && v.length < 4) { $('sPin').value = S.pin; return toast('Der Code braucht mindestens 4 Ziffern.'); } S.pin = $('sPin').value = v; save(); };
  [['sExit', 'exit'], ['sEntry', 'entry'], ['sRep', 'rep']].forEach(([id, k]) => { $(id).value = S[k]; $(id).onchange = () => { S[k] = +$(id).value; save(); }; });
  [['sCmd', 'cmd'], ['sBeat', 'beat'], ['sMove', 'move']].forEach(([id, k]) => { $(id).checked = S[k]; $(id).onchange = () => { S[k] = $(id).checked; save(); }; });
  const mv = () => $('minV').textContent = S.min + ' %'; $('sMin').value = S.min; mv(); $('sMin').oninput = () => { S.min = +$('sMin').value; mv(); save(); };
  const apiShow = () => { $('sApi').checked = S.api; $('apiBtns').hidden = !S.api; };
  apiShow();
  $('sApi').onchange = async () => {
    if (!$('sApi').checked) { S.api = false; save(); return apiShow(); }
    if (!S.key) S.key = newKey();
    try { const m = await apiGet(); S.apiId = m.id || 0; S.api = true; toast('Bereit. Kopier jetzt eine Adresse.'); }
    catch (e) { S.api = false; toast(/404/.test(e.message) ? 'API nicht gefunden (404). Auf GitHub fehlt api/alarm.js oder netlify.toml.' : /HTTP/.test(e.message) ? 'Die API meldet einen Fehler (' + e.message + '). Schau in Netlify unter Logs.' : 'Die API antwortet nicht. Prüf die Internetverbindung.'); }
    save(); apiShow();
  };
  const copyUrl = async (d, n) => { try { await navigator.clipboard.writeText(apiUrl(d)); toast('Adresse für «' + n + '» kopiert.'); } catch (e) { prompt('Adresse kopieren:', apiUrl(d)); } };
  [['aScharf', 'scharf', 'Scharf'], ['aAus', 'aus', 'Aus'], ['aWechsel', 'wechseln', 'Wechseln']].forEach(([id, d, n]) => { $(id).onclick = () => copyUrl(d, n); });
  let keySure = 0;
  $('aNeu').onclick = () => { if (Date.now() - keySure > 5000) { keySure = Date.now(); return toast('Alte Kurzbefehle gehen dann nicht mehr. Nochmals tippen zum Erneuern.'); } keySure = 0; S.key = newKey(); S.apiId = 0; save(); toast('Neue Adressen erstellt.'); };
  $('sLens').onchange = () => { S.lens = $('sLens').value; save(); startCam(); };
  $('bShow').onclick = () => { const p = $('sToken').type === 'password'; $('sToken').type = p ? 'text' : 'password'; $('bShow').textContent = p ? 'Token verbergen' : 'Token zeigen'; };
  $('bFind').onclick = async () => {
    if (!S.token) return toast('Trag zuerst den Bot-Token ein.');
    pollPause = true; if (pollCtl) pollCtl.abort(); await sleep(300);
    try {
      const m = (await tg('getUpdates', { timeout: 0 })).map(u => u.message).filter(Boolean).pop();
      if (!m) toast('Keine Nachricht gefunden. Schreib deinem Bot zuerst «Hallo».');
      else { S.chat = $('sChat').value = String(m.chat.id); save(); toast('Gefunden: ' + (m.chat.title || m.chat.first_name || S.chat)); }
    } catch (e) { toast(e.code === 401 || e.code === 404 ? 'Der Token stimmt nicht.' : 'Telegram antwortet nicht: ' + e.message); }
    pollPause = false; paint();
  };
  $('bTest').onclick = async () => {
    if (!S.token || !S.chat) return toast('Token und Chat-ID fehlen noch.');
    if (await say('✅ Camper-Alarm ist verbunden.\nBefehle: /scharf, /aus, /foto, /status')) { toast('Nachricht ist angekommen.'); tg('setMyCommands', { commands: [['scharf', 'Alarm einschalten'], ['aus', 'Alarm ausschalten'], ['foto', 'Aktuelles Foto'], ['status', 'Zustand und Standort']].map(([command, description]) => ({ command, description })) }).catch(() => {}); }
    else toast('Hat nicht geklappt: ' + teleErr);
  };
}

/* ---------- App starten ---------- */
function boot() {
  bindSettings();
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Zurück', '0', '⌫'].forEach(k => { const b = el('button', /\d/.test(k) ? '' : 'p', k); if (k === '⌫') b.setAttribute('aria-label', 'Löschen'); b.onclick = () => key(k); $('keys').append(b); });
  $('nCam').onclick = () => show('home'); $('nLog').onclick = () => show('log'); $('nSet').onclick = () => guard(() => show('set'));
  $('pTele').onclick = () => guard(() => { show('set'); if (teleErr) toast('Telegram: ' + teleErr); });
  $('bCam').onclick = () => { startCam(); locate(); };
  $('bSnap').onclick = () => { if (!camOk || !vid.videoWidth) return toast('Starte zuerst die Kamera.'); snap(); toast(S.token && S.chat ? 'Testfoto geht an Telegram.' : 'Testfoto gespeichert.'); };
  $('bArm').onclick = () => { if (mode === 'exit') disarm(); else if (mode === 'armed') guard(() => disarm()); else { if (!S.token || !S.chat) toast('Telegram fehlt noch. Fotos bleiben nur auf dem iPhone.'); arm(S.exit); } };
  $('bFilter').onclick = () => { onlyAlarm = !onlyAlarm; $('bFilter').className = 'rnd' + (onlyAlarm ? ' on' : ''); $('bFilter').setAttribute('aria-pressed', onlyAlarm); renderLog(); toast(onlyAlarm ? 'Nur Alarme' : 'Alle Aufnahmen'); };
  // «click» statt «touch», damit derselbe Tipp nicht den Knopf darunter trifft
  $('black').onclick = () => black(false); $('black').onkeydown = () => black(false);
  addEventListener('pointerdown', () => { touchT = Date.now(); wake(); }, true);
  addEventListener('scroll', () => { touchT = Date.now(); }, { passive: true });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (mode === 'armed' && S.token && S.chat) fetch('https://api.telegram.org/bot' + S.token + '/sendMessage', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: S.chat, text: '⚠️ Die Camper-App wurde verlassen oder das iPhone gesperrt. Der Alarm pausiert.' }) }).catch(() => {});
    } else { wake(); prevGray = null; const tr = stream && stream.getVideoTracks()[0]; if (stream && (!tr || tr.readyState !== 'live')) startCam(); else if (stream) vid.play().catch(() => {}); if (mode === 'armed') say('Die Camper-App läuft wieder, der Alarm ist scharf.', true); }
  });

  setInterval(() => {
    if (mode === 'armed' && $('black').hidden && Date.now() - touchT > IDLE_BLACK) { closePin(); $('detail').hidden = true; show('home'); black(true); }
    flush();
    // Kamera hängt: neu starten, sonst melden
    if (!document.hidden && (camOk || (mode === 'armed' && stream)) && !camBusy && Date.now() - lastFrameT > 12000) {
      if (mode === 'armed' && !camFailSent && Date.now() - lastFrameT > 30000) { camFailSent = true; say('⚠️ Camper-Alarm: Die Kamera liefert kein Bild mehr.'); }
      const keep = lastFrameT, sent = camFailSent; startCam().then(() => { if (!camOk) { lastFrameT = keep; camFailSent = sent; } });
    }
    const d = new Date();
    if (S.beat && mode === 'armed' && d.getHours() === 9 && S.lastBeat !== dmy(+d)) { const old = S.lastBeat; S.lastBeat = dmy(+d); save(); say('Guten Morgen, im Camper ist alles in Ordnung.\n' + statusText(), true).then(ok => { if (!ok) { S.lastBeat = old; save(); } }); }
  }, 3000);
  setInterval(() => { if (!document.hidden) gpsTick(); }, 120000);
  setInterval(() => { purge().then(renderLog).catch(() => {}); }, 3600000);

  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  purge().catch(() => {}).then(renderLog);
  paint(); wake(); loadModel(); loop(); poll(); apiPoll();
  startCam().then(locate);
  // Nach einem Neustart von selbst wieder scharf
  if (S.armed) (async () => { const t0 = Date.now(); let told = false; for (;;) { if (!S.armed || mode !== 'off') return; if (camOk && model) { goArmed('🛡 Die Camper-App wurde neu gestartet, der Alarm ist wieder scharf.'); return; } if (!told && Date.now() - t0 > 60000) { told = true; say('⚠️ Die Camper-App wurde neu gestartet, aber die Kamera oder Erkennung läuft nicht. Der Alarm ist NICHT aktiv.'); } await sleep(1000); } })();
}

/* ---------- Los ---------- */
if (!standalone) {
  $('install').hidden = false;
  let ev;
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); ev = e; $('androidInstall').hidden = false; });
  $('androidInstall').onclick = () => ev && ev.prompt();
} else {
  $('app').hidden = false;
  boot();
}
