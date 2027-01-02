import { adminServiceConfigured, MESSAGE_CONFIG } from "../../message-config.js";
import { AdminAuth, AdminLogsApi, AdminMessagesApi, AdminRequestError } from "./client.js?v=20270101-access1";
import { AdminPasskeys } from "./passkeys.js?v=20270101-access1";
import { PasswordRecovery } from "./recovery.js?v=20270101-access1";

const loginPanel = document.querySelector("#loginPanel");
const loginForm = document.querySelector("#loginForm");
const loginStatus = document.querySelector("#loginStatus");
const email = document.querySelector("#loginEmail");
const password = document.querySelector("#loginPassword");
const toggle = document.querySelector("#passwordToggle");
const submit = document.querySelector("#loginSubmit");
const loginLabel = document.querySelector("#loginLabel");
const withdrawDialog = document.querySelector("#withdrawDialog");
const dashboard = document.querySelector("#dashboard");
const sessionEmail = document.querySelector("#sessionEmail");
const logoutButton = document.querySelector("#logoutButton");
const adminTabs = document.querySelector("#adminTabs");
const filterBar = document.querySelector("#filterBar");
const queueStatus = document.querySelector("#queueStatus");
const list = document.querySelector("#adminMessageList");
const loadMore = document.querySelector("#adminLoadMore");
const websiteDateNav = document.querySelector("#websiteDateNav");
const websiteDateLatest = document.querySelector("#websiteDateLatest");
const websiteDateNewer = document.querySelector("#websiteDateNewer");
const websiteDateOlder = document.querySelector("#websiteDateOlder");
const websiteDateButtons = document.querySelector("#websiteDateButtons");
const WEBSITE_LOG_PAGE_SIZE = 7;

const configured = adminServiceConfigured();
const auth = configured ? new AdminAuth(MESSAGE_CONFIG) : null;
const api = configured ? new AdminMessagesApi(MESSAGE_CONFIG, auth) : null;
const logsApi = configured ? new AdminLogsApi(MESSAGE_CONFIG, auth) : null;
let activeStatus = "pending";
let nextCursor = null;
let loading = false;
let messagesLoaded = false;
const logStates = {
  website: createLogState("website_change", "#websiteChangesPanel", "#websiteChangesStatus", "#websiteChangesList"),
  maintenance: createLogState("maintenance", "#maintenancePanel", "#maintenanceStatus", "#maintenanceList", "#maintenanceLoadMore")
};
logStates.website.pages = [];
logStates.website.pageIndex = -1;

const byId = id => document.querySelector("#" + id);
const trust = byId("trustDevice");
const passkeyLogin = byId("passkeyLogin");
const forgot = byId("forgotPassword");
const recoveryForm = byId("recoveryForm");
const recoveryEmail = byId("recoveryEmail");
const recoveryStatus = byId("recoveryStatus");
const resetForm = byId("resetForm");
const resetStatus = byId("resetStatus");
const securityButton = byId("securityButton");
const security = byId("securityDialog");
const confirmSecurity = byId("securityConfirm");
const securityStatus = byId("securityStatus");
const sessionStatus = byId("sessionStatus");
const keyList = byId("passkeyList");
const recovery = configured ? new PasswordRecovery(MESSAGE_CONFIG) : null;
const passkeys = configured ? new AdminPasskeys(MESSAGE_CONFIG, auth) : null;

const pageUrl = new URL(document.URL);
const recoveryLink = pageUrl.searchParams.get("recovery") === "1";
const recoveryCode = recoveryLink ? pageUrl.searchParams.get("code") : null;
if (recoveryLink || pageUrl.searchParams.has("code") || /(?:access_token|error_description)=/.test(pageUrl.hash)) {
  history.replaceState(null, "", pageUrl.pathname);
}
// <base> 指向站点根目录，不把回调参数保留在跳转链接内。
const skip = document.querySelector(".sd-skip");
if (skip) skip.href = new URL("#main", document.URL).href;

