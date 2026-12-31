import { jsonResponse, withAllowedOrigin } from "../_shared/http.js";
import { parseCount } from "../_shared/validation.js";

const COUNTER = "https://springhues.goatcounter.com/counter/TOTAL.json";
const CACHE_MS = 600_000;
const CACHE_HEADERS = { "Cache-Control": "public, max-age=300, s-maxage=600" };

async function fetchCounts() {
  const response = await fetch(COUNTER, {
    headers: { "User-Agent": "springhues-scene" },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw new Error(`Counter returned HTTP ${response.status}`);
  const data = await response.json();
  const visits = parseCount(data?.count);
  if (visits === null) throw new Error("Invalid counter value");
  // count_unique 是兼容旧客户端的别名，可能省略。
  const visitors = parseCount(data.count_unique) ?? visits;
  return { visits, visitors, updated: new Date().toISOString() };
}

// 每个实例只保存公开计数。跨来源共享数据与并发请求，每次按本次来源生成响应头。
let cached: ReturnType<typeof fetchCounts> | undefined;
let expiresAt = 0;

function counts() {
  if (!cached || Date.now() >= expiresAt) {
    expiresAt = Date.now() + CACHE_MS;
    cached = fetchCounts().catch((error) => {
      cached = undefined;
      throw error;
    });
  }
  return cached;
}

Deno.serve(withAllowedOrigin(async (request: Request, origin: string) => {
  if (request.method !== "GET") {
    return jsonResponse(405, { error: "仅支持 GET。" }, origin, { Allow: "GET, OPTIONS" });
  }
  try {
    return jsonResponse(200, await counts(), origin, CACHE_HEADERS);
  } catch (error) {
    console.error("scene-stats unavailable", error);
    return jsonResponse(502, { error: "统计服务暂时不可用。" }, origin);
  }
}));
