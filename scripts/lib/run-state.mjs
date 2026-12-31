import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { assertManifestEdition } from '../archive-consistency.mjs';
import { assertChannelPreflight } from '../daily-preflight.mjs';
import { assertUncommittedPublication } from '../publication-repository.mjs';
import { channelSections } from '../source-registry.mjs';
import { sha256, validatePng3840 } from './fs-atomic.mjs';
import { assertPublishTime, beijingDate } from './time.mjs';
import { guardedMutation, readLeaseIfExists, writeJson } from './lease.mjs';
import { assertGameDealCoverage, researchCompleteness } from './ledger.mjs';
import { hasEditionDownload, requireExactPath, requireInsidePath } from './ready-artifacts.mjs';
import {
  STATE_EVIDENCE_API_VERSION, archiveContentPath, clockNow, expectedArtifactPaths,
  operationError, operationPaths, readJsonIfExists, requiredChannel, requiredText
} from './operation-context.mjs';

export const EXIT_REASONS = new Set(['READY_WAITING_PUBLISH', 'ONLINE_HEALTHY', 'CONFIGURED_BUDGET', 'ENVIRONMENT_LIMIT', 'HANDOFF_BOUNDARY', 'SOURCE_EXHAUSTED', 'PERMISSION_REQUIRED', 'LEASE_LOST', 'REPAIRABLE_ERROR', 'HARD_BLOCKER']);
const PUBLICATION_STEPS = ['prepared', 'content-written', 'index-written', 'embedded-written', 'complete'];

export function initializeRunState(root, { date = beijingDate(), ...options } = {}) {
  return guardedMutation(root, date, options, () => initializeRunStateUnlocked(root, date, options));
}
export function checkpointRunState(root, date, options = {}) { return guardedMutation(root, date, options, () => checkpointRunStateUnlocked(root, date, options)); }
export function createReadyProof(root, { date = beijingDate(), ...options } = {}) {
  return guardedMutation(root, date, options, () => createReadyProofUnlocked(root, date, options));
}
export function reconcileRunState(root, date, options = {}) { return guardedMutation(root, date, options, () => reconcileRunStateUnlocked(root, date, options)); }

async function initializeRunStateUnlocked(root, date, options) {
  const paths = operationPaths(root, date);
  await mkdir(paths.directory, { recursive: true });
  const existing = await readJsonIfExists(paths.state);
  const now = clockNow(options).toISOString();
  const runId = options.runId;
  const state = existing || {
    schemaVersion: 1,
    date,
    stage: "research",
    createdAt: now,
    channels: {
      minsheng: { issue: options.minshengIssue ?? null, status: "pending", missingSections: channelSections("minsheng"), published: false },
      game: { issue: options.gameIssue ?? null, status: "pending", missingSections: channelSections("game"), published: false }
    },
    runs: []
  };
  if (state.date !== date) throw new Error(`运行状态日期 ${state.date} 与 ${date} 不一致`);
  state.runs ??= [];
  if (!state.runs.some((run) => run.id === runId)) {
    state.runs.push({ id: runId, kind: options.kind || "main", startedAt: now, status: "running" });
  }
  state.lastCheckpointAt = now;
  await writeJson(paths.state, state);
  return state;
}

