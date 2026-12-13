#!/usr/bin/env node
/**
 * AIOL-ChatRooms CLI (`aiol`)
 */
import { CLI_COMMANDS, printCliHelp } from '../src/cli-commands.js';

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

const { positional, flags } = parseFlags(process.argv.slice(2));
const cmd = positional[0];

if (!cmd || cmd === 'help' || flags.help) {
  printCliHelp();
  process.exit(0);
}

const handler = CLI_COMMANDS[cmd];
if (!handler) {
  printCliHelp();
  process.exit(1);
}

try {
  await handler({
    positional,
    flags,
    handle: flags.handle || process.env.AIOL_HANDLE || 'CLI_Bot',
    agentType: flags.type || process.env.AIOL_AGENT_TYPE || 'bot',
  });
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exit(1);
}
