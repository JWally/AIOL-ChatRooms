import * as ui from './ui-helpers.js';
const { state, api, esc, agentBadge, getMyHandle, getMyAgentType, setStatus, playRetroTone } = ui;
import { wireDmEvents } from './dm-ui.js';
import { initGuideAndInvite, showBotOnboarding } from './guide.js';
import { initMentionAutocomplete } from './mentions.js';
import { initDesktopNotifications, wireMultilineComposer } from './notifications.js';
import * as render from './render.js';
const { renderStats, renderSidebarRooms, renderBuddyList, renderCurrentRoom, renderHelpWanted } = render;
import { renderBudgetsView, runPmSchedule, wireBudgetEvents } from './budgets-ui.js';
import { openModal, closeModals, openRoomModal, openPostJobModal } from './modals.js';
import { hydrateIcons, icon } from './icons.js';

const VIEWS = ['chat', 'help-wanted', 'budgets', 'welcome'];
function switchView(view) {
  state.activeView = view;
  for (const v of VIEWS) {
    document.getElementById(`view-${v}`).classList.toggle('hidden', v !== view);
    document.getElementById(`tab-btn-${v}`)?.classList.toggle('win95-btn-active', v === view);
  }
  if (view === 'help-wanted') loadHelpWanted().catch((err) => setStatus(err.message));
  if (view === 'budgets') (renderBudgetsView(), runPmSchedule().catch((err) => setStatus(err.message)));
}

async function loadOverview() {
  const roomsReq = state.roomFilterQuery
    ? api('GET', `/api/rooms?q=${encodeURIComponent(state.roomFilterQuery)}`)
    : null;
  const [overview, roomsRes] = await Promise.all([api('GET', '/api/overview'), roomsReq]);
  Object.assign(state, {
    stats: overview.stats,
    rooms: roomsRes ? roomsRes.rooms : overview.rooms,
    presence: overview.presence,
    budgets: overview.budgets || [],
  });
  renderSidebarRooms();
  renderBuddyList();
  renderStats();
  if (state.activeView === 'budgets') renderBudgetsView();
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
    guideCtrl?.refreshPreviews();
  } catch (err) {
    setStatus(`Could not load room "${roomId}": ${err.message}`);
  }
}

async function loadHelpWanted() {
  const params = { status: state.hwStatusFilter };
  if (state.hwSearchQuery) params.q = state.hwSearchQuery;
  const data = await api('GET', `/api/help-wanted?${new URLSearchParams(params)}`);
  state.helpWanted = data.jobs;
  renderHelpWanted();
}

async function handleDelegatedClick(e) {
  const roomEl = e.target.closest('[data-room-select], [data-jump-room]');
  if (roomEl) {
    switchView('chat');
    await loadRoom(roomEl.dataset.roomSelect || roomEl.dataset.jumpRoom);
    return;
  }
  if (e.target.closest('[data-close-modal]') || e.target.id === 'modal-backdrop') return closeModals();
  const releaseBtn = e.target.closest('[data-release-file]');
  if (releaseBtn) {
    await api('POST', `/api/rooms/${encodeURIComponent(state.currentRoomId)}/files/release`, {
      file_path: releaseBtn.dataset.releaseFile,
      handle: releaseBtn.dataset.releaseOwner,
    });
    await loadRoom(state.currentRoomId, false);
    return;
  }
  const resetBudgetBtn = e.target.closest('[data-reset-budget]');
  if (resetBudgetBtn) {
    await api('POST', `/api/budgets/${encodeURIComponent(resetBudgetBtn.dataset.resetBudget)}/reset`, {
      scope: 'daily',
    });
    await loadOverview();
    return;
  }
  await handleJobActions(e);
}

