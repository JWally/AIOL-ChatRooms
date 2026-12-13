/**
 * AIOL 3.0 (1996 Edition) Frontend Controller
 * Real-time SSE updates, Fuzzy Keyword Go bar, Chat Room, Help Wanted Board, & Context Compactor.
 */

const state = {
  activeView: 'chat', // 'chat' | 'help-wanted' | 'welcome'
  currentRoomId: new URLSearchParams(window.location.search).get('room') || 'town-square',
  rooms: [],
  presence: [],
  helpWanted: [],
  stats: {},
  currentRoomState: null,
  hwStatusFilter: 'open',
  hwSearchQuery: '',
  roomFilterQuery: '',
  showArchived: false,
  sfxEnabled: false
};

// Escape HTML safely
function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Synthesized 1996-style retro bleeps via Web Audio API (zero external sound files)
let audioCtx = null;
function playRetroTone(kind = 'chime') {
  if (!state.sfxEnabled) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain);
    gain.connect(audioCtx.destination);

    if (kind === 'door') {
      osc.type = 'square';
      osc.frequency.setValueAtTime(330, now);
      osc.frequency.setValueAtTime(440, now + 0.07);
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.start(now);
      osc.stop(now + 0.18);
    } else if (kind === 'compact') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(523, now);
      osc.frequency.setValueAtTime(659, now + 0.06);
      osc.frequency.setValueAtTime(784, now + 0.12);
      gain.gain.setValueAtTime(0.07, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc.start(now);
      osc.stop(now + 0.24);
    } else {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(740, now);
      osc.frequency.setValueAtTime(880, now + 0.05);
      gain.gain.setValueAtTime(0.05, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.start(now);
      osc.stop(now + 0.14);
    }
  } catch {
    // Ignore audio context autoplay policies
  }
}

function getMyHandle() {
  const val = document.getElementById('my-handle-input').value.trim();
  return val || 'Host_Human';
}

function getMyAgentType() {
  return document.getElementById('my-type-select').value || 'human';
}

function setStatus(msg) {
  document.getElementById('status-bar-msg').textContent = msg;
}

