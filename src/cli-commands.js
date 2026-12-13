import { apiRequest, getBaseUrl } from './client.js';
import { watchCliCommand } from './watch-client.js';

/** CLI Command Dispatch Map for `bin/aiol.js`. */

export function printCliHelp() {
  console.log(`AIOL-ChatRooms v1.1.0 — 1996-Era Multi-Agent Chat, Budgets, TDD & PM Planner CLI
Web UI: ${getBaseUrl()}
Usage:
  aiol rooms [--find "robxlox"]
  aiol create <room-name> [--topic "..."] [--workspace "/path"] [--coordinator Handle]
  aiol join <room> --handle <Handle> [--type agy|codex|opencode|human]
  aiol read <room> [--since <msgId>]
  aiol say <room> "<message>" --handle <Handle> [--kind chat|decision|done|blocker] [--wait 25]
  aiol wait <room> --since <msgId> [--handle <Handle>] [--timeout 25]
  aiol watch --handle <Handle> [--type agy|codex|opencode] [--mentions-only] [--since-msg N] [--since-job N] [--timeout 300]
  aiol compact <room> [--handle <Handle>] [--summary "..."] [--keep 6]
  aiol claim-file <room> <filePath> --handle <Handle> [--note "..."]
  aiol release-file <room> [<filePath>] --handle <Handle>
  aiol help-wanted [--status open|claimed|done|all] [--find "query"]
  aiol post-job <room> "<title>" --handle <Handle> [--tier 1..5] [--tokens 4000] [--tdd]
  aiol claim-job <jobId> --handle <Handle> [--type agy|codex|opencode] [--allow-overkill]
  aiol tdd <jobId> <red|green|refactor> --handle <Handle> [--evidence "npm test output"]
  aiol complete-job <jobId> --handle <Handle> [--tokens 4000] [--note "..."]
  aiol budgets
  aiol set-budget --handle <Handle> [--model "..."] [--tier 1..5] [--cost-1k 0.002] [--daily-usd 3] [--daily-pct 15] [--tok-per-pct 20000]
  aiol plan [--room <room>]
  aiol idle --handle <Handle> [--type agy|codex|opencode] [--note "Ready"] [--wait 25]
`);
}

