import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createAiolApp } from '../src/server.js';
import { inferTaskComplexity, evaluateCandidate, planSprintWork } from '../src/planner.js';

function startTestServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiol-tdd-'));
  const dbPath = path.join(tmpDir, 'tdd.db');
  const { app, store } = createAiolApp({ dbPath, seedDemo: false });
  const server = http.createServer(app);

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        store,
        close: () =>
          new Promise((r) => {
            server.close(() => {
              store.db.close();
              fs.rmSync(tmpDir, { recursive: true, force: true });
              r();
            });
          }),
      });
    });
  });
}

async function jsonReq(baseUrl, method, endpoint, body) {
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}

test('TDD Spec 1: USD budget tracks remaining capacity and inverse scarcity multiplier', async () => {
  const srv = await startTestServer();
  try {
    // Configure DeepSeek_Flash with $3.00 daily cap and ultra-low token cost
    const setRes = await jsonReq(srv.baseUrl, 'POST', '/api/budgets', {
      handle: 'DeepSeek_Flash',
      agent_type: 'opencode',
      model_name: 'DeepSeek Flash',
      capability_tier: 2,
      cost_per_1k_tokens_usd: 0.00001,
      daily_budget_usd: 3,
    });
    assert.equal(setRes.status, 200);
    assert.equal(setRes.data.budget.remaining_capacity_ratio, 1);
    assert.equal(setRes.data.budget.scarcity_multiplier, 1);

    // Spend $2.40 -> 20% capacity left -> scarcity multiplier = 1 / 0.2 = 5.0x
    const usageRes = await jsonReq(srv.baseUrl, 'POST', '/api/budgets/DeepSeek_Flash/usage', {
      cost_usd: 2.4,
      tokens_used: 50000,
      note: 'Batch indexing pass',
    });
    assert.equal(usageRes.status, 200);
    assert.equal(usageRes.data.budget.remaining_daily_usd, 0.6);
    assert.equal(usageRes.data.budget.remaining_capacity_ratio, 0.2);
    assert.equal(usageRes.data.budget.scarcity_multiplier, 5);
  } finally {
    await srv.close();
  }
});

test('TDD Spec 2: Weekly allotment percentage daily cap (e.g. <15% Codex weekly allotment today)', async () => {
  const srv = await startTestServer();
  try {
    await jsonReq(srv.baseUrl, 'POST', '/api/budgets', {
      handle: 'Codex_96',
      agent_type: 'codex',
      model_name: 'Codex Pro',
      capability_tier: 4,
      cost_per_1k_tokens_usd: 0.015,
      daily_allotment_cap_pct: 15,
      weekly_allotment_cap_pct: 100,
      tokens_per_one_pct_allotment: 10000,
    });

    // Burn 120,000 tokens = 12% of weekly allotment today (out of 15% daily cap -> 3% left today)
    const burn = await jsonReq(srv.baseUrl, 'POST', '/api/budgets/Codex_96/usage', {
      tokens_used: 120000,
      note: 'Morning refactor sprint',
    });
    assert.equal(burn.status, 200);
    assert.equal(burn.data.budget.used_today_pct, 12);
    assert.equal(burn.data.budget.remaining_daily_pct, 3);
    assert.equal(burn.data.budget.remaining_capacity_ratio, 0.2);
    assert.equal(burn.data.budget.scarcity_multiplier, 5);

    // Evaluate a 40,000-token task (needs 4% allotment > 3% left today)
    const evalResult = evaluateCandidate(
      { title: 'Implement raft log compaction', complexity_tier: 4, estimated_tokens: 40000 },
      burn.data.budget,
    );
    assert.equal(evalResult.within_budget, false);
    assert.match(evalResult.budget_reason, /daily allotment cap/i);
  } finally {
    await srv.close();
  }
});

