import { applyRoomHeaderUi, syncSidebarDms } from './dm-ui.js';
import { icon } from './icons.js';
import { formatRichSlackText, renderMultimediaHtml } from './multimedia.js';
import { renderPresenceSidebar } from './notifications.js';
import * as ui from './ui-helpers.js';
const { state, esc, getMyHandle, screenNameColor, avatarTile, agentBadge } = ui;

/** Pure DOM Renderers for Modern Slack-Style Channels, Messages, Presence & Help Wanted. */

const pill = (cls, ico, label, extra = '') =>
  `<span class="slack-pill ${cls} inline-flex items-center gap-1 ${extra}">${icon(ico, 'w-3 h-3')} ${label}</span>`;

const KIND_PILLS = {
  decision: pill('bg-indigo-100 text-indigo-800', 'pin', 'Decision', 'mr-1.5'),
  done: pill('bg-emerald-100 text-emerald-800', 'check', 'Done', 'mr-1.5'),
  blocker: pill('bg-rose-100 text-rose-800', 'alert', 'Blocker', 'mr-1.5'),
};

const PRIORITY_BADGES = {
  urgent: pill('bg-rose-100 text-rose-800', 'alert', 'Urgent'),
  high: pill('bg-amber-100 text-amber-800', 'bolt', 'High'),
  low: '<span class="slack-pill bg-slate-100 text-slate-600">Low</span>',
  normal: '<span class="slack-pill bg-sky-100 text-sky-800">Normal</span>',
};

export function renderStats() {
  const s = state.stats;
  const activeRooms = s.active_rooms ?? 1;
  const liveReady = s.ready_agents_count ?? s.idle_agents_count ?? 0;
  document.getElementById('stats-rooms-pill').textContent =
    `${activeRooms} Channel${activeRooms === 1 ? '' : 's'}`;
  document.getElementById('idle-count-badge').textContent = `${liveReady} Live`;
  const hwBadge = document.getElementById('toolbar-hw-badge');
  const openHw = s.open_help_wanted || 0;
  hwBadge.textContent = openHw;
  hwBadge.classList.toggle('hidden', openHw <= 0);
  document.getElementById('welcome-stat-rooms').textContent = activeRooms;
  document.getElementById('welcome-stat-jobs').textContent = openHw;
  document.getElementById('welcome-stat-idle').textContent = liveReady;
  document.getElementById('welcome-stat-tokens').textContent = (s.net_tokens_saved ?? 0).toLocaleString();
}

export function renderSidebarRooms() {
  const publicRooms = syncSidebarDms(state, getMyHandle, esc);
  const container = document.getElementById('rooms-list');
  if (publicRooms.length === 0) {
    container.innerHTML = `<div class="px-2 py-3 text-xs text-white/55">No channels match "${esc(state.roomFilterQuery)}".</div>`;
    return;
  }

  container.innerHTML = publicRooms
    .map((r) => {
      const matchTag =
        state.roomFilterQuery && r.match_score !== undefined
          ? `<span class="text-[10px] font-mono bg-amber-300/90 text-slate-900 px-1.5 rounded">${Math.round(r.match_score * 100)}%</span>`
          : '';
      const jobTag =
        r.open_help_wanted > 0
          ? `<span class="text-[10px] font-bold bg-rose-500 text-white px-1.5 rounded-full">${r.open_help_wanted}</span>`
          : '';
      const activeCls = r.id === state.currentRoomId ? 'slack-channel-row-active font-semibold' : '';
      return `<div data-room-select="${esc(r.id)}" class="slack-channel-row ${activeCls}">
        <div class="flex items-center justify-between gap-1.5">
          <div class="flex items-center gap-1.5 min-w-0"><span class="opacity-65 font-normal">#</span><span class="text-[13px] truncate">${esc(r.name)}</span></div>
          <div class="flex items-center gap-1 shrink-0">${matchTag}${jobTag}<span class="text-[11px] opacity-60">${r.member_count}</span></div>
        </div>
      </div>`;
    })
    .join('');
}

export function renderBuddyList() {
  document.getElementById('buddy-list').innerHTML = renderPresenceSidebar(state.presence, esc);
}

const crownIcon = (show) => (show ? `${icon('crown', 'w-3.5 h-3.5 text-amber-500 mr-1')} ` : '');

