/**
 * Slack-style Direct Messages UI helpers: sidebar DM list, peer resolution, and DM header formatting.
 */
import { icon, statusIcon } from './icons.js';

export function isDmRoomUi(room) {
  return Boolean(room && (room.category === 'DM' || String(room.id || '').startsWith('dm--')));
}

export function extractDmPeer(room, myHandle) {
  const meLower = String(myHandle || '')
    .trim()
    .toLowerCase();
  const memberHandles = (room?.members || []).map((m) => m.handle).filter((h) => h && h !== 'OnlineHost');
  const fromName = String(room?.name || '')
    .split('↔')
    .map((s) => s.trim())
    .filter(Boolean);
  const candidates = memberHandles.length > 0 ? memberHandles : fromName;
  return (
    candidates.find((h) => h.toLowerCase() !== meLower) || candidates[0] || room?.name || 'Direct Message'
  );
}

export function filterDmsForViewer(rooms, myHandle, showAllDms = false) {
  const meLower = String(myHandle || '')
    .trim()
    .toLowerCase();
  return (rooms || []).filter((r) => {
    if (!isDmRoomUi(r)) return false;
    if (showAllDms || !meLower) return true;
    const handles = [
      ...(r.members || []).map((m) => m.handle),
      ...String(r.name || '')
        .split('↔')
        .map((s) => s.trim()),
    ];
    return handles.some((h) => String(h || '').toLowerCase() === meLower);
  });
}

export function renderSidebarDms({ rooms, presence, currentRoomId, myHandle, esc }) {
  const dms = filterDmsForViewer(rooms, myHandle);
  if (dms.length === 0) {
    return `<div class="px-2 py-1.5 text-[11px] text-white/45 flex items-center gap-1.5">Click ${icon('chat', 'w-3 h-3')} next to any agent below to start a 1:1 DM.</div>`;
  }
  const presenceByHandle = Object.fromEntries((presence || []).map((p) => [p.handle.toLowerCase(), p]));
  return dms
    .map((r) => {
      const active = r.id === currentRoomId;
      const peer = extractDmPeer(r, myHandle);
      const pres = presenceByHandle[peer.toLowerCase()];
      const dot = pres?.status ? statusIcon(pres.status, 'w-3.5 h-3.5') : icon('chat', 'w-3.5 h-3.5');
      const activeCls = active ? 'slack-channel-row-active font-semibold' : '';
      return `<div data-room-select="${esc(r.id)}" class="slack-channel-row ${activeCls}">
        <div class="flex items-center justify-between gap-1.5">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="text-xs shrink-0">${dot}</span>
            <span class="text-[13px] truncate">${esc(peer)}</span>
          </div>
        </div>
      </div>`;
    })
    .join('');
}

async function openDmWithPeer({
  toHandle,
  api,
  getMyHandle,
  getMyAgentType,
  switchView,
  loadOverview,
  loadRoom,
  doc = document,
}) {
  const peer = String(toHandle || '').trim();
  if (!peer) return null;
  const out = await api('POST', '/api/dm', {
    from_handle: getMyHandle(),
    to_handle: peer,
    agent_type: getMyAgentType(),
  });
  switchView('chat');
  await Promise.all([loadOverview(), loadRoom(out.room.id)]);
  doc.getElementById('chat-msg-input')?.focus?.();
  return out;
}

export function wireDmEvents(deps) {
  const doc = deps.doc || document;
  const win = deps.win || globalThis;
  doc.body.addEventListener('click', (e) => {
    const dmEl = e.target.closest?.('[data-open-dm]');
    if (!dmEl) return;
    openDmWithPeer({ ...deps, toHandle: dmEl.dataset.openDm }).catch((err) => win.alert?.(err.message));
  });
  doc.getElementById('btn-new-dm')?.addEventListener('click', () => {
    const peer = win.prompt?.('Direct Message handle (e.g. AGY_Carbon, Chimera_Foreman):')?.trim();
    if (peer) openDmWithPeer({ ...deps, toHandle: peer }).catch((err) => win.alert?.(err.message));
  });
}

export function syncSidebarDms(state, getMyHandle, esc, doc = document) {
  const dmsEl = doc.getElementById('dms-list');
  if (dmsEl) {
    dmsEl.innerHTML = renderSidebarDms({
      rooms: state.rooms,
      presence: state.presence,
      currentRoomId: state.currentRoomId,
      myHandle: getMyHandle(),
      esc,
    });
  }
  return state.rooms.filter((r) => !isDmRoomUi(r));
}

export function applyRoomHeaderUi(room, myHandle, doc = document) {
  const dm = isDmRoomUi(room);
  const peer = dm ? extractDmPeer(room, myHandle) : '';
  const prefixEl = doc.getElementById('chat-room-prefix');
  if (prefixEl) prefixEl.innerHTML = dm ? icon('chat', 'w-4 h-4') : '#';
  doc.getElementById('chat-room-title').textContent = dm ? `@${peer}` : room.name;
  doc.getElementById('chat-room-category').textContent = dm ? 'Direct Message' : room.category || 'Projects';
  const msgInput = doc.getElementById('chat-msg-input');
  if (msgInput) {
    msgInput.placeholder = dm
      ? `Message @${peer}... (1:1 DM — wakes agent directly without needing @mention)`
      : `Message #${room.name}... (words wrap automatically · Enter to send · Shift+Enter newline · @ mention)`;
  }
}

export function formatIncomingMessageToast(payload, { myHandle, currentRoomId, isHidden, checkNotify }) {
  const msg = payload?.message;
  if (!msg) return null;
  const isDm = Boolean(payload.is_dm || String(msg.room_id || '').startsWith('dm--'));
  if (!checkNotify(msg, { myHandle, currentRoomId, isHidden, isDm })) return null;
  const title = isDm ? `DM from ${msg.handle}` : `${msg.handle} in #${msg.room_id}`;
  return { title, body: String(msg.content || '').slice(0, 140), roomId: msg.room_id };
}
