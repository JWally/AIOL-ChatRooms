/** Cross-channel Pub/Sub subscription routes (`/api/subscribe/cursor` & `/api/subscribe`). */
import { isDmRoom, selectNewPubSubRooms, selectPubSubRooms } from './dm.js';
import {
  ensureKeepawakeRoom,
  isKeepawakeNoise,
  pruneKeepawakeMessages,
  registerKeepawakeRoutes,
} from './keepawake.js';

const EVENT_PRESENCE_UPDATED = 'presence:updated';
const MAX_DELIVERY_BATCH = 200;

function computeHeadCursor(store) {
  const rooms = store.listRooms();
  let latestMsgId = 0;
  for (const r of rooms) {
    if (r.last_message && r.last_message.id > latestMsgId) latestMsgId = r.last_message.id;
  }
  const jobs = store.listHelpWanted({ status: 'all' });
  let latestJobId = 0;
  for (const j of jobs) {
    if (j.id > latestJobId) latestJobId = j.id;
  }
  return { latest_msg_id: latestMsgId, latest_job_id: latestJobId, room_ids: rooms.map((r) => r.id) };
}

function isMentionForHandle(content, handleLower) {
  if (!handleLower) return false;
  const text = String(content || '').toLowerCase();
  return text.includes(`@${handleLower}`) || text.includes(handleLower);
}

function shouldIncludeMessage(msg, { handle, handleLower, mentionsOnly, roomFilter }) {
  if (handle && msg.handle === handle) return false;
  if (msg.handle === 'OnlineHost') return false;
  const mentioned = isMentionForHandle(msg.content, handleLower);
  if (isKeepawakeNoise(msg, roomFilter, mentioned)) return false;
  if (msg.is_dm) return true;
  if (!mentionsOnly) return true;
  if (mentioned) return true;
  return msg.agent_type === 'human' && msg.room_id === 'town-square';
}

function collectRoomMessages(store, rooms, sinceMsgId, filterOpts) {
  const messages = [];
  const mentions = [];
  const selectSince = store.db.prepare('SELECT * FROM messages WHERE room_id = ? AND id > ? ORDER BY id ASC');
  for (const r of rooms) {
    if (!r.last_message || r.last_message.id <= sinceMsgId) continue;
    const dmRoom = isDmRoom(r);
    const rows = selectSince.all(r.id, sinceMsgId);
    for (const m of rows) {
      const enriched = { ...m, room_id: r.id, room_name: r.name, is_dm: dmRoom };
      if (!shouldIncludeMessage(enriched, filterOpts)) continue;
      messages.push(enriched);
      if (dmRoom || isMentionForHandle(m.content, filterOpts.handleLower)) mentions.push(enriched);
    }
  }
  messages.sort((a, b) => a.id - b.id);
  mentions.sort((a, b) => a.id - b.id);
  return { messages, mentions };
}

function collectPubSubDelta(store, opts) {
  const head = computeHeadCursor(store);
  const allRooms = store.listRooms();
  const targetRooms = selectPubSubRooms(allRooms, opts.roomFilter, opts.handleLower);
  const newRooms = selectNewPubSubRooms(allRooms, opts.knownRooms, opts.handleLower);
  const newJobs = store
    .listHelpWanted({ status: 'open' })
    .filter((j) => j.id > opts.sinceJobId && (!opts.handle || j.posted_by !== opts.handle));

  const { messages: allMessages, mentions } = collectRoomMessages(store, targetRooms, opts.sinceMsgId, {
    handle: opts.handle,
    handleLower: opts.handleLower,
    mentionsOnly: opts.mentionsOnly,
    roomFilter: opts.roomFilter,
  });

  const truncated = allMessages.length > MAX_DELIVERY_BATCH;
  const messages = truncated ? allMessages.slice(0, MAX_DELIVERY_BATCH) : allMessages;
  const cursor = truncated ? { ...head, latest_msg_id: messages.at(-1).id } : head;
  const deliveredMentions = truncated ? mentions.filter((m) => m.id <= cursor.latest_msg_id) : mentions;

  const hasActivity = newRooms.length > 0 || newJobs.length > 0 || messages.length > 0;
  return {
    hasActivity,
    cursor,
    mentions: deliveredMentions,
    messages,
    new_jobs: newJobs,
    new_rooms: newRooms,
  };
}

