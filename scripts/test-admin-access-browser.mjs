// Run from the project root or dist. All requests terminate in this offline fixture.
// No real account, email, platform credential or external network access is used.
import assert from 'node:assert/strict';
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { launchCollectorBrowser } from './lib/browser-runtime.mjs';

const { values: { screenshots } } = parseArgs({ options: { screenshots: { type: 'string' } } });
if (screenshots !== undefined) {
  assert(path.isAbsolute(screenshots), '--screenshots requires an absolute directory');
  await mkdir(screenshots, { recursive: true });
}
const origin = 'https://springhues.com';
const admin = origin + '/admin/messages/';
const html = await readFile('admin/messages/index.html', 'utf8');
const supabaseUrl = html.match(/connect-src 'self' (https:\/\/[a-z0-9-]+\.supabase\.co)\b/)?.[1];
assert(supabaseUrl, 'The administrator CSP must name its Auth origin');
const config = { supabaseUrl, apiBaseUrl: supabaseUrl + '/functions/v1', supabasePublishableKey: 'sb_publishable_offline_fixture' };
const email = 'editor@example.test';
const user = { id: randomUUID(), email };
const newPassword = 'New-offline-fixture-42!';
const sha256 = data => createHash('sha256').update(data).digest();
const decode = value => Buffer.from(value, 'base64url');

