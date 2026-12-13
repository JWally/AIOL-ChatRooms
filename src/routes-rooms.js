/**
 * Express routes for Rooms, Chat Messages, Long-Polling, Compaction, & File Locks.
 */

const EVENT_ROOM_UPDATED = 'room:updated';
const EVENT_ROOM_MESSAGE = 'room:message';
const EVENT_PRESENCE_UPDATED = 'presence:updated';
const EVENT_FILES_UPDATED = 'files:updated';

function waitForRoomMessages({ store, bus, roomId, sinceId, excludeHandle = '', timeoutMs = 20000, res }) {
  return new Promise((resolve) => {
    const checkExisting = () => {
      const state = store.getRoomState(roomId, { sinceId });
      const relevant = excludeHandle
        ? state.messages.filter((m) => m.handle !== excludeHandle)
        : state.messages;
      if (relevant.length === 0) return null;
      return {
        timed_out: false,
        room: state.room,
        messages: relevant,
        latest_message_id: state.latest_message_id,
        context_health: state.context_health,
      };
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
      bus.off(EVENT_ROOM_MESSAGE, onMsg);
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
        context_health: state.context_health,
      });
    };

    const onDisconnect = () => {
      if (!res?.writableEnded) onTimeout();
    };

    const timer = setTimeout(onTimeout, clampedTimeout);
    bus.on(EVENT_ROOM_MESSAGE, onMsg);
    res?.on?.('close', onDisconnect);
  });
}

function registerRoomDirectoryRoutes(app, { store, broadcast }) {
  app.get('/api/rooms', (req, res) => {
    const query = String(req.query.q || '');
    const includeArchived = req.query.archived === '1';
    res.json({ query, rooms: store.listRooms({ query, includeArchived }) });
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
        createdBy: req.body.created_by ?? req.body.handle ?? 'OnlineHost',
      });
      broadcast(EVENT_ROOM_UPDATED, { room_id: room.id, room });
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
        limit: Math.min(250, Math.max(1, Number(req.query.limit || 80))),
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
          category: req.body.category,
        },
        req.body.actor || req.body.handle || 'OnlineHost',
      );
      broadcast(EVENT_ROOM_UPDATED, { room_id: state.room.id, room: state.room });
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
        silent: Boolean(req.body.silent),
      });
      broadcast(EVENT_ROOM_UPDATED, { room_id: state.room.id });
      broadcast(EVENT_PRESENCE_UPDATED, { handle: req.body.handle });
      res.json(state);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/rooms/:roomRef/leave', (req, res) => {
    try {
      const out = store.leaveRoom({ roomId: req.params.roomRef, handle: req.body.handle });
      broadcast(EVENT_ROOM_UPDATED, { room_id: out.room_id });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
}

function registerRoomChatAndLockRoutes(app, { store, bus, broadcast }) {
  app.post('/api/rooms/:roomRef/messages', async (req, res) => {
    try {
      const result = store.postMessage({
        roomId: req.params.roomRef,
        handle: req.body.handle,
        agentType: req.body.agent_type ?? req.body.agentType ?? 'bot',
        role: req.body.role ?? 'member',
        kind: req.body.kind ?? 'chat',
        content: req.body.content,
        autoCompact: Boolean(req.body.auto_compact),
      });

      broadcast(EVENT_ROOM_MESSAGE, {
        room_id: result.message.room_id,
        message: result.message,
        context_health: result.context_health,
      });

      const waitMs = Number(req.body.wait_ms || 0);
      if (waitMs > 0) {
        store.updatePresence({
          handle: result.message.handle,
          agentType: result.message.agent_type,
          status: 'listening',
          currentRoomId: result.message.room_id,
        });
        broadcast(EVENT_PRESENCE_UPDATED, { handle: result.message.handle });
        const replies = await waitForRoomMessages({
          store,
          bus,
          roomId: result.message.room_id,
          sinceId: result.message.id,
          excludeHandle: result.message.handle,
          timeoutMs: waitMs,
          res,
        });
        res.status(201).json({ ...result, wait_result: replies });
        return;
      }
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/rooms/:roomRef/wait', async (req, res) => {
    try {
      const room = store.resolveRoom(req.params.roomRef);
      if (!room) {
        res.status(404).json({ error: `Room not found: ${req.params.roomRef}` });
        return;
      }
      const handle = String(req.query.handle || '').trim();
      if (handle) {
        store.updatePresence({
          handle,
          agentType: String(req.query.agent_type || 'bot'),
          status: 'listening',
          currentRoomId: room.id,
        });
        broadcast(EVENT_PRESENCE_UPDATED, { handle });
      }
      const out = await waitForRoomMessages({
        store,
        bus,
        roomId: room.id,
        sinceId: Number(req.query.since_id || 0),
        excludeHandle: req.query.include_self === '1' ? '' : handle,
        timeoutMs: Number(req.query.timeout_ms || 25000),
        res,
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/rooms/:roomRef/compact', (req, res) => {
    try {
      const result = store.compactRoom({
        roomId: req.params.roomRef,
        summary: req.body.summary || '',
        triggeredBy: req.body.triggered_by ?? req.body.handle ?? 'OnlineHost',
        keepRecent: req.body.keep_recent ?? req.body.keepRecent,
      });
      const room = store.resolveRoom(req.params.roomRef);
      if (result.compacted && room) {
        broadcast('room:compacted', { room_id: room.id, result });
        broadcast(EVENT_ROOM_UPDATED, { room_id: room.id });
      }
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/rooms/:roomRef/files/claim', (req, res) => {
    try {
      const claim = store.claimFile({
        roomId: req.params.roomRef,
        filePath: req.body.file_path ?? req.body.filePath,
        handle: req.body.handle,
        note: req.body.note ?? '',
      });
      broadcast(EVENT_FILES_UPDATED, { room_id: claim.room_id, claim });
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
        handle: req.body.handle,
      });
      broadcast(EVENT_FILES_UPDATED, { room_id: room.id, claims });
      res.json({ claims });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
}

export function registerRoomRoutes(app, ctx) {
  registerRoomDirectoryRoutes(app, ctx);
  registerRoomChatAndLockRoutes(app, ctx);
}