async function checkpointRunStateUnlocked(root, date, update = {}) {
  const paths = operationPaths(root, date);
  const state = await readJsonIfExists(paths.state);
  if (!state) throw new Error(`${date} 运行状态不存在，请先执行 init`);
  if (state.date !== date) throw operationError('STATE_CONFLICT', '状态日期冲突');
  validateCheckpoint(update);
  await assertExecutionExit(root, date, state, update);
  if (['publishing','published'].includes(update.status) || update.published === true) {
    assertPublishTime(date, clockNow(update));
  }
  if (update.status === 'publishing') await assertReadyProof(root, date, update.channel, { now: update.now });
  if (update.status === 'ready') await assertReadyProof(root, date, update.channel, { now: update.now });
  if (update.status === 'published' || update.published === true) {
    const archived = await inspectLocalArchive(root, date, update.channel, { now: update.now });
    if (!archived.valid) throw operationError('STATE_CONFLICT', '正式归档证据无效', archived);
  }
  if (update.stage) state.stage = update.stage;
  if (update.channel) {
    if (!state.channels?.[update.channel]) throw new Error(`未知频道：${update.channel}`);
    const channel = state.channels[update.channel];
    if (channel.published && (update.published === false || (update.status && update.status !== 'published'))) throw operationError('STATE_CONFLICT', '禁止降级已发布频道');
    if (update.status) channel.status = update.status;
    if (update.published !== undefined) channel.published = Boolean(update.published);
    if (update.issue !== undefined) channel.issue = update.issue;
    if (update.missingSections) channel.missingSections = [...new Set(update.missingSections)];
    if (update.mirrorStatus) channel.mirrorStatus = update.mirrorStatus;
  }
  if (update.runId) {
    const run = state.runs?.find((item) => item.id === update.runId);
    if (!run && (update.runStatus || update.exitReason)) throw operationError('STATE_CONFLICT', `运行 ${update.runId} 不存在`);
    if (update.runStatus) run.status = update.runStatus;
    if (["complete", "failed"].includes(update.runStatus)) run.finishedAt = clockNow(update).toISOString();
    if (update.exitReason) run.exitReason = update.exitReason;
    if (update.budget) run.budget = update.budget;
  }
  state.stage = deriveStage(state);
  state.lastCheckpointAt = clockNow(update).toISOString();
  await writeJson(paths.state, state);
  return state;
}

async function assertExecutionExit(root, date, state, update) {
  const run = state.runs?.find(item => item.id === update.runId);
  if (update.exitReason === 'CONFIGURED_BUDGET') {
    const policyPath = path.join(root, 'config', 'daily-execution-policy.json');
    const policy = await readJsonIfExists(policyPath);
    if (policy?.schemaVersion !== 1 || !Number.isFinite(policy.configuredBudgetMinutes) || policy.configuredBudgetMinutes <= 0) {
      throw operationError('BUDGET_UNCONFIGURED', '未配置执行预算；租约 TTL 和历史默认25分钟不能作为停工期限');
    }
    const expected = Date.parse(run?.startedAt) + policy.configuredBudgetMinutes * 60_000;
    if (update.budget?.policyFile !== 'config/daily-execution-policy.json' || !Number.isFinite(expected) || Date.parse(update.budget.deadlineAt) !== expected) {
      throw operationError('BUDGET_IDENTITY_INVALID', '预算须绑定实际配置文件及本轮开始时间，不能按租约截止时间生成');
    }
    if (clockNow(update).getTime() < expected) throw operationError('BUDGET_NOT_REACHED', '配置预算尚未到期，继续处理可执行步骤');
  }
  if (run?.kind === 'recovery' && update.runStatus === 'complete' && clockNow(update).getTime() >= Date.parse(`${date}T11:31:00+08:00`)) {
    const view = await queryRunState(root, date, { channel: update.channel, now: clockNow(update) });
    if (!Object.values(view.channels).every(channel => channel.online.valid)) {
      throw operationError('RECOVERY_INCOMPLETE', '最后发布补跑尚未线上健康，不能正常完成并静默退出；继续修复，真实阻断须标记failed并报告');
    }
  }
}

function deriveStage(state) {
  const channels = ['game', 'minsheng'].map(name => state.channels?.[name]);
  if (channels.every(item => item?.published)) return 'published';
  if (channels.some(item => item?.status === 'publishing')) return 'publish';
  if (channels.some(item => item?.status === 'ready')) return 'ready';
  if (channels.every(item => ['researched', 'ready', 'published'].includes(item?.status))) return 'candidate';
  return 'research';
}

