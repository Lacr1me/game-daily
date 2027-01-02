// node scripts/test-admin-trust.mjs — no credentials, external requests or disk storage.
import assert from "node:assert/strict";
import { AdminAuth } from "../admin/messages/client.js";

const day = 86_400_000;
const now = Date.now;
let clock = now();
Date.now = () => clock;
const config = { supabaseUrl: "https://offline-admin.supabase.co", supabasePublishableKey: "fixture" };
let tab;
const records = new Map();
const instances = [];
let storageBlocked = false;
let writesBlocked = false;
let apiStatus = 200;
let expectedToken = "refresh-fixture-0";
const calls = [];
const scopes = [];
const grant = index => ({
  user: { id: "fixture-user", email: "fixture@example.test" },
  expires_in: 3600, access_token: "access-fixture-" + index, refresh_token: "refresh-fixture-" + index
});

globalThis.sessionStorage = {
  setItem: (key, value) => tab.set(key, value), getItem: key => tab.get(key), removeItem: key => tab.delete(key)
};
// The object store copies CryptoKeys via structured clone, just like IndexedDB.
globalThis.indexedDB = {
  open() {
    const request = {
      result: {
        close() {},
        transaction() {
          const tx = {
            objectStore: () => ({
              get: key => ({ result: structuredClone(records.get(key)) }),
              put(value, key) {
                if (writesBlocked) throw new Error("quota");
                records.set(key, structuredClone(value));
                return {};
              },
              delete: key => ({ result: records.delete(key) })
            })
          };
          queueMicrotask(() => tx.oncomplete?.());
          return tx;
        }
      }
    };
    queueMicrotask(() => storageBlocked ? request.onerror() : request.onsuccess());
    return request;
  }
};
let lock = Promise.resolve();
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: {
  request(name, operation) {
    const pending = lock.then(operation);
    lock = pending.catch(() => {});
    return pending;
  }
} } });
const fetchFixture = async (url, options) => {
  assert.equal(options.method, "POST");
  assert.equal(options.headers.apikey, config.supabasePublishableKey);
  const path = new URL(url);
  if (path.pathname === "/auth/v1/logout") {
    scopes.push(path.searchParams.get("scope"));
    return new Response(null, { status: apiStatus });
  }
  assert.equal(path.searchParams.get("grant_type"), "refresh_token");
  const token = JSON.parse(options.body).refresh_token;
  assert.equal(token, expectedToken, "刷新必须使用锁内读取的最新令牌");
  if (apiStatus !== 200) return Response.json({}, { status: apiStatus });
  calls.push(token);
  const next = grant(calls.length);
  expectedToken = next.refresh_token;
  return Response.json(next);
};
function newTab() {
  tab = new Map();
  const auth = new AdminAuth(config, fetchFixture);
  auth.tab = tab;
  const persistTab = auth.persistTab.bind(auth);
  auth.persistTab = () => {
    const active = tab;
    tab = auth.tab;
    try { persistTab(); } finally { tab = active; }
  };
  instances.push(auth);
  return auth;
}
function signedIn() {
  const auth = newTab();
  auth.saveSession(grant(calls.length));
  return auth;
}
const saved = () => records.get(config.supabaseUrl);

