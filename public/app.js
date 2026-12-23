// Page logic: live wall, archive with a shared clock, calendar, PTZ and clip download.
import { t as tr, lang, applyTexts, setLang } from '/i18n.js';

const $ = id => document.getElementById(id),
  DAY = 86400;
const post = (url, data) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
const cfg = await (await fetch('/api/config')).json();
(function keepAlive() {
  const ws = new WebSocket(`ws://${location.host}/alive`); // the program ends when its last page is closed
  ws.onclose = () => setTimeout(keepAlive, 1000);
})();
setLang(cfg.lang);
applyTexts();
document.documentElement.style.setProperty('--ar', cfg.aspect);

// ---------- setup and settings ----------
function openSetup(cancel) {
  const d = $('setup'),
    f = d.querySelector('form'),
    err = d.querySelector('.err'),
    go = d.querySelector('.primary');
  if (cfg.host) f.host.value = cfg.host;
  if (cfg.user) f.user.value = cfg.user;
  d.querySelector('.cancel').hidden = !cancel;
  d.querySelector('.cancel').onclick = () => d.close();
  d.oncancel = e => {
    if (!cancel) e.preventDefault();
  };
  f.onsubmit = async e => {
    e.preventDefault();
    go.disabled = true;
    go.textContent = tr('connecting');
    err.textContent = '';
    let why = 'server';
    try {
      why = (await (await post('/api/setup', { host: f.host.value, user: f.user.value, password: f.password.value })).json()).error;
    } catch {}
    if (!why) return location.reload();
    go.disabled = false;
    go.textContent = tr('connect');
    err.textContent = tr('err_' + why);
  };
  d.showModal();
  (f.host.value ? f.password : f.host).focus();
}
function openSettings() {
  const d = $('settings'),
    box = $('camList'),
    err = d.querySelector('.err');
  box.textContent = '';
  err.textContent = '';
  const rows = cfg.cameras.map(c => {
    const r = document.createElement('div');
    r.className = 'row';
    const n = document.createElement('span');
    n.textContent = c.id;
    const name = document.createElement('input');
    name.type = 'text';
    name.maxLength = 60;
    name.value = c.localName;
    name.placeholder = c.recorderName || String(c.id);
    name.setAttribute('aria-label', tr('name') + ' ' + c.id);
    const check = (text, on) => {
      const l = document.createElement('label'),
        i = document.createElement('input');
      i.type = 'checkbox';
      i.checked = on;
      l.append(i, text);
      r.append(l);
      return i;
    };
    r.append(n, name);
    const show = check(tr('show'), !c.hidden),
      ptz = check(tr('rotates'), c.ptz);
    box.append(r);
    return { id: c.id, name, show, ptz };
  });
  $('other').onclick = () => {
    d.close();
    openSetup(true);
  };
  d.querySelector('.cancel').onclick = () => d.close();
  d.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    const o = {};
    for (const r of rows) o[r.id] = { name: r.name.value, hidden: !r.show.checked, ptz: r.ptz.checked };
    try {
      if (!(await post('/api/cameras', o)).ok) throw 0;
      location.reload();
    } catch {
      err.textContent = tr('err_server');
    }
  };
  d.showModal();
}
$('opt').onclick = openSettings;
if (!cfg.configured) {
  $('opt').hidden = true;
  openSetup(false);
  await new Promise(() => {});
} // the page reloads after setup

// Only the window opened last plays video, so forgotten windows do not multiply the streams.
const windows = new BroadcastChannel('cam-viewer');
windows.onmessage = () => {
  windows.close();
  window.close(); // works for app windows; otherwise the notice below stays
  st.mode = 'parked';
  asleep = true;
  release();
  tiles.forEach(t => stopTile(t));
  liveSync();
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
  $('parked').querySelector('button').onclick = () => location.reload();
  $('parked').oncancel = e => e.preventDefault();
  $('parked').showModal();
};
windows.postMessage('opened');

const C = cfg.cameras.filter(c => !c.hidden);
const PER_PAGE = 4,
  PAGES = Math.max(1, Math.ceil(C.length / PER_PAGE));
const st = {
  cam: 0,
  page: 0,
  mode: 'live',
  hd: localStorage.hd === '1',
  hd1: localStorage.hd1 !== '0',
  snd: false,
  date: today(),
  T: null,
  paused: false,
  recs: C.map(() => []),
  m: [null, null],
  exp: false,
};
function today() {
  const d = new Date();
  return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
}
const p2 = n => String(Math.floor(n)).padStart(2, '0');
const hms = s => p2(s / 3600) + ':' + p2((s / 60) % 60) + ':' + p2(s % 60);