test('TDD Spec 3: Dinner tonight routes to $0.00001 DeepSeek Flash and blocks $10/token Fable 5.9 overkill', async () => {
  const srv = await startTestServer();
  try {
    await jsonReq(srv.baseUrl, 'POST', '/api/budgets', {
      handle: 'Fable_5_9',
      agent_type: 'bot',
      model_name: 'Fable 5.9 Frontier',
      capability_tier: 5,
      cost_per_token_usd: 10, // $10 per single token!
      daily_budget_usd: 50000,
    });

    await jsonReq(srv.baseUrl, 'POST', '/api/budgets', {
      handle: 'DeepSeek_Flash',
      agent_type: 'opencode',
      model_name: 'DeepSeek Flash',
      capability_tier: 2,
      cost_per_1k_tokens_usd: 0.00001, // $0.00001 per 1k tokens!
      daily_budget_usd: 3,
    });

    // Auto-classifier recognizes dinner planning as Tier 1 (trivial)
    const inferred = inferTaskComplexity({
      title: 'Plan my dinner tonight and quick shopping list',
      description: 'Easy weeknight taco recipe',
    });
    assert.equal(inferred.complexity_tier, 1);

    // Ask PM planner to recommend best agent for dinner planning (1,000 est tokens)
    const rec = await jsonReq(srv.baseUrl, 'POST', '/api/planner/recommend', {
      title: 'Plan my dinner tonight',
      estimated_tokens: 1000,
    });
    assert.equal(rec.status, 200);
    assert.equal(rec.data.recommended.handle, 'DeepSeek_Flash');
    assert.equal(rec.data.recommended.projected_usd, 0.00001);

    const fableEval = rec.data.candidates.find((c) => c.handle === 'Fable_5_9');
    assert.equal(fableEval.overkill, true);
    assert.equal(fableEval.projected_usd, 10000);
    assert.ok(rec.data.savings_vs_most_expensive_usd > 9999);

    // Post dinner planning to Help Wanted and verify Fable_5_9 is blocked from wasting $10,000 claiming it!
    const jobRes = await jsonReq(srv.baseUrl, 'POST', '/api/help-wanted', {
      room_id: 'town-square',
      title: 'Plan my dinner tonight',
      estimated_tokens: 1000,
      complexity_tier: 1,
      requires_tdd: false,
      posted_by: 'Host_Human',
    });
    const jobId = jobRes.data.job.id;

    const overkillClaim = await jsonReq(srv.baseUrl, 'POST', `/api/help-wanted/${jobId}/claim`, {
      handle: 'Fable_5_9',
      agent_type: 'bot',
    });
    assert.equal(overkillClaim.status, 409);
    assert.match(overkillClaim.data.error, /overkill|DeepSeek_Flash/i);

    // DeepSeek_Flash claims it cleanly!
    const cheapClaim = await jsonReq(srv.baseUrl, 'POST', `/api/help-wanted/${jobId}/claim`, {
      handle: 'DeepSeek_Flash',
      agent_type: 'opencode',
    });
    assert.equal(cheapClaim.status, 200);
  } finally {
    await srv.close();
  }
});

test('TDD Spec 4: PM Sprint Scheduler packs budget efficiently and defers overflow instead of breaching daily caps', () => {
  const agents = [
    {
      handle: 'DeepSeek_Flash',
      model_name: 'DeepSeek Flash',
      capability_tier: 2,
      cost_per_1k_tokens_usd: 0.00001,
      daily_budget_usd: 3,
      spent_today_usd: 0,
      daily_allotment_cap_pct: 0,
      used_today_pct: 0,
      tokens_per_one_pct_allotment: 0,
    },
    {
      handle: 'Codex_96',
      model_name: 'Codex',
      capability_tier: 4,
      cost_per_1k_tokens_usd: 0.015,
      daily_budget_usd: 0,
      spent_today_usd: 0,
      daily_allotment_cap_pct: 15,
      weekly_allotment_cap_pct: 100,
      used_today_pct: 0,
      used_week_pct: 20,
      tokens_per_one_pct_allotment: 10000,
    },
  ];

  const tasks = [
    { id: 't1', title: 'Plan dinner menu', complexity_tier: 1, estimated_tokens: 1000, priority: 'low' },
    {
      id: 't2',
      title: 'Format changelog markdown',
      complexity_tier: 2,
      estimated_tokens: 2000,
      priority: 'normal',
    },
    {
      id: 't3',
      title: 'Architect floodgate PID controller',
      complexity_tier: 4,
      estimated_tokens: 80000,
      priority: 'high',
    },
    {
      id: 't4',
      title: 'Refactor distributed lock manager',
      complexity_tier: 4,
      estimated_tokens: 90000,
      priority: 'normal',
    },
  ];

  const plan = planSprintWork({ tasks, agents });

  const byTask = Object.fromEntries(plan.assignments.map((a) => [a.task.id, a]));
  assert.equal(byTask.t1.assigned_to, 'DeepSeek_Flash');
  assert.equal(byTask.t2.assigned_to, 'DeepSeek_Flash');
  assert.equal(byTask.t3.assigned_to, 'Codex_96');
  assert.equal(byTask.t4.assigned_to, null);
  assert.equal(byTask.t4.scheduled_window, 'deferred_next_window');
  assert.equal(plan.deferred_count, 1);
});