if (!configured) {
  setStatus(loginStatus, "后台登录尚未完成部署配置。", "error");
} else {
  auth.onInvalidated = () => showLogin("登录已失效，请重新登录。", "error");
  if (recoveryLink) startReset(recoveryCode);
  else auth.session().then(session => session ? openDashboard(session) : showLogin()).catch(error => {
    if (error.code !== "SESSION_CHANGED") showLogin(failure(error), "error");
  });
}

function failure(error) {
  return error instanceof AdminRequestError ? error.message : "连接失败，请检查网络后重试。";
}

function displayPassword(visible) {
  password.type = visible ? "text" : "password";
  toggle.setAttribute("aria-pressed", String(visible));
}

function loginBusy(busy, key = false) {
  loginForm.setAttribute("aria-busy", String(busy));
  submit.disabled = toggle.disabled = forgot.disabled = passkeyLogin.disabled = busy;
  trust.disabled = busy || !auth?.canTrust;
  if (!busy && !auth?.canTrust) trust.title = "当前浏览器不支持持久登录，仍可正常登录。";
  email.readOnly = password.readOnly = busy;
  loginLabel.textContent = busy && !key ? "正在登录…" : "登录后台";
}

toggle.addEventListener("click", () => displayPassword(password.type === "password"));
loginForm.addEventListener("input", (event) => {
  event.target.removeAttribute("aria-invalid");
  event.target.removeAttribute("aria-describedby");
  if (configured && !submit.disabled) setStatus(loginStatus, "", "");
});

loginForm.addEventListener("submit", event => {
  event.preventDefault();
  if (!configured || submit.disabled) return;
  const invalid = [email, password].find(field => !field.validity.valid);
  if (invalid) {
    invalid.setAttribute("aria-invalid", "true");
    invalid.setAttribute("aria-describedby", "loginStatus");
    setStatus(loginStatus, invalid === email ? "请输入有效的邮箱地址。" : "请输入密码。", "error");
    invalid.focus();
    return;
  }
  signIn(false);
});
passkeyLogin.addEventListener("click", () => signIn(true));

async function signIn(key) {
  if (!configured || submit.disabled) return;
  const remember = trust.checked;
  loginBusy(true, key);
  displayPassword(false);
  setStatus(loginStatus, key ? "请在系统窗口中确认身份。" : "", "loading");
  try {
    const session = key ? auth.saveSession(await passkeys.signIn()) : await auth.signIn(email.value, password.value);
    await openDashboard(session, remember);
  } catch (error) {
    if (error.code === "SESSION_CHANGED") return;
    loginBusy(false);
    setStatus(loginStatus, failure(error), "error");
    if (key) return passkeyLogin.focus();
    password.setAttribute("aria-describedby", "loginStatus");
    password.focus();
    password.select();
  }
}

function showForm(form) {
  for (const item of [loginForm, recoveryForm, resetForm]) item.hidden = item !== form;
}

forgot.addEventListener("click", () => {
  displayPassword(false);
  password.value = "";
  recoveryEmail.value = email.value;
  showForm(recoveryForm);
  setStatus(recoveryStatus, "", "");
  byId("recoverySubmit").disabled = false;
  recoveryEmail.focus();
});

byId("backToLogin").addEventListener("click", () => {
  showForm(loginForm);
  email.value = recoveryEmail.value;
  setStatus(loginStatus, "", "");
  email.focus();
});

recoveryForm.addEventListener("submit", async event => {
  event.preventDefault();
  const send = byId("recoverySubmit");
  if (!configured || send.disabled) return;
  send.disabled = recoveryEmail.readOnly = byId("backToLogin").disabled = true;
  setStatus(recoveryStatus, "正在申请重置邮件…", "loading");
  try {
    await recovery.request(recoveryEmail.value);
    setStatus(recoveryStatus, "如果邮箱已获授权，你将收到重置邮件。请在当前浏览器中打开链接。", "success");
    send.textContent = "重新发送";
  } catch (error) {
    setStatus(recoveryStatus, failure(error), "error");
  } finally {
    send.disabled = recoveryEmail.readOnly = byId("backToLogin").disabled = false;
  }
});

async function startReset(code) {
  setStatus(loginStatus, "正在核对重置链接…", "loading");
  try {
    await recovery.exchange(code);
    showForm(resetForm);
    byId("resetSubmit").disabled = false;
    byId("newPassword").focus();
  } catch (error) {
    showLogin(failure(error), "error");
  }
}

