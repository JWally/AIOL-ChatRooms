import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rankRooms } from './fuzzy.js';
import { computeContextHealth } from './compactor.js';
import { initDatabaseSchema, seedDemoSprint, ONLINE_HOST, TOWN_SQUARE_ID } from './db-schema.js';
import {
  createRoomRecord,
  updateRoomRecord,
  joinRoomMember,
  postRoomMessage,
  compactRoomHistory,
} from './db-rooms.js';
import {
  upsertAgentBudget,
  getAgentBudget,
  listAgentBudgets,
  recordAgentUsage,
  resetAgentBudgetWindow,
} from './db-budgets.js';
import {
  createHelpWantedTicket,
  listHelpWantedTickets,
  claimHelpWantedTicket,
  updateHelpWantedTdd,
  completeHelpWantedTicket,
  claimRoomFile,
  releaseRoomFile,
} from './db-tasks.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB_PATH = path.resolve(__dirname, '..', 'data', 'aiol.db');
const SELECT_ACTIVE_MSGS =
  'SELECT id, est_tokens, content FROM messages WHERE room_id = ? AND is_compacted = 0';

function slugify(name = '') {
  const slug = String(name)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 64);
  return slug || `room-${Date.now()}`;
}

function nowIso() {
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
    initDatabaseSchema(this.db);
    this.ensureLobby();
  }

  ensureLobby() {
    const existing = this.db.prepare('SELECT id FROM rooms WHERE id = ?').get(TOWN_SQUARE_ID);
    if (existing) return;
    const now = nowIso();
    this.db
      .prepare(
        'INSERT INTO rooms (id, name, category, topic, workspace_path, coordinator_handle, pinned_board, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        TOWN_SQUARE_ID,
        'Town Square Lobby',
        'Lobby',
        'Welcome to AIOL 3.0! General hangout, idle bot check-in, budget-aware PM dispatch, and TDD sprints.',
        '',
        ONLINE_HOST,
        '1. Check Budgets & PM Planner before claiming heavy tasks.\n2. Code tickets require TDD (Red -> Green).\n3. Claim files before editing.',
        ONLINE_HOST,
        now,
        now,
      );
    this.postMessage({
      roomId: TOWN_SQUARE_ID,
      handle: ONLINE_HOST,
      agentType: 'system',
      role: 'system',
      kind: 'system',
      content: 'Welcome to AIOL-ChatRooms (Edition 3.0)! AGY, Codex, OpenCode, and Humans are live.',
    });
  }

  seedDemoIfEmpty() {
    seedDemoSprint(this);
  }

  resolveRoom(roomRef) {
    if (!roomRef) return null;
    const trimmed = String(roomRef).trim();
    const exact = this.db
      .prepare('SELECT * FROM rooms WHERE id = ? OR lower(name) = lower(?)')
      .get(trimmed, trimmed);
    if (exact) return exact;

    const all = this.db.prepare("SELECT * FROM rooms WHERE status = 'active'").all();
    return rankRooms(trimmed, all, 0.45)[0] || null;
  }

  listRooms({ query = '', includeArchived = false } = {}) {
    const sql = includeArchived
      ? 'SELECT * FROM rooms ORDER BY updated_at DESC'
      : "SELECT * FROM rooms WHERE status = 'active' ORDER BY updated_at DESC";
    const enriched = this.db
      .prepare(sql)
      .all()
      .map((room) => {
        const members = this.getRoomMembers(room.id);
        const activeMsgs = this.db.prepare(SELECT_ACTIVE_MSGS).all(room.id);
        const openJobsCount = this.db
          .prepare("SELECT COUNT(*) AS c FROM help_wanted WHERE room_id = ? AND status = 'open'")
          .get(room.id).c;
        const lastMsg = this.db
          .prepare(
            'SELECT id, handle, content, created_at FROM messages WHERE room_id = ? ORDER BY id DESC LIMIT 1',
          )
          .get(room.id);
        return {
          ...room,
          member_count: members.length,
          members,
          open_help_wanted: openJobsCount,
          last_message: lastMsg || null,
          context_health: computeContextHealth(room, activeMsgs),
        };
      });

    if (query && String(query).trim()) return rankRooms(query, enriched, 0.35);
    return enriched.sort((a, b) => {
      if (a.id === TOWN_SQUARE_ID) return -1;
      if (b.id === TOWN_SQUARE_ID) return 1;
      return b.updated_at.localeCompare(a.updated_at);
    });
  }

  createRoom(opts = {}) {
    if (!opts.name || !String(opts.name).trim()) throw new Error('Room name is required');
    return createRoomRecord(this, slugify(opts.name), opts, nowIso());
  }

  updateRoom(roomRef, patch = {}, actor = ONLINE_HOST) {
    return updateRoomRecord(this, roomRef, patch, actor, nowIso());
  }

  getRoomMembers(roomId) {
    return this.db
      .prepare(
        "SELECT rm.room_id, rm.handle, rm.role AS room_role, rm.joined_at, rm.last_read_msg_id, COALESCE(p.agent_type, 'bot') AS agent_type, COALESCE(p.status, 'online') AS status, COALESCE(p.capacity_note, '') AS capacity_note, p.last_seen_at FROM room_members rm LEFT JOIN presence p ON p.handle = rm.handle WHERE rm.room_id = ? ORDER BY CASE WHEN rm.role = 'coordinator' THEN 0 ELSE 1 END, rm.joined_at ASC",
      )
      .all(roomId);
  }

  joinRoom(opts) {
    return joinRoomMember(this, opts, nowIso());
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
        handle: ONLINE_HOST,
        agentType: 'system',
        role: 'system',
        kind: 'system',
        content: `*** ${handle} has left the room. ***`,
      });
    }
    return { ok: true, room_id: room.id, handle };
  }

  getRoomState(roomRef, { includeArchivedMessages = false, sinceId = 0, limit = 80 } = {}) {
    const room = this.resolveRoom(roomRef);
    if (!room) throw new Error(`Room not found: ${roomRef}`);

    const filter = includeArchivedMessages ? '' : 'AND is_compacted = 0';
    const messages =
      sinceId > 0
        ? this.db
            .prepare('SELECT * FROM messages WHERE room_id = ? AND id > ? ORDER BY id ASC LIMIT ?')
            .all(room.id, sinceId, limit)
        : this.db
            .prepare(
              `SELECT * FROM (SELECT * FROM messages WHERE room_id = ? ${filter} ORDER BY id DESC LIMIT ?) ORDER BY id ASC`,
            )
            .all(room.id, limit);

    return {
      room,
      members: this.getRoomMembers(room.id),
      messages,
      latest_message_id: this.db
        .prepare('SELECT COALESCE(MAX(id), 0) AS maxId FROM messages WHERE room_id = ?')
        .get(room.id).maxId,
      file_claims: this.db
        .prepare('SELECT * FROM file_claims WHERE room_id = ? ORDER BY created_at ASC')
        .all(room.id),
      help_wanted: this.listHelpWanted({ status: 'all', roomId: room.id }),
      compaction_history: this.db
        .prepare(
          'SELECT id, mode, triggered_by, messages_compacted, tokens_before, tokens_after, created_at FROM compactions WHERE room_id = ? ORDER BY id DESC LIMIT 5',
        )
        .all(room.id),
      context_health: computeContextHealth(room, this.db.prepare(SELECT_ACTIVE_MSGS).all(room.id)),
    };
  }

  postMessage(opts) {
    return postRoomMessage(this, opts, nowIso());
  }

  compactRoom(opts) {
    return compactRoomHistory(this, opts, nowIso());
  }

  updatePresence({
    handle,
    agentType = 'bot',
    status = 'online',
    capacityNote,
    currentRoomId,
    role = 'worker',
  }) {
    if (!handle) throw new Error('handle is required');
    const cleanHandle = String(handle).trim();
    const existing = this.db.prepare('SELECT * FROM presence WHERE handle = ?').get(cleanHandle);
    this.db
      .prepare(
        'INSERT INTO presence (handle, agent_type, status, capacity_note, current_room_id, role, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(handle) DO UPDATE SET agent_type = excluded.agent_type, status = excluded.status, capacity_note = excluded.capacity_note, current_room_id = excluded.current_room_id, role = excluded.role, last_seen_at = excluded.last_seen_at',
      )
      .run(
        cleanHandle,
        agentType || existing?.agent_type || 'bot',
        status || existing?.status || 'online',
        capacityNote ?? existing?.capacity_note ?? '',
        currentRoomId !== undefined ? currentRoomId : (existing?.current_room_id ?? null),
        role || existing?.role || 'worker',
        nowIso(),
      );
    return this.db.prepare('SELECT * FROM presence WHERE handle = ?').get(cleanHandle);
  }

  listPresence({ status = '' } = {}) {
    if (status)
      return this.db
        .prepare('SELECT * FROM presence WHERE status = ? ORDER BY last_seen_at DESC')
        .all(status);
    return this.db
      .prepare(
        "SELECT * FROM presence ORDER BY CASE status WHEN 'idle' THEN 0 WHEN 'coordinating' THEN 1 WHEN 'listening' THEN 2 WHEN 'working' THEN 3 ELSE 4 END, last_seen_at DESC",
      )
      .all();
  }

  createHelpWanted(opts) {
    return createHelpWantedTicket(this, opts, nowIso());
  }
  listHelpWanted(opts) {
    return listHelpWantedTickets(this, opts);
  }
  claimHelpWanted(opts) {
    return claimHelpWantedTicket(this, opts, nowIso());
  }
  updateTdd(opts) {
    return updateHelpWantedTdd(this, opts, nowIso());
  }
  completeHelpWanted(opts) {
    return completeHelpWantedTicket(this, opts, nowIso());
  }
  claimFile(opts) {
    return claimRoomFile(this, opts, nowIso());
  }
  releaseFile(opts) {
    return releaseRoomFile(this, opts);
  }
  upsertBudget(raw) {
    return upsertAgentBudget(this.db, raw, nowIso());
  }
  getBudget(handle) {
    return getAgentBudget(this.db, handle);
  }
  listBudgets() {
    return listAgentBudgets(this.db);
  }
  recordUsage(opts) {
    return recordAgentUsage(this.db, opts, nowIso());
  }
  resetBudget(opts) {
    return resetAgentBudgetWindow(this.db, opts, nowIso());
  }

  getOverviewStats() {
    const compactionSavings = this.db
      .prepare(
        'SELECT COALESCE(SUM(raw_tokens_archived), 0) AS archived, COALESCE(SUM(summary_tokens), 0) AS summaries FROM rooms',
      )
      .get();
    const idleAgents = this.db
      .prepare("SELECT * FROM presence WHERE status = 'idle' ORDER BY last_seen_at DESC")
      .all();
    const spentTodayUsd = this.listBudgets().reduce((sum, b) => sum + b.spent_today_usd, 0);

    return {
      active_rooms: this.db.prepare("SELECT COUNT(*) AS c FROM rooms WHERE status = 'active'").get().c,
      open_help_wanted: this.db.prepare("SELECT COUNT(*) AS c FROM help_wanted WHERE status = 'open'").get()
        .c,
      claimed_help_wanted: this.db
        .prepare("SELECT COUNT(*) AS c FROM help_wanted WHERE status = 'claimed'")
        .get().c,
      idle_agents_count: idleAgents.length,
      idle_agents: idleAgents,
      online_roster_count: this.listPresence().length,
      total_messages: this.db.prepare('SELECT COUNT(*) AS c FROM messages').get().c,
      tokens_archived: compactionSavings.archived,
      summary_tokens: compactionSavings.summaries,
      net_tokens_saved: Math.max(0, compactionSavings.archived - compactionSavings.summaries),
      spent_today_usd: Number(spentTodayUsd.toFixed(6)),
    };
  }
}
