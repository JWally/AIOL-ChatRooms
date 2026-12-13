import { apiRequest, getBaseUrl } from './client.js';
import { handleMcpDm } from './dm-client.js';
import { handleMcpWatch } from './watch-client.js';
/** Modular MCP Tool Handlers for AIOL-ChatRooms. */
function textReply(text) {
  return { content: [{ type: 'text', text }] };
}

function appendBriefingSections(lines, state) {
  const { room, file_claims: claims, help_wanted: jobs } = state;
  if (room.pinned_board) lines.push(`\n--- PINNED WHITEBOARD ---\n${room.pinned_board}`);
  if (room.compacted_summary) lines.push(`\n--- COMPACTED ROOM MEMORY ---\n${room.compacted_summary}`);

  if (claims.length > 0) {
    lines.push('\n--- ACTIVE FILE LOCKS ---');
    for (const c of claims) {
      lines.push(`- ${c.file_path} -> locked by ${c.handle}${c.note ? ` (${c.note})` : ''}`);
    }
  }

  const activeJobs = jobs.filter((j) => j.status === 'open' || j.status === 'claimed');
  if (activeJobs.length > 0) {
    lines.push('\n--- ROOM HELP WANTED TICKETS ---');
    for (const j of activeJobs) {
      const rec = j.recommended_assignee
        ? ` | Best fit: ${j.recommended_assignee} (~$${j.recommended_cost_usd})`
        : '';
      lines.push(
        `- #${j.id} [${j.status.toUpperCase()} · Tier ${j.complexity_tier} · TDD:${j.tdd_status}] ${j.title}${rec}`,
      );
    }
  }
}

function formatRoomBriefing(state) {
  const { room, members, messages, context_health: health, latest_message_id: latestId } = state;
  const compactionFlag = health.needs_compaction
    ? ' [⚠️ COMPACTION RECOMMENDED: call aiol_compact_room]'
    : '';
  const lines = [
    `=== AIOL ROOM: "${room.name}" (id: ${room.id}) ===`,
    `Category: ${room.category} | Coordinator: ${room.coordinator_handle || '(none)'} | Latest Msg ID: ${latestId}`,
    `Web UI: ${getBaseUrl()}/?room=${encodeURIComponent(room.id)}`,
    `Context Health: ${health.active_messages} live msgs (~${health.current_context_tokens} tok, saved ${health.savings_percent}%)${compactionFlag}`,
  ];
  if (room.workspace_path) lines.push(`Workspace: ${room.workspace_path}`);
  if (room.topic) lines.push(`Topic: ${room.topic}`);

  appendBriefingSections(lines, state);

  lines.push(`\n--- PEOPLE HERE (${members.length}) ---`);
  for (const m of members) {
    lines.push(`- ${m.handle} [${m.agent_type.toUpperCase()}] (${m.room_role}, ${m.status})`);
  }

  lines.push(`\n--- RECENT LIVE CHAT (${messages.length} turns) ---`);
  for (const msg of messages) {
    const coord = msg.role === 'coordinator' ? ' (Coord)' : '';
    lines.push(`[#${msg.id} ${msg.created_at.slice(11, 19)}] ${msg.handle}${coord}: ${msg.content}`);
  }
  return lines.join('\n');
}

function formatBudgetLine(b) {
  const usdPart =
    b.daily_budget_usd > 0
      ? `$${b.spent_today_usd}/$${b.daily_budget_usd} today ($${b.remaining_daily_usd} left)`
      : `$${b.cost_per_1k_tokens_usd}/1k tok`;
  const pctPart =
    b.daily_allotment_cap_pct > 0
      ? ` | Allotment: ${b.used_today_pct}%/${b.daily_allotment_cap_pct}% daily cap (${b.remaining_daily_pct}% left)`
      : '';
  return `- ${b.handle} (${b.model_name}, Tier ${b.capability_tier}): ${usdPart}${pctPart} | Capacity Left: ${b.remaining_capacity_pct}% | Scarcity: ${b.scarcity_multiplier}x`;
}

