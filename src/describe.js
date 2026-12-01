const path = require('path');

const oneLine = (s, max = 140) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
};

const base = (p) => (p ? path.basename(String(p)) : '');

const host = (u) => {
  try { return new URL(u).host; } catch { return oneLine(u, 60); }
};

/** Short "what is Claude doing" line for a tool call. */
function activity(name = '', input = {}) {
  input = input || {};
  switch (name) {
    case 'Bash':
    case 'PowerShell':
      return `Running ${oneLine(input.command, 90)}`;
    case 'Read':
      return `Reading ${base(input.file_path)}`;
    case 'Edit':
    case 'MultiEdit':
      return `Editing ${base(input.file_path)}`;
    case 'Write':
      return `Writing ${base(input.file_path)}`;
    case 'NotebookEdit':
      return `Editing ${base(input.notebook_path)}`;
    case 'Grep':
      return `Searching "${oneLine(input.pattern, 50)}"`;
    case 'Glob':
      return `Finding ${oneLine(input.pattern, 60)}`;
    case 'WebFetch':
      return `Fetching ${host(input.url)}`;
    case 'WebSearch':
      return `Searching web: ${oneLine(input.query, 60)}`;
    case 'Task':
    case 'Agent':
      return `Agent: ${oneLine(input.description || input.subagent_type || 'subtask', 70)}`;
    case 'TodoWrite':
      return 'Updating todo list';
    default:
      if (name.startsWith('mcp__')) {
        const [, server, tool] = name.split('__');
        return `${server}: ${tool}`;
      }
      return name || 'Working';
  }
}

/** Longer detail shown on an approval card. */
function detail(name = '', input = {}) {
  input = input || {};
  if (input.command) return String(input.command).slice(0, 800);
  if (input.file_path) return String(input.file_path);
  if (input.notebook_path) return String(input.notebook_path);
  if (input.url) return String(input.url);
  if (input.query) return String(input.query);
  try {
    const s = JSON.stringify(input);
    return s === '{}' ? name : s.slice(0, 600);
  } catch {
    return name;
  }
}

module.exports = { activity, detail, oneLine };
