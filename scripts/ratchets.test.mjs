import test from 'node:test';
import assert from 'node:assert/strict';
import { measureSource, HARD_LIMITS } from './source-metrics.mjs';
import {
  validateBaseline,
  regressions as qualityRegressions,
  tighten as tightenQuality,
} from './quality-ratchet.mjs';
import {
  coverageFloor,
  parseNodeCoverageOutput,
  regressions as coverageRegressions,
  tighten as tightenCoverage,
} from './coverage-ratchet.mjs';

test('source-metrics measures physical lines, function lines, and complexity', () => {
  const m = measureSource(
    'export function check(a, b) {\n  if (a && b) {\n    return a + b;\n  }\n  return 0;\n}\n',
    'src/sample.js',
  );
  assert.equal(m.fileLines, 6);
  assert.equal(m.functionLines, 6);
  assert.equal(m.cyclomaticComplexity, 3);
  assert.ok(m.cognitiveComplexity >= 1);
  assert.equal(HARD_LIMITS.fileLines, 400);
});

test('quality-ratchet detects regressions and refuses tightening above baseline', () => {
  const baseline = {
    version: 1,
    files: {
      'src/a.js': {
        fileLines: 50,
        functionLines: 20,
        cyclomaticComplexity: 5,
        cognitiveComplexity: 4,
      },
    },
  };
  validateBaseline(baseline);

  const regressed = {
    'src/a.js': {
      fileLines: 55,
      functionLines: 20,
      cyclomaticComplexity: 5,
      cognitiveComplexity: 4,
    },
  };
  assert.equal(qualityRegressions(regressed, baseline).length, 1);
  assert.throws(() => tightenQuality(regressed, baseline));

  const improved = {
    'src/a.js': {
      fileLines: 42,
      functionLines: 18,
      cyclomaticComplexity: 4,
      cognitiveComplexity: 3,
    },
  };
  const next = tightenQuality(improved, baseline);
  assert.equal(next.files['src/a.js'].fileLines, 42);
});

test('coverage-ratchet parses Node coverage summary and only ratchets upward', () => {
  const sample = 'ℹ all files      |  84.52 |    68.40 |   88.10 | \n';
  const parsed = parseNodeCoverageOutput(sample);
  assert.deepEqual(parsed, { lines: 84.52, branches: 68.4, functions: 88.1 });
  assert.equal(coverageFloor(84.59), 84.5);

  const floors = { version: 1, floors: { lines: 80, branches: 60, functions: 80 } };
  assert.equal(coverageRegressions(parsed, floors).length, 0);

  const tightened = tightenCoverage(parsed, floors);
  assert.ok(tightened.floors.lines >= 84.0);

  assert.equal(coverageRegressions({ lines: 78, branches: 65, functions: 85 }, floors).length, 1);
});
