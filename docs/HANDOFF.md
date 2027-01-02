# Springhues 网站交接手册

本文说明如何维护作品、发布软件、预览网站和排查部署问题。初版写于 2026-10-17，对应提交 `2e8d6b8` 之后的状态。文中的历史发布记录仅适用于当次版本。

先读 [AGENTS.md](../AGENTS.md)。日报运行与验证以[运行手册](daily-runbook.md)为准，视觉改动另读 [SHARD 规范](shard-style.md)。作品、下载和工作区状态请从当前清单、脚本和 Git 记录核对。

---

## 1. 一分钟总览

- **springhues.com** 是 Lacr1me 的个人作品站，展示软件工具、游戏资源、网页设计和每日简报。两个日报频道分别在北京时间 11:00 后发布通过核验的期次。
- 主站使用 HTML、CSS、原生 JavaScript ES 模块和 JSON，无需安装 npm 依赖。留言与管理功能使用 Supabase。
- 推送到 `main` 会触发 [Pages 工作流](../.github/workflows/pages.yml)。测试、构建、部署和线上核验分别确认。
- 风格：SHARD（碎片）。克莱因蓝为主、冷白为辅、勃艮第红只当「刃」，所有容器是切角多边形，不用圆角矩形。详见 `docs/shard-style.md`。
- 作者在中国，**用户主要在国内**。这影响下载分发（见第 10 节）。
- 作者的额度有限，已经把后续维护交给你。能用最少的步骤把事做对，比做得花哨更重要。

### 仓库与线上资源清单

| 名称 | 地址 | 用途 |
|---|---|---|
| 网站源码仓库 | https://github.com/Lacr1me/game-daily （默认分支 `main`） | 本仓库；Pages 发布源；日报自动化也会往这里推送 |
| 软件发布仓库 | https://github.com/Lacr1me/springhues-releases | 「软件工具」分类的安装包，只用 GitHub Releases |
| 游戏资源发布仓库 | https://github.com/Lacr1me/springhues-games | 「游戏资源」分类（Mod、整合包、小游戏），只用 Releases |
| 站内网页作品 | [works/](../works/) | 作品与站点一起构建，入口由 [site/works.json](../site/works.json) 登记 |
| 线上站点 | https://springhues.com/ | 首页、`game/`、`minsheng/`、`messages/`、`privacy/` |

- 需要操作 GitHub 时先确认当前账号和目标仓库。不要把令牌、`.env`、密钥提交进仓库或在回复里回显。
- 本机仓库根目录：`f:\Codex-App\日报设计`。

### 作品与版本

用下面的 PowerShell 命令查看当前工作区的作品、分类、版本与入口。这里读取的是本地配置，线上结果见第 6 节。

```powershell
$catalog = Get-Content -Raw -LiteralPath site/works.json | ConvertFrom-Json
$catalog.works | Select-Object slug, category, version, @{Name='links'; Expression={ $_.links.href -join ' ' }}
```

| 分类 | 维护位置 |
|---|---|
| 软件工具 | 简单下载 [Windows](../updates/simple-download-windows/latest.json) 与 [Android](../updates/simple-download-android/latest.json) 的版本和 Release 地址应与作品清单一致。两个平台共用 `works/simple-download/` 原理页 |
| 游戏资源 | N1ten 等模组的下载地址指向 `springhues-games` 的指定 Release |
| 网页设计 | `works/` 含 AI 桌面入门、互动解剖室和场景作品等。独立作品的生成方式见第 3 节 |
| 每日简报 | `daily-game` 和 `daily-minsheng` 指向 `game/` 和 `minsheng/`，各自读取归档索引 |

简单下载的产品工程位于 `F:\Codex-App\简单下载\`，N1ten 的历史产物位于 `F:\Codex-App\MC mods\releases\n1ten\`。发布前核对用户指定的包和版本。

---

## 2. 目录地图

```
index.html               首页结构 + 内联首帧脚本（主题 / 开场 / 站内到达）
site/
  works.json             作品与分类清单，含详情、版本与链接
  boot.js                子页面外壳的门控入口（决定是否启用线上外壳）
  css/                   tokens.css（色板）、shard-theme.css（跨页面共享样式）、各区块样式、pages-*.css（子页面）
  js/
    main.js              首页启动、路由和模块加载
    core/                有状态的单例模块：tier、ticker、scroll、wipe、focus、store、tween、flip、url、category……
    data/                works.js（清单校验）、archive.js（读日报索引）、editions.js（按北京时间 11:00 筛选期次）
    hero/                首屏 WebGL 与降级
    loader/              开场动画
    wall/                作品墙、筛选、详情、视差、倾斜
    carriers/            载体（phone / window / page / shard / browser）
    ui/                  导航、菜单、命令面板、光标、主题、彩蛋
    shell/               子页面外壳（页首 / 菜单 / 页脚 / 主题切换）
    scene/               切片小店。main.js 处理交互，three-scene.js 绘制街景，stats.js 读取公开计数、作品与日报索引
vendor/                  本地托管的 Lenis 与 Three.js
works/                   站内作品源码与生成的入口页
updates/                 Windows 与 Android 更新清单
offline-homepage-editor/ 本地排版工具（若有，不进入站点构建）
assets/hero/web/         首屏主视觉的网页尺寸衍生图（jpg / webp）
assets/fonts/            Anton 字体（OFL）
game/  minsheng/         日报频道页（线上页同时是导出 PNG 的渲染源，见第 9 节）
messages/  privacy/      留言簿、隐私说明
admin/messages/          网站管理后台，共用 SHARD 外壳，无公开入口，不进公开镜像
data/                    日报正文与索引（由发布脚本维护，不要手改）
downloads/               公开 PNG（日报导出图）
scripts/                 测试 / 构建 / 校验 / 发布脚本
  lib/                   共享时间、原子写入、浏览器运行时、更新清单校验与日报状态模块