function fixture() {
  const state = { errors: [], logouts: [], passwords: 0, refreshes: 0, updates: 0, assertions: 0, exchanges: 0,
    password: 'Old-offline-fixture-23!', key: null, code: randomUUID() };
  const sessions = new Map();
  function issue() {
    const session = { user, expires_in: 3600, token_type: 'bearer', access_token: randomUUID(), refresh_token: randomUUID() };
    sessions.set(session.access_token, session.refresh_token);
    return session;
  }
  function webAuthn(kind, stage, request) {
    const registering = kind === 'registration';
    const rpId = new URL(origin).hostname;
    if (stage === 'options') {
      const challenge = randomBytes(32).toString('base64url');
      const challenge_id = randomUUID();
      state.ceremony = { kind, challenge, challenge_id };
      const options = registering ? {
        challenge, rp: { id: rpId, name: 'Springhues' },
        user: { id: Buffer.from(user.id).toString('base64url'), name: email, displayName: 'Editor' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' }
      } : { challenge, rpId, userVerification: 'required' };
      return { challenge_id, expires_at: Math.floor(Date.now() / 1000) + 120, options };
    }
    const { challenge_id, credential } = request.postDataJSON();
    const { response, id, type } = credential;
    const data = decode(response.clientDataJSON);
    const client = JSON.parse(data.toString('utf8'));
    assert.equal(client.origin, origin);
    assert.equal(client.type, registering ? 'webauthn.create' : 'webauthn.get');
    assert.deepEqual(state.ceremony, { kind, challenge_id, challenge: client.challenge });
    state.ceremony = null;
    assert.equal(type, 'public-key');
    const authData = decode(response.authenticatorData);
    assert(authData.subarray(0, 32).equals(sha256(rpId)));
    assert.equal(authData[32] & 0x05, 0x05, 'WebAuthn requires both presence and user verification');
    if (registering) {
      assert(response.attestationObject && id);
      state.publicKey = createPublicKey({ key: decode(response.publicKey), format: 'der', type: 'spki' });
      state.credentialId = id;
      state.key = { id: randomUUID(), created_at: new Date().toISOString(), friendly_name: 'Windows Hello' };
      return state.key;
    }
    assert(state.key);
    assert.equal(id, state.credentialId);
    assert(verify('sha256', Buffer.concat([authData, sha256(data)]), state.publicKey, decode(response.signature)));
    state.assertions++;
    return issue();
  }
  state.route = async route => {
    const req = route.request();
    const { origin: host, pathname, searchParams } = new URL(req.url());
    const method = req.method();
    const headers = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS', 'Cache-Control': 'no-store' };
    const reply = (json, status = 200) => route.fulfill({ status, headers, json });
    const empty = () => route.fulfill({ status: 204, headers });
    try {
      if (host === origin) {
        assert.equal(method, 'GET');
        if (pathname === '/message-config.js') return await route.fulfill({ contentType: 'application/javascript',
          body: 'export const MESSAGE_CONFIG=' + JSON.stringify(config) + ';export const adminServiceConfigured=()=>true;' });
        const file = path.resolve('.' + decodeURIComponent(pathname) + (pathname.endsWith('/') ? 'index.html' : ''));
        assert(file.startsWith(process.cwd() + path.sep) && /\.(html|js|css|png|webp|svg|woff2?)$/i.test(file));
        return await route.fulfill({ path: file });
      }
      assert.equal(host, supabaseUrl);
      if (method === 'OPTIONS') return await empty();
      assert.equal(req.headers().apikey, config.supabasePublishableKey);
      if (pathname === '/auth/v1/recover') {
        assert.equal(method, 'POST');
        const body = req.postDataJSON();
        assert.equal(body.email, email);
        assert.equal(body.code_challenge_method, 's256');
        assert.match(body.code_challenge, /^[a-zA-Z0-9_-]{43}$/);
        state.challenge = body.code_challenge;
        state.redirect = searchParams.get('redirect_to');
        assert.equal(state.redirect, admin + '?recovery=1');
        return await reply({});
      }
      if (pathname === '/auth/v1/token') {
        assert.equal(method, 'POST');
        const body = req.postDataJSON();
        switch (searchParams.get('grant_type')) {
          case 'password':
            assert.equal(body.email, email);
            assert.equal(body.password, state.password);
            state.passwords++;
            break;
          case 'pkce':
            state.exchanges++;
            assert.equal(body.auth_code, state.code);
            assert.equal(sha256(body.code_verifier).toString('base64url'), state.challenge);
            if (state.expired) return await reply({ error_code: 'flow_state_expired' }, 400);
            break;
          case 'refresh_token': {
            const entry = [...sessions].find(([, token]) => token === body.refresh_token);
            assert(entry, 'Refresh must use a live, unrotated token');
            sessions.delete(entry[0]);
            state.refreshes++;
            break;
          }
          default: assert.fail('Unexpected grant');
        }
        return await reply(issue());
      }
      const ceremony = pathname.match(/^\/auth\/v1\/passkeys\/(authentication|registration)\/(options|verify)$/);
      const access = req.headers().authorization?.replace(/^Bearer /i, '');
      if (ceremony?.[1] !== 'authentication') assert(sessions.has(access), 'Missing session at ' + pathname);
      if (ceremony) {
        assert.equal(method, 'POST');
        return await reply(webAuthn(ceremony[1], ceremony[2], req));
      }
      if (pathname === '/functions/v1/manage-admin-logs') {
        assert.equal(method, 'GET');
        assert.equal(searchParams.get('kind'), 'website_change');
        if (state.unavailable) return await reply({ error: { code: 'NOT_AVAILABLE' } }, 503);
        if (state.forbidden) return await reply({ error: { code: 'FORBIDDEN' } }, 403);
        return await reply({ items: [], nextCursor: null });
      }
      if (pathname === '/auth/v1/user') {
        assert.equal(method, 'PUT');
        assert.equal(req.postDataJSON().password, newPassword);
        state.password = newPassword;
        state.updates++;
        return await reply(user);
      }
      if (pathname === '/auth/v1/logout') {
        assert.equal(method, 'POST');
        const scope = searchParams.get('scope') || 'global';
        if (scope === 'local') sessions.delete(access);
        else { assert.equal(scope, 'global'); sessions.clear(); }
        state.logouts.push(scope);
        return await empty();
      }
      if (pathname === '/auth/v1/passkeys') {
        assert.equal(method, 'GET');
        return await reply(state.key ? [state.key] : []);
      }
      assert.equal(method, 'DELETE');
      assert.equal(pathname, '/auth/v1/passkeys/' + state.key.id);
      state.key = null;
      return await empty();
    } catch (e) {
      state.errors.push(e.message);
      await route.abort().catch(() => {});
    }
  };
  return state;
}

async function snapshot(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => !document.getAnimations().some(a =>
    a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime)));
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' horizontal overflow');
  if (screenshots) await page.screenshot({ path: path.join(screenshots, 'access-' + name + '.png'), fullPage: true });
}

