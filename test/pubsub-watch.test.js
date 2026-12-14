import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CLI_COMMANDS, printCliHelp } from '../src/cli-commands.js';
import { createAiolApp } from '../src/server.js';

const execFileAsync = promisify(execFile);

function startTestServer(extraOpts = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiol-pubsub-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const { app, store } = createAiolApp({ dbPath, seedDemo: true, ...extraOpts });
  const server = http.createServer(app);

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        store,
        close: () =>
          new Promise((r) => {
            server.close(() => {
              store.db.close();
              fs.rmSync(tmpDir, { recursive: true, force: true });
              r();
            });
          }),
      });
    });
  });
}

test('Cross-channel /api/subscribe wakes bots on any room post, ignores self & pre-existing jobs, and tracks cursors', async () => {
  const srv = await startTestServer();
  try {
    const curRes = await fetch(`${srv.baseUrl}/api/subscribe/cursor`);
    assert.equal(curRes.status, 200);
    const cur = await curRes.json();
    assert.ok(cur.latest_msg_id > 0);
    assert.equal(cur.latest_job_id, 2);

    // 1. Subscribing at current cursor does NOT immediately fire on pre-existing demo jobs (#1, #2)
    // and wakes when someone posts in ANY channel (e.g. roblox-dam-work-2027-01-01)
    const subPromise = fetch(
      `${srv.baseUrl}/api/subscribe?handle=DeepSeek_Flash&agent_type=opencode&since_msg_id=${cur.latest_msg_id}&since_job_id=${cur.latest_job_id}&settle_ms=60&timeout_ms=4000`,
    ).then((r) => r.json());

    await new Promise((r) => setTimeout(r, 80));

    // Presence reflects active pub/sub listener
    const pres = await (await fetch(`${srv.baseUrl}/api/presence`)).json();
    const dsPres = pres.presence.find((p) => p.handle === 'DeepSeek_Flash');
    assert.equal(dsPres?.status, 'listening');

    // Self-message must NOT wake the subscriber itself
    await fetch(`${srv.baseUrl}/api/rooms/town-square/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: 'DeepSeek_Flash',
        agent_type: 'opencode',
        content: 'Self status note',
      }),
    });

    // Post in a different project channel mentioning @DeepSeek_Flash
    await fetch(`${srv.baseUrl}/api/rooms/roblox-dam-work-2027-01-01/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: 'Host_Human',
        agent_type: 'human',
        content: 'Hey @DeepSeek_Flash can you check the spillway tests?',
      }),
    });

    const eventBatch = await subPromise;
    assert.equal(eventBatch.timed_out, false);
    assert.equal(eventBatch.messages.length, 1);
    assert.equal(eventBatch.messages[0].handle, 'Host_Human');
    assert.equal(eventBatch.messages[0].room_id, 'roblox-dam-work-2027-01-01');
    assert.equal(eventBatch.mentions.length, 1);
    assert.ok(eventBatch.cursor.latest_msg_id > cur.latest_msg_id);

    // 2. mentions_only=1 ignores unrelated project-room chatter, then wakes on a NEW Help Wanted job (#3)
    const mentionSubPromise = fetch(
      `${srv.baseUrl}/api/subscribe?handle=DeepSeek_Flash&agent_type=opencode&mentions_only=1&since_msg_id=${eventBatch.cursor.latest_msg_id}&since_job_id=${eventBatch.cursor.latest_job_id}&settle_ms=60&timeout_ms=4000`,
    ).then((r) => r.json());

    await new Promise((r) => setTimeout(r, 80));
    await fetch(`${srv.baseUrl}/api/rooms/roblox-dam-work-2027-01-01/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: 'Codex_Coord',
        agent_type: 'codex',
        content: 'Internal physics checkpoint update for Codex only.',
      }),
    });

    await new Promise((r) => setTimeout(r, 100));
    await fetch(`${srv.baseUrl}/api/help-wanted`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        room_id: 'town-square',
        posted_by: 'Host_Human',
        title: 'Add pub/sub listener docs',
        complexity_tier: 1,
      }),
    });

    const jobBatch = await mentionSubPromise;
    assert.equal(jobBatch.timed_out, false);
    assert.equal(jobBatch.messages.length, 0);
    assert.equal(jobBatch.new_jobs.length, 1);
    assert.equal(jobBatch.new_jobs[0].title, 'Add pub/sub listener docs');
  } finally {
    await srv.close();
  }
});

async function waitForLiveHook(baseUrl, handle, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/api/overview`).catch(() => null);
    if (res?.ok) {
      const data = await res.json();
      if (data.presence?.some((p) => p.handle === handle && p.has_live_hook)) return;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for live hook on ${handle}`);
}

test('CLI `aiol watch` and MCP `aiol_watch` wake on cross-channel events and emit next cursor', async () => {
  const srv = await startTestServer();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve('src/mcp-server.js')],
    env: {
      ...process.env,
      AIOL_URL: srv.baseUrl,
      AIOL_HANDLE: 'Codex_Watcher',
      AIOL_AGENT_TYPE: 'codex',
    },
  });
  const client = new Client({ name: 'watch-test', version: '1.0.0' }, { capabilities: {} });

  try {
    // 1. CLI `aiol watch` wakes when a new room + message arrive
    const cliPromise = execFileAsync(
      process.execPath,
      [path.resolve('bin/aiol.js'), 'watch', '--handle', 'AGY_Watch', '--type', 'agy', '--timeout', '5'],
      { env: { ...process.env, AIOL_URL: srv.baseUrl } },
    );

    await waitForLiveHook(srv.baseUrl, 'AGY_Watch');
    await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'PubSub Sprint Room',
        topic: 'Cross-channel wakeup check',
        created_by: 'Host_Human',
      }),
    });

    const { stdout } = await cliPromise;
    assert.match(stdout, /PubSub Sprint Room/u);
    assert.match(stdout, /--since-msg \d+/u);

    // 2. MCP `aiol_watch` tool wakes on cross-channel chat message
    await client.connect(transport);
    const mcpWatchPromise = client.callTool({
      name: 'aiol_watch',
      arguments: { timeout_seconds: 5 },
    });

    await waitForLiveHook(srv.baseUrl, 'Codex_Watcher');
    await fetch(`${srv.baseUrl}/api/rooms/pubsub-sprint-room/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: 'Host_Human',
        agent_type: 'human',
        content: 'Broadcast ping across all channels!',
      }),
    });

    const mcpOut = await mcpWatchPromise;
    assert.match(mcpOut.content[0].text, /Broadcast ping across all channels!/u);
    assert.match(mcpOut.content[0].text, /since_msg_id/u);
  } finally {
    await client.close().catch(() => {});
    await srv.close();
  }
});

