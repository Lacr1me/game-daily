// 同步 HEAD 中的公开前端。默认仅列出文件，明确传入 --push 时才访问镜像。
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const root = process.cwd();
const { values } = parseArgs({ options: {
  "dry-run": { type: "boolean" },
  push: { type: "boolean" },
  mirror: { type: "string" }
} });
if (values["dry-run"] && values.push) throw new Error("--dry-run 与 --push 不能同时使用");
const remote = "https://github.com/Lacr1me/springhues-site.git";
const branch = "site";
const proxy = process.env.SYNC_PROXY || "";
const git = (cwd, list) => execFileSync("git", [...(proxy ? ["-c", `http.proxy=${proxy}`] : []), ...list], { cwd, stdio: "pipe", encoding: "utf8" });

const KEEP_SCRIPTS = new Set([
  "build-embedded.mjs", "build-hero-assets.mjs", "build-site.mjs", "public-media.mjs", "check-shard-style.mjs",
  "serve.mjs", "test-home.mjs", "verify-build.mjs", "archive-consistency.mjs",
  "color-family.mjs", "game-lib.mjs", "minsheng-lib.mjs", "source-registry.mjs",
  "android-download.mjs", "test-android-updates.mjs", "test-software-updates.mjs"
]);
const PRIVATE = [
  "admin", "supabase", "artifacts", "docs", "design-records", "daily-brief-template-package", "offline-homepage-editor",
  ".github", ".codex", ".mirror", "mirror", "data/.pending", "AGENTS.md", "config/daily-execution-policy.json",
  "每日民生日报参考图.png", "民生日报-2026-08-23.html", "民生日报-2026-08-23.png"
];

// 预览与推送共用同一份 Git 快照。风格文档和镜像说明也只取已提交的版本。
const revision = git(root, ["rev-parse", "--verify", "HEAD"]).trim();
const tracked = new Set(git(root, ["ls-tree", "-r", "-z", "--name-only", revision]).split("\0").filter(Boolean));
const manifest = new Map();
for (const file of tracked) {
  if (PRIVATE.some(name => file === name || file.startsWith(name + "/"))) continue;
  if (file.startsWith("scripts/") && !KEEP_SCRIPTS.has(file.slice("scripts/".length))) continue;
  manifest.set(file, file);
}
for (const name of ["docs/shard-style.md", "docs/shard-style-prompt.txt"]) manifest.set(name, name);
for (const name of ["LICENSE", "NOTICE.md", "README.md"]) manifest.set(name, "mirror/" + name);
for (const source of manifest.values()) {
  if (!tracked.has(source)) throw new Error(`缺少镜像源文件 ${source}`);
}

if (!values.push) {
  console.log(`预览 ${revision} → ${remote} (${branch})，共 ${manifest.size} 个文件，未推送。`);
  console.log([...manifest.keys()].sort().join("\n"));
} else {
  await pushSnapshot();
}

async function pushSnapshot() {
  const temp = await mkdtemp(path.join(os.tmpdir(), "springhues-mirror-"));
  try {
    const source = path.join(temp, "source");
    const stage = path.join(temp, "stage");
    await mkdir(source);
    execFileSync("git", ["archive", "--format=tar", "-o", path.join(temp, "head.tar"), revision], { cwd: root });
    execFileSync("tar", ["-xf", "head.tar", "-C", "source"], { cwd: temp });

    // 只借用本地对象缓存。空工作树在本次临时目录内，绝不重置已有镜像。
    const cache = path.resolve(values.mirror || ".mirror/springhues-site");
    git(temp, ["clone", "--no-checkout", "--depth", "1", "--branch", branch, "--reference-if-able", cache, remote, stage]);
    for (const [target, file] of manifest) await cp(path.join(source, file), path.join(stage, target));
    git(stage, ["add", "-A"]);
    const files = git(stage, ["ls-files", "-z"]).split("\0").filter(Boolean);
    if (files.length !== manifest.size || files.some(name => !manifest.has(name))) {
      throw new Error("镜像暂存文件与预览清单不符，已停止推送。");
    }
    if (!git(stage, ["status", "--porcelain"]).trim()) {
      console.log("镜像已是最新，无需推送。");
      return;
    }
    const name = git(root, ["config", "user.name"]).trim();
    const email = git(root, ["config", "user.email"]).trim();
    git(stage, ["-c", `user.name=${name}`, "-c", `user.email=${email}`, "commit", "-m", `Sync frontend mirror from game-daily ${revision.slice(0, 10)}`]);
    git(stage, ["push", "origin", `HEAD:refs/heads/${branch}`]);
    console.log(`镜像已更新：${branch}`);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