// ---------- player: fragmented MP4 through MediaSource ----------
function find(u8, s) {
  const c = [...s].map(x => x.charCodeAt(0));
  outer: for (let i = 0; i < u8.length - 4; i++) {
    for (let j = 0; j < 4; j++) if (u8[i + j] !== c[j]) continue outer;
    return i;
  }
  return -1;
}
const hx = b => b.toString(16).padStart(2, '0').toUpperCase();
// The codec is read from the stream itself, so H.264 and H.265 may be mixed freely.
function mimeOf(u8) {
  let h = find(u8, 'hev1');
  if (h >= 0) u8.set([104, 118, 99, 49], h); // Safari accepts H.265 only as hvc1
  const c = [];
  let i;
  if ((i = find(u8, 'avcC')) >= 0) c.push('avc1.' + hx(u8[i + 5]) + hx(u8[i + 6]) + hx(u8[i + 7]));
  else if ((i = find(u8, 'hvcC')) >= 0) c.push('hvc1.' + (u8[i + 5] & 31) + '.6.L' + u8[i + 16] + '.B0');
  else c.push('unknown');
  if (find(u8, 'mp4a') >= 0) c.push('mp4a.40.2');
  return `video/mp4; codecs="${c.join(',')}"`;
}
async function fetchReader(url, signal) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw Error(r.status);
  return r.body.getReader();
}
function wsReader(url, signal) {
  const ws = new WebSocket('ws://' + location.host + url),
    q = [];
  let wake = null,
    end = false;
  ws.binaryType = 'arraybuffer';
  const poke = () => {
    wake?.();
    wake = null;
  };
  ws.onmessage = e => {
    q.push(new Uint8Array(e.data));
    poke();
  };
  ws.onclose = () => {
    end = true;
    poke();
  };
  signal.addEventListener('abort', () => {
    end = true;
    q.length = 0;
    ws.close();
    poke();
  });
  return {
    async read() {
      while (!q.length && !end) await new Promise(r => (wake = r));
      return q.length ? { value: q.shift() } : { done: true };
    },
  };
}
class Player {
  constructor(video, url, live, onEnd) {
    Object.assign(this, { video, live, onEnd, dead: false, started: false });
    this.ac = new AbortController();
    this.ms = new MediaSource();
    this.src = URL.createObjectURL(this.ms);
    video.src = this.src;
    this.run(url).catch(e => {
      if (!this.dead) this.finish(e);
    });
  }
  async run(url) {
    const v = this.video;
    await new Promise(r => this.ms.addEventListener('sourceopen', r, { once: true }));
    const rd = this.live ? wsReader(url, this.ac.signal) : await fetchReader(url, this.ac.signal);
    let head = new Uint8Array(0),
      sb = null,
      t0 = performance.now();
    const wd = setInterval(() => {
      if (performance.now() - t0 > 15000) this.ac.abort();
    }, 2000);
    this.wd = wd;
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      t0 = performance.now();
      let chunk = value;
      if (!sb) {
        // wait for the complete header
        const n = new Uint8Array(head.length + value.length);
        n.set(head);
        n.set(value, head.length);
        head = n;
        const m = find(head, 'moof');
        if (m < 0) continue;
        const mime = mimeOf(head.subarray(0, m));
        if (!MediaSource.isTypeSupported(mime)) throw Object.assign(Error('Unsupported ' + mime), { codec: true });
        sb = this.sb = this.ms.addSourceBuffer(mime);
        chunk = head;
      }
      await this.append(chunk);
      const b = v.buffered;
      if (!b.length) continue;
      const s = b.start(0),
        e = b.end(b.length - 1);
      if (!this.started && e - s > 0.25) {
        this.started = true;
        v.currentTime = s;
        this.base = s;
        if (!st.paused || this.live) v.play().catch(() => {});
      }
      if (this.live && this.started) {
        if (e - v.currentTime > 2.5 || v.currentTime < b.start(b.length - 1)) v.currentTime = Math.max(s, e - 0.4);
      }
      if (v.currentTime - s > 40) await this.op(() => sb.remove(0, v.currentTime - 20));
    }
    clearInterval(wd);
    if (this.dead) return;
    if (!sb || this.live) throw Error('stream ended');
    this.ms.endOfStream();
    await new Promise(r => {
      if (v.ended) r();
      else v.addEventListener('ended', r, { once: true });
    });
    if (!this.dead) this.finish();
  }
  op(f) {
    return new Promise((r, j) => {
      this.sb.addEventListener('updateend', r, { once: true });
      try {
        f();
      } catch (e) {
        j(e);
      }
    });
  }
  async append(c) {
    for (;;) {
      try {
        return await this.op(() => this.sb.appendBuffer(c));
      } catch (e) {
        if (e.name !== 'QuotaExceededError' || this.dead) throw e;
        await new Promise(r => setTimeout(r, 1000));
        const t = this.video.currentTime;
        if (t > 5) await this.op(() => this.sb.remove(0, t - 3));
      }
    }
  }
  get pos() {
    return this.started ? Math.max(0, this.video.currentTime - this.base) : 0;
  }
  finish(e) {
    const f = this.onEnd;
    this.stop();
    f(e);
  }
  stop() {
    if (this.dead) return;
    this.dead = true;
    clearInterval(this.wd);
    this.ac.abort();
    URL.revokeObjectURL(this.src);
    this.video.removeAttribute('src');
    this.video.load();
  }
}