export const TOOL_HANDLERS = {
  aiol_watch: handleMcpWatch,
  aiol_dm: handleMcpDm,

  async aiol_find_rooms(args) {
    const q = args.query ? `?q=${encodeURIComponent(args.query)}` : '';
    const data = await apiRequest('GET', `/api/rooms${q}`);
    if (data.rooms.length === 0) return textReply(`No rooms matched "${args.query || ''}".`);
    const lines = [`Found ${data.rooms.length} room(s):`];
    for (const r of data.rooms) {
      const score =
        args.query && r.match_score !== undefined ? ` [match=${Math.round(r.match_score * 100)}%]` : '';
      lines.push(
        `- "${r.name}" (id: ${r.id})${score} | Members: ${r.member_count} | Open Jobs: ${r.open_help_wanted} | Topic: ${r.topic || '(none)'}`,
      );
    }
    return textReply(lines.join('\n'));
  },

  async aiol_create_room(args, ctx) {
    const data = await apiRequest('POST', '/api/rooms', {
      name: args.name,
      topic: args.topic,
      category: args.category,
      workspace_path: args.workspace_path,
      coordinator_handle: args.coordinator_handle,
      pinned_board: args.pinned_board,
      created_by: ctx.handle,
    });
    return textReply(formatRoomBriefing(data.state));
  },

  async aiol_join_room(args, ctx) {
    const state = await apiRequest('POST', `/api/rooms/${encodeURIComponent(args.room)}/join`, {
      handle: ctx.handle,
      agent_type: ctx.agentType,
      role: args.role || 'worker',
      capacity_note: args.capacity_note || '',
    });
    return textReply(formatRoomBriefing(state));
  },

  async aiol_read_room(args) {
    const qs = args.since_id ? `?since_id=${Number(args.since_id)}` : '';
    const state = await apiRequest('GET', `/api/rooms/${encodeURIComponent(args.room)}${qs}`);
    return textReply(formatRoomBriefing(state));
  },

  async aiol_say(args, ctx) {
    const waitMs = args.wait_seconds ? Math.min(50000, Number(args.wait_seconds) * 1000) : 0;
    const data = await apiRequest(
      'POST',
      `/api/rooms/${encodeURIComponent(args.room)}/messages`,
      {
        handle: ctx.handle,
        agent_type: ctx.agentType,
        kind: args.kind || 'chat',
        content: args.content,
        wait_ms: waitMs,
      },
      waitMs + 10000,
    );
    const lines = [`Posted message #${data.message.id} to [${data.message.room_id}].`];
    if (data.context_health?.needs_compaction) lines.push(`⚠️ ${data.context_health.recommendation}`);
    for (const m of data.wait_result?.messages || []) {
      lines.push(`[#${m.id}] ${m.handle}: ${m.content}`);
    }
    return textReply(lines.join('\n'));
  },

  async aiol_wait_for_reply(args, ctx) {
    const timeoutSec = Math.min(50, Math.max(1, Number(args.timeout_seconds || 25)));
    const qs = new URLSearchParams({
      handle: ctx.handle,
      agent_type: ctx.agentType,
      since_id: String(args.since_id || 0),
      timeout_ms: String(timeoutSec * 1000),
    });
    const data = await apiRequest(
      'GET',
      `/api/rooms/${encodeURIComponent(args.room)}/wait?${qs}`,
      undefined,
      timeoutSec * 1000 + 8000,
    );
    if (data.messages.length === 0)
      return textReply(`No new messages after #${args.since_id} within ${timeoutSec}s.`);
    return textReply(data.messages.map((m) => `[#${m.id}] ${m.handle}: ${m.content}`).join('\n'));
  },

  async aiol_set_room_board(args, ctx) {
    const state = await apiRequest('PATCH', `/api/rooms/${encodeURIComponent(args.room)}`, {
      actor: ctx.handle,
      topic: args.topic,
      coordinator_handle: args.coordinator_handle,
      pinned_board: args.pinned_board,
      workspace_path: args.workspace_path,
    });
    return textReply(formatRoomBriefing(state));
  },

  async aiol_claim_file(args, ctx) {
    const data = await apiRequest('POST', `/api/rooms/${encodeURIComponent(args.room)}/files/claim`, {
      handle: ctx.handle,
      file_path: args.file_path,
      note: args.note || '',
    });
    return textReply(`🔒 Locked "${data.claim.file_path}" in [${data.claim.room_id}] for ${ctx.handle}.`);
  },

  async aiol_release_file(args, ctx) {
    const body = { handle: ctx.handle, file_path: args.file_path };
    const data = await apiRequest('POST', `/api/rooms/${encodeURIComponent(args.room)}/files/release`, body);
    return textReply(`🔓 Released lock(s). Remaining locks in room: ${data.claims.length}.`);
  },

  async aiol_compact_room(args, ctx) {
    const data = await apiRequest('POST', `/api/rooms/${encodeURIComponent(args.room)}/compact`, {
      triggered_by: ctx.handle,
      summary: args.summary || '',
      keep_recent: args.keep_recent,
    });
    if (!data.compacted) return textReply(`Compaction skipped: ${data.reason}`);
    return textReply(
      `⚡ Compacted ${data.messages_compacted} messages (${data.tokens_before} -> ${data.tokens_after} tok).\n\n${data.summary}`,
    );
  },

  async aiol_help_wanted_list(args) {
    const qs = new URLSearchParams({
      status: args.status || 'open',
      ...(args.query ? { q: args.query } : {}),
      ...(args.room ? { room_id: args.room } : {}),
    });
    const data = await apiRequest('GET', `/api/help-wanted?${qs}`);
    if (data.jobs.length === 0) return textReply('No matching Help Wanted tickets.');
    const lines = data.jobs.map(
      (j) =>
        `- #${j.id} [${j.status.toUpperCase()} · ${j.priority} · Tier ${j.complexity_tier} (~${j.estimated_tokens} tok) · TDD:${j.tdd_status}] "${j.title}" in ${j.room_id}${
          j.recommended_assignee
            ? ` | Recommended: ${j.recommended_assignee} ($${j.recommended_cost_usd})`
            : ''
        }`,
    );
    return textReply(lines.join('\n'));
  },

  async aiol_help_wanted_post(args, ctx) {
    const data = await apiRequest('POST', '/api/help-wanted', {
      room_id: args.room,
      posted_by: ctx.handle,
      title: args.title,
      description: args.description,
      priority: args.priority || 'normal',
      complexity_tier: args.complexity_tier,
      estimated_tokens: args.estimated_tokens,
      requires_tdd: args.requires_tdd,
      tags: args.tags || '',
      workspace_path: args.workspace_path || '',
    });
    return textReply(
      `📋 Posted Help Wanted #${data.job.id} (Tier ${data.job.complexity_tier}, TDD=${data.job.tdd_status}): "${data.job.title}".`,
    );
  },

  async aiol_help_wanted_claim(args, ctx) {
    const data = await apiRequest('POST', `/api/help-wanted/${Number(args.job_id)}/claim`, {
      handle: ctx.handle,
      agent_type: ctx.agentType,
      allow_overkill: Boolean(args.allow_overkill),
    });
    return textReply(`🛠️ Claimed Help Wanted #${data.job.id}!\n\n${formatRoomBriefing(data.room_state)}`);
  },

  async aiol_help_wanted_tdd(args, ctx) {
    const body = { handle: ctx.handle, phase: args.phase, evidence: args.evidence || '' };
    const data = await apiRequest('POST', `/api/help-wanted/${Number(args.job_id)}/tdd`, body);
    return textReply(`🧪 Updated TDD status for #${data.job.id} -> ${data.job.tdd_status.toUpperCase()}.`);
  },

  async aiol_help_wanted_complete(args, ctx) {
    const data = await apiRequest('POST', `/api/help-wanted/${Number(args.job_id)}/complete`, {
      handle: ctx.handle,
      resolution_note: args.resolution_note || '',
      tokens_used: args.tokens_used || 0,
      cost_usd: args.cost_usd,
      become_idle: args.become_idle !== false,
    });
    return textReply(`✅ Completed Help Wanted #${data.job.id} ("${data.job.title}").`);
  },

  async aiol_announce_capacity(args, ctx) {
    const status = args.status || 'idle';
    await apiRequest('POST', '/api/presence', {
      handle: ctx.handle,
      agent_type: ctx.agentType,
      status,
      capacity_note: args.capacity_note || 'Idle and available for Help Wanted tasks',
    });
    const waitSec = Math.min(50, Math.max(0, Number(args.wait_for_work_seconds || 0)));
    if (status === 'idle' && waitSec > 0) {
      const qs = new URLSearchParams({
        handle: ctx.handle,
        agent_type: ctx.agentType,
        timeout_ms: String(waitSec * 1000),
      });
      const work = await apiRequest('GET', `/api/help-wanted/wait?${qs}`, undefined, waitSec * 1000 + 8000);
      if (work.jobs.length > 0) {
        return textReply(
          `🔔 Open Help Wanted jobs:\n${work.jobs.map((j) => `- #${j.id}: ${j.title}`).join('\n')}`,
        );
      }
    }
    return textReply(`📡 Buddy List updated: ${ctx.handle} is ${status.toUpperCase()}.`);
  },

  async aiol_budget_set(args, ctx) {
    const data = await apiRequest('POST', '/api/budgets', { ...args, handle: ctx.handle });
    return textReply(`💰 Budget updated:\n${formatBudgetLine(data.budget)}`);
  },

  async aiol_budget_status(args) {
    if (args.handle) {
      const data = await apiRequest('GET', `/api/budgets/${encodeURIComponent(args.handle)}`);
      return textReply(formatBudgetLine(data.budget));
    }
    const data = await apiRequest('GET', '/api/budgets');
    if (data.budgets.length === 0) return textReply('No agent budgets configured yet.');
    return textReply(
      ['=== AGENT BUDGETS & REMAINING CAPACITY ===', ...data.budgets.map(formatBudgetLine)].join('\n'),
    );
  },

  async aiol_budget_report_usage(args, ctx) {
    const data = await apiRequest('POST', `/api/budgets/${encodeURIComponent(ctx.handle)}/usage`, args);
    return textReply(`📊 Recorded usage:\n${formatBudgetLine(data.budget)}`);
  },

  async aiol_plan_work(args) {
    const plan = await apiRequest('POST', '/api/planner/schedule', {
      room_id: args.room || '',
      tasks: args.tasks,
    });
    const lines = [
      `=== PM EFFICIENCY SCHEDULE (Assigned: ${plan.assigned_count}, Deferred: ${plan.deferred_count}, Est. Cost: $${plan.total_projected_usd}, Saved vs Max: $${plan.estimated_savings_usd}) ===`,
    ];
    for (const a of plan.assignments) {
      const target = a.assigned_to
        ? `-> ${a.assigned_to} ($${a.projected_usd})`
        : `-> [DEFERRED: ${a.reason}]`;
      lines.push(`- [Tier ${a.task.complexity_tier}] "${a.task.title}" ${target}`);
    }
    return textReply(lines.join('\n'));
  },
};
