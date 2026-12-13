import { state, esc, screenNameColor, agentBadge } from './ui-helpers.js';

/**
 * Pure DOM Renderers for AIOL 1996 Rooms, Transcript, Buddy List, & Help Wanted.
 */

const STATUS_ICONS = {
  idle: '🟢',
  coordinating: '👑',
  listening: '👂',
  working: '⚙️',
};

const KIND_PILLS = {
  decision: '<span class="bg-[#000080] text-white text-[10px] px-1 font-bold mr-1">DECISION</span>',
  done: '<span class="bg-[#006600] text-white text-[10px] px-1 font-bold mr-1">DONE</span>',
  blocker: '<span class="bg-[#bb0000] text-white text-[10px] px-1 font-bold mr-1">BLOCKER</span>',
};

const PRIORITY_BADGES = {
  urgent: '<span class="bg-[#cc0000] text-white px-1.5 py-0.5 text-[10px] font-bold">🚨 URGENT</span>',
  high: '<span class="bg-[#cc5500] text-white px-1.5 py-0.5 text-[10px] font-bold">🔥 HIGH</span>',
  low: '<span class="bg-[#666666] text-white px-1.5 py-0.5 text-[10px] font-bold">LOW</span>',
  normal: '<span class="bg-[#000080] text-white px-1.5 py-0.5 text-[10px] font-bold">NORMAL</span>',
};

export function renderStats() {
  const s = state.stats;
  const activeRooms = s.active_rooms ?? 1;
  document.getElementById('stats-rooms-pill').textContent =
    `${activeRooms} Room${activeRooms === 1 ? '' : 's'}`;
  document.getElementById('idle-count-badge').textContent = `${s.idle_agents_count || 0} Idle`;

  const hwBadge = document.getElementById('toolbar-hw-badge');
  const openHw = s.open_help_wanted || 0;
  hwBadge.textContent = openHw;
  hwBadge.classList.toggle('hidden', openHw <= 0);

  document.getElementById('welcome-stat-rooms').textContent = activeRooms;
  document.getElementById('welcome-stat-jobs').textContent = openHw;
  document.getElementById('welcome-stat-idle').textContent = s.idle_agents_count ?? 0;
  document.getElementById('welcome-stat-tokens').textContent = (s.net_tokens_saved ?? 0).toLocaleString();
}

export function renderSidebarRooms() {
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
      const rowCls = active
        ? 'bg-[#000080] text-white border-black'
        : 'bg-white hover:bg-[#e8f0ff] text-black border-transparent';
      return `<div data-room-select="${esc(r.id)}" class="px-1.5 py-1 cursor-pointer border ${rowCls}">
        <div class="flex items-center justify-between gap-1">
          <span class="font-bold text-xs truncate">${esc(r.name)}</span>
          <div class="flex items-center gap-0.5 shrink-0">${matchTag}${jobTag}<span class="text-[10px]">(${r.member_count})</span></div>
        </div>
        ${r.topic ? `<div class="text-[10px] truncate opacity-80">${esc(r.topic)}</div>` : ''}
      </div>`;
    })
    .join('');
}

export function renderBuddyList() {
  const container = document.getElementById('buddy-list');
  if (state.presence.length === 0) {
    container.innerHTML = '<div class="text-[#666] text-[11px] p-1">No agents signed on yet.</div>';
    return;
  }

  const budgetByHandle = Object.fromEntries(state.budgets.map((b) => [b.handle, b]));
  container.innerHTML = state.presence
    .map((p) => {
      const icon = STATUS_ICONS[p.status] || '🔵';
      const b = budgetByHandle[p.handle];
      const capTag = b
        ? `<span class="text-[9px] font-mono text-[#004466]">${b.remaining_capacity_pct}% cap · ${b.scarcity_multiplier}x</span>`
        : '';
      const roomBtn = p.current_room_id
        ? `<button data-room-select="${esc(p.current_room_id)}" class="underline text-[#000080] truncate max-w-[105px]">#${esc(p.current_room_id)}</button>`
        : '';
      return `<div class="border-b border-[#ececec] pb-1 last:border-0">
        <div class="flex items-center justify-between gap-1">
          <span class="font-bold truncate">${icon} ${esc(p.handle)}</span>
          ${agentBadge(p.agent_type)}
        </div>
        <div class="text-[10px] text-[#555] flex items-center justify-between">
          <span class="uppercase font-semibold ${p.status === 'idle' ? 'text-[#006600]' : ''}">${esc(p.status)}</span>
          ${capTag || roomBtn}
        </div>
        ${p.capacity_note ? `<div class="text-[10px] text-[#333] italic truncate">"${esc(p.capacity_note)}"</div>` : ''}
      </div>`;
    })
    .join('');
}