// ---------- tiles ----------
const tiles = C.map(({ id, name, ptz }, i) => {
  const el = document.createElement('div');
  el.className = 't';
  el.innerHTML = '<video playsinline muted></video><video playsinline muted></video><video playsinline muted></video><i></i><b></b>';
  el.querySelector('b').textContent = name;
  el.onclick = () => {
    if (!st.cam) setCam(i + 1);
  };
  el.ondblclick = () => {
    if (st.cam) setCam(0);
  };
  $('wall').append(el);
  const [v, lo, hi] = el.querySelectorAll('video'),
    t = { i, id, name, ptz, el, v, note: el.querySelector('i'), p: null, lo: { v: lo, hd: 0 }, hi: { v: hi, hd: 1 } };
  v.addEventListener('playing', () => (t.note.textContent = ''));
  for (const L of [t.lo, t.hi])
    L.v.addEventListener('playing', () => {
      L.ok = true;
      L.fail = false;
      liveSync();
    });
  return t;
});
const paged = () => tiles.slice(st.page * PER_PAGE, (st.page + 1) * PER_PAGE);
const shown = () => (st.cam ? [tiles[st.cam - 1]] : paged());
function stopTile(t, note = '') {
  t.p?.stop();
  t.p = null;
  t.seg = null;
  t.note.textContent = note;
}
const isHd = () => (st.cam ? st.hd1 : st.hd); // remembered separately for the wall and for a single camera
const audioOn = () => (st.cam && st.snd ? 1 : 0);
// Live video has two layers: the light stream shows up at once, HD covers it when ready.
// The number of streams stays small: only the current page is loaded, at most one HD stream is kept
// warm after switching, and everything stops when the window is hidden or the archive is open for long.
const WARM = 60000,
  noCodec = new Set();
let warm = null,
  warmTimer = 0,
  asleep = false,
  sleepTimer = 0;
