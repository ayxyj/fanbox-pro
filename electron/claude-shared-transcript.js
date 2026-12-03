'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const MAX_READ = 4 * 1024 * 1024;
const FILETIME_EPOCH = 116444736000000000n;
const cleanPrompt = text => text.replace(/\r\n?/g, '\n').trim();

async function readSession(file, process) {
  const info = await fs.lstat(file);
  if (!info.isFile() || info.size > 16384) return null;
  const record = JSON.parse(await fs.readFile(file, 'utf8'));
  if (record.pid !== process.pid || record.kind !== 'interactive' ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(record.sessionId) ||
      typeof record.cwd !== 'string' || !path.isAbsolute(record.cwd)) return null;
  const started = Number(/^\/Date\((\d+)\)\/$/.exec(process.started)?.[1]) || Date.parse(process.started);
  if (!/^\d{16,19}$/.test(record.procStart) || !Number.isFinite(started)) return null;
  const actual = Number((BigInt(record.procStart) - FILETIME_EPOCH) / 10000n);
  return Math.abs(started - actual) <= 5 ? record : null;
}

async function fileStat(file) {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile()) throw Error('Invalid Claude transcript');
    return stat;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

// Read only new rows in the session recorded for the pinned Claude process.
async function openSharedTranscript(processIdentity, prompt, config = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')) {
  try {
    const sessionFile = path.join(config, 'sessions', processIdentity.pid + '.json');
    const session = await readSession(sessionFile, processIdentity);
    if (!session) return null;
    const project = session.cwd.replace(/[^a-zA-Z0-9-]/g, '-');
    const file = path.join(config, 'projects', project, session.sessionId + '.jsonl');
    let identity = await fileStat(file), offset = identity?.size || 0;
    let matched = false, text = '', messageId, invalid = false;
    const wanted = cleanPrompt(prompt);
    return {
      status: session.status,
      async poll(submittedAt) {
        if (invalid) return null;
        try {
          const current = await readSession(sessionFile, processIdentity);
          if (!current || current.sessionId !== session.sessionId || current.cwd !== session.cwd) {
            invalid = true; return null;
          }
          const stat = await fileStat(file);
          if (!stat) return { status: current.status, matched, text };
          if (stat.size < offset || stat.size - offset > MAX_READ ||
              (identity && (stat.ino !== identity.ino || stat.dev !== identity.dev))) {
            invalid = true; return null;
          }
          identity ||= stat;
          if (stat.size > offset) {
            const fd = await fs.open(file, 'r');
            const buffer = Buffer.alloc(stat.size - offset);
            let bytesRead;
            try {
              const opened = await fd.stat();
              if (opened.ino !== stat.ino || opened.dev !== stat.dev) return null;
              ({ bytesRead } = await fd.read(buffer, 0, buffer.length, offset));
            } finally { await fd.close(); }
            const end = buffer.subarray(0, bytesRead).lastIndexOf(10);
            if (end < 0) return { status: current.status, matched, text };
            offset += end + 1;
            for (const line of buffer.subarray(0, end).toString('utf8').split('\n')) {
              let row;
              try { row = JSON.parse(line); } catch { continue; }
              if (row.sessionId !== session.sessionId || row.isSidechain || row.agent_id || row.isMeta) continue;
              const message = row.message;
              const blocks = Array.isArray(message?.content) ? message.content : [];
              const value = typeof message?.content === 'string' ? message.content :
                blocks.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n');
              if (row.type === 'user' && message?.role === 'user' && (value || !blocks.some(b => b?.type === 'tool_result'))) {
                if (matched || !(Date.parse(row.timestamp) >= submittedAt - 1000) || cleanPrompt(value) !== wanted) {
                  invalid = true; return null;
                }
                matched = true;
              }
              if (!matched || row.type !== 'assistant' || message?.role !== 'assistant') continue;
              if (message.id && message.id !== messageId) { messageId = message.id; text = ''; }
              if (blocks.some(b => b?.type === 'tool_use')) text = '';
              else if (value.trim()) text = (text ? text + '\n' + value : value).slice(0, 100000);
            }
          }
          return { status: current.status, matched, text };
        } catch { return null; }
      },
    };
  } catch { return null; }
}

module.exports = { openSharedTranscript };
