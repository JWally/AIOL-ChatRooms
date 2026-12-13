import { rankRooms } from './fuzzy.js';
import { ONLINE_HOST, TOWN_SQUARE_ID } from './db-schema.js';
import { evaluateCandidate, inferTaskComplexity, recommendAssignee } from './planner.js';

/**
 * Help Wanted Classifieds, TDD Red->Green lifecycle, Budget Claim Guardrails, & File Locks.
 */

const VALID_TDD_PHASES = new Set(['red', 'green', 'refactor']);
const SELECT_JOB_BY_ID = 'SELECT * FROM help_wanted WHERE id = ?';

export function createHelpWantedTicket(store, opts, now) {
  const room = store.resolveRoom(opts.roomId || TOWN_SQUARE_ID);
  if (!room) throw new Error(`Room not found: ${opts.roomId}`);
  if (!opts.title || !String(opts.title).trim()) throw new Error('Help Wanted title is required');

  const inferred = inferTaskComplexity({
    title: opts.title,
    description: opts.description,
    tags: opts.tags,
    complexity_tier: opts.complexityTier,
    estimated_tokens: opts.estimatedTokens,
  });

  const requiresTdd = opts.requiresTdd ? 1 : 0;
  const tddStatus = requiresTdd ? 'pending' : 'not_required';
  const postedBy = opts.postedBy || ONLINE_HOST;

  const res = store.db
    .prepare(
      `
      INSERT INTO help_wanted (
        room_id, title, description, workspace_path, tags,
        priority, status, posted_by, complexity_tier, estimated_tokens,
        requires_tdd, tdd_status, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?)
    `,
    )
    .run(
      room.id,
      String(opts.title).trim(),
      opts.description || '',
      opts.workspacePath || room.workspace_path || '',
      opts.tags || '',
      opts.priority || 'normal',
      postedBy,
      inferred.complexity_tier,
      inferred.estimated_tokens,
      requiresTdd,
      tddStatus,
      now,
      now,
    );

  const job = store.db.prepare(SELECT_JOB_BY_ID).get(res.lastInsertRowid);
  const tddTag = requiresTdd ? ' [TDD REQUIRED]' : '';

  store.postMessage({
    roomId: room.id,
    handle: ONLINE_HOST,
    agentType: 'system',
    role: 'system',
    kind: 'action',
    content: `📋 [HELP WANTED #${job.id}] (${job.priority.toUpperCase()} · Tier ${job.complexity_tier} · ~${job.estimated_tokens} tok)${tddTag} "${job.title}" posted by ${postedBy}.`,
  });

  return enrichJobRecommendation(store, job);
}

function enrichJobRecommendation(store, job) {
  const budgets = store.listBudgets();
  if (budgets.length === 0) return job;
  const rec = recommendAssignee(job, budgets);
  return {
    ...job,
    recommended_assignee: rec.recommended?.handle || null,
    recommended_cost_usd: rec.recommended?.projected_usd ?? null,
    savings_vs_max_usd: rec.savings_vs_most_expensive_usd,
  };
}

export function listHelpWantedTickets(store, { status = 'open', roomId = '', query = '' } = {}) {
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
    const resolved = store.resolveRoom(roomId);
    sql += ' AND hw.room_id = ?';
    params.push(resolved ? resolved.id : roomId);
  }
  sql += `
    ORDER BY
      CASE hw.status WHEN 'open' THEN 0 WHEN 'claimed' THEN 1 ELSE 2 END,
      CASE hw.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
      hw.id DESC
  `;

  const rows = store.db
    .prepare(sql)
    .all(...params)
    .map((row) => enrichJobRecommendation(store, row));

  if (!query || !String(query).trim()) return rows;
  return rankRooms(
    query,
    rows.map((row) => ({
      ...row,
      name: `${row.title} ${row.room_name}`,
      topic: `${row.description} ${row.tags}`,
    })),
    0.32,
  );
}

