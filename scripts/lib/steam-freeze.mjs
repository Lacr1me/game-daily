import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { sha256 } from './fs-atomic.mjs';
import { assertBeforeFreezeCutoff, beijingDate } from './time.mjs';
import { guardedMutation, writeJson } from './lease.mjs';
import {
  CONTENT_CANDIDATE_TARGETS, clockNow, isHttps, normalizeStringList,
  operationError, operationPaths, readJsonIfExists, requiredText
} from './operation-context.mjs';

export const STEAM_DISCOVERY_FREEZE_EFFECTIVE_DATE = "2026-08-27";
const STEAM_LATE_AUTHORIZATIONS = Object.freeze({
  '2026-09-21': '允许',
  '2026-10-01': '允许今天一次晚采（推荐）',
  '2026-10-05': '我让你补齐',
  '2026-10-13': '你来执行吧',
  '2026-10-18': '补发，所有的都对齐',
  '2026-10-19': '游戏今天也补做'
});

export function freezeSteamDiscovery(root, { date = beijingDate(), ...options } = {}) {
  return guardedMutation(root, date, options, () => freezeSteamDiscoveryUnlocked(root, date, options));
}

async function freezeSteamDiscoveryUnlocked(root, date, options) {
  if (options.frozenAt !== undefined) throw operationError('FREEZE_LATE', '不能指定冻结时间；frozenAt 必须由实际运行时生成');
  const runId = requiredText(options.runId, "runId");
  const paths = operationPaths(root, date);
  const sourceUrl = requiredText(options.sourceUrl, "sourceUrl");
  const initialState = await readJsonIfExists(paths.state);
  if (!initialState || initialState.date !== date) throw operationError('STATE_CONFLICT', '冻结必须绑定同日已初始化状态');
  if (!isHttps(sourceUrl)) throw new Error("Steam发现面 URL 必须使用 HTTPS");
  const appIds = normalizeSteamIds(options.appIds);
  const extraAppIds = normalizeSteamIds(options.extraAppIds || []);
  const allIds = new Set([...appIds, ...extraAppIds]);
  if (appIds.size < CONTENT_CANDIDATE_TARGETS.game.deals) {
    throw new Error(`Steam官方首个结果页至少需要 ${CONTENT_CANDIDATE_TARGETS.game.deals} 个不同 appId`);
  }
  const snapshot = {
    schemaVersion: 1,
    date,
    runId,
    frozenAt: clockNow(options).toISOString(),
    sourceUrl,
    appIds: [...appIds],
    extraAppIds: [...extraAppIds],
    discoveredCount: allIds.size,
    frozen: true
  };
  await mkdir(paths.directory, { recursive: true });
  const existing = await readJsonIfExists(paths.steamDiscovery);
  if (existing) {
    await inspectSteamDiscovery(root, date);
    if (!sameSet(new Set([...existing.appIds, ...(existing.extraAppIds || [])]), allIds)) {
      throw new Error(`${date} Steam发现面已经冻结，禁止用刷新后的动态列表覆盖`);
    }
    return existing;
  }
  if (options.lateAuthorizationFile) {
    if (beijingDate(clockNow(options)) !== date) throw operationError('FREEZE_AUTH_INVALID', '晚采授权只能在授权当天创建冻结');
    const expected = path.join(paths.directory, `${date}-steam-late-authorization.json`);
    if (path.resolve(root, options.lateAuthorizationFile) !== expected) throw operationError('FREEZE_AUTH_INVALID', '晚采授权必须使用同日规范证据路径');
    const bytes = await readFile(expected);
    const authorization = JSON.parse(bytes);
    assertSteamLateAuthorization(authorization, snapshot);
    snapshot.lateAuthorization = { file: path.relative(root, expected).replaceAll('\\', '/'), sha256: sha256(bytes), approvalRecordedAt: authorization.approvalRecordedAt, collectedAt: authorization.collectedAt };
  }
  assertValidSteamDiscovery(snapshot, date);
  await writeJson(paths.steamDiscovery, snapshot);
  const state = await readJsonIfExists(paths.state);
  if (state) {
    state.steamDiscovery = {
      file: path.relative(root, paths.steamDiscovery).replaceAll("\\", "/"),
      sha256: sha256(Buffer.from(`${JSON.stringify(snapshot, null, 2)}\n`, "utf8")),
      discoveredCount: snapshot.discoveredCount,
      frozenAt: snapshot.frozenAt,
      ...(snapshot.lateAuthorization ? { lateAuthorization: snapshot.lateAuthorization } : {}),
      runId
    };
    state.lastCheckpointAt = new Date().toISOString();
    await writeJson(paths.state, state);
  }
  return snapshot;
}

