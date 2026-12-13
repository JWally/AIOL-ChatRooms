import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Linter } from 'eslint';
import sonarjs from 'eslint-plugin-sonarjs';

export { HARD_LIMITS } from './quality-limits.mjs';

/** Physical lines include comments, blank lines, and nested function bodies. */
export function measureSource(source, filename) {
  const cleanSource = source.startsWith('#!') ? source.replace(/^#![^\n]*/, '') : source;
  const metrics = {
    fileLines: source === '' ? 0 : source.replace(/\n$/u, '').split('\n').length,
    functionLines: 0,
    cyclomaticComplexity: 0,
    cognitiveComplexity: 0,
  };
  const linter = new Linter();
  const messages = linter.verify(
    cleanSource,
    [
      {
        files: ['**/*.{js,mjs,cjs}'],
        languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
        // A source comment cannot exempt a function from measurement.
        linterOptions: { noInlineConfig: true },
        plugins: {
          sonarjs,
          metrics: {
            rules: {
              functions: {
                meta: { schema: [] },
                create() {
                  return {
                    ':function': (node) => {
                      metrics.functionLines = Math.max(
                        metrics.functionLines,
                        node.loc.end.line - node.loc.start.line + 1,
                      );
                    },
                  };
                },
              },
            },
          },
        },
        rules: {
          complexity: ['error', 0],
          'sonarjs/cognitive-complexity': ['error', 0],
          'metrics/functions': 'error',
        },
      },
    ],
    basename(filename),
  );

  for (const message of messages) {
    const key =
      message.ruleId === 'complexity'
        ? 'cyclomaticComplexity'
        : message.ruleId === 'sonarjs/cognitive-complexity'
          ? 'cognitiveComplexity'
          : undefined;
    if (!key) throw new Error(`${filename}: ${message.message}`);
    const value = message.message.match(/(?:complexity of|Complexity from) (\d+)/u);
    if (!value) throw new Error(`Unrecognized ${message.ruleId} report: ${message.message}`);
    metrics[key] = Math.max(metrics[key], Number(value[1]));
  }
  return metrics;
}

export async function measureTree(directory = 'src') {
  const files = {};
  const walk = async (dirPath) => {
    const entries = await readdir(dirPath, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const filename = join(dirPath, entry.name);
      if (entry.isDirectory()) {
        await walk(filename);
      } else if (/\.(?:[cm]?js)$/u.test(entry.name)) {
        files[filename] = measureSource(await readFile(filename, 'utf8'), filename);
      }
    }
  };
  await walk(directory);
  if (Object.keys(files).length === 0) {
    throw new Error(`No source files in ${directory}`);
  }
  return files;
}