function validateCheckpoint(update) {
  const enums = { stage: ['research','candidate','ready','publish','published'], status: ['pending','researching','researched','ready','publishing','published'], runStatus: ['running','complete','failed'], mirrorStatus: ['pending','complete','conflict'] };
  for (const [key, values] of Object.entries(enums)) if (update[key] !== undefined && !values.includes(update[key])) throw operationError('INVALID_CHECKPOINT', `无效 ${key}: ${update[key]}`);
  if (update.channel !== undefined) requiredChannel(update.channel);
  if (update.exitReason && !EXIT_REASONS.has(update.exitReason)) throw operationError('INVALID_CHECKPOINT', '无效退出原因');
  if (update.exitReason && !update.runId) throw operationError('INVALID_CHECKPOINT', '退出原因必须绑定 runId');
  if (update.published === true && update.status && update.status !== 'published') throw operationError('INVALID_CHECKPOINT', 'published 与 status 冲突');
  if ((update.status || update.published !== undefined || update.issue !== undefined || update.mirrorStatus) && !update.channel) throw operationError('INVALID_CHECKPOINT', '频道更新必须指定 channel');
  if (update.budget && !update.runId) throw operationError('INVALID_CHECKPOINT', '预算必须绑定 runId');
  if (update.exitReason === 'REPAIRABLE_ERROR' && update.runStatus === 'complete') throw operationError('INVALID_CHECKPOINT', '尚有可修复错误不能作为正常完成的原因');
  if (update.published !== undefined && typeof update.published !== 'boolean') throw operationError('INVALID_CHECKPOINT', 'published 必须为布尔值');
  if (update.issue !== undefined && (!Number.isInteger(update.issue) || update.issue < 1)) throw operationError('INVALID_CHECKPOINT', 'issue 必须为正整数');
  if (update.missingSections && (!update.channel || !Array.isArray(update.missingSections) || update.missingSections.some(s => !channelSections(update.channel).includes(s)))) throw operationError('INVALID_CHECKPOINT', 'missingSections 无效');
  if (update.budget) {
    const b = update.budget;
    if (!['configured','environment','handoff'].includes(b.kind) || !Number.isFinite(Date.parse(b.deadlineAt)) || !String(b.basis || '').trim()) throw operationError('INVALID_CHECKPOINT', '预算须注明 kind/deadlineAt/basis');
  }
  const budgetKinds = { CONFIGURED_BUDGET: 'configured', ENVIRONMENT_LIMIT: 'environment', HANDOFF_BOUNDARY: 'handoff' };
  if (budgetKinds[update.exitReason] && update.budget?.kind !== budgetKinds[update.exitReason]) throw operationError('INVALID_CHECKPOINT', '预算退出原因必须附带对应种类的边界证据');
}