try {
  const first = signedIn();
  assert.equal(first.trustedUntil, 0);
  assert.equal(records.size, 0);
  assert.equal(tab.size, 1);
  assert.equal(await newTab().session(), null);
  storageBlocked = true;
  await assert.rejects(first.trustDevice(), { code: "TRUST_UNAVAILABLE" });
  assert.equal(first.readSession().user.id, "fixture-user");
  storageBlocked = false;
  const deadline = await first.trustDevice();
  assert.equal(deadline, clock + 30 * day);
  assert.equal(saved().key.extractable, false);
  assert.equal(saved().key.algorithm.name, "AES-GCM");
  assert.equal(saved().iv.byteLength, 12);
  assert.deepEqual(Object.keys(saved()).sort(), ["encrypted", "id", "iv", "key", "until"]);
  assert.equal(first.tab.size, 0);

  clock += 12 * day;
  const second = newTab();
  const third = newTab();
  await Promise.all([second.session(), second.session(), third.session()]);
  assert.equal(calls.length, 2);
  assert.equal(second.trustedUntil, deadline);
  assert.equal(await third.trustDevice(), deadline);
  assert.equal(saved().until, deadline);
  assert.equal(second.tab.size + third.tab.size, 0);
  await first.session();
  assert.equal(calls.length, 3);
  const invalidated = Promise.withResolvers();
  first.onInvalidated = invalidated.resolve;
  await third.forgetDevice();
  await invalidated.promise;
  assert.equal(first.readSession(), null);
  assert.equal(third.trustedUntil, 0);
  assert.equal(third.readSession().refreshToken, expectedToken);
  assert.equal(records.size, 0);
  assert.equal(third.tab.size, 1);
  assert.equal(await newTab().session(), null);

  await third.trustDevice();
  clock += 30 * day;
  await assert.rejects(newTab().session(), { code: "SESSION_EXPIRED" });
  await lock;
  assert.equal(calls.length, 3);
  assert.equal(records.size, 0);
  assert.equal(await third.session(), null);
  await signedIn().trustDevice();
  saved().until -= day;
  await assert.rejects(newTab().session(), { code: "SESSION_EXPIRED" });
  await lock;
  assert.equal(records.size, 0, "信任截止时间是认证数据，篡改后不能复用");

  await signedIn().trustDevice();
  apiStatus = 503;
  await assert.rejects(newTab().session(), { code: "REFRESH_UNAVAILABLE" });
  assert(saved(), "临时网络错误不会清除原信任");
  apiStatus = 400;
  await assert.rejects(newTab().session(), { code: "SESSION_EXPIRED" });
  await lock;
  assert.equal(records.size, 0);
  apiStatus = 200;
  await signedIn().trustDevice();
  writesBlocked = true;
  await assert.rejects(newTab().session(), { code: "TRUST_UNAVAILABLE" });
  await lock;
  assert.equal(records.size, 0, "轮换结果不能落盘时清掉旧令牌");
  writesBlocked = false;

  const transition = signedIn();
  await Promise.all([transition.trustDevice(), transition.refresh(transition.readSession().refreshToken)]);
  const refreshedTab = newTab();
  await refreshedTab.session();
  assert.equal(refreshedTab.trustedUntil, transition.trustedUntil);
  await Promise.all([transition.forgetDevice(), transition.refresh(transition.readSession().refreshToken)]);
  assert.equal(transition.readSession().refreshToken, expectedToken);
  assert.equal(transition.trustedUntil, 0);
  assert.equal(records.size, 0);
  await transition.trustDevice();
  await newTab().forgetDevice();
  assert.equal(records.size, 0, "在密码重置页面不用恢复旧会话也能清除信任");

  const last = signedIn();
  await last.trustDevice();
  const started = Promise.withResolvers(), delayed = Promise.withResolvers();
  last.fetch = () => { started.resolve(); return delayed.promise; };
  const pending = last.refresh(last.readSession().refreshToken);
  await started.promise;
  const removed = last.clearSession();
  delayed.resolve(Response.json(grant(999)));
  await assert.rejects(pending, { code: "SESSION_CHANGED" });
  assert(await removed);
  assert.equal(await last.session(), null);
  assert.equal(records.size, 0);

  for (const method of ["signOut", "signOutEverywhere"]) {
    const auth = signedIn();
    await auth.trustDevice();
    const count = calls.length;
    clock += day;
    await auth[method]();
    assert.equal(calls.length, count + 1, "长时间闲置后须先更新过期的访问令牌再向服务端注销");
    assert.equal(await auth.session(), null);
    assert.equal(records.size, 0);
  }
  assert.deepEqual(scopes, ["local", "global"]);
  const failed = signedIn();
  await failed.trustDevice();
  apiStatus = 503;
  await assert.rejects(failed.signOutEverywhere(), { code: "SIGN_OUT_FAILED" });
  assert.equal(failed.readSession(), null);
  assert.equal(records.size, 0);
  console.log("受信任设备测试通过：固定期限、加密持久化、跨标签轮换和撤销、存储失败、服务端失效及退出并发。");
} finally {
  Date.now = now;
  for (const auth of instances) {
    clearTimeout(auth.expiryTimer);
    auth.channel?.close();
  }
}
