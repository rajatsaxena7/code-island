/* Code Island renderer: no framework, keyed DOM updates + Web Animations. */

const $ = (id) => document.getElementById(id);
const notchEl = $('notch');
const pill = $('pill');
const inner = $('inner');

const OPEN_W = 460;
const TOP_OPEN = 42;
const CLOSED_H = 32;
const MAX_BODY = 560;
const SPRING = getComputedStyle(document.documentElement).getPropertyValue('--spring').trim() || 'ease-out';

const S = {
  claude: { now: Date.now(), sessions: [], pending: [], today: {} },
  media: { has: false },
  art: '',
  sys: { cpu: 0, mem: 0 },
  battery: null,
  hover: false,
  tab: localStorage.getItem('tab') || 'claude',
  timer: JSON.parse(localStorage.getItem('timer') || 'null'), // { dur, endAt } running | { dur, left } paused
  flash: null, // transient summary, e.g. "saas2 finished"
  skew: 0,
  ready: false,
};

/* ---------------- helpers ---------------- */

const now = () => Date.now() + S.skew;
const isOpen = () => S.hover || S.claude.pending.length > 0;
const pad2 = (n) => String(n).padStart(2, '0');

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function ago(ts) {
  const s = Math.max(0, Math.floor((now() - ts) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function mmss(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad2(m)}:${pad2(s % 60)}` : `${m}:${pad2(s % 60)}`;
}

const clock = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** Set text; cross-fade it if visible and changed. */
function setText(node, text, animate = true) {
  text = String(text ?? '');
  if (node.textContent === text) return;
  node.textContent = text;
  if (animate && isOpen()) {
    node.animate(
      [{ opacity: 0, transform: 'translateY(3px)', filter: 'blur(2px)' }, { opacity: 1, transform: 'none', filter: 'none' }],
      { duration: 240, easing: 'cubic-bezier(.2,.9,.25,1)' },
    );
  }
}

/** Keyed list reconcile: animates entering and leaving children. */
function reconcile(container, items, keyOf, create, update) {
  const live = new Map();
  for (const c of container.children) if (!c.classList.contains('leaving')) live.set(c.dataset.key, c);
  let prev = null;
  for (const item of items) {
    const key = keyOf(item);
    let node = live.get(key);
    if (node) live.delete(key);
    else {
      node = create(item);
      node.dataset.key = key;
      if (isOpen() && S.ready) {
        node.animate(
          [
            { opacity: 0, transform: 'translateY(-8px) scale(.97)', filter: 'blur(3px)' },
            { opacity: 1, transform: 'none', filter: 'none' },
          ],
          { duration: 420, easing: SPRING },
        );
      }
    }
    update(node, item);
    const ref = prev ? prev.nextSibling : container.firstChild;
    if (node !== ref) container.insertBefore(node, ref);
    prev = node;
  }
  for (const node of live.values()) leave(node);
}

function leave(node) {
  node.classList.add('leaving');
  if (!isOpen()) return node.remove();
  const h = node.offsetHeight;
  node.style.overflow = 'hidden';
  node.animate(
    [
      { opacity: 1, height: `${h}px`, transform: 'none' },
      { opacity: 0, height: '0px', marginTop: '0px', marginBottom: '0px', paddingTop: '0px', paddingBottom: '0px', borderWidth: '0px', transform: 'scale(.96)' },
    ],
    { duration: 260, easing: 'cubic-bezier(.4,0,.2,1)' },
  ).onfinish = () => node.remove();
}

/* ---------------- icons (static markup) ---------------- */

const ICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.6v12.8a1 1 0 0 0 1.53.85l10.1-6.4a1 1 0 0 0 0-1.7L9.53 4.75A1 1 0 0 0 8 5.6z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><rect x="6.5" y="5" width="4" height="14" rx="1.3"/><rect x="13.5" y="5" width="4" height="14" rx="1.3"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M5 6.3v11.4a.9.9 0 0 0 1.4.75l8.3-5.7a.9.9 0 0 0 0-1.5L6.4 5.55A.9.9 0 0 0 5 6.3z"/><rect x="16.4" y="5.5" width="2.6" height="13" rx="1.2"/></svg>',
  reset: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" fill="none"/></svg>',
  check: '<svg viewBox="0 0 16 16"><path d="M3.8 8.4l2.7 2.7 5.7-5.9" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

$('m-toggle').innerHTML = ICON.play;
document.querySelector('.ic.prev').innerHTML = ICON.next;
document.querySelector('.ic.next').innerHTML = ICON.next;
$('f-reset').innerHTML = ICON.reset;

/* ---------------- layout: JS-driven size so every change animates ---------------- */

let opening = null;
function layout() {
  const open = isOpen();
  const wasOpen = notchEl.classList.contains('open');
  notchEl.classList.toggle('open', open);
  notchEl.classList.toggle('alert', S.claude.pending.length > 0);
  if (open && !wasOpen) {
    pill.classList.add('opening');
    clearTimeout(opening);
    opening = setTimeout(() => pill.classList.remove('opening'), 600);
  }
  let w;
  let h;
  if (open) {
    w = OPEN_W;
    h = TOP_OPEN + Math.min(inner.offsetHeight, MAX_BODY);
  } else {
    w = Math.max(120, $('sum-inner').offsetWidth);
    h = CLOSED_H;
  }
  notchEl.style.width = `${w}px`;
  notchEl.style.height = `${h}px`;
}

new ResizeObserver(() => isOpen() && layout()).observe(inner);

function reportRect() {
  const r = notchEl.getBoundingClientRect();
  window.notch.reportRect({ x: r.x - 12, y: r.y, width: r.width + 24, height: r.height });
}
new ResizeObserver(reportRect).observe(notchEl);

/** A little squash-and-stretch to catch your eye while collapsed. */
function bump() {
  if (isOpen()) return;
  notchEl.animate(
    [{ transform: 'scale(1)' }, { transform: 'scale(1.08, 1.18)' }, { transform: 'scale(1)' }],
    { duration: 560, easing: SPRING },
  );
}

/* ---------------- collapsed summary ("live activity") ---------------- */

function timerState() {
  const t = S.timer;
  if (!t) return { mode: 'idle', left: 0, frac: 0 };
  const left = t.endAt ? Math.max(0, t.endAt - Date.now()) : t.left;
  return { mode: t.endAt ? 'running' : 'paused', left, frac: 1 - left / t.dur };
}

function summaryModel() {
  const { sessions, pending } = S.claude;
  if (pending.length) {
    return {
      kind: 'waiting',
      text: pending.length === 1 ? `${pending[0].project} needs approval` : `${pending.length} approvals pending`,
      meta: '',
    };
  }
  if (S.flash && S.flash.until > Date.now()) return S.flash;
  const working = sessions.filter((s) => s.status === 'working');
  if (working.length === 1) return { kind: 'working', text: `${working[0].project} · ${working[0].activity}`, meta: ago(working[0].since) };
  if (working.length > 1) return { kind: 'working', text: `${working.length} sessions working`, meta: '' };
  const t = timerState();
  if (t.mode === 'running') return { kind: 'timer', text: 'Focus', meta: mmss(t.left) };
  if (S.media.has && S.media.status === 'Playing') return { kind: 'media', text: S.media.title || 'Playing', meta: '' };
  const d = new Date();
  return { kind: 'idle', text: clock(d), meta: d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) };
}

let lastSig = '';
let lastKind = '';
function renderSummary() {
  const m = summaryModel();
  const sig = `${m.kind}|${m.text}`;
  if (m.kind !== lastKind) {
    const lead = $('lead');
    if (m.kind === 'media') lead.innerHTML = '<span class="eq"><i></i><i></i><i></i><i></i></span>';
    else if (m.kind === 'timer')
      lead.innerHTML = '<svg class="mini-ring" viewBox="0 0 20 20"><circle class="trk" cx="10" cy="10" r="7.5"/><circle class="val" cx="10" cy="10" r="7.5" pathLength="100"/></svg>';
    else if (m.kind === 'done') lead.innerHTML = `<span class="check">${ICON.check}</span>`;
    else lead.innerHTML = `<span class="dot ${m.kind}"></span>`;
  }
  if (m.kind === 'timer') {
    const v = $('lead').querySelector('.val');
    if (v) v.style.strokeDashoffset = String(100 - timerState().frac * 100);
  }
  $('sum-meta').textContent = m.meta;
  if (sig !== lastSig) {
    $('sum-text').textContent = m.text;
    if (lastSig && !isOpen()) {
      $('sum-inner').animate(
        [{ opacity: 0, transform: 'translateY(6px)', filter: 'blur(3px)' }, { opacity: 1, transform: 'none', filter: 'none' }],
        { duration: 300, easing: 'cubic-bezier(.2,.9,.25,1)' },
      );
    }
    lastSig = sig;
  }
  lastKind = m.kind;
  if (!isOpen()) layout();
}

/* ---------------- tabs ---------------- */

const tabs = [...document.querySelectorAll('.tab')];
const pages = [...document.querySelectorAll('.page')];

function placeIndicator() {
  const btn = tabs.find((t) => t.dataset.tab === S.tab);
  const ind = $('tab-ind');
  ind.style.width = `${btn.offsetWidth}px`;
  ind.style.transform = `translateX(${btn.offsetLeft}px)`;
}

function setTab(tab) {
  if (S.tab === tab) return;
  const dir = tab === 'home' ? 1 : -1;
  const from = pages.find((p) => p.dataset.page === S.tab);
  const to = pages.find((p) => p.dataset.page === tab);
  S.tab = tab;
  localStorage.setItem('tab', tab);
  tabs.forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
  $('head-clock').classList.toggle('hide', tab === 'home');
  placeIndicator();
  from.classList.remove('active');
  to.classList.add('active');
  if (isOpen()) {
    from.classList.add('leaving');
    from.animate(
      [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translateX(${-dir * 28}px)`, filter: 'blur(4px)' }],
      { duration: 200, easing: 'cubic-bezier(.5,0,.75,.2)' },
    ).onfinish = () => from.classList.remove('leaving');
    to.animate(
      [{ opacity: 0, transform: `translateX(${dir * 36}px)`, filter: 'blur(4px)' }, { opacity: 1, transform: 'none', filter: 'none' }],
      { duration: 460, easing: SPRING },
    );
  }
  layout();
}

