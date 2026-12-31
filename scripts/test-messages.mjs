import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { MESSAGE_LIMITS as browserLimits, MessageApi, MessageApiError, bindMessageForm, normalizeContent, normalizeNickname, validateMessage } from "../message-client.js";
import { AdminAuth, AdminLogsApi, AdminMessagesApi } from "../admin/messages/client.js";
import { MESSAGE_LIMITS as serverLimits, parseCount, validateMessageInput, validateReplyInput } from "../supabase/functions/_shared/validation.js";
import { clientIp, hmacSha256 } from "../supabase/functions/_shared/http.js";
import { parseCount as parseBookstoreCount } from "../works/springhues-bookstore/src/stats.js";

const root = process.cwd();
assert.deepEqual(browserLimits, serverLimits, "浏览器与服务端必须使用相同留言长度限制");
assert.equal(normalizeNickname("  小  春  "), "小 春");
assert.equal(normalizeContent("  第一行\r\n第二行  "), "第一行\n第二行");
assert(validateMessage({ nickname: "访客", content: "你好" }).ok);
assert(!validateMessage({ nickname: "", content: "你好" }).ok);
assert(!validateMessage({ nickname: "访客", content: "x".repeat(301) }).ok);
assert(validateMessage({ nickname: "😀", content: "保留 <script>alert(1)</script> 为纯文本" }).ok);
assert(validateMessageInput({ nickname: "访客", content: "正常留言" }).ok);
assert(!validateMessageInput({ nickname: "访客", content: "\u0000" }).ok);
assert.deepEqual(validateReplyInput("  谢谢你的留言  "), { ok: true, reply: "谢谢你的留言" });
assert.deepEqual(validateReplyInput("  "), { ok: true, reply: null });
assert(!validateReplyInput("x".repeat(501)).ok);
assert(!validateReplyInput("回复\u0007").ok);
for (const code of [0, 1, 8, 11, 12, 14, 31, 127]) {
  for (const field of ["nickname", "content"]) {
    const input = { nickname: "访客", content: "留言", [field]: "内容" + String.fromCharCode(code) };
    assert.equal(validateMessageInput(input).code, field === "nickname" ? "INVALID_NICKNAME" : "INVALID_CONTENT");
    assert.deepEqual(validateMessage(input), validateMessageInput(input));
  }
}
const multiLine = { nickname: "春\t天", content: "第一行\r\n第二行" };
assert.deepEqual(validateMessage(multiLine), { ok: true, nickname: "春 天", content: "第一行\n第二行" });
assert.deepEqual(validateMessage(multiLine), validateMessageInput(multiLine));
for (const [value, expected] of [["1,234", 1234], [" 12,345,678 ", 12345678], [0, 0], ["0", 0],
  ["12,34", null], ["1,,000", null], ["1e3", null], [null, null], [-1, null], [1.5, null], [2 ** 53, null]]) {
  assert.equal(parseCount(value), expected);
  assert.equal(parseCount(value), parseBookstoreCount(value));
}
await testEdgeFunctions();

let submittedRequest;
const submitApi = new MessageApi({ apiBaseUrl: "https://example.supabase.co/functions/v1" }, async (url, options) => {
  submittedRequest = { url, options };
  return jsonResponse(202, { ok: true, status: "pending" });
});
const submitted = await submitApi.submit({ nickname: "  访客  ", content: "  一条留言  ", turnstileToken: "test-token", website: "" });
assert.equal(submitted.status, "pending");
assert.equal(submittedRequest.url, "https://example.supabase.co/functions/v1/submit-message");
assert.deepEqual(JSON.parse(submittedRequest.options.body), { nickname: "访客", content: "一条留言", turnstileToken: "test-token", website: "" });

let listOptions;
const listApi = new MessageApi({ apiBaseUrl: "https://example.supabase.co/functions/v1" }, async (url, options) => {
  listOptions = options;
  assert.equal(url.searchParams.get("limit"), "20");
  assert.equal(url.searchParams.get("cursor"), "cursor-token");
  return jsonResponse(200, { items: [{ id: "1", nickname: "春", content: "你好", approvedAt: "2026-08-24T11:00:00Z", reply: { content: "欢迎", repliedAt: "2026-08-24T12:00:00Z" } }], nextCursor: null });
});
const listed = await listApi.list({ cursor: "cursor-token", limit: 20 });
assert.equal(listed.items[0].reply.content, "欢迎");
assert.equal(listOptions.cache, "no-store");

