/**
 * Truthful Live Hook Registry, Presence Heartbeat TTL Decay, & Stale Help Wanted Culling.
 */

const DEFAULT_PRESENCE_TTL_MS = 15 * 60 * 1000;
const DEFAULT_HOOK_GRACE_MS = 3500;
const DEFAULT_HW_TTL_MS = 4 * 60 * 60 * 1000;

const STATUS_SORT_ORDER = {
  listening: 0,
  idle: 1,
  coordinating: 2,
  working: 3,
  online: 4,
  offline: 5,
};

export function createHookTracker({
  graceMs = DEFAULT_HOOK_GRACE_MS,
  ttlMs = DEFAULT_PRESENCE_TTL_MS,
  helpWantedTtlMs = DEFAULT_HW_TTL_MS,
  onHookExpired,
} = {}) {
  const entries = new Map();

  function acquire(rawHandle) {
    const handle = String(rawHandle || '').trim();
    if (!handle) return () => {};
    let entry = entries.get(handle);
    if (!entry) {
      entry = { activeCount: 0, lastDisconnectedAt: 0, timer: null };
      entries.set(handle, entry);
    }
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    entry.activeCount += 1;

    let released = false;
    return () => {
      if (released) return;
      released = true;
      entry.activeCount = Math.max(0, entry.activeCount - 1);
      if (entry.activeCount > 0) return;
      entry.lastDisconnectedAt = Date.now();
      entry.timer = setTimeout(() => {
        if (entry.activeCount === 0) {
          entries.delete(handle);
          onHookExpired?.(handle);
        }
      }, graceMs);
      entry.timer.unref?.();
    };
  }

  function isLive(rawHandle, nowMs = Date.now()) {
    const entry = entries.get(String(rawHandle || '').trim());
    if (!entry) return false;
    return entry.activeCount > 0 || nowMs - entry.lastDisconnectedAt <= graceMs;
  }

  return { acquire, isLive, ttlMs, helpWantedTtlMs };
}

function parseAgeMs(isoStr, nowMs) {
  const ts = Date.parse(isoStr || '');
  return Number.isFinite(ts) ? Math.max(0, nowMs - ts) : Number.POSITIVE_INFINITY;
}

function computeEffectiveStatus(rawStatus, hasLiveHook, isStale) {
  if (hasLiveHook) return rawStatus === 'idle' ? 'idle' : 'listening';
  if (isStale) return 'offline';
  if (rawStatus === 'listening') return 'online';
  return rawStatus || 'online';
}

function resolvePresenceRow(row, { hasLiveHook = false, nowMs = Date.now(), ttlMs } = {}) {
  const effectiveTtl = ttlMs ?? DEFAULT_PRESENCE_TTL_MS;
  const seenAgeMs = parseAgeMs(row.last_seen_at, nowMs);
  const spokeAgeMs = parseAgeMs(row.last_message_at, nowMs);
  const isStale = !hasLiveHook && seenAgeMs > effectiveTtl;
  const effectiveStatus = computeEffectiveStatus(row.status, hasLiveHook, isStale);

  return {
    ...row,
    raw_status: row.status || 'online',
    status: effectiveStatus,
    has_live_hook: Boolean(hasLiveHook),
    is_stale: isStale,
    age_seconds: hasLiveHook ? 0 : Number.isFinite(seenAgeMs) ? Math.floor(seenAgeMs / 1000) : null,
    last_spoke_age_seconds: Number.isFinite(spokeAgeMs) ? Math.floor(spokeAgeMs / 1000) : null,
  };
}

function sortResolvedPresence(rows) {
  return [...rows].sort((a, b) => {
    const hookDiff = Number(b.has_live_hook) - Number(a.has_live_hook);
    if (hookDiff !== 0) return hookDiff;
    const rankA = STATUS_SORT_ORDER[a.status] ?? 4;
    const rankB = STATUS_SORT_ORDER[b.status] ?? 4;
    if (rankA !== rankB) return rankA - rankB;
    return String(b.last_seen_at || '').localeCompare(String(a.last_seen_at || ''));
  });
}

export function listResolvedPresence(store, { status = '' } = {}) {
  const nowMs = Date.now();
  const rawRows = store.db
    .prepare(
      'SELECT p.*, (SELECT MAX(m.created_at) FROM messages m WHERE m.handle = p.handle) AS last_message_at FROM presence p',
    )
    .all();
  const resolved = sortResolvedPresence(
    rawRows.map((row) =>
      resolvePresenceRow(row, {
        hasLiveHook: store.hooks.isLive(row.handle, nowMs),
        nowMs,
        ttlMs: store.hooks.ttlMs,
      }),
    ),
  );
  return status ? resolved.filter((r) => r.status === status) : resolved;
}

