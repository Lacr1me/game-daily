import { copyFile, lstat, mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";

const archiveDirs = ["data", "data/minsheng", "downloads/game", "downloads/minsheng", "game-brief-assets"];

// 只扫描已选入构建的页面和运行时代码。旧 embedded.js、草稿、源码和历史目录不能授予配图发布资格。
async function collectPageImages(dir, collect, top = true) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (top && ["data", "downloads", "game-brief-assets", "admin"].includes(entry.name)) continue;
      await collectPageImages(file, collect, false);
    } else if (entry.isFile() && /\.(?:html|css|js|json|svg)$/i.test(entry.name)) {
      collect(await readFile(file, "utf8"));
    }
  }
}

async function publishedFiles(root, pages) {
  const files = new Set(["data/embedded.js", "data/resources.json", "data/scene-stats.json"]);
  const collect = text => {
    for (const match of text.matchAll(/game-brief-assets\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:jpe?g|png|webp|avif|gif|svg)(?![A-Za-z0-9._/-])/gi)) {
      files.add(match[0]);
    }
  };
  for (const [channel, dir] of [["game", "data"], ["minsheng", "data/minsheng"]]) {
    const index = dir + "/index.json";
    files.add(index);
    const manifest = JSON.parse(await readFile(path.join(root, index), "utf8"));
    for (const { date, file } of manifest.editions) {
      if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || file !== dir + "/" + date + ".json") {
        throw new Error("归档路径与日期不符：" + index + " / " + date);
      }
      files.add(file);
      files.add("downloads/" + channel + "/" + date + ".png");
      if (channel === "game") collect(JSON.stringify(JSON.parse(await readFile(path.join(root, file), "utf8"))));
    }
  }
  await collectPageImages(pages, collect);
  return files;
}

export async function copyPublishedMedia(root, output) {
  const files = await publishedFiles(root, output);
  for (const dir of archiveDirs) await mkdir(path.join(output, dir), { recursive: true });
  for (const file of files) {
    const source = path.join(root, file);
    if (!(await lstat(source)).isFile()) throw new Error("归档资源必须是普通文件：" + file);
    await copyFile(source, path.join(output, file));
  }
}

export async function verifyPublishedMedia(output) {
  const expected = await publishedFiles(output, output);
  for (const dir of archiveDirs) {
    for (const item of await readdir(path.join(output, dir), { withFileTypes: true })) {
      const file = dir + "/" + item.name;
      if (file === "data/minsheng" && item.isDirectory()) continue;
      if (!item.isFile() || !expected.delete(file)) throw new Error("构建产物包含未收录的归档文件：" + file);
    }
  }
  if (expected.size) throw new Error("构建产物缺少归档文件：" + [...expected].join(", "));
}
