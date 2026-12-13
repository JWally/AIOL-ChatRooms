import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createAiolApp } from '../src/server.js';

function startTestServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiol-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const { app, store } = createAiolApp({ dbPath, seedDemo: true });
  const server = http.createServer(app);

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const baseUrl = `http://127.0.0.1:${port}`;
      resolve({
        baseUrl,
        dbPath,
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

test('Fuzzy discovery resolves "robxlox project" to "roblox dam work 2027-01-01"', async () => {
  const srv = await startTestServer();
  try {
    const res = await fetch(
      `${srv.baseUrl}/api/rooms?q=${encodeURIComponent('hey help with the robxlox project')}`,
    );
    const data = await res.json();
    assert.ok(data.rooms.length >= 1, 'Expected at least 1 fuzzy match');
    assert.equal(data.rooms[0].id, 'roblox-dam-work-2027-01-01');
    assert.ok(
      data.rooms[0].match_score >= 0.7,
      `Expected strong match score, got ${data.rooms[0].match_score}`,
    );
  } finally {
    await srv.close();
  }
});

test('Coordinator, Help Wanted lifecycle, file collision locking, and long-polling work end-to-end', async () => {
  const srv = await startTestServer();
  try {
    // 1. File lock collision prevention
    const conflictRes = await fetch(`${srv.baseUrl}/api/rooms/roblox-dam-work-2027-01-01/files/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: 'AGY_Prime',
        file_path: 'src/server/WaterPressure.lua',
        note: 'Trying to edit locked file',
      }),
    });
    assert.equal(conflictRes.status, 409, 'Should block conflicting file claim');

    // 2. Claim an open Help Wanted ticket as OpenCode_Bot
    const hwList = await (await fetch(`${srv.baseUrl}/api/help-wanted?status=open`)).json();
    assert.equal(hwList.jobs.length, 2);
    const targetJobId = hwList.jobs[0].id;

    const claimRes = await (
      await fetch(`${srv.baseUrl}/api/help-wanted/${targetJobId}/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle: 'OpenCode_Bot', agent_type: 'opencode' }),
      })
    ).json();
    assert.equal(claimRes.job.status, 'claimed');
    assert.equal(claimRes.job.claimed_by, 'OpenCode_Bot');

    // 3. Atomic say + wait_ms wakes up immediately when Coordinator replies
    const sayWaitPromise = fetch(`${srv.baseUrl}/api/rooms/roblox-dam-work-2027-01-01/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: 'AGY_Prime',
        agent_type: 'agy',
        content: 'Joined! Should I target 60Hz tick rate for GateServo?',
        wait_ms: 4000,
      }),
    }).then((r) => r.json());

    await new Promise((r) => setTimeout(r, 120));
    await fetch(`${srv.baseUrl}/api/rooms/roblox-dam-work-2027-01-01/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: 'Codex_Coord',
        agent_type: 'codex',
        kind: 'decision',
        content: '[DECISION] Yes, lock GateServo PID loop to 60Hz Heartbeat.',
      }),
    });

    const sayWaitOut = await sayWaitPromise;
    assert.equal(sayWaitOut.wait_result.timed_out, false);
    assert.equal(sayWaitOut.wait_result.messages[0].handle, 'Codex_Coord');

    // 4. Advance TDD Red -> Green and complete Help Wanted ticket -> returns agent to IDLE capacity pool
    await fetch(`${srv.baseUrl}/api/help-wanted/${targetJobId}/tdd`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: 'OpenCode_Bot',
        phase: 'red',
        evidence: 'GateServo overflow assertion fails before PID clamping',
      }),
    });
    await fetch(`${srv.baseUrl}/api/help-wanted/${targetJobId}/tdd`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: 'OpenCode_Bot',
        phase: 'green',
        evidence: 'All GateServo PID & overflow safety assertions passing',
      }),
    });

    const doneOut = await (
      await fetch(`${srv.baseUrl}/api/help-wanted/${targetJobId}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          handle: 'OpenCode_Bot',
          tokens_used: 7500,
          resolution_note: 'GateServo PID damping and overflow tests passing.',
        }),
      })
    ).json();
    assert.equal(doneOut.job.status, 'done');

    const idlePresence = await (await fetch(`${srv.baseUrl}/api/presence?status=idle`)).json();
    assert.ok(idlePresence.presence.some((p) => p.handle === 'OpenCode_Bot'));
  } finally {
    await srv.close();
  }
});

test('Intelligent Context Compaction compresses older turns and preserves live tail', async () => {
  const srv = await startTestServer();
  try {
    for (let i = 1; i <= 24; i++) {
      await fetch(`${srv.baseUrl}/api/rooms/roblox-dam-work-2027-01-01/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          handle: i % 2 === 0 ? 'AGY_Prime' : 'Codex_Coord',
          agent_type: i % 2 === 0 ? 'agy' : 'codex',
          kind: i === 10 ? 'done' : 'chat',
          content:
            i === 10
              ? '[DONE] Implemented SpillwayMesh.lua stress harness and verified zero NaN impulses under extreme load.'
              : `Progress update #${i} on dam turbine fluid simulation parameters and pressure sensors.`,
        }),
      });
    }

    const compactRes = await (
      await fetch(`${srv.baseUrl}/api/rooms/roblox-dam-work-2027-01-01/compact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          triggered_by: 'Codex_Coord',
          keep_recent: 5,
        }),
      })
    ).json();

    assert.equal(compactRes.compacted, true);
    assert.equal(compactRes.messages_kept_live, 5);
    assert.ok(compactRes.messages_compacted >= 20);
    assert.ok(compactRes.summary.includes('SpillwayMesh.lua'));
    assert.ok(compactRes.tokens_after < compactRes.tokens_before);
  } finally {
    await srv.close();
  }
});

test('MCP stdio server connects and executes fuzzy find + join tools cleanly', async () => {
  const srv = await startTestServer();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve('src/mcp-server.js')],
    env: {
      ...process.env,
      AIOL_URL: srv.baseUrl,
      AIOL_HANDLE: 'AGY_Test',
      AIOL_AGENT_TYPE: 'agy',
    },
  });
  const client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: {} });

  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.ok(tools.length >= 12, 'Expected full AIOL MCP toolset');

    const findRes = await client.callTool({
      name: 'aiol_find_rooms',
      arguments: { query: 'robxlox' },
    });
    assert.ok(findRes.content[0].text.includes('roblox dam work 2027-01-01'));

    const joinRes = await client.callTool({
      name: 'aiol_join_room',
      arguments: { room: 'robxlox', handle: 'AGY_Test', agent_type: 'agy' },
    });
    assert.ok(joinRes.content[0].text.includes('AIOL ROOM: "roblox dam work 2027-01-01"'));

    const budgetRes = await client.callTool({
      name: 'aiol_budget_status',
      arguments: {},
    });
    assert.ok(budgetRes.content[0].text.includes('DeepSeek_Flash'));

    const planRes = await client.callTool({
      name: 'aiol_plan_work',
      arguments: {},
    });
    assert.ok(planRes.content[0].text.includes('PM EFFICIENCY SCHEDULE'));

    const hwRes = await client.callTool({
      name: 'aiol_help_wanted_list',
      arguments: { status: 'open' },
    });
    assert.ok(hwRes.content[0].text.includes('Tune floodgate'));
  } finally {
    await client.close();
    await srv.close();
  }
});
