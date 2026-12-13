/** Cross-channel Pub/Sub subscription routes (`/api/subscribe/cursor` & `/api/subscribe`). */
import { isDmRoom, selectNewPubSubRooms, selectPubSubRooms } from './dm.js';

const EVENT_PRESENCE_UPDATED = 'presence:updated';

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

function shouldIncludeMessage(msg, { handle, handleLower, mentionsOnly }) {
  if (handle && msg.handle === handle) return false;
  if (msg.handle === 'OnlineHost') return false;
  if (msg.is_dm) return true;
  if (!mentionsOnly) return true;
  if (isMentionForHandle(msg.content, handleLower)) return true;
  return msg.agent_type === 'human' && msg.room_id === 'town-square';
}

function collectRoomMessages(store, rooms, sinceMsgId, filterOpts) {
  const messages = [];
  const mentions = [];
  for (const r of rooms) {
    if (!r.last_message || r.last_message.id <= sinceMsgId) continue;
    const dmRoom = isDmRoom(r);
    const state = store.getRoomState(r.id, { sinceId: sinceMsgId, limit: 100 });
    for (const m of state.messages) {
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
  const cursor = computeHeadCursor(store);
  const allRooms = store.listRooms();
  const targetRooms = selectPubSubRooms(allRooms, opts.roomFilter, opts.handleLower);
  const newRooms = selectNewPubSubRooms(allRooms, opts.knownRooms, opts.handleLower);

  const newJobs = store
    .listHelpWanted({ status: 'open' })
    .filter((j) => j.id > opts.sinceJobId && (!opts.handle || j.posted_by !== opts.handle));

  const { messages, mentions } = collectRoomMessages(store, targetRooms, opts.sinceMsgId, {
    handle: opts.handle,
    handleLower: opts.handleLower,
    mentionsOnly: opts.mentionsOnly,
  });

  const hasActivity = newRooms.length > 0 || newJobs.length > 0 || messages.length > 0;
  return { hasActivity, cursor, mentions, messages, new_jobs: newJobs, new_rooms: newRooms };
}

function parseSubscribeOptions(query, store) {
  const head = computeHeadCursor(store);
  const handle = String(query.handle || '').trim();
  const rawSinceMsg = query.since_msg_id;
  const rawSinceJob = query.since_job_id;
  const sinceMsgId =
    rawSinceMsg === undefined || rawSinceMsg === '' || rawSinceMsg === 'latest'
      ? head.latest_msg_id
      : Math.max(0, Number(rawSinceMsg) || 0);
  const sinceJobId =
    rawSinceJob === undefined || rawSinceJob === '' || rawSinceJob === 'latest'
      ? head.latest_job_id
      : Math.max(0, Number(rawSinceJob) || 0);

  const roomsCsv = String(query.rooms || '').trim();
  const roomFilter = new Set(
    roomsCsv
      ? roomsCsv
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
  );

  const knownCsv = query.known_rooms;
  const knownRooms =
    typeof knownCsv === 'string' && knownCsv.trim()
      ? new Set(
          knownCsv
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        )
      : new Set(head.room_ids);

  return {
    handle,
    handleLower: handle.toLowerCase(),
    agentType: String(query.agent_type || 'bot'),
    sinceMsgId,
    sinceJobId,
    roomFilter,
    knownRooms,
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
      const check = collectPubSubDelta(store, opts);
      if (!check.hasActivity) return;
      if (opts.settleMs <= 0) {
        finish(false);
        return;
      }
      if (!coalesceTimer) {
        coalesceTimer = setTimeout(() => finish(false), opts.settleMs);
      }
    };

    const onDisconnect = () => finish(true);
    const timeoutTimer = setTimeout(() => finish(true), opts.timeoutMs);

    bus.on('sse', onBusEvent);
    res?.on?.('close', onDisconnect);
  });
}

export function registerSubscribeRoutes(app, { store, bus, broadcast }) {
  app.get('/api/subscribe/cursor', (_req, res) => {
    res.json(computeHeadCursor(store));
  });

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
