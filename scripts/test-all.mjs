import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (Number(process.versions.node.split('.')[0]) < 22 || !process.features.typescript) {
  throw new Error('Use Node.js 22.18+ with native TypeScript support for the Edge Function tests.');
}

const root = fileURLToPath(new URL('../', import.meta.url));
// Each suite runs in a fresh process. The local browser suites for Steam
// discovery/product, game export and health are intentionally separate.
const suites = [
  'primitives',
  'browser-runtime',
  'guarded-cli',
  'daily-operations', // imports test-prune-archive.mjs
  'site', // imports test-portal-data.mjs and test-home.mjs (including check-shard-style.mjs)
  'messages',
  'admin-logs',
  'admin-passkeys',
  'admin-trust',
  'admin-recovery',
  'android-download',
  'android-updates',
  'archive-backfill',
  'archive-window',
  'collect-live-page-evidence',
  'collect-steam-offers',
  'daily-backlog',
  'daily-preflight',
  'health-evidence',
  'minsheng-backfill',
  'offline-homepage-editor',
  'original-source-verification',
  'pages-deployment-proof',
  'publish-integration',
  'publish-recovery',
  'published-archive-retention',
  'revert-uncommitted-publish',
  'software-updates',
  'state-evidence',
  'steam-late-20261018',
  'steam-late-authorization',
  'steam-research-coverage',
];

for (const name of suites) {
  const args = [`scripts/test-${name}.mjs`];
  if (name === 'collect-live-page-evidence') args.push('--node-only');
  if (process.argv.includes('--keep-fixtures')) args.push('--keep-fixtures');
  console.log(`\n> node ${args.join(' ')}`);
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${args[0]} failed (${result.signal ?? result.status})`);
}
console.log(`All ${suites.length} Node.js test entry points passed.`);
