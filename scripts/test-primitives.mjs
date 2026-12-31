import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { withFixtureTemp } from './fixture-temp.mjs';
import { assertBeforeFreezeCutoff, assertPublishTime, beijingDate } from './lib/time.mjs';
import { parseCliArgs, sha256, validatePng3840, writeFileAtomic, writeJsonAtomic } from './lib/fs-atomic.mjs';

const date = '2027-01-01';
const midnight = new Date('2026-12-31T16:00:00Z');
const freeze = new Date('2027-01-01T00:00:00Z');
const publish = new Date('2027-01-01T03:00:00Z');
assert.equal(beijingDate(midnight), date);
assert.equal(beijingDate(new Date(+midnight - 1)), '2026-12-31');
assert.throws(() => assertBeforeFreezeCutoff(date, new Date(+midnight - 1)), /DATE_NOT_TODAY/);
assertBeforeFreezeCutoff(date, new Date(+freeze - 1));
assert.throws(() => assertBeforeFreezeCutoff(date, freeze), /FREEZE_WINDOW_CLOSED/);
assertBeforeFreezeCutoff(date, freeze, { inclusive: true });
assert.throws(() => assertBeforeFreezeCutoff(date, new Date(+freeze + 1), { inclusive: true }), /FREEZE_WINDOW_CLOSED/);
assert.throws(() => assertPublishTime(date, new Date(+publish - 1)), /11:00/);
assertPublishTime(date, publish);
assert.throws(() => assertPublishTime(date, new Date(NaN)));
assert.throws(() => assertPublishTime('2026-02-30', publish));

const spec = { strings: ['out', 'date'], booleans: ['save'] };
assert.deepEqual({ ...parseCliArgs(['--date', date, '--out=file=a=b', '--save'], spec) },
  { date, out: 'file=a=b', save: true });
for (const argv of [['--date'], ['--date='], ['--date', '--out=sample'], ['--dat'], ['--save', '--save'], ['--out=a', '--out=b'], ['extra']]) {
  assert.throws(() => parseCliArgs(argv, spec), argv.join(' '));
}

const png = Buffer.alloc(25);
assert.throws(() => validatePng3840(png.subarray(0, 24)), { code: 'PNG_EMPTY' });
assert.throws(() => validatePng3840(png), { code: 'PNG_SIGNATURE_INVALID' });
Buffer.from('89504e470d0a1a0a', 'hex').copy(png);
assert.throws(() => validatePng3840(png), { code: 'PNG_WIDTH_INVALID' });
png.writeUInt32BE(3840, 16);
validatePng3840(png);
assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');

await withFixtureTemp('springhues-primitives-', async root => {
  for (const [script, key] of [
    ['check-daily-backlog', 'through'], ['collect-live-page-evidence', 'channel'],
    ['collect-steam-discovery', 'replay'], ['collect-steam-product', 'replay'],
    ['collect-steam-offers', 'replay'], ['revert-uncommitted-publish', 'expected-head']
  ]) {
    const flag = '--' + key;
    const child = spawnSync(process.execPath, [path.join(import.meta.dirname, script + '.mjs'), flag],
      { cwd: root, encoding: 'utf8', timeout: 10000 });
    assert.equal(child.status, 1, child.stderr);
    assert(child.stderr.includes(flag), script + ': ' + child.stderr);
  }
  assert.deepEqual(await readdir(root), [], 'invalid arguments must not write files');
  const target = path.join(root, 'state.json');
  await writeJsonAtomic(target, { version: 1 });
  const old = await readFile(target, 'utf8');
  assert.equal(old, '{\n  "version": 1\n}\n');
  const beforeRename = async () => {
    assert.equal(await readFile(target, 'utf8'), old);
    throw new Error('lease expired');
  };
  await assert.rejects(writeJsonAtomic(target, { version: 2 }, { beforeRename }), /lease expired/);
  assert.deepEqual(await readdir(root), ['state.json']);
  await assert.rejects(writeFileAtomic(target, png, { beforeRename, retainStaged: true }), /lease expired/);
  assert.equal(await readFile(target, 'utf8'), old);
  const staged = (await readdir(root)).filter(name => name.endsWith('.staged'));
  assert.equal(staged.length, 1);
  assert.deepEqual(await readFile(path.join(root, staged[0])), png);
  await writeJsonAtomic(target, { version: 3 });
  assert.deepEqual(JSON.parse(await readFile(target, 'utf8')), { version: 3 });
});
console.log('Shared time boundaries, six CLI entry points, PNG, digest and atomic replacement passed.');
