# Springhues 个人作品站

[springhues.com](https://springhues.com/) 展示软件工具、游戏资源、网页设计和每日简报。首页及各频道使用原生 HTML、CSS、JavaScript 和 JSON，Node.js 负责本地预览、检查与构建。主站无需安装 npm 依赖。

| 维护内容 | 入口 |
| --- | --- |
| 首页与作品墙 | [首页结构](index.html)、[启动脚本](site/js/main.js)、[作品清单](site/works.json) |
| 站内作品与软件下载 | [作品目录](works/)、[客户端更新清单](updates/)、[网站交接手册](docs/HANDOFF.md) |
| 游戏与民生日报 | [游戏页](game/index.html)、[民生页](minsheng/index.html)、[日报运行手册](docs/daily-runbook.md) |
| 主题、交互与导出样式 | [SHARD 风格规范](docs/shard-style.md)、[共享样式](site/css/shard-theme.css) |
| 留言与隐私 | [留言簿](messages/index.html)、[隐私说明](privacy/index.html)、[服务端](supabase/) |

## 本地预览

在仓库根目录使用 Node.js 启动预览服务。Pages 工作流使用 Node.js 22。

```powershell
node scripts/serve.mjs
```

打开 [本地首页](http://127.0.0.1:4173/)。服务直接读取当前目录，刷新即可查看修改，按 Ctrl+C 停止。作品分类和详情支持 `/#cat=software`、`/#work=simple-download-windows` 等链接。

如工作区包含 `offline-homepage-editor/`，可直接双击其中的 `index.html` 试排版。编辑器把布局保存在当前浏览器，支持 JSON 导入导出。保存或导出都不会改动正式首页。部署包和公开源码镜像都排除该目录。

## 构建与发布

按[验证映射](docs/daily-runbook.md#验证映射)选择检查范围。改动含 `build.mjs` 的独立作品时，先按作品目录里的说明生成其 `index.html`。主站构建只复制这些作品的成品、提示词和许可说明。

推送到 `main` 会触发 [Pages 工作流](.github/workflows/pages.yml)。工作流重建游戏日报离线数据，运行测试，构建并校验 `dist/` 后部署。部署结果与线上页面需分别核实。

`scripts/build-site.mjs` 会清空并重建 `dist/`。若已有构建产物或正在制作日报，请在包含待验修改的隔离工作树构建。当前 Android 官网链接使用站内 APK 副本，构建时需要从指定的 GitHub Release 获取并校验安装包。完整步骤见[交接手册](docs/HANDOFF.md)。

## 每日简报

游戏日报覆盖游戏新闻、Minecraft 资源与 Steam 优惠。民生日报每期包含 35 条新闻与数据速览。两个频道各保留最近 7 期，按北京时间 11:00 的 `publishAt` 过滤，支持 `?date=YYYY-MM-DD` 和当期 3840px PNG 下载。无效或尚未发布的日期回退到最新已发布期。

打开时显示最新一期的页面会在发布时间检查索引。新一期的正文读取成功后，日期、归档和下载链接一起更新。历史期保持在选定日期。页面在后台或归档窗口打开时暂停检查，恢复阅读后再检查到期的更新。

本地定时任务分别负责两频道制作和发布补跑。来源登记在 [daily-sources.json](config/daily-sources.json)，当日证据保存在 `artifacts/operations/`，候选放在 `data/.pending/`。这些本地材料均不随 Pages 部署。制作、补跑与发布从[状态优先入口](docs/daily-runbook.md#状态优先入口)开始。

## 留言系统配置

首页链接到 `/messages/` 留言簿。公开留言使用 Supabase Postgres、`submit-message` 与 `list-messages` 两个 Edge Function 和 Cloudflare Turnstile。配置不完整时表单会禁用。以下步骤适用于首次部署留言服务。

1. 新建 Supabase 项目和 Cloudflare Turnstile Invisible Widget，把 `springhues.com` 与 `localhost` 加入允许主机。
2. 安装并登录 Supabase CLI，然后关联项目并应用迁移：

```powershell
supabase login
supabase link --project-ref <project-ref>
supabase db push
```

3. 从 `supabase/.env.example` 创建未跟踪的 `supabase/.env`，填写 Turnstile secret、至少 32 字节的随机 `RATE_LIMIT_SECRET`、允许来源和主机；部署 secret 与函数：

```powershell
supabase secrets set --env-file supabase/.env
supabase functions deploy submit-message
supabase functions deploy list-messages
```

4. 在 `message-config.js` 只填写可公开的函数地址 `https://<project-ref>.supabase.co/functions/v1` 和 Turnstile site key。不得把 `SUPABASE_SERVICE_ROLE_KEY`、Turnstile secret 或限流 secret 写入前端或 Git。
5. 留言提交后默认是 `pending`。完成下方后台配置后，在 `/admin/messages/` 批准或拒绝留言；数据库触发器会自动设置或清除 `approved_at`，公开页面只读取 `approved`。Supabase Table Editor 仅作为故障排查备用入口。

### 留言审核后台

自建后台地址为 `https://springhues.com/admin/messages/`，页面不提供公开入口，并使用 Supabase Auth 邮箱密码账号登录。部署前需要：

1. 在 Supabase Auth 中关闭公开注册，并由 Dashboard 手动创建、确认唯一管理员账号。
2. 在 `message-config.js` 的 `supabasePublishableKey` 中填写项目 publishable key；该 key 可公开，但不得填写 secret 或 service-role key。
3. 把管理员用户 UUID 写入临时 `supabase/.env` 的 `MESSAGE_ADMIN_USER_IDS`，多个 UUID 用逗号分隔，然后重新部署 secrets。
4. 应用 `202608250001_add_message_replies.sql`，部署 `manage-messages`、`list-messages` 两个函数。

后台支持待审核、已批准、已拒绝和全部筛选，可独立改变审核状态，并为每条留言保存一条最多 500 字的“Springhues 回复”。未批准留言及其回复均不会公开；已打开的留言页每 30 秒同步一次公开状态。

留言功能的独立回归测试：

```powershell
node scripts/test-messages.mjs
```

正式开放前必须确保自定义域名 HTTPS 证书有效并强制 HTTPS。

## 本地校验日报正文

在仓库根目录读取各频道最近一期的实际文件名。民生来源策略 v2 还需要对应日期的来源审计，默认从本地 `artifacts/operations/` 读取，也可将审计文件路径作为第二个参数传入。

```powershell
$game = Get-Content -Raw -LiteralPath data/index.json | ConvertFrom-Json
$civic = Get-Content -Raw -LiteralPath data/minsheng/index.json | ConvertFrom-Json
node scripts/validate-game.mjs $game.editions[0].file
node scripts/validate-minsheng.mjs $civic.editions[0].file
```

正文校验只覆盖对应数据规则。正式发布另需核对就绪证明、发布事务、部署与线上结果，详见[发送成功判定](docs/daily-runbook.md#发送成功判定)。

## 民生日报数据约定

`data/minsheng/index.json` 是民生归档索引。每期 `YYYY-MM-DD.json` 固定包含：

- 中国时政与民生 10 条
- 全球国际 10 条
- 中国科技 10 条
- AI 科技 5 条
- 从正文 ID 引用的今日 3 件大事
- 国内金价、中国油价、国际油价和人民币兑美元／欧元／日元等数据
- 今日观察、来源、检索截止和制作时间

自 2026-08-25 起，新期次使用 `sourcePolicyVersion: 2`：每条新闻包含 `sourceOrigin`，每项数据包含 `source`、`sourceUrl` 和 `sourceOrigin`。四个新闻栏目分别优先由国内权威新闻媒体填满，国内来源不足时才用外网补足；网页会根据 `sourceOrigin` 自动在外网新闻和数据来源后显示“（来自于外网）”。新期次还必须提供 `artifacts/operations/YYYY-MM-DD-source-audit.json`，发布脚本会核对各栏国内来源尝试、可用候选数、缺口原因和最终国内／外网数量。旧期次继续按原结构兼容，不回写历史 JSON 或 PNG。

网页不请求定位或天气服务，也不显示天气区域。