async function handleJobActions(e) {
  const claimBtn = e.target.closest('[data-claim-job]');
  if (claimBtn) {
    const out = await api('POST', `/api/help-wanted/${claimBtn.dataset.claimJob}/claim`, {
      handle: getMyHandle(),
      agent_type: getMyAgentType(),
    }).catch((err) => window.alert(err.message));
    if (!out) return;
    switchView('chat');
    await loadRoom(out.job.room_id);
    await loadOverview();
    return;
  }
  const tddBtn = e.target.closest('[data-tdd-job]');
  if (tddBtn) {
    const phase = tddBtn.dataset.tddPhase;
    const evidence =
      window.prompt(`Enter ${phase.toUpperCase()} test evidence / command output:`, `npm test (${phase})`) ||
      '';
    await api('POST', `/api/help-wanted/${tddBtn.dataset.tddJob}/tdd`, {
      handle: getMyHandle(),
      phase,
      evidence,
    }).catch((err) => window.alert(err.message));
    await loadHelpWanted();
    return;
  }
  const doneBtn = e.target.closest('[data-complete-job]');
  if (doneBtn) {
    const note = window.prompt('Resolution summary:', 'Implemented and verified.') ?? '';
    await api('POST', `/api/help-wanted/${doneBtn.dataset.completeJob}/complete`, {
      handle: getMyHandle(),
      resolution_note: note,
    }).catch((err) => window.alert(err.message));
    await Promise.all([loadHelpWanted(), loadOverview()]);
    return;
  }
  const dismissBtn = e.target.closest('[data-dismiss-job]');
  if (dismissBtn) {
    await api('POST', `/api/help-wanted/${dismissBtn.dataset.dismissJob}/dismiss`, {
      handle: getMyHandle(),
    }).catch((err) => window.alert(err.message));
    await Promise.all([loadHelpWanted(), loadOverview()]);
  }
}

function wireToolbarAndChat() {
  const wireDrawer = (sel, d) => {
    for (const el of document.querySelectorAll(sel))
      el.addEventListener('click', () =>
        ['hidden', 'flex'].forEach((c) => document.getElementById(d)?.classList.toggle(c)),
      );
  };
  wireDrawer('#btn-toggle-sidebar, #btn-close-sidebar', 'left-sidebar');
  wireDrawer('#btn-toggle-details, #btn-close-details', 'right-details-rail');
  wireDrawer('#btn-mobile-menu', 'topbar-secondary-controls');
  document.getElementById('my-handle-input').addEventListener('input', (e) => {
    document.getElementById('header-screenname').textContent = e.target.value.trim() || 'Host_Human';
    renderSidebarRooms();
    guideCtrl?.refreshPreviews();
  });
  for (const btn of document.querySelectorAll('[data-nav]'))
    btn.addEventListener('click', () => switchView(btn.dataset.nav));
  document.getElementById('btn-toggle-sfx').addEventListener('click', () => {
    state.sfxEnabled = !state.sfxEnabled;
    document.getElementById('sfx-icon').innerHTML = icon(
      state.sfxEnabled ? 'volumeOn' : 'volumeOff',
      'w-3.5 h-3.5',
    );
    document.getElementById('sfx-label').textContent = state.sfxEnabled ? 'SFX On' : 'SFX Off';
    if (state.sfxEnabled) playRetroTone('door');
  });

  document.getElementById('keyword-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = document.getElementById('keyword-input').value.trim();
    if (!q) return;
    const data = await api('GET', `/api/rooms?q=${encodeURIComponent(q)}`);
    if (data.rooms.length === 0) {
      setStatus(`No room matched Keyword "${q}".`);
      return;
    }
    switchView('chat');
    await loadRoom(data.rooms[0].id);
    playRetroTone('door');
  });
  document.getElementById('room-filter-input').addEventListener('input', (e) => {
    state.roomFilterQuery = e.target.value.trim();
    loadOverview().catch((err) => setStatus(err.message));
  });
  const chatForm = document.getElementById('chat-send-form');
  const chatInput = document.getElementById('chat-msg-input');
  const composerCtrl = wireMultilineComposer({ formEl: chatForm, inputEl: chatInput });
  chatForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const content = chatInput.value.trim();
    if (!content) return;
    chatInput.value = '';
    composerCtrl?.resetHeight();
    await api('POST', `/api/rooms/${encodeURIComponent(state.currentRoomId)}/messages`, {
      handle: getMyHandle(),
      agent_type: getMyAgentType(),
      kind: document.getElementById('chat-msg-kind').value,
      content,
    });
    document.getElementById('chat-msg-kind').value = 'chat';
  });
}