byId("cancelReset").addEventListener("click", async () => {
  byId("resetSubmit").disabled = true;
  resetForm.reset();
  await recovery.cancel().catch(() => {});
  showLogin("已取消重置。");
});

resetForm.addEventListener("submit", async event => {
  event.preventDefault();
  const save = byId("resetSubmit");
  if (!configured || save.disabled) return;
  const next = byId("newPassword"), again = byId("confirmPassword");
  if (next.value !== again.value) {
    setStatus(resetStatus, "两次输入的密码不一致。", "error");
    again.focus();
    return;
  }
  save.disabled = byId("cancelReset").disabled = next.readOnly = again.readOnly = true;
  setStatus(resetStatus, "正在保存…", "loading");
  try {
    const { signedOut } = await recovery.update(next.value);
    resetForm.reset();
    const forgotten = await auth.forgetDevice().then(() => true, () => false);
    await auth.clearSession();
    if (signedOut && forgotten) showLogin("密码已更新，请使用新密码登录。");
    else showLogin("密码已更新。设备退出未全部确认，请重新登录后选择「退出所有设备」。", "error");
  } catch (error) {
    if (error.code === "RECOVERY_EXPIRED") {
      resetForm.reset();
      showLogin(failure(error), "error");
    } else setStatus(resetStatus, failure(error), "error");
  } finally {
    save.disabled = byId("cancelReset").disabled = next.readOnly = again.readOnly = false;
  }
});

async function logout(everywhere) {
  logoutButton.disabled = securityButton.disabled = true;
  try {
    if (everywhere) await auth.signOutEverywhere();
    else await auth.signOut();
    showLogin(everywhere ? "已退出所有设备。" : "已退出登录。");
  } catch (error) {
    showLogin(failure(error), "error");
  } finally {
    logoutButton.disabled = false;
  }
}
logoutButton.addEventListener("click", () => logout(false));

function updateTrust() {
  byId("forgetDevice").hidden = !auth.trustedUntil;
  byId("trustStatus").textContent = auth.trustedUntil
    ? "此浏览器已受信任，至北京时间 " + formatBeijingTime(auth.trustedUntil) + "。"
    : "本次登录仅保留在当前标签页。";
}

function confirmAction(title, description, action) {
  byId("securityConfirmTitle").textContent = title;
  byId("securityConfirmNote").textContent = description;
  confirmSecurity.returnValue = "cancel";
  confirmSecurity.addEventListener("close", () => {
    if (confirmSecurity.returnValue === "confirm" && security.open) action();
  }, { once: true });
  confirmSecurity.showModal();
}

let operation = 0;
async function securityAction(label, action) {
  const ticket = ++operation;
  const controls = security.querySelectorAll("button:not(#closeSecurity)");
  controls.forEach(button => { button.disabled = true; });
  setStatus(securityStatus, label, "loading");
  try {
    const done = await action(ticket);
    if (ticket === operation) setStatus(securityStatus, done || "", "success");
  } catch (error) {
    if (ticket !== operation) return;
    if (error.status === 401) handleAdminError(error, securityStatus);
    else setStatus(securityStatus, failure(error), "error");
  } finally {
    if (ticket === operation) controls.forEach(button => { button.disabled = false; });
  }
}

async function showKeys(ticket) {
  const keys = await passkeys.list();
  if (ticket !== operation) return;
  keyList.replaceChildren();
  for (const key of keys) {
    const row = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = key.friendly_name || "通行密钥";
    if (key.created_at) label.textContent += " · " + formatBeijingTime(key.created_at);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "text-action";
    remove.dataset.removePasskey = key.id;
    remove.textContent = "移除";
    remove.setAttribute("aria-label", "移除" + label.textContent);
    remove.addEventListener("click", () => confirmAction("移除通行密钥？",
      label.textContent + " 将无法再登录此账号。设备上保存的密钥需要在系统设置中单独删除。",
      () => securityAction("正在移除…", async id => {
        await passkeys.remove(key.id);
        await showKeys(id);
        byId("registerPasskey").focus();
        return "通行密钥已移除。";
      })));
    row.append(label, remove);
    keyList.append(row);
  }
  if (!keys.length) {
    const empty = document.createElement("li");
    empty.textContent = "尚未添加通行密钥。";
    keyList.append(empty);
  }
}