export async function inspectSteamDiscovery(root, date) {
  const paths = operationPaths(root, date);
  const snapshot = await readJsonIfExists(paths.steamDiscovery);
  assertValidSteamDiscovery(snapshot, date);
  const state = await readJsonIfExists(paths.state);
  const identity = state?.steamDiscovery;
  if (state?.date !== date || !identity?.sha256) throw operationError('FREEZE_UNBOUND', '冻结文件缺少状态中的同日哈希绑定');
  if (path.resolve(root, identity.file || '') !== paths.steamDiscovery || sha256(await readFile(paths.steamDiscovery)) !== identity.sha256 || identity.runId !== snapshot.runId || identity.frozenAt !== snapshot.frozenAt || identity.discoveredCount !== snapshot.discoveredCount) throw operationError('FREEZE_CHANGED', '冻结文件与状态身份/哈希不匹配，保留原证据');
  if (snapshot.lateAuthorization) {
    const binding = snapshot.lateAuthorization;
    const expected = path.join(paths.directory, `${date}-steam-late-authorization.json`);
    if (path.resolve(root, binding.file || '') !== expected || JSON.stringify(identity.lateAuthorization) !== JSON.stringify(binding)) throw operationError('FREEZE_AUTH_CHANGED', '晚采授权与状态身份不匹配');
    const bytes = await readFile(expected);
    if (sha256(bytes) !== binding.sha256) throw operationError('FREEZE_AUTH_CHANGED', '晚采授权证据哈希已变化');
    const authorization = JSON.parse(bytes);
    assertSteamLateAuthorization(authorization, snapshot);
    if (binding.approvalRecordedAt !== authorization.approvalRecordedAt || binding.collectedAt !== authorization.collectedAt) throw operationError('FREEZE_AUTH_CHANGED', '晚采授权时间身份不匹配');
  }
  return snapshot;
}

function normalizeSteamIds(values) {
  return normalizedSteamCandidateIds(normalizeStringList(values));
}

function assertValidSteamDiscovery(snapshot, date) {
  if (!snapshot || snapshot.date !== date || snapshot.frozen !== true) throw new Error(`${date} 缺少已冻结的 Steam 发现面`);
  if (!isHttps(snapshot.sourceUrl)) throw new Error(`${date} Steam冻结发现面缺少 HTTPS 来源`);
  const frozenAt = new Date(Date.parse(snapshot.frozenAt));
  // Historical late freezes require both a same-day timestamp and bound authorization.
  try {
    assertBeforeFreezeCutoff(date, frozenAt, { inclusive: true });
  } catch {
    if (!Number.isFinite(frozenAt.getTime()) || beijingDate(frozenAt) !== date ||
        !STEAM_LATE_AUTHORIZATIONS[date] || !snapshot.lateAuthorization) {
      throw operationError('FREEZE_LATE', `${date} 冻结时间不是当天 08:00 前，且无匹配的一次性晚采授权`);
    }
  }
  if (!Array.isArray(snapshot.appIds) || !Array.isArray(snapshot.extraAppIds || []) || [...snapshot.appIds, ...(snapshot.extraAppIds || [])].some(id => !/^\d{3,}$/.test(String(id)))) throw operationError('FREEZE_INVALID', '冻结 appId 身份无效');
  const appIds = normalizeSteamIds(snapshot.appIds);
  const extraAppIds = normalizeSteamIds(snapshot.extraAppIds || []);
  const discoveredCount = new Set([...appIds, ...extraAppIds]).size;
  if (appIds.size < CONTENT_CANDIDATE_TARGETS.game.deals || snapshot.discoveredCount !== discoveredCount) {
    throw new Error(`${date} Steam冻结发现面计数无效`);
  }
  return snapshot;
}

function assertSteamLateAuthorization(authorization, snapshot) {
  const fail = () => { throw operationError('FREEZE_AUTH_INVALID', '一次性晚采授权的日期、用户原话、时间顺序或发现面身份不匹配'); };
  const approvalText = STEAM_LATE_AUTHORIZATIONS[snapshot.date];
  if (!approvalText || authorization?.schemaVersion !== 1 || authorization.date !== snapshot.date || authorization.runId !== snapshot.runId || authorization.scope !== 'steam-late-discovery-once' || authorization.approvalText !== approvalText || !String(authorization.approvalReference || '').trim()) fail();
  if (snapshot.date === '2026-10-01' && !String(authorization.approvalReference).includes('01a0f4d0-e4a3-7cf1-b58a-fb16f4f704e9')) fail();
  const times = [authorization.approvalRecordedAt, authorization.collectedAt, snapshot.frozenAt].map(value => Date.parse(value));
  if (times.some(time => !Number.isFinite(time) || beijingDate(new Date(time)) !== snapshot.date) || times[0] > times[1] || times[1] > times[2]) fail();
  if (authorization.sourceUrl !== snapshot.sourceUrl || !Array.isArray(authorization.appIds) || !Array.isArray(authorization.extraAppIds) || !sameSet(new Set(authorization.appIds.map(String)), new Set(snapshot.appIds.map(String))) || !sameSet(new Set(authorization.extraAppIds.map(String)), new Set(snapshot.extraAppIds.map(String)))) fail();
}

export function normalizedSteamCandidateIds(values) {
  const ids = new Set();
  for (const value of normalizeStringList(values)) {
    const match = /(?:^|\D)(\d{3,})(?:\D|$)/.exec(value);
    if (!match) throw new Error(`Steam 检索账本候选ID无效：${value}`);
    ids.add(match[1]);
  }
  return ids;
}

export function sameSet(left, right) {
  return left.size === right.size && [...left].every((value) => right.has(value));
}