tabs.forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab)));

/* ---------------- Claude page ---------------- */

function createCard(p) {
  const card = el('div', 'card approve');
  const head = el('div', 'approve-head');
  const title = el('div', 'title');
  title.append(el('b', null, p.project), el('span', null, ` wants to use ${p.tool}`));
  const time = el('span', 'time');
  time.dataset.since = p.createdAt;
  head.append(el('span', 'dot waiting'), title, time);

  const actions = el('div', 'actions');
  const term = el('button', 'link', 'Answer in terminal');
  const deny = el('button', 'btn deny', 'Deny');
  const allow = el('button', 'btn allow', 'Allow');
  const choose = (decision) => () => {
    card.classList.add('deciding');
    window.notch.decide(p.id, decision);
  };
  term.onclick = choose('ask');
  deny.onclick = choose('deny');
  allow.onclick = choose('allow');
  actions.append(term, deny, allow);

  card.append(head, el('div', 'cmd', p.detail), actions);
  return card;
}

function createRow() {
  const row = el('div', 'row');
  const text = el('div', 'text');
  const name = el('div', 'name');
  name.append(el('span', 'pname'), el('span', 'tag'));
  text.append(name, el('div', 'act'));
  row.append(el('span', 'dot'), text, el('span', 'time'));
  return row;
}

