/**
 * Cost, Remaining Budget Capacity, and Project Manager Sprint Planner.
 *
 * Models the inverse relationship between remaining budget capacity and
 * effective marginal cost, enforces daily USD and weekly-allotment-% caps,
 * and prevents wasting frontier $10/token models on trivial $0.00001 tasks.
 */

const TIER_LABELS = Object.freeze({
  1: 'trivial',
  2: 'routine',
  3: 'moderate',
  4: 'complex',
  5: 'frontier',
});

const DEFAULT_TOKENS_BY_TIER = Object.freeze({
  1: 1000,
  2: 2500,
  3: 6000,
  4: 12000,
  5: 25000,
});

const TIER_PATTERNS = [
  { tier: 1, regex: /\b(dinner|lunch|breakfast|recipe|grocery|shopping|menu|typo|greeting)\b/iu },
  { tier: 2, regex: /\b(readme|changelog|markdown|format|lint|css|badge|copy|comment|docs?)\b/iu },
  { tier: 5, regex: /\b(frontier|consensus|zero[- ]knowledge|cryptograph|formal proof|kernel)\b/iu },
  {
    tier: 4,
    regex: /\b(architect|distributed|refactor|concurren|pid|security|migration|scheduler|lock manager)\b/iu,
  },
];

const PRIORITY_WEIGHT = Object.freeze({
  urgent: 4,
  high: 3,
  normal: 2,
  low: 1,
});

function clampTier(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 1) return 3;
  return Math.min(5, Math.max(1, Math.round(num)));
}

function roundUsd(val) {
  return Number(Number(val || 0).toFixed(6));
}

function roundPct(val) {
  return Number(Number(val || 0).toFixed(3));
}

export function inferTaskComplexity(task = {}) {
  const explicit = Number(task.complexity_tier);
  let tier = explicit >= 1 && explicit <= 5 ? Math.round(explicit) : 0;

  if (!tier) {
    const text = `${task.title || ''} ${task.description || ''} ${task.tags || ''}`;
    const matched = TIER_PATTERNS.find((entry) => entry.regex.test(text));
    tier = matched ? matched.tier : 3;
  }

  const estTokens =
    Number(task.estimated_tokens) > 0
      ? Math.round(Number(task.estimated_tokens))
      : DEFAULT_TOKENS_BY_TIER[tier];

  return {
    ...task,
    complexity_tier: tier,
    complexity_label: TIER_LABELS[tier],
    estimated_tokens: estTokens,
  };
}

function computeUsdRatio(profile) {
  const ratios = [];
  if (profile.daily_budget_usd > 0) {
    const rem = Math.max(0, profile.daily_budget_usd - profile.spent_today_usd);
    ratios.push(rem / profile.daily_budget_usd);
  }
  if (profile.weekly_budget_usd > 0) {
    const rem = Math.max(0, profile.weekly_budget_usd - profile.spent_week_usd);
    ratios.push(rem / profile.weekly_budget_usd);
  }
  return ratios;
}

function computePctRatio(profile) {
  const ratios = [];
  if (profile.daily_allotment_cap_pct > 0) {
    const rem = Math.max(0, profile.daily_allotment_cap_pct - profile.used_today_pct);
    ratios.push(rem / profile.daily_allotment_cap_pct);
  }
  if (profile.weekly_allotment_cap_pct > 0 && profile.tokens_per_one_pct_allotment > 0) {
    const rem = Math.max(0, profile.weekly_allotment_cap_pct - profile.used_week_pct);
    ratios.push(rem / profile.weekly_allotment_cap_pct);
  }
  return ratios;
}