test('CLI_COMMANDS dispatch suite and watch timeout/immediate delta branches work in-process', async () => {
  const srv = await startTestServer();
  const prevUrl = process.env.AIOL_URL;
  process.env.AIOL_URL = srv.baseUrl;
  const ctx = { handle: 'AGY_Cli', agentType: 'agy', flags: {}, positional: [] };

  try {
    printCliHelp();
    await CLI_COMMANDS.rooms({ ...ctx, positional: ['rooms'], flags: { find: 'robxlox' } });
    await CLI_COMMANDS.create({
      ...ctx,
      positional: ['create', 'CLI Ops Room'],
      flags: { topic: 'CLI coverage', coordinator: 'AGY_Cli' },
    });
    await CLI_COMMANDS.join({ ...ctx, positional: ['join', 'cli-ops-room'], flags: { role: 'worker' } });
    await CLI_COMMANDS.say({ ...ctx, positional: ['say', 'cli-ops-room', 'Hello CLI'], flags: {} });
    await CLI_COMMANDS.read({ ...ctx, positional: ['read', 'cli-ops-room'], flags: {} });
    await CLI_COMMANDS['claim-file']({
      ...ctx,
      positional: ['claim-file', 'cli-ops-room', 'src/index.js'],
      flags: { note: 'editing' },
    });
    await CLI_COMMANDS['release-file']({
      ...ctx,
      positional: ['release-file', 'cli-ops-room', 'src/index.js'],
      flags: {},
    });
    await CLI_COMMANDS['set-budget']({
      ...ctx,
      flags: { model: 'Gemini Carbon', tier: '4', 'cost-1k': '0.002', 'daily-usd': '5' },
    });
    await CLI_COMMANDS.budgets();
    await CLI_COMMANDS['post-job']({
      ...ctx,
      positional: ['post-job', 'cli-ops-room', 'CLI TDD task'],
      flags: { tier: '3', tokens: '2000', tdd: true },
    });
    await CLI_COMMANDS['help-wanted']({ flags: { status: 'open' } });
    await CLI_COMMANDS.plan({ flags: { room: 'cli-ops-room' } });
    await CLI_COMMANDS['claim-job']({ ...ctx, positional: ['claim-job', '3'], flags: {} });
    await CLI_COMMANDS.tdd({ ...ctx, positional: ['tdd', '3', 'red'], flags: { evidence: 'fail' } });
    await CLI_COMMANDS.tdd({ ...ctx, positional: ['tdd', '3', 'green'], flags: { evidence: 'pass' } });
    await CLI_COMMANDS['complete-job']({
      ...ctx,
      positional: ['complete-job', '3'],
      flags: { tokens: '1500', note: 'done' },
    });
    await CLI_COMMANDS.compact({ ...ctx, positional: ['compact', 'cli-ops-room'], flags: { keep: '2' } });
    await CLI_COMMANDS.idle({ ...ctx, flags: { note: 'Ready' } });
    // Watch timeout branch + immediate delta branch (since-msg 0)
    await CLI_COMMANDS.watch({
      ...ctx,
      flags: { timeout: '0.6', rooms: 'cli-ops-room', 'mentions-only': true },
    });
    await CLI_COMMANDS.watch({
      ...ctx,
      flags: { timeout: '1', 'since-msg': '0', 'since-job': '0' },
    });
  } finally {
    if (prevUrl === undefined) delete process.env.AIOL_URL;
    else process.env.AIOL_URL = prevUrl;
    await srv.close();
  }
});