securityButton.addEventListener("click", () => {
  updateTrust();
  keyList.replaceChildren();
  security.showModal();
  securityAction("正在读取通行密钥…", showKeys);
});
byId("closeSecurity").addEventListener("click", () => security.close());
security.addEventListener("close", () => {
  operation++;
  keyList.replaceChildren();
  security.querySelectorAll("button").forEach(button => { button.disabled = false; });
});
byId("forgetDevice").addEventListener("click", () => securityAction("正在取消信任…", async () => {
  await auth.forgetDevice();
  updateTrust();
  return "已取消信任。关闭此标签页后需重新登录。";
}));
byId("registerPasskey").addEventListener("click", () => securityAction("请在系统窗口中确认身份。", async id => {
  await passkeys.register();
  await showKeys(id);
  return "通行密钥已添加。下次可直接选择通行密钥登录。";
}));
byId("signOutAll").addEventListener("click", () => confirmAction("退出所有设备？",
  "已登录的设备将无法续期，现有访问权限可能保留到当前令牌到期。已绑定的通行密钥会保留。",
  () => securityAction("正在退出…", () => logout(true))));

adminTabs.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-tab]");
  if (button) activateTab(button.dataset.tab);
});

adminTabs.addEventListener("keydown", (event) => {
  if (!new Set(["ArrowLeft", "ArrowRight", "Home", "End"]).has(event.key)) return;
  const tabs = [...adminTabs.querySelectorAll('[role="tab"]')];
  const current = tabs.indexOf(document.activeElement);
  let next = current;
  if (event.key === "Home") next = 0;
  else if (event.key === "End") next = tabs.length - 1;
  else next = (current + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  event.preventDefault();
  tabs[next].focus();
  activateTab(tabs[next].dataset.tab);
});

filterBar.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-status]");
  if (!button || button.dataset.status === activeStatus || loading) return;
  activeStatus = button.dataset.status;
  updateFilters();
  loadMessages({ reset: true });
});

function updateFilters() {
  filterBar.querySelectorAll("button").forEach(item => {
    item.setAttribute("aria-pressed", String(item.dataset.status === activeStatus));
  });
}

loadMore.addEventListener("click", () => loadMessages());
websiteDateLatest.addEventListener("click", () => {
  if (logStates.website.pages.length) showWebsitePage(0);
  else loadWebsitePage({ reset: true });
});
websiteDateNewer.addEventListener("click", () => {
  if (logStates.website.pageIndex > 0) showWebsitePage(logStates.website.pageIndex - 1);
});
websiteDateOlder.addEventListener("click", () => loadOlderWebsitePage());

async function openDashboard(session, remember = false) {
  const generation = auth.generation;
  securityButton.disabled = true;
  setStatus(sessionStatus, "", "");
  setStatus(loginStatus, "正在确认管理权限…", "loading");
  await loadWebsitePage({ reset: true });
  if (generation !== auth.generation) return;
  if (!logStates.website.loaded) {
    // 身份验证成功仍需确认后台权限，网络错误不能视作授权。
    await auth.clearSession();
    showLogin("暂时无法确认管理权限，请稍后重新登录。", "error");
    return;
  }
  if (remember) {
    try { await auth.trustDevice(); }
    catch (error) {
      if (generation !== auth.generation) return;
      setStatus(sessionStatus, failure(error), "error");
    }
  }
  if (generation !== auth.generation) return;
  securityButton.disabled = false;
  loginForm.reset();
  displayPassword(false);
  loginPanel.hidden = true;
  dashboard.hidden = false;
  sessionEmail.textContent = session.user.email || "管理员";
  activateTab("website", { load: false });
  document.querySelector("#dashboardTitle").focus();
}

