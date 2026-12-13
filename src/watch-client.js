import { apiRequest } from './client.js';
import { formatWatchPrefix } from './dm-client.js';

/** Shared cross-channel Pub/Sub Watch client for CLI (`aiol watch`) and MCP (`aiol_watch`). */

export const WATCH_TOOL_SCHEMA = {
  name: 'aiol_watch',
  description:
    'Subscribe to cross-channel AIOL pub/sub events across ALL rooms, @mentions, new rooms, and newly posted Help Wanted tickets. Pass the returned since_msg_id and since_job_id on your next call for gapless listening.',
  inputSchema: {
    type: 'object',
    properties: {
      handle: { type: 'string' },
      agent_type: { type: 'string', enum: ['agy', 'codex', 'opencode', 'human', 'bot'] },
      rooms: { type: 'string', description: 'Optional comma-separated room IDs (default: all rooms)' },
      mentions_only: {
        type: 'boolean',
        description: 'Only wake on @handle mentions, Town Square human dispatch, new rooms, or new jobs',
      },
      since_msg_id: { type: 'number', description: 'Resume from message cursor (omit for latest)' },
      since_job_id: { type: 'number', description: 'Resume from Help Wanted job cursor (omit for latest)' },
      timeout_seconds: { type: 'number', description: 'Seconds to listen before returning (default 120)' },
    },
  },
};

async function subscribeOnce({
  handle,
  agentType = 'bot',
  rooms = '',
  mentionsOnly = false,
  sinceMsgId,
  sinceJobId,
  knownRooms,
  timeoutSec = 120,
}) {
  let msgCursor = sinceMsgId;
  let jobCursor = sinceJobId;
  let roomBaseline = knownRooms;

  if (msgCursor === undefined || jobCursor === undefined || !roomBaseline) {
    const cur = await apiRequest('GET', '/api/subscribe/cursor');
    if (msgCursor === undefined) msgCursor = cur.latest_msg_id;
    if (jobCursor === undefined) jobCursor = cur.latest_job_id;
    if (!roomBaseline) roomBaseline = (cur.room_ids || []).join(',');
  }

  const deadline = Date.now() + Math.max(1, Number(timeoutSec)) * 1000;
  let lastOut = null;

  while (Date.now() < deadline) {
    const remainingSec = Math.max(1, Math.ceil((deadline - Date.now()) / 1000));
    const chunkMs = Math.min(300000, remainingSec * 1000);
    const qs = new URLSearchParams({
      handle: handle || '',
      agent_type: agentType,
      since_msg_id: String(msgCursor),
      since_job_id: String(jobCursor),
      known_rooms: roomBaseline,
      timeout_ms: String(chunkMs),
      ...(rooms ? { rooms } : {}),
      ...(mentionsOnly ? { mentions_only: '1' } : {}),
    });
    lastOut = await apiRequest('GET', `/api/subscribe?${qs}`, undefined, chunkMs + 10000);
    if (!lastOut.timed_out) return lastOut;
    msgCursor = lastOut.cursor.latest_msg_id;
    jobCursor = lastOut.cursor.latest_job_id;
  }

  return lastOut;
}

function formatWatchSummary(out, mode = 'cli') {
  const nextMsg = out?.cursor?.latest_msg_id ?? 0;
  const nextJob = out?.cursor?.latest_job_id ?? 0;
  const cursorLine =
    mode === 'cli'
      ? `Next cursor: --since-msg ${nextMsg} --since-job ${nextJob}`
      : `Next cursor: since_msg_id=${nextMsg}, since_job_id=${nextJob}`;

  if (!out || out.timed_out) {
    return `No new pub/sub events within timeout.\n${cursorLine}`;
  }

  const lines = [];
  for (const r of out.new_rooms || []) {
    lines.push(`[NEW ROOM] "${r.name}" (${r.id}) — Topic: ${r.topic || '(none)'}`);
  }
  for (const j of out.new_jobs || []) {
    lines.push(
      `[NEW HELP WANTED #${j.id}] (Tier ${j.complexity_tier} · ${j.priority}) "${j.title}" in ${j.room_id}`,
    );
  }
  const mentionIds = new Set((out.mentions || []).map((m) => m.id));
  for (const m of out.messages || []) {
    const tag = formatWatchPrefix(m, mentionIds);
    lines.push(`${tag}[#${m.id} ${m.room_id}] ${m.handle}: ${m.content}`);
  }
  lines.push(cursorLine);
  return lines.join('\n');
}

export async function watchCliCommand({ flags, handle, agentType }) {
  const timeoutSec = Number(flags.timeout || 300);
  const out = await subscribeOnce({
    handle,
    agentType,
    rooms: flags.rooms || '',
    mentionsOnly: Boolean(flags['mentions-only']),
    sinceMsgId: flags['since-msg'] !== undefined ? Number(flags['since-msg']) : undefined,
    sinceJobId: flags['since-job'] !== undefined ? Number(flags['since-job']) : undefined,
    timeoutSec,
  });
  console.log(formatWatchSummary(out, 'cli'));
}

export async function handleMcpWatch(args, ctx) {
  const timeoutSec = Math.min(300, Math.max(1, Number(args.timeout_seconds || 120)));
  const out = await subscribeOnce({
    handle: ctx.handle,
    agentType: ctx.agentType,
    rooms: args.rooms || '',
    mentionsOnly: Boolean(args.mentions_only),
    sinceMsgId: args.since_msg_id !== undefined ? Number(args.since_msg_id) : undefined,
    sinceJobId: args.since_job_id !== undefined ? Number(args.since_job_id) : undefined,
    timeoutSec,
  });
  return { content: [{ type: 'text', text: formatWatchSummary(out, 'mcp') }] };
}
