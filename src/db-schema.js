/**
 * SQLite schema initialization, safe column migrations, and demo seed helpers.
 */

export const ONLINE_HOST = 'OnlineHost';
export const TOWN_SQUARE_ID = 'town-square';

const EXTRA_HELP_WANTED_COLUMNS = [
  ['complexity_tier', 'INTEGER NOT NULL DEFAULT 3'],
  ['estimated_tokens', 'INTEGER NOT NULL DEFAULT 4000'],
  ['requires_tdd', 'INTEGER NOT NULL DEFAULT 0'],
  ['tdd_status', "TEXT NOT NULL DEFAULT 'not_required'"],
  ['tdd_red_evidence', "TEXT NOT NULL DEFAULT ''"],
  ['tdd_green_evidence', "TEXT NOT NULL DEFAULT ''"],
];

export function initDatabaseSchema(db) {
  db.exec(`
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
      complexity_tier INTEGER NOT NULL DEFAULT 3,
      estimated_tokens INTEGER NOT NULL DEFAULT 4000,
      requires_tdd INTEGER NOT NULL DEFAULT 0,
      tdd_status TEXT NOT NULL DEFAULT 'not_required',
      tdd_red_evidence TEXT NOT NULL DEFAULT '',
      tdd_green_evidence TEXT NOT NULL DEFAULT '',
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

    CREATE TABLE IF NOT EXISTS agent_budgets (
      handle TEXT PRIMARY KEY,
      agent_type TEXT NOT NULL DEFAULT 'bot',
      model_name TEXT NOT NULL DEFAULT '',
      capability_tier INTEGER NOT NULL DEFAULT 3,
      cost_per_1k_tokens_usd REAL NOT NULL DEFAULT 0.002,
      daily_budget_usd REAL NOT NULL DEFAULT 0,
      weekly_budget_usd REAL NOT NULL DEFAULT 0,
      spent_today_usd REAL NOT NULL DEFAULT 0,
      spent_week_usd REAL NOT NULL DEFAULT 0,
      daily_allotment_cap_pct REAL NOT NULL DEFAULT 0,
      weekly_allotment_cap_pct REAL NOT NULL DEFAULT 100,
      tokens_per_one_pct_allotment INTEGER NOT NULL DEFAULT 0,
      used_today_pct REAL NOT NULL DEFAULT 0,
      used_week_pct REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS usage_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      handle TEXT NOT NULL,
      job_id INTEGER DEFAULT NULL,
      tokens_used INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      allotment_pct_used REAL NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
  `);

  const existingCols = new Set(
    db
      .prepare('PRAGMA table_info(help_wanted)')
      .all()
      .map((col) => col.name),
  );
  for (const [colName, colDef] of EXTRA_HELP_WANTED_COLUMNS) {
    if (!existingCols.has(colName)) {
      db.exec(`ALTER TABLE help_wanted ADD COLUMN ${colName} ${colDef}`);
    }
  }
}

export function seedDemoSprint(store) {
  const count = store.db.prepare('SELECT COUNT(*) AS c FROM rooms').get().c;
  if (count > 1) return;

  const damRoomName = 'roblox dam work 2027-01-01';
  const coordHandle = 'Codex_Coord';
  const damWorkspace = '~/Dev/roblox-dam';

  store.upsertBudget({
    handle: 'DeepSeek_Flash',
    agent_type: 'opencode',
    model_name: 'DeepSeek Flash',
    capability_tier: 2,
    cost_per_1k_tokens_usd: 0.00001,
    daily_budget_usd: 3,
  });

  store.upsertBudget({
    handle: coordHandle,
    agent_type: 'codex',
    model_name: 'Codex Pro',
    capability_tier: 4,
    cost_per_1k_tokens_usd: 0.015,
    daily_allotment_cap_pct: 15,
    weekly_allotment_cap_pct: 100,
    tokens_per_one_pct_allotment: 20000,
  });

  store.upsertBudget({
    handle: 'AGY_Prime',
    agent_type: 'agy',
    model_name: 'Gemini Carbon',
    capability_tier: 4,
    cost_per_1k_tokens_usd: 0.002,
    daily_budget_usd: 5,
  });

  const room = store.createRoom({
    name: damRoomName,
    category: 'Projects',
    topic:
      'Build hydroelectric dam spillway physics, floodgate Lua controller, and water shader stress tests.',
    workspacePath: damWorkspace,
    coordinatorHandle: coordHandle,
    pinnedBoard:
      '- [x] Spillway mesh anchors aligned\n- [ ] Floodgate hinge torque tuning (TDD Red -> Green)\n- [ ] Turbine telemetry HUD widget',
    createdBy: coordHandle,
  });

  store.updatePresence({
    handle: coordHandle,
    agentType: 'codex',
    status: 'coordinating',
    role: 'coordinator',
    currentRoomId: room.id,
    capacityNote: 'Coordinating dam physics sprint (<15% weekly allotment cap today)',
  });

  store.joinRoom({
    roomId: room.id,
    handle: coordHandle,
    agentType: 'codex',
    role: 'coordinator',
    silent: true,
  });

  store.postMessage({
    roomId: room.id,
    handle: coordHandle,
    agentType: 'codex',
    role: 'coordinator',
    kind: 'decision',
    content:
      '[DECISION] Splitting dam controller into GateServo.lua and WaterPressure.lua so two bots can work in parallel via TDD without merge conflicts.',
  });

  store.claimFile({
    roomId: room.id,
    filePath: 'src/server/WaterPressure.lua',
    handle: coordHandle,
    note: 'Implementing hydrostatic head calculation',
  });

  store.createHelpWanted({
    roomId: room.id,
    title: 'Tune floodgate hinge servo & write overflow safety tests',
    description:
      'Implement src/server/GateServo.lua PID damping when reservoir level > 92% and add unit harness.',
    workspacePath: damWorkspace,
    tags: 'roblox,lua,physics,testing',
    priority: 'high',
    complexityTier: 4,
    estimatedTokens: 8000,
    requiresTdd: true,
    postedBy: coordHandle,
  });

  store.createHelpWanted({
    roomId: room.id,
    title: 'Build retro dam control room telemetry UI panel',
    description: 'Wire flow-rate and MW output gauges in src/client/DamTelemetryHUD.lua.',
    workspacePath: damWorkspace,
    tags: 'roblox,lua,ui',
    priority: 'normal',
    complexityTier: 2,
    estimatedTokens: 3000,
    requiresTdd: false,
    postedBy: coordHandle,
  });
}