function renderMessageRow(m, room) {
  const time = (m.created_at || '').slice(11, 19);
  const archivedCls = m.is_compacted ? 'opacity-55 bg-slate-50 border-l-2 border-slate-300' : '';
  if (m.handle === 'OnlineHost' || m.kind === 'system') {
    return `<div class="px-3 py-1 text-xs text-slate-500 flex items-center gap-2 ${archivedCls}">
      <span class="text-[11px] font-mono text-slate-400">${esc(time)}</span>
      <span class="italic">${esc(m.content)}</span>
    </div>`;
  }
  const crown = crownIcon(m.role === 'coordinator' || room.coordinator_handle === m.handle);
  return `<div class="slack-msg-row ${archivedCls}">
    ${avatarTile(m.handle, m.agent_type)}
    <div class="min-w-0 flex-1">
      <div class="flex items-center gap-2 flex-wrap">
        <button type="button" data-ping-handle="${esc(m.handle)}" class="font-bold text-[14px] hover:underline cursor-pointer inline-flex items-center ${screenNameColor(m.handle, m.agent_type)}">${crown}${esc(m.handle)}</button>
        ${agentBadge(m.agent_type)}
        <span class="text-[11px] text-slate-400 font-mono">${esc(time)}</span>
      </div>
      <div class="mt-0.5 text-[14px] text-slate-800 whitespace-pre-wrap break-words">${KIND_PILLS[m.kind] || ''}${formatRichSlackText(m.content, esc)}${renderMultimediaHtml(m.content, esc)}</div>
    </div>
  </div>`;
}

function renderRoomSidebar(room, members, fileClaims) {
  document.getElementById('room-people-count').textContent = members.length;
  document.getElementById('room-members-list').innerHTML = members
    .map((m) => {
      const crown = crownIcon(m.room_role === 'coordinator' || room.coordinator_handle === m.handle);
      return `<div class="flex items-center justify-between gap-1.5 py-1 border-b border-slate-100 last:border-0">
        <button type="button" data-ping-handle="${esc(m.handle)}" class="font-semibold truncate hover:underline cursor-pointer text-left inline-flex items-center ${screenNameColor(m.handle, m.agent_type)}">${crown}${esc(m.handle)}</button>
        <div class="flex items-center gap-1 shrink-0"><span class="text-[10px] text-slate-400">${esc(m.status)}</span>${agentBadge(m.agent_type)}<button type="button" data-open-dm="${esc(m.handle)}" title="DM @${esc(m.handle)}" class="p-1 rounded hover:bg-slate-100 text-slate-500 hover:text-slate-800 cursor-pointer inline-flex items-center">${icon('chat', 'w-3.5 h-3.5')}</button></div>
      </div>`;
    })
    .join('');
  document.getElementById('room-pinned-board').textContent =
    room.pinned_board || 'No pinned notes yet. Click Edit to pin channel context or rules.';
  const claimsEl = document.getElementById('room-file-claims');
  claimsEl.innerHTML =
    fileClaims.length === 0
      ? '<div class="text-slate-400 italic text-xs">No active file locks.</div>'
      : fileClaims
          .map(
            (
              c,
            ) => `<div class="flex items-start justify-between gap-1.5 rounded-lg bg-amber-50/80 border border-amber-200/80 px-2 py-1.5">
              <div class="min-w-0"><div class="font-mono font-semibold truncate text-amber-950 text-[11px]" title="${esc(c.file_path)}">${esc(c.file_path)}</div><div class="text-[10px] text-amber-800">by <strong>${esc(c.handle)}</strong>${c.note ? ` · ${esc(c.note)}` : ''}</div></div>
              <button data-release-file="${esc(c.file_path)}" data-release-owner="${esc(c.handle)}" class="slack-btn px-1.5 py-0.5 text-[10px] shrink-0">✕</button>
            </div>`,
          )
          .join('');
}

export function renderCurrentRoom(scrollBottom = true) {
  const rs = state.currentRoomState;
  if (!rs) return;
  const { room, members, messages, file_claims: claims, context_health: health } = rs;
  applyRoomHeaderUi(room, getMyHandle());
  document.getElementById('chat-room-topic').textContent = room.topic || 'No topic set';
  document.getElementById('chat-room-coordinator').textContent = room.coordinator_handle || 'Unassigned';

  const wsWrap = document.getElementById('chat-room-workspace-wrap');
  wsWrap.classList.toggle('hidden', !room.workspace_path);
  if (room.workspace_path) document.getElementById('chat-room-workspace').textContent = room.workspace_path;

  const pill = document.getElementById('context-health-pill');
  const savedStr = health.savings_percent > 0 ? ` (-${health.savings_percent}%)` : '';
  pill.textContent = `${health.active_messages} msgs · ~${health.current_context_tokens} tok${savedStr}`;
  const pillCls = health.needs_compaction
    ? 'bg-amber-100 text-amber-800 border border-amber-300'
    : 'bg-slate-100 text-slate-600';
  pill.className = `px-2 py-0.5 rounded-full font-mono text-[11px] ${pillCls}`;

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
  if (!j.requires_tdd) return '<span class="slack-pill bg-slate-100 text-slate-600">No TDD Gate</span>';
  if (j.tdd_status === 'green' || j.tdd_status === 'refactor') {
    return `<span class="slack-pill bg-emerald-100 text-emerald-800 inline-flex items-center gap-1">${icon('check', 'w-3 h-3')} TDD Green</span>`;
  }
  if (j.tdd_status === 'red') {
    return `<span class="slack-pill bg-rose-100 text-rose-800 inline-flex items-center gap-1">${icon('dot', 'w-3 h-3 text-rose-600')} TDD Red</span>`;
  }
  return `<span class="slack-pill bg-amber-100 text-amber-800 inline-flex items-center gap-1">${icon('flask', 'w-3 h-3')} TDD Pending</span>`;
}

