import assert from 'node:assert/strict';
import { browserProxy } from './lib/browser-runtime.mjs';

assert.equal(browserProxy({ env: {} }), undefined);
assert.deepEqual(browserProxy({ env: { HTTPS_PROXY: 'https://example.test:9443/', HTTP_PROXY: 'http://other.test' } }),
  { server: 'https://example.test:9443' });
assert.deepEqual(browserProxy({ env: { HTTP_PROXY: 'http://127.0.0.1:3128' } }), { server: 'http://127.0.0.1:3128' });
assert.deepEqual(browserProxy({ env: { HTTPS_PROXY: 'socks5://[::1]:1080' } }), { server: 'socks5://[::1]:1080' });
for (const value of ['not a server', 'file:///tmp', 'ftp://other.test', 'socks5:///bad',
  'http://user:secret@example.test', 'https://example.test/path', 'https://example.test/?token=secret', 'http://example.test#secret']) {
  const env = { HTTPS_PROXY: value, HTTP_PROXY: 'http://fallback.test' };
  assert.equal(browserProxy({ loopback: true, env }), undefined);
  assert.throws(() => browserProxy({ env }), error =>
    error.message.startsWith('PROXY_UNSUPPORTED') && !error.message.includes(value));
}
console.log('Browser proxy selection, loopback isolation and credential rejection passed.');
