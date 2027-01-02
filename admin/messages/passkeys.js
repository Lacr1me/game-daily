import { AdminRequestError } from "./client.js?v=20270101-access1";

// 与 Supabase Auth 的 WebAuthn 设置一致。切勿按当前网址推断 RP 或允许预览域名。
const RP_ID = "springhues.com";
const onSite = () => globalThis.isSecureContext === true
  && globalThis.location?.origin === "https://" + RP_ID
  && globalThis.self === globalThis.top;

const serviceErrors = new Map([
  ["passkey_disabled", "本站尚未启用通行密钥，请使用邮箱登录。"],
  ["too_many_passkeys", "通行密钥数量已达上限，请先移除不用的密钥。"],
  ["webauthn_credential_exists", "这枚通行密钥已经绑定。"],
  ["webauthn_credential_not_found", "这枚通行密钥未绑定或已移除，请使用邮箱登录。"],
  ["webauthn_challenge_not_found", "验证已结束，请重试。"],
  ["webauthn_challenge_expired", "验证已过期，请重试。"],
  ["webauthn_verification_failed", "通行密钥验证失败，请重试或使用邮箱登录。"]
]);

const invalidData = () => new AdminRequestError("PASSKEY_RESPONSE", "通行密钥服务返回异常，请稍后重试。");

function browserError(error) {
  switch (error?.name) {
    case "AbortError":
    case "NotAllowedError":
      return new AdminRequestError("PASSKEY_CANCELED", "验证已取消或超时。请确认已设置 Windows Hello 或其他通行密钥。");
    case "InvalidStateError":
      return new AdminRequestError("PASSKEY_EXISTS", "此设备已绑定通行密钥。");
    case "SecurityError":
      return new AdminRequestError("PASSKEY_ORIGIN", "请直接打开 springhues.com 的后台使用通行密钥。");
    case "NotSupportedError":
    case "ConstraintError":
      return new AdminRequestError("PASSKEY_UNAVAILABLE", "没有可用的验证方式，请设置 Windows Hello 或使用支持身份验证的安全密钥。");
    default:
      return new AdminRequestError("PASSKEY_FAILED", "无法完成通行密钥验证，请重试或使用邮箱登录。");
  }
}

export class AdminPasskeys {
  constructor(config, auth) {
    this.url = config.supabaseUrl + "/auth/v1/passkeys";
    this.apikey = config.supabasePublishableKey;
    this.auth = auth;
  }

  supported() {
    const key = globalThis.PublicKeyCredential;
    return onSite()
      && typeof key?.parseCreationOptionsFromJSON === "function"
      && typeof key.parseRequestOptionsFromJSON === "function"
      && typeof key.prototype?.toJSON === "function"
      && typeof globalThis.navigator?.credentials?.create === "function"
      && typeof globalThis.navigator?.credentials?.get === "function";
  }

  async request(path, method, body) {
    if (!onSite()) throw browserError({ name: "SecurityError" });
    const options = {
      method, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20_000),
      headers: { apikey: this.apikey, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    };
    let response;
    try {
      // 登录只传可公开的项目标识；注册和管理必须走当前用户的会话。
      response = path.startsWith("/authentication/")
        ? await this.auth.fetch(this.url + path, options)
        : await this.auth.authorizedFetch(this.url + path, options);
    } catch (error) {
      if (error instanceof AdminRequestError) throw error;
      if (error.name === "TimeoutError") throw new AdminRequestError("PASSKEY_TIMEOUT", "连接通行密钥服务超时，请重试。");
      throw new AdminRequestError("PASSKEY_NETWORK", "无法连接通行密钥服务，请检查网络后重试。");
    }
    if (response.ok && method === "DELETE") return;
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const code = data?.error_code || data?.code;
      const message = serviceErrors.get(code)
        || (response.status === 429 ? "操作过于频繁，请稍后重试。" : "通行密钥操作失败，请重试或使用邮箱登录。");
      throw new AdminRequestError(code || "PASSKEY_REQUEST", message, response.status);
    }
    if (!data) throw invalidData();
    return data;
  }

  async verify(register) {
    if (!onSite()) throw browserError({ name: "SecurityError" });
    if (!this.supported()) {
      throw new AdminRequestError("PASSKEY_UNSUPPORTED", "当前浏览器不支持通行密钥，请更新浏览器或使用邮箱登录。");
    }
    const generation = this.auth.generation;
    const path = register ? "/registration" : "/authentication";
    const challenge = await this.request(path + "/options", "POST", register ? {} : { gotrue_meta_security: {} });
    this.auth.assertCurrent(generation);
    const { challenge_id, options } = challenge;
    if (!challenge_id || !options?.challenge) throw invalidData();
    if ((register ? options.rp?.id : options.rpId) !== RP_ID) {
      throw new AdminRequestError("PASSKEY_RP", "通行密钥域名与本站不符，已停止验证。");
    }
    let credential;
    try {
      // 设备优先提示 Windows Hello 等内置验证器，保留手机或安全密钥供用户选择。
      const publicKey = register
        ? PublicKeyCredential.parseCreationOptionsFromJSON(options)
        : PublicKeyCredential.parseRequestOptionsFromJSON(options);
      publicKey.hints = ["client-device"];
      publicKey.timeout = Math.min(publicKey.timeout || 120_000, 120_000);
      if (register) {
        publicKey.authenticatorSelection = {
          ...publicKey.authenticatorSelection, residentKey: "required", requireResidentKey: true, userVerification: "required"
        };
      } else {
        publicKey.userVerification = "required";
      }
      const result = register
        ? await navigator.credentials.create({ publicKey })
        : await navigator.credentials.get({ publicKey });
      credential = result?.toJSON();
    } catch (error) {
      throw browserError(error);
    }
    if (!credential) throw browserError({ name: "AbortError" });
    this.auth.assertCurrent(generation);
    const data = await this.request(path + "/verify", "POST", { challenge_id, credential });
    this.auth.assertCurrent(generation);
    return data;
  }

  async signIn() {
    const data = await this.verify(false);
    if (!data.access_token || !data.refresh_token || !data.user?.id) throw invalidData();
    return data;
  }

  async register() {
    const data = await this.verify(true);
    if (!data.id) throw invalidData();
    return data;
  }

  async list() {
    const data = await this.request("", "GET");
    if (!Array.isArray(data)) throw invalidData();
    return data;
  }

  async remove(id) {
    if (typeof id !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) throw invalidData();
    await this.request("/" + id, "DELETE");
  }
}