docs/                    本文、shard-style.md、personal-site.md、daily-runbook.md ……
design-records/          本次改版的三份总结报告（历史记录，不部署）
dist/                    构建产物，被 git 忽略，禁止手改
```

仅调整作品展示时，保持日报数据、发布脚本、后台和部署配置原样。涉及日报导出时先看第 9 节。

---

## 3. 我想做某件事 → 怎么做

| 想做的事 | 做法 |
|---|---|
| 新增 / 修改一个作品 | 在 `site/works.json` 的 `works` 中登记，站内作品同时检查 `works/` 中的入口和资源 |
| 发布软件新版本 | 按第 5 节上传 Release，更新作品链接和对应客户端的更新清单 |
| 新增一个分类 | 在 `categories` 里加一项（`id` 用小写字母加连字符，设 `carrier` / `accent` / `parallax` / `order`）；筛选标签始终显示，没有作品时计数为 `00` 并显示空栏位提示 |
| 给卡片配图 | 目前**故意没有放图**（作者要等做出风格化的图再放）。接入方法见第 4 节末尾 |
| 做新的卡片外形（载体） | 在 `site/js/carriers/` 新增模块，在 `carriers/index.js` 注册，作品用 `"carrier": "名字"`；参考 `phone.js` / `shard.js`。详见 `docs/shard-style.md` 第 10 节 |
| 改首页 / 关于区文案 | 直接改 `index.html` 对应段落（作品区导语、关于三段、页脚） |
| 新建页面并套用风格 | 把 `docs/shard-style-prompt.txt` 整段给 AI；模板在 `docs/shard-style.md` 第 9 节；做完跑 `node scripts/check-shard-style.mjs` |
| 加国内镜像下载链接 | 在作品 `links` 里加一条，见第 10 节 |
| 提交并上线 | 第 6 节 |
| 排查「线上不对」 | 第 6 节「验证线上」与第 12 节「常见坑」 |

**站内作品的构建方式**取决于对应目录是否含 `build.mjs`。例如修改 Agent 解剖室后，按[作品说明](../works/agent-anatomy/README.md)运行 `node works/agent-anatomy/build.mjs` 生成 `index.html`。主站的 `copyWorks` 只复制这类目录中已有的 `index.html`、`prompt.txt` 和 `THIRD-PARTY-NOTICES.txt`，不会代跑作品构建。无构建脚本的目录按过滤规则复制页面和资源。详见 [build-site.mjs](../scripts/build-site.mjs) 与 [verify-build.mjs](../scripts/verify-build.mjs)。

---

## 4. `site/works.json` 速查

结构：`{ "schemaVersion": 1, "categories": [...], "works": [...] }`。校验在 `site/js/data/works.js`，**超限的内容会被截断，非法的条目会被丢弃并在控制台警告**。

当前分类（顺序即筛选栏顺序，另有代码提供的「全部资源」）：

| id | 名称 | 默认载体 |
|---|---|---|
| `software` | 软件工具 | window |
| `game` | 游戏资源 | shard |
| `web` | 网页设计 | browser |
| `daily` | 每日简报 | page |

作品字段：

| 字段 | 要求 |
|---|---|
| `slug` | 必填，小写字母数字加连字符，≤64，**全表唯一，发布后不要改**（深链 `#work=<slug>` 依赖它） |
| `category` | 必填，必须是已登记分类 id |
| `name` | 必填，≤60 字 |
| `intro` | 必填，**≤120 字**（卡片和详情头部的一句话简介，超出被截断） |
| `details` | 可选，数组，≤14 段；每段 `{ "h": 小标题(≤28，可空), "p": 正文(≤600) }`，在详情面板里分段展示。长介绍放这里 |
| `tags` | 可选，≤8 个，每个 ≤16 字 |
| `platform` | 可选，≤16 字（如 `Windows`、`Android`、`Forge 1.20.1`） |
| `version` / `updatedAt` | 版本号字符串 / `YYYY-MM-DD` 真实日期 |
| `isNew` | `true` 时卡片出现红色 NEW 角标（红色只当「刃」，别滥用） |
| `carrier` | 可选，`phone` / `window` / `page` / `shard` / `browser`；缺省取分类默认。**同一分类里不同作品可以用不同载体**（软件工具里安卓用 phone、Windows 用 window） |
| `links` | ≤6 条，每条 `{ "kind": "download"|"visit"|"source"|"channel", "label": ≤24 字, "href": ... }`。**href 只允许** `#`、站内相对路径、`https://…`；`javascript:`、`data:`、`http:`、含账号密码的地址、指向 `admin` 的地址一律被拒。`links` 为空时详情页显示「下载即将开放」 |
| `cover` / `shots` | 见下 |
| `layout.size` | `s` / `m` / `l`，决定卡片大小；不写则按 slug 稳定随机 |
| `source` | 仅日报卡使用：`{type:"daily-archive", manifest, base, fallbackTitle}`，**manifest 与 base 必须成对**（`data/index.json`+`game/` 或 `data/minsheng/index.json`+`minsheng/`），不要改 |
| `prompt` | 可选，提示词文本文件路径，只允许 `works/<slug>/<文件名>.txt`。详情面板会出现「复制提示词」按钮，正文不展示 |
| `model` | 可选，≤40 字，制作时使用的模型名，显示在详情面板的「模型」一栏 |

接入真实配图的步骤（作者以后有了风格化图再做）：
1. 图片放进 `assets/works/`，文件名只用 ASCII（`[A-Za-z0-9._/-]`），单张 <1MB。
2. 在 `scripts/build-site.mjs` 的资源复制列表里加入 `"assets/works"`，并确认该目录存在。
3. 作品里写 `"cover": {"kind":"image","src":"assets/works/xxx.png","alt":"…(≤80字)","width":整数,"height":整数}`，`shots` 里可加 `{"label":…,"ratio":"16/9","src":…}`。
4. phone / window 载体已支持显示 `cover` 图（`site/css/carriers.css` 末尾的 `has-shot` 规则）；其它载体暂不显示封面图，需要时自己加。
5. 跑测试；`scripts/test-home.mjs` 会检查图片文件是否真实存在、是否位于 `assets/works/`。

---

## 5. 发布软件（Release 流程，已实测）

安装包原件放在对应仓库的 GitHub Releases，不提交到网站源码仓库。Android 官网副本由站点构建生成，详见第 10 节。

约定：
- Windows tag 使用 `simple-download-windows-v<版本>-<releaseId>`，Android 使用 `simple-download-android-v<版本>`，模组使用 `<名>-v<版本>`。
- 附件文件名**只能用 ASCII**（GitHub 会破坏中文文件名）：`<App>-<版本>-<平台>.<扩展名>`，例如 `SimpleDownload-0.2.0-Windows-Setup.exe`、`SimpleDownload-2.3.4-Android.apk`、`N1ten-1.5.2-Forge-1.20.1.jar`。
- 每个安装包旁边附一个同名 `.sha256` 文件，内容 `<小写哈希>  <文件名>`。
- 软件工具发布至 `springhues-releases`，游戏资源发布至 `springhues-games`。站内网页作品直接按第 3 节维护。
- 下载直链：`https://github.com/Lacr1me/<仓库>/releases/download/<tag>/<附件文件名>`；发布页：`.../releases/tag/<tag>`。**用带 tag 的直链**，不要用 `latest`（一个仓库里有多个软件，`latest` 只指最近一个 Release）。