function showLogin(message = "", state = "success") {
  if (confirmSecurity.open) confirmSecurity.close("cancel");
  if (security.open) security.close();
  securityButton.disabled = true;
  keyList.replaceChildren();
  showForm(loginForm);
  trust.checked = false;
  password.value = "";
  if (withdrawDialog.open) withdrawDialog.close("cancel");
  dashboard.hidden = true;
  loginPanel.hidden = false;
  loginBusy(false);
  displayPassword(false);
  activeStatus = "pending";
  updateFilters();
  sessionEmail.textContent = "";
  list.replaceChildren();
  loadMore.hidden = true;
  setStatus(queueStatus, "", "");
  nextCursor = null;
  messagesLoaded = false;
  for (const state of Object.values(logStates)) resetLogState(state);
  setStatus(loginStatus, message, message ? state : "");
  if (message) email.focus();
}

function activateTab(name, { load = true } = {}) {
  if (!new Set(["website", "maintenance", "messages"]).has(name)) return;
  adminTabs.querySelectorAll("button[data-tab]").forEach((button) => {
    const selected = button.dataset.tab === name;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    document.querySelector(`#${button.getAttribute("aria-controls")}`).hidden = !selected;
  });
  if (!load) return;
  if (name === "messages" && !messagesLoaded) loadMessages({ reset: true });
  else if (name === "website" && !logStates.website.loaded) loadWebsitePage({ reset: true });
  else if (name === "maintenance" && !logStates.maintenance.loaded) loadLogs(logStates.maintenance, { reset: true });
}

async function loadMessages({ reset = false } = {}) {
  if (loading) return;
  loading = true;
  loadMore.disabled = true;
  filterBar.setAttribute("aria-busy", "true");
  if (reset) {
    list.replaceChildren();
    nextCursor = null;
  }
  setStatus(queueStatus, reset ? "正在读取审核队列…" : "正在读取更多留言…", "loading");
  try {
    const result = await api.list({ status: activeStatus, cursor: nextCursor, limit: 20 });
    result.items.forEach((item) => list.append(createMessageCard(item)));
    nextCursor = result.nextCursor;
    messagesLoaded = true;
    loadMore.textContent = "加载更多";
    loadMore.hidden = !nextCursor;
    setStatus(queueStatus, list.children.length ? `共显示 ${list.children.length} 条留言` : "当前筛选下没有留言。", "success");
  } catch (error) {
    if (!handleAdminError(error, queueStatus)) {
      loadMore.textContent = "重试";
      loadMore.hidden = false;
    }
  } finally {
    loading = false;
    loadMore.disabled = false;
    filterBar.setAttribute("aria-busy", "false");
  }
}

function createMessageCard(item) {
  const article = document.createElement("article");
  article.className = "admin-message-card";
  article.tabIndex = -1;
  article.dataset.id = item.id;

  const heading = document.createElement("header");
  const identity = document.createElement("div");
  const nickname = document.createElement("h3");
  const createdAt = document.createElement("time");
  const badge = document.createElement("span");
  nickname.textContent = item.nickname;
  createdAt.dateTime = item.createdAt;
  createdAt.textContent = formatBeijingTime(item.createdAt);
  badge.className = "sd-tag";
  badge.dataset.status = item.status;
  badge.textContent = statusLabel(item.status);
  identity.append(nickname, createdAt);
  heading.append(identity, badge);

  const content = document.createElement("p");
  content.className = "admin-message-content";
  content.textContent = item.content;

  const replyLabel = document.createElement("label");
  const replyTitle = document.createElement("span");
  const replyCounter = document.createElement("small");
  const textarea = document.createElement("textarea");
  replyTitle.textContent = "Springhues 回复";
  replyCounter.textContent = `${Array.from(item.reply?.content || "").length}/500`;
  textarea.maxLength = 500;
  textarea.className = "sd-input";
  textarea.rows = 4;
  textarea.value = item.reply?.content || "";
  textarea.addEventListener("input", () => { replyCounter.textContent = `${Array.from(textarea.value).length}/500`; });
  replyLabel.className = "sd-field";
  replyLabel.append(replyTitle, replyCounter, textarea);

  const actions = document.createElement("div");
  actions.className = "admin-card-actions";
  actions.append(
    actionButton("保存回复", "save-reply", () => {
      if (!textarea.value.trim()) {
        setStatus(cardStatus, "请填写回复内容。", "error");
        textarea.focus();
        return;
      }
      updateCard(article, { id: item.id, reply: textarea.value });
    }),
    actionButton("撤回回复", "withdraw-reply", () => {
      withdrawDialog.returnValue = "cancel";
      withdrawDialog.addEventListener("close", () => {
        if (withdrawDialog.returnValue === "confirm" && article.isConnected) {
          updateCard(article, { id: item.id, reply: null });
        }
      }, { once: true });
      withdrawDialog.showModal();
    }, !item.reply),
    actionButton("批准", "approve", () => updateCard(article, { id: item.id, status: "approved" }), item.status === "approved"),
    actionButton("拒绝", "reject", () => updateCard(article, { id: item.id, status: "rejected" }), item.status === "rejected"),
    actionButton("恢复待审核", "pending", () => updateCard(article, { id: item.id, status: "pending" }), item.status === "pending")
  );
  const cardStatus = document.createElement("p");
  cardStatus.className = "admin-status card-status";
  cardStatus.setAttribute("role", "status");
  cardStatus.setAttribute("aria-live", "polite");
  article.append(heading, content, replyLabel, actions, cardStatus);
  return article;
}