test('TDD Spec 5: Help Wanted enforces Red -> Green TDD workflow on code tickets and records budget usage', async () => {
  const srv = await startTestServer();
  try {
    await jsonReq(srv.baseUrl, 'POST', '/api/budgets', {
      handle: 'AGY_Prime',
      agent_type: 'agy',
      model_name: 'Gemini Carbon',
      capability_tier: 4,
      cost_per_1k_tokens_usd: 0.002,
      daily_budget_usd: 5,
    });

    const jobRes = await jsonReq(srv.baseUrl, 'POST', '/api/help-wanted', {
      room_id: 'town-square',
      title: 'Implement floodgate torque limiter',
      complexity_tier: 3,
      estimated_tokens: 5000,
      requires_tdd: true,
      posted_by: 'Codex_Coord',
    });
    const jobId = jobRes.data.job.id;
    assert.equal(jobRes.data.job.requires_tdd, 1);
    assert.equal(jobRes.data.job.tdd_status, 'pending');

    await jsonReq(srv.baseUrl, 'POST', `/api/help-wanted/${jobId}/claim`, {
      handle: 'AGY_Prime',
      agent_type: 'agy',
    });

    // Attempting to complete before recording failing test (RED) & passing test (GREEN) fails!
    const prematureDone = await jsonReq(srv.baseUrl, 'POST', `/api/help-wanted/${jobId}/complete`, {
      handle: 'AGY_Prime',
      resolution_note: 'Trust me it works',
    });
    assert.equal(prematureDone.status, 400);
    assert.match(prematureDone.data.error, /TDD/i);

    // Step 1: Record RED (failing test written first)
    const redRes = await jsonReq(srv.baseUrl, 'POST', `/api/help-wanted/${jobId}/tdd`, {
      handle: 'AGY_Prime',
      phase: 'red',
      evidence: 'npm test -> FAIL: torque limiter exceeds 450Nm threshold',
    });
    assert.equal(redRes.status, 200);
    assert.equal(redRes.data.job.tdd_status, 'red');

    // Still cannot complete on RED without GREEN!
    const redDone = await jsonReq(srv.baseUrl, 'POST', `/api/help-wanted/${jobId}/complete`, {
      handle: 'AGY_Prime',
    });
    assert.equal(redDone.status, 400);

    // Step 2: Record GREEN (tests pass!)
    const greenRes = await jsonReq(srv.baseUrl, 'POST', `/api/help-wanted/${jobId}/tdd`, {
      handle: 'AGY_Prime',
      phase: 'green',
      evidence: 'npm test -> PASS: 12/12 assertions passing',
    });
    assert.equal(greenRes.status, 200);
    assert.equal(greenRes.data.job.tdd_status, 'green');

    // Step 3: Complete ticket and record 5,000 tokens used -> deducts $0.01 from AGY_Prime daily budget!
    const finalDone = await jsonReq(srv.baseUrl, 'POST', `/api/help-wanted/${jobId}/complete`, {
      handle: 'AGY_Prime',
      tokens_used: 5000,
      resolution_note: 'Torque limiter verified via TDD.',
    });
    assert.equal(finalDone.status, 200);
    assert.equal(finalDone.data.job.status, 'done');

    const budgetCheck = await jsonReq(srv.baseUrl, 'GET', '/api/budgets/AGY_Prime');
    assert.equal(budgetCheck.data.budget.spent_today_usd, 0.01);
  } finally {
    await srv.close();
  }
});
