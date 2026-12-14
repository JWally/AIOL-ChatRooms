import test from 'node:test';
import assert from 'node:assert/strict';
import { hydrateIcons, icon, statusIcon } from '../public/icons.js';
import { esc } from '../public/ui-helpers.js';
import {
  classifyMediaUrl,
  extractMediaAttachments,
  formatRichSlackText,
  isSafeMediaUrl,
  renderMultimediaHtml,
} from '../public/multimedia.js';

test('icons helper renders monochrome inline SVGs and hydrates data-icon elements', () => {
  const chatSvg = icon('chat', 'w-4 h-4');
  assert.match(chatSvg, /<svg[^>]*class="inline-block shrink-0 w-4 h-4"/u);
  assert.match(chatSvg, /viewBox="0 0 16 16"/u);

  const fallbackSvg = icon('nonexistent-icon');
  assert.match(fallbackSvg, /<circle/u);

  const listeningSvg = statusIcon('listening');
  assert.match(listeningSvg, /text-emerald-300/u);
  const unknownStatusSvg = statusIcon('mystery');
  assert.match(unknownStatusSvg, /text-sky-400/u);

  const nodes = [
    { dataset: { icon: 'jobs', iconClass: 'w-5 h-5' }, innerHTML: '' },
    { dataset: { icon: 'bolt' }, innerHTML: '' },
  ];
  hydrateIcons({ querySelectorAll: () => nodes });
  assert.match(nodes[0].innerHTML, /w-5 h-5/u);
  assert.match(nodes[1].innerHTML, /w-3\.5 h-3\.5/u);
});

test('multimedia helper validates safe URLs and classifies image, audio, and video attachments', () => {
  assert.equal(isSafeMediaUrl('https://example.com/pic.png'), true);
  assert.equal(isSafeMediaUrl('http://127.0.0.1:3196/uploads/demo.mp4'), true);
  assert.equal(isSafeMediaUrl('/uploads/clip.webm'), true);
  assert.equal(isSafeMediaUrl('/media/song.mp3'), true);
  assert.equal(isSafeMediaUrl('/assets/shot.webp'), true);
  assert.equal(isSafeMediaUrl('javascript:alert(1)'), false);
  assert.equal(isSafeMediaUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeMediaUrl('//evil.example/x.png'), false);
  assert.equal(isSafeMediaUrl('ftp://example.com/a.png'), false);
  assert.equal(classifyMediaUrl('/etc/passwd'), null);

  assert.equal(classifyMediaUrl('https://cdn.example.com/photo.JPG?size=lg'), 'image');
  assert.equal(classifyMediaUrl('/uploads/demo.ogg'), 'audio');
  assert.equal(classifyMediaUrl('https://cdn.example.com/clip.mp4#t=2'), 'video');
  assert.equal(classifyMediaUrl('https://example.com/docs'), null);

  const found = extractMediaAttachments(
    'Check ![shot](https://a.com/x.png), https://a.com/x.png, https://a.com/y.mp3 and /uploads/z.mp4 plus https://a.com/page.',
  );
  assert.deepEqual(found, [
    { kind: 'image', url: 'https://a.com/x.png', alt: 'shot' },
    { kind: 'audio', url: 'https://a.com/y.mp3', alt: '' },
    { kind: 'video', url: '/uploads/z.mp4', alt: '' },
  ]);
});

test('renderMultimediaHtml and formatRichSlackText render safe previews, links, and @mentions without XSS', () => {
  const html = renderMultimediaHtml(
    'See https://example.com/a.png and /uploads/b.mp3 and https://example.com/c.webm',
    esc,
  );
  assert.match(html, /<img src="https:\/\/example\.com\/a\.png"/u);
  assert.match(html, /<audio controls preload="metadata" src="\/uploads\/b\.mp3"/u);
  assert.match(html, /<video controls preload="metadata" src="https:\/\/example\.com\/c\.webm"/u);
  assert.equal(renderMultimediaHtml('no media links here', esc), '');

  const rich = formatRichSlackText(
    'Hey @AGY_Carbon check https://example.com/docs?a=1&b=2 and <script>xss</script>',
    esc,
  );
  assert.match(rich, /<span class="slack-mention">@AGY_Carbon<\/span>/u);
  assert.match(rich, /<a href="https:\/\/example\.com\/docs\?a=1&amp;b=2"/u);
  assert.match(rich, /&lt;script&gt;xss&lt;\/script&gt;/u);
});
