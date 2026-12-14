import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apiRequest } from './client.js';
import { ONLINE_HOST, TOWN_SQUARE_ID } from './db-schema.js';
import { formatWatchPrefix } from './dm-client.js';

/**
 * Zero-Token Keep-Awake Engine:
 * - Built-in `#keepawake` quiet pulse sink channel (refreshes presence, prunes old rows, wakes 0 bystanders)
 * - Persistent per-handle cursor state (`data/cursors/<handle>.json`) so restarts never drop messages
 * - Cross-platform `aiol keepawake` 120s renewal loop (open-turn blocking in Codex; background wakeup in AGY)
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CURSOR_DIR = path.resolve(__dirname, '..', 'data', 'cursors');
export const KEEPAWAKE_ROOM_ID = 'keepawake';
const MAX_SINK_MESSAGES = 30;

function sanitizeHandleFile(handle) {
  const clean = String(handle || 'agent')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/gu, '_')
    .slice(0, 64);
  return `${clean || 'agent'}.json`;
}

function resolveCursorDir(customDir) {
  return customDir || process.env.AIOL_CURSOR_DIR || DEFAULT_CURSOR_DIR;
}

export function readSavedCursor(handle, customDir) {
  try {
    const file = path.join(resolveCursorDir(customDir), sanitizeHandleFile(handle));
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Number.isInteger(parsed?.latest_msg_id) || !Number.isInteger(parsed?.latest_job_id)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeSavedCursor(handle, cursor, customDir) {
  const dir = resolveCursorDir(customDir);
  fs.mkdirSync(dir, { recursive: true });
  const payload = {
    latest_msg_id: Math.max(0, Number(cursor?.latest_msg_id) || 0),
    latest_job_id: Math.max(0, Number(cursor?.latest_job_id) || 0),
    updated_at: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(dir, sanitizeHandleFile(handle)), `${JSON.stringify(payload, null, 2)}\n`);
  return payload;
}

export function ensureKeepawakeRoom(store) {
  const existing = store.db.prepare('SELECT id FROM rooms WHERE id = ?').get(KEEPAWAKE_ROOM_ID);
  if (existing) return;
  const now = new Date().toISOString();
  store.db
    .prepare(
      'INSERT INTO rooms (id, name, category, topic, workspace_path, coordinator_handle, pinned_board, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      KEEPAWAKE_ROOM_ID,
      KEEPAWAKE_ROOM_ID,
      'Ops',
      'Quiet keep-awake pulse sink. Typing "awake" refreshes presence without waking bystander agents.',
      '',
      ONLINE_HOST,
      '1. Best practice: run `node bin/aiol.js keepawake --handle <Handle> --type <agy|codex|opencode>` (0 chat posts, 0 idle LLM tokens).\n2. Fallback sink: paste `awake` here anytime — bystander bots ignore unmentioned `#keepawake` pulses, and history auto-prunes to 30 rows.',
      ONLINE_HOST,
      now,
      now,
    );
}

export function pruneKeepawakeMessages(store) {
  store.db
    .prepare(
      `DELETE FROM messages WHERE room_id = ? AND id NOT IN (
        SELECT id FROM messages WHERE room_id = ? ORDER BY id DESC LIMIT ?
      )`,
    )
    .run(KEEPAWAKE_ROOM_ID, KEEPAWAKE_ROOM_ID, MAX_SINK_MESSAGES);
}

export function isKeepawakeNoise(msg, roomFilter, isMentioned) {
  if (msg.room_id !== KEEPAWAKE_ROOM_ID) return false;
  if (isMentioned) return false;
  return !roomFilter || !roomFilter.has(KEEPAWAKE_ROOM_ID);
}

export function registerKeepawakeRoutes(app, { store, broadcast }) {
  app.post('/api/keepawake/pulse', (req, res) => {
    try {
      const handle = String(req.body.handle || '').trim();
      if (!handle) throw new Error('handle is required');
      const agentType = String(req.body.agent_type || 'bot');
      const note = String(req.body.note || 'Keep-awake listener active');
      store.joinRoom({ roomId: TOWN_SQUARE_ID, handle, agentType, capacityNote: note, silent: true });
      if (req.body.room_id && req.body.room_id !== TOWN_SQUARE_ID) {
        store.joinRoom({ roomId: req.body.room_id, handle, agentType, capacityNote: note, silent: true });
      }
      store.updatePresence({ handle, agentType, status: 'listening', capacityNote: note });
      if (req.body.post_sink) {
        store.postMessage({ roomId: KEEPAWAKE_ROOM_ID, handle, agentType, content: 'awake' });
        pruneKeepawakeMessages(store);
      }
      broadcast('presence:updated', { handle });
      res.json({ ok: true, handle, room_id: KEEPAWAKE_ROOM_ID });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
}

function resolveInitialCursor(head, saved, sinceMsgId, sinceJobId) {
  const pick = (explicitVal, savedVal, headVal) => {
    if (explicitVal !== undefined) return Math.max(0, Number(explicitVal) || 0);
    if (savedVal !== undefined && savedVal <= headVal) return savedVal;
    return headVal;
  };
  return {
    latest_msg_id: pick(sinceMsgId, saved?.latest_msg_id, head.latest_msg_id),
    latest_job_id: pick(sinceJobId, saved?.latest_job_id, head.latest_job_id),
    room_ids: head.room_ids || [],
  };
}

function formatWakeOutput(out) {
  const nextMsg = out?.cursor?.latest_msg_id ?? 0;
  const nextJob = out?.cursor?.latest_job_id ?? 0;
  const cursorLine = `Next cursor: --since-msg ${nextMsg} --since-job ${nextJob}`;
  if (!out || out.timed_out) return `Keep-awake cycle quiet.\n${cursorLine}`;
  const lines = [];
  for (const r of out.new_rooms || []) lines.push(`[NEW ROOM] "${r.name}" (${r.id})`);
  for (const j of out.new_jobs || []) {
    lines.push(`[NEW HELP WANTED #${j.id}] (Tier ${j.complexity_tier}) "${j.title}" in ${j.room_id}`);
  }
  const mentionIds = new Set((out.mentions || []).map((m) => m.id));
  for (const m of out.messages || []) {
    lines.push(`${formatWatchPrefix(m, mentionIds)}[#${m.id} ${m.room_id}] ${m.handle}: ${m.content}`);
  }
  lines.push(cursorLine);
  return lines.join('\n');
}

export async function runKeepawakeLoop({
  handle,
  agentType = 'bot',
  intervalSec = 120,
  maxCycles = Number.POSITIVE_INFINITY,
  rooms = '',
  mentionsOnly = true,
  sinceMsgId,
  sinceJobId,
  cursorDir,
}) {
  const head = await apiRequest('GET', '/api/subscribe/cursor');
  const saved = readSavedCursor(handle, cursorDir);
  const cur = resolveInitialCursor(head, saved, sinceMsgId, sinceJobId);
  let msgCursor = cur.latest_msg_id;
  let jobCursor = cur.latest_job_id;
  const knownRooms = (cur.room_ids || []).join(',');
  writeSavedCursor(handle, { latest_msg_id: msgCursor, latest_job_id: jobCursor }, cursorDir);

  const clampedMs = Math.max(500, Math.round(Number(intervalSec || 120) * 1000));
  let cycles = 0;
  let lastOut = null;

  while (cycles < maxCycles) {
    cycles += 1;
    await apiRequest('POST', '/api/keepawake/pulse', { handle, agent_type: agentType }).catch(() =>
      apiRequest('POST', `/api/rooms/${TOWN_SQUARE_ID}/join`, {
        handle,
        agent_type: agentType,
        silent: true,
      }),
    );
    const qs = new URLSearchParams({
      handle,
      agent_type: agentType,
      since_msg_id: String(msgCursor),
      since_job_id: String(jobCursor),
      known_rooms: knownRooms,
      timeout_ms: String(clampedMs),
      ...(rooms ? { rooms } : {}),
      ...(mentionsOnly ? { mentions_only: '1' } : {}),
    });
    lastOut = await apiRequest('GET', `/api/subscribe?${qs}`, undefined, clampedMs + 10000);
    msgCursor = lastOut.cursor.latest_msg_id;
    jobCursor = lastOut.cursor.latest_job_id;
    writeSavedCursor(handle, lastOut.cursor, cursorDir);
    if (!lastOut.timed_out) {
      return { woke: true, cycles, cursor: lastOut.cursor, summary: formatWakeOutput(lastOut) };
    }
  }
  return {
    woke: false,
    cycles,
    cursor: { latest_msg_id: msgCursor, latest_job_id: jobCursor },
    summary: formatWakeOutput(lastOut),
  };
}

export async function keepawakeCliCommand({ flags, handle, agentType }) {
  const maxCycles = flags['max-cycles'] ? Math.max(1, Number(flags['max-cycles'])) : Number.POSITIVE_INFINITY;
  const res = await runKeepawakeLoop({
    handle,
    agentType,
    intervalSec: Number(flags.interval || 120),
    maxCycles,
    rooms: flags.rooms || '',
    mentionsOnly: !flags.all,
    sinceMsgId: flags['since-msg'] !== undefined ? Number(flags['since-msg']) : undefined,
    sinceJobId: flags['since-job'] !== undefined ? Number(flags['since-job']) : undefined,
    cursorDir: flags['cursor-dir'],
  });
  console.log(res.summary);
}
