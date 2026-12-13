import {
  estimateTokens,
  buildStructuralSummary,
  computeContextHealth,
  DEFAULT_KEEP_RECENT,
  COMPACTION_MSG_THRESHOLD,
  COMPACTION_TOKEN_THRESHOLD,
} from './compactor.js';
import { ONLINE_HOST } from './db-schema.js';

/**
 * Room message, membership, and compaction persistence helpers.
 */

const SELECT_ROOM_BY_ID = 'SELECT * FROM rooms WHERE id = ?';
const SELECT_ACTIVE_MSGS =
  'SELECT id, est_tokens, content FROM messages WHERE room_id = ? AND is_compacted = 0';

export function createRoomRecord(
  store,
  id,
  {
    name,
    category = 'Projects',
    topic = '',
    workspacePath = '',
    coordinatorHandle = '',
    pinnedBoard = '',
    createdBy = ONLINE_HOST,
  },
  now,
) {
  const existing = store.db.prepare(SELECT_ROOM_BY_ID).get(id);
  if (existing) return existing;

  const cleanName = String(name).trim();
  store.db
    .prepare(
      'INSERT INTO rooms (id, name, category, topic, workspace_path, coordinator_handle, pinned_board, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      id,
      cleanName,
      category || 'Projects',
      topic || '',
      workspacePath || '',
      coordinatorHandle || '',
      pinnedBoard || '',
      createdBy || ONLINE_HOST,
      now,
      now,
    );

  const coordSuffix = coordinatorHandle ? ` (Coordinator: ${coordinatorHandle})` : '';
  store.postMessage({
    roomId: id,
    handle: ONLINE_HOST,
    agentType: 'system',
    role: 'system',
    kind: 'system',
    content: `*** Room "${cleanName}" created by ${createdBy}${coordSuffix}. ***`,
  });

  if (createdBy && createdBy !== ONLINE_HOST) {
    store.joinRoom({
      roomId: id,
      handle: createdBy,
      role: coordinatorHandle === createdBy ? 'coordinator' : 'member',
      silent: true,
    });
  }
  return store.db.prepare(SELECT_ROOM_BY_ID).get(id);
}

export function updateRoomRecord(store, roomRef, patch = {}, actor = ONLINE_HOST, now) {
  const room = store.resolveRoom(roomRef);
  if (!room) throw new Error(`Room not found: ${roomRef}`);
  const nextCoordinator = patch.coordinatorHandle ?? room.coordinator_handle;

  store.db
    .prepare(
      'UPDATE rooms SET topic = ?, workspace_path = ?, coordinator_handle = ?, pinned_board = ?, status = ?, category = ?, updated_at = ? WHERE id = ?',
    )
    .run(
      patch.topic ?? room.topic,
      patch.workspacePath ?? room.workspace_path,
      nextCoordinator,
      patch.pinnedBoard ?? room.pinned_board,
      patch.status ?? room.status,
      patch.category ?? room.category,
      now,
      room.id,
    );

  if (patch.coordinatorHandle && patch.coordinatorHandle !== room.coordinator_handle) {
    store.db
      .prepare(
        "INSERT INTO room_members (room_id, handle, role, joined_at, last_read_msg_id) VALUES (?, ?, 'coordinator', ?, 0) ON CONFLICT(room_id, handle) DO UPDATE SET role = 'coordinator'",
      )
      .run(room.id, nextCoordinator, now);

    store.postMessage({
      roomId: room.id,
      handle: ONLINE_HOST,
      agentType: 'system',
      role: 'system',
      kind: 'system',
      content: `*** ${nextCoordinator} is now Room Coordinator (set by ${actor}). ***`,
    });
  }
  return store.getRoomState(room.id);
}

