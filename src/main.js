const { app, BrowserWindow, ipcMain, screen, Menu } = require('electron');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { activity, detail, oneLine } = require('./describe');

const PORT = Number(process.env.CODE_ISLAND_PORT) || 47777;
const WIN_W = 600;
const WIN_H = 680;
const STALE_MS = 45 * 60 * 1000;

if (!app.requestSingleInstanceLock()) app.quit();

let win = null;
let quitting = false;

function send(channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
}

/* ======================= Claude sessions ======================= */

/** session_id -> session */
const sessions = new Map();
/** request id -> pending permission (holds the open HTTP response) */
const pending = new Map();
let seq = 0;

const projectOf = (cwd) => (cwd ? path.basename(cwd) : 'claude');

function touch(p) {
  const id = p.session_id || 'unknown';
  let s = sessions.get(id);
  if (!s) {
    s = { id, project: projectOf(p.cwd), status: 'idle', activity: 'Ready', prompt: '', since: Date.now() };
    sessions.set(id, s);
  }
  if (p.cwd) s.project = projectOf(p.cwd);
  s.updated = Date.now();
  return s;
}

function hasPending(sessionId) {
  for (const item of pending.values()) if (item.sessionId === sessionId) return true;
  return false;
}

function handleEvent(p) {
  const ev = p.hook_event_name;
  if (ev === 'SessionEnd') {
    sessions.delete(p.session_id);
    return push();
  }
  const s = touch(p);
  switch (ev) {
    case 'SessionStart':
      s.status = 'idle';
      s.activity = 'Ready';
      break;
    case 'UserPromptSubmit':
      s.status = 'working';
      s.prompt = oneLine(p.prompt, 120);
      s.activity = 'Thinking…';
      s.since = Date.now();
      bumpStat('prompts');
      break;
    case 'PreToolUse':
      s.status = 'working';
      s.activity = activity(p.tool_name, p.tool_input);
      bumpStat('tools');
      break;
    case 'PostToolUse':
      if (!hasPending(s.id)) s.status = 'working';
      break;
    case 'Notification':
      if (/permission/i.test(p.message || '')) {
        s.status = 'waiting';
        s.activity = oneLine(p.message, 100);
      } else if (s.status !== 'done') {
        s.status = 'idle';
        s.activity = oneLine(p.message || 'Waiting for input', 100);
      }
      break;
    case 'Stop':
      s.status = 'done';
      s.activity = s.prompt ? `Done: ${s.prompt}` : 'Done';
      s.finishedAt = Date.now();
      bumpStat('finished');
      break;
    case 'SubagentStop':
      s.activity = 'Subagent finished';
      break;
  }
  push();
}

function handlePermission(p, res) {
  const s = touch(p);
  const id = String(++seq);
  const item = {
    id,
    sessionId: s.id,
    project: s.project,
    tool: p.tool_name || 'Tool',
    summary: activity(p.tool_name, p.tool_input),
    detail: detail(p.tool_name, p.tool_input),
    createdAt: Date.now(),
    res,
  };
  pending.set(id, item);
  s.status = 'waiting';
  s.activity = `Needs approval · ${item.summary}`;
  // The hook timed out or Claude was interrupted: drop the card.
  res.on('close', () => {
    if (pending.delete(id)) push();
  });
  push();
}

function decide(id, decision) {
  const item = pending.get(id);
  if (!item) return;
  pending.delete(id);
  item.res.writeHead(200, { 'content-type': 'application/json' });
  item.res.end(JSON.stringify({ decision }));
  if (decision === 'allow') bumpStat('approved');
  if (decision === 'deny') bumpStat('denied');
  const s = sessions.get(item.sessionId);
  if (s) {
    if (decision === 'ask') {
      s.activity = `Answer in terminal · ${item.summary}`;
    } else {
      s.status = 'working';
      s.activity = decision === 'allow' ? item.summary : `Denied · ${item.summary}`;
    }
  }
  push();
}

function snapshot() {
  return {
    now: Date.now(),
    sessions: [...sessions.values()].sort((a, b) => b.updated - a.updated),
    pending: [...pending.values()].map(({ res, ...rest }) => rest).sort((a, b) => a.createdAt - b.createdAt),
    today: getToday(),
  };
}

function push() {
  send('state', snapshot());
}

function prune() {
  const cutoff = Date.now() - STALE_MS;
  let changed = false;
  for (const [id, s] of sessions) {
    if (s.updated < cutoff && !hasPending(id)) {
      sessions.delete(id);
      changed = true;
    }
  }
  if (changed) push();
}

/* ======================= Today's stats ======================= */