const errorApi = new MessageApi({ apiBaseUrl: "https://example.supabase.co/functions/v1" }, async () => jsonResponse(429, { error: { code: "RATE_LIMITED", message: "提交过于频繁" } }));
await assert.rejects(() => errorApi.submit({ nickname: "访客", content: "你好", turnstileToken: "token" }), (error) => error instanceof MessageApiError && error.code === "RATE_LIMITED" && error.status === 429);

const storage = new Map();
globalThis.sessionStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: (key) => storage.delete(key)
};
const adminCalls = [];
const adminConfig = {
  apiBaseUrl: "https://example.supabase.co/functions/v1",
  supabaseUrl: "https://example.supabase.co",
  supabasePublishableKey: "sb_publishable_test"
};
const adminFetch = async (url, options = {}) => {
  adminCalls.push({ url: String(url), options });
  if (String(url).includes("grant_type=password")) {
    return jsonResponse(200, { access_token: "access", refresh_token: "refresh", expires_in: 3600, user: { id: "admin-id", email: "admin@example.com" } });
  }
  if (options.method === "PATCH") {
    return jsonResponse(200, { item: { id: "message-id", status: "approved", reply: { content: "站方回复", repliedAt: "2026-08-25T00:00:00Z" } } });
  }
  return jsonResponse(200, { items: [], nextCursor: null });
};
const adminAuth = new AdminAuth(adminConfig, adminFetch);
const adminSession = await adminAuth.signIn(" admin@example.com ", "password");
assert.equal(adminSession.user.id, "admin-id");
const adminApi = new AdminMessagesApi(adminConfig, adminAuth);
await adminApi.list({ status: "pending" });
const adminUpdated = await adminApi.update({ id: "message-id", reply: "站方回复" });
assert.equal(adminUpdated.item.reply.content, "站方回复");
const patchCall = adminCalls.find((call) => call.options.method === "PATCH");
assert.equal(patchCall.options.headers["Content-Type"], "application/json");
assert(patchCall.options.headers.Authorization.startsWith("Bearer "));
const logsApi = new AdminLogsApi(adminConfig, adminAuth);
await logsApi.list({ kind: "maintenance", cursor: "log-cursor", limit: 20 });
const logCall = adminCalls.find((call) => call.url.includes("manage-admin-logs"));
assert(logCall.url.includes("kind=maintenance") && logCall.url.includes("cursor=log-cursor"));
assert.equal(logCall.options.cache, "no-store");
await testAdminRefresh();
await testAdminForbidden();
await testTurnstileRetry();

const portalHtml = await read("index.html");
const messageHtml = await read("messages/index.html");
const messagesApp = await read("messages/app.js");
const messageCss = await read("site/css/pages-messages.css");
const adminHtml = await read("admin/messages/index.html");
const adminApp = await read("admin/messages/app.js");
const config = await read("message-config.js");
const privacyHtml = await read("privacy/index.html");
const firstMigration = await read("supabase/migrations/202608240001_create_messages.sql");
const replyMigration = await read("supabase/migrations/202608250001_add_message_replies.sql");
const submitFunction = await read("supabase/functions/submit-message/index.ts");
const listFunction = await read("supabase/functions/list-messages/index.ts");
const manageFunction = await read("supabase/functions/manage-messages/index.ts");
const sharedHttp = await read("supabase/functions/_shared/http.js");
const gameHtml = await read("game/index.html");
const minshengHtml = await read("minsheng/index.html");