function openLayer(t, L) {
  clearTimeout(L.timer);
  L.timer = 0;
  L.ok = false;
  const key = t.id + '/' + L.hd;
  L.p = new Player(L.v, `/stream?ch=${t.id}&hd=${L.hd}${noCodec.has(key) ? '&tc=1' : ''}`, true, e => {
    L.p = null;
    L.ok = false;
    if (e?.codec && cfg.canTranscode && !noCodec.has(key)) {
      noCodec.add(key);
      openLayer(t, L);
      return;
    } // this browser cannot play the codec: ask for H.264
    L.fail = e?.codec ? 'codec' : 'signal';
    L.timer = setTimeout(() => {
      L.timer = 0;
      liveSync();
    }, 3000);
    liveSync();
  });
}
function closeLayer(L) {
  clearTimeout(L.timer);
  L.timer = 0;
  L.p?.stop();
  L.p = null;
  L.ok = L.fail = false;
}
function liveSync() {
  const live = st.mode === 'live',
    page = paged(),
    s = shown();
  for (const t of tiles) {
    const on = !asleep && page.includes(t),
      main = on && live && isHd() && s.includes(t);
    const hi = main || (on && warm === t) || (on && live && !st.cam && t.hi.ok && !t.lo.ok); // keep HD until the light stream is back
    const lo = on && !(main && !st.cam && t.hi.ok);
    for (const [L, want] of [
      [t.lo, lo],
      [t.hi, hi],
    ])
      if (!want) closeLayer(L);
      else if (!L.p && !L.timer) openLayer(t, L);
    paint(t);
  }
}
function keepWarm(t) {
  clearTimeout(warmTimer);
  warm = t;
  warmTimer = setTimeout(() => {
    warm = null;
    liveSync();
  }, WARM);
}
function sleepLater(on) {
  clearTimeout(sleepTimer);
  if (on)
    sleepTimer = setTimeout(() => {
      asleep = true;
      liveSync();
    }, WARM);
  else asleep = false;
}
document.addEventListener('visibilitychange', () => {
  sleepLater(document.hidden || st.mode !== 'live');
  liveSync();
});
function paint(t) {
  const live = st.mode === 'live',
    a = isHd() ? [t.hi, t.lo] : [t.lo, t.hi],
    L = a.find(x => x.ok),
    cur = live ? (L || t.lo).v : t.v;
  for (const v of [t.v, t.lo.v, t.hi.v]) {
    v.classList.toggle('v', v === cur);
    v.muted = !(v === cur && audioOn() && t.i === st.cam - 1);
  }
  if (live)
    t.note.textContent = L
      ? ''
      : [t.lo.fail, t.hi.fail].includes('codec')
        ? tr('noCodec')
        : t.lo.fail || t.hi.fail
          ? tr('noSignal')
          : tr('connecting');
}
function startPlay(t, seg, from) {
  stopTile(t, tr('loading'));
  t.seg = seg;
  t.from = from;
  const key = t.id + '/play';
  t.p = new Player(
    t.v,
    `/play?ch=${t.id}&date=${st.date}&from=${Math.floor(from)}&to=${seg[1]}${noCodec.has(key) ? '&tc=1' : ''}`,
    false,
    e => {
      t.p = null;
      if (e?.codec && cfg.canTranscode && !noCodec.has(key)) {
        noCodec.add(key);
        startPlay(t, seg, from);
        return;
      }
      seg.done = true;
      seg.bad = e && (e.codec ? 'noCodec' : 'playFailed');
    },
  );
}

// ---------- archive: one clock for all cameras ----------
const segAt = (i, T) => st.recs[i].find(s => T >= s[0] && T < s[1]);
function tick() {
  if (st.mode !== 'arch' || st.T == null) return;
  const act = shown().filter(t => t.p),
    lead = act.find(t => t.p.started);
  if (lead) st.T = lead.from + lead.p.pos;
  if (!st.paused) {
    for (const t of shown()) {
      const s = segAt(t.i, st.T);
      if (!t.p && s && !s.done) startPlay(t, s, st.T);
      else if (!t.p) t.note.textContent = tr(s?.bad || 'noRecHere');
    }
    if (!shown().some(t => t.p)) {
      // nothing recorded now: jump to the next recording
      const n = nextStart(st.T);
      if (n != null) st.T = n;
      else {
        $('msg').textContent = tr('noMore');
        st.paused = true;
        ui();
      }
    }
  }
  $('clock').textContent = hms(st.T);
  dlUi();
  draw();
}
const nextStart = T => {
  const a = shown().flatMap(t => st.recs[t.i].filter(s => s[0] > T).map(s => s[0]));
  return a.length ? Math.min(...a) : null;
};
const prevStart = T => {
  const a = shown().flatMap(t => st.recs[t.i].filter(s => s[0] < T - 4).map(s => s[0]));
  return a.length ? Math.max(...a) : null;
};
function seek(T) {
  st.T = Math.max(0, Math.min(DAY - 2, T));
  st.paused = false;
  $('msg').textContent = '';
  tiles.forEach(t => stopTile(t));
  st.recs.flat().forEach(s => (s.done = false));
  ui();
  tick();
}
// ---------- calendar ----------
let calM = '',
  calId = 0;
const monthName = n => {
  const s = new Intl.DateTimeFormat(lang, { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, n - 1, 1)));
  return s[0].toUpperCase() + s.slice(1);
};
const pageIds = () =>
    paged()
      .map(t => t.id)
      .join(','),
  daysUrl = m => `/api/days?month=${m}&ids=${pageIds()}`;