命令模板（PowerShell，替换尖括号内容）：

```powershell
$repo  = 'Lacr1me/springhues-releases'          # 或 springhues-games
$tag   = 'simple-download-windows-v0.3.0-<实际 releaseId>'
$asset = 'SimpleDownload-0.3.0-Windows-Setup.exe'
$src   = 'F:\Codex-App\简单下载\desktop\artifacts\installer\简单下载.exe'

$stage = (New-Item -ItemType Directory -Path (Join-Path $env:TEMP ("springhues-release-" + [guid]::NewGuid()))).FullName
Copy-Item -LiteralPath $src "$stage\$asset" -Force
$h = (Get-FileHash "$stage\$asset" -Algorithm SHA256).Hash.ToLower()
Set-Content "$stage\$asset.sha256" "$h  $asset" -Encoding ASCII
Set-Content "$stage\notes.md" "<标题与版本说明>`n`n- 文件：$asset`n- SHA-256：$h`n`n主页：https://springhues.com/" -Encoding UTF8

gh release create $tag "$stage\$asset" "$stage\$asset.sha256" --repo $repo --title "<标题>" --notes-file "$stage\notes.md"

# 核对：GitHub 算出的 digest 必须等于本地 $h
gh release view $tag --repo $repo --json isDraft,assets
Invoke-WebRequest -Uri "https://github.com/$repo/releases/download/$tag/$asset" -Method Head -UseBasicParsing | Select-Object StatusCode
# 完成核验后只清理本次创建的临时目录，保留用于回退的原件。
```

然后同步 `site/works.json` 中的 `version`、`updatedAt`、下载和发布页链接。简单下载还需更新对应的 `updates/<slug>/latest.json`，Android 与 Windows 分别见第 10、11 节。

注意：
- 262 MB 的 exe 上传约半分钟；超过 2 GB 的单文件 GitHub 不接受。
- 如果工具在长命令后吞掉输出，用单独的命令再查一次 `gh release list --repo <repo>` 确认结果。
- 发布软件只传作者明确指定的文件。不要主动上传别的东西。

---

## 6. 提交、测试、上线

**日报自动化也会往 `main` 推送**（提交信息形如 `Publish verified game 55 and minsheng 57 for …`），所以每次提交前后都要对齐远端。

每次以 `git status --short` 和 `git diff --cached --stat` 为准，保护未提交修改与未跟踪文件。仅暂存本次已授权文件，避免 `git add .` 与 `git add -A`。

### 步骤

```powershell
Set-Location -LiteralPath 'F:\Codex-App\日报设计'
git status --short                       # 先看清楚，只挑自己改的文件
git fetch origin
git log --oneline HEAD..origin/main      # 远端有新提交（日报发布）就要先对齐
```

1. 本地按[验证映射](daily-runbook.md#验证映射)选择相关检查。以下是 Pages 工作流在构建前执行的命令，完整复现请使用隔离工作树。
   ```powershell
   node scripts/build-embedded.mjs
   node scripts/test-all.mjs           # 聚合 Node 测试，含首页、日报、留言、后台和更新清单校验
   # 以下是额外的全范围样式检查，按改动范围选择
   node scripts/check-shard-style.mjs
   ```
   局部样式按实际改动的 HTML/CSS 路径检查。导出依赖改动按[日报页特别约束](shard-style.md#11-日报页特别约束摘要)选择频道和比对方法。
2. 构建与校验（`build-site.mjs` 会先清空并重建 `dist/`）：
   ```powershell
   node scripts/build-site.mjs
   node scripts/verify-build.mjs
   ```
   `build-site.mjs` 递归清空并重建其根目录下的 `dist/`。遇已有产物或日报制作中的共享工作树，在包含当前待验改动的新鲜隔离工作树构建，再在同一处运行 verify-build。
   产物校验会按 `THIRD-PARTY-NOTICES.txt` 核对 Lenis 和 Three.js 的实际 SHA-256。旧工作树若保留 CRLF，用 `git ls-files --eol vendor` 核对换行，并从当前提交新建隔离工作树重建。更新依赖时同时核对版本、许可和文件校验值。
3. 只暂存自己的文件并提交（提交信息用英文祈使句，和历史一致）：
   ```powershell
   git add site/works.json index.html          # 示例：写具体文件名
   git diff --cached --stat                    # 复核
   git diff --cached --check
   git commit -m "Add <what> to works"
   ```
4. 对齐远端（如有新提交）：
   ```powershell
   git rebase --autostash origin/main          # 工作区有无关未提交改动时用 --autostash
   ```
   有冲突就停下，不要强推，不要丢弃别人的改动。
5. 网站改动仅在用户明确授权后推送 `main`。推送会触发部署，后续按第 6、7 步核验。
   ```powershell
   git push origin main
   # 若连接失败，按第 15 节核对网络与当前代理。
   ```
6. 看部署结果：
   ```powershell
   gh run list --limit 3                       # status / conclusion
   gh run view <id> --log-failed               # 失败时看原因
   ```
7. 验证线上（不要只看 Actions 变绿）：
   ```powershell
   $ProgressPreference='SilentlyContinue'
   (Invoke-WebRequest "https://springhues.com/?t=$(Get-Random)" -UseBasicParsing).StatusCode
   (Invoke-WebRequest "https://springhues.com/site/works.json?t=$(Get-Random)" -UseBasicParsing).Content | Select-String '你刚改的内容'
   ```
   GitHub Pages 有约 10 分钟的缓存，浏览器强制刷新用 Ctrl+F5。

### 回滚

```powershell
git revert <有问题的提交>      # 生成一个反向提交
git push origin main
```
不要 `git reset --hard`、不要强推 `main`。

### 流水线细节

- `pages.yml` 依次执行 checkout、配置 Node 22、`build-embedded.mjs`、`test-all.mjs`、`build-site.mjs`、`verify-build.mjs`、部署 Pages 和同步网站变更日志。同步日志需要仓库密钥 `ADMIN_LOG_SYNC_SECRET`，该步骤设置了 `continue-on-error`。
- 任一测试失败，**不会部署**，线上保持上一版。
- 构建按 [build-site.mjs](../scripts/build-site.mjs) 指定的文件、目录和作品过滤规则复制。新增站点资源时同时核对 [verify-build.mjs](../scripts/verify-build.mjs)。
- 站内链接支持两个日报入口及 `works/` 等相对路径，外链使用 HTTPS，详见第 4 节。首屏原图不进入 `dist/`。

### 缓存版本戳

- 首页和共享外壳资源的版本戳与 `scripts/check-shard-style.mjs` 的 `SHARD_VERSION` 配套，更新时核对子页面引用与测试。
- `build-site.mjs` 在产物的 `site/` 目录中，为匹配的相对 JS 模块导入追加版本戳。来源为提交 SHA 的前 8 位，本地未设置 `GITHUB_SHA` 时使用时间戳。动态拼接的路径需单独核对。
- `works.json` 是数据文件。排查缓存时同时检查线上清单、目标提交和浏览器实际请求。

### 公开前端镜像

- 仓库：https://github.com/Lacr1me/springhues-site ，分支 `site`。MIT 只覆盖前端代码，内容与作品保留权利（见仓库里的 `NOTICE.md`）。
- `node scripts/sync-public-mirror.mjs` 默认预览当前 `HEAD` 的公开文件清单，等同于显式传入 `--dry-run`。预览不联网、不访问本地镜像，也不包括未提交的改动。
- 获得同步授权后使用 `node scripts/sync-public-mirror.mjs --push`。脚本在临时克隆中准备同一清单，核对暂存文件后向 `site` 分支推送。可用 `--mirror <路径>` 指定已有的本地镜像作为 Git 对象缓存，默认路径为 `.mirror/springhues-site`。不会更新或清空本地镜像。
- 只同步前端、内容与构建所需脚本。后台 `admin/`、`supabase/`、`offline-homepage-editor/`、自动化与日报生产脚本、内部文档、`config/daily-execution-policy.json` 都不会进入镜像。
- 线上部署仍由本仓库负责，镜像仓库不参与部署。

---

## 7. 本地预览与验证

```powershell
Set-Location -LiteralPath 'F:\Codex-App\日报设计'
node scripts/serve.mjs      # 默认 http://127.0.0.1:4173/，直接读取当前目录
```

- 看首页：开场动画同一会话只播一次；想每次跳过，在控制台执行 `sessionStorage.setItem('springhues.home.introSeen','1')`。
- 深链：`/#cat=software`、`/#work=simple-download-windows`、`/#works`、`/#about`。
- 浏览器自动化：脚本里用 `scripts/lib/browser-runtime.mjs` 导出的 `loadPlaywright()`，启动 Edge（`channel: 'msedge'`），WebGL 用 `--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`。参考 `scripts/verify-home-redesign.mjs`。
- `scripts/verify-home-redesign.mjs` 从 `site/works.json` 读取作品、分类数量和载体。按实际改动选择 `--section=wall`、`--section=detail` 等分区，可用 `--out=<目录>` 指定截图位置。
- 如工作区有 `offline-homepage-editor/`，直接打开其中的 `index.html`。这是双频道门户的排版样稿，卡片使用示例期次。布局可保存在浏览器或导出 JSON，不会写回正式首页。可用 `node scripts/test-offline-homepage-editor.mjs --browser` 验证离线保存和导入。
- 动效只能在静态帧和逐帧采样层面验证，「丝滑」要真机人眼看。