function renderMessageRow(m, room) {
  const time = (m.created_at || '').slice(11, 19);
  const archivedCls = m.is_compacted ? 'opacity-55 bg-[#f5f5f5] px-1 border-l-2 border-[#999]' : '';
  if (m.handle === 'OnlineHost' || m.kind === 'system') {
    return `<div class="text-xs italic font-bold text-[#000080] py-0.5 ${archivedCls}">
      <span class="text-[10px] font-mono text-[#777] not-italic">[${esc(time)}]</span> OnlineHost: ${esc(m.content)}
    </div>`;
  }
  const crown = m.role === 'coordinator' || room.coordinator_handle === m.handle ? '👑 ' : '';
  const kindPill = KIND_PILLS[m.kind] || '';
  return `<div class="${archivedCls}">
    <span class="text-[10px] font-mono text-[#888]">[${esc(time)}]</span>
    <span class="font-bold ${screenNameColor(m.handle, m.agent_type)}">${crown}${esc(m.handle)}:</span>
    ${kindPill}<span class="text-black whitespace-pre-wrap">${esc(m.content)}</span>
  </div>`;
}

function renderRoomSidebar(room, members, fileClaims) {
  document.getElementById('room-people-count').textContent = members.length;
  document.getElementById('room-members-list').innerHTML = members
    .map((m) => {
      const isCoord = m.room_role === 'coordinator' || room.coordinator_handle === m.handle;
      return `<div class="flex items-center justify-between gap-1 py-0.5 border-b border-[#f0f0f0] last:border-0">
        <span class="font-bold truncate ${screenNameColor(m.handle, m.agent_type)}">${isCoord ? '👑 ' : ''}${esc(m.handle)}</span>
        <div class="flex items-center gap-1 shrink-0"><span class="text-[9px] text-[#666]">${esc(m.status)}</span>${agentBadge(m.agent_type)}</div>
      </div>`;
    })
    .join('');

  document.getElementById('room-pinned-board').textContent =
    room.pinned_board || '(Empty whiteboard — coordinators pin tasks & architecture notes here.)';

  const claimsEl = document.getElementById('room-file-claims');
  claimsEl.innerHTML =
    fileClaims.length === 0
      ? '<div class="text-[#777] italic">No files locked.</div>'
      : fileClaims
          .map(
            (
              c,
            ) => `<div class="flex items-start justify-between gap-1 bg-[#fff8e8] border border-[#e0c890] px-1.5 py-0.5">
              <div class="min-w-0">
                <div class="font-mono font-bold truncate text-[#332200]" title="${esc(c.file_path)}">${esc(c.file_path)}</div>
                <div class="text-[10px] text-[#665533]">by <strong>${esc(c.handle)}</strong>${c.note ? ` · ${esc(c.note)}` : ''}</div>
              </div>
              <button data-release-file="${esc(c.file_path)}" data-release-owner="${esc(c.handle)}" class="win95-btn px-1 text-[9px] shrink-0">✕</button>
            </div>`,
          )
          .join('');
}

export function renderCurrentRoom(scrollBottom = true) {
  const rs = state.currentRoomState;
  if (!rs) return;
  const { room, members, messages, file_claims: claims, context_health: health } = rs;

  document.getElementById('chat-room-title').textContent = room.name;
  document.getElementById('chat-room-category').textContent = room.category || 'Projects';
  document.getElementById('chat-room-topic').textContent = room.topic || '(No topic set)';
  document.getElementById('chat-room-coordinator').textContent = room.coordinator_handle || '(Unassigned)';

  const wsWrap = document.getElementById('chat-room-workspace-wrap');
  wsWrap.classList.toggle('hidden', !room.workspace_path);
  if (room.workspace_path) document.getElementById('chat-room-workspace').textContent = room.workspace_path;

  const pill = document.getElementById('context-health-pill');
  const savedStr = health.savings_percent > 0 ? ` (-${health.savings_percent}%)` : '';
  pill.textContent = `${health.active_messages} live · ~${health.current_context_tokens} tok${savedStr}`;
  pill.className = `px-1.5 py-0.5 border font-mono text-[10px] ${
    health.needs_compaction
      ? 'bg-[#662200] text-[#ffcc66] border-[#ffaa00]'
      : 'bg-[#002244] text-[#99ffff] border-white/40'
  }`;

  const banner = document.getElementById('compacted-banner');
  const hasSummary = Boolean(room.compacted_summary?.trim());
  banner.classList.toggle('hidden', !hasSummary);
  if (hasSummary) {
    document.getElementById('compacted-summary-text').textContent = room.compacted_summary;
    document.getElementById('compacted-savings-tag').textContent =
      `Saved ${health.savings_percent}% (${health.tokens_saved} tok)`;
  }

  const transcript = document.getElementById('chat-transcript');
  transcript.innerHTML = messages.map((m) => renderMessageRow(m, room)).join('');
  if (scrollBottom) transcript.scrollTop = transcript.scrollHeight;

  renderRoomSidebar(room, members, claims);
}