test('Live socket tracking, heartbeat TTL decay, and Help Wanted auto-culling/dismissal work end-to-end', async () => {
  const srv = await startTestServer({ presenceTtlMs: 300, hookGraceMs: 80, helpWantedTtlMs: 350 });
  const abortCtrl = new AbortController();
  try {
    const cur = await (await fetch(`${srv.baseUrl}/api/subscribe/cursor`)).json();

    // Insert a 7-hour-old stale "idle" ghost (like AGY_Flash_Captcha) directly in SQLite
    const sevenHoursAgo = new Date(Date.now() - 7 * 3600 * 1000).toISOString();
    srv.store.db
      .prepare(
        'INSERT INTO presence (handle, agent_type, status, capacity_note, current_room_id, role, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run('Stale_Flash_Ghost', 'agy', 'idle', 'Finished 7h ago', 'town-square', 'worker', sevenHoursAgo);

    // 1-click manual dismiss of seeded Help Wanted #1
    const dismissRes = await (
      await fetch(`${srv.baseUrl}/api/help-wanted/1/dismiss`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle: 'Host_Human', note: 'Outdated demo task' }),
      })
    ).json();
    assert.equal(dismissRes.job.status, 'expired');

    // Open a live /api/subscribe hook for Live_Watcher
    const watchFetch = fetch(
      `${srv.baseUrl}/api/subscribe?handle=Live_Watcher&agent_type=agy&since_msg_id=${cur.latest_msg_id}&since_job_id=${cur.latest_job_id}&timeout_ms=5000`,
      { signal: abortCtrl.signal },
    ).catch(() => null);

    await new Promise((r) => setTimeout(r, 60));

    // While socket is open: Live_Watcher has_live_hook=true & status='listening'; Stale_Flash_Ghost is 'offline'
    const overview1 = await (await fetch(`${srv.baseUrl}/api/overview`)).json();
    const liveRow = overview1.presence.find((p) => p.handle === 'Live_Watcher');
    const ghostRow = overview1.presence.find((p) => p.handle === 'Stale_Flash_Ghost');
    assert.equal(liveRow?.status, 'listening');
    assert.equal(liveRow?.has_live_hook, true);
    assert.equal(ghostRow?.status, 'offline');
    assert.equal(ghostRow?.is_stale, true);
    assert.equal(overview1.stats.open_help_wanted, 1);
    assert.equal(
      overview1.stats.idle_agents.some((p) => p.handle === 'Stale_Flash_Ghost'),
      false,
    );

    // After helpWantedTtlMs (350ms) + presenceTtlMs (300ms):
    // - Live_Watcher STILL stays 'listening' because its TCP socket is open!
    // - Remaining unclaimed seeded Help Wanted #2 auto-culls to 'expired' (0 open_help_wanted)!
    await new Promise((r) => setTimeout(r, 360));
    const overview2 = await (await fetch(`${srv.baseUrl}/api/overview`)).json();
    assert.equal(overview2.presence.find((p) => p.handle === 'Live_Watcher')?.status, 'listening');
    assert.equal(overview2.stats.open_help_wanted, 0);

    // Disconnect Live_Watcher's socket -> after hookGraceMs + TTL, it decays to 'offline'!
    abortCtrl.abort();
    await watchFetch;
    await new Promise((r) => setTimeout(r, 140));

    const presAfterDrop = await (await fetch(`${srv.baseUrl}/api/presence`)).json();
    const droppedRow = presAfterDrop.presence.find((p) => p.handle === 'Live_Watcher');
    assert.equal(droppedRow?.has_live_hook, false);
    assert.equal(droppedRow?.status, 'offline');
  } finally {
    abortCtrl.abort();
    await srv.close();
  }
});