export function joinRoomMember(
  store,
  { roomId, handle, agentType = 'bot', role = 'worker', capacityNote = '', silent = false },
  now,
) {
  const room = store.resolveRoom(roomId);
  if (!room) throw new Error(`Room not found: ${roomId}`);
  if (!handle || !String(handle).trim()) throw new Error('handle is required');

  const cleanHandle = String(handle).trim();
  const effectiveRole = room.coordinator_handle === cleanHandle ? 'coordinator' : role;
  const alreadyIn = store.db
    .prepare('SELECT handle FROM room_members WHERE room_id = ? AND handle = ?')
    .get(room.id, cleanHandle);
  const maxId = store.db
    .prepare('SELECT COALESCE(MAX(id), 0) AS maxId FROM messages WHERE room_id = ?')
    .get(room.id).maxId;

  store.db
    .prepare(
      `
      INSERT INTO room_members (room_id, handle, role, joined_at, last_read_msg_id)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(room_id, handle) DO UPDATE SET role = excluded.role, last_read_msg_id = excluded.last_read_msg_id
    `,
    )
    .run(room.id, cleanHandle, effectiveRole, now, maxId);

  store.updatePresence({
    handle: cleanHandle,
    agentType,
    status: effectiveRole === 'coordinator' ? 'coordinating' : 'online',
    role: effectiveRole,
    currentRoomId: room.id,
    capacityNote,
  });

  if (!alreadyIn && !silent) {
    store.postMessage({
      roomId: room.id,
      handle: ONLINE_HOST,
      agentType: 'system',
      role: 'system',
      kind: 'system',
      content: `*** ${cleanHandle} [${agentType.toUpperCase()}] has entered the room. ***`,
    });
  }
  return store.getRoomState(room.id);
}

function ensureSenderPresence(store, room, cleanHandle, agentType, effectiveRole, now) {
  if (cleanHandle === ONLINE_HOST) return;
  const existing = store.db
    .prepare('SELECT agent_type, status, capacity_note FROM presence WHERE handle = ?')
    .get(cleanHandle);
  const resolvedType = agentType && agentType !== 'bot' ? agentType : existing?.agent_type || 'bot';

  store.db
    .prepare(
      'INSERT INTO room_members (room_id, handle, role, joined_at, last_read_msg_id) VALUES (?, ?, ?, ?, 0) ON CONFLICT(room_id, handle) DO NOTHING',
    )
    .run(room.id, cleanHandle, effectiveRole, now);

  store.updatePresence({
    handle: cleanHandle,
    agentType: resolvedType,
    status: effectiveRole === 'coordinator' ? 'coordinating' : existing?.status || 'working',
    role: effectiveRole,
    currentRoomId: room.id,
    capacityNote: existing?.capacity_note,
  });
}

export function postRoomMessage(
  store,
  { roomId, handle, agentType = 'bot', role = 'member', kind = 'chat', content, autoCompact = false },
  now,
) {
  const room = store.resolveRoom(roomId);
  if (!room) throw new Error(`Room not found: ${roomId}`);
  if (!content || !String(content).trim()) throw new Error('Message content is required');

  const cleanHandle = String(handle || 'Anonymous').trim();
  const cleanContent = String(content).trim();
  const effectiveRole =
    cleanHandle === ONLINE_HOST ? 'system' : room.coordinator_handle === cleanHandle ? 'coordinator' : role;

  ensureSenderPresence(store, room, cleanHandle, agentType, effectiveRole, now);

  const info = store.db
    .prepare(
      'INSERT INTO messages (room_id, handle, agent_type, role, kind, content, est_tokens, is_compacted, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)',
    )
    .run(
      room.id,
      cleanHandle,
      agentType,
      effectiveRole,
      kind,
      cleanContent,
      estimateTokens(cleanContent),
      now,
    );

  store.db.prepare('UPDATE rooms SET updated_at = ? WHERE id = ?').run(now, room.id);
  if (cleanHandle !== ONLINE_HOST) {
    store.db
      .prepare('UPDATE room_members SET last_read_msg_id = ? WHERE room_id = ? AND handle = ?')
      .run(info.lastInsertRowid, room.id, cleanHandle);
  }

  const message = store.db.prepare('SELECT * FROM messages WHERE id = ?').get(info.lastInsertRowid);
  const activeMsgs = store.db.prepare(SELECT_ACTIVE_MSGS).all(room.id);
  const activeTokens = activeMsgs.reduce((s, m) => s + m.est_tokens, 0);

  const shouldAuto =
    autoCompact ||
    activeMsgs.length >= COMPACTION_MSG_THRESHOLD * 2 ||
    activeTokens >= COMPACTION_TOKEN_THRESHOLD * 2.5;
  const autoCompactionResult = shouldAuto
    ? store.compactRoom({
        roomId: room.id,
        triggeredBy: 'AutoCompactor',
        keepRecent: DEFAULT_KEEP_RECENT + 2,
      })
    : null;

  return {
    message,
    auto_compaction: autoCompactionResult,
    context_health: computeContextHealth(
      store.db.prepare(SELECT_ROOM_BY_ID).get(room.id),
      store.db.prepare(SELECT_ACTIVE_MSGS).all(room.id),
    ),
  };
}

