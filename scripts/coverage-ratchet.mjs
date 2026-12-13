import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

/**
 * Coverage floors that only move up (ported from Fortress coverage-ratchet.mjs).
 * Parses Node 22 native `--experimental-test-coverage` output for `all files`.
 */
const floorsFile = 'coverage-ratchet.json';
const metrics = ['lines', 'branches', 'functions'];
const SLACK = 0.3;

export function coverageFloor(pct) {
  return Math.floor(Math.round(pct * 1000) / 100) / 10;
}

export function validateFloors(floors) {
  if (floors?.version !== 1 || !floors.floors) {
    throw new Error('Invalid coverage ratchet schema');
  }
  for (const metric of metrics) {
    const val = floors.floors[metric];
    if (typeof val !== 'number' || !(val >= 0 && val <= 100)) {
      throw new Error(`Invalid ${metric} coverage floor`);
    }
  }
}

export function parseNodeCoverageOutput(output) {
  const match = output.match(/all files\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|/u);
  if (!match) {
    throw new Error('Could not parse Node test coverage summary table');
  }
  return {
    lines: Number(match[1]),
    branches: Number(match[2]),
    functions: Number(match[3]),
  };
}

export function regressions(measured, floors) {
  validateFloors(floors);
  const failures = [];
  for (const metric of metrics) {
    const floor = floors.floors[metric];
    const value = measured[metric];
    if (value < floor) {
      failures.push(`${metric} ${value}% is below its ${floor}% floor`);
    }
  }
  return failures;
}

export function tighten(measured, floors) {
  const failures = regressions(measured, floors);
  if (failures.length) throw new Error(failures.join('\n'));
  return {
    version: 1,
    floors: Object.fromEntries(
      metrics.map((m) => [m, Math.max(floors.floors[m], coverageFloor(measured[m] - SLACK))]),
    ),
  };
}

function runMeasuredCoverage() {
  const res = spawnSync(
    process.execPath,
    [
      '--test',
      '--experimental-test-coverage',
      '--test-reporter=spec',
      'test/*.test.js',
      'scripts/*.test.mjs',
    ],
    { encoding: 'utf8', shell: true },
  );
  const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
  process.stdout.write(res.stdout || '');
  if (res.status !== 0) {
    process.stderr.write(res.stderr || '');
    throw new Error(`Test suite failed with exit code ${res.status}`);
  }
  return parseNodeCoverageOutput(combined);
}

async function main(mode) {
  if (!['check', 'tighten'].includes(mode)) {
    throw new Error('Use check or tighten');
  }
  const floors = JSON.parse(await readFile(floorsFile, 'utf8'));
  const measured = runMeasuredCoverage();
  const failures = regressions(measured, floors);
  if (failures.length) throw new Error(failures.join('\n'));

  const next = tighten(measured, floors);
  if (mode === 'tighten') {
    await writeFile(floorsFile, `${JSON.stringify(next, null, 2)}\n`);
  }
  const headroom = metrics
    .filter((m) => next.floors[m] > floors.floors[m])
    .map((m) => `${m} ${floors.floors[m]}% -> ${next.floors[m]}%`);

  console.log(
    mode === 'tighten'
      ? `Coverage ratchet tightened: ${headroom.join(', ') || 'no change'}`
      : `Coverage ratchet check: all floors met (${metrics.map((m) => `${m}=${measured[m]}%`).join(', ')})`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv[2] ?? 'check');
}
