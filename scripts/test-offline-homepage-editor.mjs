import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const editorRoot = path.join(root, "offline-homepage-editor");
const html = await readFile(path.join(editorRoot, "index.html"), "utf8");
const css = await readFile(path.join(editorRoot, "editor.css"), "utf8");
const script = await readFile(path.join(editorRoot, "editor.js"), "utf8");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

for (const file of ["index.html", "editor.css", "editor.js", "README.md"]) {
  await access(path.join(editorRoot, file));
}
await access(path.join(root, "brand-assets", "springhues-logo.png"));

assert((html.match(/data-editor-element/g) || []).length >= 10, "离线首页必须提供至少十个可独立编辑模块");
assert(!/https?:\/\//i.test(html), "离线首页不得依赖网络资源");
assert(html.includes('id="geometryFields"') && html.includes('id="appearanceFields"'), "编辑器必须提供位置、大小和颜色面板");
assert(css.includes('.resize-handle[data-direction="nw"]') && css.includes('.resize-handle[data-direction="se"]'), "编辑器必须支持八方向缩放控制点");
for (const feature of ["pointerdown", "localStorage", "captureState", "exportState", "importState", "undo", "redo", "preview-mode"]) {
  assert(script.includes(feature), `离线编辑器缺少 ${feature} 功能`);
}
assert(!script.includes("innerHTML"), "离线编辑器不得通过 innerHTML 生成服务端或导入内容");
assert(script.includes("url\\s*\\("), "导入布局必须过滤外部 URL 样式");

console.log("首页离线编辑器静态检查通过。");

if (process.argv.includes("--browser")) {
  const { loadPlaywright } = await import("./collect-steam-discovery.mjs");
  const browser = await (await loadPlaywright()).chromium.launch({ channel: "msedge" });
  try {
    const page = await browser.newPage({ offline: true });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(pathToFileURL(path.join(editorRoot, "index.html")).href);
    const title = page.locator('[data-key="hero-title"]');
    const position = () => title.evaluate(el => el.offsetLeft);
    const edit = async x => {
      await title.focus();
      await page.fill("#fieldX", String(x));
      await page.press("#fieldX", "Tab");
    };
    await edit(46);
    await page.reload();
    assert(await position() === 46, "重新打开应恢复上次布局");
    const download = page.waitForEvent("download");
    await page.click("#exportButton");
    const saved = await readFile(await (await download).path());
    const restore = async buffer => {
      await page.locator("#editorToast").evaluate(node => { node.textContent = ""; });
      await page.setInputFiles("#importFile", { name: "layout.json", mimeType: "application/json", buffer });
      await page.waitForFunction(() => document.querySelector("#editorToast").textContent);
    };
    await edit(90);
    await restore(saved);
    assert(await position() === 46, "导入后应恢复导出时的位置");
    await page.click("#undoButton");
    assert(await position() === 90, "导入后应能撤销");
    const bad = JSON.parse(saved);
    bad.elements["hero-title"].left = 5;
    bad.elements["game-card"].width = "invalid";
    await restore(Buffer.from(JSON.stringify(bad)));
    assert(await position() === 90, "无效文件不得局部覆盖当前布局");
    await page.reload();
    assert(await position() === 90, "无效文件不得破坏已保存布局");
    assert(!errors.length, errors.join("\n"));
    console.log("离线浏览器验证通过，覆盖保存、重开、导入导出、撤销与无效布局保护。");
  } finally {
    await browser.close();
  }
}
