import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withFixtureTemp } from './fixture-temp.mjs';
import { acquireRunLease, operationPaths } from './daily-operations.mjs';
import { materializeArchiveSeed } from './state-evidence-fixtures.mjs';
import { runDailyHealth } from './check-daily-health.mjs';

await withFixtureTemp('guarded-cli-', async directory => {
  const root = await materializeArchiveSeed(directory);
  const date = '2026-09-10';
  const paths = operationPaths(root, date);
  const args = ['--date=' + date];
  const run = (name, ...flags) => spawnSync(process.execPath,
    [fileURLToPath(new URL(name, import.meta.url)), ...args, ...flags], { cwd: root, encoding: 'utf8' });
  const health = (...flags) => run('check-daily-health.mjs', '--channel=game', ...flags);
  const commands = [
    [path.join(paths.directory, date + '-game-health.json'), (...flags) => health('--save', ...flags)],
    [paths.audit, (...flags) => run('merge-source-audits.mjs', ...flags)]
  ];
  const [game, civic, both] = await Promise.all(['game', 'minsheng', undefined]
    .map(channel => runDailyHealth({ root, date, channel })));
  assert.deepEqual(game.scope, ['game']);
  assert.deepEqual(civic.scope, ['minsheng']);
  assert.deepEqual(both.scope, ['game', 'minsheng']);
  assert.equal(health().status, 0);
  const owner = '--run-id=fixture';
  for (const [, command] of commands) {
    assert.match(command().stderr, /--run-id/);
    assert.match(command(owner).stderr, /LEASE_REQUIRED/);
  }
  await assert.rejects(readdir(paths.directory), { code: 'ENOENT' });
  await acquireRunLease(root, { date, runId: 'fixture' });
  const section = { attemptedChinaSources: [], finalChinaCount: 0, finalExternalCount: 0 };
  const audit = { date, status: 'in-progress', metrics: section,
    categories: { domestic: section, international: section, tech: section, ai: section } };
  await writeFile(path.join(paths.directory, date + '-0700-source-audit.json'), JSON.stringify(audit));
  const lock = path.join(paths.directory, date + '-state-write.lock');
  for (const [file, command] of commands) {
    await writeFile(file, '{"original":true}');
    for (const invalid of [[], ['--run-id=other'], ['--run-id='], [owner, owner]]) {
      assert.notEqual(command(...invalid).status, 0);
      assert.equal(await readFile(file, 'utf8'), '{"original":true}');
    }
    await writeFile(lock, 'other task');
    assert.match(command(owner).stderr, /STATE_BUSY/);
    assert.equal(await readFile(lock, 'utf8'), 'other task');
    assert.equal(await readFile(file, 'utf8'), '{"original":true}');
    await rm(lock);
    const result = command(owner);
    assert.equal(result.status, 0, result.stderr);
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(saved.date, date);
    assert.deepEqual(saved, JSON.parse(result.stdout));
  }
  assert(!(await readdir(paths.directory)).some(file => /\.(?:lock|tmp)$/.test(file)));
  console.log('Health and audit CLIs preserve evidence on missing/wrong lease or busy lock. Fixture writes passed.');
});
