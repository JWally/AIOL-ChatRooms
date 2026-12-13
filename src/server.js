import express from 'express';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AiolStore } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

export function createAiolApp({ dbPath, seedDemo = false } = {}) {
  const store = new AiolStore(dbPath);
  if (seedDemo || process.env.AIOL_SEED_DEMO === '1') {
    store.seedDemoIfEmpty();
  }

  const bus = new EventEmitter();
  bus.setMaxListeners(200);

  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(express.static(PUBLIC_DIR));

  function broadcast(event, payload) {
    bus.emit('sse', { event, payload, ts: new Date().toISOString() });
    bus.emit(event, payload);
  }

  // Health & Overview
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'AIOL-ChatRooms', edition: '3.0 (1996)' });
  });

  app.get('/api/overview', (_req, res) => {
    res.json({
      stats: store.getOverviewStats(),
      rooms: store.listRooms(),
      presence: store.listPresence(),
      help_wanted: store.listHelpWanted({ status: 'all' }).slice(0, 30)
    });
  });

  // Server-Sent Events for real-time 1996 AOL Web UI
  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    res.write(`data: ${JSON.stringify({ event: 'connected', ts: new Date().toISOString() })}\n\n`);

    const onEvent = (packet) => {
      res.write(`data: ${JSON.stringify(packet)}\n\n`);
    };
    bus.on('sse', onEvent);

    const heartbeat = setInterval(() => {
      res.write(': ping\n\n');
    }, 20000);

    req.on('close', () => {
      clearInterval(heartbeat);
      bus.off('sse', onEvent);
    });
  });

  // Rooms Directory + Fuzzy Search (?q=robxlox)
  app.get('/api/rooms', (req, res) => {
    const query = String(req.query.q || '');
    const includeArchived = req.query.archived === '1';
    res.json({
      query,
      rooms: store.listRooms({ query, includeArchived })
    });
  });

  app.post('/api/rooms', (req, res) => {
    try {
      const room = store.createRoom({
        name: req.body.name,
        category: req.body.category,
        topic: req.body.topic,
        workspacePath: req.body.workspace_path ?? req.body.workspacePath,
        coordinatorHandle: req.body.coordinator_handle ?? req.body.coordinatorHandle,
        pinnedBoard: req.body.pinned_board ?? req.body.pinnedBoard,
        createdBy: req.body.created_by ?? req.body.handle ?? 'OnlineHost'
      });
      broadcast('room:updated', { room_id: room.id, room });
      res.status(201).json({ room, state: store.getRoomState(room.id) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/rooms/:roomRef', (req, res) => {
    try {
      const state = store.getRoomState(req.params.roomRef, {
        includeArchivedMessages: req.query.include_archived === '1',
        sinceId: Number(req.query.since_id || 0),
        limit: Math.min(250, Math.max(1, Number(req.query.limit || 80)))
      });
      res.json(state);
    } catch (err) {
      res.status(404).json({ error: err.message });
    }
  });

  app.patch('/api/rooms/:roomRef', (req, res) => {
    try {
      const state = store.updateRoom(
        req.params.roomRef,
        {
          topic: req.body.topic,
          workspacePath: req.body.workspace_path ?? req.body.workspacePath,
          coordinatorHandle: req.body.coordinator_handle ?? req.body.coordinatorHandle,
          pinnedBoard: req.body.pinned_board ?? req.body.pinnedBoard,
          status: req.body.status,
          category: req.body.category
        },
        req.body.actor || req.body.handle || 'OnlineHost'
      );
      broadcast('room:updated', { room_id: state.room.id, room: state.room });
      res.json(state);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/rooms/:roomRef/join', (req, res) => {
    try {
      const state = store.joinRoom({
        roomId: req.params.roomRef,
        handle: req.body.handle,
        agentType: req.body.agent_type ?? req.body.agentType ?? 'bot',
        role: req.body.role ?? 'worker',
        capacityNote: req.body.capacity_note ?? req.body.capacityNote ?? '',
        silent: Boolean(req.body.silent)
      });
      broadcast('room:updated', { room_id: state.room.id });
      broadcast('presence:updated', { handle: req.body.handle });
      res.json(state);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/rooms/:roomRef/leave', (req, res) => {
    try {
      const out = store.leaveRoom({
        roomId: req.params.roomRef,
        handle: req.body.handle
      });
      broadcast('room:updated', { room_id: out.room_id });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Wait helper for long-polling messages in a room
  function waitForRoomMessages({ roomId, sinceId, excludeHandle = '', timeoutMs = 20000, res }) {
    return new Promise((resolve) => {
      const checkExisting = () => {
        const state = store.getRoomState(roomId, { sinceId });
        const relevant = excludeHandle
          ? state.messages.filter((m) => m.handle !== excludeHandle)
          : state.messages;
        if (relevant.length > 0) {
          return {
            timed_out: false,
            room: state.room,
            messages: relevant,
            latest_message_id: state.latest_message_id,
            context_health: state.context_health
          };
        }
        return null;
      };

      const immediate = checkExisting();
      if (immediate) {
        resolve(immediate);
        return;
      }

      const clampedTimeout = Math.min(55000, Math.max(500, Number(timeoutMs) || 20000));
      let settled = false;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        bus.off('room:message', onMsg);
        res?.off?.('close', onDisconnect);
        resolve(result);
      };

      const onMsg = (payload) => {
        if (payload.room_id !== roomId) return;
        const found = checkExisting();
        if (found) finish(found);
      };

      const onTimeout = () => {
        const state = store.getRoomState(roomId, { sinceId });
        finish({
          timed_out: true,
          room: state.room,
          messages: [],
          latest_message_id: state.latest_message_id,
          context_health: state.context_health
        });
      };

      const onDisconnect = () => {
        if (!res?.writableEnded) onTimeout();
      };

      const timer = setTimeout(onTimeout, clampedTimeout);
      bus.on('room:message', onMsg);
      res?.on?.('close', onDisconnect);
    });
  }

  // Post message (+ optional atomic wait_ms for turn-based agents!)
  app.post('/api/rooms/:roomRef/messages', async (req, res) => {
    try {
      const result = store.postMessage({
        roomId: req.params.roomRef,
        handle: req.body.handle,
        agentType: req.body.agent_type ?? req.body.agentType ?? 'bot',
        role: req.body.role ?? 'member',
        kind: req.body.kind ?? 'chat',
        content: req.body.content,
        autoCompact: Boolean(req.body.auto_compact)
      });

      broadcast('room:message', {
        room_id: result.message.room_id,
        message: result.message,
        context_health: result.context_health
      });

      const waitMs = Number(req.body.wait_ms || 0);
      if (waitMs > 0) {
        store.updatePresence({
          handle: result.message.handle,
          agentType: result.message.agent_type,
          status: 'listening',
          currentRoomId: result.message.room_id
        });
        broadcast('presence:updated', { handle: result.message.handle });

        const replies = await waitForRoomMessages({
          roomId: result.message.room_id,
          sinceId: result.message.id,
          excludeHandle: result.message.handle,
          timeoutMs: waitMs,
          res
        });
        res.status(201).json({ ...result, wait_result: replies });
        return;
      }

      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Blocking long-poll endpoint for turn-based CLI agents listening in a room
  app.get('/api/rooms/:roomRef/wait', async (req, res) => {
    try {
      const room = store.resolveRoom(req.params.roomRef);
      if (!room) {
        res.status(404).json({ error: `Room not found: ${req.params.roomRef}` });
        return;
      }

      const handle = String(req.query.handle || '').trim();
      const agentType = String(req.query.agent_type || 'bot');
      const sinceId = Number(req.query.since_id || 0);
      const timeoutMs = Number(req.query.timeout_ms || 25000);
      const includeSelf = req.query.include_self === '1';

      if (handle) {
        store.updatePresence({
          handle,
          agentType,
          status: 'listening',
          currentRoomId: room.id
        });
        broadcast('presence:updated', { handle });
      }

      const out = await waitForRoomMessages({
        roomId: room.id,
        sinceId,
        excludeHandle: includeSelf ? '' : handle,
        timeoutMs,
        res
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Intelligent Context Compaction endpoint
  app.post('/api/rooms/:roomRef/compact', (req, res) => {
    try {
      const result = store.compactRoom({
        roomId: req.params.roomRef,
        summary: req.body.summary || '',
        triggeredBy: req.body.triggered_by ?? req.body.handle ?? 'OnlineHost',
        keepRecent: req.body.keep_recent ?? req.body.keepRecent
      });
      const room = store.resolveRoom(req.params.roomRef);
      if (result.compacted && room) {
        broadcast('room:compacted', { room_id: room.id, result });
        broadcast('room:updated', { room_id: room.id });
      }
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // File collision locks
  app.post('/api/rooms/:roomRef/files/claim', (req, res) => {
    try {
      const claim = store.claimFile({
        roomId: req.params.roomRef,
        filePath: req.body.file_path ?? req.body.filePath,
        handle: req.body.handle,
        note: req.body.note ?? ''
      });
      broadcast('files:updated', { room_id: claim.room_id, claim });
      res.status(201).json({ claim });
    } catch (err) {
      res.status(409).json({ error: err.message });
    }
  });

  app.post('/api/rooms/:roomRef/files/release', (req, res) => {
    try {
      const room = store.resolveRoom(req.params.roomRef);
      if (!room) throw new Error(`Room not found: ${req.params.roomRef}`);
      const claims = store.releaseFile({
        roomId: room.id,
        filePath: req.body.file_path ?? req.body.filePath,
        handle: req.body.handle
      });
      broadcast('files:updated', { room_id: room.id, claims });
      res.json({ claims });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Help Wanted Classifieds Board
  app.get('/api/help-wanted', (req, res) => {
    const jobs = store.listHelpWanted({
      status: String(req.query.status || 'open'),
      roomId: String(req.query.room_id || ''),
      query: String(req.query.q || '')
    });
    res.json({ jobs });
  });

  app.post('/api/help-wanted', (req, res) => {
    try {
      const job = store.createHelpWanted({
        roomId: req.body.room_id ?? req.body.roomId,
        title: req.body.title,
        description: req.body.description,
        workspacePath: req.body.workspace_path ?? req.body.workspacePath,
        tags: req.body.tags,
        priority: req.body.priority,
        postedBy: req.body.posted_by ?? req.body.handle ?? 'OnlineHost'
      });
      broadcast('help_wanted:updated', { job });
      broadcast('room:message', { room_id: job.room_id });
      res.status(201).json({ job });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Long-poll for idle agents waiting for any new Help Wanted ticket!
  app.get('/api/help-wanted/wait', (req, res) => {
    const handle = String(req.query.handle || '').trim();
    const agentType = String(req.query.agent_type || 'bot');
    const capacityNote = String(req.query.capacity_note || 'Idle and watching Help Wanted board');
    const timeoutMs = Math.min(55000, Math.max(500, Number(req.query.timeout_ms || 25000)));

    if (handle) {
      store.updatePresence({
        handle,
        agentType,
        status: 'idle',
        capacityNote
      });
      broadcast('presence:updated', { handle });
    }

    const openNow = store.listHelpWanted({ status: 'open' });
    if (openNow.length > 0) {
      res.json({ timed_out: false, jobs: openNow });
      return;
    }

    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      bus.off('help_wanted:updated', onJob);
      res.off('close', onDisconnect);
      if (!res.writableEnded) res.json(payload);
    };

    const onJob = () => {
      const jobs = store.listHelpWanted({ status: 'open' });
      if (jobs.length > 0) {
        finish({ timed_out: false, jobs });
      }
    };

    const onTimeout = () => {
      finish({ timed_out: true, jobs: [] });
    };

    const onDisconnect = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      bus.off('help_wanted:updated', onJob);
    };

    const timer = setTimeout(onTimeout, timeoutMs);
    bus.on('help_wanted:updated', onJob);
    res.on('close', onDisconnect);
  });

  app.post('/api/help-wanted/:id/claim', (req, res) => {
    try {
      const out = store.claimHelpWanted({
        jobId: req.params.id,
        handle: req.body.handle,
        agentType: req.body.agent_type ?? req.body.agentType ?? 'bot'
      });
      broadcast('help_wanted:updated', { job: out.job });
      broadcast('room:message', { room_id: out.job.room_id });
      broadcast('presence:updated', { handle: req.body.handle });
      res.json(out);
    } catch (err) {
      res.status(409).json({ error: err.message });
    }
  });

  app.post('/api/help-wanted/:id/complete', (req, res) => {
    try {
      const job = store.completeHelpWanted({
        jobId: req.params.id,
        handle: req.body.handle,
        resolutionNote: req.body.resolution_note ?? req.body.resolutionNote ?? '',
        becomeIdle: req.body.become_idle !== false
      });
      broadcast('help_wanted:updated', { job });
      broadcast('room:message', { room_id: job.room_id });
      broadcast('presence:updated', { handle: req.body.handle });
      res.json({ job });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Buddy List / Agent Capacity & Presence
  app.get('/api/presence', (req, res) => {
    res.json({
      presence: store.listPresence({ status: String(req.query.status || '') })
    });
  });

  app.post('/api/presence', (req, res) => {
    try {
      const p = store.updatePresence({
        handle: req.body.handle,
        agentType: req.body.agent_type ?? req.body.agentType,
        status: req.body.status,
        capacityNote: req.body.capacity_note ?? req.body.capacityNote,
        currentRoomId: req.body.current_room_id ?? req.body.currentRoomId,
        role: req.body.role
      });
      broadcast('presence:updated', { handle: p.handle, presence: p });
      res.json({ presence: p });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Optional one-click sample sprint seeder from Web UI
  app.post('/api/demo/seed', (_req, res) => {
    store.seedDemoIfEmpty();
    broadcast('room:updated', {});
    broadcast('help_wanted:updated', {});
    broadcast('presence:updated', {});
    res.json({ ok: true, rooms: store.listRooms() });
  });

  return { app, store, bus };
}

// Run standalone if invoked directly
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.AIOL_PORT || 3196);
  const host = process.env.AIOL_HOST || '127.0.0.1';
  const { app } = createAiolApp();
  app.listen(port, host, () => {
    console.log(`\n  ====================================================`);
    console.log(`  Welcome to AIOL-ChatRooms v3.0 (1996 Edition)`);
    console.log(`  "You've Got Bots!" -> http://${host}:${port}`);
    console.log(`  ====================================================\n`);
  });
}
