const SESSION_KEY = "springhues-message-admin-session";
const TRUST_KEY = "springhues-admin-trust";
const TRUST_DURATION = 30 * 24 * 60 * 60 * 1000;

// 只在明确选择信任后持久化刷新令牌；同源脚本仍是安全边界。
// 每次操作等待事务提交，再释放 Web Lock。浏览器不支持时保留普通标签页登录。
function deviceRecord(project, method, value) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(TRUST_KEY, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("sessions");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction("sessions", method === "get" ? "readonly" : "readwrite");
        const store = tx.objectStore("sessions");
        const request = method === "put" ? store.put(value, project) : store[method](project);
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

function cipher(project, record) {
  return {
    name: "AES-GCM", iv: record.iv,
    additionalData: new TextEncoder().encode(JSON.stringify([project, record.id, record.until]))
  };
}

async function seal(project, record, token) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    cipher(project, { ...record, iv }), record.key, new TextEncoder().encode(token)
  );
  return { ...record, iv, encrypted };
}

async function unseal(project, record) {
  const data = await crypto.subtle.decrypt(cipher(project, record), record.key, record.encrypted);
  return new TextDecoder().decode(data);
}

function expired() {
  return new AdminRequestError("SESSION_EXPIRED", "登录已过期，请重新登录。", 401);
}

function storageError() {
  return new AdminRequestError("TRUST_UNAVAILABLE", "无法使用此浏览器的设备存储，请检查网站数据权限。");
}

export class AdminRequestError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = "AdminRequestError";
    this.code = code;
    this.status = status;
  }
}

export class AdminAuth {
  constructor(config, fetchImpl = globalThis.fetch.bind(globalThis)) {
    this.config = config;
    this.fetch = fetchImpl;
    this.refreshPromise = null;
    this.generation = 0;
    this.currentSession = null;
    this.trustedUntil = 0;
    this.trustId = null;
    this.project = config.supabaseUrl;
    this.lock = TRUST_KEY + ":" + this.project;
    this.channel = null;
    try {
      if (globalThis.indexedDB && globalThis.crypto?.subtle && globalThis.navigator?.locks?.request) {
        this.channel = new BroadcastChannel(this.lock);
        this.channel.onmessage = ({ data }) => {
          if ((data?.id && data.id === this.trustId) ||
              (data?.userId && data.userId === this.currentSession?.user.id)) {
            this.invalidate();
          }
        };
      }
    } catch { /* 禁止存储或跨标签通信时，不启用长期信任。 */ }
    try {
      const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
      if (saved?.accessToken && saved?.refreshToken) this.currentSession = saved;
    } catch { /* 浏览器禁止存储时，仅在当前页面保持会话。 */ }
    this.restorePending = Boolean(this.channel && !this.currentSession);
  }

  get canTrust() { return Boolean(this.channel); }

  async signIn(email, password) {
    const generation = this.generation;
    const response = await this.fetch(`${this.config.supabaseUrl}/auth/v1/token?grant_type=password`, {
      method: "POST",
      signal: AbortSignal.timeout(20_000),
      redirect: "error",
      headers: { apikey: this.config.supabasePublishableKey, "Content-Type": "application/json" },
      body: JSON.stringify({ email: String(email || "").trim(), password: String(password || "") })
    });
    const data = await response.json().catch(() => null);
    this.assertCurrent(generation);
    if (!response.ok || !data?.access_token || !data?.refresh_token) {
      throw new AdminRequestError("LOGIN_FAILED", "邮箱或密码不正确。", response.status);
    }
    return this.saveSession(data);
  }

  async session() {
    if (this.restorePending) {
      this.restorePending = false;
      return this.refresh(null, { restore: true });
    }
    const current = this.readSession();
    if (!current) return this.refreshPromise;
    if (this.trustedUntil && this.trustedUntil <= Date.now()) {
      this.invalidate();
      return null;
    }
    if (current.expiresAt > Math.floor(Date.now() / 1000) + 60) return current;
    return this.refresh(current.refreshToken);
  }

  refresh(refreshToken, { restore = false } = {}) {
    if (!restore && (!refreshToken || !this.currentSession)) return Promise.resolve(null);
    const generation = this.generation;
    // 较晚到达的 401 可能仍携带刚刚用过的刷新令牌。
    if (refreshToken && this.currentSession?.refreshToken !== refreshToken) return Promise.resolve(this.currentSession);
    if (this.refreshPromise) return this.refreshPromise;
    // 在锁内决定刷新路径，避免勾选或取消信任时沿用旧令牌。
    const rotate = async () => {
      this.assertCurrent(generation);
      if (restore || this.trustId) return this.refreshTrusted(generation);
      const data = await this.requestRefresh(this.currentSession.refreshToken, generation);
      this.assertCurrent(generation);
      return this.saveSession(data, { rotating: true });
    };
    const operation = this.channel ? navigator.locks.request(this.lock, rotate) : rotate();
    const pending = operation.finally(() => {
      if (this.refreshPromise === pending) this.refreshPromise = null;
    });
    this.refreshPromise = pending;
    return pending;
  }

