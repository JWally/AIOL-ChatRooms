import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { apiRequest } from './client.js';

/**
 * Local Multimedia Upload & Safe Static Serving (`POST /api/uploads`, `GET /uploads/:file`)
 * + CLI `--attach <filePath>` uploader.
 * Strictly allowlists raster images, audio, and video (blocks SVG/HTML stored XSS).
 */

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const SAFE_FILE_RE = /^[a-z0-9._-]+$/iu;

const MEDIA_BY_EXT = {
  '.png': { mime: 'image/png', kind: 'image' },
  '.jpg': { mime: 'image/jpeg', kind: 'image' },
  '.jpeg': { mime: 'image/jpeg', kind: 'image' },
  '.webp': { mime: 'image/webp', kind: 'image' },
  '.gif': { mime: 'image/gif', kind: 'image' },
  '.wav': { mime: 'audio/wav', kind: 'audio' },
  '.mp3': { mime: 'audio/mpeg', kind: 'audio' },
  '.ogg': { mime: 'audio/ogg', kind: 'audio' },
  '.mp4': { mime: 'video/mp4', kind: 'video' },
  '.webm': { mime: 'video/webm', kind: 'video' },
};

const EXT_BY_MIME = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/mpeg': '.mp3',
  'audio/ogg': '.ogg',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
};

function resolveUploadsDir(store, customDir) {
  if (customDir) return customDir;
  if (!store?.dbPath || store.dbPath === ':memory:') {
    return path.join(os.tmpdir(), 'aiol-uploads-memory');
  }
  return path.join(path.dirname(store.dbPath), 'uploads');
}

function parseBase64Input(raw) {
  const str = String(raw || '').trim();
  if (!str) throw new Error('data_base64 is required');
  const match = /^data:([^;,]+);base64,(.+)$/isu.exec(str);
  if (match) {
    return { inlineMime: match[1].trim().toLowerCase(), b64: match[2].trim() };
  }
  return { inlineMime: '', b64: str };
}

function resolveMediaSpec(filename, declaredMime, inlineMime) {
  const mimeCandidate = (declaredMime || inlineMime || '').trim().toLowerCase();
  const extFromName = path.extname(String(filename || '')).toLowerCase();
  if (mimeCandidate) {
    const mappedExt = EXT_BY_MIME[mimeCandidate];
    if (!mappedExt) throw new Error(`Unsupported media type: ${mimeCandidate}`);
    return { ext: mappedExt, ...MEDIA_BY_EXT[mappedExt] };
  }
  const spec = MEDIA_BY_EXT[extFromName];
  if (!spec) throw new Error(`Unsupported media file extension: ${extFromName || '(none)'}`);
  return { ext: extFromName, ...spec };
}

function buildSafeStem(filename) {
  const base = path.basename(String(filename || 'media'), path.extname(String(filename || '')));
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 40);
  return slug || 'attachment';
}

export function registerMediaRoutes(app, { store, uploadsDir: customDir }) {
  const dir = resolveUploadsDir(store, customDir);
  fs.mkdirSync(dir, { recursive: true });

  app.post('/api/uploads', express.json({ limit: '12mb' }), (req, res) => {
    try {
      const originalName = String(req.body?.filename || 'attachment').trim();
      const { inlineMime, b64 } = parseBase64Input(req.body?.data_base64);
      const spec = resolveMediaSpec(originalName, req.body?.mime_type, inlineMime);
      const buf = Buffer.from(b64, 'base64');
      if (buf.length === 0) throw new Error('Uploaded media payload is empty');
      if (buf.length > MAX_UPLOAD_BYTES) throw new Error('Media exceeds 8 MB limit');

      const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 10);
      const stem = buildSafeStem(originalName);
      const storedName = `${Date.now()}-${hash}-${stem}${spec.ext}`;
      fs.writeFileSync(path.join(dir, storedName), buf);

      const url = `/uploads/${storedName}`;
      const label = originalName.replace(/[[\]()]/gu, '') || stem;
      const markdown = spec.kind === 'image' ? `![${label}](${url})` : `[${label}](${url})`;
      res.status(201).json({
        ok: true,
        filename: storedName,
        original_name: originalName,
        mime_type: spec.mime,
        kind: spec.kind,
        size_bytes: buf.length,
        url,
        markdown,
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/uploads/:file', (req, res) => {
    const file = String(req.params.file || '');
    if (!SAFE_FILE_RE.test(file) || file.includes('..')) {
      res.status(400).json({ error: 'Invalid filename' });
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const spec = MEDIA_BY_EXT[ext];
    const fullPath = path.join(dir, file);
    if (!spec || !fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'Media not found' });
      return;
    }
    res.setHeader('Content-Type', spec.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'none'",
    );
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    res.sendFile(fullPath);
  });
}

export async function uploadCliAttachment(filePath) {
  const resolved = path.resolve(String(filePath));
  const buf = fs.readFileSync(resolved);
  const filename = path.basename(resolved);
  const ext = path.extname(filename).toLowerCase();
  const spec = MEDIA_BY_EXT[ext];
  if (!spec) throw new Error(`Unsupported attachment extension: ${ext}`);
  return apiRequest('POST', '/api/uploads', {
    filename,
    mime_type: spec.mime,
    data_base64: buf.toString('base64'),
  });
}
