import { planSprintWork, recommendAssignee } from './planner.js';

/** Express routes for Help Wanted, TDD lifecycle, Presence, Budgets, & PM Work Planner. */

const EVENT_HW_UPDATED = 'help_wanted:updated';
const EVENT_ROOM_MESSAGE = 'room:message';
const EVENT_PRESENCE_UPDATED = 'presence:updated';
const EVENT_BUDGET_UPDATED = 'budget:updated';

function registerHelpWantedRoutes(app, { store, bus, broadcast }) {
  app.get('/api/help-wanted', (req, res) => {
    const jobs = store.listHelpWanted({
      status: String(req.query.status || 'open'),
      roomId: String(req.query.room_id || ''),
      query: String(req.query.q || ''),
    });
    res.json({ jobs });
  });

  app.post('/api/help-wanted', (req, res) => {
    try {
      const job = store.createHelpWanted({
        roomId: req.body.room_id ?? req.body.roomId,
        title: req.body.title,
        description: req.body.description,
        workspacePath: req.body.workspace_path ?? req.body.workspacePath,
        tags: req.body.tags,
        priority: req.body.priority,
        complexityTier: req.body.complexity_tier ?? req.body.complexityTier,
        estimatedTokens: req.body.estimated_tokens ?? req.body.estimatedTokens,
        requiresTdd: req.body.requires_tdd ?? req.body.requiresTdd,
        postedBy: req.body.posted_by ?? req.body.handle ?? 'OnlineHost',
      });
      broadcast(EVENT_HW_UPDATED, { job });
      broadcast(EVENT_ROOM_MESSAGE, { room_id: job.room_id });
      res.status(201).json({ job });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/help-wanted/wait', (req, res) => {
    const handle = String(req.query.handle || '').trim();
    const timeoutMs = Math.min(55000, Math.max(500, Number(req.query.timeout_ms || 25000)));

    if (handle) {
      store.updatePresence({
        handle,
        agentType: String(req.query.agent_type || 'bot'),
        status: 'idle',
        capacityNote: String(req.query.capacity_note || 'Idle and watching Help Wanted board'),
      });
      broadcast(EVENT_PRESENCE_UPDATED, { handle });
    }

    const openNow = store.listHelpWanted({ status: 'open' });
    if (openNow.length > 0) {
      res.json({ timed_out: false, jobs: openNow });
      return;
    }

    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      bus.off(EVENT_HW_UPDATED, onJob);
      res.off('close', onDisconnect);
      if (!res.writableEnded) res.json(payload);
    };
    const onJob = () => {
      const jobs = store.listHelpWanted({ status: 'open' });
      if (jobs.length > 0) finish({ timed_out: false, jobs });
    };
    const onDisconnect = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      bus.off(EVENT_HW_UPDATED, onJob);
    };

    const timer = setTimeout(() => finish({ timed_out: true, jobs: [] }), timeoutMs);
    bus.on(EVENT_HW_UPDATED, onJob);
    res.on('close', onDisconnect);
  });

  app.post('/api/help-wanted/:id/claim', (req, res) => {
    try {
      const out = store.claimHelpWanted({
        jobId: req.params.id,
        handle: req.body.handle,
        agentType: req.body.agent_type ?? req.body.agentType ?? 'bot',
        allowOverkill: Boolean(req.body.allow_overkill ?? req.body.allowOverkill),
      });
      broadcast(EVENT_HW_UPDATED, { job: out.job });
      broadcast(EVENT_ROOM_MESSAGE, { room_id: out.job.room_id });
      broadcast(EVENT_PRESENCE_UPDATED, { handle: req.body.handle });
      res.json(out);
    } catch (err) {
      res.status(409).json({ error: err.message });
    }
  });

  app.post('/api/help-wanted/:id/tdd', (req, res) => {
    try {
      const job = store.updateTdd({
        jobId: req.params.id,
        handle: req.body.handle,
        phase: req.body.phase,
        evidence: req.body.evidence ?? '',
      });
      broadcast(EVENT_HW_UPDATED, { job });
      broadcast(EVENT_ROOM_MESSAGE, { room_id: job.room_id });
      res.json({ job });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/help-wanted/:id/complete', (req, res) => {
    try {
      const out = store.completeHelpWanted({
        jobId: req.params.id,
        handle: req.body.handle,
        resolutionNote: req.body.resolution_note ?? req.body.resolutionNote ?? '',
        tokensUsed: req.body.tokens_used ?? req.body.tokensUsed ?? 0,
        costUsd: req.body.cost_usd ?? req.body.costUsd,
        becomeIdle: req.body.become_idle !== false,
      });
      broadcast(EVENT_HW_UPDATED, { job: out.job });
      broadcast(EVENT_ROOM_MESSAGE, { room_id: out.job.room_id });
      broadcast(EVENT_PRESENCE_UPDATED, { handle: req.body.handle });
      if (out.budget) broadcast(EVENT_BUDGET_UPDATED, { budget: out.budget });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
}

function registerBudgetAndPlannerRoutes(app, { store, broadcast }) {
  app.get('/api/budgets', (_req, res) => res.json({ budgets: store.listBudgets() }));
  app.get('/api/budgets/:handle', (req, res) => {
    const budget = store.getBudget(req.params.handle);
    if (!budget) return res.status(404).json({ error: `No budget profile for ${req.params.handle}` });
    return res.json({ budget });
  });
  app.post('/api/budgets', (req, res) => {
    try {
      const budget = store.upsertBudget(req.body);
      broadcast(EVENT_BUDGET_UPDATED, { budget });
      res.json({ budget });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/budgets/:handle/usage', (req, res) => {
    try {
      const budget = store.recordUsage({
        handle: req.params.handle,
        tokensUsed: req.body.tokens_used ?? req.body.tokensUsed ?? 0,
        costUsd: req.body.cost_usd ?? req.body.costUsd,
        allotmentPctUsed: req.body.allotment_pct_used ?? req.body.allotmentPctUsed,
        jobId: req.body.job_id ?? req.body.jobId ?? null,
        note: req.body.note ?? '',
      });
      broadcast(EVENT_BUDGET_UPDATED, { budget });
      res.json({ budget });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/budgets/:handle/reset', (req, res) => {
    const budget = store.resetBudget({ handle: req.params.handle, scope: req.body.scope || 'daily' });
    broadcast(EVENT_BUDGET_UPDATED, { budget });
    res.json({ budget });
  });

  app.post('/api/planner/recommend', (req, res) => {
    res.json(recommendAssignee(req.body, store.listBudgets()));
  });

  app.post('/api/planner/schedule', (req, res) => {
    const agents = req.body.agents || store.listBudgets();
    const hasCustom = Array.isArray(req.body.tasks) && req.body.tasks.length > 0;
    const tasks = hasCustom
      ? req.body.tasks
      : store.listHelpWanted({ status: 'open', roomId: req.body.room_id || '' });
    res.json(planSprintWork({ tasks, agents }));
  });
}

export function registerWorkRoutes(app, ctx) {
  const { store, broadcast } = ctx;
  registerHelpWantedRoutes(app, ctx);
  registerBudgetAndPlannerRoutes(app, ctx);

  app.post('/api/help-wanted/:id/dismiss', (req, res) => {
    try {
      const job = store.dismissHelpWanted({
        jobId: req.params.id,
        handle: req.body.handle || 'Host_Human',
        note: req.body.note || '',
      });
      broadcast(EVENT_HW_UPDATED, { job });
      res.json({ job });
    } catch (err) {
      res.status(404).json({ error: err.message });
    }
  });

  app.get('/api/presence', (req, res) => {
    res.json({ presence: store.listPresence({ status: String(req.query.status || '') }) });
  });

  app.post('/api/presence', (req, res) => {
    try {
      const p = store.updatePresence({
        handle: req.body.handle,
        agentType: req.body.agent_type ?? req.body.agentType,
        status: req.body.status,
        capacityNote: req.body.capacity_note ?? req.body.capacityNote,
        currentRoomId: req.body.current_room_id ?? req.body.currentRoomId,
        role: req.body.role,
      });
      broadcast(EVENT_PRESENCE_UPDATED, { handle: p.handle, presence: p });
      res.json({ presence: p });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/demo/seed', (_req, res) => {
    store.seedDemoIfEmpty();
    broadcast('room:updated', {});
    broadcast(EVENT_HW_UPDATED, {});
    broadcast(EVENT_PRESENCE_UPDATED, {});
    broadcast(EVENT_BUDGET_UPDATED, {});
    res.json({ ok: true, rooms: store.listRooms(), budgets: store.listBudgets() });
  });
}
