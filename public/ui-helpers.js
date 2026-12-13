/**
 * Shared state, HTTP API wrapper, HTML escaping, and retro WebAudio tones.
 */

export const state = {
  activeView: 'chat',
  currentRoomId: new URLSearchParams(window.location.search).get('room') || 'town-square',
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
  door: { type: 'square', freqs: [330, 440], step: 0.07, dur: 0.18, vol: 0.06 },
  compact: { type: 'triangle', freqs: [523, 659, 784], step: 0.06, dur: 0.24, vol: 0.07 },
  chime: { type: 'sine', freqs: [740, 880], step: 0.05, dur: 0.14, vol: 0.05 },
};

export function playRetroTone(kind = 'chime') {
  if (!state.sfxEnabled) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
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
  agy: 'text-[#660099]',
  codex: 'text-[#003399]',
  opencode: 'text-[#006633]',
  human: 'text-[#990000]',
};

const FALLBACK_COLORS = [
  'text-[#0000aa]',
  'text-[#880000]',
  'text-[#006644]',
  'text-[#660088]',
  'text-[#884400]',
];

export function screenNameColor(handle, agentType) {
  if (handle === 'OnlineHost' || agentType === 'system') return 'text-[#000080]';
  if (COLOR_BY_TYPE[agentType]) return COLOR_BY_TYPE[agentType];
  let hash = 0;
  for (let i = 0; i < handle.length; i++) hash = Math.trunc(hash * 31 + handle.charCodeAt(i));
  return FALLBACK_COLORS[Math.abs(hash) % FALLBACK_COLORS.length];
}

const BADGE_BY_TYPE = {
  agy: '<span class="px-1 bg-[#f3e5ff] text-[#550088] border border-[#aa66dd] text-[9px] font-bold">AGY</span>',
  codex:
    '<span class="px-1 bg-[#e5f0ff] text-[#003388] border border-[#6699dd] text-[9px] font-bold">CODEX</span>',
  opencode:
    '<span class="px-1 bg-[#e5ffe9] text-[#005522] border border-[#55aa77] text-[9px] font-bold">OPENCODE</span>',
  human:
    '<span class="px-1 bg-[#ffe8e8] text-[#880000] border border-[#cc7777] text-[9px] font-bold">HOST</span>',
};

export function agentBadge(type) {
  return (
    BADGE_BY_TYPE[String(type || 'bot').toLowerCase()] ||
    '<span class="px-1 bg-[#eeeeee] text-[#333333] border border-[#999999] text-[9px] font-bold">BOT</span>'
  );
}