async function passwordLogin(page, state, trust = false) {
  await page.waitForSelector('#loginSubmit:enabled');
  await page.fill('#loginEmail', email);
  await page.fill('#loginPassword', state.password);
  assert.equal(await page.isChecked('#trustDevice'), false);
  if (trust) await page.check('#trustDevice');
  await page.click('#loginSubmit');
  await page.waitForSelector(state.forbidden || state.unavailable ? '#loginStatus[data-state=error]' : '#securityButton:enabled');
}

async function run(browser, scenario, mobile = false) {
  const state = fixture();
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block', locale: 'zh-CN',
    colorScheme: mobile ? 'dark' : 'light', reducedMotion: 'reduce',
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 } });
  context.setDefaultTimeout(9000);
  await context.route('**/*', state.route);
  context.on('page', page => {
    page.on('pageerror', e => state.errors.push(e.message));
    page.on('console', m => { if (/content[- ]security[- ]policy|\bCSP\b/i.test(m.text())) state.errors.push(m.text()); });
  });
  try {
    await scenario(context, state);
    assert.deepEqual(state.errors, []);
    console.log(scenario.name, 'offline checks passed');
  } catch (error) {
    if (state.errors.length) console.error(state.errors);
    throw error;
  } finally {
    await context.close();
  }
}

async function recovery(context, state) {
  const start = await context.newPage();
  await start.goto(admin);
  await start.click('#forgotPassword');
  await start.fill('#recoveryEmail', email);
  if (!state.expired) await snapshot(start, 'forgot');
  await start.click('#recoverySubmit');
  await start.waitForSelector('#recoveryStatus[data-state=success]');
  if (!state.expired) await snapshot(start, 'sent');
  // The actual email would open in a separate tab. It receives no opener/sessionStorage.
  const callback = await context.newPage();
  const link = state.redirect + '&code=' + state.code;
  await callback.goto(link);
  if (state.expired) {
    await callback.waitForSelector('#loginStatus[data-state=error]');
    assert.equal(state.exchanges, 1);
    assert.equal(state.updates, 0);
    assert.equal(callback.url(), admin);
    assert(await callback.isHidden('#dashboard'));
    await snapshot(callback, 'expired-link');
    return;
  }
  await callback.waitForSelector('#resetForm');
  assert.equal(callback.url(), admin);
  assert(await callback.isHidden('#dashboard'));
  await snapshot(callback, 'new-password');
  await callback.fill('#newPassword', newPassword);
  await callback.fill('#confirmPassword', 'Different-fixture-1!');
  await callback.click('#resetSubmit');
  await callback.waitForSelector('#resetStatus[data-state=error]');
  assert.equal(state.updates, 0);
  await callback.fill('#confirmPassword', newPassword);
  await callback.click('#resetSubmit');
  await callback.waitForSelector('#loginSubmit:enabled');
  assert.equal(state.updates, 1);
  assert.deepEqual(state.logouts, ['global']);
  const replay = await context.newPage();
  await replay.goto(link);
  await replay.waitForSelector('#loginStatus[data-state=error]');
  assert.equal(state.exchanges, 1, 'A consumed link must not reuse the local verifier');
  assert(await replay.isHidden('#resetForm'));
  await passwordLogin(callback, state);
}

async function expiredRecovery(context, state) {
  state.expired = true;
  await recovery(context, state);
}