async function calShow(m) {
  calM = m;
  const id = ++calId,
    [y, mo] = m.split('-').map(Number);
  $('mName').textContent = monthName(mo) + ' ' + y;
  $('mNext').disabled = m >= today().slice(0, 7);
  const paintDays = map => {
    const cams = shown().map(t => t.id),
      g = $('days');
    g.textContent = '';
    for (let w = 5; w < 12; w++) {
      const d = new Date(Date.UTC(2026, 0, w)).toLocaleDateString(lang, { weekday: 'short', timeZone: 'UTC' });
      const e = document.createElement('span');
      e.textContent = d;
      g.append(e);
    }
    const lead = (new Date(Date.UTC(y, mo - 1, 1)).getUTCDay() + 6) % 7,
      n = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    let any = false;
    for (let i = 1; i <= n; i++) {
      const d = m + '-' + p2(i),
        b = document.createElement('button'),
        has = map?.[d]?.some(c => cams.includes(c));
      any ||= has;
      b.textContent = i;
      if (i === 1) b.style.gridColumn = lead + 1;
      if (has) b.className = 'has';
      b.disabled = d > today() || (map && !has);
      if (d === st.date) b.setAttribute('aria-current', 'date');
      b.setAttribute('aria-label', `${i}.${p2(mo)}${has ? ', ' + tr('hasRecs') : ''}`);
      b.onclick = () => {
        $('cal').hidePopover();
        setDate(d);
      };
      g.append(b);
    }
    if (map) $('calMsg').textContent = any ? tr('daysMarked') + (st.cam ? ': ' + C[st.cam - 1].name : '') : tr('noRecsMonth');
  };
  const key = 'days ' + cfg.host + ' ' + m + ' ' + pageIds();
  let old = null;
  try {
    old = JSON.parse(localStorage[key] || 'null');
  } catch {} // show the last known days at once, then refresh
  paintDays(old);
  if (!old) $('calMsg').textContent = tr('findingDays');
  try {
    const r = await fetch(daysUrl(m));
    if (!r.ok) throw 0;
    const map = await r.json();
    localStorage[key] = JSON.stringify(map);
    if (id === calId) paintDays(map);
  } catch {
    if (id === calId) $('calMsg').textContent = tr('noLink');
  }
}
const calShift = n => {
  const [y, m] = calM.split('-').map(Number);
  calShow(new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7));
};
$('mPrev').onclick = () => calShift(-1);
$('mNext').onclick = () => calShift(1);
$('cal').addEventListener('toggle', e => {
  if (e.newState === 'open') calShow(st.date.slice(0, 7));
});

let loadId = 0;
async function loadDay(keep) {
  const id = ++loadId;
  if (!keep) {
    st.recs = C.map(() => []);
    $('msg').textContent = tr('findingRecs');
    draw();
  }
  try {
    const r = C.map(() => []);
    await Promise.all(
      paged().map(t =>
        fetch(`/api/records?ch=${t.id}&date=${st.date}`)
          .then(x => {
            if (!x.ok) throw 0;
            return x.json();
          })
          .then(l => (r[t.i] = l)),
      ),
    );
    if (id !== loadId) return;
    if (keep)
      r.forEach((l, i) =>
        l.forEach(s => {
          const o = st.recs[i].find(x => x[0] === s[0]);
          if (o?.done && o[1] === s[1]) ((s.done = true), (s.bad = o.bad));
        }),
      );
    st.recs = r;
    if (!keep) $('msg').textContent = r.flat().length ? (st.T == null ? tr('clickTimeline') : '') : tr('noRecsDay');
  } catch {
    if (id === loadId) $('msg').textContent = tr('noLink');
  }
  draw();
}
setInterval(() => {
  if (st.mode === 'arch' && st.date === today()) loadDay(true);
}, 60000);
setInterval(tick, 250);

// ---------- timeline ----------
const cv = $('tl'),
  view = { a: 0, b: DAY };