assert(portalHtml.includes('id="worksWall"'), "首页采用 SHARD 作品墙布局并保留日报入口");
assert(portalHtml.includes('class="quick-message-link"') && portalHtml.includes('href="messages/"') && !portalHtml.includes("data-message-form"), "首页保留独立留言入口，不内嵌留言表单");
assert(!/href=["'](?:\.\/)?admin\//.test(portalHtml), "首页不得公开管理员入口");
assert(messageHtml.includes('id="messageList"') && messageHtml.includes("data-message-counter"), "独立留言页必须包含完整表单与公开列表");
assert(gameHtml.includes('class="header-message-link" href="messages/"') && minshengHtml.includes('class="header-message-link" href="../messages/"'), "两个日报页头必须包含留言入口");
assert(adminHtml.includes('name="robots" content="noindex,nofollow,noarchive"') && adminHtml.includes("Content-Security-Policy"), "管理后台必须禁止索引并设置 CSP");
assert(!/\.innerHTML\s*=/.test(messagesApp + adminApp), "访客与管理员页面不得使用 innerHTML 渲染用户内容");
assert(messagesApp.includes('textContent = item.reply.content') && messagesApp.includes("30_000"), "留言页必须安全渲染回复并每 30 秒同步");
assert(messageCss.includes(".owner-reply"), "留言样式必须包含站长回复区块");
assert(messageHtml.includes("data-turnstile") && messageHtml.includes('class="honeypot"') && messageHtml.includes('name="website"') && messageHtml.includes('maxlength="300"') && messageHtml.includes('maxlength="20"') && messageHtml.includes('id="beijingDate"') && messageHtml.includes("data-message-status"), "留言页必须保留 Turnstile 挂载点、蜜罐、字数上限、日期节点与状态区");
assert(!/href=["'](?:\.\.?\/)?admin\//.test(messageHtml), "留言页不得公开管理员入口");
assert(/\.honeypot\s*\{[^}]*left:\s*-10000px/.test(messageCss) && messageCss.includes(".turnstile-slot") && messageCss.includes('.form-status[data-state="error"]') && /\[hidden\]\s*\{\s*display:\s*none/.test(messageCss), "留言样式必须保留蜜罐离屏、Turnstile 挂载点、状态色与 hidden 规则");
{
  // Turnstile 挂载点不得被样式裁切：含它的容器（表单、留言卡片）不得设置 clip-path / overflow:hidden
  const css = messageCss.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/\.message-compose(?!\s*[:\w-])|\.message-form|\.form-submit-row/.test(m[1]) && !/::before|::after/.test(m[1])) assert(!/clip-path|overflow\s*:\s*hidden/.test(m[2]), "含 Turnstile 的容器不得裁切：" + m[1].trim());
  }
}
assert(!/SERVICE_ROLE|SECRET_KEY|RATE_LIMIT_SECRET/u.test(config), "公开配置不得包含服务端秘密字段");
assert(config.includes("supabasePublishableKey") && config.includes("etkjbxfdwmhqmuyzpttq.supabase.co/functions/v1"), "公开配置必须包含项目地址与 publishable key 槽位");
assert(privacyHtml.includes("Turnstile Privacy Addendum") && privacyHtml.includes("来源哈希"), "Invisible Turnstile 必须配套公开隐私说明");
assert(privacyHtml.includes("springhues.home.theme") && privacyHtml.includes("springhues.home.introAt") && privacyHtml.includes("springhues.home.introSeen") && privacyHtml.includes("不会上传") && !privacyHtml.includes("资源收藏"), "隐私说明须列出首页本地偏好键并说明浏览器本地存储边界");
assert(firstMigration.includes("enable row level security") && firstMigration.includes("revoke all on table public.messages from anon, authenticated"), "留言表必须默认拒绝匿名直连");
assert(replyMigration.includes("owner_reply") && replyMigration.includes("list_messages_for_admin_internal") && replyMigration.includes("update_message_for_admin_internal"), "回复迁移必须包含公开回复与管理员 RPC");
assert(replyMigration.includes("revoke all on function public.list_messages_for_admin_internal") && replyMigration.includes("grant execute on function public.update_message_for_admin_internal"), "管理员 RPC 必须仅授权 service role");
assert(submitFunction.includes("siteverify") && submitFunction.includes("hmacSha256") && submitFunction.includes("TURNSTILE_ALLOWED_HOSTNAMES"), "提交函数必须验证 Turnstile、来源主机和哈希限流键");
assert(listFunction.includes("owner_reply") && !listFunction.includes("submitter_hash"), "公开列表只能增加回复字段，不得返回提交者哈希");
assert(manageFunction.includes("MESSAGE_ADMIN_USER_IDS") && manageFunction.includes("authenticatedUser") && !manageFunction.includes("submitter_hash"), "管理函数必须执行用户与管理员白名单校验且不得返回提交者哈希");
assert(sharedHttp.includes('"authorization, apikey, content-type, x-client-info"'), "CORS 必须允许管理员鉴权请求头");

console.log("留言系统测试通过：回复校验、公开同步、后台会话、管理员授权契约、RLS、Turnstile、限流与纯文本渲染均有效。");

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
async function read(file) { return readFile(path.join(root, file), "utf8"); }

async function testAdminRefresh() {
  const next = { access_token: "second", refresh_token: "rotated", expires_in: 3600 };
  const first = { access_token: "first", refresh_token: "old", expires_in: 1 };
  const late = Promise.withResolvers();
  let refreshes = 0;
  const auth = new AdminAuth(adminConfig, async (url, options) => {
    if (String(url).includes("grant_type=refresh_token")) {
      refreshes++;
      assert.equal(JSON.parse(options.body).refresh_token, first.refresh_token);
      return jsonResponse(200, next);
    }
    if (options.headers.Authorization === "Bearer first") {
      return url === "slow" ? late.promise : jsonResponse(401, {});
    }
    assert.equal(options.headers.Authorization, "Bearer second");
    return jsonResponse(200, {});
  });
  auth.saveSession(first);
  const sessions = await Promise.all([auth.session(), auth.session(), auth.session()]);
  assert.equal(refreshes, 1);
  assert(sessions.every(item => item.refreshToken === "rotated"));
  assert.equal(new AdminAuth(adminConfig).readSession().accessToken, "second");

  auth.saveSession({ ...first, expires_in: 3600 });
  const slow = auth.authorizedFetch("slow");
  assert.equal((await auth.authorizedFetch("fast")).status, 200);
  late.resolve(jsonResponse(401, {}));
  assert.equal((await slow).status, 200);
  assert.equal(refreshes, 2, "较晚的 401 应复用新令牌");

  const inflight = Promise.withResolvers();
  auth.saveSession(first);
  auth.fetch = () => inflight.promise;
  const refreshing = auth.session();
  auth.clearSession();
  inflight.resolve(jsonResponse(200, next));
  await assert.rejects(refreshing, { code: "SESSION_CHANGED" });
  assert.equal(await auth.session(), null, "退出后不能恢复旧会话");

  const previous = globalThis.sessionStorage;
  try {
    const blocked = () => { throw new Error("disabled"); };
    globalThis.sessionStorage = { getItem: blocked, setItem: blocked, removeItem: blocked };
    let status = 503;
    const memory = new AdminAuth(adminConfig, async () => jsonResponse(status, next));
    memory.saveSession(first);
    await assert.rejects(memory.session(), { code: "REFRESH_UNAVAILABLE" });
    status = 200;
    assert.equal((await memory.session()).accessToken, "second");
    memory.clearSession();
    assert.equal(await memory.session(), null);
  } finally {
    globalThis.sessionStorage = previous;
  }
}

async function testAdminForbidden() {
  const original = globalThis.fetch;
  const nodes = new Map();
  const element = selector => {
    if (!nodes.has(selector)) nodes.set(selector, {
      dataset: {}, addEventListener() {}, replaceChildren() {}, querySelectorAll: () => [],
      setAttribute() {}, focus() {}, reset() {}
    });
    return nodes.get(selector);
  };
  try {
    await adminAuth.signIn("admin@example.com", "password");
    globalThis.document = { querySelector: element, URL: "https://springhues.com/admin/messages/" };
    globalThis.fetch = async () => jsonResponse(403, { error: { code: "FORBIDDEN" } });
    await import("../admin/messages/app.js");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(storage.size, 0);
    assert.equal(element("#dashboard").hidden, true);
    assert.equal(element("#loginPanel").hidden, false);
    assert.equal(element("#websiteDateNav").hidden, true);
    assert.equal(element("#loginStatus").dataset.state, "error");
    assert.match(element("#loginStatus").textContent, /重新登录/);
  } finally {
    globalThis.fetch = original;
    delete globalThis.document;
  }
}

async function testTurnstileRetry() {
  const fields = { nickname: {}, content: { value: "保留原文", addEventListener() {} }, website: { value: "" } };
  const button = {}, status = { dataset: {} };
  let submit, callbacks, loads = 0, attempts = 0;
  const form = {
    elements: { namedItem: name => fields[name] },
    querySelector: selector => selector.startsWith("button") ? button : selector === "[data-message-status]" ? status : {},
    addEventListener: (_, handler) => { submit = () => handler({ preventDefault() {} }); }
  };
  try {
    globalThis.document = {
      createElement: () => ({ remove() {} }),
      head: { append(script) {
        if (++loads === 1) return script.onerror();
        globalThis.turnstile = {
          render(container, options) { callbacks = options; return "widget"; },
          execute() { if (++attempts === 1) callbacks["timeout-callback"](); else callbacks.callback("ok"); },
          reset() {}
        };
        script.onload();
      } }
    };
    const { api } = bindMessageForm(form, { config: { ...adminConfig, turnstileSiteKey: "test" } });
    fields.nickname.value = "春";
    const submitted = [];
    api.submit = async data => submitted.push(data);
    for (const failure of [/加载失败/, /超时/]) {
      await submit();
      assert.match(status.textContent, failure);
      assert.equal(button.disabled, false);
      assert.equal(fields.content.value, "保留原文");
      assert.equal(submitted.length, 0);
    }
    await submit();
    assert.equal(loads, 2);
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].turnstileToken, "ok");
    assert.equal(status.dataset.state, "success");
    assert.equal(fields.content.value, "");
  } finally {
    delete globalThis.document;
    delete globalThis.turnstile;
  }
}

// 使用真实入口注册的处理函数，所有环境变量、网络请求与时间推进均在内存中模拟。
async function testEdgeFunctions() {
  const origin = "https://springhues.com";
  const preview = "https://preview.example";
  const env = {
    ALLOWED_ORIGINS: [origin, preview].join(","),
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "test-role",
    RATE_LIMIT_SECRET: "test-rate-limit",
    TURNSTILE_SECRET_KEY: "test-secret",
    TURNSTILE_ALLOWED_HOSTNAMES: "springhues.com"
  };
  const original = { fetch, error: console.error, now: Date.now, deno: globalThis.Deno };
  const errors = [];
  const calls = [];
  const ip = "192.0.2.42";
  const headers = { origin, "cf-connecting-ip": ip, "x-forwarded-for": "192.0.2.3, 192.0.2.4, " };
  const request = (headers, method = "GET", body) => new Request("https://example.supabase.co/", { method, headers, body });
  const submission = (overrides = {}) => request({ ...headers, ...overrides }, "POST",
    JSON.stringify({ nickname: "访客", content: "留言", turnstileToken: "test-token" }));
  const handler = async (name) => {
    let registered;
    globalThis.Deno = { env: { get: key => env[key] }, serve: fn => { registered = fn; } };
    await import(`../supabase/functions/${name}/index.ts`);
    return registered;
  };
  try {
    console.error = (...args) => errors.push(args.join(" "));
    let action = "other_action";
    let status = 200;
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith("/siteverify")) return jsonResponse(status, { success: true, hostname: "springhues.com", action });
      if (url.endsWith("/auth/v1/user")) return jsonResponse(200, { id: "test-admin" });
      if (url.endsWith("/submit_message_internal")) return jsonResponse(200, true);
      throw new Error("Unexpected network call");
    };
    const submit = await handler("submit-message");
    assert.equal(clientIp(request(headers)), ip);
    for (const invalid of ["", "unknown", "192.0.2.1,192.0.2.2", "192.0.2.1:443", "fe80::1%1", "256.0.0.1"]) {
      assert.equal(clientIp(request({ ...headers, "cf-connecting-ip": invalid })), null);
    }
    assert.equal(clientIp(request({ "cf-connecting-ip": "2001:db8:0:0::ab" })), "2001:db8::ab");
    assert.equal(clientIp(request({ "cf-connecting-ip": "::ffff:192.0.2.42" })), ip);
    env.TRUSTED_CLIENT_IP_HEADER = "x-real-ip";
    assert.equal(clientIp(request({ ...headers, "x-real-ip": "192.0.2.5" })), "192.0.2.5");
    env.TRUSTED_CLIENT_IP_HEADER = "x-forwarded-for";
    assert.equal(clientIp(request(headers)), "192.0.2.4");
    delete env.TRUSTED_CLIENT_IP_HEADER;
    assert.equal((await submit(submission({ "cf-connecting-ip": "" }))).status, 503);
    assert.equal(calls.length, 0);
    assert.equal((await submit(submission())).status, 403);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.body.get("remoteip"), ip);
    assert(calls[0].options.signal instanceof AbortSignal);
    action = "submit_message";
    status = 503;
    assert.equal((await submit(submission())).status, 503);
    assert.equal(calls.length, 2);
    status = 200;
    assert.equal((await submit(submission())).status, 202);
    assert.equal(calls.length, 4);
    assert.equal(JSON.parse(calls[3].options.body).p_submitter_hash, await hmacSha256(ip, env.RATE_LIMIT_SECRET));

    const list = await handler("list-messages");
    const manage = await handler("manage-messages");
    const logs = await handler("manage-admin-logs");
    const authorized = { origin, authorization: "Bearer test" };
    for (const [key, run] of [
      ["ALLOWED_ORIGINS", () => list(request(headers))],
      ["SUPABASE_SERVICE_ROLE_KEY", () => list(request(headers))],
      ["TURNSTILE_SECRET_KEY", () => submit(submission())],
      ["TURNSTILE_ALLOWED_HOSTNAMES", () => submit(submission())],
      ["RATE_LIMIT_SECRET", () => submit(submission())],
      ["MESSAGE_ADMIN_USER_IDS", () => manage(request(authorized))],
      ["MESSAGE_ADMIN_USER_IDS", () => logs(request(authorized))],
      ["ADMIN_LOG_SYNC_SECRET", () => logs(request(authorized, "POST"))]
    ]) {
      const value = env[key];
      delete env[key];
      const response = await run();
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { error: { code: "SERVER_NOT_CONFIGURED", message: "服务暂未就绪，请稍后重试。" } });
      assert(errors.at(-1).includes(key));
      if (value !== undefined) env[key] = value;
    }

    const stats = await handler("scene-stats");
    let count = "1,234";
    calls.length = 0;
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      return jsonResponse(200, { count });
    };
    assert.equal((await stats(request({}))).status, 403);
    assert.equal((await stats(request({ origin }, "OPTIONS"))).status, 204);
    assert.equal((await stats(request({ origin }, "POST"))).status, 405);
    assert.equal(calls.length, 0);
    const responses = await Promise.all([origin, preview].map(origin => stats(request({ origin }))));
    for (const [index, response] of responses.entries()) {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("Access-Control-Allow-Origin"), [origin, preview][index]);
      assert.equal(response.headers.get("Vary"), "Origin");
      assert.equal(response.headers.get("Cache-Control"), "public, max-age=300, s-maxage=600");
      const data = await response.json();
      assert.equal(data.visits, 1234);
      assert.equal(data.visitors, 1234);
    }
    assert.equal((await stats(request({ origin: "https://other.example" }))).status, 403);
    assert.equal((await stats(request({ origin }))).status, 200);
    assert.equal(calls.length, 1);
    assert(calls[0].options.signal instanceof AbortSignal);
    Date.now = () => original.now() + 600_001;
    count = "1,23";
    const malformed = await stats(request({ origin }));
    assert.equal(malformed.status, 502);
    assert.equal(malformed.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await malformed.json(), { error: "统计服务暂时不可用。" });
    count = "0";
    assert.equal((await (await stats(request({ origin }))).json()).visitors, 0);
    assert.equal(calls.length, 3);
  } finally {
    console.error = original.error;
    globalThis.fetch = original.fetch;
    Date.now = original.now;
    if (original.deno === undefined) delete globalThis.Deno;
    else globalThis.Deno = original.deno;
  }
}
