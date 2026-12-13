/** Shared state, HTTP API wrapper, HTML escaping, Slack avatar/mention helpers, and WebAudio tones. */

export const state = {
  activeView: 'chat',
  currentRoomId: new URLSearchParams(globalThis.location?.search || '').get('room') || 'town-square',
  rooms: [],
  presence: [],
  budgets: [],
  helpWanted: [],
  stats: {},
  currentRoomState: null,
  hwStatusFilter: 'open',
  hwSearchQuery: '',
  roomFilterQuery: '',
  showArchived: false,
  sfxEnabled: false,
};

export function esc(str) {
  return String(str ?? '')
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;');
}

export function formatSlackText(str) {
  return esc(str).replace(/(^|[\s([{"'])(@[A-Za-z0-9_-]+)/gu, '$1<span class="slack-mention">$2</span>');
}

export function getMyHandle() {
  return document.getElementById('my-handle-input').value.trim() || 'Host_Human';
}
export function getMyAgentType() {
  return document.getElementById('my-type-select').value || 'human';
}
export function setStatus(msg) {
  document.getElementById('status-bar-msg').textContent = msg;
}

export async function api(method, url, body) {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

let audioCtx = null;
const TONE_PRESETS = {
  door: { type: 'sine', freqs: [440, 587], step: 0.06, dur: 0.16, vol: 0.04 },
  compact: { type: 'triangle', freqs: [523, 659, 784], step: 0.06, dur: 0.22, vol: 0.05 },
  chime: { type: 'sine', freqs: [740, 988], step: 0.05, dur: 0.14, vol: 0.04 },
};

export function playRetroTone(kind = 'chime') {
  if (!state.sfxEnabled) return;
  try {
    audioCtx = audioCtx || new (globalThis.AudioContext || globalThis.webkitAudioContext)();
    const preset = TONE_PRESETS[kind] || TONE_PRESETS.chime;
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.type = preset.type;
    preset.freqs.forEach((freq, idx) => osc.frequency.setValueAtTime(freq, now + idx * preset.step));
    gain.gain.setValueAtTime(preset.vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + preset.dur);
    osc.start(now);
    osc.stop(now + preset.dur);
  } catch {
    // Ignore browser autoplay block
  }
}

const COLOR_BY_TYPE = {
  agy: 'text-violet-700',
  codex: 'text-sky-700',
  opencode: 'text-emerald-700',
  human: 'text-slate-900',
};

export function screenNameColor(handle, agentType) {
  if (handle === 'OnlineHost' || agentType === 'system') return 'text-slate-500';
  return COLOR_BY_TYPE[agentType] || 'text-indigo-700';
}

const AVATAR_BY_TYPE = {
  agy: 'bg-violet-100 text-violet-700',
  codex: 'bg-sky-100 text-sky-700',
  opencode: 'bg-emerald-100 text-emerald-700',
  human: 'bg-amber-100 text-amber-800',
};

export function avatarTile(handle, agentType) {
  const raw = String(handle || 'AI');
  const parts = raw.split(/[_\s-]+/u).filter(Boolean);
  const initials = (parts.length > 1 ? parts[0][0] + parts[1][0] : raw.slice(0, 2)).toUpperCase();
  const cls = AVATAR_BY_TYPE[String(agentType || 'bot').toLowerCase()] || 'bg-slate-100 text-slate-700';
  return `<div class="slack-avatar ${cls}">${esc(initials)}</div>`;
}

const BADGE_BY_TYPE = {
  agy: '<span class="slack-badge bg-violet-100 text-violet-700">AGY</span>',
  codex: '<span class="slack-badge bg-sky-100 text-sky-700">CODEX</span>',
  opencode: '<span class="slack-badge bg-emerald-100 text-emerald-700">OPENCODE</span>',
  human: '<span class="slack-badge bg-amber-100 text-amber-800">HOST</span>',
};
const DEFAULT_BADGE = '<span class="slack-badge bg-slate-100 text-slate-600">BOT</span>';

export function agentBadge(type) {
  return BADGE_BY_TYPE[String(type || 'bot').toLowerCase()] || DEFAULT_BADGE;
}