function timeFor(s) {
  if (s.status === 'working' || s.status === 'waiting') return ago(s.since);
  if (s.status === 'done' && s.finishedAt) return `${ago(s.finishedAt)} ago`;
  return '';
}

function renderClaude() {
  const { sessions, pending, today } = S.claude;

  reconcile($('pending'), pending, (p) => p.id, createCard, (node, p) => {
    node.querySelector('.time').textContent = ago(p.createdAt);
  });

  const counts = {};
  for (const s of sessions) counts[s.project] = (counts[s.project] || 0) + 1;
  reconcile($('sessions'), sessions, (s) => s.id, createRow, (row, s) => {
    row.querySelector('.dot').className = `dot ${s.status}`;
    row.querySelector('.pname').textContent = s.project;
    row.querySelector('.tag').textContent = counts[s.project] > 1 ? s.prompt || s.id.slice(0, 6) : '';
    setText(row.querySelector('.act'), s.activity || s.status);
    row.querySelector('.time').textContent = timeFor(s);
    row.title = s.prompt || '';
  });
  $('sessions-empty').hidden = sessions.length > 0;

  setText($('st-prompts'), today.prompts ?? 0);
  setText($('st-tools'), today.tools ?? 0);
  setText($('st-approved'), today.approved ?? 0);
  setText($('st-finished'), today.finished ?? 0);

  const badge = $('badge');
  const working = sessions.filter((s) => s.status === 'working').length;
  badge.textContent = pending.length || working || '';
  badge.classList.toggle('waiting', pending.length > 0);
}

