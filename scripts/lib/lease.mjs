import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { writeJsonAtomic } from './fs-atomic.mjs';
import { beijingDate } from './time.mjs';
import { clockNow, operationError, operationPaths, requiredText } from './operation-context.mjs';

const mutationContext = new AsyncLocalStorage();

export async function readLeaseIfExists(file) {
  try {
    const text = await readFile(file, "utf8");
    if (!text.trim()) throw operationError('LEASE_INVALID', '租约文件为空，保留以供诊断');
    return JSON.parse(text);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export async function assertRunLease(root, date, options = {}) {
  const lease = await readLeaseIfExists(operationPaths(root, date).lease);
  if (!lease) throw operationError('LEASE_REQUIRED', `${date} 写入需要有效租约`);
  if (lease.date !== date || !lease.runId || !Number.isFinite(Date.parse(lease.expiresAt))) throw operationError('LEASE_INVALID', '租约字段损坏');
  if (Date.parse(lease.expiresAt) <= clockNow(options).getTime()) throw operationError('LEASE_EXPIRED', '租约已过期');
  if (options.runId && lease.runId !== options.runId) throw operationError('LEASE_MISMATCH', `当前租约属于 ${lease.runId}`);
  return lease;
}

// All writes in one operation share the same lease guard, including the check
// immediately before an atomic rename. Only lease acquisition/release may skip it.
export async function checkMutationLease() {
  const checkLease = mutationContext.getStore();
  if (!checkLease) throw operationError('LEASE_REQUIRED', '状态写入需要持有写锁');
  await checkLease();
}

export async function writeJson(file, value) {
  await checkMutationLease();
  await writeJsonAtomic(file, value, { beforeRename: checkMutationLease });
}

export async function guardedMutation(root, date, options, callback) {
  if (typeof options?.runId !== 'string' || !options.runId.trim()) {
    throw operationError('RUN_ID_REQUIRED', '写入需要显式指定 --run-id');
  }
  return withMutationLock(root, date, options, callback, true);
}

async function withMutationLock(root, date, options, callback, requireLease) {
  const paths = operationPaths(root, date);
  // Check before mkdir so a refused write does not initialize production state.
  if (requireLease) await assertRunLease(root, date, options);
  await mkdir(paths.directory, { recursive: true });
  const lockPath = path.join(paths.directory, `${date}-state-write.lock`);
  let handle;
  try { handle = await open(lockPath, 'wx'); }
  catch (error) { if (error.code === 'EEXIST') throw operationError('STATE_BUSY', '另一个状态写入正在执行或遗留锁需诊断'); throw error; }
  try {
    await handle.writeFile(JSON.stringify({ runId: options.runId || null, at: clockNow(options).toISOString() }));
    const checkLease = async () => {
      if (requireLease) await assertRunLease(root, date, options);
    };
    await checkLease();
    return await mutationContext.run(checkLease, callback, checkLease);
  } finally { await handle.close(); await unlink(lockPath); }
}

export function acquireRunLease(root, { date = beijingDate(), ...options } = {}) {
  return withMutationLock(root, date, options, () => acquireRunLeaseUnlocked(root, date, options), false);
}
export function releaseRunLease(root, { date = beijingDate(), ...options } = {}) {
  return withMutationLock(root, date, options, () => releaseRunLeaseUnlocked(root, date, options), false);
}

async function acquireRunLeaseUnlocked(root, date, options) {
  const runId = requiredText(options.runId, "runId");
  const ttlSeconds = Number(options.ttlSeconds ?? 3300);
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 7200) throw new Error("租约时长必须为60—7200秒");
  const paths = operationPaths(root, date);
  await mkdir(paths.directory, { recursive: true });
  const now = clockNow(options).getTime();
  const lease = {
    schemaVersion: 1,
    date,
    runId,
    acquiredAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlSeconds * 1000).toISOString()
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(paths.lease, "wx");
      try {
        await handle.writeFile(`${JSON.stringify(lease, null, 2)}\n`, "utf8");
        await handle.sync();
      }
      finally { await handle.close(); }
      return { acquired: true, lease };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const existing = await readLeaseIfExists(paths.lease);
      if (existing?.runId === runId && Date.parse(existing.expiresAt) > now) {
        await writeJson(paths.lease, lease);
        return { acquired: true, reused: true, renewed: true, lease };
      }
      if (!existing || Date.parse(existing.expiresAt) <= now) {
        await unlink(paths.lease).catch((unlinkError) => { if (unlinkError.code !== "ENOENT") throw unlinkError; });
        continue;
      }
      return { acquired: false, reason: "active-lease", lease: existing };
    }
  }
  return { acquired: false, reason: "lease-race" };
}

async function releaseRunLeaseUnlocked(root, date, options) {
  const runId = requiredText(options.runId, "runId");
  const paths = operationPaths(root, date);
  const existing = await readLeaseIfExists(paths.lease);
  if (!existing) return { released: false, reason: "missing" };
  if (existing.runId !== runId && Date.parse(existing.expiresAt) > clockNow(options).getTime()) {
    throw new Error(`运行 ${runId} 不能释放 ${existing.runId} 的有效租约`);
  }
  await unlink(paths.lease).catch((error) => { if (error.code !== "ENOENT") throw error; });
  return { released: true, lease: existing };
}
