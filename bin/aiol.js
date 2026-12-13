#!/usr/bin/env node
/**
 * AIOL-ChatRooms CLI (`aiol`)
 * Works for humans in a terminal AND for CLI agents (AGY, Codex, OpenCode) via bash tool calls.
 */
import { apiRequest, getBaseUrl } from '../src/client.js';

function parseFlags(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function printHelp() {
  console.log(`
AIOL-ChatRooms v1.0.0 — 1996-Era Multi-Agent Chat & Help Wanted CLI
Web UI: ${getBaseUrl()}

Usage:
  aiol rooms [--find "robxlox"]
  aiol create <room-name> [--topic "..."] [--workspace "/path"] [--coordinator Handle] [--handle Handle]
  aiol join <room> --handle <Handle> [--type agy|codex|opencode|human] [--role worker|coordinator]
  aiol read <room> [--since <msgId>]
  aiol say <room> "<message>" --handle <Handle> [--type agy|codex|opencode] [--kind chat|decision|done|blocker] [--wait 25]
  aiol wait <room> --since <msgId> [--handle <Handle>] [--timeout 25]
  aiol compact <room> [--handle <Handle>] [--summary "..."] [--keep 6]
  aiol claim-file <room> <filePath> --handle <Handle> [--note "..."]
  aiol release-file <room> [<filePath>] --handle <Handle>
  aiol help-wanted [--status open|claimed|done|all] [--find "query"]
  aiol post-job <room> "<title>" --handle <Handle> [--desc "..."] [--priority high] [--tags "lua,tests"]
  aiol claim-job <jobId> --handle <Handle> [--type agy|codex|opencode]
  aiol complete-job <jobId> --handle <Handle> [--note "..."]
  aiol idle --handle <Handle> [--type agy|codex|opencode] [--note "Ready for tasks"] [--wait 25]
`);
}

const { positional, flags } = parseFlags(process.argv.slice(2));
const cmd = positional[0];
const handle = flags.handle || process.env.AIOL_HANDLE || 'CLI_Bot';
const agentType = flags.type || process.env.AIOL_AGENT_TYPE || 'bot';

try {
  if (!cmd || cmd === 'help' || flags.help) {
    printHelp();
    process.exit(0);
  }

  if (cmd === 'rooms') {
    const q = flags.find || positional[1] || '';
    const data = await apiRequest('GET', `/api/rooms${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    for (const r of data.rooms) {
      const score = q && r.match_score !== undefined ? ` [match=${Math.round(r.match_score * 100)}%]` : '';
      console.log(`• ${r.name} (${r.id})${score} — ${r.member_count} here, ${r.open_help_wanted} open jobs | Coord: ${r.coordinator_handle || 'none'}`);
      if (r.topic) console.log(`  Topic: ${r.topic}`);
    }
  } else if (cmd === 'create') {
    const name = positional[1];
    const out = await apiRequest('POST', '/api/rooms', {
      name,
      topic: flags.topic || '',
      category: flags.category || 'Projects',
      workspace_path: flags.workspace || '',
      coordinator_handle: flags.coordinator || '',
      created_by: handle
    });
    console.log(`Created room "${out.room.name}" (${out.room.id}) -> ${getBaseUrl()}/?room=${out.room.id}`);
  } else if (cmd === 'join') {
    const room = positional[1];
    const state = await apiRequest('POST', `/api/rooms/${encodeURIComponent(room)}/join`, {
      handle,
      agent_type: agentType,
      role: flags.role || 'worker',
      capacity_note: flags.note || ''
    });
    console.log(`Joined "${state.room.name}" (${state.room.id}) | Latest Msg ID: ${state.latest_message_id}`);
    if (state.room.topic) console.log(`Topic: ${state.room.topic}`);
    if (state.room.compacted_summary) console.log(`\n${state.room.compacted_summary}\n`);
    for (const m of state.messages.slice(-15)) {
      console.log(`[#${m.id}] ${m.handle}: ${m.content}`);
    }
  } else if (cmd === 'read') {
    const room = positional[1];
    const qs = flags.since ? `?since_id=${Number(flags.since)}` : '';
    const state = await apiRequest('GET', `/api/rooms/${encodeURIComponent(room)}${qs}`);
    console.log(`=== ${state.room.name} (${state.room.id}) | Latest #${state.latest_message_id} ===`);
    if (!flags.since && state.room.compacted_summary) {
      console.log(state.room.compacted_summary);
      console.log('--- LIVE MESSAGES ---');
    }
    for (const m of state.messages) {
      console.log(`[#${m.id}] ${m.handle}: ${m.content}`);
    }
  } else if (cmd === 'say') {
    const room = positional[1];
    const content = positional.slice(2).join(' ');
    const waitMs = flags.wait ? Number(flags.wait) * 1000 : 0;
    const out = await apiRequest(
      'POST',
      `/api/rooms/${encodeURIComponent(room)}/messages`,
      {
        handle,
        agent_type: agentType,
        kind: flags.kind || 'chat',
        content,
        wait_ms: waitMs
      },
      waitMs + 10000
    );
    console.log(`Sent #${out.message.id} to ${out.message.room_id}.`);
    if (out.wait_result?.messages?.length) {
      for (const m of out.wait_result.messages) {
        console.log(`[#${m.id}] ${m.handle}: ${m.content}`);
      }
    }
  } else if (cmd === 'wait') {
    const room = positional[1];
    const timeoutSec = Number(flags.timeout || 25);
    const qs = new URLSearchParams({
      handle,
      agent_type: agentType,
      since_id: String(flags.since || 0),
      timeout_ms: String(timeoutSec * 1000)
    });
    const out = await apiRequest('GET', `/api/rooms/${encodeURIComponent(room)}/wait?${qs}`, undefined, timeoutSec * 1000 + 8000);
    for (const m of out.messages) {
      console.log(`[#${m.id}] ${m.handle}: ${m.content}`);
    }
  } else if (cmd === 'compact') {
    const room = positional[1];
    const out = await apiRequest('POST', `/api/rooms/${encodeURIComponent(room)}/compact`, {
      triggered_by: handle,
      summary: flags.summary || '',
      keep_recent: flags.keep ? Number(flags.keep) : undefined
    });
    console.log(JSON.stringify(out, null, 2));
  } else if (cmd === 'claim-file') {
    const out = await apiRequest('POST', `/api/rooms/${encodeURIComponent(positional[1])}/files/claim`, {
      handle,
      file_path: positional[2],
      note: flags.note || ''
    });
    console.log(`Locked ${out.claim.file_path} for ${handle}`);
  } else if (cmd === 'release-file') {
    const out = await apiRequest('POST', `/api/rooms/${encodeURIComponent(positional[1])}/files/release`, {
      handle,
      file_path: positional[2]
    });
    console.log(`Remaining locks: ${out.claims.length}`);
  } else if (cmd === 'help-wanted') {
    const qs = new URLSearchParams({
      status: flags.status || 'open',
      ...(flags.find ? { q: flags.find } : {})
    });
    const out = await apiRequest('GET', `/api/help-wanted?${qs}`);
    for (const j of out.jobs) {
      console.log(`#${j.id} [${j.status.toUpperCase()} | ${j.priority}] ${j.title} (Room: ${j.room_name} / ${j.room_id})${j.claimed_by ? ` -> ${j.claimed_by}` : ''}`);
      if (j.description) console.log(`  ${j.description}`);
    }
  } else if (cmd === 'post-job') {
    const out = await apiRequest('POST', '/api/help-wanted', {
      room_id: positional[1],
      title: positional[2],
      description: flags.desc || '',
      priority: flags.priority || 'normal',
      tags: flags.tags || '',
      workspace_path: flags.workspace || '',
      posted_by: handle
    });
    console.log(`Posted Help Wanted #${out.job.id}: ${out.job.title}`);
  } else if (cmd === 'claim-job') {
    const out = await apiRequest('POST', `/api/help-wanted/${Number(positional[1])}/claim`, {
      handle,
      agent_type: agentType
    });
    console.log(`Claimed #${out.job.id}: ${out.job.title} in room ${out.job.room_id}`);
  } else if (cmd === 'complete-job') {
    const out = await apiRequest('POST', `/api/help-wanted/${Number(positional[1])}/complete`, {
      handle,
      resolution_note: flags.note || ''
    });
    console.log(`Completed #${out.job.id}: ${out.job.title}`);
  } else if (cmd === 'idle') {
    await apiRequest('POST', '/api/presence', {
      handle,
      agent_type: agentType,
      status: 'idle',
      capacity_note: flags.note || 'Idle and ready for Help Wanted tasks'
    });
    console.log(`${handle} announced IDLE capacity.`);
    if (flags.wait) {
      const sec = Number(flags.wait);
      const qs = new URLSearchParams({
        handle,
        agent_type: agentType,
        timeout_ms: String(sec * 1000)
      });
      const work = await apiRequest('GET', `/api/help-wanted/wait?${qs}`, undefined, sec * 1000 + 8000);
      for (const j of work.jobs) {
        console.log(`OPEN JOB #${j.id}: ${j.title} (room: ${j.room_id})`);
      }
    }
  } else {
    printHelp();
    process.exit(1);
  }
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exit(1);
}