/* ---------------- Home page ---------------- */

function setGauge(node, pct, label) {
  node.querySelector('.val').style.strokeDashoffset = String(100 - Math.max(0, Math.min(100, pct)));
  node.querySelector('b').textContent = label;
}

function renderSys() {
  setGauge($('g-cpu'), S.sys.cpu, S.sys.cpu);
  setGauge($('g-mem'), S.sys.mem, S.sys.mem);
  const b = S.battery;
  const g = $('g-bat');
  if (b && !(b.charging && b.level === 1 && b.dischargingTime === Infinity && !b.chargingTime)) {
    g.hidden = false;
    const pct = Math.round(b.level * 100);
    setGauge(g, pct, b.charging ? `${pct}⚡` : pct);
    g.classList.toggle('low', pct <= 20 && !b.charging);
  } else g.hidden = true;
}

function renderClock() {
  const d = new Date();
  $('clock').textContent = clock(d);
  $('date').textContent = d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
  $('head-clock').textContent = clock(d);
}

const appName = (id = '') => {
  const k = id.toLowerCase();
  if (k.includes('spotify')) return 'Spotify';
  if (k.includes('chrome')) return 'Chrome';
  if (k.includes('msedge') || k.includes('edge')) return 'Edge';
  if (k.includes('firefox')) return 'Firefox';
  if (k.includes('zunemusic') || k.includes('media')) return 'Media Player';
  const base = id.split(/[\\/!]/).pop().replace(/\.exe$/i, '');
  return base ? base[0].toUpperCase() + base.slice(1) : '';
};

function mediaPos() {
  const m = S.media;
  if (!m.dur) return 0;
  const drift = m.status === 'Playing' && m.ts ? (Date.now() - m.ts) / 1000 : 0;
  return Math.min(m.dur, Math.max(0, m.pos + drift));
}

let lastTitle = '';
function renderMedia() {
  const m = S.media;
  const card = $('media');
  card.classList.toggle('empty', !m.has);
  card.classList.toggle('paused', m.has && m.status !== 'Playing');
  const title = m.has ? m.title || 'Unknown' : 'Nothing playing';
  if (title !== lastTitle) {
    const t = $('m-title');
    t.textContent = title;
    lastTitle = title;
    requestAnimationFrame(() => {
      const box = t.parentElement;
      const over = t.scrollWidth - box.clientWidth;
      box.classList.toggle('marquee', over > 4);
      if (over > 4) {
        box.style.setProperty('--dist', `${-(over + 40)}px`);
        box.style.setProperty('--dur', `${Math.max(8, (over + 40) / 22)}s`);
      }
    });
  }
  setText($('m-sub'), m.has ? [m.artist, appName(m.app)].filter(Boolean).join(' · ') : 'Play something in any app');
  const playing = m.has && m.status === 'Playing';
  const btn = $('m-toggle');
  if (btn.dataset.state !== String(playing)) {
    btn.dataset.state = String(playing);
    btn.innerHTML = playing ? ICON.pause : ICON.play;
  }
  renderMediaProgress();
}