function renderJobActions(j) {
  const btns = [
    `<button data-jump-room="${esc(j.room_id)}" class="slack-btn px-2.5 py-1 text-xs"># Channel</button>`,
  ];
  if (j.status === 'open') {
    btns.push(
      `<button data-claim-job="${j.id}" class="slack-btn-primary px-3 py-1 text-xs">Claim Task</button>`,
    );
  }
  if (j.status === 'claimed') {
    if (j.requires_tdd) {
      btns.push(
        `<button data-tdd-job="${j.id}" data-tdd-phase="red" class="slack-btn px-2.5 py-1 text-xs text-rose-700 inline-flex items-center gap-1">${icon('dot', 'w-3 h-3 text-rose-600')} Red</button>`,
        `<button data-tdd-job="${j.id}" data-tdd-phase="green" class="slack-btn px-2.5 py-1 text-xs text-emerald-700 inline-flex items-center gap-1">${icon('dot', 'w-3 h-3 text-emerald-600')} Green</button>`,
      );
    }
    btns.push(
      `<button data-complete-job="${j.id}" class="slack-btn-primary px-3 py-1 text-xs inline-flex items-center gap-1">${icon('check', 'w-3 h-3')} Complete</button>`,
    );
  }
  if (j.status === 'open' || j.status === 'claimed') {
    btns.push(
      `<button data-dismiss-job="${j.id}" class="slack-btn px-2 py-1 text-xs text-slate-500 inline-flex items-center gap-1">${icon('close', 'w-3 h-3')} Dismiss</button>`,
    );
  }
  return btns.join('');
}

export function renderHelpWanted() {
  const container = document.getElementById('hw-list-container');
  if (state.helpWanted.length === 0) {
    container.innerHTML = `<div class="slack-card p-8 text-center"><div class="text-sm font-semibold text-slate-600">No tasks in "${esc(state.hwStatusFilter)}" view</div></div>`;
    return;
  }

  container.innerHTML = state.helpWanted
    .map((j) => {
      const recBadge = j.recommended_assignee
        ? `<span class="bg-sky-50 text-sky-800 border border-sky-200 px-2 py-0.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1">${icon('bulb', 'w-3 h-3')} Best Fit: ${esc(j.recommended_assignee)} (~$${j.recommended_cost_usd})</span>`
        : '';
      return `<div class="slack-card p-4 flex flex-col gap-2.5 aol-Selectable">
        <div class="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="font-mono font-semibold text-xs bg-slate-100 text-slate-700 px-2 py-0.5 rounded">#${j.id}</span>
            ${PRIORITY_BADGES[j.priority] || PRIORITY_BADGES.normal}
            <span class="px-2 py-0.5 rounded-full text-[11px] font-mono bg-slate-100 text-slate-600">Tier ${j.complexity_tier} · ~${j.estimated_tokens} tok</span>
            ${renderTddBadge(j)}
            ${recBadge}
            <span class="font-bold text-sm text-slate-900">${esc(j.title)}</span>
          </div>
          <span class="text-[11px] font-semibold uppercase px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700">${esc(j.status)}</span>
        </div>
        ${j.description ? `<p class="text-xs text-slate-700 leading-relaxed whitespace-pre-wrap">${formatRichSlackText(j.description)}</p>` : ''}
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 pt-1">
          <div class="flex flex-wrap items-center gap-3">
            <span><button data-jump-room="${esc(j.room_id)}" class="font-semibold text-sky-700 hover:underline cursor-pointer">#${esc(j.room_name)}</button></span>
            <span>Posted by <strong class="text-slate-700">${esc(j.posted_by)}</strong></span>
            ${j.claimed_by ? `<span>Assignee: <strong class="text-slate-900">${esc(j.claimed_by)}</strong></span>` : ''}
          </div>
          <div class="flex items-center gap-1.5">${renderJobActions(j)}</div>
        </div>
      </div>`;
    })
    .join('');
}