export function computeBudgetMetrics(raw = {}) {
  const costPer1k =
    raw.cost_per_token_usd !== undefined
      ? Number(raw.cost_per_token_usd) * 1000
      : Number(raw.cost_per_1k_tokens_usd ?? 0.002);

  const profile = {
    handle: raw.handle || 'Agent_Bot',
    agent_type: raw.agent_type || 'bot',
    model_name: raw.model_name || raw.handle || 'Standard Model',
    capability_tier: clampTier(raw.capability_tier ?? 3),
    cost_per_1k_tokens_usd: Math.max(0, costPer1k),
    daily_budget_usd: Math.max(0, Number(raw.daily_budget_usd || 0)),
    weekly_budget_usd: Math.max(0, Number(raw.weekly_budget_usd || 0)),
    spent_today_usd: Math.max(0, Number(raw.spent_today_usd || 0)),
    spent_week_usd: Math.max(0, Number(raw.spent_week_usd || 0)),
    daily_allotment_cap_pct: Math.max(0, Number(raw.daily_allotment_cap_pct || 0)),
    weekly_allotment_cap_pct: Math.max(0, Number(raw.weekly_allotment_cap_pct ?? 100)),
    tokens_per_one_pct_allotment: Math.max(0, Number(raw.tokens_per_one_pct_allotment || 0)),
    used_today_pct: Math.max(0, Number(raw.used_today_pct || 0)),
    used_week_pct: Math.max(0, Number(raw.used_week_pct || 0)),
  };

  const ratios = [...computeUsdRatio(profile), ...computePctRatio(profile)];
  const ratio = ratios.length > 0 ? Number(Math.min(...ratios).toFixed(4)) : 1;
  const scarcity = ratio > 0 ? Number((1 / Math.max(0.01, ratio)).toFixed(3)) : 999;

  return {
    ...profile,
    remaining_daily_usd:
      profile.daily_budget_usd > 0
        ? roundUsd(Math.max(0, profile.daily_budget_usd - profile.spent_today_usd))
        : null,
    remaining_daily_pct:
      profile.daily_allotment_cap_pct > 0
        ? roundPct(Math.max(0, profile.daily_allotment_cap_pct - profile.used_today_pct))
        : null,
    remaining_week_pct: roundPct(Math.max(0, profile.weekly_allotment_cap_pct - profile.used_week_pct)),
    remaining_capacity_ratio: ratio,
    remaining_capacity_pct: roundPct(ratio * 100),
    scarcity_multiplier: scarcity,
    effective_cost_per_1k_usd: roundUsd(profile.cost_per_1k_tokens_usd * scarcity),
  };
}

function checkBudgetLimits(profile, projectedUsd, projectedPct) {
  if (
    profile.daily_budget_usd > 0 &&
    profile.spent_today_usd + projectedUsd > profile.daily_budget_usd + 1e-9
  ) {
    return {
      ok: false,
      reason: `Exceeds daily USD cap ($${roundUsd(profile.spent_today_usd + projectedUsd)} > $${profile.daily_budget_usd})`,
    };
  }
  if (
    profile.weekly_budget_usd > 0 &&
    profile.spent_week_usd + projectedUsd > profile.weekly_budget_usd + 1e-9
  ) {
    return {
      ok: false,
      reason: `Exceeds weekly USD cap ($${roundUsd(profile.spent_week_usd + projectedUsd)} > $${profile.weekly_budget_usd})`,
    };
  }
  if (
    profile.daily_allotment_cap_pct > 0 &&
    profile.used_today_pct + projectedPct > profile.daily_allotment_cap_pct + 1e-9
  ) {
    return {
      ok: false,
      reason: `Exceeds daily allotment cap (${roundPct(profile.used_today_pct + projectedPct)}% > ${profile.daily_allotment_cap_pct}%)`,
    };
  }
  if (
    profile.weekly_allotment_cap_pct > 0 &&
    profile.tokens_per_one_pct_allotment > 0 &&
    profile.used_week_pct + projectedPct > profile.weekly_allotment_cap_pct + 1e-9
  ) {
    return {
      ok: false,
      reason: `Exceeds weekly allotment (${roundPct(profile.used_week_pct + projectedPct)}% > ${profile.weekly_allotment_cap_pct}%)`,
    };
  }
  return { ok: true, reason: 'Within assigned budget' };
}

export function evaluateCandidate(rawTask, rawProfile) {
  const task = inferTaskComplexity(rawTask);
  const profile = computeBudgetMetrics(rawProfile);

  const projectedUsd = roundUsd((task.estimated_tokens / 1000) * profile.cost_per_1k_tokens_usd);
  const projectedPct =
    profile.tokens_per_one_pct_allotment > 0
      ? roundPct(task.estimated_tokens / profile.tokens_per_one_pct_allotment)
      : 0;

  const capable = profile.capability_tier >= task.complexity_tier;
  const budgetCheck = checkBudgetLimits(profile, projectedUsd, projectedPct);
  const tierGap = profile.capability_tier - task.complexity_tier;
  const intrinsicOverkill =
    capable && (tierGap >= 2 || (task.complexity_tier <= 2 && profile.cost_per_1k_tokens_usd >= 0.5));

  // Combine real USD + imputed quota shadow value, weighted by inverse capacity scarcity & tier mismatch
  const quotaShadowUsd = projectedPct * 0.25;
  const baseValue = Math.max(0.000001, projectedUsd + quotaShadowUsd);
  const mismatchPenalty = 1 + 0.85 * Math.max(0, tierGap) ** 2;
  const efficiencyScore = Number((baseValue * profile.scarcity_multiplier * mismatchPenalty).toFixed(6));

  return {
    handle: profile.handle,
    model_name: profile.model_name,
    capability_tier: profile.capability_tier,
    capable,
    within_budget: budgetCheck.ok,
    eligible: capable && budgetCheck.ok,
    budget_reason: capable
      ? budgetCheck.reason
      : `Capability tier ${profile.capability_tier} < required tier ${task.complexity_tier}`,
    projected_usd: projectedUsd,
    projected_allotment_pct: projectedPct,
    remaining_capacity_ratio: profile.remaining_capacity_ratio,
    scarcity_multiplier: profile.scarcity_multiplier,
    tier_gap: tierGap,
    overkill: intrinsicOverkill,
    efficiency_score: efficiencyScore,
  };
}

