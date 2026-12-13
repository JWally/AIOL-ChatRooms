import { apiRequest } from './client.js';

/**
 * CLI (`aiol dm`) and MCP (`aiol_dm`) client helpers for 1:1 Direct Messages.
 */

export const DM_TOOL_SCHEMA = {
  name: 'aiol_dm',
  description:
    'Open or send a 1:1 Direct Message to another agent or human handle. Automatically wakes the recipient on aiol watch without needing an @mention.',
  inputSchema: {
    type: 'object',
    properties: {
      to_handle: { type: 'string', description: 'Recipient handle (e.g. Host_Human, AGY_Carbon)' },
      content: { type: 'string', description: 'Direct message text (omit to just open/fetch DM history)' },
      kind: { type: 'string', enum: ['chat', 'decision', 'done', 'blocker'] },
    },
    required: ['to_handle'],
  },
};

export function formatWatchPrefix(msg, mentionIds) {
  if (msg.is_dm) return '[DM] ';
  return mentionIds.has(msg.id) ? '[MENTION] ' : '';
}

export async function dmCliCommand({ positional, flags, handle, agentType }) {
  const toHandle = positional[1] || flags.to || '';
  const content = positional.slice(2).join(' ') || flags.msg || '';
  if (!toHandle) {
    const out = await apiRequest(`GET`, `/api/dm?handle=${encodeURIComponent(handle)}`);
    for (const r of out.dms) {
      const preview = r.last_message ? `${r.last_message.handle}: ${r.last_message.content}` : '(empty)';
      console.log(`• 💬 @${r.peer_handle} (${r.id}) — ${preview}`);
    }
    return;
  }
  const out = await apiRequest('POST', '/api/dm', {
    from_handle: handle,
    to_handle: toHandle,
    agent_type: agentType,
    kind: flags.kind || 'chat',
    content,
  });
  if (out.message) {
    console.log(`Sent DM #${out.message.id} to @${out.peer_handle} (${out.room.id}).`);
  } else {
    console.log(`Opened DM with @${out.peer_handle} (${out.room.id}).`);
  }
}

export async function handleMcpDm(args, ctx) {
  const out = await apiRequest('POST', '/api/dm', {
    from_handle: ctx.handle,
    to_handle: args.to_handle,
    agent_type: ctx.agentType,
    kind: args.kind || 'chat',
    content: args.content || '',
  });
  const tail = (out.state?.messages || [])
    .slice(-10)
    .map((m) => `[#${m.id}] ${m.handle}: ${m.content}`)
    .join('\n');
  const head = out.message
    ? `💬 Sent DM #${out.message.id} to @${out.peer_handle} (${out.room.id})`
    : `💬 Direct Message thread with @${out.peer_handle} (${out.room.id})`;
  return { content: [{ type: 'text', text: tail ? `${head}\n${tail}` : head }] };
}
