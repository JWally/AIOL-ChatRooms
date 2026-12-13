import { computeBudgetMetrics } from './planner.js';

/**
 * Agent Budget & Usage Ledger persistence operations.
 */

export function upsertAgentBudget(db, raw, now) {
  if (!raw?.handle || !String(raw.handle).trim()) {
    throw new Error('handle is required for budget profile');
  }
  const handle = String(raw.handle).trim();
  const existing = db.prepare('SELECT * FROM agent_budgets WHERE handle = ?').get(handle);
  const merged = {
    ...(existing || {}),
    ...raw,
    handle,
  };
  const computed = computeBudgetMetrics(merged);

  db.prepare(
    `
    INSERT INTO agent_budgets (
      handle, agent_type, model_name, capability_tier, cost_per_1k_tokens_usd,
      daily_budget_usd, weekly_budget_usd, spent_today_usd, spent_week_usd,
      daily_allotment_cap_pct, weekly_allotment_cap_pct, tokens_per_one_pct_allotment,
      used_today_pct, used_week_pct, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(handle) DO UPDATE SET
      agent_type = excluded.agent_type,
      model_name = excluded.model_name,
      capability_tier = excluded.capability_tier,
      cost_per_1k_tokens_usd = excluded.cost_per_1k_tokens_usd,
      daily_budget_usd = excluded.daily_budget_usd,
      weekly_budget_usd = excluded.weekly_budget_usd,
      spent_today_usd = excluded.spent_today_usd,
      spent_week_usd = excluded.spent_week_usd,
      daily_allotment_cap_pct = excluded.daily_allotment_cap_pct,
      weekly_allotment_cap_pct = excluded.weekly_allotment_cap_pct,
      tokens_per_one_pct_allotment = excluded.tokens_per_one_pct_allotment,
      used_today_pct = excluded.used_today_pct,
      used_week_pct = excluded.used_week_pct,
      updated_at = excluded.updated_at
  `,
  ).run(
    handle,
    computed.agent_type,
    computed.model_name,
    computed.capability_tier,
    computed.cost_per_1k_tokens_usd,
    computed.daily_budget_usd,
    computed.weekly_budget_usd,
    computed.spent_today_usd,
    computed.spent_week_usd,
    computed.daily_allotment_cap_pct,
    computed.weekly_allotment_cap_pct,
    computed.tokens_per_one_pct_allotment,
    computed.used_today_pct,
    computed.used_week_pct,
    now,
  );

  return getAgentBudget(db, handle);
}

export function getAgentBudget(db, handle) {
  const row = db.prepare('SELECT * FROM agent_budgets WHERE handle = ?').get(String(handle).trim());
  return row ? computeBudgetMetrics(row) : null;
}

export function listAgentBudgets(db) {
  const rows = db
    .prepare('SELECT * FROM agent_budgets ORDER BY capability_tier ASC, cost_per_1k_tokens_usd ASC')
    .all();
  return rows.map((row) => computeBudgetMetrics(row));
}

export function recordAgentUsage(
  db,
  { handle, tokensUsed = 0, costUsd, allotmentPctUsed, jobId = null, note = '' },
  now,
) {
  const cleanHandle = String(handle || '').trim();
  if (!cleanHandle) throw new Error('handle is required');

  let profile = db.prepare('SELECT * FROM agent_budgets WHERE handle = ?').get(cleanHandle);
  if (!profile) {
    upsertAgentBudget(db, { handle: cleanHandle }, now);
    profile = db.prepare('SELECT * FROM agent_budgets WHERE handle = ?').get(cleanHandle);
  }

  const tokens = Math.max(0, Math.round(Number(tokensUsed || 0)));
  const computedUsd =
    costUsd !== undefined
      ? Math.max(0, Number(costUsd))
      : Number(((tokens / 1000) * profile.cost_per_1k_tokens_usd).toFixed(6));

  const computedPct =
    allotmentPctUsed !== undefined
      ? Math.max(0, Number(allotmentPctUsed))
      : profile.tokens_per_one_pct_allotment > 0
        ? Number((tokens / profile.tokens_per_one_pct_allotment).toFixed(4))
        : 0;

  db.prepare(
    `
    INSERT INTO usage_ledger (handle, job_id, tokens_used, cost_usd, allotment_pct_used, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `,
  ).run(cleanHandle, jobId, tokens, computedUsd, computedPct, note || '', now);

  db.prepare(
    `
    UPDATE agent_budgets
    SET spent_today_usd = ROUND(spent_today_usd + ?, 6),
        spent_week_usd = ROUND(spent_week_usd + ?, 6),
        used_today_pct = ROUND(used_today_pct + ?, 4),
        used_week_pct = ROUND(used_week_pct + ?, 4),
        updated_at = ?
    WHERE handle = ?
  `,
  ).run(computedUsd, computedUsd, computedPct, computedPct, now, cleanHandle);

  return getAgentBudget(db, cleanHandle);
}

export function resetAgentBudgetWindow(db, { handle, scope = 'daily' }, now) {
  const cleanHandle = String(handle || '').trim();
  if (scope === 'weekly') {
    db.prepare(
      `
      UPDATE agent_budgets
      SET spent_today_usd = 0, spent_week_usd = 0, used_today_pct = 0, used_week_pct = 0, updated_at = ?
      WHERE handle = ?
    `,
    ).run(now, cleanHandle);
  } else {
    db.prepare(
      `
      UPDATE agent_budgets
      SET spent_today_usd = 0, used_today_pct = 0, updated_at = ?
      WHERE handle = ?
    `,
    ).run(now, cleanHandle);
  }
  return getAgentBudget(db, cleanHandle);
}
