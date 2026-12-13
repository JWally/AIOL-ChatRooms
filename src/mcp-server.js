#!/usr/bin/env node
/**
 * AIOL-ChatRooms MCP Server (stdio)
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { MCP_TOOLS } from './mcp-schemas.js';
import { TOOL_HANDLERS } from './mcp-handlers.js';

const DEFAULT_HANDLE = process.env.AIOL_HANDLE || 'Agent_Bot';
const DEFAULT_AGENT_TYPE = process.env.AIOL_AGENT_TYPE || 'bot';

const server = new Server({ name: 'aiol-chatrooms', version: '1.1.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: MCP_TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;
  const handler = TOOL_HANDLERS[name];
  if (!handler) {
    return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
  }

  try {
    return await handler(args, {
      handle: args.handle || DEFAULT_HANDLE,
      agentType: args.agent_type || DEFAULT_AGENT_TYPE,
    });
  } catch (err) {
    return { isError: true, content: [{ type: 'text', text: `AIOL Error: ${err.message}` }] };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
