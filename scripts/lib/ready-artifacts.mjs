// Readiness evidence is read here without running preflight or changing state.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { sha256, validatePng3840 } from './fs-atomic.mjs';
import {
  STATE_EVIDENCE_API_VERSION, archiveContentPath, expectedArtifactPaths, operationError,
  operationPaths, readJsonIfExists, requiredChannel, requiredText
} from './operation-context.mjs';

// 历史快照用频道页的相对地址。离线快照用同一期官网绝对地址，不能仅凭正文出现路径放行。
export function hasEditionDownload(html, channel, date) {
  const file = `downloads/${channel}/${date}.png`;
  const relative = channel === "game" ? file : "../" + file;
  const anchors = html.match(/<a(?=\s)[^>]*\sid="downloadPng"[^>]*>/g) || [];
  if (anchors.length !== 1) return false;
  const href = /\shref="([^"]+)"/.exec(anchors[0])?.[1];
  return href === relative || href === "https://springhues.com/" + file;
}

export async function inspectReadyArtifacts(root, date, channel, options = {}) {
  requiredChannel(channel);
  const paths = operationPaths(root, date);
  const [state, readiness] = await Promise.all([readJsonIfExists(paths.state), readJsonIfExists(paths.readiness)]);
  const proof = readiness?.channels?.[channel];
  if (!proof || readiness.date !== date) throw operationError('PROOF_MISSING', `${date} ${channel} 缺少同日就绪证明`);
  if (proof.apiVersion !== STATE_EVIDENCE_API_VERSION || !proof.preflight?.ok) throw operationError('PROOF_MISSING', '旧证明缺少集中预检及视觉证据，不能自动升级');
  const expected = expectedArtifactPaths(root, date, channel);
  const files = {
    candidate: requireExactPath(path.resolve(root, options.candidate || (options.recovery ? archiveContentPath(root, date, channel) : proof.candidate)), options.recovery ? archiveContentPath(root, date, channel) : expected.candidate, "候选JSON"),
    publicPng: requireExactPath(path.resolve(root, proof.publicPng), expected.publicPng, "公开PNG"),
    html: requireInsidePath(path.resolve(root, proof.html), path.resolve(root, "artifacts", "operations", `${date}-render`), "渲染HTML"),
    renderPng: requireInsidePath(path.resolve(root, proof.renderPng), path.resolve(root, "artifacts", "operations", `${date}-render`), "渲染PNG")
  };
  const [candidateBuffer, htmlBuffer, renderPngBuffer, publicPngBuffer] = await Promise.all([
    readFile(files.candidate), readFile(files.html), readFile(files.renderPng), readFile(files.publicPng)
  ]);
  const brief = JSON.parse(candidateBuffer.toString("utf8"));
  if (brief.date !== date || brief.issue !== proof.issue || (state?.channels?.[channel]?.issue != null && state.channels[channel].issue !== brief.issue)) throw operationError('STATE_CONFLICT', '正文日期/期号与证明或状态冲突');
  validatePng3840(renderPngBuffer, "渲染PNG");
  validatePng3840(publicPngBuffer, "公开PNG");
  if (sha256(candidateBuffer) !== proof.candidateSha256 || sha256(htmlBuffer) !== proof.htmlSha256) throw operationError('PROOF_CHANGED', `${channel}候选或HTML在就绪后被修改`);
  if (sha256(renderPngBuffer) !== proof.pngSha256 || sha256(publicPngBuffer) !== proof.pngSha256) throw operationError('PROOF_CHANGED', `${channel}PNG在就绪后被修改`);
  return proof;
}

export function requireExactPath(value, expected, label) {
  const resolved = path.resolve(requiredText(value, label));
  if (resolved !== path.resolve(expected)) throw new Error(`${label}必须为 ${expected}`);
  return resolved;
}

export function requireInsidePath(value, directory, label) {
  const resolved = path.resolve(requiredText(value, label));
  const relative = path.relative(path.resolve(directory), resolved);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error(`${label}必须位于 ${directory} 内`);
  return resolved;
}
