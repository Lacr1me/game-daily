import { AdminRequestError } from "./client.js?v=20270101-access1";

const REDIRECT = "https://springhues.com/admin/messages/?recovery=1";
const MAIL_WINDOW = 30 * 60_000;
const UPDATE_WINDOW = 15 * 60_000;
const expired = () => new AdminRequestError("RECOVERY_EXPIRED", "链接无效或已过期，请在申请重置的浏览器中打开最新邮件，或重新申请。");
const storageError = () => new AdminRequestError("RECOVERY_STORAGE", "请允许此网站存储数据后重新申请，并用同一浏览器打开邮件。");

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// 邮件通常在另一个标签页打开。每个项目只保留最近一次申请的 PKCE 校验串，
// 不存邮箱、授权码、密码或恢复会话。条件删除避免旧回调清除较新的申请。
function pendingRecord(project, change) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("springhues-admin-recovery", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("requests");
    open.onerror = open.onblocked = () => reject(storageError());
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction("requests", "readwrite");
        const store = tx.objectStore("requests");
        const request = store.get(project);
        let current;
        request.onsuccess = () => {
          current = request.result;
          const next = change(current);
          if (next === current) return;
          if (next) store.put(next, project);
          else store.delete(project);
        };
        tx.oncomplete = () => resolve(current);
        tx.onabort = () => reject(storageError());
      } catch { reject(storageError()); }
      finally { db.close(); }
    };
  }).catch(() => { throw storageError(); });
}

export class PasswordRecovery {
  #token = null;
  #issued = null;
  #generation = 0;

  constructor(config, fetchImpl = globalThis.fetch.bind(globalThis), record = pendingRecord) {
    this.config = config;
    this.fetch = fetchImpl;
    this.record = change => record(config.supabaseUrl, change);
  }

  async #send(path, method, body, token) {
    const { supabaseUrl, supabasePublishableKey } = this.config;
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(supabaseUrl) || !supabasePublishableKey) {
      throw new AdminRequestError("RECOVERY_CONFIG", "找回密码尚未完成配置。");
    }
    const headers = { apikey: supabasePublishableKey };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body) headers["Content-Type"] = "application/json";
    try {
      return await this.fetch(supabaseUrl + path, {
        method, headers, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
        redirect: "error", signal: AbortSignal.timeout(20_000), body: body && JSON.stringify(body)
      });
    } catch {
      throw new AdminRequestError("RECOVERY_NETWORK", "暂时无法连接登录服务，请稍后重试。");
    }
  }

  #assertCurrent(generation) {
    if (generation !== this.#generation) throw new AdminRequestError("RECOVERY_CANCELLED", "已取消密码重置。");
  }

  async request(email) {
    const address = String(email || "").trim();
    if (!/^[^\s@]+@[^\s@]+$/.test(address)) throw new AdminRequestError("INVALID_EMAIL", "请输入有效的邮箱地址。");
    if (!globalThis.crypto?.subtle) throw new AdminRequestError("RECOVERY_BROWSER", "请使用支持安全连接的新版浏览器。");
    const generation = ++this.#generation;
    // 发信前确认能保存校验串。限流等失败不覆盖上一封仍可用的邮件。
    await this.record(value => value?.expiresAt > Date.now() ? value : undefined);
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    this.#assertCurrent(generation);
    const response = await this.#send(`/auth/v1/recover?redirect_to=${encodeURIComponent(REDIRECT)}`, "POST", {
      email: address, code_challenge: base64url(new Uint8Array(digest)), code_challenge_method: "s256"
    });
    this.#assertCurrent(generation);
    if (response.status === 429) throw new AdminRequestError("RECOVERY_RATE_LIMIT", "邮件发送过于频繁，请稍后再试。");
    if (response.status === 400 || response.status === 422) {
      const data = await response.json().catch(() => null);
      if ((data?.error_code || data?.code) === "email_address_not_authorized") {
        throw new AdminRequestError("RECOVERY_DELIVERY", "当前发信服务无法投递到这个邮箱。请检查项目的 SMTP 配置。");
      }
    }
    if (!response.ok) throw new AdminRequestError("RECOVERY_SEND", "无法发送重置邮件，请稍后再试或检查邮件配置。");
    this.#issued = verifier;
    await this.record(() => ({ verifier, expiresAt: Date.now() + MAIL_WINDOW }));
    this.#assertCurrent(generation);
  }

  async exchange(code) {
    if (typeof code !== "string" || !code || code.length > 2048 || /\s/.test(code)) throw expired();
    const generation = ++this.#generation;
    const pending = await this.record(value => value?.expiresAt > Date.now() ? value : undefined);
    this.#assertCurrent(generation);
    if (!pending?.verifier || !(pending.expiresAt > Date.now())) throw expired();
    const response = await this.#send("/auth/v1/token?grant_type=pkce", "POST", {
      auth_code: code, code_verifier: pending.verifier
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || typeof data?.access_token !== "string" || !data.access_token) throw expired();
    // 只在服务端成功兑换后消费校验串，错误/过时链接不可作废新申请。
    const token = data.access_token;
    try {
      const consumed = await this.record(value => value?.verifier === pending.verifier ? undefined : value);
      this.#assertCurrent(generation);
      if (consumed?.verifier !== pending.verifier || consumed.expiresAt <= Date.now()) throw expired();
      this.#issued = null;
      const access = await this.#send("/functions/v1/manage-admin-logs?kind=website_change&limit=1", "GET", undefined, token);
      this.#assertCurrent(generation);
      if (access.status === 403) throw new AdminRequestError("RECOVERY_FORBIDDEN", "此账号没有后台管理权限。");
      if (access.status === 401) throw expired();
      if (!access.ok) throw new AdminRequestError("RECOVERY_CHECK", "暂时无法确认管理员权限，请稍后重新申请。");
      this.#token = { value: token, expiresAt: Date.now() + Math.min(UPDATE_WINDOW, Number(data.expires_in || 3600) * 1000) };
    } catch (error) {
      await this.#logout(token, "local");
      throw error;
    }
  }

  async update(password) {
    const session = this.#token;
    if (!session || !(session.expiresAt > Date.now())) {
      this.#token = null;
      throw expired();
    }
    if (typeof password !== "string" || Array.from(password).length < 8) {
      throw new AdminRequestError("WEAK_PASSWORD", "新密码至少需要 8 个字符。");
    }
    const response = await this.#send("/auth/v1/user", "PUT", { password }, session.value);
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      const code = data?.error_code ?? data?.code;
      if (code === "same_password") throw new AdminRequestError("SAME_PASSWORD", "新密码不能与原密码相同。");
      if (code === "weak_password") throw new AdminRequestError("WEAK_PASSWORD", "请使用更长、更难猜的新密码。");
      if (response.status === 401 || response.status === 403) {
        this.#token = null;
        throw expired();
      }
      throw new AdminRequestError("RECOVERY_UPDATE", "暂时无法更新密码，请稍后再试。");
    }
    this.#token = null;
    return { signedOut: await this.#logout(session.value, "global") };
  }

  async #logout(token, scope) {
    try { return (await this.#send(`/auth/v1/logout?scope=${scope}`, "POST", undefined, token)).ok; }
    catch { return false; }
  }

  async cancel() {
    this.#generation++;
    const session = this.#token;
    const issued = this.#issued;
    this.#token = null;
    this.#issued = null;
    if (session) await this.#logout(session.value, "local");
    else if (issued) await this.record(value => value?.verifier === issued ? undefined : value);
  }
}
