// Adds (or with --uninstall removes) the Code Island hooks in ~/.claude/settings.json.
// Idempotent: existing Code Island entries are replaced, other hooks are left alone.
const fs = require('fs');
const os = require('os');
const path = require('path');

const settingsPath = path.join(os.homedir(), '.claude', 'settings.json');
const hookScript = path.resolve(__dirname, '..', 'hook', 'hook.js').replace(/\\/g, '/');
const BACKUP = `${settingsPath}.bak-code-island`;
const uninstall = process.argv.includes('--uninstall');

// Recognise our own entries, even if the repo folder was moved or renamed.
const isOurs = (cmd = '') => cmd.includes(hookScript) || /code-island|claude-notch/i.test(cmd);

const EVENTS = {
  SessionStart: { timeout: 5 },
  SessionEnd: { timeout: 5 },
  UserPromptSubmit: { timeout: 5 },
  PreToolUse: { timeout: 5, matcher: '*' },
  PostToolUse: { timeout: 5, matcher: '*' },
  Notification: { timeout: 5 },
  Stop: { timeout: 5 },
  SubagentStop: { timeout: 5 },
  PermissionRequest: { timeout: 300, matcher: '*' },
};

const settings = fs.existsSync(settingsPath) ? JSON.parse(fs.readFileSync(settingsPath, 'utf8')) : {};
if (fs.existsSync(settingsPath)) fs.copyFileSync(settingsPath, BACKUP);

const hooks = settings.hooks || {};
for (const event of Object.keys(hooks)) {
  hooks[event] = hooks[event]
    .map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !isOurs(String(h.command || ''))) }))
    .filter((g) => g.hooks.length);
  if (!hooks[event].length) delete hooks[event];
}

if (!uninstall) {
  for (const [event, { timeout, matcher }] of Object.entries(EVENTS)) {
    const group = {
      ...(matcher ? { matcher } : {}),
      hooks: [{ type: 'command', command: `node "${hookScript}" ${event}`, timeout }],
    };
    (hooks[event] ||= []).push(group);
  }
}

if (Object.keys(hooks).length) settings.hooks = hooks;
else delete settings.hooks;

fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
console.log(`${uninstall ? 'Removed' : 'Installed'} Code Island hooks in ${settingsPath}`);
if (fs.existsSync(BACKUP)) console.log(`Backup: ${BACKUP}`);
if (!uninstall) console.log('Restart your Claude Code sessions so they pick up the hooks.');
