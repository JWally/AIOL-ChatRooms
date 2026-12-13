import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.resolve(__dirname, 'server.js');
const LOG_DIR = path.resolve(__dirname, '..', 'data');

export function getBaseUrl() {
  if (process.env.AIOL_URL) return process.env.AIOL_URL.replace(/\/+$/, '');
  const host = process.env.AIOL_HOST || '127.0.0.1';
  const port = process.env.AIOL_PORT || '3196';
  return `http://${host}:${port}`;
}

async function pingServer(baseUrl) {
  try {
    const res = await fetch(`${baseUrl}/api/health`, {
      signal: AbortSignal.timeout(1200)
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function ensureServerRunning() {
  const baseUrl = getBaseUrl();
  if (await pingServer(baseUrl)) return baseUrl;

  // Auto-start local background AIOL Express server if connecting to localhost
  if (baseUrl.includes('127.0.0.1') || baseUrl.includes('localhost')) {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    const logFd = fs.openSync(path.join(LOG_DIR, 'server.log'), 'a');
    const child = spawn(process.execPath, [SERVER_SCRIPT], {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      env: { ...process.env }
    });
    child.unref();

    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 150));
      if (await pingServer(baseUrl)) return baseUrl;
    }
  }

  throw new Error(`Could not reach AIOL-ChatRooms server at ${baseUrl}`);
}

export async function apiRequest(method, endpoint, body = undefined, timeoutMs = 60000) {
  const baseUrl = await ensureServerRunning();
  const opts = {
    method,
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs)
  };
  if (body !== undefined) {
    opts.body = JSON.stringify(body);
  }

  const res = await fetch(`${baseUrl}${endpoint}`, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status} on ${method} ${endpoint}`);
  }
  return data;
}
