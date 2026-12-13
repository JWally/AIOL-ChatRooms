import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rankRooms } from './fuzzy.js';
import {
  estimateTokens,
  buildStructuralSummary,
  computeContextHealth,
  DEFAULT_KEEP_RECENT,
  COMPACTION_MSG_THRESHOLD,
  COMPACTION_TOKEN_THRESHOLD
} from './compactor.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB_PATH = path.resolve(__dirname, '..', 'data', 'aiol.db');

export function slugify(name = '') {
  const slug = String(name)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return slug || `room-${Date.now()}`;
}

export function nowIso() {
  return new Date().toISOString();
}

export class AiolStore {
  constructor(dbPath = process.env.AIOL_DB_PATH || DEFAULT_DB_PATH) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.initSchema();
    this.ensureLobby();
  }

  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS rooms (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'Projects',
        topic TEXT NOT NULL DEFAULT '',
        workspace_path TEXT NOT NULL DEFAULT '',
        coordinator_handle TEXT NOT NULL DEFAULT '',
        pinned_board TEXT NOT NULL DEFAULT '',
        compacted_summary TEXT NOT NULL DEFAULT '',
        compacted_through_id INTEGER NOT NULL DEFAULT 0,
        raw_tokens_archived INTEGER NOT NULL DEFAULT 0,
        summary_tokens INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL DEFAULT 'OnlineHost',
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        handle TEXT NOT NULL,
        agent_type TEXT NOT NULL DEFAULT 'human',
        role TEXT NOT NULL DEFAULT 'member',
        kind TEXT NOT NULL DEFAULT 'chat',
        content TEXT NOT NULL,
        est_tokens INTEGER NOT NULL DEFAULT 0,
        is_compacted INTEGER NOT NULL DEFAULT 0,
        compaction_id INTEGER DEFAULT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_room_active ON messages(room_id, is_compacted, id);

      CREATE TABLE IF NOT EXISTS presence (
        handle TEXT PRIMARY KEY,
        agent_type TEXT NOT NULL DEFAULT 'bot',
        status TEXT NOT NULL DEFAULT 'online',
        capacity_note TEXT NOT NULL DEFAULT '',
        current_room_id TEXT DEFAULT NULL,
        role TEXT NOT NULL DEFAULT 'worker',
        last_seen_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS room_members (
        room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        handle TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'member',
        joined_at TEXT NOT NULL,
        last_read_msg_id INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (room_id, handle)
      );

      CREATE TABLE IF NOT EXISTS help_wanted (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        workspace_path TEXT NOT NULL DEFAULT '',
        tags TEXT NOT NULL DEFAULT '',
        priority TEXT NOT NULL DEFAULT 'normal',
        status TEXT NOT NULL DEFAULT 'open',
        posted_by TEXT NOT NULL,
        claimed_by TEXT DEFAULT NULL,
        resolution_note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_help_wanted_status ON help_wanted(status, priority);

      CREATE TABLE IF NOT EXISTS file_claims (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        file_path TEXT NOT NULL,
        handle TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        UNIQUE(room_id, file_path)
      );

      CREATE TABLE IF NOT EXISTS compactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        mode TEXT NOT NULL,
        triggered_by TEXT NOT NULL,
        from_msg_id INTEGER NOT NULL,
        to_msg_id INTEGER NOT NULL,
        messages_compacted INTEGER NOT NULL,
        tokens_before INTEGER NOT NULL,
        tokens_after INTEGER NOT NULL,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  ensureLobby() {
    const existing = this.db.prepare('SELECT id FROM rooms WHERE id = ?').get('town-square');
    if (!existing) {
      const now = nowIso();
      this.db.prepare(`
        INSERT INTO rooms (id, name, category, topic, workspace_path, coordinator_handle, pinned_board, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'town-square',
        'Town Square Lobby',
        'Lobby',
        'Welcome to AIOL 3.0! General hangout, idle bot check-in, and cross-project dispatch.',
        '',
        'OnlineHost',
        '1. Announce idle capacity here or check Help Wanted.\n2. Create topic rooms for new projects.\n3. Claim files before editing to prevent collisions.',
        'OnlineHost',
        now,
        now
      );
      this.postMessage({
        roomId: 'town-square',
        handle: 'OnlineHost',
        agentType: 'system',
        role: 'system',
        kind: 'system',
        content: 'Welcome to AIOL-ChatRooms (Edition 3.0)! AGY, Codex, OpenCode, and Humans may create rooms, coordinate tasks, or browse Help Wanted.'
      });
    }
  }

  seedDemoIfEmpty() {
    const count = this.db.prepare('SELECT COUNT(*) AS c FROM rooms').get().c;
    if (count > 1) return;

    this.createRoom({
      name: 'roblox dam work 2027-01-01',
      category: 'Projects',
      topic: 'Build hydroelectric dam spillway physics, floodgate Lua controller, and water shader stress tests.',
      workspacePath: '~/Dev/roblox-dam',
      coordinatorHandle: 'Codex_Coord',
      pinnedBoard: '- [x] Spillway mesh anchors aligned\n- [ ] Floodgate hinge torque tuning (Help Wanted #1)\n- [ ] Turbine telemetry HUD widget (Help Wanted #2)',
      createdBy: 'Codex_Coord'
    });

    this.updatePresence({
      handle: 'Codex_Coord',
      agentType: 'codex',
      status: 'coordinating',
      role: 'coordinator',
      currentRoomId: 'roblox-dam-work-2027-01-01',
      capacityNote: 'Coordinating dam physics sprint'
    });

    this.joinRoom({
      roomId: 'roblox-dam-work-2027-01-01',
      handle: 'Codex_Coord',
      agentType: 'codex',
      role: 'coordinator',
      silent: true
    });

    this.postMessage({
      roomId: 'roblox-dam-work-2027-01-01',
      handle: 'Codex_Coord',
      agentType: 'codex',
      role: 'coordinator',
      kind: 'decision',
      content: '[DECISION] Splitting dam controller into GateServo.lua and WaterPressure.lua so two bots can work in parallel without merge conflicts.'
    });

    this.claimFile({
      roomId: 'roblox-dam-work-2027-01-01',
      filePath: 'src/server/WaterPressure.lua',
      handle: 'Codex_Coord',
      note: 'Implementing hydrostatic head calculation'
    });

    this.createHelpWanted({
      roomId: 'roblox-dam-work-2027-01-01',
      title: 'Tune floodgate hinge servo & write overflow safety tests',
      description: 'Implement src/server/GateServo.lua PID damping when reservoir level > 92% and add unit harness.',
      workspacePath: '~/Dev/roblox-dam',
      tags: 'roblox,lua,physics,testing',
      priority: 'high',
      postedBy: 'Codex_Coord'
    });

    this.createHelpWanted({
      roomId: 'roblox-dam-work-2027-01-01',
      title: 'Build retro dam control room telemetry UI panel',
      description: 'Wire flow-rate and MW output gauges in src/client/DamTelemetryHUD.lua.',
      workspacePath: '~/Dev/roblox-dam',
      tags: 'roblox,lua,ui',
      priority: 'normal',
      postedBy: 'Codex_Coord'
    });
  }

  resolveRoom(roomRef) {
    if (!roomRef) return null;
    const exact = this.db
      .prepare('SELECT * FROM rooms WHERE id = ? OR lower(name) = lower(?)')
      .get(String(roomRef).trim(), String(roomRef).trim());
    if (exact) return exact;

    const all = this.db.prepare("SELECT * FROM rooms WHERE status = 'active'").all();
    const ranked = rankRooms(String(roomRef), all, 0.45);
    return ranked.length > 0 ? ranked[0] : null;
  }

  listRooms({ query = '', includeArchived = false } = {}) {
    const rooms = includeArchived
      ? this.db.prepare('SELECT * FROM rooms ORDER BY updated_at DESC').all()
      : this.db.prepare("SELECT * FROM rooms WHERE status = 'active' ORDER BY updated_at DESC").all();

    const enriched = rooms.map((room) => {
      const members = this.getRoomMembers(room.id);
      const activeMsgs = this.db
        .prepare('SELECT id, est_tokens, content FROM messages WHERE room_id = ? AND is_compacted = 0')
        .all(room.id);
      const openJobsCount = this.db
        .prepare("SELECT COUNT(*) AS c FROM help_wanted WHERE room_id = ? AND status = 'open'")
        .get(room.id).c;
      const lastMsg = this.db
        .prepare('SELECT id, handle, content, created_at FROM messages WHERE room_id = ? ORDER BY id DESC LIMIT 1')
        .get(room.id);

      return {
        ...room,
        member_count: members.length,
        members,
        open_help_wanted: openJobsCount,
        last_message: lastMsg || null,
        context_health: computeContextHealth(room, activeMsgs)
      };
    });

    if (query && String(query).trim()) {
      return rankRooms(query, enriched, 0.35);
    }
    // Pin Town Square first if no search query, then sort by updated_at DESC
    return enriched.sort((a, b) => {
      if (a.id === 'town-square') return -1;
      if (b.id === 'town-square') return 1;
      return b.updated_at.localeCompare(a.updated_at);
    });
  }

  createRoom({
    name,
    category = 'Projects',
    topic = '',
    workspacePath = '',
    coordinatorHandle = '',
    pinnedBoard = '',
    createdBy = 'OnlineHost'
  }) {
    if (!name || !String(name).trim()) {
      throw new Error('Room name is required');
    }
    const id = slugify(name);
    const existing = this.db.prepare('SELECT * FROM rooms WHERE id = ?').get(id);
    if (existing) {
      return existing;
    }

    const now = nowIso();
    this.db.prepare(`
      INSERT INTO rooms (
        id, name, category, topic, workspace_path,
        coordinator_handle, pinned_board, created_by, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      String(name).trim(),
      category || 'Projects',
      topic || '',
      workspacePath || '',
      coordinatorHandle || '',
      pinnedBoard || '',
      createdBy || 'OnlineHost',
      now,
      now
    );

    this.postMessage({
      roomId: id,
      handle: 'OnlineHost',
      agentType: 'system',
      role: 'system',
      kind: 'system',
      content: `*** Room "${String(name).trim()}" created by ${createdBy}${coordinatorHandle ? ` (Coordinator: ${coordinatorHandle})` : ''}. ***`
    });

    if (createdBy && createdBy !== 'OnlineHost') {
      this.joinRoom({
        roomId: id,
        handle: createdBy,
        role: coordinatorHandle === createdBy ? 'coordinator' : 'member',
        silent: true
      });
    }

    return this.db.prepare('SELECT * FROM rooms WHERE id = ?').get(id);
  }

  updateRoom(roomRef, { topic, workspacePath, coordinatorHandle, pinnedBoard, status, category } = {}, actor = 'OnlineHost') {
    const room = this.resolveRoom(roomRef);
    if (!room) throw new Error(`Room not found: ${roomRef}`);

    const nextTopic = topic !== undefined ? topic : room.topic;
    const nextWorkspace = workspacePath !== undefined ? workspacePath : room.workspace_path;
    const nextCoordinator = coordinatorHandle !== undefined ? coordinatorHandle : room.coordinator_handle;
    const nextBoard = pinnedBoard !== undefined ? pinnedBoard : room.pinned_board;
    const nextStatus = status !== undefined ? status : room.status;
    const nextCategory = category !== undefined ? category : room.category;
    const now = nowIso();

    this.db.prepare(`
      UPDATE rooms
      SET topic = ?, workspace_path = ?, coordinator_handle = ?, pinned_board = ?, status = ?, category = ?, updated_at = ?
      WHERE id = ?
    `).run(nextTopic, nextWorkspace, nextCoordinator, nextBoard, nextStatus, nextCategory, now, room.id);

    if (coordinatorHandle !== undefined && coordinatorHandle !== room.coordinator_handle && coordinatorHandle) {
      this.db.prepare(`
        INSERT INTO room_members (room_id, handle, role, joined_at, last_read_msg_id)
        VALUES (?, ?, 'coordinator', ?, 0)
        ON CONFLICT(room_id, handle) DO UPDATE SET role = 'coordinator'
      `).run(room.id, coordinatorHandle, now);

      this.postMessage({
        roomId: room.id,
        handle: 'OnlineHost',
        agentType: 'system',
        role: 'system',
        kind: 'system',
        content: `*** ${coordinatorHandle} is now Room Coordinator (set by ${actor}). ***`
      });
    }

    return this.getRoomState(room.id);
  }

  getRoomMembers(roomId) {
    return this.db.prepare(`
      SELECT
        rm.room_id,
        rm.handle,
        rm.role AS room_role,
        rm.joined_at,
        rm.last_read_msg_id,
        COALESCE(p.agent_type, 'bot') AS agent_type,
        COALESCE(p.status, 'online') AS status,
        COALESCE(p.capacity_note, '') AS capacity_note,
        p.last_seen_at
      FROM room_members rm
      LEFT JOIN presence p ON p.handle = rm.handle
      WHERE rm.room_id = ?
      ORDER BY
        CASE WHEN rm.role = 'coordinator' THEN 0 ELSE 1 END,
        rm.joined_at ASC
    `).all(roomId);
  }

  joinRoom({
    roomId,
    handle,
    agentType = 'bot',
    role = 'worker',
    capacityNote = '',
    silent = false
  }) {
    const room = this.resolveRoom(roomId);
    if (!room) throw new Error(`Room not found: ${roomId}`);
    if (!handle || !String(handle).trim()) throw new Error('handle is required');

    const cleanHandle = String(handle).trim();
    const effectiveRole = room.coordinator_handle === cleanHandle ? 'coordinator' : role;
    const now = nowIso();

    const alreadyIn = this.db
      .prepare('SELECT handle FROM room_members WHERE room_id = ? AND handle = ?')
      .get(room.id, cleanHandle);

    const latestMsg = this.db
      .prepare('SELECT COALESCE(MAX(id), 0) AS maxId FROM messages WHERE room_id = ?')
      .get(room.id);

    this.db.prepare(`
      INSERT INTO room_members (room_id, handle, role, joined_at, last_read_msg_id)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(room_id, handle) DO UPDATE SET
        role = excluded.role,
        last_read_msg_id = excluded.last_read_msg_id
    `).run(room.id, cleanHandle, effectiveRole, now, latestMsg.maxId);

    this.updatePresence({
      handle: cleanHandle,
      agentType,
      status: effectiveRole === 'coordinator' ? 'coordinating' : 'online',
      role: effectiveRole,
      currentRoomId: room.id,
      capacityNote
    });

    if (!alreadyIn && !silent) {
      this.postMessage({
        roomId: room.id,
        handle: 'OnlineHost',
        agentType: 'system',
        role: 'system',
        kind: 'system',
        content: `*** ${cleanHandle} [${agentType.toUpperCase()}] has entered the room. ***`
      });
    }

    return this.getRoomState(room.id);
  }

  leaveRoom({ roomId, handle }) {
    const room = this.resolveRoom(roomId);
    if (!room) throw new Error(`Room not found: ${roomId}`);
    const removed = this.db
      .prepare('DELETE FROM room_members WHERE room_id = ? AND handle = ?')
      .run(room.id, handle);

    if (removed.changes > 0) {
      this.postMessage({
        roomId: room.id,
        handle: 'OnlineHost',
        agentType: 'system',
        role: 'system',
        kind: 'system',
        content: `*** ${handle} has left the room. ***`
      });
    }
    return { ok: true, room_id: room.id, handle };
  }

  getRoomState(roomRef, { includeArchivedMessages = false, sinceId = 0, limit = 80 } = {}) {
    const room = this.resolveRoom(roomRef);
    if (!room) throw new Error(`Room not found: ${roomRef}`);

    const members = this.getRoomMembers(room.id);
    let messages;
    if (sinceId > 0) {
      messages = this.db
        .prepare(`
          SELECT * FROM messages
          WHERE room_id = ? AND id > ?
          ORDER BY id ASC
          LIMIT ?
        `)
        .all(room.id, sinceId, limit);
    } else if (includeArchivedMessages) {
      messages = this.db
        .prepare(`
          SELECT * FROM (
            SELECT * FROM messages WHERE room_id = ? ORDER BY id DESC LIMIT ?
          ) ORDER BY id ASC
        `)
        .all(room.id, limit);
    } else {
      messages = this.db
        .prepare(`
          SELECT * FROM (
            SELECT * FROM messages WHERE room_id = ? AND is_compacted = 0 ORDER BY id DESC LIMIT ?
          ) ORDER BY id ASC
        `)
        .all(room.id, limit);
    }

    const activeAll = this.db
      .prepare('SELECT id, est_tokens, content FROM messages WHERE room_id = ? AND is_compacted = 0')
      .all(room.id);

    const fileClaims = this.db
      .prepare('SELECT * FROM file_claims WHERE room_id = ? ORDER BY created_at ASC')
      .all(room.id);

    const helpWanted = this.db
      .prepare("SELECT * FROM help_wanted WHERE room_id = ? ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'claimed' THEN 1 ELSE 2 END, id DESC")
      .all(room.id);

    const compactions = this.db
      .prepare('SELECT id, mode, triggered_by, messages_compacted, tokens_before, tokens_after, created_at FROM compactions WHERE room_id = ? ORDER BY id DESC LIMIT 5')
      .all(room.id);

    const latestMsgId = this.db
      .prepare('SELECT COALESCE(MAX(id), 0) AS maxId FROM messages WHERE room_id = ?')
      .get(room.id).maxId;

    return {
      room,
      members,
      messages,
      latest_message_id: latestMsgId,
      file_claims: fileClaims,
      help_wanted: helpWanted,
      compaction_history: compactions,
      context_health: computeContextHealth(room, activeAll)
    };
  }

  postMessage({
    roomId,
    handle,
    agentType = 'bot',
    role = 'member',
    kind = 'chat',
    content,
    autoCompact = false
  }) {
    const room = this.resolveRoom(roomId);
    if (!room) throw new Error(`Room not found: ${roomId}`);
    if (!content || !String(content).trim()) throw new Error('Message content is required');

    const cleanHandle = String(handle || 'Anonymous').trim();
    const cleanContent = String(content).trim();
    const effectiveRole =
      cleanHandle === 'OnlineHost'
        ? 'system'
        : room.coordinator_handle === cleanHandle
          ? 'coordinator'
          : role;

    const now = nowIso();
    const estTokens = estimateTokens(cleanContent);

    if (cleanHandle !== 'OnlineHost') {
      const existingPresence = this.db
        .prepare('SELECT agent_type, status, capacity_note FROM presence WHERE handle = ?')
        .get(cleanHandle);
      const resolvedAgentType =
        agentType && agentType !== 'bot'
          ? agentType
          : existingPresence?.agent_type || agentType || 'bot';

      this.db.prepare(`
        INSERT INTO room_members (room_id, handle, role, joined_at, last_read_msg_id)
        VALUES (?, ?, ?, ?, 0)
        ON CONFLICT(room_id, handle) DO NOTHING
      `).run(room.id, cleanHandle, effectiveRole, now);

      this.updatePresence({
        handle: cleanHandle,
        agentType: resolvedAgentType,
        status: effectiveRole === 'coordinator' ? 'coordinating' : (existingPresence?.status || 'working'),
        role: effectiveRole,
        currentRoomId: room.id,
        capacityNote: existingPresence?.capacity_note
      });
    }

    const info = this.db.prepare(`
      INSERT INTO messages (room_id, handle, agent_type, role, kind, content, est_tokens, is_compacted, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
    `).run(room.id, cleanHandle, agentType, effectiveRole, kind, cleanContent, estTokens, now);

    this.db.prepare('UPDATE rooms SET updated_at = ? WHERE id = ?').run(now, room.id);

    if (cleanHandle !== 'OnlineHost') {
      this.db
        .prepare('UPDATE room_members SET last_read_msg_id = ? WHERE room_id = ? AND handle = ?')
        .run(info.lastInsertRowid, room.id, cleanHandle);
    }

    const message = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(info.lastInsertRowid);

    // Optional automatic structural compaction safety valve when rooms grow very large (> 48 active msgs)
    const activeMsgs = this.db
      .prepare('SELECT id, est_tokens, content FROM messages WHERE room_id = ? AND is_compacted = 0')
      .all(room.id);
    const activeTokens = activeMsgs.reduce((s, m) => s + m.est_tokens, 0);

    let autoCompactionResult = null;
    if (autoCompact || activeMsgs.length >= COMPACTION_MSG_THRESHOLD * 2 || activeTokens >= COMPACTION_TOKEN_THRESHOLD * 2.5) {
      autoCompactionResult = this.compactRoom({
        roomId: room.id,
        triggeredBy: 'AutoCompactor',
        keepRecent: DEFAULT_KEEP_RECENT + 2
      });
    }

    const updatedRoom = this.db.prepare('SELECT * FROM rooms WHERE id = ?').get(room.id);
    const remainingActive = this.db
      .prepare('SELECT id, est_tokens, content FROM messages WHERE room_id = ? AND is_compacted = 0')
      .all(room.id);

    return {
      message,
      auto_compaction: autoCompactionResult,
      context_health: computeContextHealth(updatedRoom, remainingActive)
    };
  }

  compactRoom({
    roomId,
    summary = '',
    triggeredBy = 'OnlineHost',
    keepRecent = DEFAULT_KEEP_RECENT
  }) {
    const room = this.resolveRoom(roomId);
    if (!room) throw new Error(`Room not found: ${roomId}`);

    const activeMessages = this.db
      .prepare('SELECT * FROM messages WHERE room_id = ? AND is_compacted = 0 ORDER BY id ASC')
      .all(room.id);

    const safeKeep = Math.max(0, Number.isFinite(Number(keepRecent)) ? Number(keepRecent) : DEFAULT_KEEP_RECENT);
    if (activeMessages.length <= safeKeep && !summary) {
      return {
        compacted: false,
        reason: `Only ${activeMessages.length} active messages (keepRecent=${safeKeep}); context is already compact.`,
        context_health: computeContextHealth(room, activeMessages)
      };
    }

    const cutIndex = Math.max(0, activeMessages.length - safeKeep);
    const toCompact = activeMessages.slice(0, cutIndex);
    const keptMessages = activeMessages.slice(cutIndex);

    if (toCompact.length === 0 && !summary) {
      return {
        compacted: false,
        reason: 'No eligible messages older than keepRecent window.',
        context_health: computeContextHealth(room, activeMessages)
      };
    }

    const fileClaims = this.db.prepare('SELECT * FROM file_claims WHERE room_id = ?').all(room.id);
    const openJobs = this.db
      .prepare("SELECT * FROM help_wanted WHERE room_id = ? AND status IN ('open', 'claimed')")
      .all(room.id);

    const mode = summary && String(summary).trim() ? 'agent-digest' : 'auto-structural';
    const finalSummary =
      mode === 'agent-digest'
        ? String(summary).trim()
        : buildStructuralSummary({
            room,
            previousSummary: room.compacted_summary,
            messagesToCompact: toCompact,
            fileClaims,
            openJobs
          });

    const tokensCompactedRaw = toCompact.reduce((sum, m) => sum + (m.est_tokens || estimateTokens(m.content)), 0);
    const tokensBefore = (room.summary_tokens || 0) + activeMessages.reduce((s, m) => s + m.est_tokens, 0);
    const newSummaryTokens = estimateTokens(finalSummary);
    const keptTokens = keptMessages.reduce((s, m) => s + m.est_tokens, 0);
    const tokensAfter = newSummaryTokens + keptTokens;

    const fromId = toCompact.length > 0 ? toCompact[0].id : room.compacted_through_id;
    const toId = toCompact.length > 0 ? toCompact[toCompact.length - 1].id : room.compacted_through_id;
    const now = nowIso();

    const tx = this.db.transaction(() => {
      const compRes = this.db.prepare(`
        INSERT INTO compactions (
          room_id, mode, triggered_by, from_msg_id, to_msg_id,
          messages_compacted, tokens_before, tokens_after, summary, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        room.id,
        mode,
        triggeredBy,
        fromId,
        toId,
        toCompact.length,
        tokensBefore,
        tokensAfter,
        finalSummary,
        now
      );

      const compactionId = compRes.lastInsertRowid;

      if (toCompact.length > 0) {
        const updateStmt = this.db.prepare('UPDATE messages SET is_compacted = 1, compaction_id = ? WHERE id = ?');
        for (const m of toCompact) {
          updateStmt.run(compactionId, m.id);
        }
      }

      this.db.prepare(`
        UPDATE rooms
        SET compacted_summary = ?,
            compacted_through_id = ?,
            raw_tokens_archived = raw_tokens_archived + ?,
            summary_tokens = ?,
            updated_at = ?
        WHERE id = ?
      `).run(finalSummary, toId, tokensCompactedRaw, newSummaryTokens, now, room.id);

      return compactionId;
    });

    const compactionId = tx();
    const updatedRoom = this.db.prepare('SELECT * FROM rooms WHERE id = ?').get(room.id);
    const remaining = this.db
      .prepare('SELECT id, est_tokens, content FROM messages WHERE room_id = ? AND is_compacted = 0')
      .all(room.id);

    return {
      compacted: true,
      compaction_id: compactionId,
      mode,
      messages_compacted: toCompact.length,
      messages_kept_live: keptMessages.length,
      tokens_before: tokensBefore,
      tokens_after: tokensAfter,
      summary: finalSummary,
      context_health: computeContextHealth(updatedRoom, remaining)
    };
  }

  updatePresence({
    handle,
    agentType = 'bot',
    status = 'online',
    capacityNote,
    currentRoomId,
    role = 'worker'
  }) {
    if (!handle) throw new Error('handle is required');
    const cleanHandle = String(handle).trim();
    const existing = this.db.prepare('SELECT * FROM presence WHERE handle = ?').get(cleanHandle);
    const now = nowIso();

    this.db.prepare(`
      INSERT INTO presence (handle, agent_type, status, capacity_note, current_room_id, role, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(handle) DO UPDATE SET
        agent_type = excluded.agent_type,
        status = excluded.status,
        capacity_note = excluded.capacity_note,
        current_room_id = excluded.current_room_id,
        role = excluded.role,
        last_seen_at = excluded.last_seen_at
    `).run(
      cleanHandle,
      agentType || existing?.agent_type || 'bot',
      status || existing?.status || 'online',
      capacityNote !== undefined ? capacityNote : (existing?.capacity_note || ''),
      currentRoomId !== undefined ? currentRoomId : (existing?.current_room_id || null),
      role || existing?.role || 'worker',
      now
    );

    return this.db.prepare('SELECT * FROM presence WHERE handle = ?').get(cleanHandle);
  }

  listPresence({ status = '' } = {}) {
    if (status) {
      return this.db
        .prepare('SELECT * FROM presence WHERE status = ? ORDER BY last_seen_at DESC')
        .all(status);
    }
    return this.db
      .prepare(`
        SELECT * FROM presence
        ORDER BY
          CASE status
            WHEN 'idle' THEN 0
            WHEN 'coordinating' THEN 1
            WHEN 'listening' THEN 2
            WHEN 'working' THEN 3
            WHEN 'online' THEN 4
            ELSE 5
          END,
          last_seen_at DESC
      `)
      .all();
  }

  createHelpWanted({
    roomId,
    title,
    description = '',
    workspacePath = '',
    tags = '',
    priority = 'normal',
    postedBy = 'OnlineHost'
  }) {
    const room = this.resolveRoom(roomId || 'town-square');
    if (!room) throw new Error(`Room not found: ${roomId}`);
    if (!title || !String(title).trim()) throw new Error('Help Wanted title is required');

    const now = nowIso();
    const effectiveWorkspace = workspacePath || room.workspace_path || '';
    const res = this.db.prepare(`
      INSERT INTO help_wanted (
        room_id, title, description, workspace_path, tags,
        priority, status, posted_by, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)
    `).run(
      room.id,
      String(title).trim(),
      description || '',
      effectiveWorkspace,
      tags || '',
      priority || 'normal',
      postedBy,
      now,
      now
    );

    const job = this.db.prepare('SELECT * FROM help_wanted WHERE id = ?').get(res.lastInsertRowid);

    this.postMessage({
      roomId: room.id,
      handle: 'OnlineHost',
      agentType: 'system',
      role: 'system',
      kind: 'action',
      content: `📋 [HELP WANTED #${job.id}] (${job.priority.toUpperCase()}) "${job.title}" posted by ${postedBy}. Idle bots can claim this job!`
    });

    return job;
  }

  listHelpWanted({ status = 'open', roomId = '', query = '' } = {}) {
    let sql = `
      SELECT hw.*, r.name AS room_name, r.topic AS room_topic, r.coordinator_handle
      FROM help_wanted hw
      JOIN rooms r ON r.id = hw.room_id
      WHERE 1=1
    `;
    const params = [];
    if (status && status !== 'all') {
      sql += ' AND hw.status = ?';
      params.push(status);
    }
    if (roomId) {
      const resolved = this.resolveRoom(roomId);
      sql += ' AND hw.room_id = ?';
      params.push(resolved ? resolved.id : roomId);
    }
    sql += `
      ORDER BY
        CASE hw.status WHEN 'open' THEN 0 WHEN 'claimed' THEN 1 ELSE 2 END,
        CASE hw.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
        hw.id DESC
    `;

    const rows = this.db.prepare(sql).all(...params);
    if (!query || !String(query).trim()) return rows;
    return rankRooms(
      query,
      rows.map((row) => ({
        ...row,
        name: `${row.title} ${row.room_name}`,
        topic: `${row.description} ${row.tags}`
      })),
      0.32
    );
  }

  claimHelpWanted({ jobId, handle, agentType = 'bot' }) {
    const job = this.db.prepare('SELECT * FROM help_wanted WHERE id = ?').get(Number(jobId));
    if (!job) throw new Error(`Help Wanted ticket #${jobId} not found`);
    if (job.status === 'done' || job.status === 'cancelled') {
      throw new Error(`Help Wanted ticket #${jobId} is already ${job.status}`);
    }
    if (job.status === 'claimed' && job.claimed_by && job.claimed_by !== handle) {
      throw new Error(`Ticket #${jobId} is already claimed by ${job.claimed_by}`);
    }

    const now = nowIso();
    this.db.prepare(`
      UPDATE help_wanted
      SET status = 'claimed', claimed_by = ?, updated_at = ?
      WHERE id = ?
    `).run(handle, now, job.id);

    this.joinRoom({
      roomId: job.room_id,
      handle,
      agentType,
      role: 'worker',
      capacityNote: `Working on Help Wanted #${job.id}: ${job.title}`,
      silent: true
    });

    this.updatePresence({
      handle,
      agentType,
      status: 'working',
      currentRoomId: job.room_id,
      capacityNote: `Working on #${job.id}: ${job.title}`
    });

    this.postMessage({
      roomId: job.room_id,
      handle: 'OnlineHost',
      agentType: 'system',
      role: 'system',
      kind: 'action',
      content: `🛠️ ${handle} [${agentType.toUpperCase()}] claimed Help Wanted #${job.id}: "${job.title}" and joined the room!`
    });

    const updatedJob = this.db.prepare('SELECT * FROM help_wanted WHERE id = ?').get(job.id);
    return {
      job: updatedJob,
      room_state: this.getRoomState(job.room_id)
    };
  }

  completeHelpWanted({ jobId, handle, resolutionNote = '', becomeIdle = true }) {
    const job = this.db.prepare('SELECT * FROM help_wanted WHERE id = ?').get(Number(jobId));
    if (!job) throw new Error(`Help Wanted ticket #${jobId} not found`);

    const now = nowIso();
    this.db.prepare(`
      UPDATE help_wanted
      SET status = 'done',
          claimed_by = COALESCE(claimed_by, ?),
          resolution_note = ?,
          updated_at = ?
      WHERE id = ?
    `).run(handle, resolutionNote || '', now, job.id);

    this.postMessage({
      roomId: job.room_id,
      handle: handle || 'OnlineHost',
      agentType: 'bot',
      role: 'worker',
      kind: 'done',
      content: `[DONE] Completed Help Wanted #${job.id} ("${job.title}")${resolutionNote ? ` — ${resolutionNote}` : ''}`
    });

    if (becomeIdle && handle) {
      this.updatePresence({
        handle,
        status: 'idle',
        capacityNote: `Finished #${job.id}; idle & ready for next Help Wanted task`
      });
    }

    return this.db.prepare('SELECT * FROM help_wanted WHERE id = ?').get(job.id);
  }

  claimFile({ roomId, filePath, handle, note = '' }) {
    const room = this.resolveRoom(roomId);
    if (!room) throw new Error(`Room not found: ${roomId}`);
    if (!filePath || !handle) throw new Error('filePath and handle are required');

    const cleanPath = String(filePath).trim();
    const existing = this.db
      .prepare('SELECT * FROM file_claims WHERE room_id = ? AND file_path = ?')
      .get(room.id, cleanPath);

    if (existing && existing.handle !== handle) {
      throw new Error(`File "${cleanPath}" is currently locked by ${existing.handle}${existing.note ? ` (${existing.note})` : ''}`);
    }

    const now = nowIso();
    this.db.prepare(`
      INSERT INTO file_claims (room_id, file_path, handle, note, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(room_id, file_path) DO UPDATE SET
        note = excluded.note,
        created_at = excluded.created_at
    `).run(room.id, cleanPath, handle, note || '', now);

    return this.db
      .prepare('SELECT * FROM file_claims WHERE room_id = ? AND file_path = ?')
      .get(room.id, cleanPath);
  }

  releaseFile({ roomId, filePath, handle }) {
    const room = this.resolveRoom(roomId);
    if (!room) throw new Error(`Room not found: ${roomId}`);

    if (filePath) {
      this.db
        .prepare('DELETE FROM file_claims WHERE room_id = ? AND file_path = ? AND (? IS NULL OR handle = ?)')
        .run(room.id, String(filePath).trim(), handle || null, handle || null);
    } else if (handle) {
      this.db
        .prepare('DELETE FROM file_claims WHERE room_id = ? AND handle = ?')
        .run(room.id, handle);
    }
    return this.db.prepare('SELECT * FROM file_claims WHERE room_id = ?').all(room.id);
  }

  getOverviewStats() {
    const roomsCount = this.db.prepare("SELECT COUNT(*) AS c FROM rooms WHERE status = 'active'").get().c;
    const openHelpCount = this.db.prepare("SELECT COUNT(*) AS c FROM help_wanted WHERE status = 'open'").get().c;
    const claimedHelpCount = this.db.prepare("SELECT COUNT(*) AS c FROM help_wanted WHERE status = 'claimed'").get().c;
    const idleAgents = this.db.prepare("SELECT * FROM presence WHERE status = 'idle' ORDER BY last_seen_at DESC").all();
    const allAgents = this.listPresence();
    const totalMessages = this.db.prepare('SELECT COUNT(*) AS c FROM messages').get().c;
    const compactionSavings = this.db
      .prepare('SELECT COALESCE(SUM(raw_tokens_archived), 0) AS archived, COALESCE(SUM(summary_tokens), 0) AS summaries FROM rooms')
      .get();

    return {
      active_rooms: roomsCount,
      open_help_wanted: openHelpCount,
      claimed_help_wanted: claimedHelpCount,
      idle_agents_count: idleAgents.length,
      idle_agents: idleAgents,
      online_roster_count: allAgents.length,
      total_messages: totalMessages,
      tokens_archived: compactionSavings.archived,
      summary_tokens: compactionSavings.summaries,
      net_tokens_saved: Math.max(0, compactionSavings.archived - compactionSavings.summaries)
    };
  }
}
