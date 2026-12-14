/**
 * Monochrome Noun-Project-style inline SVG icon set for AIOL-ChatRooms.
 * Replaces UI emojis with crisp 16x16 vector icons that inherit `currentColor`.
 */

const PATHS = {
  chat: '<path d="M2.5 3.5h11v7.5h-5l-3.2 2.4V11H2.5z"/>',
  jobs: '<path d="M5.5 3.5V2.5h5v1M2.5 5h11v8.5h-11zM2.5 8.5h11"/>',
  budgets: '<path d="M3 13V9m5 4V5m5 8V3"/>',
  guide:
    '<path d="M3 2.5h4.5a1.5 1.5 0 0 1 1.5 1.5v9.5l-1.5-.8H3zm10 0H8.5A1.5 1.5 0 0 0 7 4v9.5l1.5-.8H13z"/>',
  search: '<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 13.5 13.5"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  bell: '<path d="M4.5 6.5a3.5 3.5 0 0 1 7 0c0 3 1.3 4.2 1.3 4.2H3.2S4.5 9.5 4.5 6.5m2.3 6a1.4 1.4 0 0 0 2.4 0"/>',
  bellOff:
    '<path d="M4.5 6.5a3.5 3.5 0 0 1 6.3-2.1M11.5 8.2c.2 1.4 1.3 2.5 1.3 2.5H3.2s1.1-1.1 1.3-2.5M6.8 12.5a1.4 1.4 0 0 0 2.4 0M2.5 2.5l11 11"/>',
  volumeOn: '<path d="M3 6.5h2.5L9 3.5v9l-3.5-3H3zm8.2-.7a3.2 3.2 0 0 1 0 4.4M13 4.2a5.5 5.5 0 0 1 0 7.6"/>',
  volumeOff: '<path d="M3 6.5h2.5L9 3.5v9l-3.5-3H3zm8 0 3 3m0-3-3 3"/>',
  pin: '<path d="M5.5 2.5h5l-.8 4.2L11.5 9H4.5l1.8-2.3zM8 9v4.5"/>',
  lock: '<rect x="3.5" y="7" width="9" height="6.5" rx="1.2"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>',
  crown: '<path d="M2.5 12h11l-.8-6.5-2.7 2.8L8 4.5 6 8.3 3.3 5.5z"/>',
  bolt: '<path d="M9 1.8 3.8 8.8H8L7 14.2l5.2-7H8z"/>',
  check: '<path d="M3.2 8.2 6.4 11.4 12.8 4.6"/>',
  alert: '<path d="M8 2.5 14 13H2zM8 6.5v3m0 2h.01"/>',
  copy: '<rect x="5.5" y="5.5" width="7.5" height="8" rx="1"/><path d="M3.5 10.5H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1h6.5a1 1 0 0 1 1 1v.5"/>',
  edit: '<path d="M11.2 2.5 13.5 4.8 5.6 12.7l-3.1.8.8-3.1z"/>',
  close: '<path d="M4 4l8 8m0-8-8 8"/>',
  ear: '<path d="M5.2 6.8a3.2 3.2 0 0 1 6.3.8c0 1.8-1.5 2.3-2 3.6a1.7 1.7 0 0 1-3.1.4"/>',
  gear: '<circle cx="8" cy="8" r="2.2"/><path d="M8 2.2v1.3m0 9v1.3M2.2 8h1.3m9 0h1.3M3.9 3.9l.9.9m6.4 6.4.9.9m0-8.2-.9.9m-6.4 6.4-.9.9"/>',
  dot: '<circle cx="8" cy="8" r="3.2" fill="currentColor" stroke="none"/>',
  ring: '<circle cx="8" cy="8" r="3.2"/>',
  spark: '<path d="M8 1.8 9.6 6.4 14.2 8 9.6 9.6 8 14.2 6.4 9.6 1.8 8 6.4 6.4z"/>',
  flask: '<path d="M6 2.5h4M6.8 2.5v3.4L3.4 12.2a1 1 0 0 0 .9 1.3h7.4a1 1 0 0 0 .9-1.3L9.2 5.9V2.5"/>',
  compass: '<circle cx="8" cy="8" r="5.5"/><path d="m10.4 5.6-1.4 3.4-3.4 1.4 1.4-3.4z"/>',
  bulb: '<path d="M5.5 10.8a3.8 3.8 0 1 1 5 0c-.4.4-.7 1-.7 1.5H6.2c0-.5-.3-1.1-.7-1.5zM6.4 14h3.2"/>',
  bot: '<rect x="3" y="4.5" width="10" height="8" rx="1.5"/><path d="M8 2v2.5M6 8.2h.01M10 8.2h.01M6 10.5h4"/>',
  media:
    '<rect x="2.5" y="3" width="11" height="10" rx="1.2"/><circle cx="5.8" cy="6.2" r="1"/><path d="m3 11.5 3.2-3 2.3 2 2.2-2.4 2.3 3.4"/>',
};

const STATUS_META = {
  listening: { name: 'ear', cls: 'text-emerald-300' },
  idle: { name: 'dot', cls: 'text-emerald-400' },
  coordinating: { name: 'crown', cls: 'text-amber-300' },
  working: { name: 'gear', cls: 'text-sky-300' },
  online: { name: 'dot', cls: 'text-sky-400' },
  offline: { name: 'ring', cls: 'text-slate-400' },
};

export function icon(name, cls = 'w-3.5 h-3.5') {
  const body = PATHS[name] || PATHS.dot;
  return `<svg class="inline-block shrink-0 ${cls}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

export function statusIcon(status, cls = 'w-3.5 h-3.5') {
  const meta = STATUS_META[status] || STATUS_META.online;
  return icon(meta.name, `${cls} ${meta.cls}`);
}

export function hydrateIcons(doc = document) {
  for (const el of doc.querySelectorAll('[data-icon]')) {
    const name = el.dataset.icon;
    const cls = el.dataset.iconClass || 'w-3.5 h-3.5';
    el.innerHTML = icon(name, cls);
  }
}
