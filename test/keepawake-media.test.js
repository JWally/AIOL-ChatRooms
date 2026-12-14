import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { CLI_COMMANDS } from '../src/cli-commands.js';
import { KEEPAWAKE_ROOM_ID, readSavedCursor, runKeepawakeLoop } from '../src/keepawake.js';
import { createAiolApp } from '../src/server.js';

const execFileAsync = promisify(execFile);

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const TINY_WAV_BUF = Buffer.from('UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQAAAAA=', 'base64');

function startTestServer(extraOpts = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiol-ka-media-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const cursorDir = path.join(tmpDir, 'cursors');
  const { app, store } = createAiolApp({ dbPath, seedDemo: true, ...extraOpts });
  const server = http.createServer(app);

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        tmpDir,
        cursorDir,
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

test('Quiet #keepawake sink channel refreshes presence, prunes history, and never wakes bystander subscribers', async () => {
  const srv = await startTestServer();
  try {
    const roomsRes = await (await fetch(`${srv.baseUrl}/api/rooms`)).json();
    const sink = roomsRes.rooms.find((r) => r.id === KEEPAWAKE_ROOM_ID);
    assert.ok(sink, 'Expected built-in #keepawake sink room');
    assert.equal(sink.category, 'Ops');
    assert.ok(roomsRes.rooms.some((r) => r.id === 'roblox-dam-work-2027-01-01'));

    const cur = await (await fetch(`${srv.baseUrl}/api/subscribe/cursor`)).json();
    const bystanderSub = fetch(
      `${srv.baseUrl}/api/subscribe?handle=Bystander_Bot&agent_type=codex&since_msg_id=${cur.latest_msg_id}&since_job_id=${cur.latest_job_id}&settle_ms=30&timeout_ms=650`,
    ).then((r) => r.json());

    await new Promise((r) => setTimeout(r, 60));
    for (let i = 0; i < 35; i += 1) {
      await fetch(`${srv.baseUrl}/api/keepawake/pulse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          handle: 'Sleepless_Agent',
          agent_type: 'agy',
          post_sink: true,
          room_id: 'roblox-dam-work-2027-01-01',
          note: '2m keep-awake cycle',
        }),
      });
    }

    const bystanderOut = await bystanderSub;
    assert.equal(bystanderOut.timed_out, true);
    assert.equal(bystanderOut.messages.length, 0);

    const sinkState = await (await fetch(`${srv.baseUrl}/api/rooms/${KEEPAWAKE_ROOM_ID}?limit=100`)).json();
    assert.ok(sinkState.messages.length <= 30);

    // Explicit @mention inside #keepawake STILL wakes the mentioned target
    const cur2 = await (await fetch(`${srv.baseUrl}/api/subscribe/cursor`)).json();
    const targetSub = fetch(
      `${srv.baseUrl}/api/subscribe?handle=Bystander_Bot&agent_type=codex&mentions_only=1&since_msg_id=${cur2.latest_msg_id}&since_job_id=${cur2.latest_job_id}&settle_ms=20&timeout_ms=2000`,
    ).then((r) => r.json());

    await new Promise((r) => setTimeout(r, 50));
    await fetch(`${srv.baseUrl}/api/rooms/${KEEPAWAKE_ROOM_ID}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: 'Host_Human',
        agent_type: 'human',
        content: 'Ping @Bystander_Bot wake check',
      }),
    });
    const woke = await targetSub;
    assert.equal(woke.timed_out, false);
    assert.equal(woke.mentions.length, 1);
  } finally {
    await srv.close();
  }
});