const dayKey = () => new Date().toLocaleDateString('en-CA');
const emptyDay = () => ({ day: dayKey(), prompts: 0, tools: 0, approved: 0, denied: 0, finished: 0 });
let today = emptyDay();
let statsFile = null;
let saveTimer = null;

function loadStats() {
  statsFile = path.join(app.getPath('userData'), 'today.json');
  try {
    const saved = JSON.parse(fs.readFileSync(statsFile, 'utf8'));
    if (saved.day === dayKey()) today = { ...today, ...saved };
  } catch {}
}

function getToday() {
  if (today.day !== dayKey()) today = emptyDay();
  return today;
}

function bumpStat(key) {
  getToday()[key]++;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => fs.writeFile(statsFile, JSON.stringify(today), () => {}), 1500);
}

/* ======================= Now playing (Windows media session) ======================= */

let media = { has: false };
let art = { key: '', src: '' };
let mediaProc = null;
let mediaFailures = 0;

function startMedia() {
  mediaProc = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'media.ps1')],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  let buf = '';
  mediaProc.stdout.setEncoding('utf8');
  mediaProc.stdout.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onMediaLine(line);
    }
  });
  mediaProc.on('error', () => {});
  mediaProc.on('exit', () => {
    mediaProc = null;
    if (quitting) return;
    media = { has: false };
    send('media', media);
    setTimeout(startMedia, Math.min(60_000, 2000 * 2 ** Math.min(mediaFailures++, 5)));
  });
}

function onMediaLine(line) {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  mediaFailures = 0;
  if (m.type === 'art') {
    art = { key: m.key, src: m.src || '' };
    send('art', art);
  } else if (m.type === 'state') {
    media = m;
    send('media', media);
  }
}

function mediaCommand(cmd) {
  if (mediaProc && ['toggle', 'next', 'prev'].includes(cmd)) mediaProc.stdin.write(cmd + '\n');
}

/* ======================= System meters ======================= */

let prevCpu = os.cpus();
function cpuPercent() {
  const cur = os.cpus();
  let idle = 0;
  let total = 0;
  cur.forEach((c, i) => {
    const p = prevCpu[i]?.times;
    if (!p) return;
    for (const k of Object.keys(c.times)) total += c.times[k] - p[k];
    idle += c.times.idle - p.idle;
  });
  prevCpu = cur;
  return total > 0 ? Math.round(100 * (1 - idle / total)) : 0;
}

function sysStats() {
  const total = os.totalmem();
  const used = total - os.freemem();
  return { cpu: cpuPercent(), mem: Math.round((100 * used) / total), memUsedGb: used / 2 ** 30, memTotalGb: total / 2 ** 30 };
}

/* ======================= HTTP bridge for hooks ======================= */

function startServer() {
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('code-island');
    }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => {
      body += c;
      if (body.length > 2_000_000) req.destroy();
    });
    req.on('end', () => {
      let p;
      try {
        p = JSON.parse(body || '{}');
      } catch {
        res.writeHead(400);
        return res.end();
      }
      if (req.url === '/event') {
        handleEvent(p);
        res.writeHead(204);
        return res.end();
      }
      if (req.url === '/permission') return handlePermission(p, res);
      res.writeHead(404);
      res.end();
    });
  });
  server.requestTimeout = 0;
  server.on('error', (err) => {
    console.error(`[code-island] server error: ${err.message}`);
    if (err.code === 'EADDRINUSE') app.quit();
  });
  server.listen(PORT, '127.0.0.1');
}

/* ======================= Window ======================= */

/* Position: the island slides along the top edge of any display and remembers where you left it. */

const OPEN_W = 460; // keep in sync with the renderer: the open island must stay on-screen
const EDGE = 14; // room for the "ears"
const SNAP_PX = 22; // magnet to the center of the display
let posFile = null;
let pos = { displayId: null, frac: 0.5 }; // island center as a fraction of display width

function loadPosition() {
  posFile = path.join(app.getPath('userData'), 'position.json');
  try {
    pos = { ...pos, ...JSON.parse(fs.readFileSync(posFile, 'utf8')) };
  } catch {}
}

function savePosition() {
  fs.writeFile(posFile, JSON.stringify(pos), () => {});
}

/** Window bounds that put the island's center at `center` on `display`, clamped and snapped. */
function boundsFor(display, center) {
  const { bounds } = display;
  const half = OPEN_W / 2 + EDGE;
  center = Math.min(Math.max(center, bounds.x + half), bounds.x + bounds.width - half);
  const mid = bounds.x + bounds.width / 2;
  if (Math.abs(center - mid) < SNAP_PX) center = mid;
  return { x: Math.round(center - WIN_W / 2), y: bounds.y, width: WIN_W, height: WIN_H, center };
}

