import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Scope cleanup to the fresh directory created by this test, even on failure.
export async function withFixtureTemp(prefix, run) {
  if (!/^[a-z0-9-]+-$/.test(prefix)) throw new Error('Invalid fixture prefix');
  const parent = path.resolve(tmpdir());
  const directory = await mkdtemp(path.join(parent, prefix));
  try {
    await run(directory);
  } finally {
    if (path.dirname(directory) !== parent || !path.basename(directory).startsWith(prefix)) {
      throw new Error('Unexpected fixture directory');
    }
    if (process.argv.includes('--keep-fixtures')) console.log('保留隔离测试夹具：' + directory);
    else await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}