function createLogState(kind, panelSelector, statusSelector, listSelector, loadMoreSelector) {
  const state = {
    kind,
    panel: document.querySelector(panelSelector),
    status: document.querySelector(statusSelector),
    list: document.querySelector(listSelector),
    loadMore: loadMoreSelector ? document.querySelector(loadMoreSelector) : null,
    cursor: null,
    loading: false,
    loaded: false
  };
  state.loadMore?.addEventListener("click", () => loadLogs(state));
  return state;
}

function resetLogState(state) {
  state.list.replaceChildren();
  state.cursor = null;
  state.loading = false;
  state.loaded = false;
  if (state.loadMore) state.loadMore.hidden = true;
  if (state.kind === "website_change") {
    state.pages = [];
    state.pageIndex = -1;
    websiteDateButtons.replaceChildren();
    websiteDateNav.hidden = true;
  }
  setStatus(state.status, "", "");
}

async function loadLogs(state, { reset = false } = {}) {
  if (state.loading) return;
  state.loading = true;
  state.loadMore.disabled = true;
  if (reset) {
    state.list.replaceChildren();
    state.cursor = null;
  }
  setStatus(state.status, reset ? "正在读取日志…" : "正在读取更多日志…", "loading");
  try {
    const result = await logsApi.list({ kind: state.kind, cursor: state.cursor, limit: 20 });
    result.items.forEach((item) => state.list.append(createLogCard(item)));
    state.cursor = result.nextCursor;
    state.loaded = true;
    state.loadMore.textContent = "加载更多";
    state.loadMore.hidden = !state.cursor;
    setStatus(state.status, state.list.children.length ? `共显示 ${state.list.children.length} 条日志` : "目前没有日志。", "success");
  } catch (error) {
    if (!handleAdminError(error, state.status)) {
      state.loadMore.textContent = "重试";
      state.loadMore.hidden = false;
    }
  } finally {
    state.loading = false;
    state.loadMore.disabled = false;
  }
}

async function loadWebsitePage({ reset = false, cursor = "" } = {}) {
  const state = logStates.website;
  if (state.loading) return;
  state.loading = true;
  setWebsiteNavigationBusy(true);
  if (reset) {
    state.list.replaceChildren();
    state.pages = [];
    state.pageIndex = -1;
  }
  setStatus(state.status, "正在读取日志…", "loading");
  try {
    const result = await logsApi.list({ kind: state.kind, cursor, limit: WEBSITE_LOG_PAGE_SIZE });
    const page = { items: result.items, cursor, nextCursor: result.nextCursor };
    if (reset) state.pages = [page];
    else state.pages.push(page);
    state.pageIndex = state.pages.length - 1;
    state.loaded = true;
    renderWebsitePage(page);
  } catch (error) {
    if (!handleAdminError(error, state.status)) websiteDateNav.hidden = false;
  } finally {
    state.loading = false;
    setWebsiteNavigationBusy(false);
  }
}