function draw() {
  if (st.mode !== 'arch') return;
  const rows = shown(),
    w = cv.clientWidth,
    rh = rows.length > 1 ? 13 : 26,
    h = rows.length * rh + 18,
    d = devicePixelRatio;
  cv.style.height = h + 'px';
  if (cv.width !== w * d || cv.height !== h * d) {
    cv.width = w * d;
    cv.height = h * d;
  }
  const c = cv.getContext('2d');
  c.setTransform(d, 0, 0, d, 0, 0);
  c.clearRect(0, 0, w, h);
  const X = s => ((s - view.a) / (view.b - view.a)) * w;
  rows.forEach((t, k) => {
    c.fillStyle = '#22272a';
    c.fillRect(0, k * rh, w, rh - 2);
    c.fillStyle = '#5aa7c7';
    for (const s of st.recs[t.i]) if (s[1] > view.a && s[0] < view.b) c.fillRect(X(s[0]), k * rh, Math.max(1.5, X(s[1]) - X(s[0])), rh - 2);
  });
  const step = [60, 300, 900, 1800, 3600, 7200, 10800].find(x => (x / (view.b - view.a)) * w > 58) || 14400;
  c.fillStyle = '#8d9699';
  c.font = '11px -apple-system,sans-serif';
  for (let s = Math.ceil(view.a / step) * step; s < view.b; s += step)
    (c.fillText(hms(s).slice(0, 5), X(s) + 3, h - 3), c.fillRect(X(s), h - 16, 1, 5));
  const [ma, mb] = st.m;
  if (ma != null) {
    const x = X(ma),
      x2 = mb != null ? X(mb) : x + 2;
    c.fillStyle = '#f2b84b55';
    c.fillRect(x, 0, Math.max(2, x2 - x), h - 16);
    c.fillStyle = '#fff';
    c.fillRect(x - 1, 0, 2, h - 16);
    if (mb != null) c.fillRect(x2 - 1, 0, 2, h - 16);
  }
  if (st.T != null) {
    c.fillStyle = '#f2b84b';
    c.fillRect(X(st.T) - 1, 0, 2, h - 14);
  }
}
const tAt = e => view.a + (e.offsetX / cv.clientWidth) * (view.b - view.a);
let drag = null;
cv.onpointerdown = e => {
  if (e.button) return;
  drag = { t: tAt(e), sel: e.shiftKey };
  cv.setPointerCapture(e.pointerId);
};
cv.onpointermove = e => {
  if (drag?.sel) {
    const t = Math.max(0, Math.min(DAY - 1, tAt(e)));
    setMark(Math.min(t, drag.t), Math.max(t, drag.t));
  }
};
cv.onpointerup = e => {
  if (drag && !drag.sel) seek(tAt(e));
  drag = null;
};
cv.onpointercancel = () => (drag = null);
cv.onwheel = e => {
  e.preventDefault();
  let len = view.b - view.a;
  if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
    const s = (e.deltaX / cv.clientWidth) * len;
    view.a += s;
    view.b += s;
  } else {
    const t = tAt(e),
      k = Math.exp(e.deltaY * 0.004),
      n = Math.max(600, Math.min(DAY, len * k));
    view.a = t - ((t - view.a) * n) / len;
    view.b = view.a + n;
  }
  len = view.b - view.a;
  if (view.a < 0) {
    view.a = 0;
    view.b = len;
  }
  if (view.b > DAY) {
    view.b = DAY;
    view.a = Math.max(0, DAY - len);
  }
  draw();
};

// ---------- controls ----------
function tabs() {
  const box = $('cams');
  box.textContent = '';
  const add = (c, text) => {
    const b = document.createElement('button');
    b.dataset.c = c;
    b.textContent = text;
    box.append(b);
  };
  if (C.length > 1) add(0, tr('all'));
  for (const t of paged()) add(t.i + 1, t.name);
  $('pager').hidden = PAGES < 2;
  $('pageNo').textContent = `${st.page + 1} / ${PAGES}`;
  $('pgPrev').disabled = !st.page;
  $('pgNext').disabled = st.page === PAGES - 1;
}
$('cams').onclick = e => {
  const c = e.target.dataset.c;
  if (c != null) setCam(+c);
};
function setCam(c) {
  if (c === st.cam) return;
  if (st.cam && st.hd1 && st.mode === 'live') keepWarm(tiles[st.cam - 1]);
  st.cam = c;
  apply();
}
function setPage(n) {
  n = Math.max(0, Math.min(PAGES - 1, n));
  if (n === st.page) return;
  st.page = n;
  st.cam = 0;
  warm = null;
  tabs();
  if (st.mode === 'arch') $('msg').textContent = '';
  apply();
  if (st.mode === 'arch') loadDay();
}
$('pgPrev').onclick = () => setPage(st.page - 1);
$('pgNext').onclick = () => setPage(st.page + 1);
function setMode(m) {
  if (m === st.mode) return;
  if (m === 'arch') fetch(daysUrl(st.date.slice(0, 7))).catch(() => {});
  /* in advance, so that the calendar opens ready */ sleepLater(m === 'arch');
  st.mode = m;
  st.paused = false;
  if (m === 'arch') {
    st.T = null;
    view.a = 0;
    view.b = DAY;
  }
  apply();
  if (m === 'arch') loadDay();
}
function apply() {
  const s = shown(),
    live = st.mode === 'live';
  $('wall').className = s.length === 1 ? 'one' : s.length === 2 ? 'two' : '';
  tiles.forEach(t => {
    t.el.hidden = !s.includes(t);
    if (live || t.el.hidden) stopTile(t);
  });
  ui();
  liveSync();
  if (!live) {
    st.recs.flat().forEach(x => (x.done = false));
    if (st.T == null) s.forEach(t => (t.note.textContent = tr('pickTime')));
    draw();
  }
}
function ui() {
  const pr = (el, v) => el.setAttribute('aria-pressed', !!v);
  document.querySelectorAll('[data-c]').forEach(b => pr(b, +b.dataset.c === st.cam));
  pr($('mLive'), st.mode === 'live');
  pr($('mArch'), st.mode === 'arch');
  pr($('qHd'), isHd());
  pr($('qLow'), !isHd());
  pr($('snd'), st.snd);
  $('qual').hidden = st.mode !== 'live';
  ptzShow();
  $('snd').hidden = !st.cam;
  $('foot').hidden = st.mode !== 'arch';
  $('date').textContent = new Date(st.date + 'T12:00:00Z').toLocaleDateString(lang, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'UTC',
  });
  $('nextD').disabled = st.date >= today();
  $('pp').textContent = tr(st.paused ? 'play' : 'pause');
  if (st.T == null) $('clock').textContent = '--:--:--';
  dlUi();
}
$('mLive').onclick = () => setMode('live');
$('mArch').onclick = () => setMode('arch');
function setHd(v) {
  if (v === isHd()) return;
  const k = st.cam ? 'hd1' : 'hd';
  st[k] = v;
  localStorage[k] = v ? '1' : '0';
  apply();
}
$('qHd').onclick = () => setHd(true);
$('qLow').onclick = () => setHd(false);

