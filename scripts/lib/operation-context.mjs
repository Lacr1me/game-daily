// Shared paths, field validation and identities. This module never mutates run state.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const STATE_EVIDENCE_API_VERSION = 'state-evidence/v1';
export const CONTENT_CANDIDATE_TARGETS = Object.freeze({
  minsheng: Object.freeze({ domestic: 10, international: 10, tech: 10, ai: 5, metrics: 6 }),
  game: Object.freeze({ features: 2, news: 10, packs: 10, mods: 6, deals: 6, trends: 4 })
});

export function operationPaths(root, date) {
  assertDate(date);
  const directory = path.resolve(root, "artifacts", "operations");
  return {
    directory,
    state: path.join(directory, `${date}-run-state.json`),
    ledger: path.join(directory, `${date}-research-ledger.jsonl`),
    audit: path.join(directory, `${date}-source-audit.json`),
    lease: path.join(directory, `${date}-run-lease.json`),
    readiness: path.join(directory, `${date}-readiness.json`),
    steamDiscovery: path.join(directory, `${date}-steam-discovery-frozen.json`)
  };
}

export function archiveContentPath(root, date, channel) {
  requiredChannel(channel); assertDate(date);
  return path.resolve(root, 'data', ...(channel === 'minsheng' ? ['minsheng'] : []), `${date}.json`);
}

export function expectedArtifactPaths(root, date, channel) {
  requiredChannel(channel);
  assertDate(date);
  return {
    candidate: path.resolve(root, "data", ".pending", ...(channel === "minsheng" ? ["minsheng", `${date}.json`] : [`${date}.json`])),
    publicPng: path.resolve(root, "downloads", channel, `${date}.png`)
  };
}

export async function readJsonIfExists(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export function isOperationDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(value + 'T00:00:00Z');
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

function assertDate(value) {
  if (!isOperationDate(value)) throw new Error("日期必须为有效的 YYYY-MM-DD");
}

export function requiredText(value, field) {
  if (!String(value || "").trim()) throw new Error(`${field} 不能为空`);
  return String(value).trim();
}

export function requiredChannel(value) {
  if (!["game", "minsheng"].includes(value)) throw new Error(`未知频道：${value}`);
  return value;
}

export function normalizeStringList(value) {
  if (!value) return [];
  const values = Array.isArray(value) ? value : String(value).split("|");
  return [...new Set(values.map((item) => String(item).trim()).filter(Boolean))];
}

export function isHttps(value) {
  try { return new URL(value).protocol === "https:"; }
  catch { return false; }
}

export function clockNow(options = {}) {
  const now = new Date(options.now ?? Date.now());
  if (!Number.isFinite(now.getTime())) throw operationError('INVALID_TIME', '无效时钟');
  return now;
}

export function operationError(code, message, details) { return Object.assign(new Error(message), { code, details }); }