function renderMediaProgress() {
  const m = S.media;
  const prog = document.querySelector('.m-progress');
  prog.hidden = !(m.has && m.dur > 0);
  if (prog.hidden) return;
  const pos = mediaPos();
  $('m-pos').textContent = mmss(pos * 1000);
  $('m-dur').textContent = mmss(m.dur * 1000);
  $('m-bar').style.transform = `scaleX(${pos / m.dur})`;
}

function renderArt() {
  const img = $('art');
  if (img.getAttribute('src') !== S.art) {
    img.setAttribute('src', S.art || '');
    $('media-glow').style.backgroundImage = S.art ? `url("${S.art}")` : 'none';
    if (S.art && isOpen()) img.animate([{ opacity: 0, transform: 'scale(1.15)' }, { opacity: 1, transform: 'none' }], { duration: 420, easing: SPRING });
  }
}

document.querySelectorAll('.m-controls .ic').forEach((b) =>
  b.addEventListener('click', () => {
    const cmd = b.dataset.cmd;
    window.notch.media(cmd);
    if (cmd === 'toggle' && S.media.has) {
      // optimistic: flip immediately, the real state follows in ~0.5s
      S.media = { ...S.media, status: S.media.status === 'Playing' ? 'Paused' : 'Playing', pos: mediaPos(), ts: Date.now() };
      renderMedia();
      renderSummary();
    }
  }),
);

/* ---------------- focus timer ---------------- */

function saveTimer() {
  localStorage.setItem('timer', JSON.stringify(S.timer));
}

function renderFocus() {
  const t = timerState();
  const card = $('focus');
  card.classList.toggle('running', t.mode === 'running');
  $('f-idle').hidden = t.mode !== 'idle';
  $('f-run').hidden = t.mode === 'idle';
  $('f-label').textContent = t.mode === 'idle' ? 'Focus' : t.mode === 'paused' ? 'Paused' : 'Focusing';
  $('f-time').textContent = t.mode === 'idle' ? mmss((S.lastMin || 25) * 60_000) : mmss(t.left);
  $('f-val').style.strokeDashoffset = String(100 - t.frac * 100);
  const pauseBtn = $('f-pause');
  const want = t.mode === 'running' ? 'pause' : 'play';
  if (pauseBtn.dataset.icon !== want) {
    pauseBtn.dataset.icon = want;
    pauseBtn.innerHTML = ICON[want];
  }
}

document.querySelectorAll('.chip').forEach((c) =>
  c.addEventListener('click', () => {
    const min = Number(c.dataset.min);
    S.lastMin = min;
    S.timer = { dur: min * 60_000, endAt: Date.now() + min * 60_000 };
    saveTimer();
    renderFocus();
    renderSummary();
  }),
);

$('f-pause').addEventListener('click', () => {
  const t = S.timer;
  if (!t) return;
  S.timer = t.endAt ? { dur: t.dur, left: t.endAt - Date.now() } : { dur: t.dur, endAt: Date.now() + t.left };
  saveTimer();
  renderFocus();
  renderSummary();
});

$('f-reset').addEventListener('click', () => {
  S.timer = null;
  saveTimer();
  renderFocus();
  renderSummary();
});

function chime() {
  try {
    const ctx = new AudioContext();
    [659.25, 880, 1318.5].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      const t0 = ctx.currentTime + i * 0.16;
      o.type = 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.12, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.1);
      o.connect(g).connect(ctx.destination);
      o.start(t0);
      o.stop(t0 + 1.2);
    });
    setTimeout(() => ctx.close(), 2000);
  } catch {}
}

function checkTimer() {
  const t = S.timer;
  if (t && t.endAt && t.endAt <= Date.now()) {
    S.timer = null;
    saveTimer();
    S.flash = { kind: 'done', text: 'Focus complete', meta: '', until: Date.now() + 8000 };
    chime();
    bump();
    renderFocus();
  }
}