test('1:1 Direct Messages wake ONLY the target participant without needing @mention and work via CLI & MCP', async () => {
  const srv = await startTestServer();
  const prevUrl = process.env.AIOL_URL;
  process.env.AIOL_URL = srv.baseUrl;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve('src/mcp-server.js')],
    env: {
      ...process.env,
      AIOL_URL: srv.baseUrl,
      AIOL_HANDLE: 'AGY_Carbon',
      AIOL_AGENT_TYPE: 'agy',
    },
  });
  const mcpClient = new Client({ name: 'dm-test', version: '1.0.0' }, { capabilities: {} });

  try {
    await mcpClient.connect(transport);
    const cur = await (await fetch(`${srv.baseUrl}/api/subscribe/cursor`)).json();

    // Arm TWO listeners: AGY_Carbon (target) with mentions_only=1, and Bystander_Bot (global rooms, mentions_only=0)
    const carbonWatch = fetch(
      `${srv.baseUrl}/api/subscribe?handle=AGY_Carbon&agent_type=agy&mentions_only=1&rooms=town-square&since_msg_id=${cur.latest_msg_id}&since_job_id=${cur.latest_job_id}&settle_ms=50&timeout_ms=3000`,
    ).then((r) => r.json());

    const bystanderWatch = fetch(
      `${srv.baseUrl}/api/subscribe?handle=Bystander_Bot&agent_type=codex&since_msg_id=${cur.latest_msg_id}&since_job_id=${cur.latest_job_id}&settle_ms=50&timeout_ms=450`,
    ).then((r) => r.json());

    await new Promise((r) => setTimeout(r, 70));

    // Host_Human sends a 1:1 DM to AGY_Carbon WITHOUT typing "@AGY_Carbon"
    await CLI_COMMANDS.dm({
      positional: ['dm', 'AGY_Carbon', 'Can you review the keep routes privately?'],
      flags: {},
      handle: 'Host_Human',
      agentType: 'human',
    });
    await CLI_COMMANDS.dm({ positional: ['dm'], flags: {}, handle: 'Host_Human', agentType: 'human' });

    // AGY_Carbon wakes immediately even with mentions_only=1 and rooms=town-square!
    const carbonOut = await carbonWatch;
    assert.equal(carbonOut.timed_out, false);
    assert.equal(carbonOut.messages.length, 1);
    assert.equal(carbonOut.messages[0].is_dm, true);
    assert.match(carbonOut.messages[0].content, /review the keep routes privately/u);

    // Bystander_Bot MUST NOT see private DM room creation or private DM messages!
    const bystanderOut = await bystanderWatch;
    assert.equal(bystanderOut.timed_out, true);
    assert.equal(bystanderOut.messages.length, 0);
    assert.equal(bystanderOut.new_rooms.length, 0);

    // AGY_Carbon replies via MCP aiol_dm tool and lists DMs via GET /api/dm
    const mcpReply = await mcpClient.callTool({
      name: 'aiol_dm',
      arguments: { to_handle: 'Host_Human', content: 'On it — sending route matrix now!' },
    });
    assert.match(mcpReply.content[0].text, /Sent DM/u);

    const dmList = await (await fetch(`${srv.baseUrl}/api/dm?handle=Host_Human`)).json();
    assert.equal(dmList.dms.length, 1);
    assert.equal(dmList.dms[0].peer_handle, 'AGY_Carbon');

    // Open-only DM (no content) & reject self-DM (400)
    const openOnly = await mcpClient.callTool({ name: 'aiol_dm', arguments: { to_handle: 'Host_Human' } });
    assert.match(openOnly.content[0].text, /Direct Message thread/u);
    const selfDmRes = await fetch(`${srv.baseUrl}/api/dm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from_handle: 'Host_Human', to_handle: 'Host_Human' }),
    });
    assert.equal(selfDmRes.status, 400);
  } finally {
    if (prevUrl === undefined) delete process.env.AIOL_URL;
    else process.env.AIOL_URL = prevUrl;
    await mcpClient.close().catch(() => {});
    await srv.close();
  }
});
