// 仅用合成的浏览器和 Auth 响应。绝不向外发送凭据或调用本机验证器。
import assert from "node:assert/strict";
import { AdminPasskeys } from "../admin/messages/passkeys.js";
import { AdminAuth, AdminRequestError } from "../admin/messages/client.js?v=20270101-access1";

const origin = "https://springhues.com";
const config = { supabaseUrl: "https://fixture.invalid", supabasePublishableKey: "test-key" };
const id = "f783f0b3-e4cc-4615-a5a5-83f11ac7b173";
const metadata = { id, friendly_name: "测试设备", created_at: "2027-01-01T01:00:00Z" };
const session = { user: { id: "editor" }, access_token: "fixture-access", refresh_token: "fixture-refresh" };
const credential = { type: "public-key", id: "fixture", response: { clientDataJSON: "e30" } };
const challenge = (registration, domain = "springhues.com") => ({
  challenge_id: "challenge-id",
  expires_at: Math.floor(Date.now() / 1000) + 300,
  options: {
    challenge: "YWJj",
    ...(registration ? {
      rp: { id: domain, name: "Springhues" }, user: { id: "dXNlcg" }, authenticatorSelection: { userVerification: "preferred" }
    } : { rpId: domain, userVerification: "preferred" })
  }
});

const previous = new Map();
function stub(key, value) {
  previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { value, configurable: true });
}

const requests = [];
const replies = [];
function request(authorized, url, options) {
  requests.push({ authorized, url, method: options.method, body: options.body && JSON.parse(options.body), headers: options.headers });
  const result = replies.shift();
  if (result instanceof Error) return Promise.reject(result);
  return Promise.resolve(result);
}
const auth = {
  generation: 1,
  assertCurrent: AdminAuth.prototype.assertCurrent,
  fetch: request.bind(null, false),
  authorizedFetch: request.bind(null, true)
};
const api = new AdminPasskeys(config, auth);
const prompts = [];
let outcome = () => ({ type: "public-key", toJSON: () => credential });
const prompt = async (action, { publicKey }) => {
  prompts.push({ action, publicKey });
  return outcome();
};
const malformed = () => new Response("not json", { status: 500 });
const parseOptions = options => ({ ...options, challenge: Uint8Array.of(97, 98, 99) });
try {
  assert.equal(api.supported(), false);
  stub("isSecureContext", true);
  stub("location", { origin });
  stub("navigator", { credentials: { create: prompt.bind(null, "create"), get: prompt.bind(null, "get") } });
  await assert.rejects(api.signIn(), /浏览器/);
  stub("PublicKeyCredential", class {
    static parseRequestOptionsFromJSON = parseOptions;
    static parseCreationOptionsFromJSON = parseOptions;
    toJSON() { return credential; }
  });
  location.origin = "https://springhues.com.invalid";
  assert.equal(api.supported(), false);
  await assert.rejects(api.register(), AdminRequestError);
  assert.equal(requests.length, 0);
  location.origin = origin;
  assert.equal(api.supported(), true);

  replies.push(Response.json(challenge(false)), Response.json(session));
  assert.deepEqual(await api.signIn(), session);
  assert.equal(prompts[0].action, "get");
  assert.equal(prompts[0].publicKey.userVerification, "required");
  assert.equal(prompts[0].publicKey.timeout, 120_000);
  assert.deepEqual(prompts[0].publicKey.challenge, Uint8Array.of(97, 98, 99));
  replies.push(Response.json(challenge(true)), Response.json(metadata));
  assert.deepEqual(await api.register(), metadata);
  assert.equal(prompts[1].action, "create");
  assert.equal(prompts[1].publicKey.authenticatorSelection.userVerification, "required");
  assert.equal(prompts[1].publicKey.authenticatorSelection.residentKey, "required");
  assert.equal(prompts[1].publicKey.hints[0], "client-device");
  replies.push(Response.json([metadata]), new Response(null, { status: 204 }));
  assert.deepEqual(await api.list(), [metadata]);
  await api.remove(id);
  const base = config.supabaseUrl + "/auth/v1/passkeys";
  assert.deepEqual(requests.map(r => [r.authorized, r.method, r.url]), [
    [false, "POST", base + "/authentication/options"], [false, "POST", base + "/authentication/verify"],
    [true, "POST", base + "/registration/options"], [true, "POST", base + "/registration/verify"],
    [true, "GET", base], [true, "DELETE", base + "/" + id]
  ]);
  for (const i of [0, 1]) assert.equal(requests[i].headers.apikey, config.supabasePublishableKey);
  for (const i of [1, 3]) assert.deepEqual(requests[i].body, { challenge_id: "challenge-id", credential });
  await assert.rejects(api.remove("../user"), AdminRequestError);
  assert.equal(requests.length, 6);

  replies.push(Response.json(challenge(false, "other.example")), Response.json(challenge(true, "com")));
  await assert.rejects(api.signIn(), /域名/);
  await assert.rejects(api.register(), /域名/);
  assert.equal(prompts.length, 2);
  for (const [error, expected] of [["NotAllowedError", /取消|超时/], ["AbortError", /取消/],
    ["InvalidStateError", /已.*绑定/], ["NotSupportedError", /支持|可用/]]) {
    outcome = () => { throw new DOMException("synthetic", error); };
    replies.push(Response.json(challenge(true)));
    const count = requests.length;
    await assert.rejects(api.register(), expected);
    assert.equal(requests.length, count + 1);
  }
  replies.push(Response.json({ error_code: "webauthn_challenge_expired" }, { status: 400 }),
    Response.json({ code: "passkey_disabled" }, { status: 400 }), malformed(), new DOMException("synthetic", "TimeoutError"),
    Response.json({}, { status: 401 }), new AdminRequestError("SESSION_CHANGED", "登录状态已更新。"));
  await assert.rejects(api.signIn(), /过期/);
  await assert.rejects(api.signIn(), /未启用/);
  await assert.rejects(api.signIn(), AdminRequestError);
  await assert.rejects(api.signIn(), /超时/);
  await assert.rejects(api.list(), { name: "AdminRequestError", status: 401 });
  await assert.rejects(api.list(), { code: "SESSION_CHANGED" });

  outcome = () => { auth.generation++; return { type: "public-key", toJSON: () => credential }; };
  replies.push(Response.json(challenge(true)));
  await assert.rejects(api.register(), { code: "SESSION_CHANGED" });
  assert.equal(requests.at(-1).url, base + "/registration/options");
  assert.equal(replies.length, 0);
  console.log("管理员通行密钥测试通过，覆盖注册、登录、列表、移除、来源、用户验证、错误与会话切换。");
} finally {
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
}