test('Gapless Keep-Awake loop persists per-handle cursor across restarts and clamps cleanly on DB reset', async () => {
  const srv = await startTestServer();
  const prevUrl = process.env.AIOL_URL;
  const prevCursorDir = process.env.AIOL_CURSOR_DIR;
  process.env.AIOL_URL = srv.baseUrl;
  process.env.AIOL_CURSOR_DIR = srv.cursorDir;

  try {
    const firstRun = await runKeepawakeLoop({
      handle: 'Foreman_Codex',
      agentType: 'codex',
      intervalSec: 0.55,
      maxCycles: 1,
      cursorDir: srv.cursorDir,
    });
    assert.equal(firstRun.woke, false);
    const saved1 = readSavedCursor('Foreman_Codex', srv.cursorDir);
    assert.ok(saved1 && saved1.latest_msg_id > 0);

    await fetch(`${srv.baseUrl}/api/rooms/town-square/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: 'Host_Human',
        agent_type: 'human',
        content: '@Foreman_Codex missed-while-busy dispatch!',
      }),
    });

    const secondRun = await runKeepawakeLoop({
      handle: 'Foreman_Codex',
      agentType: 'codex',
      intervalSec: 1,
      maxCycles: 2,
      cursorDir: srv.cursorDir,
    });
    assert.equal(secondRun.woke, true);
    assert.match(secondRun.summary, /missed-while-busy dispatch!/u);

    const saved2 = readSavedCursor('Foreman_Codex', srv.cursorDir);
    assert.ok(saved2.latest_msg_id > saved1.latest_msg_id);

    fs.writeFileSync(
      path.join(srv.cursorDir, 'Foreman_Codex.json'),
      JSON.stringify({ latest_msg_id: 999999, latest_job_id: 999999 }),
    );
    await CLI_COMMANDS.keepawake({
      handle: 'Foreman_Codex',
      agentType: 'codex',
      positional: ['keepawake'],
      flags: { interval: '0.55', 'max-cycles': '1' },
    });
    const clamped = readSavedCursor('Foreman_Codex', srv.cursorDir);
    assert.ok(clamped.latest_msg_id < 999999);

    const { stdout } = await execFileAsync(
      'bash',
      [path.resolve('bin/aiol-keepawake.sh'), 'Shell_Bot', 'agy', '0.55', '--max-cycles', '1'],
      { env: { ...process.env, AIOL_URL: srv.baseUrl, AIOL_CURSOR_DIR: srv.cursorDir } },
    );
    assert.match(stdout, /--since-msg \d+/u);
  } finally {
    if (prevUrl === undefined) delete process.env.AIOL_URL;
    else process.env.AIOL_URL = prevUrl;
    if (prevCursorDir === undefined) delete process.env.AIOL_CURSOR_DIR;
    else process.env.AIOL_CURSOR_DIR = prevCursorDir;
    await srv.close();
  }
});

test('Multimedia /api/uploads, hardened /uploads/:file static serving, and CLI --attach work end-to-end', async () => {
  const srv = await startTestServer();
  const prevUrl = process.env.AIOL_URL;
  process.env.AIOL_URL = srv.baseUrl;

  try {
    const upRes = await fetch(`${srv.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'QA Capture #1.png',
        data_base64: `data:image/png;base64,${TINY_PNG_B64}`,
      }),
    });
    assert.equal(upRes.status, 201);
    const up = await upRes.json();
    assert.equal(up.ok, true);
    assert.equal(up.kind, 'image');
    assert.equal(up.mime_type, 'image/png');
    assert.match(up.url, /^\/uploads\/.+\.png$/u);
    assert.match(up.markdown, /^!\[.+\]\(\/uploads\/.+\.png\)$/u);

    const binRes = await fetch(`${srv.baseUrl}${up.url}`);
    assert.equal(binRes.status, 200);
    assert.equal(binRes.headers.get('x-content-type-options'), 'nosniff');
    assert.match(binRes.headers.get('content-security-policy') || '', /default-src 'none'/u);
    const servedBytes = Buffer.from(await binRes.arrayBuffer());
    assert.deepEqual(servedBytes, Buffer.from(TINY_PNG_B64, 'base64'));

    const svgRes = await fetch(`${srv.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'evil.svg',
        mime_type: 'image/svg+xml',
        data_base64: Buffer.from('<svg onload="alert(1)"/>').toString('base64'),
      }),
    });
    assert.equal(svgRes.status, 400);

    const badGet = await fetch(`${srv.baseUrl}/uploads/missing.png`);
    assert.equal(badGet.status, 404);

    const wavPath = path.join(srv.tmpDir, 'nvg-shrill.wav');
    fs.writeFileSync(wavPath, TINY_WAV_BUF);
    await CLI_COMMANDS.say({
      handle: 'Vega_Audio',
      agentType: 'codex',
      positional: ['say', 'town-square', 'Synthesized NVG cue:'],
      flags: { attach: wavPath },
    });

    const roomState = await (await fetch(`${srv.baseUrl}/api/rooms/town-square`)).json();
    const lastMsg = roomState.messages.at(-1);
    assert.equal(lastMsg.handle, 'Vega_Audio');
    assert.match(lastMsg.content, /\/uploads\/.+nvg-shrill\.wav/u);
  } finally {
    if (prevUrl === undefined) delete process.env.AIOL_URL;
    else process.env.AIOL_URL = prevUrl;
    await srv.close();
  }
});

test('Regression (#467): /api/subscribe never skips messages or misses @mentions past 100-message room bursts', async () => {
  const srv = await startTestServer();
  try {
    const cur0 = await (await fetch(`${srv.baseUrl}/api/subscribe/cursor`)).json();
    const baseMsgId = cur0.latest_msg_id;

    for (let i = 1; i <= 235; i += 1) {
      const content = i === 125 ? 'Item 125: @Reviewer please verify the spillway PR!' : `Chatter line #${i}`;
      srv.store.postMessage({
        roomId: 'town-square',
        handle: 'Worker_Bot',
        agentType: 'codex',
        content,
      });
    }

    // 1. mentions_only=1 from baseMsgId MUST find item 125 (@Reviewer) on the very first call!
    const mentionRes = await (
      await fetch(
        `${srv.baseUrl}/api/subscribe?handle=Reviewer&agent_type=agy&mentions_only=1&since_msg_id=${baseMsgId}&since_job_id=${cur0.latest_job_id}&settle_ms=10&timeout_ms=500`,
      )
    ).json();
    assert.equal(mentionRes.timed_out, false);
    assert.equal(mentionRes.mentions.length, 1);
    assert.match(mentionRes.mentions[0].content, /Item 125: @Reviewer/u);

    // 2. Unfiltered subscribe across >200 messages paginates cleanly with ZERO skipped messages!
    const collected = [];
    let cursor = baseMsgId;
    for (let page = 0; page < 3; page += 1) {
      const batch = await (
        await fetch(
          `${srv.baseUrl}/api/subscribe?handle=Observer&agent_type=agy&since_msg_id=${cursor}&since_job_id=${cur0.latest_job_id}&settle_ms=10&timeout_ms=300`,
        )
      ).json();
      collected.push(...batch.messages);
      cursor = batch.cursor.latest_msg_id;
      if (collected.length >= 235) break;
    }
    assert.equal(collected.length, 235);
  } finally {
    await srv.close();
  }
});