async function rejectedTrust(context, state) {
  const page = await context.newPage();
  await page.goto(admin);
  state.forbidden = true;
  await passwordLogin(page, state, true);
  assert(await page.isHidden('#dashboard'));
  await page.close();
  const next = await context.newPage();
  await next.goto(admin);
  await next.waitForSelector('#loginSubmit:enabled');
  assert.equal(state.refreshes, 0, 'Forbidden accounts must not be persisted as trusted');
  state.forbidden = false;
  state.unavailable = true;
  await passwordLogin(next, state, true);
  assert(await next.isHidden('#dashboard'));
  await next.reload();
  await next.waitForSelector('#loginSubmit:enabled');
  assert.equal(state.refreshes, 0, 'A failed permission check must not enable trust');
}

async function trustedBrowser(context, state) {
  async function open(days = 0) {
    const page = await context.newPage();
    if (days) await page.clock.setFixedTime(new Date(Date.now() + days * 86_400_000));
    await page.goto(admin);
    return page;
  }
  async function inspectTrust(page) {
    await page.click('#securityButton');
    await page.waitForSelector('#forgetDevice:enabled');
  }
  const first = await open();
  await passwordLogin(first, state, true);
  await inspectTrust(first);
  await snapshot(first, 'trusted');
  await first.close();
  const restored = await open();
  await inspectTrust(restored);
  assert.equal(state.passwords, 1);
  assert(state.refreshes >= 1, 'A new tab must exchange the stored refresh token');
  await restored.click('#forgetDevice');
  await restored.waitForSelector('#forgetDevice', { state: 'hidden' });
  await restored.click('#closeSecurity');
  assert(await restored.isVisible('#dashboard'));
  const next = await open();
  await next.waitForSelector('#loginSubmit:enabled');
  await passwordLogin(next, state, true);
  await inspectTrust(next);
  await next.close();
  await restored.close();
  const later = await open(29);
  await inspectTrust(later);
  await later.close();
  const rotations = state.refreshes;
  const expired = await open(31);
  await expired.waitForSelector('#loginSubmit:enabled');
  assert.equal(state.refreshes, rotations, 'Restoring on day 29 must not extend the original 30-day deadline');
  await passwordLogin(expired, state, true);
  await inspectTrust(expired);
  await expired.click('#signOutAll');
  await expired.click('#securityConfirm button[value=confirm]');
  await expired.waitForSelector('#loginSubmit:enabled');
  assert.deepEqual(state.logouts, ['global']);
  await expired.close();
  const after = await open();
  await after.waitForSelector('#loginSubmit:enabled');
  assert.equal(state.refreshes, rotations);
}

async function passkeys(context, state) {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable', { enableUI: false });
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
    isUserVerified: true, automaticPresenceSimulation: true
  } });
  try {
    await page.goto(admin);
    await page.waitForSelector('#loginSubmit:enabled');
    await snapshot(page, 'login');
    await passwordLogin(page, state);
    await page.click('#securityButton');
    await page.click('#registerPasskey');
    const remove = page.locator('#passkeyList [data-remove-passkey]');
    await remove.waitFor();
    assert(state.key);
    await snapshot(page, 'passkeys');
    await page.click('#closeSecurity');
    await page.click('#logoutButton');
    await page.waitForSelector('#loginSubmit:enabled');
    assert.deepEqual(state.logouts, ['local']);
    await page.click('#passkeyLogin');
    await page.waitForSelector('#securityButton:enabled');
    assert.equal(state.assertions, 1);
    assert.equal(state.passwords, 1);
    await page.click('#securityButton');
    await remove.click();
    await page.waitForSelector('#securityConfirm[open]');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#securityConfirm', { state: 'hidden' });
    assert(state.key, 'Cancel must preserve the passkey');
    await remove.click();
    await page.click('#securityConfirm button[value=confirm]');
    await remove.waitFor({ state: 'hidden' });
    assert.equal(state.key, null);
    assert(await page.isVisible('#dashboard'));
  } finally {
    await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
    await cdp.send('WebAuthn.disable');
    await cdp.detach();
  }
}

const browser = await launchCollectorBrowser({ loopback: true });
try {
  await run(browser, recovery);
  await run(browser, expiredRecovery, true);
  await run(browser, rejectedTrust);
  await run(browser, trustedBrowser, true);
  await run(browser, passkeys);
} finally {
  await browser.close();
}