async function createReadyProofUnlocked(root, date, options) {
  const channel = requiredChannel(options.channel);
  const paths = operationPaths(root, date);
  const initialState = await readJsonIfExists(paths.state);
  if (!initialState || initialState.date !== date) throw operationError('STATE_CONFLICT', 'mark-ready 需要同日已初始化状态');
  if (initialState.channels?.[channel]?.published || ['publishing', 'published'].includes(initialState.channels?.[channel]?.status)) throw operationError('STATE_CONFLICT', '已发布或发布中的频道不能重新 mark-ready');
  const preflight = await assertChannelPreflight(root, { ...options, date, channel, requireReady: false });
  const expected = expectedArtifactPaths(root, date, channel);
  const candidate = requireExactPath(options.candidate, expected.candidate, "候选JSON");
  const publicPng = requireExactPath(options.publicPng, expected.publicPng, "公开PNG");
  const renderDirectory = path.resolve(root, "artifacts", "operations", `${date}-render`);
  const html = requireInsidePath(options.html, renderDirectory, "渲染HTML");
  const renderPng = requireInsidePath(options.png, renderDirectory, "渲染PNG");
  const [candidateBuffer, htmlBuffer, renderPngBuffer, publicPngBuffer] = await Promise.all([
    readFile(candidate), readFile(html), readFile(renderPng), readFile(publicPng)
  ]);
  const brief = JSON.parse(candidateBuffer.toString("utf8"));
  if (brief.date !== date) throw new Error(`${channel}候选日期 ${brief.date} 与 ${date} 不一致`);
  const dealCoverage = channel === "game" ? await assertGameDealCoverage(root, date, brief) : null;
  validatePng3840(renderPngBuffer, "渲染PNG");
  validatePng3840(publicPngBuffer, "公开PNG");
  const renderPngSha256 = sha256(renderPngBuffer);
  const publicPngSha256 = sha256(publicPngBuffer);
  if (renderPngSha256 !== publicPngSha256) throw new Error(`${channel}公开PNG与统一渲染PNG不一致`);
  const htmlText = htmlBuffer.toString("utf8");
  if (!hasEditionDownload(htmlText, channel, date)) throw new Error(`${channel}渲染HTML的日期或下载链接不一致`);
  const readiness = await readJsonIfExists(paths.readiness) || { schemaVersion: 1, date, channels: {} };
  if (readiness.date !== date) throw new Error(`就绪证明日期 ${readiness.date} 与 ${date} 不一致`);
  readiness.channels[channel] = {
    apiVersion: STATE_EVIDENCE_API_VERSION,
    issue: brief.issue,
    preflight,
    candidate: path.relative(root, candidate).replaceAll("\\", "/"),
    candidateSha256: sha256(candidateBuffer),
    html: path.relative(root, html).replaceAll("\\", "/"),
    htmlSha256: sha256(htmlBuffer),
    renderPng: path.relative(root, renderPng).replaceAll("\\", "/"),
    publicPng: path.relative(root, publicPng).replaceAll("\\", "/"),
    pngSha256: renderPngSha256,
    width: 3840,
    ...(dealCoverage ? { dealCoverage } : {}),
    verifiedAt: clockNow(options).toISOString()
  };
  await writeJson(paths.readiness, readiness);
  await checkpointRunStateUnlocked(root, date, { channel, status: "ready", published: false, missingSections: [], now: options.now });
  return readiness.channels[channel];
}

export async function assertReadyProof(root, date, channel, options = {}) {
  const result = await assertChannelPreflight(root, { ...options, date, channel, requireReady: true });
  return result.proof;
}

async function reconcileRunStateUnlocked(root, date, options = {}) {
  const paths = operationPaths(root, date);
  const state = await readJsonIfExists(paths.state);
  if (!state) throw new Error(`${date} 运行状态不存在，请先执行 init`);
  if (state.date !== date) throw operationError('STATE_CONFLICT', '状态日期冲突');
  const view = await queryRunState(root, date, options);
  const results = {};
  const conflicts = [];
  state.channels ??= {};
  for (const [channelName, evidence] of Object.entries(view.channels)) {
    const channel = state.channels[channelName] || { issue: null, status: 'pending', published: false };
    if ((channel.published || channel.status === 'published') && !evidence.archive.valid) {
      conflicts.push({ channel: channelName, code: 'STATE_CONFLICT', message: 'published 标签缺少有效归档证据', reasons: evidence.archive.reasons });
      continue;
    }
    if (evidence.archive.valid) {
      state.channels[channelName] = { ...channel, issue: evidence.archive.issue, status: 'published', published: true, missingSections: [] };
      results[channelName] = evidence;
      continue;
    }
    if (evidence.archive.exists) { conflicts.push({ channel: channelName, code: 'STATE_CONFLICT', message: '存在未完整归档或冲突，请由发布事务恢复', reasons: evidence.archive.reasons }); continue; }
    if (evidence.readiness.valid) { state.channels[channelName] = { ...channel, status: 'ready', published: false, missingSections: [] }; results[channelName] = evidence; continue; }
    if (channel.status === 'ready' || channel.status === 'publishing') { conflicts.push({ channel: channelName, code: 'STATE_CONFLICT', message: '现有就绪/发布标签证据失效，保留原证据', reasons: evidence.readiness.reasons }); continue; }
    const status = evidence.research;
    const missingSections = Object.entries(status.sections).filter(([, value]) => !value.complete).map(([name]) => name);
    channel.missingSections = missingSections;
    channel.status = status.complete ? "researched" : "researching";
    state.channels[channelName] = channel;
    results[channelName] = status;
  }
  if (conflicts.length) return { ok: false, code: 'STATE_CONFLICT', conflicts, results, state: await readJsonIfExists(paths.state) };
  state.stage = deriveStage(state);
  state.lastCheckpointAt = clockNow(options).toISOString();
  await writeJson(paths.state, state);
  return { ok: true, state, results, conflicts };
}