function renderTddBadge(j) {
  if (!j.requires_tdd)
    return '<span class="px-1.5 py-0.5 text-[10px] bg-[#eee] border border-[#aaa]">No TDD Gate</span>';
  if (j.tdd_status === 'green' || j.tdd_status === 'refactor') {
    return '<span class="px-1.5 py-0.5 text-[10px] font-bold bg-[#d4edda] text-[#155724] border border-[#155724]">🟢 TDD GREEN</span>';
  }
  if (j.tdd_status === 'red') {
    return '<span class="px-1.5 py-0.5 text-[10px] font-bold bg-[#f8d7da] text-[#721c24] border border-[#721c24]">🔴 TDD RED</span>';
  }
  return '<span class="px-1.5 py-0.5 text-[10px] font-bold bg-[#fff3cd] text-[#856404] border border-[#856404]">🧪 TDD PENDING</span>';
}

function renderJobActions(j) {
  const btns = [
    `<button data-jump-room="${esc(j.room_id)}" class="win95-btn px-2 py-1 text-xs">🚪 Room</button>`,
  ];
  if (j.status === 'open') {
    btns.push(
      `<button data-claim-job="${j.id}" class="win95-btn win95-btn-primary px-2.5 py-1 text-xs">🛠️ Claim</button>`,
    );
  }
  if (j.status === 'claimed') {
    if (j.requires_tdd) {
      btns.push(
        `<button data-tdd-job="${j.id}" data-tdd-phase="red" class="win95-btn px-2 py-1 text-xs text-[#990000] font-bold">🔴 RED</button>`,
      );
      btns.push(
        `<button data-tdd-job="${j.id}" data-tdd-phase="green" class="win95-btn px-2 py-1 text-xs text-[#006600] font-bold">🟢 GREEN</button>`,
      );
    }
    btns.push(
      `<button data-complete-job="${j.id}" class="win95-btn px-2.5 py-1 text-xs font-bold text-[#006600]">✅ Complete</button>`,
    );
  }
  return btns.join('');
}

export function renderHelpWanted() {
  const container = document.getElementById('hw-list-container');
  if (state.helpWanted.length === 0) {
    container.innerHTML = `<div class="win95-raised p-6 text-center bg-white">
      <div class="text-lg font-bold text-[#000080]">No Help Wanted ads in "${esc(state.hwStatusFilter)}" view</div>
    </div>`;
    return;
  }

  container.innerHTML = state.helpWanted
    .map((j) => {
      const recBadge = j.recommended_assignee
        ? `<span class="bg-[#e6f7ff] text-[#003366] border border-[#66aadd] px-1.5 py-0.5 text-[10px] font-bold">💡 Best Fit: ${esc(j.recommended_assignee)} (~$${j.recommended_cost_usd})</span>`
        : '';
      return `<div class="win95-raised p-3 bg-white flex flex-col gap-2 aol-Selectable">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-[#cccccc] pb-1.5">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="font-mono font-bold text-xs bg-[#ffffcc] border border-black px-1.5">#${j.id}</span>
            ${PRIORITY_BADGES[j.priority] || PRIORITY_BADGES.normal}
            <span class="px-1.5 py-0.5 text-[10px] font-mono bg-[#f0f0f0] border border-[#999]">Tier ${j.complexity_tier} · ~${j.estimated_tokens} tok</span>
            ${renderTddBadge(j)}
            ${recBadge}
            <span class="font-bold text-sm text-[#000080]">${esc(j.title)}</span>
          </div>
          <span class="text-[11px] font-bold uppercase px-2 py-0.5 border bg-[#f7f7f7]">${esc(j.status)}</span>
        </div>
        ${j.description ? `<p class="text-xs text-[#222] whitespace-pre-wrap">${esc(j.description)}</p>` : ''}
        <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#444] pt-1">
          <div class="flex flex-wrap items-center gap-3">
            <span>💬 <button data-jump-room="${esc(j.room_id)}" class="font-bold underline text-[#000080]">${esc(j.room_name)}</button></span>
            <span>By: <strong>${esc(j.posted_by)}</strong></span>
            ${j.claimed_by ? `<span>🛠️ Owner: <strong class="text-[#000080]">${esc(j.claimed_by)}</strong></span>` : ''}
          </div>
          <div class="flex items-center gap-1">${renderJobActions(j)}</div>
        </div>
      </div>`;
    })
    .join('');
}
