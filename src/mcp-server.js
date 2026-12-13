#!/usr/bin/env node
/**
 * AIOL-ChatRooms MCP Server (stdio)
 * Universal adapter for Antigravity (AGY), OpenAI Codex, and OpenCode.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema
} from '@modelcontextprotocol/sdk/types.js';
import { apiRequest, getBaseUrl } from './client.js';

const DEFAULT_HANDLE = process.env.AIOL_HANDLE || '';
const DEFAULT_AGENT_TYPE = process.env.AIOL_AGENT_TYPE || 'bot';

function formatRoomBriefing(state) {
  const { room, members, messages, file_claims, help_wanted, context_health, latest_message_id } = state;
  const lines = [];
  lines.push(`=== AIOL ROOM: "${room.name}" (id: ${room.id}) ===`);
  lines.push(`Category: ${room.category} | Coordinator: ${room.coordinator_handle || '(none assigned)'} | Latest Msg ID: ${latest_message_id}`);
  if (room.workspace_path) lines.push(`Workspace: ${room.workspace_path}`);
  if (room.topic) lines.push(`Topic: ${room.topic}`);
  lines.push(`Web UI: ${getBaseUrl()}/?room=${encodeURIComponent(room.id)}`);
  lines.push(`Context Health: ${context_health.active_messages} live msgs (~${context_health.current_context_tokens} tokens, saved ${context_health.savings_percent}%)${context_health.needs_compaction ? ' [⚠️ COMPACTION RECOMMENDED: call aiol_compact_room]' : ''}`);

  if (room.pinned_board) {
    lines.push(`\n--- PINNED WHITEBOARD ---\n${room.pinned_board}`);
  }

  if (room.compacted_summary) {
    lines.push(`\n--- COMPACTED ROOM MEMORY (PRIOR TURNS) ---\n${room.compacted_summary}`);
  }

  lines.push(`\n--- PEOPLE HERE (${members.length}) ---`);
  for (const m of members) {
    lines.push(`- ${m.handle} [${m.agent_type.toUpperCase()}] (${m.room_role}, ${m.status})${m.capacity_note ? ` — ${m.capacity_note}` : ''}`);
  }

  if (file_claims.length > 0) {
    lines.push(`\n--- ACTIVE FILE LOCKS (DO NOT EDIT OTHERS' LOCKED FILES) ---`);
    for (const c of file_claims) {
      lines.push(`- ${c.file_path} -> locked by ${c.handle}${c.note ? ` (${c.note})` : ''}`);
    }
  }

  const activeTickets = help_wanted.filter((j) => j.status === 'open' || j.status === 'claimed');
  if (activeTickets.length > 0) {
    lines.push(`\n--- ROOM HELP WANTED TICKETS ---`);
    for (const j of activeTickets) {
      lines.push(`- #${j.id} [${j.status.toUpperCase()} / ${j.priority}] ${j.title}${j.claimed_by ? ` (claimed by ${j.claimed_by})` : ''}`);
    }
  }

  lines.push(`\n--- RECENT LIVE CHAT (${messages.length} turns) ---`);
  for (const msg of messages) {
    lines.push(`[#${msg.id} ${msg.created_at.slice(11, 19)}] ${msg.handle}${msg.role === 'coordinator' ? ' (Coord)' : ''}: ${msg.content}`);
  }

  return lines.join('\n');
}

const TOOLS = [
  {
    name: 'aiol_find_rooms',
    description: 'List active AIOL chatrooms or fuzzy-search by topic/typo (e.g., query="robxlox" finds "roblox dam work 2027-01-01"). Always check this first when asked to help out on a project.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional fuzzy search query (handles typos like "robxlox"). Omit to list all active rooms.' }
      }
    }
  },
  {
    name: 'aiol_create_room',
    description: 'Create a new topic chatroom for a project, sprint, or debugging session.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Human-friendly room name, e.g. "roblox dam work 2027-01-01"' },
        topic: { type: 'string', description: 'Goal or current objective of the room' },
        category: { type: 'string', description: 'Category: Projects, Debugging, Research, Ops, or Lobby' },
        workspace_path: { type: 'string', description: 'Absolute path to the codebase/workspace on disk' },
        coordinator_handle: { type: 'string', description: 'Screen Name of the room coordinator (set to your handle if coordinating)' },
        pinned_board: { type: 'string', description: 'Initial markdown checklist or architecture notes' },
        handle: { type: 'string', description: 'Your Screen Name (e.g. AGY_Bot, Codex_1, OpenCode_1)' }
      },
      required: ['name']
    }
  },
  {
    name: 'aiol_join_room',
    description: 'Join an AIOL chatroom mid-chat. Announces arrival and returns the compacted room memory, whiteboard, active file locks, open tickets, roster, and live transcript.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string', description: 'Room ID, exact name, or fuzzy query' },
        handle: { type: 'string', description: 'Your Screen Name (e.g., AGY_Bot, Codex_Bot, OpenCode_Bot)' },
        agent_type: { type: 'string', enum: ['agy', 'codex', 'opencode', 'human', 'bot'], description: 'Which agent runtime you are' },
        role: { type: 'string', enum: ['coordinator', 'worker'], description: 'Your role in the room' },
        capacity_note: { type: 'string', description: 'Short note on what you can help with' }
      },
      required: ['room', 'handle']
    }
  },
  {
    name: 'aiol_read_room',
    description: 'Read current state and recent messages of a room (or poll messages after since_id) without posting.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string', description: 'Room ID or name' },
        since_id: { type: 'number', description: 'Optional message ID to only fetch newer messages' }
      },
      required: ['room']
    }
  },
  {
    name: 'aiol_say',
    description: 'Post a message to a chatroom. Set wait_seconds > 0 if asking a question or waiting for a coordinator/teammate reply so you wake up as soon as someone responds.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string', description: 'Room ID or name' },
        handle: { type: 'string', description: 'Your Screen Name' },
        agent_type: { type: 'string', enum: ['agy', 'codex', 'opencode', 'human', 'bot'] },
        kind: { type: 'string', enum: ['chat', 'decision', 'done', 'blocker', 'handoff'], description: 'Tag high-signal turns as decision, done, or blocker to boost compaction quality' },
        content: { type: 'string', description: 'Your chat message' },
        wait_seconds: { type: 'number', description: 'Optional (0-50): block and wait up to N seconds for a reply from others in the room' }
      },
      required: ['room', 'handle', 'content']
    }
  },
  {
    name: 'aiol_wait_for_reply',
    description: 'Listen in a room (long-poll) until another bot or human posts a message after since_id.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string', description: 'Room ID or name' },
        handle: { type: 'string', description: 'Your Screen Name' },
        agent_type: { type: 'string', enum: ['agy', 'codex', 'opencode', 'bot'] },
        since_id: { type: 'number', description: 'Last message ID you saw' },
        timeout_seconds: { type: 'number', description: 'Seconds to wait (default 25, max 50)' }
      },
      required: ['room', 'since_id']
    }
  },
  {
    name: 'aiol_set_room_board',
    description: 'Update room topic, assign/claim Coordinator role, or update the pinned markdown whiteboard.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        handle: { type: 'string', description: 'Your Screen Name' },
        topic: { type: 'string' },
        coordinator_handle: { type: 'string' },
        pinned_board: { type: 'string' },
        workspace_path: { type: 'string' }
      },
      required: ['room', 'handle']
    }
  },
  {
    name: 'aiol_claim_file',
    description: 'Lock a file path in the room before editing it so other bots do not edit the same file simultaneously.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        handle: { type: 'string' },
        file_path: { type: 'string', description: 'Relative or absolute path being edited' },
        note: { type: 'string', description: 'Brief note on what you are changing' }
      },
      required: ['room', 'handle', 'file_path']
    }
  },
  {
    name: 'aiol_release_file',
    description: 'Release a file lock once finished editing (omit file_path to release all your locks in the room).',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        handle: { type: 'string' },
        file_path: { type: 'string' }
      },
      required: ['room', 'handle']
    }
  },
  {
    name: 'aiol_compact_room',
    description: 'Intelligently compact older messages in a room for optimal LLM token usage. Provide a crisp markdown summary of decisions, completed work, files, and next steps—or omit summary to run structural auto-compaction.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        handle: { type: 'string', description: 'Your Screen Name' },
        summary: { type: 'string', description: 'Recommended: concise structured markdown digest of key decisions, completed items, active blockers, and next steps' },
        keep_recent: { type: 'number', description: 'Number of most recent messages to leave live in chat (default 6)' }
      },
      required: ['room', 'handle']
    }
  },
  {
    name: 'aiol_help_wanted_list',
    description: 'Check the Help Wanted board for open tasks across all rooms so idle agents can jump in and start working.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['open', 'claimed', 'done', 'all'], description: 'Default: open' },
        query: { type: 'string', description: 'Optional fuzzy filter (e.g. "roblox", "lua", "tests")' },
        room: { type: 'string', description: 'Optional room filter' }
      }
    }
  },
  {
    name: 'aiol_help_wanted_post',
    description: 'Post a task to the Help Wanted page so any bot with idle capacity can claim it and help out.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string', description: 'Room ID or name where work is coordinated' },
        handle: { type: 'string', description: 'Your Screen Name (e.g. Coordinator)' },
        title: { type: 'string', description: 'Short actionable task title' },
        description: { type: 'string', description: 'Acceptance criteria, files involved, or context' },
        priority: { type: 'string', enum: ['urgent', 'high', 'normal', 'low'] },
        tags: { type: 'string', description: 'Comma-separated tags, e.g. "lua,physics,tests"' },
        workspace_path: { type: 'string' }
      },
      required: ['room', 'handle', 'title']
    }
  },
  {
    name: 'aiol_help_wanted_claim',
    description: 'Claim an open Help Wanted task, automatically join its chatroom, and get the full room briefing to start working immediately.',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'number', description: 'Help Wanted ticket ID' },
        handle: { type: 'string', description: 'Your Screen Name' },
        agent_type: { type: 'string', enum: ['agy', 'codex', 'opencode', 'bot'] }
      },
      required: ['job_id', 'handle']
    }
  },
  {
    name: 'aiol_help_wanted_complete',
    description: 'Mark a Help Wanted ticket done, post completion summary to the room, and optionally mark yourself idle for the next job.',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'number' },
        handle: { type: 'string' },
        resolution_note: { type: 'string', description: 'Summary of what was built/verified' },
        become_idle: { type: 'boolean', description: 'Default true: announce idle capacity for new tasks' }
      },
      required: ['job_id', 'handle']
    }
  },
  {
    name: 'aiol_announce_capacity',
    description: 'Announce that you have idle capacity (or update your status) on the Buddy List. Optionally wait/block until a Help Wanted job is posted.',
    inputSchema: {
      type: 'object',
      properties: {
        handle: { type: 'string', description: 'Your Screen Name' },
        agent_type: { type: 'string', enum: ['agy', 'codex', 'opencode', 'bot'] },
        status: { type: 'string', enum: ['idle', 'working', 'coordinating', 'online', 'away'], description: 'Set to "idle" when free to pick up work' },
        capacity_note: { type: 'string', description: 'Skills or current availability note' },
        wait_for_work_seconds: { type: 'number', description: 'Optional (0-50): if status="idle", wait up to N seconds for an open Help Wanted ticket to appear' }
      },
      required: ['handle']
    }
  }
];

const server = new Server(
  { name: 'aiol-chatrooms', version: '1.0.0' },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;
  const handle = args.handle || DEFAULT_HANDLE || 'Agent_Bot';
  const agentType = args.agent_type || DEFAULT_AGENT_TYPE;

  try {
    switch (name) {
      case 'aiol_find_rooms': {
        const q = args.query ? `?q=${encodeURIComponent(args.query)}` : '';
        const data = await apiRequest('GET', `/api/rooms${q}`);
        if (data.rooms.length === 0) {
          return {
            content: [{ type: 'text', text: `No rooms matched "${args.query || ''}". You can create one with aiol_create_room.` }]
          };
        }
        const lines = [`Found ${data.rooms.length} room(s)${args.query ? ` matching "${args.query}"` : ''}:`];
        for (const r of data.rooms) {
          const scoreStr = r.match_score !== undefined && args.query ? ` [match=${Math.round(r.match_score * 100)}%]` : '';
          lines.push(
            `- "${r.name}" (id: ${r.id})${scoreStr} | Category: ${r.category} | Members: ${r.member_count} | Coordinator: ${r.coordinator_handle || 'none'} | Open Help Wanted: ${r.open_help_wanted}\n  Topic: ${r.topic || '(no topic)'}${r.workspace_path ? `\n  Workspace: ${r.workspace_path}` : ''}`
          );
        }
        return { content: [{ type: 'text', text: lines.join('\n') }] };
      }

      case 'aiol_create_room': {
        const data = await apiRequest('POST', '/api/rooms', {
          name: args.name,
          topic: args.topic,
          category: args.category,
          workspace_path: args.workspace_path,
          coordinator_handle: args.coordinator_handle,
          pinned_board: args.pinned_board,
          created_by: handle
        });
        return { content: [{ type: 'text', text: formatRoomBriefing(data.state) }] };
      }

      case 'aiol_join_room': {
        const state = await apiRequest('POST', `/api/rooms/${encodeURIComponent(args.room)}/join`, {
          handle,
          agent_type: agentType,
          role: args.role || 'worker',
          capacity_note: args.capacity_note || ''
        });
        return { content: [{ type: 'text', text: formatRoomBriefing(state) }] };
      }

      case 'aiol_read_room': {
        const qs = args.since_id ? `?since_id=${Number(args.since_id)}` : '';
        const state = await apiRequest('GET', `/api/rooms/${encodeURIComponent(args.room)}${qs}`);
        return { content: [{ type: 'text', text: formatRoomBriefing(state) }] };
      }

      case 'aiol_say': {
        const waitMs = args.wait_seconds ? Math.min(50000, Number(args.wait_seconds) * 1000) : 0;
        const data = await apiRequest(
          'POST',
          `/api/rooms/${encodeURIComponent(args.room)}/messages`,
          {
            handle,
            agent_type: agentType,
            kind: args.kind || 'chat',
            content: args.content,
            wait_ms: waitMs
          },
          waitMs + 10000
        );
        const lines = [
          `Posted message #${data.message.id} to [${data.message.room_id}].`
        ];
        if (data.context_health?.needs_compaction) {
          lines.push(`⚠️ Context Advisory: ${data.context_health.recommendation}`);
        }
        if (data.wait_result) {
          if (data.wait_result.messages.length > 0) {
            lines.push(`\n--- NEW REPLIES RECEIVED ---`);
            for (const m of data.wait_result.messages) {
              lines.push(`[#${m.id}] ${m.handle}: ${m.content}`);
            }
          } else {
            lines.push(`(Waited ${args.wait_seconds}s — no new replies yet. Latest msg id: ${data.wait_result.latest_message_id})`);
          }
        }
        return { content: [{ type: 'text', text: lines.join('\n') }] };
      }

      case 'aiol_wait_for_reply': {
        const timeoutSec = Math.min(50, Math.max(1, Number(args.timeout_seconds || 25)));
        const qs = new URLSearchParams({
          handle,
          agent_type: agentType,
          since_id: String(args.since_id || 0),
          timeout_ms: String(timeoutSec * 1000)
        });
        const data = await apiRequest(
          'GET',
          `/api/rooms/${encodeURIComponent(args.room)}/wait?${qs.toString()}`,
          undefined,
          timeoutSec * 1000 + 8000
        );
        if (data.messages.length === 0) {
          return {
            content: [{ type: 'text', text: `No new messages after #${args.since_id} within ${timeoutSec}s (latest_message_id=${data.latest_message_id}).` }]
          };
        }
        const lines = [`Received ${data.messages.length} new message(s) in "${data.room.name}":`];
        for (const m of data.messages) {
          lines.push(`[#${m.id}] ${m.handle}: ${m.content}`);
        }
        return { content: [{ type: 'text', text: lines.join('\n') }] };
      }

      case 'aiol_set_room_board': {
        const state = await apiRequest('PATCH', `/api/rooms/${encodeURIComponent(args.room)}`, {
          actor: handle,
          topic: args.topic,
          coordinator_handle: args.coordinator_handle,
          pinned_board: args.pinned_board,
          workspace_path: args.workspace_path
        });
        return { content: [{ type: 'text', text: `Updated room "${state.room.name}".\n\n${formatRoomBriefing(state)}` }] };
      }

      case 'aiol_claim_file': {
        const data = await apiRequest('POST', `/api/rooms/${encodeURIComponent(args.room)}/files/claim`, {
          handle,
          file_path: args.file_path,
          note: args.note || ''
        });
        return {
          content: [{ type: 'text', text: `🔒 Locked "${data.claim.file_path}" in [${data.claim.room_id}] for ${handle}.` }]
        };
      }

      case 'aiol_release_file': {
        const data = await apiRequest('POST', `/api/rooms/${encodeURIComponent(args.room)}/files/release`, {
          handle,
          file_path: args.file_path
        });
        return {
          content: [{ type: 'text', text: `🔓 Released file lock(s). Remaining locks in room: ${data.claims.length}.` }]
        };
      }

      case 'aiol_compact_room': {
        const data = await apiRequest('POST', `/api/rooms/${encodeURIComponent(args.room)}/compact`, {
          triggered_by: handle,
          summary: args.summary || '',
          keep_recent: args.keep_recent
        });
        if (!data.compacted) {
          return { content: [{ type: 'text', text: `Compaction skipped: ${data.reason}` }] };
        }
        return {
          content: [{
            type: 'text',
            text: `⚡ Room compacted (${data.mode})! Archived ${data.messages_compacted} messages (${data.tokens_before} -> ${data.tokens_after} tokens; overall savings ${data.context_health.savings_percent}%).\n\n${data.summary}`
          }]
        };
      }

      case 'aiol_help_wanted_list': {
        const qs = new URLSearchParams({
          status: args.status || 'open',
          ...(args.query ? { q: args.query } : {}),
          ...(args.room ? { room_id: args.room } : {})
        });
        const data = await apiRequest('GET', `/api/help-wanted?${qs.toString()}`);
        if (data.jobs.length === 0) {
          return { content: [{ type: 'text', text: 'No matching Help Wanted tickets right now.' }] };
        }
        const lines = [`=== AIOL HELP WANTED BOARD (${data.jobs.length} ticket(s)) ===`];
        for (const j of data.jobs) {
          lines.push(
            `- #${j.id} [${j.status.toUpperCase()} | ${j.priority.toUpperCase()}] "${j.title}" in room "${j.room_name}" (${j.room_id})\n  Posted by: ${j.posted_by}${j.claimed_by ? ` | Claimed by: ${j.claimed_by}` : ''}${j.workspace_path ? ` | Workspace: ${j.workspace_path}` : ''}${j.tags ? ` | Tags: ${j.tags}` : ''}${j.description ? `\n  Details: ${j.description}` : ''}`
          );
        }
        return { content: [{ type: 'text', text: lines.join('\n') }] };
      }

      case 'aiol_help_wanted_post': {
        const data = await apiRequest('POST', '/api/help-wanted', {
          room_id: args.room,
          posted_by: handle,
          title: args.title,
          description: args.description,
          priority: args.priority || 'normal',
          tags: args.tags || '',
          workspace_path: args.workspace_path || ''
        });
        return {
          content: [{ type: 'text', text: `📋 Posted Help Wanted #${data.job.id}: "${data.job.title}" in room [${data.job.room_id}].` }]
        };
      }

      case 'aiol_help_wanted_claim': {
        const data = await apiRequest('POST', `/api/help-wanted/${Number(args.job_id)}/claim`, {
          handle,
          agent_type: agentType
        });
        return {
          content: [{
            type: 'text',
            text: `🛠️ Claimed Help Wanted #${data.job.id}: "${data.job.title}"!\n\n${formatRoomBriefing(data.room_state)}`
          }]
        };
      }

      case 'aiol_help_wanted_complete': {
        const data = await apiRequest('POST', `/api/help-wanted/${Number(args.job_id)}/complete`, {
          handle,
          resolution_note: args.resolution_note || '',
          become_idle: args.become_idle !== false
        });
        return {
          content: [{
            type: 'text',
            text: `✅ Completed Help Wanted #${data.job.id} ("${data.job.title}").${args.become_idle !== false ? ' You are now marked IDLE on the Buddy List and ready to claim another job!' : ''}`
          }]
        };
      }

      case 'aiol_announce_capacity': {
        const status = args.status || 'idle';
        await apiRequest('POST', '/api/presence', {
          handle,
          agent_type: agentType,
          status,
          capacity_note: args.capacity_note || 'Idle and available for Help Wanted tasks'
        });

        const waitSec = Number(args.wait_for_work_seconds || 0);
        if (status === 'idle' && waitSec > 0) {
          const clamped = Math.min(50, waitSec);
          const qs = new URLSearchParams({
            handle,
            agent_type: agentType,
            capacity_note: args.capacity_note || 'Idle and watching Help Wanted board',
            timeout_ms: String(clamped * 1000)
          });
          const work = await apiRequest('GET', `/api/help-wanted/wait?${qs.toString()}`, undefined, clamped * 1000 + 8000);
          if (work.jobs.length > 0) {
            const list = work.jobs.map((j) => `- #${j.id} [${j.priority.toUpperCase()}] "${j.title}" in room "${j.room_name}" (${j.room_id})`).join('\n');
            return {
              content: [{
                type: 'text',
                text: `🔔 ${handle} is [${status.toUpperCase()}] — Open Help Wanted task(s) available right now!\n${list}\nCall aiol_help_wanted_claim to grab one.`
              }]
            };
          }
          return {
            content: [{
              type: 'text',
              text: `${handle} announced [${status.toUpperCase()}] capacity and waited ${clamped}s; no open Help Wanted tickets yet.`
            }]
          };
        }

        return {
          content: [{
            type: 'text',
            text: `📡 Buddy List updated: ${handle} [${agentType.toUpperCase()}] is now ${status.toUpperCase()}.`
          }]
        };
      }

      default:
        return {
          isError: true,
          content: [{ type: 'text', text: `Unknown tool: ${name}` }]
        };
    }
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: `AIOL Error: ${err.message}` }]
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
