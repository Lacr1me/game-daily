import { appendFile, mkdir, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { GAME_DEAL_COVERAGE_EFFECTIVE_DATE, steamAppIdFromUrl, validDealEnd } from '../game-lib.mjs';
import { SOURCE_REGISTRY, allowedSourceIds, canonicalSourceId, canonicalSourceLabel, channelSections, requiredSourceIds } from '../source-registry.mjs';
import { sha256 } from './fs-atomic.mjs';
import { beijingDate } from './time.mjs';
import { checkMutationLease, guardedMutation, writeJson } from './lease.mjs';
import { inspectSteamDiscovery, normalizedSteamCandidateIds, sameSet, STEAM_DISCOVERY_FREEZE_EFFECTIVE_DATE } from './steam-freeze.mjs';
import {
  CONTENT_CANDIDATE_TARGETS, clockNow, isHttps, normalizeStringList, operationError,
  operationPaths, readJsonIfExists, requiredChannel, requiredText
} from './operation-context.mjs';

export const LEDGER_STATUSES = new Set(["started", ...SOURCE_REGISTRY.terminalStatuses]);
export const EVIDENCE_COMPLETE_SECTIONS = Object.freeze(new Set(["game/packs", "game/mods"]));

export function appendResearchLedger(root, { date = beijingDate(), ...options } = {}) {
  return guardedMutation(root, date, options, () => appendResearchLedgerUnlocked(root, date, options));
}
export function mergeSourceAudits(root, date, options = {}) { return guardedMutation(root, date, options, () => mergeSourceAuditsUnlocked(root, date)); }

async function appendResearchLedgerUnlocked(root, date, rawEntry) {
  const paths = operationPaths(root, date);
  const sourceId = canonicalSourceId(rawEntry.sourceId || rawEntry.source);
  if (!sourceId) throw new Error(`来源不在注册表中：${rawEntry.sourceId || rawEntry.source}`);
  if (!allowedSourceIds(rawEntry.channel, rawEntry.section).includes(sourceId)) {
    throw new Error(`来源 ${sourceId} 不属于 ${rawEntry.channel}/${rawEntry.section}`);
  }
  if (!LEDGER_STATUSES.has(rawEntry.status)) throw new Error(`无效检索状态：${rawEntry.status}`);
  if (rawEntry.url && !isHttps(rawEntry.url)) throw new Error("检索账本 URL 必须使用 HTTPS");
  const entry = {
    schemaVersion: 2,
    date,
    runId: requiredText(rawEntry.runId, "runId"),
    channel: rawEntry.channel,
    section: rawEntry.section,
    sourceId,
    source: SOURCE_REGISTRY.sources[sourceId].label,
    tier: rawEntry.tier || "primary",
    url: rawEntry.url || "",
    attemptedAt: rawEntry.attemptedAt || clockNow(rawEntry).toISOString(),
    status: rawEntry.status,
    availableCount: nonNegativeInteger(rawEntry.availableCount),
    rejectedCount: nonNegativeInteger(rawEntry.rejectedCount),
    coverageComplete: Boolean(rawEntry.coverageComplete),
    evidenceComplete: Boolean(rawEntry.evidenceComplete),
    reasons: normalizeReasons(rawEntry.reasons),
    candidateIds: normalizeStringList(rawEntry.candidateIds),
    revokedCandidateIds: normalizeStringList(rawEntry.revokedCandidateIds),
    candidateEvidence: rawEntry.candidateEvidence || []
  };
  if (!Array.isArray(entry.candidateEvidence)) throw operationError('EVIDENCE_INVALID', 'candidateEvidence 必须为数组');
  if (entry.revokedCandidateIds.length && !entry.reasons.length) throw operationError('EVIDENCE_INVALID', '撤销候选必须记录原因');
  if (entry.revokedCandidateIds.some(id => entry.candidateIds.includes(id))) throw operationError('EVIDENCE_INVALID', '同一记录不能接受并撤销同一候选');
  for (const evidence of entry.candidateEvidence) validateCandidateEvidence(evidence, date, entry);
  const { attemptedAt, ...semantic } = entry;
  entry.eventId = rawEntry.eventId || sha256(Buffer.from(JSON.stringify(entry.status === 'unavailable' ? { ...semantic, attemptedAt: rawEntry.attemptedAt || rawEntry.runId } : semantic)));
  const previous = (await readResearchLedger(root, date)).find(item => item.eventId === entry.eventId);
  if (previous) {
    const { eventId, attemptedAt: oldTime, ...oldSemantic } = previous;
    if (JSON.stringify(oldSemantic) !== JSON.stringify(semantic)) throw operationError('LEDGER_CONFLICT', '相同 eventId 对应不同内容');
    return previous;
  }
  await mkdir(paths.directory, { recursive: true });
  await checkMutationLease();
  await appendFile(paths.ledger, `${JSON.stringify(entry)}\n`, "utf8");
  return entry;
}

export async function readResearchLedger(root, date) {
  const { ledger } = operationPaths(root, date);
  const text = await readFile(ledger, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  return text.split(/\r?\n/).filter(Boolean).map((line, index) => {
    try { const entry = JSON.parse(line); if (entry.date !== date) throw new Error('date mismatch'); return entry; }
    catch { throw new Error(`检索账本第 ${index + 1} 行不是有效 JSON`); }
  });
}

export async function assertGameDealCoverage(root, date, brief) {
  if (date < GAME_DEAL_COVERAGE_EFFECTIVE_DATE) return { mode: "legacy", selectedCount: brief?.deals?.length || 0 };
  if (!brief || brief.date !== date || !Array.isArray(brief.deals)) throw new Error(`${date} 游戏日报缺少可核验的 Steam 优惠候选`);
  const selectedIds = new Set();
  for (const [index, deal] of brief.deals.entries()) {
    const appId = steamAppIdFromUrl(deal.url);
    if (!appId) throw new Error(`Steam 优惠第${index + 1}条不是官方 app 商品页：${deal.url || "缺少URL"}`);
    if (selectedIds.has(appId)) throw new Error(`Steam 优惠重复 appId：${appId}`);
    selectedIds.add(appId);
  }

  const ledger = await readResearchLedger(root, date);
  const entries = ledger.filter((entry) => entry.date === date && entry.channel === "game" && entry.section === "deals");
  const steam = latestTerminalEntry(entries, "steam-cn");
  if (!steam || steam.status !== "accepted" || steam.coverageComplete !== true) {
    throw new Error(`${date} Steam国区检索未留下 coverageComplete=true 的完整终态记录，拒绝截断网页优惠`);
  }
  const eligibleIds = normalizedSteamCandidateIds(steam.candidateIds);
  const active = currentCandidates(entries.filter(entry => canonicalSourceId(entry.sourceId || entry.source) === 'steam-cn'));
  if (!sameSet(eligibleIds, new Set([...active.keys()]))) throw operationError('STEAM_COVERAGE_INVALID', 'Steam 当前有效集合与最后覆盖清单不一致');
  if (eligibleIds.size !== steam.availableCount) {
    throw new Error(`${date} Steam国区账本 availableCount=${steam.availableCount} 与合格 appId 数量 ${eligibleIds.size} 不一致`);
  }
  if (!sameSet(selectedIds, eligibleIds)) {
    throw new Error(`${date} 网页 Steam 优惠 ${selectedIds.size} 款与账本全部合格优惠 ${eligibleIds.size} 款不一致，禁止只取前若干条`);
  }
  // 研究阶段只汇总 appId。存在正文时按 appId 核对当前有效账本中的官方截止时间。
  for (const deal of brief.deals) {
    if (deal.ends === undefined) continue;
    const appId = steamAppIdFromUrl(deal.url);
    const saleEndUnix = active.get(appId).evidence?.facts?.saleEndUnix;
    if (saleEndUnix !== undefined && (!validDealEnd(date, deal.ends, saleEndUnix) ||
        (deal.saleEndUnix !== undefined && deal.saleEndUnix !== saleEndUnix))) {
      throw operationError('STEAM_COVERAGE_INVALID', `Steam appId ${appId} 截止日期与官方时间证据不符`);
    }
  }

  if (date >= STEAM_DISCOVERY_FREEZE_EFFECTIVE_DATE) {
    const snapshot = await inspectSteamDiscovery(root, date);
    const frozenIds = new Set([...snapshot.appIds, ...(snapshot.extraAppIds || [])]);
    for (const appId of eligibleIds) {
      if (!frozenIds.has(appId)) throw new Error(`${date} Steam appId ${appId} 不在当天冻结发现面中`);
    }
    const decisions = new Map();
    for (const entry of entries.filter(item => canonicalSourceId(item.sourceId || item.source) === 'steam-cn')) {
      for (const evidence of entry.candidateEvidence || []) decisions.set(evidence.id, evidence);
    }
    for (const appId of frozenIds) {
      const evidence = decisions.get(appId);
      if (!evidence) throw operationError('STEAM_COVERAGE_INVALID', `冻结 appId ${appId} 缺少接受或淘汰证据`);
      validateCandidateEvidence(evidence, date);
      if (evidence.backfillProof) {
        const files = [[evidence.backfillProof.sourcePath, evidence.backfillProof.sourceSha256], [evidence.backfillProof.discoveryPath, evidence.backfillProof.discoverySha256]];
        if (evidence.backfillProof.crosscheckPath) files.push([evidence.backfillProof.crosscheckPath, evidence.backfillProof.crosscheckSha256]);
        for (const [file, expected] of files) {
          const base = path.resolve(root, 'artifacts', 'operations');
          const target = path.resolve(root, file);
          if (!target.startsWith(base + path.sep) || sha256(await readFile(target)) !== expected) {
            throw operationError('STEAM_COVERAGE_INVALID', `appId ${appId} 历史补证文件或哈希不符`);
          }
        }
      }
      if (eligibleIds.has(appId) !== (evidence.decision === 'accepted')) throw operationError('STEAM_COVERAGE_INVALID', `appId ${appId} 的证据决定与当前集合冲突`);
    }
  }

  const lowIds = new Set(brief.deals.filter((deal) => String(deal.label).includes("史低")).map((deal) => steamAppIdFromUrl(deal.url)));
  const history = latestTerminalEntry(entries, "steam-price-history");
  if (!history) throw new Error(`${date} 缺少 Steam 价格历史终态记录`);
  const verifiedLowIds = normalizedSteamCandidateIds(history.candidateIds);
  if (history.status === "accepted" && verifiedLowIds.size !== history.availableCount) {
    throw new Error(`${date} Steam价格历史账本 availableCount=${history.availableCount} 与已核验 appId 数量 ${verifiedLowIds.size} 不一致`);
  }
  for (const appId of lowIds) {
    if (!verifiedLowIds.has(appId)) throw new Error(`${date} Steam appId ${appId} 标记为史低但不在价格历史核验清单中`);
  }
  if (lowIds.size && (history.status !== "accepted" || history.coverageComplete !== true)) {
    throw new Error(`${date} 存在史低标签，但价格历史核验未完整结束`);
  }
  return {
    mode: "all-verified",
    selectedCount: selectedIds.size,
    rejectedCount: steam.rejectedCount,
    verifiedLowCount: lowIds.size,
    steamRunId: steam.runId,
    historyRunId: history.runId
  };
}

export async function researchCompleteness(root, date, channel) {
  requiredChannel(channel);
  const ledger = await readResearchLedger(root, date);
  const sections = {};
  let complete = true;
  for (const section of channelSections(channel)) {
    const required = requiredSourceIds(channel, section);
    const missing = [];
    const incomplete = [];
    for (const sourceId of required) {
      const attempts = ledger.filter((entry) => entry.date === date && entry.channel === channel && entry.section === section && canonicalSourceId(entry.sourceId || entry.source) === sourceId);
      const terminal = attempts.filter((entry) => SOURCE_REGISTRY.terminalStatuses.includes(entry.status));
      if (!attempts.length) missing.push(sourceId);
      else if (!terminal.length || attempts.at(-1).status === 'started') incomplete.push(sourceId);
      else if (terminal.at(-1).status === "unavailable" && terminal.filter((entry) => entry.status === "unavailable").length < SOURCE_REGISTRY.minimumUnavailableAttempts) incomplete.push(sourceId);
      else if (date >= GAME_DEAL_COVERAGE_EFFECTIVE_DATE && channel === "game" && section === "deals" && terminal.at(-1).status === "accepted" && terminal.at(-1).coverageComplete !== true) incomplete.push(sourceId);
    }
    const entries = ledger.filter((entry) => entry.date === date && entry.channel === channel && entry.section === section);
    const current = currentCandidates(entries);
    const candidateIds = new Set(current.keys());
    const target = CONTENT_CANDIDATE_TARGETS[channel]?.[section] || 0;
    const originalVerificationPendingIds = [...current].filter(([, item]) => item.evidence?.facts?.originalVerificationPending === true).map(([id]) => id);
    const evidenceCandidateIds = new Set([...current].filter(([, item]) => {
      try { validateCandidateEvidence(item.evidence, date, {channel, section}); return item.evidence.decision === 'accepted' && item.evidence.facts?.originalVerificationPending !== true; } catch { return false; }
    }).map(([id]) => id));
    const evidenceComplete = candidateIds.size > 0 && evidenceCandidateIds.size === candidateIds.size;
    const candidateCountComplete = candidateIds.size >= target;
    let frozenDiscoveryComplete = true;
    let frozenDiscoveryError = null;
    let frozenCoverageComplete = true;
    let frozenCoverageError = null;
    let unresolvedAppIds = [];
    if (channel === 'game' && section === 'deals' && date >= STEAM_DISCOVERY_FREEZE_EFFECTIVE_DATE) {
      try {
        const snapshot = await inspectSteamDiscovery(root, date);
        const steamEntries = entries.filter(entry => canonicalSourceId(entry.sourceId || entry.source) === 'steam-cn');
        const steamCandidates = currentCandidates(steamEntries);
        const decisions = new Map(steamEntries.flatMap(entry => (entry.candidateEvidence || []).map(evidence => [evidence.id, evidence])));
        unresolvedAppIds = [...snapshot.appIds, ...(snapshot.extraAppIds || [])].filter(id => {
          const evidence = decisions.get(id);
          try {
            validateCandidateEvidence(evidence, date, { channel, section });
            return steamCandidates.has(id) !== (evidence.decision === 'accepted');
          } catch { return true; }
        });
        try {
          // Use the same ledger/freeze/file checks as publication, even before a candidate exists.
          await assertGameDealCoverage(root, date, {
            date, deals: [...steamCandidates.keys()].map(id => ({ url: `https://store.steampowered.com/app/${id}/` }))
          });
        } catch (error) {
          frozenCoverageComplete = false;
          frozenCoverageError = { code: error.code || 'STEAM_COVERAGE_INVALID', message: error.message };
        }
      }
      catch (error) {
        frozenDiscoveryComplete = false;
        frozenDiscoveryError = { code: error.code || 'FREEZE_INVALID', message: error.message };
        frozenCoverageComplete = false;
        frozenCoverageError = frozenDiscoveryError;
      }
    }
    const sectionComplete = !missing.length && !incomplete.length && candidateCountComplete && evidenceComplete && frozenDiscoveryComplete && frozenCoverageComplete;
    sections[section] = {
      complete: sectionComplete,
      missing: missing.map((id) => SOURCE_REGISTRY.sources[id].label),
      incomplete: incomplete.map((id) => SOURCE_REGISTRY.sources[id].label),
      candidateCount: candidateIds.size,
      candidateIds: [...candidateIds],
      evidenceMissingIds: [...candidateIds].filter(id => !evidenceCandidateIds.has(id)),
      originalVerificationPendingIds,
      target,
      shortfall: Math.max(0, target - candidateIds.size),
      evidenceComplete,
      frozenDiscoveryComplete,
      frozenDiscoveryError,
      ...(channel === 'game' && section === 'deals' && date >= STEAM_DISCOVERY_FREEZE_EFFECTIVE_DATE ? {
        frozenCoverageComplete, frozenCoverageError, unresolvedAppIds
      } : {})
    };
    complete &&= sectionComplete;
  }
  return { date, channel, complete, sections };
}

export async function assertResearchComplete(root, date, channel) {
  const status = await researchCompleteness(root, date, channel);
  if (!status.complete) {
    const details = Object.entries(status.sections)
      .filter(([, section]) => !section.complete)
      .map(([name, section]) => {
        const blockers = [
          `未尝试 ${section.missing.join("、") || "无"}`,
          `未完成 ${section.incomplete.join("、") || "无"}`,
          `候选 ${section.candidateCount}/${section.target}`
        ];
        if (section.frozenCoverageComplete === false) blockers.push(`Steam冻结覆盖未闭环：${section.unresolvedAppIds?.join('、') || section.frozenCoverageError?.message}`);
        if (!section.evidenceComplete) blockers.push("逐项证据未闭环");
        if (!section.frozenDiscoveryComplete) blockers.push("Steam发现面未冻结");
        return `${name}: ${blockers.join("; ")}`;
      });
    throw new Error(`${date} ${channel} 检索账本未完成：\n- ${details.join("\n- ")}`);
  }
  const entries = (await readResearchLedger(root, date)).filter(entry => entry.channel === channel);
  for (const entry of entries) for (const evidence of entry.candidateEvidence || []) {
    if (evidence.historicalSourceProof || evidence.retainedResearchProof) await assertRetainedSourceEvidence(root, evidence, date, entry);
  }
  return status;
}

export async function assertRetainedSourceEvidence(root, evidence, date, context = {}) {
  validateCandidateEvidence(evidence, date, context);
  const proof = evidence.historicalSourceProof || evidence.retainedResearchProof;
  if (!proof) return;
  const base = path.resolve(root, 'artifacts', 'operations');
  const file = path.resolve(root, proof.sourcePath);
  if (!file.startsWith(base + path.sep) || sha256(await readFile(file)) !== proof.sourceSha256) {
    throw operationError('EVIDENCE_CHANGED', '历史原文补核文件或哈希发生变化');
  }
}

async function mergeSourceAuditsUnlocked(root, date) {
  const paths = operationPaths(root, date);
  const names = await readdir(paths.directory).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const pattern = new RegExp(`^${date}-(\\d{4}|[A-Za-z0-9_-]+)-source-audit\\.json$`);
  const files = names.filter((name) => pattern.test(name)).sort();
  if (!files.length) {
    const existing = await readJsonIfExists(paths.audit);
    if (existing) return existing;
    throw new Error(`${date} 没有可合并的分次来源审计`);
  }
  const audits = await Promise.all(files.map((name) => readJsonIfExists(path.join(paths.directory, name))));
  const latest = audits.at(-1);
  const categories = {};
  for (const section of channelSections("minsheng").filter((name) => name !== "metrics")) {
    categories[section] = mergeAuditEntries(audits.map((audit) => audit?.categories?.[section]).filter(Boolean));
  }
  const merged = {
    date,
    sourcePolicyVersion: 2,
    status: latest?.status || "in-progress",
    runs: files.map((file, index) => ({ file, status: audits[index]?.status || "unknown" })),
    categories,
    metrics: mergeAuditEntries(audits.map((audit) => audit?.metrics).filter(Boolean))
  };
  await writeJson(paths.audit, merged);
  return merged;
}

function mergeAuditEntries(entries) {
  if (!entries.length) return null;
  const latest = entries.at(-1);
  return {
    attemptedChinaSources: [...new Set(entries.flatMap((entry) => entry.attemptedChinaSources || []).map(canonicalSourceLabel))],
    usableChinaCandidates: latest.usableChinaCandidates,
    rejectedChinaCandidates: Math.max(0, ...entries.map((entry) => Number.isInteger(entry.rejectedChinaCandidates) ? entry.rejectedChinaCandidates : 0)),
    rejectionReasons: [...new Set(entries.flatMap((entry) => entry.rejectionReasons || []).filter(Boolean))],
    shortageReason: [...entries].reverse().find((entry) => String(entry.shortageReason || "").trim())?.shortageReason || "",
    finalChinaCount: latest.finalChinaCount,
    finalExternalCount: latest.finalExternalCount
  };
}

function nonNegativeInteger(value) {
  const number = Number(value ?? 0);
  if (!Number.isInteger(number) || number < 0) throw new Error("候选数量必须为非负整数");
  return number;
}

function normalizeReasons(value) {
  if (Array.isArray(value)) return normalizeStringList(value);
  return value ? [String(value).trim()].filter(Boolean) : [];
}

function latestTerminalEntry(entries, sourceId) {
  return entries.filter((entry) => canonicalSourceId(entry.sourceId || entry.source) === sourceId && SOURCE_REGISTRY.terminalStatuses.includes(entry.status)).at(-1) || null;
}

function validateCandidateEvidence(evidence, date, context = {}) {
  const checkedAt = Date.parse(evidence?.checkedAt);
  const sameDay = Number.isFinite(checkedAt) && beijingDate(new Date(checkedAt)) === date;
  const proof = evidence?.backfillProof;
  let historical = false;
  if (proof && !sameDay) {
    const sourceTime = Date.parse(proof.sourceObservedAt);
    const frozenTime = Date.parse(proof.frozenAt);
    historical = Number.isFinite(checkedAt) && beijingDate(new Date(checkedAt)) > date &&
      proof.editionDate === date && ['same-sale-crosscheck', 'historical-evidence-insufficient'].includes(proof.method) &&
      Number.isFinite(sourceTime) && sourceTime <= Date.parse(`${date}T23:59:59+08:00`) &&
      Number.isFinite(frozenTime) && beijingDate(new Date(frozenTime)) === date &&
      typeof proof.sourcePath === 'string' && typeof proof.discoveryPath === 'string' &&
      /^[a-f0-9]{64}$/.test(proof.sourceSha256) && /^[a-f0-9]{64}$/.test(proof.discoverySha256) &&
      (evidence.decision !== 'accepted' || proof.method === 'same-sale-crosscheck');
  }
  const retained = evidence?.historicalSourceProof;
  const sourcePublishedAt = Date.parse(retained?.sourcePublishedAt);
  const historicalSource = retained && Number.isFinite(checkedAt) && checkedAt <= Date.now() + 60_000 &&
    beijingDate(new Date(checkedAt)) > date && retained.editionDate === date &&
    Date.parse(retained.capturedAt) === checkedAt && Number.isFinite(sourcePublishedAt) &&
    sourcePublishedAt <= Date.parse(`${date}T23:59:59+08:00`) &&
    sourcePublishedAt >= Date.parse(`${date}T00:00:00+08:00`) - (context.channel === 'game' && context.section === 'mods' ? 30 : 7) * 86400000 &&
    retained.sourceUrl === evidence.url && typeof retained.sourcePath === 'string' && /^[a-f0-9]{64}$/.test(retained.sourceSha256);
  const researchProof = evidence?.retainedResearchProof;
  const observedAt = Date.parse(researchProof?.sourceObservedAt);
  const retainedResearch = researchProof && context.channel === 'game' && ['features','packs','trends'].includes(context.section) &&
    researchProof.channel === context.channel && researchProof.section === context.section && researchProof.editionDate === date &&
    Number.isFinite(checkedAt) && checkedAt <= Date.now() + 60_000 && beijingDate(new Date(checkedAt)) > date && Date.parse(researchProof.capturedAt) === checkedAt &&
    Number.isFinite(observedAt) && observedAt >= Date.parse(`${date}T00:00:00+08:00`) - 86400000 && observedAt <= Date.parse(`${date}T23:59:59+08:00`) &&
    (context.section !== 'packs' || String(evidence.facts?.heatEvidenceAt || '').slice(0,10) === beijingDate(new Date(observedAt))) &&
    typeof researchProof.sourcePath === 'string' && /^[a-f0-9]{64}$/.test(researchProof.sourceSha256);
  if (!evidence || !String(evidence.id || '').trim() || !['accepted', 'rejected'].includes(evidence.decision) || !isHttps(evidence.url) || !Number.isFinite(checkedAt) || !(sameDay || historical || historicalSource || retainedResearch) || !String(evidence.basis || '').trim()) throw operationError('EVIDENCE_INVALID', '逐项证据须包含 id/decision/HTTPS url/同日 checkedAt/basis；历史补证须保留真实复核时间及原始文件哈希');
  if (evidence.decision === 'accepted' && (!evidence.facts || typeof evidence.facts !== 'object' || Array.isArray(evidence.facts) || !Object.keys(evidence.facts).length)) throw operationError('EVIDENCE_INVALID', '接受候选须记录 facts；结构通过不代表来源事实已核实');
}

function currentCandidates(entries) {
  const current = new Map();
  for (const entry of entries) {
    for (const id of normalizeStringList(entry.revokedCandidateIds)) current.delete(id);
    if (entry.status === 'accepted') for (const id of normalizeStringList(entry.candidateIds)) {
      current.set(id, { sourceId: canonicalSourceId(entry.sourceId || entry.source), evidence: (entry.candidateEvidence || []).find(item => item.id === id) || current.get(id)?.evidence || null });
    }
    for (const evidence of entry.candidateEvidence || []) {
      if (evidence.decision === 'rejected') current.delete(evidence.id);
      else if (current.has(evidence.id)) current.set(evidence.id, { ...current.get(evidence.id), evidence });
    }
  }
  return current;
}