/* ---------------- render loop ---------------- */

function render() {
  renderClaude();
  renderSummary();
  layout();
}

function tick() {
  checkTimer();
  renderSummary();
  renderClock();
  renderFocus();
  renderMediaProgress();
  for (const t of document.querySelectorAll('#pending .time')) t.textContent = ago(Number(t.dataset.since));
  for (const row of document.querySelectorAll('#sessions .row:not(.leaving)')) {
    const s = S.claude.sessions.find((x) => x.id === row.dataset.key);
    if (s) row.querySelector('.time').textContent = timeFor(s);
  }
}

/* ---------------- wiring ---------------- */

let leaveTimer = null;
window.notch.onHover((on) => {
  clearTimeout(leaveTimer);
  if (on) {
    if (!S.hover) {
      S.hover = true;
      layout();
    }
  } else {
    leaveTimer = setTimeout(() => {
      S.hover = false;
      layout();
      renderSummary();
    }, 160);
  }
});

window.notch.onState((st) => {
  const prev = S.claude;
  S.skew = st.now - Date.now();
  // celebrate sessions that just finished
  for (const s of st.sessions) {
    const before = prev.sessions.find((x) => x.id === s.id);
    if (S.ready && s.status === 'done' && before && before.status !== 'done') {
      S.flash = { kind: 'done', text: `${s.project} finished`, meta: '', until: Date.now() + 6000 };
      bump();
    }
  }
  if (S.ready && st.pending.length > prev.pending.length) {
    if (S.tab !== 'claude') setTab('claude');
    bump();
  }
  S.claude = st;
  render();
});

window.notch.onMedia((m) => {
  S.media = m || { has: false };
  renderMedia();
  renderSummary();
});

window.notch.onArt((a) => {
  S.art = (a && a.src) || '';
  renderArt();
});

window.notch.onSys((sys) => {
  S.sys = sys;
  renderSys();
});

if (navigator.getBattery) {
  navigator.getBattery().then((b) => {
    S.battery = b;
    ['levelchange', 'chargingchange'].forEach((e) => b.addEventListener(e, renderSys));
    renderSys();
  });
}

/* ---------------- drag along the top edge ---------------- */

let press = null;
let dragging = false;

pill.addEventListener('pointerdown', (e) => {
  // Buttons, the command text and the media bar keep their normal clicks.
  if (e.button !== 0 || e.target.closest('button, .cmd, .m-progress')) return;
  press = { x: e.screenX, id: e.pointerId };
});

window.addEventListener('pointermove', (e) => {
  if (!press || dragging || Math.abs(e.screenX - press.x) < 5) return;
  dragging = true;
  try {
    pill.setPointerCapture(press.id);
  } catch {}
  notchEl.classList.add('dragging');
  window.notch.drag('start');
});

let justDragged = false;
function endPress() {
  if (dragging) {
    window.notch.drag('end');
    notchEl.classList.remove('dragging');
    notchEl.animate([{ scale: '1.04' }, { scale: '0.98' }, { scale: '1' }], { duration: 420, easing: SPRING });
    // the click event fires right after pointerup: swallow it
    justDragged = true;
    setTimeout(() => (justDragged = false), 0);
  }
  dragging = false;
  press = null;
}
window.addEventListener('pointerup', endPress);
window.addEventListener('pointercancel', endPress);
// A drag must never turn into a click on whatever is under the pointer.
pill.addEventListener(
  'click',
  (e) => {
    if (justDragged) {
      e.stopPropagation();
      e.preventDefault();
    }
  },
  true,
);

pill.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  window.notch.menu();
});

// initial paint
tabs.forEach((t) => t.classList.toggle('active', t.dataset.tab === S.tab));
pages.forEach((p) => p.classList.toggle('active', p.dataset.page === S.tab));
$('head-clock').classList.toggle('hide', S.tab === 'home');
renderClock();
renderFocus();
renderMedia();
render();
requestAnimationFrame(() => {
  placeIndicator();
  S.ready = true;
});
setInterval(tick, 1000);
window.notch.ready();