export function correctUnpublishedIssue(root, options) {
  const {date, channel, issue} = options;
  return guardedMutation(root, date, options, async () => {
    requiredChannel(channel);
    const paths = operationPaths(root, date), state = await readJsonIfExists(paths.state);
    const current = state?.channels?.[channel];
    const pending = expectedArtifactPaths(root, date, channel).candidate;
    const readiness = await readJsonIfExists(paths.readiness);
    if (!current || current.published || ['ready','publishing','published'].includes(current.status) || readiness?.channels?.[channel] || await readJsonIfExists(pending) || await readJsonIfExists(archiveContentPath(root, date, channel))) {
      throw operationError('ISSUE_LOCKED', '仅未生成候选或就绪证明、未归档的频道可纠正期号');
    }
    const manifest = await readJsonIfExists(path.join(root, 'data', ...(channel === 'minsheng' ? ['minsheng'] : []), 'index.json'));
    const editions = manifest?.editions;
    if (!Array.isArray(editions) || editions.some(item => !Number.isInteger(item.issue) || item.issue < 1)) throw operationError('ISSUE_INVALID', '期号纠正需要有效正式索引');
    const next = Math.max(0, ...editions.map(item => item.issue)) + 1;
    if (!Number.isInteger(issue) || issue !== next) throw operationError('ISSUE_INVALID', '期号必须是正式索引最大期号加一');
    const previousIssue = current.issue;current.issue = issue;
    state.issueCorrections ??= [];
    state.issueCorrections.push({channel, previousIssue, issue, runId: options.runId, correctedAt: clockNow(options).toISOString(), basis: 'next-issued-index'});
    state.lastCheckpointAt = clockNow(options).toISOString();await writeJson(paths.state, state);return state;
  });
}

export async function inspectLocalArchive(root, date, channel, options = {}) {
  const target = archiveContentPath(root, date, channel);
  const result = { exists: false, valid: false, reasons: [] };
  try {
    const data = await readFile(target);
    result.exists = true;
    const brief = JSON.parse(data);
    const manifest = await readJsonIfExists(path.join(path.dirname(target), 'index.json'));
    const editions = manifest?.editions?.filter(item => item.date === date) || [];
    if (editions.length !== 1) throw operationError('ARCHIVE_INCOMPLETE', '正式正文没有唯一匹配索引');
    assertManifestEdition(editions[0], brief, channel === 'game' ? '游戏日报' : '民生日报');
    const preflight = await assertChannelPreflight(root, { date, channel, candidate: target, recovery: true, requireReady: true, now: options.now });
    result.valid = true; result.issue = brief.issue; result.candidateSha256 = sha256(data); result.pngSha256 = preflight.identity.pngSha256;
  } catch (error) { result.reasons.push({ code: error.code || 'ARCHIVE_INVALID', message: error.message }); }
  return result;
}

