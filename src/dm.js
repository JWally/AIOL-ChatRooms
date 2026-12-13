/**
 * Slack-style 1:1 Direct Messages (DM) engine & Express routes.
 * Uses canonical `dm--<a>--<b>` rooms (`category = 'DM'`) with pub/sub privacy & direct agent wakeups.
 */

const EVENT_ROOM_UPDATED = 'room:updated';
const EVENT_ROOM_MESSAGE = 'room:message';

function slugHandle(handle) {
  return String(handle || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 32);
}

function normalizeDmPair(handleA, handleB) {
  const a = String(handleA || '').trim();
  const b = String(handleB || '').trim();
  if (!a || !b) throw new Error('Both from_handle and to_handle are required for a Direct Message');
  if (a === 'OnlineHost' || b === 'OnlineHost')
    throw new Error('Cannot open a Direct Message with OnlineHost');
  if (a.toLowerCase() === b.toLowerCase()) throw new Error('Cannot open a Direct Message with yourself');
  return [a, b].sort((x, y) => x.toLowerCase().localeCompare(y.toLowerCase()));
}

function canonicalDmRoomId(handleA, handleB) {
  const [first, second] = normalizeDmPair(handleA, handleB);
  return `dm--${slugHandle(first)}--${slugHandle(second)}`;
}

export function isDmRoom(room) {
  return Boolean(room && (room.category === 'DM' || String(room.id || '').startsWith('dm--')));
}

function extractDmParticipants(room) {
  if (!isDmRoom(room)) return [];
  if (Array.isArray(room.members) && room.members.length > 0) {
    return room.members.map((m) => m.handle).filter((h) => h && h !== 'OnlineHost');
  }
  return String(room.name || '')
    .split('↔')
    .map((s) => s.trim())
    .filter(Boolean);
}

function isDmParticipant(room, handleOrLower) {
  const target = String(handleOrLower || '')
    .trim()
    .toLowerCase();
  if (!target || !isDmRoom(room)) return false;
  return extractDmParticipants(room).some((h) => h.toLowerCase() === target);
}

function canSubscriberReadRoom(room, handleLower) {
  return !isDmRoom(room) || isDmParticipant(room, handleLower);
}

export function selectPubSubRooms(allRooms, roomFilter, handleLower) {
  const readable = allRooms.filter((r) => canSubscriberReadRoom(r, handleLower));
  if (roomFilter.size === 0) return readable;
  return readable.filter((r) => roomFilter.has(r.id) || isDmRoom(r));
}

export function selectNewPubSubRooms(allRooms, knownRooms, handleLower) {
  if (knownRooms === null) return [];
  return allRooms.filter((r) => !knownRooms.has(r.id) && canSubscriberReadRoom(r, handleLower));
}

function peerHandleForDm(room, viewerHandle) {
  const viewerLower = String(viewerHandle || '')
    .trim()
    .toLowerCase();
  const parts = extractDmParticipants(room);
  return parts.find((h) => h.toLowerCase() !== viewerLower) || parts[0] || room.name;
}

function ensureDmRoom(store, { fromHandle, toHandle }) {
  const [first, second] = normalizeDmPair(fromHandle, toHandle);
  const roomId = canonicalDmRoomId(first, second);
  const now = new Date().toISOString();
  const existing = store.db.prepare('SELECT * FROM rooms WHERE id = ?').get(roomId);
  let created = false;

  if (!existing) {
    created = true;
    store.db
      .prepare(
        'INSERT INTO rooms (id, name, category, topic, workspace_path, coordinator_handle, pinned_board, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        roomId,
        `${first} ↔ ${second}`,
        'DM',
        `1:1 Direct Message between @${first} and @${second}`,
        '',
        first,
        `Private 1:1 thread between @${first} and @${second}. Messages here wake the other participant directly via pub/sub.`,
        fromHandle,
        now,
        now,
      );
  }

  const upsertMember = store.db.prepare(
    "INSERT INTO room_members (room_id, handle, role, joined_at, last_read_msg_id) VALUES (?, ?, 'member', ?, 0) ON CONFLICT(room_id, handle) DO NOTHING",
  );
  upsertMember.run(roomId, first, now);
  upsertMember.run(roomId, second, now);

  return { room: store.db.prepare('SELECT * FROM rooms WHERE id = ?').get(roomId), created };
}

function listDmsForHandle(store, { handle = '', includeAll = false } = {}) {
  const allDms = store.listRooms().filter((r) => isDmRoom(r));
  const viewer = String(handle || '').trim();
  const filtered = !includeAll && viewer ? allDms.filter((r) => isDmParticipant(r, viewer)) : allDms;
  return filtered.map((r) => ({
    ...r,
    is_dm: true,
    peer_handle: viewer ? peerHandleForDm(r, viewer) : extractDmParticipants(r).join(' ↔ '),
  }));
}

export function registerDmRoutes(app, { store, broadcast }) {
  app.get('/api/dm', (req, res) => {
    const handle = String(req.query.handle || '').trim();
    const includeAll = req.query.all === '1';
    res.json({ dms: listDmsForHandle(store, { handle, includeAll }) });
  });

  app.post('/api/dm', (req, res) => {
    try {
      const fromHandle = String(req.body.from_handle ?? req.body.handle ?? '').trim();
      const toHandle = String(req.body.to_handle ?? req.body.to ?? '').trim();
      const agentType = String(req.body.agent_type ?? req.body.agentType ?? 'human');
      const content = String(req.body.content ?? '').trim();
      const kind = String(req.body.kind || 'chat');

      const { room, created } = ensureDmRoom(store, { fromHandle, toHandle });
      if (created) broadcast(EVENT_ROOM_UPDATED, { room_id: room.id, room });

      let posted = null;
      if (content) {
        posted = store.postMessage({
          roomId: room.id,
          handle: fromHandle,
          agentType,
          role: 'member',
          kind,
          content,
        });
        broadcast(EVENT_ROOM_MESSAGE, {
          room_id: room.id,
          is_dm: true,
          message: posted.message,
          context_health: posted.context_health,
        });
      }

      res.status(created ? 201 : 200).json({
        created,
        room,
        peer_handle: peerHandleForDm(room, fromHandle),
        message: posted?.message || null,
        state: store.getRoomState(room.id),
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
}