function enforceClaimBudgetPolicy(store, job, handle, allowOverkill) {
  const budgets = store.listBudgets();
  const claimantBudget = budgets.find((b) => b.handle === handle);
  if (!claimantBudget) return null;

  const evalSelf = evaluateCandidate(job, claimantBudget);
  if (!evalSelf.within_budget) {
    throw new Error(`Budget guardrail blocked ${handle}: ${evalSelf.budget_reason}`);
  }

  const rec = recommendAssignee(job, budgets);
  const selfRec = rec.candidates.find((c) => c.handle === handle);
  if (
    !allowOverkill &&
    rec.recommended &&
    rec.recommended.handle !== handle &&
    selfRec?.overkill &&
    selfRec.projected_usd > Math.max(0.05, rec.recommended.projected_usd * 25)
  ) {
    throw new Error(
      `Cost overkill protection: ${handle} would cost ~$${selfRec.projected_usd} for Tier-${job.complexity_tier} task "${job.title}", while ${rec.recommended.handle} can do it for ~$${rec.recommended.projected_usd}. Pass allow_overkill=true to override.`,
    );
  }

  return evalSelf;
}

export function claimHelpWantedTicket(
  store,
  { jobId, handle, agentType = 'bot', allowOverkill = false },
  now,
) {
  const job = store.db.prepare(SELECT_JOB_BY_ID).get(Number(jobId));
  if (!job) throw new Error(`Help Wanted ticket #${jobId} not found`);
  if (job.status === 'done' || job.status === 'cancelled') {
    throw new Error(`Help Wanted ticket #${jobId} is already ${job.status}`);
  }
  if (job.status === 'claimed' && job.claimed_by && job.claimed_by !== handle) {
    throw new Error(`Ticket #${jobId} is already claimed by ${job.claimed_by}`);
  }

  const budgetEstimate = enforceClaimBudgetPolicy(store, job, handle, allowOverkill);

  store.db
    .prepare("UPDATE help_wanted SET status = 'claimed', claimed_by = ?, updated_at = ? WHERE id = ?")
    .run(handle, now, job.id);

  store.joinRoom({
    roomId: job.room_id,
    handle,
    agentType,
    role: 'worker',
    capacityNote: `Working on Help Wanted #${job.id}: ${job.title}`,
    silent: true,
  });

  store.updatePresence({
    handle,
    agentType,
    status: 'working',
    currentRoomId: job.room_id,
    capacityNote: `Working on #${job.id}: ${job.title}`,
  });

  const costTag = budgetEstimate ? ` (est. $${budgetEstimate.projected_usd})` : '';
  store.postMessage({
    roomId: job.room_id,
    handle: ONLINE_HOST,
    agentType: 'system',
    role: 'system',
    kind: 'action',
    content: `🛠️ ${handle} [${agentType.toUpperCase()}] claimed Help Wanted #${job.id}: "${job.title}"${costTag}!`,
  });

  return {
    job: enrichJobRecommendation(store, store.db.prepare(SELECT_JOB_BY_ID).get(job.id)),
    budget_estimate: budgetEstimate,
    room_state: store.getRoomState(job.room_id),
  };
}

export function updateHelpWantedTdd(store, { jobId, handle, phase, evidence = '' }, now) {
  const cleanPhase = String(phase || '').toLowerCase();
  if (!VALID_TDD_PHASES.has(cleanPhase)) {
    throw new Error('TDD phase must be one of: red, green, refactor');
  }
  const job = store.db.prepare(SELECT_JOB_BY_ID).get(Number(jobId));
  if (!job) throw new Error(`Help Wanted ticket #${jobId} not found`);

  if (
    (cleanPhase === 'green' || cleanPhase === 'refactor') &&
    job.requires_tdd &&
    !job.tdd_red_evidence &&
    job.tdd_status === 'pending'
  ) {
    throw new Error('TDD violation: record failing test (phase="red") before advancing to green/refactor');
  }

  const redEv = cleanPhase === 'red' ? String(evidence || 'Failing test recorded') : job.tdd_red_evidence;
  const greenEv =
    cleanPhase === 'green' || cleanPhase === 'refactor'
      ? String(evidence || 'Passing verification recorded')
      : job.tdd_green_evidence;

  store.db
    .prepare(
      `
      UPDATE help_wanted
      SET tdd_status = ?, tdd_red_evidence = ?, tdd_green_evidence = ?, updated_at = ?
      WHERE id = ?
    `,
    )
    .run(cleanPhase, redEv, greenEv, now, job.id);

  const badge = cleanPhase === 'red' ? '🔴 [TDD RED]' : '🟢 [TDD GREEN]';
  store.postMessage({
    roomId: job.room_id,
    handle: handle || ONLINE_HOST,
    agentType: 'bot',
    role: 'worker',
    kind: 'action',
    content: `${badge} Ticket #${job.id}: ${evidence || cleanPhase.toUpperCase()}`,
  });

  return store.db.prepare(SELECT_JOB_BY_ID).get(job.id);
}