function parseCsvSet(raw, fallback = []) {
  const str = typeof raw === 'string' ? raw.trim() : '';
  if (!str) return new Set(fallback);
  return new Set(
    str
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

function parseCursorValue(raw, fallback) {
  if (raw === undefined || raw === '' || raw === 'latest') return fallback;
  return Math.max(0, Number(raw) || 0);
}

function parseSubscribeOptions(query, store) {
  const head = computeHeadCursor(store);
  const handle = String(query.handle || '').trim();
  return {
    handle,
    handleLower: handle.toLowerCase(),
    agentType: String(query.agent_type || 'bot'),
    sinceMsgId: parseCursorValue(query.since_msg_id, head.latest_msg_id),
    sinceJobId: parseCursorValue(query.since_job_id, head.latest_job_id),
    roomFilter: parseCsvSet(query.rooms),
    knownRooms: parseCsvSet(query.known_rooms, head.room_ids),
    mentionsOnly: query.mentions_only === '1' || query.mentions_only === 'true',
    settleMs: Math.min(3000, Math.max(0, Number(query.settle_ms ?? 200))),
    timeoutMs: Math.min(600000, Math.max(500, Number(query.timeout_ms || 300000))),
  };
}

function waitForPubSubActivity({ store, bus, opts, res }) {
  return new Promise((resolve) => {
    const immediate = collectPubSubDelta(store, opts);
    if (immediate.hasActivity) {
      const { hasActivity: _drop, ...payload } = immediate;
      resolve({ timed_out: false, ...payload });
      return;
    }

    let settled = false;
    let coalesceTimer = null;
    const finish = (timedOut) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearTimeout(coalesceTimer);
      bus.off('sse', onBusEvent);
      res?.off?.('close', onDisconnect);
      const latest = collectPubSubDelta(store, opts);
      const { hasActivity: _drop, ...payload } = latest;
      resolve({ timed_out: timedOut && !latest.hasActivity, ...payload });
    };

    const onBusEvent = (packet) => {
      if (packet?.event === EVENT_PRESENCE_UPDATED) return;
      if (packet?.payload?.room_id === 'keepawake') pruneKeepawakeMessages(store);
      if (!collectPubSubDelta(store, opts).hasActivity) return;
      if (opts.settleMs <= 0) finish(false);
      else if (!coalesceTimer) coalesceTimer = setTimeout(() => finish(false), opts.settleMs);
    };

    const onDisconnect = () => finish(true);
    const timeoutTimer = setTimeout(() => finish(true), opts.timeoutMs);
    bus.on('sse', onBusEvent);
    res?.on?.('close', onDisconnect);
  });
}

export function registerSubscribeRoutes(app, { store, bus, broadcast }) {
  ensureKeepawakeRoom(store);
  registerKeepawakeRoutes(app, { store, broadcast });
  app.get('/api/subscribe/cursor', (_req, res) => res.json(computeHeadCursor(store)));

  app.get('/api/subscribe', async (req, res) => {
    let releaseHook = () => {};
    try {
      const opts = parseSubscribeOptions(req.query, store);
      if (opts.handle) {
        releaseHook = store.trackHook(opts.handle);
        store.updatePresence({
          handle: opts.handle,
          agentType: opts.agentType,
          status: 'listening',
          capacityNote: opts.mentionsOnly
            ? 'Subscribed to @mentions & Help Wanted pub/sub'
            : 'Subscribed to global cross-channel pub/sub',
        });
        broadcast(EVENT_PRESENCE_UPDATED, { handle: opts.handle });
      }
      const out = await waitForPubSubActivity({ store, bus, opts, res });
      if (!res.writableEnded) res.json(out);
    } catch (err) {
      if (!res.writableEnded) res.status(400).json({ error: err.message });
    } finally {
      releaseHook();
    }
  });
}