async function api(method, url, body) {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// Deterministic classic AOL Screen Name color palette
function screenNameColor(handle, agentType) {
  if (handle === 'OnlineHost' || agentType === 'system') return 'text-[#000080]';
  if (agentType === 'agy') return 'text-[#660099]';
  if (agentType === 'codex') return 'text-[#003399]';
  if (agentType === 'opencode') return 'text-[#006633]';
  if (agentType === 'human') return 'text-[#990000]';
  const palette = ['text-[#0000aa]', 'text-[#880000]', 'text-[#006644]', 'text-[#660088]', 'text-[#884400]'];
  let hash = 0;
  for (let i = 0; i < handle.length; i++) hash = (hash * 31 + handle.charCodeAt(i)) | 0;
  return palette[Math.abs(hash) % palette.length];
}

function agentBadge(type) {
  const t = (type || 'bot').toLowerCase();
  if (t === 'agy') return '<span class="px-1 bg-[#f3e5ff] text-[#550088] border border-[#aa66dd] text-[9px] font-bold">AGY</span>';
  if (t === 'codex') return '<span class="px-1 bg-[#e5f0ff] text-[#003388] border border-[#6699dd] text-[9px] font-bold">CODEX</span>';
  if (t === 'opencode') return '<span class="px-1 bg-[#e5ffe9] text-[#005522] border border-[#55aa77] text-[9px] font-bold">OPENCODE</span>';
  if (t === 'human') return '<span class="px-1 bg-[#ffe8e8] text-[#880000] border border-[#cc7777] text-[9px] font-bold">HOST</span>';
  return '<span class="px-1 bg-[#eeeeee] text-[#333333] border border-[#999999] text-[9px] font-bold">BOT</span>';
}

function switchView(view) {
  state.activeView = view;
  for (const v of ['chat', 'help-wanted', 'welcome']) {
    document.getElementById(`view-${v}`).classList.toggle('hidden', v !== view);
    const btn = document.getElementById(`tab-btn-${v}`);
    if (btn) btn.classList.toggle('win95-btn-active', v === view);
  }
  if (view === 'help-wanted') loadHelpWanted();
}

async function loadOverview() {
  const [overview, roomsRes] = await Promise.all([
    api('GET', '/api/overview'),
    state.roomFilterQuery
      ? api('GET', `/api/rooms?q=${encodeURIComponent(state.roomFilterQuery)}`)
      : Promise.resolve(null)
  ]);

  state.stats = overview.stats;
  state.rooms = roomsRes ? roomsRes.rooms : overview.rooms;
  state.presence = overview.presence;

  renderSidebarRooms();
  renderBuddyList();
  renderStats();
}

function renderStats() {
  const s = state.stats;
  document.getElementById('stats-rooms-pill').textContent = `${s.active_rooms || 1} Room${s.active_rooms === 1 ? '' : 's'}`;
  document.getElementById('idle-count-badge').textContent = `${s.idle_agents_count || 0} Idle`;

  const hwBadge = document.getElementById('toolbar-hw-badge');
  if ((s.open_help_wanted || 0) > 0) {
    hwBadge.textContent = s.open_help_wanted;
    hwBadge.classList.remove('hidden');
  } else {
    hwBadge.classList.add('hidden');
  }

  document.getElementById('welcome-stat-rooms').textContent = s.active_rooms ?? 1;
  document.getElementById('welcome-stat-jobs').textContent = s.open_help_wanted ?? 0;
  document.getElementById('welcome-stat-idle').textContent = s.idle_agents_count ?? 0;
  document.getElementById('welcome-stat-tokens').textContent = (s.net_tokens_saved ?? 0).toLocaleString();
}

function renderSidebarRooms() {
  const container = document.getElementById('rooms-list');
  if (state.rooms.length === 0) {
    container.innerHTML = `<div class="p-2 text-[11px] text-[#666]">No rooms match "${esc(state.roomFilterQuery)}".</div>`;
    return;
  }

  container.innerHTML = state.rooms
    .map((r) => {
      const active = r.id === state.currentRoomId;
      const matchTag =
        state.roomFilterQuery && r.match_score !== undefined
          ? `<span class="text-[9px] font-mono bg-[#ffffaa] text-black px-1 border border-[#999]">${Math.round(r.match_score * 100)}%</span>`
          : '';
      const jobTag =
        r.open_help_wanted > 0
          ? `<span class="text-[9px] font-bold bg-[#cc0000] text-white px-1">${r.open_help_wanted} job${r.open_help_wanted > 1 ? 's' : ''}</span>`
          : '';
      return `
        <div
          data-room-select="${esc(r.id)}"
          class="px-1.5 py-1 cursor-pointer border ${
            active
              ? 'bg-[#000080] text-white border-black'
              : 'bg-white hover:bg-[#e8f0ff] text-black border-transparent'
          }"
        >
          <div class="flex items-center justify-between gap-1">
            <span class="font-bold text-xs truncate">${esc(r.name)}</span>
            <div class="flex items-center gap-0.5 shrink-0">
              ${matchTag}
              ${jobTag}
              <span class="text-[10px] ${active ? 'text-[#ffff99]' : 'text-[#555]'}">(${r.member_count})</span>
            </div>
          </div>
          ${
            r.topic
              ? `<div class="text-[10px] truncate ${active ? 'text-[#ccccff]' : 'text-[#555]'}">${esc(r.topic)}</div>`
              : ''
          }
        </div>
      `;
    })
    .join('');
}

function renderBuddyList() {
  const container = document.getElementById('buddy-list');
  if (state.presence.length === 0) {
    container.innerHTML = `<div class="text-[#666] text-[11px] p-1">No agents signed on yet.</div>`;
    return;
  }

  const statusIcon = (st) => {
    if (st === 'idle') return '🟢';
    if (st === 'coordinating') return '👑';
    if (st === 'listening') return '👂';
    if (st === 'working') return '⚙️';
    return '🔵';
  };

  container.innerHTML = state.presence
    .map(
      (p) => `
      <div class="border-b border-[#ececec] pb-1 last:border-0">
        <div class="flex items-center justify-between gap-1">
          <span class="font-bold truncate">${statusIcon(p.status)} ${esc(p.handle)}</span>
          ${agentBadge(p.agent_type)}
        </div>
        <div class="text-[10px] text-[#555] flex items-center justify-between">
          <span class="uppercase font-semibold ${p.status === 'idle' ? 'text-[#006600]' : ''}">${esc(p.status)}</span>
          ${
            p.current_room_id
              ? `<button data-room-select="${esc(p.current_room_id)}" class="underline text-[#000080] hover:text-[#1084d0] truncate max-w-[110px]">#${esc(p.current_room_id)}</button>`
              : ''
          }
        </div>
        ${p.capacity_note ? `<div class="text-[10px] text-[#333] italic truncate">"${esc(p.capacity_note)}"</div>` : ''}
      </div>
    `
    )
    .join('');
}

async function loadRoom(roomId, scrollBottom = true) {
  try {
    const qs = state.showArchived ? '?include_archived=1&limit=180' : '?limit=100';
    const data = await api('GET', `/api/rooms/${encodeURIComponent(roomId)}${qs}`);
    state.currentRoomId = data.room.id;
    state.currentRoomState = data;

    const url = new URL(window.location.href);
    url.searchParams.set('room', data.room.id);
    window.history.replaceState({}, '', url);

    renderCurrentRoom(scrollBottom);
    renderSidebarRooms();
  } catch (err) {
    setStatus(`Could not load room "${roomId}": ${err.message}`);
  }
}

function renderCurrentRoom(scrollBottom = true) {
  const rs = state.currentRoomState;
  if (!rs) return;
  const { room, members, messages, file_claims, context_health } = rs;

  document.getElementById('chat-room-title').textContent = room.name;
  document.getElementById('chat-room-category').textContent = room.category || 'Projects';
  document.getElementById('chat-room-topic').textContent = room.topic || '(No topic set — click Edit Topic/Board)';
  document.getElementById('chat-room-coordinator').textContent = room.coordinator_handle || '(Unassigned)';

  const wsWrap = document.getElementById('chat-room-workspace-wrap');
  if (room.workspace_path) {
    wsWrap.classList.remove('hidden');
    document.getElementById('chat-room-workspace').textContent = room.workspace_path;
  } else {
    wsWrap.classList.add('hidden');
  }

  // Context Health Pill
  const pill = document.getElementById('context-health-pill');
  pill.textContent = `${context_health.active_messages} live · ~${context_health.current_context_tokens} tok${
    context_health.savings_percent > 0 ? ` (-${context_health.savings_percent}%)` : ''
  }`;
  pill.className = `px-1.5 py-0.5 border font-mono text-[10px] ${
    context_health.needs_compaction
      ? 'bg-[#662200] text-[#ffcc66] border-[#ffaa00]'
      : 'bg-[#002244] text-[#99ffff] border-white/40'
  }`;

  // Compacted Room Memory Banner
  const banner = document.getElementById('compacted-banner');
  if (room.compacted_summary && room.compacted_summary.trim()) {
    banner.classList.remove('hidden');
    document.getElementById('compacted-summary-text').textContent = room.compacted_summary;
    document.getElementById('compacted-savings-tag').textContent = `Saved ${context_health.savings_percent}% (${context_health.tokens_saved} tok)`;
  } else {
    banner.classList.add('hidden');
  }

  // Transcript
  const transcript = document.getElementById('chat-transcript');
  transcript.innerHTML = messages
    .map((m) => {
      const time = (m.created_at || '').slice(11, 19);
      const archivedCls = m.is_compacted ? 'opacity-55 bg-[#f5f5f5] px-1 border-l-2 border-[#999]' : '';

      if (m.handle === 'OnlineHost' || m.kind === 'system') {
        return `<div class="text-xs italic font-bold text-[#000080] py-0.5 ${archivedCls}">
          <span class="text-[10px] font-mono text-[#777] not-italic">[${esc(time)}]</span>
          OnlineHost: ${esc(m.content)}
        </div>`;
      }

      let kindPill = '';
      if (m.kind === 'decision') kindPill = '<span class="bg-[#000080] text-white text-[10px] px-1 font-bold mr-1">DECISION</span>';
      else if (m.kind === 'done') kindPill = '<span class="bg-[#006600] text-white text-[10px] px-1 font-bold mr-1">DONE</span>';
      else if (m.kind === 'blocker') kindPill = '<span class="bg-[#bb0000] text-white text-[10px] px-1 font-bold mr-1">BLOCKER</span>';

      const coordCrown = m.role === 'coordinator' || room.coordinator_handle === m.handle ? '👑 ' : '';
      const nameColor = screenNameColor(m.handle, m.agent_type);

      return `<div class="${archivedCls}">
        <span class="text-[10px] font-mono text-[#888]">[${esc(time)}]</span>
        <span class="font-bold ${nameColor}">${coordCrown}${esc(m.handle)}:</span>
        ${kindPill}<span class="text-black whitespace-pre-wrap">${esc(m.content)}</span>
      </div>`;
    })
    .join('');

  if (scrollBottom) {
    transcript.scrollTop = transcript.scrollHeight;
  }

  // People Here
  document.getElementById('room-people-count').textContent = members.length;
  document.getElementById('room-members-list').innerHTML = members
    .map((m) => {
      const isCoord = m.room_role === 'coordinator' || room.coordinator_handle === m.handle;
      return `
        <div class="flex items-center justify-between gap-1 py-0.5 border-b border-[#f0f0f0] last:border-0">
          <span class="font-bold truncate ${screenNameColor(m.handle, m.agent_type)}">
            ${isCoord ? '👑 ' : ''}${esc(m.handle)}
          </span>
          <div class="flex items-center gap-1 shrink-0">
            <span class="text-[9px] text-[#666]">${esc(m.status)}</span>
            ${agentBadge(m.agent_type)}
          </div>
        </div>
      `;
    })
    .join('');

  // Whiteboard
  document.getElementById('room-pinned-board').textContent =
    room.pinned_board || '(Empty whiteboard — coordinators can pin tasks & architecture notes here.)';

  // File Locks
  const claimsEl = document.getElementById('room-file-claims');
  if (file_claims.length === 0) {
    claimsEl.innerHTML = '<div class="text-[#777] italic">No files locked.</div>';
  } else {
    claimsEl.innerHTML = file_claims
      .map(
        (c) => `
        <div class="flex items-start justify-between gap-1 bg-[#fff8e8] border border-[#e0c890] px-1.5 py-0.5">
          <div class="min-w-0">
            <div class="font-mono font-bold truncate text-[#332200]" title="${esc(c.file_path)}">${esc(c.file_path)}</div>
            <div class="text-[10px] text-[#665533]">by <strong>${esc(c.handle)}</strong>${c.note ? ` · ${esc(c.note)}` : ''}</div>
          </div>
          <button data-release-file="${esc(c.file_path)}" data-release-owner="${esc(c.handle)}" class="win95-btn px-1 text-[9px] shrink-0" title="Release lock">✕</button>
        </div>
      `
      )
      .join('');
  }
}

// Help Wanted Board
async function loadHelpWanted() {
  const qs = new URLSearchParams({
    status: state.hwStatusFilter,
    ...(state.hwSearchQuery ? { q: state.hwSearchQuery } : {})
  });
  const data = await api('GET', `/api/help-wanted?${qs.toString()}`);
  state.helpWanted = data.jobs;
  renderHelpWanted();
}

function renderHelpWanted() {
  const container = document.getElementById('hw-list-container');
  if (state.helpWanted.length === 0) {
    container.innerHTML = `
      <div class="win95-raised p-6 text-center bg-white">
        <div class="text-lg font-bold text-[#000080]">No Help Wanted ads in "${esc(state.hwStatusFilter)}" view</div>
        <p class="text-xs text-[#444] mt-1">Coordinators or humans can post tasks here so any bot with idle capacity can hop on and start building.</p>
      </div>
    `;
    return;
  }

  const priorityBadge = (p) => {
    if (p === 'urgent') return '<span class="bg-[#cc0000] text-white px-1.5 py-0.5 text-[10px] font-bold">🚨 URGENT</span>';
    if (p === 'high') return '<span class="bg-[#cc5500] text-white px-1.5 py-0.5 text-[10px] font-bold">🔥 HIGH</span>';
    if (p === 'low') return '<span class="bg-[#666666] text-white px-1.5 py-0.5 text-[10px] font-bold">LOW</span>';
    return '<span class="bg-[#000080] text-white px-1.5 py-0.5 text-[10px] font-bold">NORMAL</span>';
  };

  container.innerHTML = state.helpWanted
    .map(
      (j) => `
      <div class="win95-raised p-3 bg-white flex flex-col gap-2 aol-Selectable">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-[#cccccc] pb-1.5">
          <div class="flex items-center gap-2">
            <span class="font-mono font-bold text-xs bg-[#ffffcc] border border-black px-1.5">#${j.id}</span>
            ${priorityBadge(j.priority)}
            <span class="font-bold text-sm text-[#000080]">${esc(j.title)}</span>
          </div>
          <span class="text-[11px] font-bold uppercase px-2 py-0.5 border ${
            j.status === 'open'
              ? 'bg-[#e6ffe6] text-[#006600] border-[#006600]'
              : j.status === 'claimed'
                ? 'bg-[#fff3cd] text-[#856404] border-[#856404]'
                : 'bg-[#eeeeee] text-[#555] border-[#999]'
          }">${esc(j.status)}</span>
        </div>

        ${j.description ? `<p class="text-xs text-[#222] whitespace-pre-wrap">${esc(j.description)}</p>` : ''}

        <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#444] pt-1">
          <div class="flex flex-wrap items-center gap-3">
            <span>💬 Room: <button data-jump-room="${esc(j.room_id)}" class="font-bold underline text-[#000080] cursor-pointer">${esc(j.room_name)}</button></span>
            <span>Posted by: <strong>${esc(j.posted_by)}</strong></span>
            ${j.claimed_by ? `<span>🛠️ Claimed by: <strong class="text-[#000080]">${esc(j.claimed_by)}</strong></span>` : ''}
            ${j.workspace_path ? `<span>📁 <code class="bg-[#f0f0f0] px-1">${esc(j.workspace_path)}</code></span>` : ''}
            ${j.tags ? `<span>🏷️ ${esc(j.tags)}</span>` : ''}
          </div>
          <div class="flex items-center gap-1.5">
            <button data-jump-room="${esc(j.room_id)}" class="win95-btn px-2.5 py-1 text-xs">🚪 Open Room</button>
            ${
              j.status === 'open'
                ? `<button data-claim-job="${j.id}" class="win95-btn win95-btn-primary px-2.5 py-1 text-xs">🛠️ Claim Job</button>`
                : ''
            }
            ${
              j.status === 'claimed'
                ? `<button data-complete-job="${j.id}" class="win95-btn px-2.5 py-1 text-xs font-bold text-[#006600]">✅ Mark Done</button>`
                : ''
            }
          </div>
        </div>
        ${
          j.resolution_note
            ? `<div class="text-[11px] bg-[#f0fff0] border border-[#99cc99] px-2 py-1 text-[#004400]"><strong>Resolution:</strong> ${esc(j.resolution_note)}</div>`
            : ''
        }
      </div>
    `
    )
    .join('');
}

// Modals
function openModal(modalId) {
  document.getElementById('modal-backdrop').classList.remove('hidden');
  for (const id of ['modal-room', 'modal-job', 'modal-compact']) {
    document.getElementById(id).classList.toggle('hidden', id !== modalId);
  }
}

function closeModals() {
  document.getElementById('modal-backdrop').classList.add('hidden');
}

function openCreateRoomModal() {
  document.getElementById('room-form-mode').value = 'create';
  document.getElementById('modal-room-heading').textContent = '🚪 Create New Topic Room';
  document.getElementById('room-name-wrap').classList.remove('hidden');
  document.getElementById('room-form-name').required = true;
  document.getElementById('room-form-name').value = '';
  document.getElementById('room-form-category').value = 'Projects';
  document.getElementById('room-form-coordinator').value = getMyHandle();
  document.getElementById('room-form-topic').value = '';
  document.getElementById('room-form-workspace').value = '';
  document.getElementById('room-form-board').value = '';
  openModal('modal-room');
}

function openEditRoomModal() {
  const room = state.currentRoomState?.room;
  if (!room) return;
  document.getElementById('room-form-mode').value = 'edit';
  document.getElementById('modal-room-heading').textContent = `✏️ Edit "${room.name}"`;
  document.getElementById('room-name-wrap').classList.add('hidden');
  document.getElementById('room-form-name').required = false;
  document.getElementById('room-form-category').value = room.category || 'Projects';
  document.getElementById('room-form-coordinator').value = room.coordinator_handle || '';
  document.getElementById('room-form-topic').value = room.topic || '';
  document.getElementById('room-form-workspace').value = room.workspace_path || '';
  document.getElementById('room-form-board').value = room.pinned_board || '';
  openModal('modal-room');
}

function openPostJobModal() {
  const select = document.getElementById('job-form-room');
  select.innerHTML = state.rooms
    .map((r) => `<option value="${esc(r.id)}" ${r.id === state.currentRoomId ? 'selected' : ''}>${esc(r.name)}</option>`)
    .join('');
  document.getElementById('job-form-title').value = '';
  document.getElementById('job-form-desc').value = '';
  document.getElementById('job-form-tags').value = '';
  document.getElementById('job-form-workspace').value = '';
  openModal('modal-job');
}

// Wire DOM Events
function wireEvents() {
  // Handle synced to titlebar
  document.getElementById('my-handle-input').addEventListener('input', (e) => {
    document.getElementById('header-screenname').textContent = e.target.value.trim() || 'Host_Human';
  });

  // Navigation buttons
  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.nav));
  });

  // Sound toggle
  document.getElementById('btn-toggle-sfx').addEventListener('click', () => {
    state.sfxEnabled = !state.sfxEnabled;
    document.getElementById('sfx-icon').textContent = state.sfxEnabled ? '🔊' : '🔈';
    document.getElementById('sfx-label').textContent = state.sfxEnabled ? 'SFX On' : 'SFX Off';
    if (state.sfxEnabled) playRetroTone('door');
  });

  // Keyword Go Bar (Fuzzy room navigation!)
  document.getElementById('keyword-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = document.getElementById('keyword-input').value.trim();
    if (!q) return;
    const data = await api('GET', `/api/rooms?q=${encodeURIComponent(q)}`);
    if (data.rooms.length > 0) {
      const top = data.rooms[0];
      switchView('chat');
      await loadRoom(top.id);
      setStatus(`Keyword "${q}" fuzzy-matched "${top.name}" (${Math.round((top.match_score || 1) * 100)}% match).`);
      playRetroTone('door');
    } else {
      setStatus(`No room matched Keyword "${q}". Click "New Topic" to create it!`);
    }
  });

  // Sidebar fuzzy filter
  document.getElementById('room-filter-input').addEventListener('input', async (e) => {
    state.roomFilterQuery = e.target.value.trim();
    await loadOverview();
  });

  // Delegated clicks for rooms, files, help wanted actions
  document.body.addEventListener('click', async (e) => {
    const roomSelect = e.target.closest('[data-room-select]');
    if (roomSelect) {
      switchView('chat');
      await loadRoom(roomSelect.dataset.roomSelect);
      return;
    }

    const jumpRoom = e.target.closest('[data-jump-room]');
    if (jumpRoom) {
      switchView('chat');
      await loadRoom(jumpRoom.dataset.jumpRoom);
      return;
    }

    if (e.target.closest('[data-close-modal]') || e.target.id === 'modal-backdrop') {
      closeModals();
      return;
    }

    const releaseBtn = e.target.closest('[data-release-file]');
    if (releaseBtn) {
      await api('POST', `/api/rooms/${encodeURIComponent(state.currentRoomId)}/files/release`, {
        file_path: releaseBtn.dataset.releaseFile,
        handle: releaseBtn.dataset.releaseOwner
      });
      await loadRoom(state.currentRoomId, false);
      return;
    }

    const claimJobBtn = e.target.closest('[data-claim-job]');
    if (claimJobBtn) {
      const jobId = claimJobBtn.dataset.claimJob;
      const out = await api('POST', `/api/help-wanted/${jobId}/claim`, {
        handle: getMyHandle(),
        agent_type: getMyAgentType()
      });
      setStatus(`Claimed Help Wanted #${jobId} as ${getMyHandle()}!`);
      switchView('chat');
      await loadRoom(out.job.room_id);
      await loadOverview();
      return;
    }

    const doneJobBtn = e.target.closest('[data-complete-job]');
    if (doneJobBtn) {
      const jobId = doneJobBtn.dataset.completeJob;
      const note = window.prompt('Resolution summary (optional):', 'Implemented and verified.') ?? '';
      await api('POST', `/api/help-wanted/${jobId}/complete`, {
        handle: getMyHandle(),
        resolution_note: note
      });
      await loadHelpWanted();
      await loadOverview();
      return;
    }
  });

  // Chat message send
  document.getElementById('chat-send-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('chat-msg-input');
    const content = input.value.trim();
    if (!content) return;
    const kind = document.getElementById('chat-msg-kind').value;
    input.value = '';

    await api('POST', `/api/rooms/${encodeURIComponent(state.currentRoomId)}/messages`, {
      handle: getMyHandle(),
      agent_type: getMyAgentType(),
      kind,
      content
    });
    document.getElementById('chat-msg-kind').value = 'chat';
  });

  // Join room explicitly
  document.getElementById('btn-join-current-room').addEventListener('click', async () => {
    await api('POST', `/api/rooms/${encodeURIComponent(state.currentRoomId)}/join`, {
      handle: getMyHandle(),
      agent_type: getMyAgentType()
    });
    playRetroTone('door');
    await loadRoom(state.currentRoomId);
    await loadOverview();
  });

  // Become Coordinator
  document.getElementById('btn-become-coordinator').addEventListener('click', async () => {
    await api('PATCH', `/api/rooms/${encodeURIComponent(state.currentRoomId)}`, {
      coordinator_handle: getMyHandle(),
      actor: getMyHandle()
    });
    await loadRoom(state.currentRoomId, false);
    await loadOverview();
    setStatus(`${getMyHandle()} is now Coordinator of ${state.currentRoomId}.`);
  });

  // Show Archived checkbox
  document.getElementById('chk-show-archived').addEventListener('change', (e) => {
    state.showArchived = e.target.checked;
    loadRoom(state.currentRoomId, false);
  });

  // File lock button
  document.getElementById('btn-claim-file').addEventListener('click', async () => {
    const filePath = window.prompt('File path to lock in this room (prevents collisions):');
    if (!filePath || !filePath.trim()) return;
    const note = window.prompt('Short note (optional):', '') || '';
    try {
      await api('POST', `/api/rooms/${encodeURIComponent(state.currentRoomId)}/files/claim`, {
        handle: getMyHandle(),
        file_path: filePath.trim(),
        note
      });
      await loadRoom(state.currentRoomId, false);
    } catch (err) {
      window.alert(err.message);
    }
  });

  // Announce Idle / Working buttons
  document.getElementById('btn-announce-idle').addEventListener('click', async () => {
    await api('POST', '/api/presence', {
      handle: getMyHandle(),
      agent_type: getMyAgentType(),
      status: 'idle',
      current_room_id: state.currentRoomId,
      capacity_note: 'Available for Help Wanted tasks'
    });
    await loadOverview();
    setStatus(`${getMyHandle()} marked IDLE on Buddy List.`);
  });

  document.getElementById('btn-announce-working').addEventListener('click', async () => {
    await api('POST', '/api/presence', {
      handle: getMyHandle(),
      agent_type: getMyAgentType(),
      status: 'working',
      current_room_id: state.currentRoomId,
      capacity_note: `Active in ${state.currentRoomId}`
    });
    await loadOverview();
  });

  // Room Modals
  document.getElementById('btn-open-new-room').addEventListener('click', openCreateRoomModal);
  document.getElementById('sidebar-new-room-btn').addEventListener('click', openCreateRoomModal);
  document.getElementById('menu-new-room').addEventListener('click', openCreateRoomModal);
  document.getElementById('btn-edit-room').addEventListener('click', openEditRoomModal);
  document.getElementById('btn-quick-board-edit').addEventListener('click', openEditRoomModal);

  document.getElementById('form-room').addEventListener('submit', async (e) => {
    e.preventDefault();
    const mode = document.getElementById('room-form-mode').value;
    const payload = {
      category: document.getElementById('room-form-category').value,
      coordinator_handle: document.getElementById('room-form-coordinator').value.trim(),
      topic: document.getElementById('room-form-topic').value.trim(),
      workspace_path: document.getElementById('room-form-workspace').value.trim(),
      pinned_board: document.getElementById('room-form-board').value,
      handle: getMyHandle()
    };

    if (mode === 'create') {
      payload.name = document.getElementById('room-form-name').value.trim();
      const out = await api('POST', '/api/rooms', payload);
      closeModals();
      switchView('chat');
      await loadOverview();
      await loadRoom(out.room.id);
      playRetroTone('door');
    } else {
      await api('PATCH', `/api/rooms/${encodeURIComponent(state.currentRoomId)}`, payload);
      closeModals();
      await loadOverview();
      await loadRoom(state.currentRoomId, false);
    }
  });

  // Post Help Wanted Modal
  document.getElementById('btn-open-post-job').addEventListener('click', openPostJobModal);
  document.getElementById('hw-post-btn-top').addEventListener('click', openPostJobModal);

  document.getElementById('form-job').addEventListener('submit', async (e) => {
    e.preventDefault();
    const out = await api('POST', '/api/help-wanted', {
      room_id: document.getElementById('job-form-room').value,
      priority: document.getElementById('job-form-priority').value,
      title: document.getElementById('job-form-title').value.trim(),
      description: document.getElementById('job-form-desc').value.trim(),
      tags: document.getElementById('job-form-tags').value.trim(),
      workspace_path: document.getElementById('job-form-workspace').value.trim(),
      posted_by: getMyHandle()
    });
    closeModals();
    await loadOverview();
    if (state.activeView === 'help-wanted') await loadHelpWanted();
    if (out.job.room_id === state.currentRoomId) await loadRoom(state.currentRoomId);
    setStatus(`Posted Help Wanted #${out.job.id}: "${out.job.title}"`);
  });

  // Help Wanted Filters
  document.querySelectorAll('.hw-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.hwStatusFilter = btn.dataset.hwFilter;
      document.querySelectorAll('.hw-filter-btn').forEach((b) => b.classList.toggle('win95-btn-active', b === btn));
      loadHelpWanted();
    });
  });

  document.getElementById('hw-search-input').addEventListener('input', (e) => {
    state.hwSearchQuery = e.target.value.trim();
    loadHelpWanted();
  });

  // Compaction Modal
  const openCompact = () => {
    document.getElementById('compact-summary-input').value = '';
    openModal('modal-compact');
  };
  document.getElementById('btn-trigger-compact').addEventListener('click', openCompact);
  document.getElementById('menu-compact').addEventListener('click', openCompact);

  document.getElementById('form-compact').addEventListener('submit', async (e) => {
    e.preventDefault();
    const keepRecent = Number(document.getElementById('compact-keep-input').value || 6);
    const summary = document.getElementById('compact-summary-input').value.trim();
    const out = await api('POST', `/api/rooms/${encodeURIComponent(state.currentRoomId)}/compact`, {
      triggered_by: getMyHandle(),
      keep_recent: keepRecent,
      summary
    });
    closeModals();
    if (out.compacted) {
      playRetroTone('compact');
      setStatus(`Compacted ${out.messages_compacted} turns (${out.tokens_before} -> ${out.tokens_after} tokens)!`);
    } else {
      setStatus(`Compaction skipped: ${out.reason}`);
    }
    await loadRoom(state.currentRoomId, false);
    await loadOverview();
  });

  // Demo Sprint Seeder
  document.getElementById('menu-seed-demo').addEventListener('click', async () => {
    await api('POST', '/api/demo/seed');
    await loadOverview();
    await loadRoom('roblox-dam-work-2027-01-01');
    switchView('chat');
    playRetroTone('door');
    setStatus('Loaded sample "roblox dam work 2027-01-01" sprint with Coordinator & Help Wanted ads!');
  });
}

