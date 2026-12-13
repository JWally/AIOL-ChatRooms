import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { HARD_LIMITS, measureTree } from './source-metrics.mjs';

const baselineFile = 'quality-ratchet.json';
const metricKeys = Object.keys(HARD_LIMITS);

export function validateBaseline(baseline) {
  if (baseline?.version !== 1 || !baseline.files || Array.isArray(baseline.files)) {
    throw new Error('Invalid quality ratchet schema');
  }
  if (Object.keys(baseline.files).length === 0) {
    throw new Error('Empty quality ratchet');
  }
  for (const [file, metrics] of Object.entries(baseline.files)) {
    if (!/^(?:src|bin|public)\//u.test(file) || file.includes('..')) {
      throw new Error(`Invalid source path: ${file}`);
    }
    if (Object.keys(metrics).sort().join() !== [...metricKeys].sort().join()) {
      throw new Error(`Missing or unknown metrics for ${file}`);
    }
    for (const key of metricKeys) {
      if (!Number.isSafeInteger(metrics[key]) || metrics[key] < 0 || metrics[key] > HARD_LIMITS[key]) {
        throw new Error(`Invalid ${key} baseline for ${file}`);
      }
    }
  }
}

export function regressions(current, baseline, allowNew = false) {
  validateBaseline(baseline);
  const failures = [];
  for (const [file, metrics] of Object.entries(current)) {
    if (!allowNew && !baseline.files[file]) {
      failures.push(`${file}: missing baseline; run npm run ratchet:tighten`);
    }
    for (const key of metricKeys) {
      const ceiling = Math.min(HARD_LIMITS[key], baseline.files[file]?.[key] ?? HARD_LIMITS[key]);
      if (metrics[key] > ceiling) {
        failures.push(`${file}: ${key} ${metrics[key]} exceeds ${ceiling}`);
      }
    }
  }
  return failures;
}

/** Refuse regressions before writing, so tightening cannot bless larger limits. */
export function tighten(current, baseline) {
  const failures = regressions(current, baseline, true);
  if (failures.length) throw new Error(failures.join('\n'));
  return { version: 1, files: current };
}

async function main(mode) {
  if (!['check', 'tighten', 'init'].includes(mode)) {
    throw new Error('Use check, tighten, or init');
  }
  const current = {
    ...(await measureTree('src')),
    ...(await measureTree('bin')),
    ...(await measureTree('public')),
  };

  if (mode === 'init') {
    const hardFailures = [];
    for (const [file, metrics] of Object.entries(current)) {
      for (const key of metricKeys) {
        if (metrics[key] > HARD_LIMITS[key]) {
          hardFailures.push(`${file}: ${key} ${metrics[key]} exceeds HARD_LIMIT ${HARD_LIMITS[key]}`);
        }
      }
    }
    if (hardFailures.length) throw new Error(hardFailures.join('\n'));
    await writeFile(baselineFile, `${JSON.stringify({ version: 1, files: current }, null, 2)}\n`);
    console.log(`Source ratchet initialized: ${Object.keys(current).length} files recorded.`);
    return;
  }

  const baseline = JSON.parse(await readFile(baselineFile, 'utf8'));
  const failures = regressions(current, baseline, mode === 'tighten');
  if (failures.length) throw new Error(failures.join('\n'));
  if (mode === 'tighten') {
    await writeFile(baselineFile, `${JSON.stringify(tighten(current, baseline), null, 2)}\n`);
  }
  const maxima = Object.fromEntries(
    metricKeys.map((key) => [key, Math.max(...Object.values(current).map((m) => m[key]))]),
  );
  console.log(`Source ratchet ${mode}: ${Object.keys(current).length} files pass`, maxima);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv[2] ?? 'check');
}