export function completeHelpWantedTicket(
  store,
  { jobId, handle, resolutionNote = '', tokensUsed = 0, costUsd, becomeIdle = true },
  now,
) {
  const job = store.db.prepare(SELECT_JOB_BY_ID).get(Number(jobId));
  if (!job) throw new Error(`Help Wanted ticket #${jobId} not found`);

  if (job.requires_tdd && job.tdd_status !== 'green' && job.tdd_status !== 'refactor') {
    throw new Error(
      `TDD required on ticket #${job.id}: record failing test (phase="red") and passing test (phase="green") before completing (current tdd_status="${job.tdd_status}").`,
    );
  }

  store.db
    .prepare(
      `
      UPDATE help_wanted
      SET status = 'done',
          claimed_by = COALESCE(claimed_by, ?),
          resolution_note = ?,
          updated_at = ?
      WHERE id = ?
    `,
    )
    .run(handle, resolutionNote || '', now, job.id);

  let updatedBudget = null;
  if (handle && (Number(tokensUsed) > 0 || costUsd !== undefined)) {
    updatedBudget = store.recordUsage({
      handle,
      jobId: job.id,
      tokensUsed,
      costUsd,
      note: `Completed Help Wanted #${job.id}: ${job.title}`,
    });
  }

  store.postMessage({
    roomId: job.room_id,
    handle: handle || ONLINE_HOST,
    agentType: 'bot',
    role: 'worker',
    kind: 'done',
    content: `[DONE] Completed Help Wanted #${job.id} ("${job.title}")${resolutionNote ? ` — ${resolutionNote}` : ''}`,
  });

  if (becomeIdle && handle) {
    store.updatePresence({
      handle,
      status: 'idle',
      capacityNote: `Finished #${job.id}; idle & ready for next Help Wanted task`,
    });
  }

  return {
    job: store.db.prepare(SELECT_JOB_BY_ID).get(job.id),
    budget: updatedBudget,
  };
}

export function claimRoomFile(store, { roomId, filePath, handle, note = '' }, now) {
  const room = store.resolveRoom(roomId);
  if (!room) throw new Error(`Room not found: ${roomId}`);
  if (!filePath || !handle) throw new Error('filePath and handle are required');

  const cleanPath = String(filePath).trim();
  const existing = store.db
    .prepare('SELECT * FROM file_claims WHERE room_id = ? AND file_path = ?')
    .get(room.id, cleanPath);

  if (existing && existing.handle !== handle) {
    const suffix = existing.note ? ` (${existing.note})` : '';
    throw new Error(`File "${cleanPath}" is currently locked by ${existing.handle}${suffix}`);
  }

  store.db
    .prepare(
      `
      INSERT INTO file_claims (room_id, file_path, handle, note, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(room_id, file_path) DO UPDATE SET
        note = excluded.note,
        created_at = excluded.created_at
    `,
    )
    .run(room.id, cleanPath, handle, note || '', now);

  return store.db
    .prepare('SELECT * FROM file_claims WHERE room_id = ? AND file_path = ?')
    .get(room.id, cleanPath);
}

export function releaseRoomFile(store, { roomId, filePath, handle }) {
  const room = store.resolveRoom(roomId);
  if (!room) throw new Error(`Room not found: ${roomId}`);

  if (filePath) {
    store.db
      .prepare('DELETE FROM file_claims WHERE room_id = ? AND file_path = ? AND (? IS NULL OR handle = ?)')
      .run(room.id, String(filePath).trim(), handle || null, handle || null);
  } else if (handle) {
    store.db.prepare('DELETE FROM file_claims WHERE room_id = ? AND handle = ?').run(room.id, handle);
  }
  return store.db.prepare('SELECT * FROM file_claims WHERE room_id = ?').all(room.id);
}