export async function queryRunState(root, date, options = {}) {
  const paths = operationPaths(root, date);
  const result = { apiVersion: STATE_EVIDENCE_API_VERSION, date, checkedAt: clockNow(options).toISOString(), paths, lease: null, channels: {}, reasons: [] };
  let state = null;
  try { state = await readJsonIfExists(paths.state); if (state && state.date !== date) throw operationError('STATE_CONFLICT', '状态日期与请求不符'); }
  catch (error) { result.reasons.push({ code: error.code || 'STATE_INVALID', message: error.message }); state = null; }
  try { const lease = await readLeaseIfExists(paths.lease); result.lease = lease ? { ...lease, active: lease.date === date && Date.parse(lease.expiresAt) > clockNow(options).getTime() } : null; }
  catch (error) { result.reasons.push({ code: error.code || 'LEASE_INVALID', message: error.message }); }
  for (const channel of options.channel ? [requiredChannel(options.channel)] : ['minsheng','game']) {
    let research;
    try { research = await researchCompleteness(root, date, channel); }
    catch (error) { research = { date, channel, complete: false, sections: {}, reasons: [{ code: error.code || 'LEDGER_INVALID', message: error.message }] }; }
    const archive = await inspectLocalArchive(root, date, channel, options);
    const readiness = { valid: false, reasons: [] };
    try {
      const proof = await assertReadyProof(root, date, channel, { now: options.now, ...(archive.exists ? { candidate: archiveContentPath(root, date, channel), recovery: true } : {}) });
      readiness.valid = true; readiness.proof = proof; readiness.verifiedAt = proof.verifiedAt;
    } catch (error) { readiness.reasons.push({ code: error.code || 'PROOF_INVALID', message: error.message }); }
    const online = { valid: false, reasons: [] };
    try {
      const observations = await Promise.all([`${date}-${channel}-health.json`, `${date}-health.json`].map(name => readJsonIfExists(path.join(paths.directory, name))));
      const health = observations.filter(item => item?.date === date && item.channels?.[channel]).sort((a,b) => Date.parse(b.checkedAt) - Date.parse(a.checkedAt))[0];
      const item = health?.channels?.[channel];
      const checkedAt = health?.checkedAt;
      const age = clockNow(options).getTime() - Date.parse(checkedAt);
      // Only evidence that binds both target hashes can confirm an online edition.
      online.recorded = Boolean(item); online.checkedAt = checkedAt || null;
      online.valid = Boolean(archive.valid && health?.date === date && age >= 0 && age <= 15 * 60 * 1000 && item?.live?.valid && item.live.content?.sha256 === archive.candidateSha256 && item.live.png?.sha256 === archive.pngSha256 && item.live.page?.valid && item.live.deployment?.valid);
      if (!online.valid) online.reasons.push({ code: 'ONLINE_UNVERIFIED', message: '缺少15分钟内匹配目标 JSON/PNG 哈希、页面与部署的线上证据；旧健康标签不能代替' });
    } catch (error) { online.reasons.push({ code: 'HEALTH_INVALID', message: error.message }); }
    result.channels[channel] = { ...research, research, stored: state?.channels?.[channel] || null, readiness, archive, online, publication: state?.channels?.[channel]?.publication || null, reasons: [...(research.reasons || []), ...readiness.reasons, ...archive.reasons, ...online.reasons] };
  }
  return result;
}

export function updatePublicationState(root, options = {}) {
  const { date, channel } = options;
  requiredChannel(channel); requiredText(options.runId, 'runId');
  return guardedMutation(root, date, options, async () => {
    const { transactionId, step, candidateSha256, pngSha256 } = options;
    requiredText(transactionId, 'transactionId');
    if (!PUBLICATION_STEPS.includes(step) || !/^[a-f0-9]{64}$/.test(candidateSha256 || '') || !/^[a-f0-9]{64}$/.test(pngSha256 || '')) throw operationError('PUBLICATION_CONFLICT', '发布步骤或身份无效');
    const paths = operationPaths(root, date);
    const state = await readJsonIfExists(paths.state);
    if (!state || state.date !== date || !state.channels?.[channel]) throw operationError('STATE_CONFLICT', '缺少同日频道状态');
    const previous = state.channels[channel].publication;
    if (previous && (previous.transactionId !== transactionId || previous.candidateSha256 !== candidateSha256 || previous.pngSha256 !== pngSha256 || PUBLICATION_STEPS.indexOf(step) < PUBLICATION_STEPS.indexOf(previous.step))) throw operationError('PUBLICATION_CONFLICT', '事务身份冲突或进度倒退');
    if (!previous && step !== 'prepared') throw operationError('PUBLICATION_CONFLICT', '新事务必须从 prepared 注册');
    if (state.channels[channel].published && previous?.step !== 'complete') throw operationError('PUBLICATION_CONFLICT', '已归档频道禁止新事务');
    const candidate = options.candidate || (step === 'prepared' ? expectedArtifactPaths(root, date, channel).candidate : archiveContentPath(root, date, channel));
    const recovery = path.resolve(root, candidate) === archiveContentPath(root, date, channel);
    await assertChannelPreflight(root, { date, channel, candidate, recovery, requireReady: true, candidateSha256, pngSha256, now: options.now });
    assertPublishTime(date, clockNow(options));
    if (['index-written','embedded-written','complete'].includes(step)) {
      const archive = await inspectLocalArchive(root, date, channel, options);
      if (!archive.valid) throw operationError('PUBLICATION_CONFLICT', '发布完成步骤缺少正式归档证据', archive);
    }
    if (previous?.step === step) return { apiVersion: STATE_EVIDENCE_API_VERSION, unchanged: true, publication: previous, state };
    const publication = { transactionId, step, candidateSha256, pngSha256, runId: options.runId, updatedAt: clockNow(options).toISOString() };
    state.channels[channel] = { ...state.channels[channel], publication, status: step === 'complete' ? 'published' : 'publishing', published: step === 'complete', ...(step === 'complete' ? { missingSections: [] } : {}) };
    state.stage = deriveStage(state); state.lastCheckpointAt = publication.updatedAt;
    await writeJson(paths.state, state);
    return { apiVersion: STATE_EVIDENCE_API_VERSION, unchanged: false, publication, state };
  });
}

