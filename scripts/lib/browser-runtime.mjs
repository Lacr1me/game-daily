import { readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';

// CI can import parsers and run Node tests without installing a browser.
export async function loadPlaywright() {
  const root = path.join(homedir(), '.cache', 'codex-runtimes');
  const require = createRequire(import.meta.url);
  try {
    for (const name of await readdir(root)) {
      const bundled = path.join(root, name, 'dependencies', 'node', 'node_modules', 'playwright');
      try { require.resolve(bundled); } catch (error) {
        if (error.code === 'MODULE_NOT_FOUND') continue;
        throw error;
      }
      return require(bundled);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  throw new Error('PLAYWRIGHT_MISSING: no bundled runtime Playwright found');
}

export function browserProxy({ loopback = false, env = process.env } = {}) {
  // Local page checks must never inherit an external proxy.
  if (loopback) return undefined;
  const value = env.HTTPS_PROXY || env.HTTP_PROXY;
  if (!value) return undefined;
  const url = URL.parse(value);
  if (!url || !['http:', 'https:', 'socks5:'].includes(url.protocol) ||
      !url.hostname || url.username || url.password || url.search || url.hash ||
      (url.pathname && url.pathname !== '/')) {
    throw new Error('PROXY_UNSUPPORTED: require an existing credential-free proxy');
  }
  // URL.origin is "null" for SOCKS. Use the same host serialization for all schemes.
  return { server: url.protocol + '//' + url.host };
}

export async function launchCollectorBrowser({ loopback = false } = {}) {
  const proxy = browserProxy({ loopback });
  const { chromium } = await loadPlaywright();
  return chromium.launch({ channel: 'msedge', headless: true, ...(proxy ? { proxy } : {}) });
}
