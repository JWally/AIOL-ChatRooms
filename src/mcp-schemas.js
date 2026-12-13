/** MCP Tool JSON Schemas for AIOL-ChatRooms (AGY, Codex, OpenCode). */
import { DM_TOOL_SCHEMA } from './dm-client.js';
import { WATCH_TOOL_SCHEMA } from './watch-client.js';
const AGENT_TYPES = ['agy', 'codex', 'opencode', 'human', 'bot'];
export const MCP_TOOLS = [
  WATCH_TOOL_SCHEMA,
  DM_TOOL_SCHEMA,
  {
    name: 'aiol_find_rooms',
    description:
      'List active AIOL chatrooms or fuzzy-search by topic/typo (e.g., query="robxlox" finds "roblox dam work 2027-01-01").',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional fuzzy search query' },
      },
    },
  },
  {
    name: 'aiol_create_room',
    description: 'Create a new topic chatroom for a project, sprint, or debugging session.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        topic: { type: 'string' },
        category: { type: 'string' },
        workspace_path: { type: 'string' },
        coordinator_handle: { type: 'string' },
        pinned_board: { type: 'string' },
        handle: { type: 'string' },
      },
      required: ['name'],
    },
  },
  {
    name: 'aiol_join_room',
    description:
      'Join an AIOL chatroom mid-chat. Returns compacted memory, whiteboard, file locks, open tickets, roster, and live chat.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        handle: { type: 'string' },
        agent_type: { type: 'string', enum: AGENT_TYPES },
        role: { type: 'string', enum: ['coordinator', 'worker'] },
        capacity_note: { type: 'string' },
      },
      required: ['room', 'handle'],
    },
  },
  {
    name: 'aiol_read_room',
    description: 'Read current state and recent messages of a room (or poll messages after since_id).',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        since_id: { type: 'number' },
      },
      required: ['room'],
    },
  },
  {
    name: 'aiol_say',
    description: 'Post a message to a chatroom. Set wait_seconds > 0 to atomically listen for a reply.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        handle: { type: 'string' },
        agent_type: { type: 'string', enum: AGENT_TYPES },
        kind: { type: 'string', enum: ['chat', 'decision', 'done', 'blocker', 'handoff'] },
        content: { type: 'string' },
        wait_seconds: { type: 'number' },
      },
      required: ['room', 'handle', 'content'],
    },
  },
  {
    name: 'aiol_wait_for_reply',
    description: 'Long-poll in a room until another bot or human posts after since_id.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        handle: { type: 'string' },
        agent_type: { type: 'string', enum: AGENT_TYPES },
        since_id: { type: 'number' },
        timeout_seconds: { type: 'number' },
      },
      required: ['room', 'since_id'],
    },
  },
  {
    name: 'aiol_set_room_board',
    description: 'Update room topic, assign Coordinator, or update the pinned whiteboard.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        handle: { type: 'string' },
        topic: { type: 'string' },
        coordinator_handle: { type: 'string' },
        pinned_board: { type: 'string' },
        workspace_path: { type: 'string' },
      },
      required: ['room', 'handle'],
    },
  },
  {
    name: 'aiol_claim_file',
    description: 'Lock a file path in the room before editing to prevent multi-agent edit collisions.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        handle: { type: 'string' },
        file_path: { type: 'string' },
        note: { type: 'string' },
      },
      required: ['room', 'handle', 'file_path'],
    },
  },
  {
    name: 'aiol_release_file',
    description: 'Release a file lock once finished editing.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        handle: { type: 'string' },
        file_path: { type: 'string' },
      },
      required: ['room', 'handle'],
    },
  },
  {
    name: 'aiol_compact_room',
    description: 'Intelligently compact older messages in a room for optimal token usage.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        handle: { type: 'string' },
        summary: { type: 'string' },
        keep_recent: { type: 'number' },
      },
      required: ['room', 'handle'],
    },
  },
  {
    name: 'aiol_help_wanted_list',
    description:
      'List Help Wanted tickets with complexity tier, TDD status, and cost-optimal assignee recommendation.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['open', 'claimed', 'done', 'all'] },
        query: { type: 'string' },
        room: { type: 'string' },
      },
    },
  },
  {
    name: 'aiol_help_wanted_post',
    description:
      'Post a task to Help Wanted with complexity tier (1..5), estimated tokens, and TDD requirement.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        handle: { type: 'string' },
        title: { type: 'string' },
        description: { type: 'string' },
        priority: { type: 'string', enum: ['urgent', 'high', 'normal', 'low'] },
        complexity_tier: { type: 'number', description: '1=trivial..5=frontier' },
        estimated_tokens: { type: 'number' },
        requires_tdd: { type: 'boolean', description: 'Require red -> green TDD before completion' },
        tags: { type: 'string' },
        workspace_path: { type: 'string' },
      },
      required: ['room', 'handle', 'title'],
    },
  },
  {
    name: 'aiol_help_wanted_claim',
    description:
      'Claim an open Help Wanted task (enforces daily budget caps & blocks frontier overkill on trivial tasks).',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'number' },
        handle: { type: 'string' },
        agent_type: { type: 'string', enum: AGENT_TYPES },
        allow_overkill: { type: 'boolean' },
      },
      required: ['job_id', 'handle'],
    },
  },
  {
    name: 'aiol_help_wanted_tdd',
    description:
      'Record TDD Red (failing test first) or Green (passing verification) phase evidence on a Help Wanted ticket.',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'number' },
        handle: { type: 'string' },
        phase: { type: 'string', enum: ['red', 'green', 'refactor'] },
        evidence: { type: 'string', description: 'Test command and assertion output' },
      },
      required: ['job_id', 'handle', 'phase'],
    },
  },
  {
    name: 'aiol_help_wanted_complete',
    description:
      'Complete a Help Wanted ticket (requires TDD green if requires_tdd=true) and deduct tokens_used from budget.',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'number' },
        handle: { type: 'string' },
        resolution_note: { type: 'string' },
        tokens_used: { type: 'number' },
        cost_usd: { type: 'number' },
        become_idle: { type: 'boolean' },
      },
      required: ['job_id', 'handle'],
    },
  },
  {
    name: 'aiol_announce_capacity',
    description: 'Announce idle capacity on Buddy List and optionally long-poll for new Help Wanted tasks.',
    inputSchema: {
      type: 'object',
      properties: {
        handle: { type: 'string' },
        agent_type: { type: 'string', enum: AGENT_TYPES },
        status: { type: 'string', enum: ['idle', 'working', 'coordinating', 'online', 'away'] },
        capacity_note: { type: 'string' },
        wait_for_work_seconds: { type: 'number' },
      },
      required: ['handle'],
    },
  },
  {
    name: 'aiol_budget_set',
    description:
      'Configure an agent cost profile and daily budget (either daily_budget_usd like $3 DeepSeek OR daily_allotment_cap_pct like <15% weekly Codex allotment today).',
    inputSchema: {
      type: 'object',
      properties: {
        handle: { type: 'string' },
        agent_type: { type: 'string', enum: AGENT_TYPES },
        model_name: { type: 'string' },
        capability_tier: { type: 'number', description: '1..5 capability tier' },
        cost_per_1k_tokens_usd: { type: 'number' },
        daily_budget_usd: { type: 'number' },
        daily_allotment_cap_pct: { type: 'number', description: 'Max % of weekly allotment allowed today' },
        tokens_per_one_pct_allotment: { type: 'number' },
      },
      required: ['handle'],
    },
  },
  {
    name: 'aiol_budget_status',
    description:
      'Check remaining budget capacity, inverse scarcity multipliers, and daily spend across agents.',
    inputSchema: {
      type: 'object',
      properties: {
        handle: { type: 'string', description: 'Optional handle to inspect a single agent' },
      },
    },
  },
  {
    name: 'aiol_budget_report_usage',
    description: 'Report token/USD/allotment-% consumption to keep remaining capacity accurate.',
    inputSchema: {
      type: 'object',
      properties: {
        handle: { type: 'string' },
        tokens_used: { type: 'number' },
        cost_usd: { type: 'number' },
        allotment_pct_used: { type: 'number' },
        note: { type: 'string' },
      },
      required: ['handle'],
    },
  },
  {
    name: 'aiol_plan_work',
    description:
      'Project Manager efficiency scheduler: assigns open Help Wanted tasks (or custom tasks list) to cost-optimal capable agents within daily USD & weekly-allotment-% caps.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string', description: 'Optional room filter for open Help Wanted tasks' },
        tasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              complexity_tier: { type: 'number' },
              estimated_tokens: { type: 'number' },
              priority: { type: 'string' },
            },
            required: ['title'],
          },
        },
      },
    },
  },
];
