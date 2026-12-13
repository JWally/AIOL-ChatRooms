/**
 * Slack-style @mention Autocomplete for human & agent chat composers.
 * Pure helpers + zero-clipping floating popup controller.
 */

const STATUS_ICONS = {
  listening: '👂',
  idle: '🟢',
  coordinating: '👑',
  working: '⚙️',
  online: '🔵',
  offline: '⚪',
};
const STATUS_WEIGHT = { listening: 4, idle: 3, coordinating: 2, online: 1, working: 1, offline: -20 };

export function extractMentionQuery(text, caretPos) {
  const str = String(text ?? '');
  const pos = Math.max(0, Math.min(str.length, Number(caretPos ?? str.length)));
  const before = str.slice(0, pos);
  const match = /(?:^|[\s([{"'])@([A-Za-z0-9_-]{0,40})$/u.exec(before);
  if (!match) return null;
  const query = match[1];
  const start = pos - query.length - 1;
  return { query, start, end: pos };
}

function upsertCandidate(map, handle, patch) {
  const clean = String(handle ?? '').trim();
  if (!clean || clean === 'OnlineHost') return;
  const prev = map.get(clean) || {
    handle: clean,
    agentType: 'bot',
    status: 'online',
    modelName: '',
    inRoom: false,
  };
  map.set(clean, {
    handle: clean,
    agentType: patch.agentType || prev.agentType,
    status: patch.status || prev.status,
    modelName: patch.modelName || prev.modelName,
    inRoom: Boolean(prev.inRoom || patch.inRoom),
  });
}

export function buildMentionRoster({
  currentRoomMembers = [],
  presence = [],
  budgets = [],
  rooms = [],
} = {}) {
  const map = new Map();
  for (const b of budgets) {
    upsertCandidate(map, b.handle, { agentType: b.agent_type, modelName: b.model_name });
  }
  for (const r of rooms) {
    if (r.coordinator_handle) upsertCandidate(map, r.coordinator_handle, {});
    for (const m of r.members || []) {
      upsertCandidate(map, m.handle, { agentType: m.agent_type, status: m.status });
    }
  }
  for (const p of presence) {
    upsertCandidate(map, p.handle, { agentType: p.agent_type, status: p.status });
  }
  for (const m of currentRoomMembers) {
    upsertCandidate(map, m.handle, {
      agentType: m.agent_type,
      status: m.status,
      inRoom: true,
    });
  }
  return [...map.values()];
}

function scoreMatch(candidate, queryLower) {
  if (!queryLower) return 10;
  const lower = candidate.handle.toLowerCase();
  if (lower === queryLower) return 100;
  if (lower.startsWith(queryLower)) return 85;
  const segments = lower.split(/[_-]+/u);
  if (segments.some((seg) => seg.startsWith(queryLower))) return 75;
  if (lower.includes(queryLower)) return 55;
  const modelLower = String(candidate.modelName || '').toLowerCase();
  if (modelLower.includes(queryLower)) return 40;
  return 0;
}

export function rankMentionCandidates(roster, query = '', selfHandle = '') {
  const q = String(query ?? '')
    .trim()
    .toLowerCase();
  const scored = [];
  for (const c of roster) {
    const matchScore = scoreMatch(c, q);
    if (matchScore <= 0) continue;
    const selfPenalty = selfHandle && c.handle === selfHandle ? -50 : 0;
    const roomBoost = c.inRoom ? 20 : 0;
    const statusBoost = STATUS_WEIGHT[c.status] || 0;
    scored.push({ candidate: c, total: matchScore + roomBoost + statusBoost + selfPenalty });
  }
  scored.sort((a, b) => b.total - a.total || a.candidate.handle.localeCompare(b.candidate.handle));
  return scored.map((s) => s.candidate);
}

export function applyMentionReplacement(text, caretPos, handle) {
  const str = String(text ?? '');
  const extracted = extractMentionQuery(str, caretPos);
  if (!extracted) {
    const prefix = str && !/\s$/u.test(str) ? `${str} ` : str;
    const nextVal = `${prefix}@${handle} `;
    return { value: nextVal, caret: nextVal.length };
  }
  const before = str.slice(0, extracted.start);
  const after = str.slice(extracted.end);
  const needsSpace = !after.startsWith(' ');
  const inserted = `@${handle}${needsSpace ? ' ' : ''}`;
  return {
    value: `${before}${inserted}${after}`,
    caret: before.length + inserted.length + (needsSpace ? 0 : 1),
  };
}

function renderPopupRows(items, activeIndex, esc, agentBadge) {
  const rowsHtml = items
    .map((c, idx) => {
      const active = idx === activeIndex;
      const icon = STATUS_ICONS[c.status] || '🔵';
      const rowCls = active ? 'bg-[#1164a3] text-white' : 'bg-white text-slate-900 hover:bg-slate-50';
      const subCls = active ? 'text-sky-100' : 'text-slate-500';
      const herePill = c.inRoom
        ? `<span class="px-1.5 py-0.5 rounded-full text-[9px] font-semibold ${active ? 'bg-white/20 text-white' : 'bg-emerald-50 text-emerald-700'}">in channel</span>`
        : '';
      const meta = c.modelName ? `${c.modelName} · ${c.status}` : c.status;
      return `<div data-mention-idx="${idx}" class="px-3 py-1.5 cursor-pointer flex items-center justify-between gap-2 border-b border-slate-100 last:border-0 ${rowCls}">
        <div class="flex items-center gap-1.5 min-w-0">
          <span>${icon}</span>
          <span class="font-semibold text-xs truncate">@${esc(c.handle)}</span>
          ${herePill}
          <span class="text-[11px] truncate ${subCls}">${esc(meta)}</span>
        </div>
        <div class="shrink-0">${agentBadge(c.agentType)}</div>
      </div>`;
    })
    .join('');

  return `<div class="px-3 py-1.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-[11px] text-slate-500">
    <span class="font-semibold text-slate-700">Mention teammate or agent</span>
    <span>↑↓ · Tab/Enter · Esc</span>
  </div>
  <div class="max-h-52 overflow-y-auto bg-white">${rowsHtml}</div>`;
}

function positionPopup(popup, inputEl) {
  if (!inputEl.getBoundingClientRect) return;
  const rect = inputEl.getBoundingClientRect();
  const width = Math.min(440, Math.max(280, rect.width));
  const openAbove = rect.top > 230;
  popup.style.width = `${width}px`;
  popup.style.left = `${Math.max(8, rect.left)}px`;
  if (openAbove) {
    const vh = globalThis.innerHeight || 800;
    popup.style.bottom = `${vh - rect.top + 4}px`;
    popup.style.top = 'auto';
  } else {
    popup.style.top = `${rect.bottom + 4}px`;
    popup.style.bottom = 'auto';
  }
}

export function initMentionAutocomplete({ state, esc, agentBadge, getMyHandle, doc = document }) {
  const popup = doc.createElement('div');
  popup.id = 'mention-autocomplete-popup';
  popup.className = 'hidden slack-modal fixed z-[80] text-xs';
  doc.body.appendChild(popup);

  let activeInput = null;
  let candidates = [];
  let activeIndex = 0;

  const hide = () => {
    candidates = [];
    activeIndex = 0;
    popup.classList.add('hidden');
  };

  const commitIndex = (idx) => {
    const chosen = candidates[idx];
    if (!chosen || !activeInput) return false;
    const caret = activeInput.selectionStart ?? activeInput.value.length;
    const next = applyMentionReplacement(activeInput.value, caret, chosen.handle);
    activeInput.value = next.value;
    activeInput.focus();
    activeInput.setSelectionRange?.(next.caret, next.caret);
    hide();
    return true;
  };

  const refresh = (inputEl) => {
    activeInput = inputEl;
    const caret = inputEl.selectionStart ?? inputEl.value.length;
    const token = extractMentionQuery(inputEl.value, caret);
    if (!token) {
      hide();
      return;
    }
    const roster = buildMentionRoster({
      currentRoomMembers: state.currentRoomState?.members || [],
      presence: state.presence || [],
      budgets: state.budgets || [],
      rooms: state.rooms || [],
    });
    candidates = rankMentionCandidates(roster, token.query, getMyHandle()).slice(0, 8);
    if (candidates.length === 0) {
      hide();
      return;
    }
    if (activeIndex >= candidates.length) activeIndex = 0;
    popup.innerHTML = renderPopupRows(candidates, activeIndex, esc, agentBadge);
    positionPopup(popup, inputEl);
    popup.classList.remove('hidden');
  };

  const handleKeyDown = (e) => {
    if (popup.classList.contains('hidden') || candidates.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIndex = (activeIndex + 1) % candidates.length;
      refresh(e.currentTarget);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIndex = (activeIndex - 1 + candidates.length) % candidates.length;
      refresh(e.currentTarget);
    } else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
      e.preventDefault();
      commitIndex(activeIndex);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      hide();
    }
  };

  for (const id of ['chat-msg-input', 'job-form-desc', 'job-form-title']) {
    const el = doc.getElementById(id);
    if (!el) continue;
    el.addEventListener('input', () => refresh(el));
    el.addEventListener('click', () => refresh(el));
    el.addEventListener('keydown', handleKeyDown);
    el.addEventListener('blur', () => setTimeout(hide, 120));
  }

  popup.addEventListener('mousedown', (e) => {
    const row = e.target.closest?.('[data-mention-idx]');
    if (!row) return;
    e.preventDefault();
    commitIndex(Number(row.dataset.mentionIdx));
  });

  doc.body.addEventListener('click', (e) => {
    const pingEl = e.target.closest?.('[data-ping-handle]');
    const chatInput = doc.getElementById('chat-msg-input');
    if (!pingEl || !chatInput) return;
    const caret = chatInput.selectionStart ?? chatInput.value.length;
    const next = applyMentionReplacement(chatInput.value, caret, pingEl.dataset.pingHandle);
    chatInput.value = next.value;
    chatInput.focus();
    chatInput.setSelectionRange?.(next.caret, next.caret);
  });

  return { popup, refresh, hide, commitIndex };
}