---

## 8. 样式要点（完整规范见 `docs/shard-style.md`）

- 色板（源头 `site/css/tokens.css`）：克莱因蓝 `#0537B4`（约 60%）、冷白 `#F4F6FF`（约 30%）、勃艮第红 `#90072A`（≤10%，只当「刃」：NEW 角标、关键按钮、强调线、悬停描边）、夜间深蓝 `#0D1850`。颜色一律走变量，不要手写色值。
- 形状：容器用切角 / 斜切 `clip-path`（用工具类，不要写死），**禁止圆角矩形**。唯一允许圆的是状态点、头像等白名单元素。
- 红字不放蓝底，小字不放红底；正文对比度 ≥4.5:1；所有交互可用键盘，焦点可见。
- 动效：只用浏览器原生 WAAPI + `site/js/core/tween.js`；**不要再引入第三方动画库**；必须尊重 `prefers-reduced-motion`。
- 子页面外壳只在 `html.shard-live` 下生效，由 `site/boot.js` 门控。导出器冻结 `Date` 后仍会注入 `__SHARD_FORCE__`，并把 `tokens.css`、`shard-theme.css`、`pages-daily.css` 一并内联，所以日报导出图使用与线上一致的 SHARD 外观；字体以 data URI 内嵌，避免本地静态页的 CORS 拦截。
- 命名：组件类前缀 `sd-`；页面专属样式文件命名 `site/css/pages-<名字>.css`。

---

## 9. 日报系统：不可破坏的约束（摘要，完整见 `AGENTS.md`）

