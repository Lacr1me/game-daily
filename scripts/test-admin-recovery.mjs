import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PasswordRecovery } from "../admin/messages/recovery.js";

// Offline protocol fixtures. An independent instance represents the email link's new tab.
const config = { supabaseUrl: "https://offline-admin.supabase.co", supabasePublishableKey: "fixture" };
const email = "admin@example.test";
const password = "fixture-new-password";
const calls = [];
const responses = [];
const fetchMock = async (url, options) => {
  calls.push({ url: new URL(url), ...options, json: options.body && JSON.parse(options.body) });
  return await responses.shift();
};
const queue = (status = 200, json = {}) => responses.push(Response.json(json, { status }));
let pending;
const tab = () => new PasswordRecovery(config, fetchMock, async (project, change) => {
  assert.equal(project, config.supabaseUrl);
  const current = pending;
  pending = change(current);
  return current;
});

const a = tab();
await assert.rejects(a.request("invalid"), { code: "INVALID_EMAIL" });
await assert.rejects(a.exchange("no-local-verifier"), { code: "RECOVERY_EXPIRED" });
await assert.rejects(a.update(password), { code: "RECOVERY_EXPIRED" });
await assert.rejects(new PasswordRecovery(config, fetchMock).request(email), { code: "RECOVERY_STORAGE" });
assert.equal(calls.length, 0);

queue();
await a.request(" " + email + " ");
const first = calls.at(-1);
assert.equal(first.url.pathname, "/auth/v1/recover");
assert.equal(first.url.searchParams.get("redirect_to"), "https://springhues.com/admin/messages/?recovery=1");
assert.equal(first.method, "POST");
assert.deepEqual(Object.keys(pending).sort(), ["expiresAt", "verifier"]);
assert.match(pending.verifier, /^[A-Za-z0-9_-]{43}$/);
assert.deepEqual(first.json, {
  email, code_challenge_method: "s256",
  code_challenge: createHash("sha256").update(pending.verifier).digest("base64url")
});
const verifier = pending.verifier;
queue(429);
await assert.rejects(a.request(email), { code: "RECOVERY_RATE_LIMIT" });
queue(400, { error_code: "email_address_not_authorized" });
await assert.rejects(a.request(email), { code: "RECOVERY_DELIVERY" });
assert.equal(pending.verifier, verifier);
const b = tab();
queue(400, { msg: "Server details should not be shown" });
await assert.rejects(b.exchange("stale-code"), { code: "RECOVERY_EXPIRED" });
assert.equal(pending.verifier, verifier);
queue(200, { access_token: "temporary", refresh_token: "never-store" });
queue(200, { items: [] });
await b.exchange("valid-code");
assert.equal(pending, undefined);
const exchange = calls.at(-2);
assert.equal(exchange.url.pathname + exchange.url.search, "/auth/v1/token?grant_type=pkce");
assert.deepEqual(exchange.json, { auth_code: "valid-code", code_verifier: verifier });
assert.equal(calls.at(-1).method, "GET");
assert.equal(calls.at(-1).url.pathname, "/functions/v1/manage-admin-logs");
assert.equal(calls.at(-1).headers.Authorization, "Bearer temporary");
await assert.rejects(tab().exchange("valid-code"), { code: "RECOVERY_EXPIRED" });
await assert.rejects(b.update("short"), { code: "WEAK_PASSWORD" });
for (const code of ["weak_password", "same_password"]) {
  queue(422, code === "weak_password" ? { code: 422, error_code: code } : { code });
  await assert.rejects(b.update(password), { code: code.toUpperCase() });
}
queue();
queue();
assert.deepEqual(await b.update(password), { signedOut: true });
assert.equal(calls.at(-2).method, "PUT");
assert.equal(calls.at(-2).url.pathname, "/auth/v1/user");
assert.deepEqual(calls.at(-2).json, { password });
assert.equal(calls.at(-2).headers.Authorization, "Bearer temporary");
assert.equal(calls.at(-1).url.search, "?scope=global");
assert.equal(calls.at(-1).headers.Authorization, "Bearer temporary");
await assert.rejects(b.update(password), { code: "RECOVERY_EXPIRED" });

queue();
await a.request(email);
pending.expiresAt = 0;
await assert.rejects(tab().exchange("expired-code"), { code: "RECOVERY_EXPIRED" });
assert.equal(pending, undefined);
queue();
await a.request(email);
await a.cancel();
assert.equal(pending, undefined);
queue();
await a.request(email);
queue();
await b.request(email);
const latest = pending.verifier;
await a.cancel();
assert.equal(pending.verifier, latest, "旧标签取消不能作废新邮件");
queue(200, { access_token: "limited" });
queue(403);
queue();
await assert.rejects(b.exchange("wrong-account"), { code: "RECOVERY_FORBIDDEN" });
assert.equal(calls.at(-1).url.search, "?scope=local");
await assert.rejects(b.update(password), { code: "RECOVERY_EXPIRED" });

queue();
await a.request(email);
queue(200, { access_token: "deferred" });
const roles = Promise.withResolvers();
responses.push(roles.promise);
const processing = b.exchange("cancelled-while-verifying");
await new Promise(resolve => setImmediate(resolve));
queue();
await b.cancel();
roles.resolve(Response.json({ items: [] }));
await assert.rejects(processing, { code: "RECOVERY_CANCELLED" });
assert.equal(calls.at(-1).url.search, "?scope=local");
await assert.rejects(b.update(password), { code: "RECOVERY_EXPIRED" });

queue();
await a.request(email);
queue(200, { access_token: "temporary" });
queue(200, { items: [] });
await b.exchange("success");
queue();
queue(500);
assert.deepEqual(await b.update(password), { signedOut: false }, "退出失败不能把已成功的改密误报为失败");
await assert.rejects(b.update(password), { code: "RECOVERY_EXPIRED" });

assert.equal(responses.length, 0);
for (const call of calls) {
  assert.equal(call.url.origin, config.supabaseUrl);
  assert(![email, password, "temporary", "valid-code", verifier].some(value => decodeURIComponent(call.url.href).includes(value)));
  assert.equal(call.headers.apikey, config.supabasePublishableKey);
  assert.equal(call.cache, "no-store");
  assert.equal(call.referrerPolicy, "no-referrer");
  assert.equal(call.redirect, "error");
}
console.log("后台密码找回离线检查通过，覆盖同浏览器 PKCE、权限校验、失效与重发、更新密码和全局退出。");