// ---------- PTZ ----------
const ptzOn = () => st.mode === 'live' && !!C[st.cam - 1]?.ptz;
let ptzCam = 0,
  hold = null;
const ptzNote = t => {
  const n = tiles[st.cam - 1]?.note;
  if (n) n.textContent = t;
};
const send = (c, p) =>
  fetch(`/ptz?ch=${C[c - 1].id}&${p}`, { method: 'POST', keepalive: true })
    .then(r => {
      if (!r.ok) throw 0;
    })
    .catch(() => {
      ptzNote(tr('ptzFailed'));
      setTimeout(() => ptzNote(''), 2500);
    });
async function ptzShow() {
  $('ptz').hidden = !ptzOn();
  if (!ptzOn()) {
    release();
    ptzCam = 0;
    return;
  }
  if (ptzCam === st.cam) return;
  release();
  const c = (ptzCam = st.cam);
  $('pres').textContent = '';
  try {
    const l = await (await fetch(`/api/presets?ch=${C[c - 1].id}`)).json();
    if (ptzCam !== c) return;
    for (const p of l) {
      const b = document.createElement('button');
      b.textContent = p.name || tr('preset') + ' ' + p.id;
      b.onclick = () => send(c, 'preset=' + p.id);
      $('pres').append(b);
    }
  } catch {}
}
function press(d) {
  if (hold?.d === d || !ptzOn()) return;
  release();
  const c = st.cam;
  send(c, 'dir=' + d);
  hold = { d, c, t: setInterval(() => send(c, 'dir=' + d), 500) };
  document.querySelector(`[data-d=${d}]`).classList.add('on');
}
function release() {
  if (!hold) return;
  clearInterval(hold.t);
  send(hold.c, 'dir=stop');
  document.querySelector(`[data-d=${hold.d}]`).classList.remove('on');
  hold = null;
}
document.querySelectorAll('[data-d]').forEach(b => {
  b.onpointerdown = e => {
    if (e.button) return;
    b.setPointerCapture(e.pointerId);
    press(b.dataset.d);
  };
  b.onpointerup = b.onpointercancel = b.onlostpointercapture = release;
});
const ARR = { ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right' };
addEventListener('keydown', e => {
  if (ARR[e.key] && ptzOn() && !e.target.closest?.('dialog') && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    if (!e.repeat) press(ARR[e.key]);
  }
});
addEventListener('keyup', e => {
  if (hold?.d === ARR[e.key]) release();
});
addEventListener('blur', release);
addEventListener('pagehide', release);
$('snd').onclick = () => {
  st.snd = !st.snd;
  apply();
};
$('fs').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen());
function setDate(d) {
  if (!d || d > today()) return;
  st.date = d;
  st.T = null;
  st.m = [null, null];
  st.paused = false;
  tiles.forEach(t => stopTile(t, tr('pickTime')));
  ui();
  loadDay();
}
const shift = n => {
  const d = new Date(st.date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  setDate(d.toISOString().slice(0, 10));
};
$('prevD').onclick = () => shift(-1);
$('nextD').onclick = () => shift(1);
// ---------- clip download ----------
function setMark(a, b) {
  st.m = [a == null ? null : Math.floor(a), b == null ? null : Math.ceil(b)];
  $('msg').textContent = '';
  dlUi();
  draw();
}
$('mA').onclick = () => {
  if (st.T != null) setMark(st.T, st.m[1] > st.T ? st.m[1] : null);
};
$('mB').onclick = () => {
  if (st.T != null && st.m[0] != null && st.T > st.m[0]) setMark(st.m[0], st.T);
};
$('mX').onclick = () => setMark(null, null);
// Without marks the recording on the screen is downloaded.
function range() {
  const [a, b] = st.m;
  if (a != null) return b != null ? [a, b] : null;
  if (st.T == null) return null;
  for (const t of shown()) {
    const s = segAt(t.i, st.T);
    if (s) return [s[0], s[1]];
  }
  return null;
}
const dur = n => (n < 60 ? n + ' ' + tr('s') : Math.floor(n / 60) + ' ' + tr('min') + (n % 60 ? ' ' + (n % 60) + ' ' + tr('s') : ''));
function dlUi() {
  const r = range(),
    a = st.m[0] != null;
  $('mX').hidden = !a;
  $('mA').disabled = st.T == null;
  $('mB').disabled = !a || st.T == null || st.T <= st.m[0];
  $('dl').disabled = st.exp || !r;
  $('dl').textContent = st.exp ? tr('preparing') : a ? tr('download') + (r ? ' ' + dur(r[1] - r[0]) : '') : tr('downloadThis');
}
$('dl').onclick = async () => {
  const r = range(),
    date = st.date;
  if (!r || st.exp) return;
  const say = t => ($('msg').textContent = t);
  if (r[1] - r[0] > 7200) return say(tr('tooLong'));
  const cams = shown()
    .filter(t => st.recs[t.i].some(s => s[0] < r[1] && s[1] > r[0]))
    .map(t => t.i);
  if (!cams.length) return say(tr('noRecsRange'));
  st.exp = true;
  dlUi();
  const bad = [];
  let n = 0;
  for (const i of cams) {
    say(cams.length > 1 ? `${C[i].name}, ${++n} / ${cams.length}` : '');
    try {
      const x = await fetch(`/export?ch=${C[i].id}&date=${date}&from=${r[0]}&to=${r[1]}`, { method: 'POST' });
      if (!x.ok) throw 0;
      const { id } = await x.json();
      const a = document.createElement('a');
      a.href = '/clip?id=' + id;
      a.download = `${C[i].name.replace(/[\\/:*?"<>|]/g, '_')} ${date} ${hms(r[0]).replaceAll(':', '-')}.mp4`;
      a.click();
    } catch {
      bad.push(C[i].name);
    }
  }
  st.exp = false;
  dlUi();
  say(bad.length ? tr('dlFailed') + ': ' + bad.join(', ') : cams.length > 1 ? tr('filesSaved') + ': ' + cams.length : tr('fileSaved'));
};
function toggle() {
  if (st.T == null) return;
  st.paused = !st.paused;
  tiles.forEach(t => {
    if (t.p) st.paused ? t.v.pause() : t.v.play().catch(() => {});
  });
  ui();
}
$('pp').onclick = toggle;
const rel = n => st.T != null && seek(st.T + n);
$('b30').onclick = () => rel(-30);
$('f30').onclick = () => rel(30);
$('nextR').onclick = () => {
  const n = nextStart(st.T ?? -1);
  if (n != null) seek(n);
};
$('prevR').onclick = () => {
  const n = prevStart(st.T ?? DAY);
  if (n != null) seek(n);
};
addEventListener('keydown', e => {
  if (e.target.closest?.('#cal,dialog') || e.metaKey || e.ctrlKey) return;
  if (e.key === '0') setCam(0);
  else if (e.key >= '1' && e.key <= '4') {
    const t = paged()[e.key - 1];
    if (t) setCam(t.i + 1);
  } else if (e.key === 'PageUp') setPage(st.page - 1);
  else if (e.key === 'PageDown') setPage(st.page + 1);
  else if (e.key === 'Escape' && !$('cal').matches(':popover-open') && !document.fullscreenElement) setCam(0);
  else if (e.code === 'KeyF') $('fs').click();
  else if (st.mode === 'arch') {
    if (e.code === 'KeyI') $('mA').click();
    if (e.code === 'KeyO') $('mB').click();
    if (e.key === ' ') {
      e.preventDefault();
      e.target.blur?.();
      toggle();
    }
    if (e.key === 'ArrowLeft') rel(-10);
    if (e.key === 'ArrowRight') rel(10);
  }
});
addEventListener('resize', draw);
tabs();
apply();