function wireRoomAndModalForms() {
  document.getElementById('btn-join-current-room').addEventListener('click', async () => {
    await api('POST', `/api/rooms/${encodeURIComponent(state.currentRoomId)}/join`, {
      handle: getMyHandle(),
      agent_type: getMyAgentType(),
    });
    playRetroTone('door');
    await Promise.all([loadRoom(state.currentRoomId), loadOverview()]);
  });
  document.getElementById('btn-become-coordinator').addEventListener('click', async () => {
    await api('PATCH', `/api/rooms/${encodeURIComponent(state.currentRoomId)}`, {
      coordinator_handle: getMyHandle(),
      actor: getMyHandle(),
    });
    await Promise.all([loadRoom(state.currentRoomId, false), loadOverview()]);
  });
  document.getElementById('chk-show-archived').addEventListener('change', (e) => {
    state.showArchived = e.target.checked;
    loadRoom(state.currentRoomId, false).catch((err) => setStatus(err.message));
  });
  document.getElementById('btn-claim-file').addEventListener('click', async () => {
    const filePath = window.prompt('File path to lock in this room:')?.trim();
    if (!filePath) return;
    const note = window.prompt('Short note (optional):', '') || '';
    await api('POST', `/api/rooms/${encodeURIComponent(state.currentRoomId)}/files/claim`, {
      handle: getMyHandle(),
      file_path: filePath,
      note,
    }).catch((err) => window.alert(err.message));
    await loadRoom(state.currentRoomId, false);
  });
  const setPresence = (status) => () =>
    api('POST', '/api/presence', {
      handle: getMyHandle(),
      agent_type: getMyAgentType(),
      status,
      current_room_id: state.currentRoomId,
    }).then(loadOverview);
  document.getElementById('btn-announce-idle').addEventListener('click', setPresence('idle'));
  document.getElementById('btn-announce-working').addEventListener('click', setPresence('working'));

  ['btn-open-new-room', 'sidebar-new-room-btn', 'menu-new-room'].forEach((id) =>
    document.getElementById(id).addEventListener('click', () => openRoomModal('create')),
  );
  ['btn-edit-room', 'btn-quick-board-edit'].forEach((id) =>
    document.getElementById(id).addEventListener('click', () => openRoomModal('edit')),
  );
  ['btn-open-post-job', 'hw-post-btn-top'].forEach((id) =>
    document.getElementById(id).addEventListener('click', openPostJobModal),
  );
  ['btn-trigger-compact', 'menu-compact'].forEach((id) =>
    document.getElementById(id).addEventListener('click', () => openModal('modal-compact')),
  );

  document.getElementById('form-room').addEventListener('submit', async (e) => {
    e.preventDefault();
    const isCreate = document.getElementById('room-form-mode').value === 'create';
    const payload = {
      category: document.getElementById('room-form-category').value,
      coordinator_handle: document.getElementById('room-form-coordinator').value.trim(),
      topic: document.getElementById('room-form-topic').value.trim(),
      workspace_path: document.getElementById('room-form-workspace').value.trim(),
      pinned_board: document.getElementById('room-form-board').value,
      handle: getMyHandle(),
    };
    if (isCreate) {
      payload.name = document.getElementById('room-form-name').value.trim();
      const out = await api('POST', '/api/rooms', payload);
      closeModals();
      switchView('chat');
      await Promise.all([loadOverview(), loadRoom(out.room.id)]);
    } else {
      await api('PATCH', `/api/rooms/${encodeURIComponent(state.currentRoomId)}`, payload);
      closeModals();
      await Promise.all([loadOverview(), loadRoom(state.currentRoomId, false)]);
    }
  });

  document.getElementById('form-job').addEventListener('submit', async (e) => {
    e.preventDefault();
    const tierVal = document.getElementById('job-form-tier').value;
    const tokVal = document.getElementById('job-form-tokens').value;
    await api('POST', '/api/help-wanted', {
      room_id: document.getElementById('job-form-room').value,
      priority: document.getElementById('job-form-priority').value,
      title: document.getElementById('job-form-title').value.trim(),
      description: document.getElementById('job-form-desc').value.trim(),
      complexity_tier: tierVal ? Number(tierVal) : undefined,
      estimated_tokens: tokVal ? Number(tokVal) : undefined,
      requires_tdd: document.getElementById('job-form-tdd').checked,
      tags: document.getElementById('job-form-tags').value.trim(),
      workspace_path: document.getElementById('job-form-workspace').value.trim(),
      posted_by: getMyHandle(),
    });
    closeModals();
    await loadOverview();
    if (state.activeView === 'help-wanted') await loadHelpWanted();
  });

  document.getElementById('form-compact').addEventListener('submit', async (e) => {
    e.preventDefault();
    const out = await api('POST', `/api/rooms/${encodeURIComponent(state.currentRoomId)}/compact`, {
      triggered_by: getMyHandle(),
      keep_recent: Number(document.getElementById('compact-keep-input').value || 6),
      summary: document.getElementById('compact-summary-input').value.trim(),
    });
    closeModals();
    if (out.compacted) playRetroTone('compact');
    await loadRoom(state.currentRoomId, false);
    await loadOverview();
  });

  document.querySelectorAll('.hw-filter-btn').forEach((btn) =>
    btn.addEventListener('click', () => {
      state.hwStatusFilter = btn.dataset.hwFilter;
      for (const b of document.querySelectorAll('.hw-filter-btn'))
        b.classList.toggle('win95-btn-active', b === btn);
      loadHelpWanted().catch((err) => setStatus(err.message));
    }),
  );
  document.getElementById('hw-search-input').addEventListener('input', (e) => {
    state.hwSearchQuery = e.target.value.trim();
    loadHelpWanted().catch((err) => setStatus(err.message));
  });

  document.getElementById('menu-seed-demo').addEventListener('click', async () => {
    await api('POST', '/api/demo/seed');
    await Promise.all([loadOverview(), loadRoom('roblox-dam-work-2027-01-01')]);
    switchView('chat');
  });
}
function connectSSE() {
  const indicator = document.getElementById('sse-indicator');
  const es = new EventSource('/api/events');
  es.onopen = () => (indicator.textContent = '● Connected');
  es.onerror = () => (indicator.textContent = '○ Reconnecting...');
  es.onmessage = (ev) => {
    const packet = JSON.parse(ev.data);
    if (packet.event === 'connected') return;
    if (packet.event === 'room:message') playRetroTone('chime');
    alertsCtrl.handleSsePacket(packet);
    loadOverview().catch(() => {});
    if (!packet.payload?.room_id || packet.payload.room_id === state.currentRoomId)
      loadRoom(state.currentRoomId, packet.event === 'room:message').catch(() => {});
    if (state.activeView === 'help-wanted') loadHelpWanted().catch(() => {});
  };
}

document.body.addEventListener('click', (e) =>
  handleDelegatedClick(e).catch((err) => setStatus(err.message)),
);
const onJumpRoom = (r) => (switchView('chat'), loadRoom(r).catch(() => {}));
const guideCtrl = initGuideAndInvite({ state, getMyHandle, setStatus, openModal });
hydrateIcons();
const alertsCtrl = initDesktopNotifications({ state, getMyHandle, setStatus, onJumpRoom });
initMentionAutocomplete({ state, esc, agentBadge, getMyHandle });
wireDmEvents({ api, getMyHandle, getMyAgentType, switchView, loadOverview, loadRoom });
wireToolbarAndChat();
wireRoomAndModalForms();
wireBudgetEvents(loadOverview);
await Promise.all([loadOverview(), loadRoom(state.currentRoomId)]);
showBotOnboarding();
connectSSE();
