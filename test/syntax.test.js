import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// main.js needs a browser, so no other test loads it.
const src = new URL('../src/', import.meta.url);
for (const file of readdirSync(src)) {
  test(`${file} parses`, () => {
    const run = spawnSync(process.execPath, ['--check', fileURLToPath(new URL(file, src))], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
  });
}