  async requestRefresh(refreshToken, generation) {
    const response = await this.fetch(`${this.config.supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: this.config.supabasePublishableKey, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: refreshToken }),
      signal: AbortSignal.timeout(15_000)
    }).catch(() => null);
    this.assertCurrent(generation);
    if (!response || response.status === 429 || response.status >= 500) {
      throw new AdminRequestError("REFRESH_UNAVAILABLE", "登录服务暂时不可用，请稍后重试。", response?.status);
    }
    const data = await response.json().catch(() => null);
    this.assertCurrent(generation);
    if (!response.ok || !data?.access_token || !data?.refresh_token) {
      this.clearSession();
      throw expired();
    }
    return data;
  }

  async refreshTrusted(generation) {
    // 锁内重读，其他标签可能已轮换了令牌。每次重新打开都须向服务端换取新会话。
    const record = await deviceRecord(this.project, "get").catch(() => { throw storageError(); });
    this.assertCurrent(generation);
    if (!record || (this.trustId && this.trustId !== record.id)) {
      if (!this.trustId) return null;
      this.clearSession();
      throw expired();
    }
    this.trustId = record.id;
    const valid = Number.isSafeInteger(record.until) && record.until > Date.now() &&
      record.until <= Date.now() + TRUST_DURATION;
    const token = valid && await unseal(this.project, record).catch(() => null);
    this.assertCurrent(generation);
    if (!token) {
      this.clearSession();
      throw expired();
    }
    const data = await this.requestRefresh(token, generation);
    this.assertCurrent(generation);
    try {
      const next = await seal(this.project, record, data.refresh_token);
      this.assertCurrent(generation);
      await deviceRecord(this.project, "put", next);
    } catch {
      this.assertCurrent(generation);
      this.clearSession();
      throw storageError();
    }
    this.assertCurrent(generation);
    if (record.until <= Date.now()) {
      this.clearSession();
      throw expired();
    }
    this.setDeadline(record.until);
    return this.saveSession(data, { rotating: true });
  }

  setDeadline(until) {
    clearTimeout(this.expiryTimer);
    this.trustedUntil = until;
    if (!until) return;
    // 浏览器定时器单次上限小于 30 天，分段复核固定的截止时间。
    this.expiryTimer = setTimeout(() => {
      if (Date.now() >= until) this.invalidate();
      else this.setDeadline(until);
    }, Math.min(until - Date.now(), 2_000_000_000));
  }

  async trustDevice() {
    if (!this.channel) throw storageError();
    if (!this.currentSession) throw expired();
    if (this.trustedUntil) return this.trustedUntil;
    const generation = this.generation;
    if (this.refreshPromise) await this.refreshPromise;
    return navigator.locks.request(this.lock, async () => {
      this.assertCurrent(generation);
      if (this.trustedUntil) return this.trustedUntil;
      const old = await deviceRecord(this.project, "get");
      const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      const id = crypto.randomUUID();
      const until = Date.now() + TRUST_DURATION;
      this.assertCurrent(generation);
      const record = await seal(this.project, { id, until, key }, this.currentSession.refreshToken);
      this.assertCurrent(generation);
      await deviceRecord(this.project, "put", record);
      if (old) this.channel.postMessage({ id: old.id });
      if (generation !== this.generation) {
        await deviceRecord(this.project, "delete");
        this.assertCurrent(generation);
      }
      this.trustId = id;
      this.setDeadline(until);
      this.persistTab();
      return until;
    }).catch(error => { throw error instanceof AdminRequestError ? error : storageError(); });
  }

  // 取消信任后仅本标签继续使用最新令牌，其他标签立即丢弃旧会话。
  async forgetDevice() {
    if (!this.channel) return;
    const generation = this.generation;
    await navigator.locks.request(this.lock, async () => {
      this.assertCurrent(generation);
      const record = await deviceRecord(this.project, "get");
      if (this.trustId && record?.id !== this.trustId) {
        this.invalidate();
        throw expired();
      }
      const token = this.trustId && await unseal(this.project, record);
      this.assertCurrent(generation);
      if (record) {
        await deviceRecord(this.project, "delete");
        this.channel.postMessage({ id: record.id });
      }
      this.assertCurrent(generation);
      this.trustId = null;
      this.restorePending = false;
      this.setDeadline(0);
      if (token && this.currentSession) this.currentSession.refreshToken = token;
      this.persistTab();
    }).catch(error => { throw error instanceof AdminRequestError ? error : storageError(); });
  }

  invalidate() {
    this.clearSession();
    this.onInvalidated?.();
  }

  assertCurrent(generation) {
    if (generation !== this.generation) throw new AdminRequestError("SESSION_CHANGED", "登录状态已更新。");
  }

  async authorizedFetch(url, options = {}, retry = true) {
    const generation = this.generation;
    const session = await this.session();
    this.assertCurrent(generation);
    if (!session) throw new AdminRequestError("SESSION_REQUIRED", "请先登录后台。", 401);
    const response = await this.fetch(url, {
      ...options,
      headers: {
        Accept: "application/json",
        apikey: this.config.supabasePublishableKey,
        Authorization: `Bearer ${session.accessToken}`,
        ...(options.headers || {})
      }
    });
    this.assertCurrent(generation);
    if (response.status === 401 && retry) {
      await this.refresh(session.refreshToken);
      this.assertCurrent(generation);
      return this.authorizedFetch(url, options, false);
    }
    return response;
  }

  signOut() { return this.endSession("local"); }

  signOutEverywhere() { return this.endSession("global"); }

  async endSession(scope) {
    let current = this.readSession();
    if (current && current.expiresAt <= Math.floor(Date.now() / 1000) + 30) {
      const generation = this.generation;
      const fresh = await this.session().catch(() => null);
      if (this.currentSession) this.assertCurrent(generation);
      if (fresh) current = fresh;
    }
    const removed = this.clearSession();
    if (scope === "global" && current?.user.id) this.channel?.postMessage({ userId: current.user.id });
    const response = current?.accessToken && await this.fetch(`${this.config.supabaseUrl}/auth/v1/logout?scope=${scope}`, {
      method: "POST",
      headers: { apikey: this.config.supabasePublishableKey, Authorization: `Bearer ${current.accessToken}` },
      signal: AbortSignal.timeout(15_000)
    }).catch(() => null);
    if (!await removed) throw storageError();
    if (current && !response?.ok) {
      throw new AdminRequestError("SIGN_OUT_FAILED", "本机已退出，服务端撤销未确认。请重新登录后再试。");
    }
  }

  saveSession(data, { rotating = false } = {}) {
    const session = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: Math.floor(Date.now() / 1000) + Number(data.expires_in || 3600),
      user: { id: data.user?.id || "", email: data.user?.email || "" }
    };
    if (!rotating) this.clearSession();
    this.currentSession = session;
    this.persistTab();
    return session;
  }

  persistTab() {
    try {
      if (this.trustId || !this.currentSession) sessionStorage.removeItem(SESSION_KEY);
      else sessionStorage.setItem(SESSION_KEY, JSON.stringify(this.currentSession));
    } catch {
      // 存储空间不足时，不在下一次加载中复用已轮换的令牌。
      try { sessionStorage.removeItem(SESSION_KEY); } catch { /* 存储被禁用 */ }
    }
  }

  readSession() { return this.currentSession; }

  clearSession() {
    const id = this.trustId;
    this.generation++;
    this.restorePending = false;
    this.trustId = null;
    this.setDeadline(0);
    this.currentSession = null;
    this.refreshPromise = null;
    this.persistTab();
    if (!id) return Promise.resolve(true);
    this.channel.postMessage({ id });
    return navigator.locks.request(this.lock, async () => {
      const record = await deviceRecord(this.project, "get");
      if (record?.id === id) await deviceRecord(this.project, "delete");
      return true;
    }).catch(() => false);
  }
}

export class AdminMessagesApi {
  constructor(config, auth) {
    this.endpoint = `${config.apiBaseUrl}/manage-messages`;
    this.auth = auth;
  }

  async list({ status = "pending", cursor = "", limit = 20 } = {}) {
    const url = new URL(this.endpoint);
    url.searchParams.set("status", status);
    url.searchParams.set("limit", String(Math.min(Math.max(limit, 1), 50)));
    if (cursor) url.searchParams.set("cursor", cursor);
    return parseResponse(await this.auth.authorizedFetch(url, { cache: "no-store" }));
  }

  async update(input) {
    return parseResponse(await this.auth.authorizedFetch(this.endpoint, {
      method: "PATCH",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }));
  }
}

export class AdminLogsApi {
  constructor(config, auth) {
    this.endpoint = `${config.apiBaseUrl}/manage-admin-logs`;
    this.auth = auth;
  }

  async list({ kind, cursor = "", limit = 20 } = {}) {
    const url = new URL(this.endpoint);
    url.searchParams.set("kind", kind);
    url.searchParams.set("limit", String(Math.min(Math.max(limit, 1), 50)));
    if (cursor) url.searchParams.set("cursor", cursor);
    return parseResponse(await this.auth.authorizedFetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) }));
  }
}

async function parseResponse(response) {
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = data?.error || {};
    throw new AdminRequestError(error.code || "REQUEST_FAILED", error.message || "请求失败，请稍后重试。", response.status);
  }
  return data || {};
}