- 日报制作与发布按[运行手册](daily-runbook.md)推进。北京时间 11:00 前禁止发布。日常网站维护不要初始化日报运行、获取生产租约或手改归档。
- 日报 HTML 与 PNG 同源。导出器打开本地频道页 `game/?date=…`、`minsheng/?date=…` 并截图，`site/boot.js` 控制的 SHARD 外壳在导出时也会启用。调整两页脚本、结构和样式时需考虑导出的影响。
- 导出一致性见 [SHARD 风格规范第 11 节](shard-style.md#11-日报页特别约束摘要)。公开产物发布仍须核验对应渲染原件哈希。
- 保留 `?date=YYYY-MM-DD`（无效或未到发布时刻的日期回退到最新已发布期）、下载按钮指向当期 PNG、外链 `rel="noopener noreferrer"`、民生页桌面逐行对齐与移动端高度重置规则。
- 首页的日报卡读 `data/index.json` 与 `data/minsheng/index.json`，只显示已到发布时刻的最新期；`#gameLink` / `#civicLink` 必须留在 DOM 里（线上健康采集会读它们的 `href`）。
- 两个阅读页共用 [跨期检查](../site/js/data/daily-refresh.js)。按初次打开的期次是否为最新决定跟进更新。首页的最新链接本身就带日期。历史期和冻结时间的导出页保持选定日期。可运行 `node scripts/verify-home-redesign.mjs --section=pages --grep=日报跨期 --out=output/playwright/daily-refresh` 模拟延迟发布。
- 留言：公开页只展示审核通过的留言，纯文本渲染，配置未完成时安全禁用表单；`message-config.js` 只放公开地址和公开密钥。`admin/` 不得出现在任何公开导航里。
- 后台使用 `data-site-page="admin"` 和共享 SHARD 资源。专属样式 `pages-admin.css`、交互 `app.js` 和接口客户端 `client.js` 均放在 `admin/messages/`。更新时保留登录鉴权、纯文本渲染、内容安全策略、禁止索引和禁止缓存设置。使用模拟数据检查登录、审核、回复及日志界面。

### 后台登录与恢复

- 选择 **忘记密码** 后，请在 30 分钟内用原浏览器的同一用户配置打开最新邮件链接。新标签页和原页共用 IndexedDB 中的临时 PKCE 校验串。核实管理员权限后，15 分钟内设置新密码。恢复会话只存内存，刷新后需重新申请。当前未配置自定义 SMTP，[默认邮件服务](https://supabase.com/docs/guides/auth/auth-smtp)仅投递到项目团队成员邮箱，项目认证邮件合计每小时最多 2 封。申请成功不代表已送达。
- 默认仅当前标签页保留登录。仅在私人电脑勾选 **信任此设备 30 天**，浏览器会在 IndexedDB 保存加密刷新令牌和不可导出的密钥，刷新不延长信任期。取消信任保留当前标签页登录，退出登录撤销当前会话。改密成功后会请求[全局退出](https://supabase.com/docs/guides/auth/signout)。服务端确认后，所有刷新令牌失效，已签发的访问令牌仍可能有效至到期。
- 在正式域名登录后选择 **登录与安全 → 添加通行密钥**，按系统提示用 Windows Hello 验证 PIN、指纹或人脸，网站不接收这些信息。设备丢失时，移除对应[通行密钥](https://supabase.com/docs/guides/auth/passkeys)并退出所有设备。仅退出不会删除通行密钥。每次登录仍需服务端确认管理员权限。

托管配置通过 Supabase 管理 API 核对 `uri_allow_list=https://springhues.com/admin/messages/?recovery=1`、`passkey_enabled=true`、`webauthn_rp_id=springhues.com`、`webauthn_rp_display_name=Springhues`、`webauthn_rp_origins=https://springhues.com`。通行密钥仍为实验功能，CLI 3.8.0 的 `supabase config diff` 会漏掉相关项。用项目公开密钥请求 `GET /auth/v1/settings` 确认 `passkeys_enabled=true`，再用 `POST /auth/v1/passkeys/authentication/options` 确认返回挑战且 `options.rpId` 为 `springhues.com`。

离线回归运行 `node scripts/test-all.mjs`、`node scripts/test-admin-browser.mjs` 和 `node scripts/test-admin-access-browser.mjs`，不会发信。正式验收需管理员本人收信改密、重开浏览器验证自动登录及取消信任、退出后用 Windows Hello 登录并读取受保护日志。只记录结果，不留存密码、邮件链接或令牌。

---

## 10. Android 官网下载与其他镜像

Android 客户端从 [latest.json](../updates/simple-download-android/latest.json) 读取固定的 GitHub Release 下载地址。官网作品卡目前使用 `https://springhues.com/downloads/software/简单下载-<版本>.apk`，文件名在链接中按 URL 编码。两条路径对应同一份安装包。

- 同步 Android 作品的版本、下载链接与发布页。运行 `node scripts/test-android-updates.mjs` 检查清单契约。
- 当作品使用官网地址时，主站构建调用 [android-download.mjs](../scripts/android-download.mjs)，从清单指定的 Release 取包，核对大小和 SHA-256 后放入 `dist/downloads/software/`。`verify-build.mjs` 复核该副本。构建需要能访问对应 Release。
- Windows 作品使用 GitHub Release 的安装包与 ZIP 链接。若有已核验的其他下载源，可在作品的 `links` 中追加链接（最多 6 条）。

```json
{ "kind": "download", "label": "国内镜像下载", "href": "https://你的镜像地址/文件" }
```

镜像本身需要作者提供账号，AI 无法代办。可选方案（收益、代价都没有实测，下面是评估，不是事实）：

| 方案 | 优点 | 代价 / 风险 |
|---|---|---|
| Gitee（码云）Releases | 国内访问快，免费，操作类似 | 需要实名账号；附件大小限制**未核实**，262 MB 可能超限，上线前先查最新规则 |
| 国内对象存储 + CDN（阿里云 OSS / 腾讯云 COS / 七牛云等） | 速度稳定，适合以后做自动更新 | 要开通账号并充值；用自有域名需要 ICP 备案；密钥绝不能写进仓库 |
| 网盘分享链接 | 零成本、最快落地 | 手动维护，限速和失效不可控，不适合自动更新 |
| 第三方「GitHub 加速代理」 | 不用自己建 | **不推荐**：服务稳定性和安全不可控，文件可能被替换；必须依赖 `.sha256` 自行校验 |

建议顺序：先用 Gitee 或网盘做一份国内备用链接放进 `links`；等有自动更新需求再上对象存储。无论哪种，都要保留 GitHub 原始链接和 `.sha256`，方便用户校验。

---

## 11. 简单下载 Windows 网站更新清单

当前版本与分发标识见 [Windows 清单](../updates/simple-download-windows/latest.json)。以下 0.2.1 和 0.2.11 记录说明兼容性来源。

2026-10-18 用户授权首次发布 Windows 0.2.1 安装包、更新清单与网站入口（含 MCP 组件），分发标识为 `20261018T152358Z-ede0cc5e`。提交与附件上传仍需分别核对部署和线上下载。

2026-10-20 的 Windows **0.2.11** 发布沿用本节流程，新增下述已实测兼容映射；上段及下方 0.2.1 值保留为初次接入记录。GitHub 将本次中文安装包资产名规范化为 `-0.2.11.exe`，随后通过 API PATCH 中文 `name` 仍无法保留，中文 `label` 可以保留。因此本次本地安装包、ZIP 及 ZIP 内安装程序仍为 `简单下载-0.2.11` 对应后缀；远程安装资产使用 `SimpleDownload-0.2.11-Windows-Setup.exe`，ZIP 使用 `SimpleDownload-0.2.11.zip`，配中文 label。网站 `releaseAssets` 显式记录实际远程 `fileName`、中文 `displayName`、固定 URL、大小及摘要，下载按钮显示中文名称并链接真实 ASCII 地址，不能构造不存在的中文 URL。

已发布 0.2.1 客户端拒绝带版本中文 `fileName` 或新增清单字段，故正式 `latest.json` 仍保留原 15 字段与 `fileName=简单下载.exe`，指向对应 tag 的 `SimpleDownload-<version>-Windows-Setup.exe`。网站 `installer` 与 `legacyInstaller` 共用该安装资产，无需重复上传相同文件。生成清单使用产品脚本的 `-LegacyClientCompatibility`；网站测试要求两个角色的 URL、fileName、displayName、size、sha256 完全一致且同 releaseId，资产核验按实际远程文件去重，ZIP 单独核验。最终仍需真实旧／新客户端与匿名下载验证；文件映射通过不替代发布或部署成功。

本次实际 releaseId 为 `20261020T083459Z-4689b1da`，GitHub Release `418168496` 于 `2026-10-20T09:09:14Z` 公开；固定 tag 为 `simple-download-windows-v0.2.11-20261020T083459Z-4689b1da`。安装资产 `658746018` 为 201574269 字节，ZIP 资产 `658799148` 为 195397509 字节，两个资产 label 均为对应中文版本名，附有 `SHA256SUMS.txt`。这些 API 事实不替代匿名完整下载、网站部署或本机安装验收。

- 固定入口：`https://springhues.com/updates/simple-download-windows/latest.json`。只发布已验证的真实安装包清单，不放占位清单；客户端在缺少清单时显示“更新服务尚未上线”。
- 清单 schemaVersion=1，appId=`simple-download-windows`，channel=`stable`，platform=`windows`，architecture=`x64`。`version` 与本次实际安装包和 `site/works.json` 保持一致。
- 每次打包前生成独立 `releaseId` 和 UTC `releaseCreatedAtUtc`，随安装载荷保存 `release-info.json`。同版新分发也可更新，软件版本不加后缀；旧版本、旧分发不降级。
- tag 使用 `simple-download-windows-v<version>-<releaseId>`；附件仍用 ASCII `SimpleDownload-<version>-Windows-Setup.exe`。不同分发使用不同 tag，不覆盖旧附件，不使用共用仓库的 `latest`。
- `installerUrl` 指向本人 `Lacr1me/springhues-releases` 的固定 tag 附件；`fileName` 为 `简单下载.exe`；`size` 和 `sha256` 来自最终安装包。`releasePageUrl` 必须是相同 tag，`publishedAtUtc` 是实际公开时间，`notes` 为简短更新说明。
- 软件只在主动检查／下载时重新获取清单；下载固定单一快照并校验大小与 SHA-256。用户点击“安装更新”才安全暂停并写入恢复状态，退出后由现有安装器升级。

每次发布顺序：
1. 在简单下载项目中完成打包，运行 `desktop/tools/write-update-manifest.ps1 -InstallerPath <包> -ReleaseInfoPath <载荷身份> -OutputPath <release-plan.json> -PrepareOnly`，生成带真实字节数和校验值的未发布准备文件。该文件不部署。
2. 作为独立发布动作上传不可变 tag 附件与校验文件；确认匿名可下载、实际大小和 SHA-256 与本地一致，保留旧附件。
3. 使用真实 `-PublishedAtUtc` 生成正式清单，放到 `updates/simple-download-windows/latest.json`；同次更新 `site/works.json` 的 Windows version、updatedAt、下载链接与发布页，二者必须指向同一包。上传失败不得修改正式清单。
4. 运行 `node scripts/test-software-updates.mjs --require-manifest`，随后沿第 6 节完整验证、提交和部署；构建白名单包含 `updates`，禁止手改 dist。此测试自带小型隔离构建验证，不读写日报状态。
5. 部署后重新读取线上清单，核对匿名附件链、大小、校验值；只有两者均可用才记为网站更新链路已交付。

有活动日报 lease 时保留网站工作树与 dist，只在软件项目隔离目录准备 patch；不得获取或释放别人的租约、启动日报制作、修改日报正文或一并提交其他未提交内容。

---
## 12. 已知问题与待办（按紧急程度）

1. **归档保留窗口「每个频道只保留最近 7 期」——已实施（2026-10-17）**。
   - 规则：游戏日报、民生日报各自取索引里按日期倒序的前 7 个日期（不假设日期连续）。更早期次的索引条目、正文 JSON、公开 PNG（`downloads/<频道>/<日期>.png`）以及只被这些旧期次引用的 `game-brief-assets/` 配图一起移除；被保留期次、其它页面或 `data/.pending` 草稿引用的配图一律保留。旧内容只留在 git 历史里（需要时用 `git show <提交>:<路径>` 或 `git checkout <提交> -- <路径>` 取回），**没有重写历史**，GitHub 上显示的仓库体积不会因此变小，缩小的是发布出去的站点（Pages 上限 1 GB）。
   - 先预览并核对已获授权的目标频道，再使用同一显式频道执行。裁剪会在改写索引前复查所有选定频道的保留期正文与 PNG，缺失时停止。命令、保护范围和先后顺序以[运行手册](daily-runbook.md#归档保留窗口)为准。
   - 结果（2026-10-17 实施前后）：游戏日报索引 55 期 → 7 期（2026-10-10～2026-10-17；10-16 本就没有期次），民生日报 57 期 → 7 期（2026-10-11～2026-10-17）。`downloads/game` 55 张 473.9 MB → 7 张 64.6 MB；`downloads/minsheng` 57 张 111.5 MB → 7 张 16.0 MB；`game-brief-assets` 受跟踪文件 3426 个 418.4 MB → 483 个 91.3 MB；共 `git rm` 3139 个文件（约 834 MB）。本地 `dist/` 由 758.8 MB 降到 210.8 MB（本地构建会把未跟踪配图一并复制，CI 上更小）。
   - 2026-10-17 的未跟踪旧图记录：`game-brief-assets/` 里有 184 个未跟踪的旧日期图片（约 14.4 MB）不在 git 里，删了无法恢复，脚本一律不动，只在 dry-run 里提示数量。作者确认不再需要后可手动删除；同时 `offline-homepage-editor/`、`output/` 等其它未跟踪内容也未触碰。
   - 在目标频道发布事务完成、正式验证通过后及提交前按上述同一频道预览和执行。详情见 `docs/daily-runbook.md` 的“归档保留窗口”。事务外改索引会导致同日恢复报 `PUBLISH_CONFLICT`。
   - 连带改动：① 首页计数器的标签由「简报期数」改为「近期简报」（它统计两个索引当前的期数之和，归档只剩 7 期后不再是历史累计）；② `scripts/check-daily-backlog.mjs` 把早于频道最早在档期次的日期视为已按窗口移除，不再当作历史缺口；③ 原先直接读 `data/` 里 2026-08～09 旧期次的测试，改读固定夹具 `scripts/fixtures/archive-seed/`（真实期次的副本，另由 `scripts/state-evidence-fixtures.mjs` 的 `archiveSeedRoot` / `materializeArchiveSeed` 提供），以后清理不会再弄坏这些测试；`scripts/test-health-browser.mjs` 改为取各频道索引里最新两期。新增 `scripts/test-prune-archive.mjs`，已挂进 `test-daily-operations.mjs`，CI 会跑。
   - 注意：`test-site.mjs`、`verify-build.mjs` 对索引里每一期检查 PNG 是有效 PNG，所以**仍然不能只删图或只改索引**；一律用上面的脚本。`data/embedded.js` 仍由 `build-embedded.mjs` 生成，禁止手改。
2. 首页浏览器检查依赖当前作品数据，验证入口见第 7 节。
3. Android 官网副本见第 10 节，Windows 清单见第 11 节。下面的网络选型记录仅供追溯，当前可用性需另行实测。
3a. **网站本体在国内访问卡（作者已提出，尚未选方案）**：站点在 GitHub Pages，GitHub 没有中国大陆节点，国内访问不稳定。下面是评估，不是事实，动手前先用国内测速站（如 boce、17ce、itdog）实测现状和候选方案：
   - 公开的对比测评（2024 年，较旧，需复测）认为：GitHub Pages 国内不稳定；Cloudflare Pages 国内延迟高（回源海外）；Vercel 国内较好但平台默认域名常被墙、必须绑自有域名，免费档有体积等限制；腾讯云 EdgeOne Pages 国内最好，其「国内站」需要 ICP 备案，「国际站」免备案但国内只能算「还行」。
   - 候选：① 国内对象存储 + CDN（阿里云 OSS、腾讯云 COS、七牛等），最稳，但域名在国内服务必须 ICP 备案（周期约数天到数周，未核实），需要账号和费用；② EdgeOne Pages 国际站，免备案、改动小，速度中等；③ 海外或香港轻量服务器自己跑 Nginx，国内访问取决于线路，要运维；④ 在 GitHub Pages 前面加 Cloudflare 免费 CDN，国内收益有限，不推荐作为主方案。
   - 通用接法：GitHub 仍是源码仓库和备份；`pages.yml` 里构建出 `dist/` 后，再多一步把同一份 `dist/` 同步到新平台（密钥放 GitHub Secrets，**绝不写进仓库**）；DNS 用支持「分线路解析」的服务（DNSPod、阿里云解析等），国内线路指向国内托管，海外线路仍指 GitHub Pages。改 `.github/workflows/` 属于高风险改动，必须先征得作者同意。
   - **作者已回答（2026-10-17）**：域名 `springhues.com` 在**阿里云**购买（一年期，需注意到期续费，DNS 默认在阿里云云解析）；**不想备案**；用户主要在**中国大陆**。结论：没有备案就用不了大陆节点，上限是「香港/海外节点 + 较好线路」，会比 GitHub 直连稳，但不如备案后的大陆 CDN。
   - 腾讯云官方文档（已查）：未 ICP 备案的域名在 EdgeOne 里**只能选「全球可用区（不含中国大陆）」**；「中国大陆网络优化（国际加速）」仅企业版提供。所以不备案时不要指望大陆节点。EdgeOne 个人版套餐的价格和免费额度以官网为准（页面上看到最低约每月 1.4 美元，**未核实**）。
   - **推荐的最小改动路径（待验证，需要作者开通腾讯云账号）**：把 EdgeOne 当 CDN 放在现有 GitHub Pages 前面，**源站就是 GitHub Pages，不改部署流水线**。步骤：① 先用测试子域名（如 `test.springhues.com`）在 EdgeOne 添加站点，加速区域选「全球可用区（不含中国大陆）」，源站指向 GitHub Pages，在阿里云云解析里把子域名 CNAME 到 EdgeOne；② 用国内测速站对比 `springhues.com` 与 `test.springhues.com`；③ 效果好再把主域名切过去，GitHub Pages 保留为源站和备份；④ 之后可以在 `pages.yml` 部署成功后加一步缓存刷新（需要密钥，放 GitHub Secrets，改 workflow 前先征得作者同意）。
   - 这条路径要验证的风险：GitHub Pages 作为源站时要带正确的 Host 头；主域名不再直接指向 GitHub 后，GitHub 自动续期 HTTPS 证书是否受影响（先在测试子域名上观察）；EdgeOne 缓存让新版延迟生效，HTML 要设短缓存或在部署后刷新。
   - 备选：Vercel + 自有域名（国内通常可用，但平台默认域名常被墙，访问质量会波动，免费档有限制）；以后改主意愿意备案，则走大陆对象存储 + CDN，是最稳的。
   - 站点本体并不重：首页脚本约 120 KB、首屏图几百 KB；真正的大文件是 3840px 的日报 PNG（单张约 8 MB，只在点下载时才加载）。
4. 卡片没有配图；网页设计已有专属「浏览器」载体（`site/js/carriers/browser.js`），Mod / 游戏仍在用通用「碎片卡」，专属载体（Mod 补丁碎片或卡带、游戏光盘或卡带）未做。
5. [README](../README.md) 提供项目入口。最新作品与下载以本地清单及实际部署结果为准。
6. 涉及留言、访问统计或浏览器本地存储行为的调整，同步更新 `privacy/index.html` 中的说明和日期，并按影响运行 `node scripts/test-messages.mjs`。
7. 首页文案（作品区导语、关于区三段、页脚）是 AI 按作者的作品介绍代写的。第二段「目前的软件都以本地处理为先……」是依据两个软件的介绍概括的，作者尚未逐字确认。
8. 窄屏（360–430px）下 Windows 窗口卡的标题栏文件名与控件点、NEW 角标会有些拥挤（不影响使用）。
9. 游戏日报页日间首屏蓝色占比约 29.8%，略低于 30%：日报纸面保持冷白是有意取舍，规范里列为例外。
10. 历史改版工作树与设计草稿按原要求保留。先用 `git worktree list` 核对实际状态，避免影响日报自动化的工作树。
11. 首屏主视觉的网页尺寸图片在 `assets/hero/web/`。用 `node scripts/build-hero-assets.mjs --check` 校验现有产物。重新生成前先确认原图和脚本输入路径，仓库不含原图。
12. 真机验证缺口：动画手感、真实 GPU、真实手机、Safari、Firefox、读屏软件，都没有测过；开场动画「完整版」约 2.5 秒，嫌长可改 `site/js/loader/loader.js` 的时间线。

---

## 13. 历史决策（避免重复讨论）

- 首页从「侧边栏资源库」重做为无侧边栏的 SHARD 单页；配色取样自作者唯一的参考图（蓝 `#0537B4`、红 `#90072A`），而不是标准克莱因蓝 `#002FA7`。
- 分类从 7 个精简为 4 个 + 「全部」，对应作者旧站的分类（软件工具 / 网页设计 / 游戏资源）外加「每日简报」；平台（Android / Windows / Mod）改作标签，不再是筛选项。
- 移除了第三方动画库，改为原生实现。原因：它的许可不是 MIT，作者不想为此费心，且包体积占 vendor 的 88%。**不要重新引入**。
- 不使用截图做卡片图：作者认为没有风格化的配图时直接放截图显得粗糙，决定等有统一风格的图再放（基础设施已就绪，见第 4 节）。
- 切换分类曾出现「作品墙高度瞬间塌成 0 再弹开」，已用「钉住旧高度 → 连续补间到新高度」修复，相关连续性检查在 `verify-home-redesign.mjs` 的 `filter` 分区，不要削弱。
- 首屏已去掉鼠标驱动的波纹，只保留随时间的缓慢流动；红色刃光角度固定。
- 子页面与首页同风格，不加载首页专属的 WebGL 和开场动画。`site-shell.js` 和 `brand.css` 仍供日报导出使用，调整后台时保持这两个文件原样。
- 软件安装包放独立仓库的 Releases，不进网站仓库。

---

## 14. 给 AI 的提示词模板（可直接复制）

**A. 新增一个软件作品并发布**
> 先读 `docs/HANDOFF.md`（第 4、5、6 节）。我有一个新软件：名称 / 简介 / 平台 / 版本 / 更新日期 / 本地安装包路径 如下：……。请：1) 按第 5 节把安装包以 ASCII 文件名传到 `Lacr1me/springhues-releases` 的新 Release（附 .sha256，并核对 digest）；2) 在 `site/works.json` 新增作品（卡片简介 ≤120 字，长介绍放 `details`，下载链接用带 tag 的直链，另加「发布页与校验值」）；3) 跑第 6 节的测试；4) 只暂存自己改的文件并提交，推送前先问我。

**B. 发布已有软件的新版本**
> 先读 `docs/HANDOFF.md` 第 5、6 节。按指定版本、安装包和发布范围更新 Release 及网站链接。简单下载还需按第 10 或 11 节同步客户端清单。完成相关验证，提交，推送前问我。

**C. 把一个页面改成站点风格**
> 先读 `docs/shard-style.md` 和 `site/css/shard-theme.css`，再把 `<页面路径>` 改成 SHARD 风格（或按 `docs/shard-style-prompt.txt` 的提示词执行）。不得修改日报导出消费的文件；完成后运行 `node scripts/check-shard-style.mjs` 与 `node scripts/test-site.mjs`。

**D. 添加国内镜像**
> 先读 `docs/HANDOFF.md` 第 10 节。我已经在 `<镜像地址>` 放好了 `<文件>`。请在 `site/works.json` 对应作品的 `links` 里加一条「国内镜像下载」，保留 GitHub 原始链接，跑测试并提交，推送前问我。

**E. 排查「线上和本地不一样」**
> 先读 `docs/HANDOFF.md` 第 6、12 节。用 `gh run list` 看最近一次部署是否成功；检查 `scripts/build-site.mjs` 的白名单是否包含新文件；再看是否是 10 分钟缓存或 `?v=` 版本戳不一致造成。

**F. 清理旧归档（每次日报发布成功后）**
> 按第 12 节和运行手册的“归档保留窗口”，只预览、核对并按同一明确频道执行已授权清理。核对暂存区和索引，按运行手册验证，再按授权范围提交与推送。
---

## 15. 常见坑（这台机器上踩过的）

- **git 连不上 GitHub（`push` / `fetch` 报 `Failed to connect to github.com:443` 或 `Connection was reset`）**：作者的电脑在 Windows 系统里开了本地代理 `127.0.0.1:7897`（可用 `Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'` 查看 `ProxyServer`），浏览器、PowerShell 的 `Invoke-WebRequest`、`gh` 会走它，但 **git 默认不走**，直连不稳定。解决：每条 git 联网命令临时加 `-c http.proxy=http://127.0.0.1:7897`，例如 `git -c http.proxy=http://127.0.0.1:7897 push origin main`、`git -c http.proxy=http://127.0.0.1:7897 fetch origin`。**不要用 `git config` 写入全局配置**（那会悄悄改变作者的环境）。代理端口以注册表里的实际值为准，可能变化；代理软件没开时这条也会失败，先让作者打开代理。
- **PowerShell 工具有时会吞掉后续输出**（尤其是 `Start-Process -NoNewWindow` 启动浏览器或长任务之后）。做法：把输出重定向到文件再读取；或单独再发一条命令查看结果。
- 不要把自定义函数命名为 `R`：它是 `Invoke-History` 的别名，会报「找不到接受自变量的位置参数」。
- 不要用 `-F -` 加 here-string 当提交信息；用 `$msg = @'...'@; git commit -m $msg`。
- 路径含中文和空格（`F:\Codex-App\MC mods\…`），一律用 `-LiteralPath` 并加引号。
- `git` 提示 `LF will be replaced by CRLF` 是 `core.autocrlf=true` 的正常提示，不是错误。恢复文件内容时用 `git show HEAD:path` 的原始字节，别用 `Set-Content` 管道改编码。
- GitHub 附件名里的中文会被改写，所以附件一律 ASCII。
- 文档里不要写已移除的第三方动画库的名字（`test-home.mjs` 会扫 `docs/` 并报错）。
- 改了 `site/css` 里的颜色属性，不要用命名色（`red`、`blue`……），也不要在 `pages-messages.css`、`pages-privacy.css` 里写十六进制色值，检查脚本会报错。
- 在主目录运行 `build-site.mjs` 会重建 `dist/`；日报制作进行中不要运行。

---

## 16. 初版交付记录（2026-10-17）

- 本文随提交 “Add real works, download links and handoff docs” 一起提交；之后的变更以 `git log` 为准。读到本文时先用 `git status` 与 `git log origin/main..HEAD` 确认本地是否有未推送的提交。
- 初版交付后作品、安装包和网站结构均有变化，实际版本按第 1 节核对。
- 已验证：首页单测、`test-site`、`check-shard-style`、隔离环境下的 `build-site` + `verify-build`（图片接入前的版本）、三个下载直链的匿名访问与 SHA-256 一致性、Edge 下首页与详情页无控制台错误。未验证：真机手感、真实下载安装、国内网络下的下载速度。