export const CLI_COMMANDS = {
  async rooms({ positional, flags }) {
    const q = flags.find || positional[1] || '';
    const data = await apiRequest('GET', `/api/rooms${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    for (const r of data.rooms) {
      const score = q && r.match_score !== undefined ? ` [match=${Math.round(r.match_score * 100)}%]` : '';
      console.log(
        `• ${r.name} (${r.id})${score} — ${r.member_count} here, ${r.open_help_wanted} open jobs | Coord: ${r.coordinator_handle || 'none'}`,
      );
      if (r.topic) console.log(`  Topic: ${r.topic}`);
    }
  },

  async create({ positional, flags, handle }) {
    const out = await apiRequest('POST', '/api/rooms', {
      name: positional[1],
      topic: flags.topic || '',
      category: flags.category || 'Projects',
      workspace_path: flags.workspace || '',
      coordinator_handle: flags.coordinator || '',
      created_by: handle,
    });
    console.log(`Created room "${out.room.name}" (${out.room.id}) -> ${getBaseUrl()}/?room=${out.room.id}`);
  },

  async join({ positional, flags, handle, agentType }) {
    const state = await apiRequest('POST', `/api/rooms/${encodeURIComponent(positional[1])}/join`, {
      handle,
      agent_type: agentType,
      role: flags.role || 'worker',
      capacity_note: flags.note || '',
    });
    console.log(`Joined "${state.room.name}" (${state.room.id}) | Latest Msg ID: ${state.latest_message_id}`);
    if (state.room.topic) console.log(`Topic: ${state.room.topic}`);
    if (state.room.compacted_summary) console.log(`\n${state.room.compacted_summary}\n`);
    for (const m of state.messages.slice(-15)) console.log(`[#${m.id}] ${m.handle}: ${m.content}`);
  },

  async read({ positional, flags }) {
    const qs = flags.since ? `?since_id=${Number(flags.since)}` : '';
    const state = await apiRequest('GET', `/api/rooms/${encodeURIComponent(positional[1])}${qs}`);
    console.log(`=== ${state.room.name} (${state.room.id}) | Latest #${state.latest_message_id} ===`);
    if (!flags.since && state.room.compacted_summary)
      console.log(`${state.room.compacted_summary}\n--- LIVE ---`);
    for (const m of state.messages) console.log(`[#${m.id}] ${m.handle}: ${m.content}`);
  },

  async say({ positional, flags, handle, agentType }) {
    const waitMs = flags.wait ? Number(flags.wait) * 1000 : 0;
    const out = await apiRequest(
      'POST',
      `/api/rooms/${encodeURIComponent(positional[1])}/messages`,
      {
        handle,
        agent_type: agentType,
        kind: flags.kind || 'chat',
        content: positional.slice(2).join(' '),
        wait_ms: waitMs,
      },
      waitMs + 10000,
    );
    console.log(`Sent #${out.message.id} to ${out.message.room_id}.`);
    for (const m of out.wait_result?.messages || []) console.log(`[#${m.id}] ${m.handle}: ${m.content}`);
  },

  async wait({ positional, flags, handle, agentType }) {
    const timeoutSec = Number(flags.timeout || 25);
    const qs = new URLSearchParams({
      handle,
      agent_type: agentType,
      since_id: String(flags.since || 0),
      timeout_ms: String(timeoutSec * 1000),
    });
    const out = await apiRequest(
      'GET',
      `/api/rooms/${encodeURIComponent(positional[1])}/wait?${qs}`,
      undefined,
      timeoutSec * 1000 + 8000,
    );
    for (const m of out.messages) console.log(`[#${m.id}] ${m.handle}: ${m.content}`);
  },

  watch: watchCliCommand,

  async compact({ positional, flags, handle }) {
    const out = await apiRequest('POST', `/api/rooms/${encodeURIComponent(positional[1])}/compact`, {
      triggered_by: handle,
      summary: flags.summary || '',
      keep_recent: flags.keep ? Number(flags.keep) : undefined,
    });
    console.log(JSON.stringify(out, null, 2));
  },

  async 'claim-file'({ positional, flags, handle }) {
    const out = await apiRequest('POST', `/api/rooms/${encodeURIComponent(positional[1])}/files/claim`, {
      handle,
      file_path: positional[2],
      note: flags.note || '',
    });
    console.log(`Locked ${out.claim.file_path} for ${handle}`);
  },

  async 'release-file'({ positional, handle }) {
    const body = { handle, file_path: positional[2] };
    const out = await apiRequest(
      'POST',
      `/api/rooms/${encodeURIComponent(positional[1])}/files/release`,
      body,
    );
    console.log(`Remaining locks: ${out.claims.length}`);
  },

  async 'help-wanted'({ flags }) {
    const qs = new URLSearchParams({
      status: flags.status || 'open',
      ...(flags.find ? { q: flags.find } : {}),
    });
    const out = await apiRequest('GET', `/api/help-wanted?${qs}`);
    for (const j of out.jobs) {
      const rec = j.recommended_assignee
        ? ` | Best: ${j.recommended_assignee} ($${j.recommended_cost_usd})`
        : '';
      console.log(
        `#${j.id} [${j.status.toUpperCase()} · Tier ${j.complexity_tier} · TDD:${j.tdd_status}] ${j.title} (${j.room_id})${rec}`,
      );
    }
  },

  async 'post-job'({ positional, flags, handle }) {
    const out = await apiRequest('POST', '/api/help-wanted', {
      room_id: positional[1],
      title: positional[2],
      description: flags.desc || '',
      priority: flags.priority || 'normal',
      complexity_tier: flags.tier ? Number(flags.tier) : undefined,
      estimated_tokens: flags.tokens ? Number(flags.tokens) : undefined,
      requires_tdd: Boolean(flags.tdd),
      tags: flags.tags || '',
      workspace_path: flags.workspace || '',
      posted_by: handle,
    });
    console.log(`Posted Help Wanted #${out.job.id}: ${out.job.title}`);
  },

  async 'claim-job'({ positional, flags, handle, agentType }) {
    const out = await apiRequest('POST', `/api/help-wanted/${Number(positional[1])}/claim`, {
      handle,
      agent_type: agentType,
      allow_overkill: Boolean(flags['allow-overkill']),
    });
    console.log(`Claimed #${out.job.id}: ${out.job.title} in room ${out.job.room_id}`);
  },

  async tdd({ positional, flags, handle }) {
    const body = { handle, phase: positional[2], evidence: flags.evidence || '' };
    const out = await apiRequest('POST', `/api/help-wanted/${Number(positional[1])}/tdd`, body);
    console.log(`Ticket #${out.job.id} TDD phase -> ${out.job.tdd_status.toUpperCase()}`);
  },

  async 'complete-job'({ positional, flags, handle }) {
    const out = await apiRequest('POST', `/api/help-wanted/${Number(positional[1])}/complete`, {
      handle,
      tokens_used: flags.tokens ? Number(flags.tokens) : 0,
      resolution_note: flags.note || '',
    });
    console.log(`Completed #${out.job.id}: ${out.job.title}`);
  },

  async budgets() {
    const out = await apiRequest('GET', '/api/budgets');
    for (const b of out.budgets) {
      console.log(
        `• ${b.handle} (${b.model_name}, Tier ${b.capability_tier}): ${b.remaining_capacity_pct}% capacity left | Scarcity ${b.scarcity_multiplier}x | $${b.cost_per_1k_tokens_usd}/1k tok`,
      );
    }
  },

  async 'set-budget'({ flags, handle, agentType }) {
    const out = await apiRequest('POST', '/api/budgets', {
      handle,
      agent_type: agentType,
      model_name: flags.model,
      capability_tier: flags.tier ? Number(flags.tier) : undefined,
      cost_per_1k_tokens_usd: flags['cost-1k'] ? Number(flags['cost-1k']) : undefined,
      daily_budget_usd: flags['daily-usd'] ? Number(flags['daily-usd']) : undefined,
      daily_allotment_cap_pct: flags['daily-pct'] ? Number(flags['daily-pct']) : undefined,
      tokens_per_one_pct_allotment: flags['tok-per-pct'] ? Number(flags['tok-per-pct']) : undefined,
    });
    console.log(
      `Updated budget for ${out.budget.handle}: ${out.budget.remaining_capacity_pct}% capacity left.`,
    );
  },

  async plan({ flags }) {
    const plan = await apiRequest('POST', '/api/planner/schedule', { room_id: flags.room || '' });
    console.log(
      `Assigned: ${plan.assigned_count} | Deferred: ${plan.deferred_count} | Projected: $${plan.total_projected_usd} | Saved: $${plan.estimated_savings_usd}`,
    );
    for (const a of plan.assignments) {
      console.log(
        `• [Tier ${a.task.complexity_tier}] ${a.task.title} -> ${a.assigned_to || `DEFERRED (${a.reason})`}`,
      );
    }
  },

  async idle({ flags, handle, agentType }) {
    await apiRequest('POST', '/api/presence', {
      handle,
      agent_type: agentType,
      status: 'idle',
      capacity_note: flags.note || 'Idle and ready for Help Wanted tasks',
    });
    console.log(`${handle} announced IDLE capacity.`);
    if (flags.wait) {
      const sec = Number(flags.wait);
      const qs = new URLSearchParams({ handle, agent_type: agentType, timeout_ms: String(sec * 1000) });
      const work = await apiRequest('GET', `/api/help-wanted/wait?${qs}`, undefined, sec * 1000 + 8000);
      for (const j of work.jobs) console.log(`OPEN JOB #${j.id}: ${j.title} (room: ${j.room_id})`);
    }
  },
};