export function recommendAssignee(rawTask, profiles = []) {
  const task = inferTaskComplexity(rawTask);
  const candidates = profiles.map((p) => evaluateCandidate(task, p));
  const eligible = candidates
    .filter((c) => c.eligible)
    .sort((a, b) => a.efficiency_score - b.efficiency_score);

  const best = eligible[0] || null;
  if (best) {
    for (const c of candidates) {
      if (
        c.handle !== best.handle &&
        c.capable &&
        c.projected_usd > Math.max(0.05, best.projected_usd * 25)
      ) {
        c.overkill = true;
      }
    }
  }

  const maxCapableUsd = candidates
    .filter((c) => c.capable)
    .reduce((max, c) => Math.max(max, c.projected_usd), 0);

  return {
    task,
    recommended: best,
    candidates: candidates.sort((a, b) => {
      if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
      return a.efficiency_score - b.efficiency_score;
    }),
    savings_vs_most_expensive_usd: best ? roundUsd(Math.max(0, maxCapableUsd - best.projected_usd)) : 0,
  };
}

export function planSprintWork({ tasks = [], agents = [] }) {
  const simulatedAgents = agents.map((a) => ({ ...computeBudgetMetrics(a) }));
  const indexedTasks = tasks.map((t, idx) => ({ idx, task: inferTaskComplexity(t) }));

  // Schedule high-complexity & high-priority tasks first so scarce high-tier allotment is reserved where needed
  const ordered = [...indexedTasks].sort((a, b) => {
    if (b.task.complexity_tier !== a.task.complexity_tier) {
      return b.task.complexity_tier - a.task.complexity_tier;
    }
    const pa = PRIORITY_WEIGHT[a.task.priority || 'normal'] || 2;
    const pb = PRIORITY_WEIGHT[b.task.priority || 'normal'] || 2;
    return pb - pa;
  });

  const resultsByIdx = new Array(indexedTasks.length);
  let totalProjectedUsd = 0;
  let naiveMaxUsd = 0;

  for (const item of ordered) {
    const rec = recommendAssignee(item.task, simulatedAgents);
    const maxUsd = rec.candidates.reduce((m, c) => Math.max(m, c.projected_usd), 0);
    naiveMaxUsd += maxUsd;

    if (rec.recommended) {
      const winner = simulatedAgents.find((a) => a.handle === rec.recommended.handle);
      winner.spent_today_usd = roundUsd(winner.spent_today_usd + rec.recommended.projected_usd);
      winner.spent_week_usd = roundUsd(winner.spent_week_usd + rec.recommended.projected_usd);
      winner.used_today_pct = roundPct(winner.used_today_pct + rec.recommended.projected_allotment_pct);
      winner.used_week_pct = roundPct(winner.used_week_pct + rec.recommended.projected_allotment_pct);

      totalProjectedUsd += rec.recommended.projected_usd;
      resultsByIdx[item.idx] = {
        task: item.task,
        assigned_to: rec.recommended.handle,
        model_name: rec.recommended.model_name,
        scheduled_window: 'now',
        projected_usd: rec.recommended.projected_usd,
        projected_allotment_pct: rec.recommended.projected_allotment_pct,
        efficiency_score: rec.recommended.efficiency_score,
        reason: `Optimal fit (${rec.recommended.model_name}, scarcity ${rec.recommended.scarcity_multiplier}x)`,
      };
    } else {
      const topRejection =
        rec.candidates[0]?.budget_reason || 'No registered agent meets tier and budget caps';
      resultsByIdx[item.idx] = {
        task: item.task,
        assigned_to: null,
        model_name: null,
        scheduled_window: 'deferred_next_window',
        projected_usd: 0,
        projected_allotment_pct: 0,
        efficiency_score: null,
        reason: topRejection,
      };
    }
  }

  const assignedCount = resultsByIdx.filter((r) => r.assigned_to !== null).length;
  return {
    assignments: resultsByIdx,
    assigned_count: assignedCount,
    deferred_count: resultsByIdx.length - assignedCount,
    total_projected_usd: roundUsd(totalProjectedUsd),
    estimated_savings_usd: roundUsd(Math.max(0, naiveMaxUsd - totalProjectedUsd)),
    projected_agent_capacities: simulatedAgents.map((a) => computeBudgetMetrics(a)),
  };
}