function savedBounds() {
  const display = screen.getAllDisplays().find((d) => d.id === pos.displayId) || screen.getPrimaryDisplay();
  return boundsFor(display, display.bounds.x + pos.frac * display.bounds.width);
}

function placeWindow() {
  if (!win || win.isDestroyed()) return;
  const { center, ...b } = savedBounds();
  win.setBounds(b);
}

let drag = null; // { offset } while the island is being dragged

function startDrag() {
  if (!win) return;
  const c = screen.getCursorScreenPoint();
  const b = win.getBounds();
  drag = { offset: c.x - (b.x + WIN_W / 2) };
}

function dragStep() {
  const c = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(c);
  const { center, ...b } = boundsFor(display, c.x - drag.offset);
  const cur = win.getBounds();
  if (cur.x !== b.x || cur.y !== b.y) win.setBounds(b);
  pos = { displayId: display.id, frac: (center - display.bounds.x) / display.bounds.width };
}

function endDrag() {
  if (!drag) return;
  drag = null;
  savePosition();
}

function createWindow() {
  const { center, ...start } = savedBounds();
  win = new BrowserWindow({
    ...start,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false, // clicks work without stealing focus from your editor/terminal
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      autoplayPolicy: 'no-user-gesture-required',
      backgroundThrottling: false,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true);
  win.setIgnoreMouseEvents(true, { forward: true });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.showInactive());
}

// Click-through everywhere except over the notch. The renderer reports the notch's
// rect; we poll the cursor (more reliable on Windows than forwarded mouse events).
let notchRect = { x: 0, y: 0, width: 0, height: 0 };
let inside = false;

function trackCursor() {
  if (!win || win.isDestroyed()) return;
  if (drag) {
    // While dragging, the whole window stays interactive so the release is never missed.
    dragStep();
    if (!inside) {
      inside = true;
      win.setIgnoreMouseEvents(false);
    }
    return;
  }
  const c = screen.getCursorScreenPoint();
  const b = win.getBounds();
  const x = c.x - b.x;
  const y = c.y - b.y;
  const r = notchRect;
  const now = x >= r.x - 2 && x <= r.x + r.width + 2 && y >= r.y && y <= r.y + r.height + 2;
  if (now === inside) return;
  inside = now;
  if (now) win.setIgnoreMouseEvents(false);
  else win.setIgnoreMouseEvents(true, { forward: true });
  send('hover', now);
}

const loginOpts = () => (app.isPackaged ? {} : { path: process.execPath, args: [app.getAppPath()] });

function showMenu() {
  const openAtLogin = app.getLoginItemSettings(loginOpts()).openAtLogin;
  Menu.buildFromTemplate([
    {
      label: 'Launch at startup',
      type: 'checkbox',
      checked: openAtLogin,
      click: () => app.setLoginItemSettings({ openAtLogin: !openAtLogin, ...loginOpts() }),
    },
    {
      label: 'Clear finished sessions',
      click: () => {
        for (const [id, s] of sessions) if ((s.status === 'done' || s.status === 'idle') && !hasPending(id)) sessions.delete(id);
        push();
      },
    },
    {
      label: 'Move to center',
      click: () => {
        pos = { displayId: pos.displayId, frac: 0.5 };
        savePosition();
        placeWindow();
      },
    },
    { type: 'separator' },
    { label: 'Quit Code Island', click: () => app.quit() },
  ]).popup({ window: win });
}

ipcMain.on('rect', (_e, r) => {
  if (r && typeof r.x === 'number') notchRect = r;
});
ipcMain.on('decide', (_e, id, decision) => {
  if (['allow', 'deny', 'ask'].includes(decision)) decide(String(id), decision);
});
ipcMain.on('media', (_e, cmd) => mediaCommand(cmd));
ipcMain.on('drag', (_e, phase) => (phase === 'start' ? startDrag() : endDrag()));
ipcMain.on('menu', showMenu);
ipcMain.on('ready', () => {
  push();
  send('media', media);
  send('art', art);
  send('sys', sysStats());
});

app.whenReady().then(() => {
  loadStats();
  loadPosition();
  startServer();
  createWindow();
  startMedia();
  setInterval(prune, 60_000);
  setInterval(trackCursor, 16);
  // Monitors plugged/unplugged or scaling changed: put the island back on a valid edge.
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, placeWindow);
  setInterval(() => send('sys', sysStats()), 2000);
});

app.on('before-quit', () => {
  quitting = true;
  // Let waiting hooks fall back to the normal terminal prompt.
  for (const id of [...pending.keys()]) decide(id, 'ask');
  if (mediaProc) mediaProc.stdin.end();
  if (statsFile) fs.writeFileSync(statsFile, JSON.stringify(today));
});
app.on('window-all-closed', () => app.quit());