function loadOlderWebsitePage() {
  const state = logStates.website;
  if (state.loading || state.pageIndex < 0) return;
  if (state.pageIndex < state.pages.length - 1) return showWebsitePage(state.pageIndex + 1);
  const cursor = state.pages[state.pageIndex]?.nextCursor;
  if (cursor) loadWebsitePage({ cursor });
}

function showWebsitePage(index) {
  const state = logStates.website;
  if (!state.pages[index]) return;
  state.pageIndex = index;
  renderWebsitePage(state.pages[index]);
}

function renderWebsitePage(page) {
  const state = logStates.website;
  state.list.replaceChildren();
  websiteDateButtons.replaceChildren();
  page.items.forEach((item, index) => {
    const date = beijingDateKey(item.occurredAt);
    state.list.append(createLogCard(item));
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = formatNavigationDate(date);
    button.dataset.date = date;
    button.setAttribute("aria-current", index === 0 ? "date" : "false");
    button.addEventListener("click", () => focusWebsiteLog(date, button));
    websiteDateButtons.append(button);
  });
  websiteDateNav.hidden = page.items.length === 0;
  websiteDateNewer.disabled = state.pageIndex === 0;
  websiteDateLatest.disabled = state.pageIndex === 0;
  websiteDateOlder.disabled = !page.nextCursor && state.pageIndex === state.pages.length - 1;
  setStatus(
    state.status,
    page.items.length ? `第 ${state.pageIndex + 1} 批，共显示 ${page.items.length} 天日志` : "目前没有日志。",
    "success"
  );
}

function focusWebsiteLog(date, selectedButton) {
  websiteDateButtons.querySelectorAll("button").forEach((button) => {
    const selected = button === selectedButton;
    button.setAttribute("aria-current", selected ? "date" : "false");
  });
  const card = [...logStates.website.list.children].find((item) => item.dataset.logDate === date);
  if (!card) return;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  card.scrollIntoView({ behavior: reduced ? "instant" : "smooth", block: "start" });
  card.focus({ preventScroll: true });
}

function setWebsiteNavigationBusy(busy) {
  websiteDateNav.querySelectorAll("button").forEach((button) => { button.disabled = busy || button.disabled; });
  if (!busy && logStates.website.pages.length) {
    const page = logStates.website.pages[logStates.website.pageIndex];
    websiteDateNewer.disabled = logStates.website.pageIndex === 0;
    websiteDateLatest.disabled = logStates.website.pageIndex === 0;
    websiteDateOlder.disabled = !page?.nextCursor && logStates.website.pageIndex === logStates.website.pages.length - 1;
    websiteDateButtons.querySelectorAll("button").forEach((button) => { button.disabled = false; });
  } else if (!busy) {
    websiteDateLatest.disabled = false;
  }
}

function createLogCard(item) {
  const article = document.createElement("article");
  article.className = "admin-log-card";
  article.tabIndex = -1;
  if (item.kind === "website_change") article.dataset.logDate = beijingDateKey(item.occurredAt);

  const header = document.createElement("header");
  const identity = document.createElement("div");
  const title = document.createElement("h3");
  const time = document.createElement("time");
  const badge = document.createElement("span");
  title.textContent = item.title;
  time.dateTime = item.occurredAt;
  time.textContent = formatBeijingTime(item.occurredAt);
  badge.className = "sd-tag";
  badge.dataset.status = item.status;
  badge.textContent = logStatusLabel(item.status);
  identity.append(title, time);
  header.append(identity);
  if (item.kind === "maintenance") header.append(badge);

  const summary = item.kind === "website_change" ? createLogItemList(item.summary) : document.createElement("p");
  summary.className = item.kind === "website_change" ? "admin-log-items" : "admin-log-summary";
  if (item.kind !== "website_change") summary.textContent = item.summary;

  article.append(header, summary);

  if (item.kind === "maintenance") {
    const source = document.createElement("p");
    source.className = "admin-log-source";
    source.textContent = `来源：${sourceLabel(item.source)}`;
    article.append(source);
  }

  if (item.kind === "maintenance" && item.metadata && Object.keys(item.metadata).length) {
    const details = document.createElement("details");
    const detailsTitle = document.createElement("summary");
    const content = document.createElement("pre");
    detailsTitle.textContent = "查看安全详情";
    content.textContent = JSON.stringify(item.metadata, null, 2);
    details.append(detailsTitle, content);
    article.append(details);
  }
  return article;
}

