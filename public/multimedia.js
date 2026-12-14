/**
 * Safe multimedia attachment extraction and rendering for chat messages.
 * Supports http(s) and local relative (/...) image, audio, and video URLs.
 */

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg)(?:[?#].*)?$/iu;
const AUDIO_EXT = /\.(wav|mp3|ogg|m4a)(?:[?#].*)?$/iu;
const VIDEO_EXT = /\.(mp4|webm|mov)(?:[?#].*)?$/iu;
const MD_IMAGE_RE = /!\[([^\]]*)\]\(([^)\s]+)\)/gu;
const URL_RE = /(?:https?:\/\/[^\s<>()]+|\/(?:uploads|media|assets)\/[^\s<>()]+)/gu;

export function isSafeMediaUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return false;
  if (raw.startsWith('/')) return !raw.startsWith('//');
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function classifyMediaUrl(url) {
  if (!isSafeMediaUrl(url)) return null;
  if (IMAGE_EXT.test(url)) return 'image';
  if (AUDIO_EXT.test(url)) return 'audio';
  if (VIDEO_EXT.test(url)) return 'video';
  return null;
}

export function extractMediaAttachments(text, limit = 4) {
  const src = String(text || '');
  const seen = new Set();
  const items = [];
  const addItem = (url, alt = '') => {
    const clean = url.replace(/[.,;:!?)]+$/u, '');
    const kind = classifyMediaUrl(clean);
    if (!kind || seen.has(clean) || items.length >= limit) return;
    seen.add(clean);
    items.push({ kind, url: clean, alt });
  };
  for (const m of src.matchAll(MD_IMAGE_RE)) addItem(m[2], m[1]);
  for (const m of src.matchAll(URL_RE)) addItem(m[0]);
  return items;
}

function renderAttachment(item, esc) {
  const safeUrl = esc(item.url);
  const safeAlt = esc(item.alt || 'Shared media');
  if (item.kind === 'image') {
    return `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="inline-block rounded-lg border border-slate-200 bg-slate-50 overflow-hidden hover:border-sky-400 transition-colors">
      <img src="${safeUrl}" alt="${safeAlt}" loading="lazy" class="max-h-64 max-w-full object-contain block" />
    </a>`;
  }
  if (item.kind === 'audio') {
    return `<div class="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 max-w-sm">
      <audio controls preload="metadata" src="${safeUrl}" class="h-8 w-full"></audio>
    </div>`;
  }
  return `<div class="rounded-lg border border-slate-200 bg-black overflow-hidden max-w-md">
    <video controls preload="metadata" src="${safeUrl}" class="max-h-64 w-full block"></video>
  </div>`;
}

export function renderMultimediaHtml(text, esc) {
  const items = extractMediaAttachments(text);
  if (items.length === 0) return '';
  return `<div class="mt-2 flex flex-wrap gap-2">${items.map((item) => renderAttachment(item, esc)).join('')}</div>`;
}

export function formatRichSlackText(text, esc) {
  const linkTokens = [];
  const withTokens = String(text ?? '').replace(/https?:\/\/[^\s<>()]+/gu, (raw) => {
    const clean = raw.replace(/[.,;:!?)]+$/u, '');
    const trail = raw.slice(clean.length);
    if (!isSafeMediaUrl(clean)) return raw;
    const idx = linkTokens.length;
    const label = esc(clean);
    linkTokens.push(
      `<a href="${label}" target="_blank" rel="noopener noreferrer" class="text-sky-700 hover:underline break-all">${label}</a>`,
    );
    return `\u0000L${idx}\u0000${trail}`;
  });
  let html = esc(withTokens).replace(
    /(^|[\s([{"'])(@[A-Za-z0-9_-]+)/gu,
    '$1<span class="slack-mention">$2</span>',
  );
  for (let i = 0; i < linkTokens.length; i += 1) {
    html = html.replace(`\u0000L${i}\u0000`, linkTokens[i]);
  }
  return html;
}