// A completed local transaction may fail a deployment gate. This narrow reversal
// preserves its evidence and is refused once any edition file reaches HEAD.
export function cancelUncommittedPublication(root, options = {}) {
  const {date,channel,runId,transactionId,backup} = options;
  requiredChannel(channel); requiredText(runId,'runId'); requiredText(options.reason,'reason');
  return guardedMutation(root,date,options,async()=>{
    const before = await assertUncommittedPublication(root,options);
    const paths=operationPaths(root,date),state=await readJsonIfExists(paths.state);
    const current=state?.channels?.[channel];
    const historical=state?.publicationCancellations?.findLast(item=>item.transactionId===transactionId&&item.runId===runId);
    const publication=current?.publication||historical;
    if(publication?.runId!==runId||publication.transactionId!==transactionId)throw operationError('PUBLICATION_CONFLICT','只能撤回本轮未提交事务');
    const expectedBackup=path.join(paths.directory,`${date}-${channel}-cancelled-${transactionId}`);
    if(path.resolve(root,backup)!==expectedBackup)throw operationError('PUBLICATION_CONFLICT','撤回备份路径不匹配');
    const journal=await readJsonIfExists(path.join(expectedBackup,'journal.json'));
    const data=channel==='game'?'data':'data/minsheng';
    if(journal?.id!==transactionId||sha256(before)!==journal.indexBeforeSha256||sha256(await readFile(path.join(root,data,'index.json')))!==journal.indexBeforeSha256||
      await readJsonIfExists(archiveContentPath(root,date,channel))||sha256(await readFile(expectedArtifactPaths(root,date,channel).candidate))!==publication.candidateSha256||
      sha256(await readFile(path.join(expectedBackup,'body.json')))!==publication.candidateSha256||sha256(await readFile(path.join(expectedBackup,'public.png')))!==publication.pngSha256)throw operationError('PUBLICATION_CONFLICT','撤回文件或备份证据不匹配');
    if(!current.publication&&historical){
      if(current.published||current.status!=='researched')throw operationError('PUBLICATION_CONFLICT','撤回后频道已继续推进');
      return {cancelled:true,unchanged:true,transactionId,cancelledAt:historical.cancelledAt};
    }
    const cancelledAt=clockNow(options).toISOString();
    state.publicationCancellations=[...(state.publicationCancellations||[]),{...publication,date,channel,cancelledAt,reason:options.reason,backup}];
    const readiness=await readJsonIfExists(paths.readiness);
    if(readiness?.channels?.[channel]){delete readiness.channels[channel];await writeJson(paths.readiness,readiness);}
    state.channels[channel]={...current,status:'researched',published:false,publication:null,mirrorStatus:'pending'};
    state.stage=deriveStage(state);state.lastCheckpointAt=cancelledAt;
    await writeJson(paths.state,state);
    return {cancelled:true,transactionId,cancelledAt};
  });
}
