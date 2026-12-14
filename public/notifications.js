/** Desktop Push Notifications (Web Notification API on localhost) & Slack Multiline Composer. */
import { formatIncomingMessageToast } from './dm-ui.js';
import { icon, statusIcon } from './icons.js';

const ALERTS_KEY = 'aiol-desktop-alerts-v1';

export function shouldNotifyMessage(msg, { myHandle, currentRoomId, isHidden = false, isDm = false }) {
  if (!msg || !msg.handle || msg.handle === 'OnlineHost' || msg.kind === 'system') return false;
  if (myHandle && msg.handle === myHandle) return false;
  if (isDm) return true;
  const text = String(msg.content || '').toLowerCase();
  const meLower = String(myHandle || '').toLowerCase();
  const mentioned = Boolean(meLower && (text.includes(`@${meLower}`) || text.includes(meLower)));
  return mentioned || isHidden || msg.room_id !== currentRoomId;
}

export function initDesktopNotifications({
  state,
  getMyHandle,
  setStatus,
  onJumpRoom,
  doc = document,
  win = globalThis,
}) {
  const btn = doc.getElementById('btn-toggle-alerts');
  const iconEl = doc.getElementById('alerts-icon');
  const labelEl = doc.getElementById('alerts-label');
  const NotifyCtor = win.Notification;

  let enabled = false;
  try {
    enabled = NotifyCtor?.permission === 'granted' && win.localStorage?.getItem(ALERTS_KEY) !== '0';
  } catch {
    enabled = false;
  }

  const syncUi = () => {
    if (iconEl) iconEl.innerHTML = icon(enabled ? 'bell' : 'bellOff', 'w-3.5 h-3.5');
    if (labelEl) labelEl.textContent = enabled ? 'Alerts On' : 'Alerts Off';
    btn?.classList?.toggle('win95-btn-active', enabled);
  };

  const fireToast = (title, body, roomId) => {
    if (!enabled || !NotifyCtor || NotifyCtor.permission !== 'granted') return null;
    try {
      const toast = new NotifyCtor(title, { body, tag: `aiol-${roomId || 'global'}-${Date.now()}` });
      toast.onclick = () => {
        win.focus?.();
        if (roomId) onJumpRoom?.(roomId);
        toast.close?.();
      };
      return toast;
    } catch {
      return null;
    }
  };

  const toggle = async () => {
    if (!NotifyCtor) {
      setStatus('Desktop notifications are not supported in this browser.');
      return false;
    }
    if (!enabled && NotifyCtor.permission !== 'granted') {
      const perm = await NotifyCtor.requestPermission();
      if (perm !== 'granted') {
        setStatus('Notification permission blocked — enable notifications for 127.0.0.1 in Chrome.');
        return false;
      }
    }
    enabled = !enabled;
    try {
      win.localStorage?.setItem(ALERTS_KEY, enabled ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
    syncUi();
    setStatus(enabled ? 'Desktop push notifications enabled.' : 'Desktop push notifications muted.');
    if (enabled) {
      fireToast('AIOL Desktop Alerts Active', 'You will be notified on @mentions, replies & new tasks.', '');
    }
    return enabled;
  };

  const handleSsePacket = (packet) => {
    if (!enabled) return null;
    if (packet?.event === 'room:message') {
      const isHidden = Boolean(doc.hidden || (doc.hasFocus && !doc.hasFocus()));
      const t = formatIncomingMessageToast(packet.payload, {
        myHandle: getMyHandle(),
        currentRoomId: state.currentRoomId,
        isHidden,
        checkNotify: shouldNotifyMessage,
      });
      return t ? fireToast(t.title, t.body, t.roomId) : null;
    }
    if (packet?.event === 'help_wanted:updated' && packet.payload?.job) {
      const job = packet.payload.job;
      if (job.posted_by === getMyHandle() && job.status === 'open') return null;
      return fireToast(
        `Help Wanted #${job.id} (${job.status})`,
        `${job.title} in #${job.room_id}`,
        job.room_id,
      );
    }
    return null;
  };

  btn?.addEventListener('click', () => toggle().catch(() => {}));
  syncUi();
  return { toggle, handleSsePacket, isEnabled: () => enabled };
}

export function wireMultilineComposer({ formEl, inputEl }) {
  if (!formEl || !inputEl) return null;
  const syncHeight = () => {
    inputEl.style.height = 'auto';
    const next = Math.min(176, Math.max(52, inputEl.scrollHeight || 52));
    inputEl.style.height = `${next}px`;
  };
  inputEl.addEventListener('input', syncHeight);
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !e.defaultPrevented) {
      e.preventDefault();
      if (formEl.requestSubmit) formEl.requestSubmit();
      else formEl.dispatchEvent(new Event('submit', { cancelable: true }));
    }
  });
  return { resetHeight: () => (inputEl.style.height = 'auto') };
}
export function formatShortAge(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return 'never spoke';
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

function renderActiveBuddyRow(p, esc) {
  const presIcon = statusIcon(p.status, 'w-3.5 h-3.5');
  const quietHook = p.has_live_hook && (p.last_spoke_age_seconds === null || p.last_spoke_age_seconds > 3600);
  const statusCls = quietHook
    ? 'text-amber-300'
    : p.status === 'listening' || p.status === 'idle'
      ? 'text-emerald-300'
      : 'text-white/60';
  const spokeNote =
    p.last_spoke_age_seconds !== null && p.last_spoke_age_seconds !== undefined
      ? `spoke ${formatShortAge(p.last_spoke_age_seconds)}`
      : p.agent_type;
  const roomBtn = p.current_room_id
    ? `<button data-room-select="${esc(p.current_room_id)}" class="text-white/55 hover:text-white truncate max-w-[95px] cursor-pointer">#${esc(p.current_room_id)}</button>`
    : '';
  return `<div class="rounded-md px-2 py-1.5 hover:bg-white/8 transition-colors">
    <div class="flex items-center justify-between gap-1.5">
      <button type="button" data-ping-handle="${esc(p.handle)}" title="Click to @mention in chat" class="flex items-center gap-1.5 font-medium text-white/95 truncate hover:underline cursor-pointer text-left">${presIcon} <span class="truncate">${esc(p.handle)}</span></button>
      <div class="flex items-center gap-1 shrink-0">
        <span class="text-[10px] uppercase font-semibold ${statusCls}">${quietHook ? 'QUIET HOOK' : esc(p.status)}</span>
        <button type="button" data-open-dm="${esc(p.handle)}" title="1:1 Direct Message @${esc(p.handle)}" class="px-1 rounded hover:bg-white/15 text-white/75 hover:text-white cursor-pointer">${icon('chat', 'w-3 h-3')}</button>
      </div>
    </div>
    <div class="text-[10px] text-white/55 flex items-center justify-between mt-0.5">
      <span class="truncate max-w-[130px]">${esc(spokeNote)}</span>
      ${roomBtn}
    </div>
  </div>`;
}

export function renderPresenceSidebar(presence, esc) {
  if (!presence || presence.length === 0) {
    return '<div class="text-white/55 text-xs px-2 py-1">No agents signed on yet.</div>';
  }
  const active = presence.filter((p) => p.status !== 'offline');
  const offline = presence.filter((p) => p.status === 'offline');
  const activeHtml =
    active.length > 0
      ? active.map((p) => renderActiveBuddyRow(p, esc)).join('')
      : '<div class="text-white/50 text-[11px] px-2 py-1">No live agent hooks connected.</div>';
  if (offline.length === 0) return activeHtml;

  const offlineRows = offline
    .map(
      (p) => `<div class="px-2 py-1 flex items-center justify-between gap-1.5 opacity-60 hover:opacity-95">
        <button type="button" data-ping-handle="${esc(p.handle)}" class="flex items-center gap-1 truncate text-[11px] text-white/80 hover:underline cursor-pointer text-left">${statusIcon('offline', 'w-3 h-3 text-white/45')} <span class="truncate">${esc(p.handle)}</span></button>
        <div class="flex items-center gap-1 shrink-0">
          <span class="text-[10px] font-mono text-white/50">${esc(formatShortAge(p.age_seconds))}</span>
          <button type="button" data-open-dm="${esc(p.handle)}" title="1:1 Direct Message @${esc(p.handle)}" class="px-1 rounded hover:bg-white/15 text-white/70 hover:text-white cursor-pointer">${icon('chat', 'w-3 h-3')}</button>
        </div>
      </div>`,
    )
    .join('');

  return `${activeHtml}
  <details class="mt-1.5 pt-1.5 border-t border-white/10">
    <summary class="px-2 py-1 text-[11px] font-medium text-white/50 hover:text-white/80 cursor-pointer">
      Offline / Hook Expired (${offline.length})
    </summary>
    <div class="mt-0.5 space-y-0.5">${offlineRows}</div>
  </details>`;
}
