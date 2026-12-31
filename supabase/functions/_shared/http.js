import { isIP } from "node:net";

class ConfigurationError extends Error {}

export function readEnv(name) {
  const value = globalThis.Deno?.env?.get(name);
  if (!value) throw new ConfigurationError(`Missing required environment variable: ${name}`);
  return value;
}

export function parseCsv(value) {
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

export function allowedOrigin(request) {
  const origin = request.headers.get("origin") || "";
  const allowed = new Set(parseCsv(readEnv("ALLOWED_ORIGINS")));
  return allowed.has(origin) ? origin : null;
}

export function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}

export async function authenticatedUser(request) {
  const authorization = request.headers.get("authorization") || "";
  if (!/^Bearer\s+\S+$/u.test(authorization)) return { ok: false, status: 401, user: null };
  const response = await fetch(`${readEnv("SUPABASE_URL")}/auth/v1/user`, {
    headers: {
      apikey: readEnv("SUPABASE_SERVICE_ROLE_KEY"),
      Authorization: authorization
    }
  });
  if (!response.ok) return { ok: false, status: 401, user: null };
  const user = await response.json();
  return user?.id ? { ok: true, status: 200, user } : { ok: false, status: 401, user: null };
}

export function jsonResponse(status, body, origin, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...(origin ? corsHeaders(origin) : {}),
      ...extraHeaders
    }
  });
}

export function rejectDisallowedOrigin(request) {
  let origin = null;
  try { origin = allowedOrigin(request); } catch (error) {
    return { origin: null, response: serviceFailure(error, null) };
  }
  if (!origin) {
    return { origin: null, response: jsonResponse(403, { error: { code: "ORIGIN_NOT_ALLOWED", message: "请求来源不受信任。" } }, null) };
  }
  if (request.method === "OPTIONS") {
    return { origin, response: new Response(null, { status: 204, headers: corsHeaders(origin) }) };
  }
  return { origin, response: null };
}

export function serviceFailure(error, origin) {
  const misconfigured = error instanceof ConfigurationError;
  // 只记录受控的配置错误或异常类型，避免记录请求正文、令牌及来源 IP。
  console.error("Edge service unavailable", misconfigured ? error.message : error?.name);
  const code = misconfigured ? "SERVER_NOT_CONFIGURED" : "SERVICE_UNAVAILABLE";
  return jsonResponse(503, { error: { code, message: "服务暂未就绪，请稍后重试。" } }, origin);
}

export function withAllowedOrigin(handler) {
  return async (request) => {
    const { origin, response } = rejectDisallowedOrigin(request);
    if (response) return response;
    try {
      return await handler(request, origin);
    } catch (error) {
      return serviceFailure(error, origin);
    }
  };
}

// 部署前确认网关覆盖该头且无绕开网关的入口。托管 Supabase 默认只接受
// CF-Connecting-IP。其他代理用 TRUSTED_CLIENT_IP_HEADER 指定唯一可信头，
// 仅当最后一跳保证把真实客户端地址追加到最右侧时才能选 x-forwarded-for。
export function clientIp(request) {
  const env = globalThis.Deno?.env;
  const hosted = /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/iu.test(env?.get("SUPABASE_URL") || "");
  const header = (env?.get("TRUSTED_CLIENT_IP_HEADER") ?? (hosted ? "cf-connecting-ip" : "")).trim().toLowerCase();
  if (!["cf-connecting-ip", "x-real-ip", "x-forwarded-for"].includes(header)) {
    throw new ConfigurationError("Invalid or missing TRUSTED_CLIENT_IP_HEADER");
  }
  const raw = request.headers.get(header) || "";
  const ip = header === "x-forwarded-for" ? raw.split(",").map(part => part.trim()).filter(Boolean).at(-1) : raw.trim();
  if (!ip || ip.includes("%")) return null;
  const version = isIP(ip);
  if (!version) return null;
  if (version === 4) return ip;
  // 统一 IPv6 展开/压缩写法和 IPv4 映射地址，确保同一地址只有一个限流键。
  const canonical = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/u.exec(canonical);
  if (!mapped) return canonical;
  const high = parseInt(mapped[1], 16);
  const low = parseInt(mapped[2], 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

export async function hmacSha256(value, secret) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(value));
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function callSupabaseRpc(name, body) {
  const supabaseUrl = readEnv("SUPABASE_URL");
  const serviceRoleKey = readEnv("SUPABASE_SERVICE_ROLE_KEY");
  const response = await fetch(`${supabaseUrl}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "apikey": serviceRoleKey,
      "Authorization": `Bearer ${serviceRoleKey}`
    },
    body: JSON.stringify(body)
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { ok: response.ok, status: response.status, data, text };
}