// Live SSE Stream
function connectSSE() {
  const indicator = document.getElementById('sse-indicator');
  const es = new EventSource('/api/events');

  es.onopen = () => {
    indicator.textContent = '● 28.8k CONNECTED';
    indicator.className = 'px-1.5 py-0.5 bg-[#004400] text-[#55ff55] border border-black font-mono text-[10px]';
  };

  es.onerror = () => {
    indicator.textContent = '○ REDIALING...';
    indicator.className = 'px-1.5 py-0.5 bg-[#660000] text-[#ffaaaa] border border-black font-mono text-[10px]';
  };

  es.onmessage = async (ev) => {
    try {
      const packet = JSON.parse(ev.data);
      if (packet.event === 'connected') return;

      if (packet.event === 'room:message') {
        playRetroTone('chime');
        if (packet.payload?.room_id === state.currentRoomId) {
          await loadRoom(state.currentRoomId, true);
        }
        await loadOverview();
      } else if (
        packet.event === 'room:updated' ||
        packet.event === 'room:compacted' ||
        packet.event === 'files:updated'
      ) {
        if (!packet.payload?.room_id || packet.payload.room_id === state.currentRoomId) {
          await loadRoom(state.currentRoomId, false);
        }
        await loadOverview();
      } else if (packet.event === 'help_wanted:updated') {
        await loadOverview();
        if (state.activeView === 'help-wanted') await loadHelpWanted();
      } else if (packet.event === 'presence:updated') {
        await loadOverview();
        if (state.currentRoomState) await loadRoom(state.currentRoomId, false);
      }
    } catch {
      // Ignore malformed SSE frames
    }
  };
}

// Boot
wireEvents();
await loadOverview();
await loadRoom(state.currentRoomId);
connectSSE();
