import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertGameArchiveConsistency, assertManifestEdition } from "./archive-consistency.mjs";
import { validateGame } from "./game-lib.mjs";
import { writeFileAtomic } from "./lib/fs-atomic.mjs";

// 发布用事务保存的索引计算目标字节，由事务自己执行租约复查和替换。
export async function embeddedArchiveBytes(root, manifest) {
  const briefs = {};
  for (const edition of manifest.editions) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(edition.date) || edition.file !== `data/${edition.date}.json`) {
      throw new Error(`游戏日报索引路径无效：${edition.file}`);
    }
    if (Object.hasOwn(briefs, edition.date)) throw new Error(`游戏日报索引日期重复：${edition.date}`);
    const brief = JSON.parse(await readFile(path.join(root, edition.file), "utf8"));
    validateGame(brief, { expectedDate: edition.date });
    assertManifestEdition(edition, brief, "游戏日报");
    briefs[edition.date] = brief;
  }
  const archive = Object.values(briefs);
  for (const brief of archive) assertGameArchiveConsistency(brief, archive);
  return Buffer.from(`globalThis.__GAME_BRIEF_ARCHIVE__ = ${JSON.stringify({ manifest, briefs })};\n`);
}

export async function buildEmbedded(root) {
  const manifest = JSON.parse(await readFile(path.join(root, "data/index.json"), "utf8"));
  await writeFileAtomic(path.join(root, "data/embedded.js"), await embeddedArchiveBytes(root, manifest));
  return manifest.editions.length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`已构建 ${await buildEmbedded(process.cwd())} 期离线日报数据。`);
}