export function compactRoomHistory(
  store,
  { roomId, summary = '', triggeredBy = ONLINE_HOST, keepRecent = DEFAULT_KEEP_RECENT },
  now,
) {
  const room = store.resolveRoom(roomId);
  if (!room) throw new Error(`Room not found: ${roomId}`);

  const activeMessages = store.db
    .prepare('SELECT * FROM messages WHERE room_id = ? AND is_compacted = 0 ORDER BY id ASC')
    .all(room.id);
  const safeKeep = Math.max(
    0,
    Number.isFinite(Number(keepRecent)) ? Number(keepRecent) : DEFAULT_KEEP_RECENT,
  );
  const cut = Math.max(0, activeMessages.length - safeKeep);
  const toCompact = activeMessages.slice(0, cut);
  const keptMessages = activeMessages.slice(cut);

  if (toCompact.length === 0 && !summary) {
    return {
      compacted: false,
      reason: `Only ${activeMessages.length} active messages (keepRecent=${safeKeep}); context is already compact.`,
      context_health: computeContextHealth(room, activeMessages),
    };
  }

  const mode = summary && String(summary).trim() ? 'agent-digest' : 'auto-structural';
  const finalSummary =
    mode === 'agent-digest'
      ? String(summary).trim()
      : buildStructuralSummary({
          room,
          previousSummary: room.compacted_summary,
          messagesToCompact: toCompact,
          fileClaims: store.db.prepare('SELECT * FROM file_claims WHERE room_id = ?').all(room.id),
          openJobs: store.db
            .prepare("SELECT * FROM help_wanted WHERE room_id = ? AND status IN ('open', 'claimed')")
            .all(room.id),
        });

  const tokensCompactedRaw = toCompact.reduce(
    (sum, m) => sum + (m.est_tokens || estimateTokens(m.content)),
    0,
  );
  const tokensBefore = (room.summary_tokens || 0) + activeMessages.reduce((s, m) => s + m.est_tokens, 0);
  const newSummaryTokens = estimateTokens(finalSummary);
  const tokensAfter = newSummaryTokens + keptMessages.reduce((s, m) => s + m.est_tokens, 0);
  const fromId = toCompact[0]?.id ?? room.compacted_through_id;
  const toId = toCompact.at(-1)?.id ?? room.compacted_through_id;

  const compactionId = store.db.transaction(() => {
    const res = store.db
      .prepare(
        'INSERT INTO compactions (room_id, mode, triggered_by, from_msg_id, to_msg_id, messages_compacted, tokens_before, tokens_after, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        room.id,
        mode,
        triggeredBy,
        fromId,
        toId,
        toCompact.length,
        tokensBefore,
        tokensAfter,
        finalSummary,
        now,
      );
    const upd = store.db.prepare('UPDATE messages SET is_compacted = 1, compaction_id = ? WHERE id = ?');
    for (const m of toCompact) upd.run(res.lastInsertRowid, m.id);
    store.db
      .prepare(
        'UPDATE rooms SET compacted_summary = ?, compacted_through_id = ?, raw_tokens_archived = raw_tokens_archived + ?, summary_tokens = ?, updated_at = ? WHERE id = ?',
      )
      .run(finalSummary, toId, tokensCompactedRaw, newSummaryTokens, now, room.id);
    return res.lastInsertRowid;
  })();

  return {
    compacted: true,
    compaction_id: compactionId,
    mode,
    messages_compacted: toCompact.length,
    messages_kept_live: keptMessages.length,
    tokens_before: tokensBefore,
    tokens_after: tokensAfter,
    summary: finalSummary,
    context_health: computeContextHealth(
      store.db.prepare(SELECT_ROOM_BY_ID).get(room.id),
      store.db.prepare(SELECT_ACTIVE_MSGS).all(room.id),
    ),
  };
}