function createLogItemList(value) {
  const list = document.createElement("ul");
  const items = String(value || "").split(/\r?\n/u)
    .map((line) => line.replace(/^\s*[•*-]\s*/u, "").trim())
    .filter(Boolean);
  (items.length ? items : ["当天无修改"]).forEach((text) => {
    const item = document.createElement("li");
    item.textContent = text;
    list.append(item);
  });
  return list;
}

function actionButton(label, variant, action, disabled = false) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = variant === "save-reply" ? "sd-btn" : "sd-chip";
  button.dataset.action = variant;
  button.textContent = label;
  button.disabled = disabled;
  button.dataset.defaultDisabled = String(disabled);
  button.addEventListener("click", action);
  return button;
}

async function updateCard(article, input) {
  const status = article.querySelector(".card-status");
  const action = document.activeElement?.dataset.action;
  setCardBusy(article, true);
  setStatus(status, "正在保存…", "loading");
  try {
    const result = await api.update(input);
    if (!article.isConnected) return;
    const restoreFocus = document.activeElement === document.body || article.contains(document.activeElement);
    if (activeStatus !== "all" && result.item.status !== activeStatus) {
      const next = article.nextElementSibling || article.previousElementSibling;
      article.remove();
      if (restoreFocus) (next || filterBar.querySelector('[aria-pressed="true"]')).focus();
      setStatus(queueStatus, list.children.length ? `共显示 ${list.children.length} 条留言` : "当前筛选下没有留言。", "success");
    } else {
      const replacement = createMessageCard(result.item);
      article.replaceWith(replacement);
      setStatus(replacement.querySelector(".card-status"), input.reply === null ? "回复已撤回。" : "已保存。", "success");
      const control = replacement.querySelector(`[data-action="${action}"]:enabled`);
      if (restoreFocus) (control || replacement).focus({ preventScroll: true });
    }
  } catch (error) {
    setCardBusy(article, false);
    handleAdminError(error, status);
  }
}

function setCardBusy(article, busy) {
  article.setAttribute("aria-busy", String(busy));
  article.querySelectorAll("button, textarea").forEach((control) => {
    control.disabled = busy || control.dataset.defaultDisabled === "true";
  });
}

function handleAdminError(error, target) {
  if (error?.code === "SESSION_CHANGED") return true;
  if (error instanceof AdminRequestError && (error.status === 401 || error.status === 403)) {
    auth.clearSession();
    showLogin(error.status === 403 ? "当前账号没有管理权限，请使用管理员账号重新登录。" : "登录已过期，请重新登录。", "error");
    return true;
  }
  setStatus(target, error?.message || "操作失败，请稍后重试。", "error");
  return false;
}

function setStatus(element, message, state) {
  element.textContent = message;
  if (state) element.dataset.state = state; else delete element.dataset.state;
}

function statusLabel(status) {
  return { pending: "待审核", approved: "已批准", rejected: "已拒绝" }[status] || status;
}

function logStatusLabel(status) {
  return { info: "记录", success: "成功", warning: "警告", failure: "失败" }[status] || status;
}

function sourceLabel(source) {
  return {
    github_pages: "网站部署",
    nightly_summary: "夜间定稿",
    initial_import: "历史导入",
    health_check: "健康检查",
    daily_publish: "日报发布",
    publish_readiness: "发布准备",
    rerun: "失败补跑",
    data_correction: "数据修正",
    local_cleanup: "本地产物维护",
    daily_operations: "日报维护"
  }[source] || source;
}

function formatBeijingTime(value) {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "long", day: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false
  }).format(new Date(value));
}

function beijingDateKey(value) {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date(value));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function formatNavigationDate(date) {
  const [, month, day] = date.split("-");
  return `${Number(month)}月${Number(day)}日`;
}
