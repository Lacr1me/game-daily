const SESSION_KEY = "springhues-message-admin-session";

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
    try {
      const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
      if (saved?.accessToken && saved?.refreshToken) this.currentSession = saved;
    } catch { /* 浏览器禁止存储时，仅在当前页面保持会话。 */ }
  }

  async signIn(email, password) {
    const response = await this.fetch(`${this.config.supabaseUrl}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: this.config.supabasePublishableKey, "Content-Type": "application/json" },
      body: JSON.stringify({ email: String(email || "").trim(), password: String(password || "") })
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.access_token || !data?.refresh_token) {
      throw new AdminRequestError("LOGIN_FAILED", "邮箱或密码不正确。", response.status);
    }
    return this.saveSession(data);
  }

  async session() {
    const current = this.readSession();
    if (!current) return null;
    if (current.expiresAt > Math.floor(Date.now() / 1000) + 60) return current;
    return this.refresh(current.refreshToken);
  }

  refresh(refreshToken) {
    if (!refreshToken || !this.currentSession) return Promise.resolve(null);
    // 较晚到达的 401 可能仍携带刚刚用过的刷新令牌。
    if (this.currentSession.refreshToken !== refreshToken) return Promise.resolve(this.currentSession);
    if (this.refreshPromise) return this.refreshPromise;
    const pending = this.requestRefresh(refreshToken, this.generation).finally(() => {
      if (this.refreshPromise === pending) this.refreshPromise = null;
    });
    this.refreshPromise = pending;
    return pending;
  }

  async requestRefresh(refreshToken, generation) {
    const response = await this.fetch(`${this.config.supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: this.config.supabasePublishableKey, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: refreshToken })
    });
    const data = await response.json().catch(() => null);
    this.assertCurrent(generation);
    if (response.status === 429 || response.status >= 500) {
      throw new AdminRequestError("REFRESH_UNAVAILABLE", "登录服务暂时不可用，请稍后重试。", response.status);
    }
    if (!response.ok || !data?.access_token || !data?.refresh_token) {
      this.clearSession();
      throw new AdminRequestError("SESSION_EXPIRED", "登录已过期，请重新登录。", 401);
    }
    return this.saveSession(data, { rotating: true });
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

  async signOut() {
    const current = this.readSession();
    this.clearSession();
    if (!current?.accessToken) return;
    await this.fetch(`${this.config.supabaseUrl}/auth/v1/logout`, {
      method: "POST",
      headers: { apikey: this.config.supabasePublishableKey, Authorization: `Bearer ${current.accessToken}` }
    }).catch(() => null);
  }

  saveSession(data, { rotating = false } = {}) {
    const session = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: Math.floor(Date.now() / 1000) + Number(data.expires_in || 3600),
      user: { id: data.user?.id || "", email: data.user?.email || "" }
    };
    if (!rotating) {
      this.generation++;
      this.refreshPromise = null;
    }
    this.currentSession = session;
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    } catch {
      // 存储空间不足时，不在下一次加载中复用已轮换的令牌。
      try { sessionStorage.removeItem(SESSION_KEY); } catch { /* 存储被禁用 */ }
    }
    return session;
  }

  readSession() { return this.currentSession; }

  clearSession() {
    this.generation++;
    this.currentSession = null;
    this.refreshPromise = null;
    try { sessionStorage.removeItem(SESSION_KEY); } catch { /* 存储被禁用 */ }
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
    return parseResponse(await this.auth.authorizedFetch(url, { cache: "no-store" }));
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