export function listResolvedRoomMembers(store, roomId) {
  const nowMs = Date.now();
  const rows = store.db
    .prepare(
      "SELECT rm.room_id, rm.handle, rm.role AS room_role, rm.joined_at, rm.last_read_msg_id, COALESCE(p.agent_type, 'bot') AS agent_type, COALESCE(p.status, 'online') AS status, COALESCE(p.capacity_note, '') AS capacity_note, p.last_seen_at, (SELECT MAX(m.created_at) FROM messages m WHERE m.handle = rm.handle) AS last_message_at FROM room_members rm LEFT JOIN presence p ON p.handle = rm.handle WHERE rm.room_id = ? ORDER BY CASE WHEN rm.role = 'coordinator' THEN 0 ELSE 1 END, rm.joined_at ASC",
    )
    .all(roomId);
  return rows.map((row) =>
    resolvePresenceRow(row, {
      hasLiveHook: store.hooks.isLive(row.handle, nowMs),
      nowMs,
      ttlMs: store.hooks.ttlMs,
    }),
  );
}

export function cullStaleHelpWanted(store, nowMs = Date.now()) {
  const ttl = store.hooks?.helpWantedTtlMs ?? DEFAULT_HW_TTL_MS;
  if (!(ttl > 0)) return 0;
  const cutoffIso = new Date(nowMs - ttl).toISOString();
  const nowIso = new Date(nowMs).toISOString();
  const res = store.db
    .prepare(
      "UPDATE help_wanted SET status = 'expired', resolution_note = 'Auto-culled (stale unclaimed task)', updated_at = ? WHERE status = 'open' AND updated_at < ?",
    )
    .run(nowIso, cutoffIso);
  return res.changes;
}

export function dismissHelpWantedTicket(store, { jobId, handle = 'Host_Human', note = '' }) {
  const id = Number(jobId);
  const job = store.db.prepare('SELECT * FROM help_wanted WHERE id = ?').get(id);
  if (!job) throw new Error(`Help Wanted ticket #${id} not found`);
  const nowIso = new Date().toISOString();
  const reason = String(note || `Dismissed by ${handle}`).trim();
  store.db
    .prepare("UPDATE help_wanted SET status = 'expired', resolution_note = ?, updated_at = ? WHERE id = ?")
    .run(reason, nowIso, id);
  return store.db.prepare('SELECT * FROM help_wanted WHERE id = ?').get(id);
}

export function computeOverviewStats(store) {
  cullStaleHelpWanted(store);
  const compactionSavings = store.db
    .prepare(
      'SELECT COALESCE(SUM(raw_tokens_archived), 0) AS archived, COALESCE(SUM(summary_tokens), 0) AS summaries FROM rooms',
    )
    .get();
  const allPresence = listResolvedPresence(store);
  const idleAgents = allPresence.filter((p) => p.status === 'idle');
  const readyAgents = allPresence.filter(
    (p) => p.agent_type !== 'human' && (p.status === 'listening' || p.status === 'idle'),
  );
  const activeRoster = allPresence.filter((p) => p.status !== 'offline');
  const spentTodayUsd = store.listBudgets().reduce((sum, b) => sum + b.spent_today_usd, 0);

  return {
    active_rooms: store.db.prepare("SELECT COUNT(*) AS c FROM rooms WHERE status = 'active'").get().c,
    open_help_wanted: store.db.prepare("SELECT COUNT(*) AS c FROM help_wanted WHERE status = 'open'").get().c,
    claimed_help_wanted: store.db
      .prepare("SELECT COUNT(*) AS c FROM help_wanted WHERE status = 'claimed'")
      .get().c,
    idle_agents_count: idleAgents.length,
    idle_agents: idleAgents,
    ready_agents_count: readyAgents.length,
    online_roster_count: activeRoster.length,
    total_messages: store.db.prepare('SELECT COUNT(*) AS c FROM messages').get().c,
    tokens_archived: compactionSavings.archived,
    summary_tokens: compactionSavings.summaries,
    net_tokens_saved: Math.max(0, compactionSavings.archived - compactionSavings.summaries),
    spent_today_usd: Number(spentTodayUsd.toFixed(6)),
  };
}
