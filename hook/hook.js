#!/usr/bin/env node
// Claude Code hook -> Code Island bridge.
// Usage (from settings.json): node hook.js <HookEventName>
// Never fails the hook: if Code Island isn't running, it exits 0 silently and
// Claude Code behaves exactly as it would without this hook.
const http = require('http');

const PORT = Number(process.env.CODE_ISLAND_PORT) || 47777;
const PERMISSION_WAIT_MS = 280_000; // keep below the hook timeout (300s) in settings.json

function post(path, body, timeoutMs, cb) {
  const req = http.request(
    {
      host: '127.0.0.1',
      port: PORT,
      path,
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    },
    (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => cb(null, res.statusCode, data));
    },
  );
  req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
  req.on('error', (err) => cb(err));
  req.end(body);
}

function main(raw) {
  let p;
  try {
    p = JSON.parse(raw || '{}');
  } catch {
    process.exit(0);
  }
  p.hook_event_name = p.hook_event_name || process.argv[2] || '';
  delete p.tool_response; // can be huge, the notch doesn't need it
  delete p.transcript_path;
  const body = JSON.stringify(p);

  if (p.hook_event_name !== 'PermissionRequest') {
    post('/event', body, 800, () => process.exit(0));
    return;
  }

  // Block until you click Allow / Deny / "Answer in terminal" in the notch.
  post('/permission', body, PERMISSION_WAIT_MS, (err, status, data) => {
    if (err || status !== 200) process.exit(0); // fall back to the terminal prompt
    let decision;
    try {
      decision = JSON.parse(data).decision;
    } catch {
      process.exit(0);
    }
    if (decision === 'allow' || decision === 'deny') {
      const out = {
        hookSpecificOutput: {
          hookEventName: 'PermissionRequest',
          decision:
            decision === 'allow'
              ? { behavior: 'allow' }
              : { behavior: 'deny', message: 'The user denied this from the Code Island overlay.' },
        },
      };
      process.stdout.write(JSON.stringify(out));
    }
    process.exit(0); // "ask" -> no output -> normal terminal prompt
  });
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => main(raw));
