// Local Edge only. Run from the repository root with optional --screenshots=<absolute directory>.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { launchCollectorBrowser } from './lib/browser-runtime.mjs';

const { values: { screenshots } } = parseArgs({ options: { screenshots: { type: 'string' } } });
if (screenshots !== undefined) {
  assert(path.isAbsolute(screenshots), '--screenshots requires an absolute directory');
  await mkdir(screenshots, { recursive: true });
}

// This synthetic origin also acts as the mock API. Nothing is forwarded to the network.
const origin = 'https://offline-admin.supabase.co';
const email = 'editor@example.test';
const password = 'offline-only';
const config = {
  supabaseUrl: origin, apiBaseUrl: origin + '/functions/v1', supabasePublishableKey: 'sb_publishable_fixture'
};
const dates = Array.from({ length: 8 }, (_, i) => '2026-12-' + (31 - i));
const changes = dates.map((date, i) => ({
  id: String(i), kind: 'website_change', occurredAt: date + 'T16:00:00+08:00',
  title: ['切片小店加入四季切换', '更新留言簿与回复提醒', '优化日报归档导航', '整理作品墙图片'][i % 4],
  summary: '调整手机端的阅读间距，让较长的标题也能完整显示。\n更新首页入口，保留原有收藏与主题偏好。',
  source: 'github_pages', status: 'success', metadata: {}
}));

function fixture() {
  const messages = ['pending', 'approved', 'rejected'].map((status, i) => ({
    id: '00000000-0000-4000-8000-00000000000' + i, status, createdAt: changes[i].occurredAt,
    nickname: ['小满', '山间来信', '木舟'][i], reply: null,
    content: ['很喜欢小店的冬季场景。可以记住上次选择的季节吗？', '谢谢分享 <em>游戏日报</em>，在手机上也很好读。', '请帮忙确认一下下载入口。'][i]
  }));
  const state = { patches: [], logins: 0, logouts: 0, forbidden: false, errors: [] };
  state.route = async route => {
    const req = route.request();
    const url = new URL(req.url());
    const { pathname, searchParams } = url;
    const reply = (json, status = 200) => route.fulfill({ status, json });
    try {
      assert.equal(url.origin, origin);
      if (pathname === '/message-config.js') {
        return await route.fulfill({ contentType: 'application/javascript',
          body: 'export const MESSAGE_CONFIG=' + JSON.stringify(config) + ';export const adminServiceConfigured=()=>true;' });
      }
      if (!/^\/(?:auth|functions)\/v1\//.test(pathname)) {
        const file = path.resolve('.' + decodeURIComponent(pathname) + (pathname.endsWith('/') ? 'index.html' : ''));
        assert(file.startsWith(process.cwd() + path.sep) && /\.(html|js|css|png|webp|svg|woff2?)$/i.test(file));
        return await route.fulfill({ path: file });
      }
      assert.equal(req.headers().apikey, config.supabasePublishableKey);
      if (pathname === '/auth/v1/token') {
        assert.equal(req.method(), 'POST');
        assert.equal(searchParams.get('grant_type'), 'password');
        const credentials = req.postDataJSON();
        assert.equal(credentials.email, email);
        state.logins++;
        if (credentials.password !== password) return reply({ error: 'invalid_grant' }, 400);
        return reply({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 3600, user: { id: 'editor', email } });
      }
      assert.equal(req.headers().authorization, 'Bearer fixture-access');
      if (pathname === '/auth/v1/logout') {
        assert.equal(req.method(), 'POST');
        state.logouts++;
        return route.fulfill({ status: 204 });
      }
      if (state.forbidden) return reply({ error: { code: 'FORBIDDEN', message: '权限已失效。' } }, 403);
      if (pathname === '/functions/v1/manage-admin-logs') {
        assert.equal(req.method(), 'GET');
        if (searchParams.get('kind') === 'maintenance') {
          return reply({ items: [{ ...changes[0], kind: 'maintenance', title: '日报健康检查完成',
            summary: '两个频道的归档、公开页面和下载图片均已核验。', source: 'health_check', metadata: { channels: 2 } }], nextCursor: null });
        }
        assert.equal(searchParams.get('kind'), 'website_change');
        assert.equal(searchParams.get('limit'), '7');
        return reply(searchParams.get('cursor') === 'older'
          ? { items: changes.slice(7), nextCursor: null } : { items: changes.slice(0, 7), nextCursor: 'older' });
      }
      assert.equal(pathname, '/functions/v1/manage-messages');
      if (req.method() === 'PATCH') {
        const input = req.postDataJSON();
        const item = messages.find(m => m.id === input.id);
        state.patches.push(input);
        if ('reply' in input) item.reply = input.reply ? { content: input.reply, repliedAt: changes[0].occurredAt } : null;
        if (input.status) item.status = input.status;
        return reply({ item });
      }
      assert.equal(req.method(), 'GET');
      const status = searchParams.get('status');
      return reply({ items: messages.filter(m => status === 'all' || m.status === status), nextCursor: null });
    } catch (error) {
      state.errors.push(error.message);
      await route.abort();
    }
  };
  return state;
}

function watchErrors(page, state) {
  page.on('pageerror', e => state.errors.push(e.message));
  page.on('console', message => {
    if (/content[- ]security[- ]policy|\bCSP\b/i.test(message.text())) state.errors.push(message.text());
  });
}

async function checkWithoutScripts(browser) {
  const context = await browser.newContext({ javaScriptEnabled: false, offline: true, serviceWorkers: 'block' });
  try {
    const state = fixture();
    await context.route('**/*', state.route);
    const page = await context.newPage();
    watchErrors(page, state);
    let navigations = 0;
    page.on('request', request => { if (request.isNavigationRequest()) navigations++; });
    await page.goto(origin + '/admin/messages/');
    assert(await page.locator('#loginSubmit').isDisabled(), '无脚本时必须禁用提交');
    for (const [id, value] of [['loginEmail', email], ['loginPassword', password]]) {
      const field = page.locator('#' + id);
      if (await field.isVisible() && await field.isEditable()) {
        await field.fill(value);
        await field.press('Enter');
      }
    }
    assert.equal(navigations, 1, '无脚本时按回车不得提交表单或跳转');
    assert.equal(state.logins, 0);
    assert.deepEqual(state.errors, []);
  } finally {
    await context.close();
  }
}

async function check(browser, mode, width, height) {
  const context = await browser.newContext({ viewport: { width, height }, offline: true, serviceWorkers: 'block',
    colorScheme: 'light', reducedMotion: mode === 'mobile' ? 'reduce' : 'no-preference', locale: 'zh-CN' });
  const state = fixture();
  await context.route('**/*', state.route);
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  watchErrors(page, state);
  const el = selector => page.locator(selector);
  const settle = async () => {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(() => !document.getAnimations().some(a =>
      a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime)));
  };
  const inspect = async name => {
    await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    await settle();
    assert.deepEqual(state.errors, [], name);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), mode + ' overflow: ' + name);
    if (screenshots) await page.screenshot({ path: path.join(screenshots, mode + '-' + name + '.png'), fullPage: true });
  };
  const theme = async value => {
    await page.getByRole('button', { name: /主题/ }).click();
    await el('html[data-theme="' + value + '"]').waitFor();
    await settle();
  };
  const passwordField = el('#loginPassword');
  const login = async secret => {
    await el('#loginEmail').fill(email);
    await passwordField.fill(secret);
    await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === '/auth/v1/token'), el('#loginSubmit').click()]);
  };
  const assertMasked = async () => {
    assert.equal(await passwordField.getAttribute('type'), 'password');
    assert.equal(await passwordField.inputValue(), '');
  };
  try {
    await page.goto(origin + '/admin/messages/');
    await el('#loginPanel').waitFor();
    assert.equal(await el('.sd-skip').evaluate(link => link.href), origin + '/admin/messages/#main');
    assert(await el('.sign-in-cover img').evaluate(img => img.complete && img.naturalWidth > 0));
    for (const [w, h] of mode === 'mobile' ? [[320, 568], [430, 932]] : [[768, 1024], [1024, 768], [1280, 720]]) {
      await page.setViewportSize({ width: w, height: h });
      await settle();
      const layout = await page.evaluate(() => {
        const rect = document.querySelector('#loginSubmit').getBoundingClientRect();
        return { width: document.documentElement.scrollWidth, bottom: rect.bottom, top: rect.top };
      });
      assert(layout.width <= w && layout.top > 0 && layout.bottom <= h, '登录按钮应在首屏内 ' + w + 'x' + h + JSON.stringify(layout));
    }
    await page.setViewportSize({ width, height });
    await inspect('login');
    const menu = el('[aria-controls=sdMenu]');
    await menu.click();
    await el('#sdMenu :focus').waitFor();
    await settle();
    await page.keyboard.press('Shift+Tab');
    await el('#sdMenu :focus').waitFor();
    await page.keyboard.press('Escape');
    await el('[aria-controls=sdMenu]:focus').waitFor();
    await settle();
    await theme('night');
    await inspect('login-night');
    await theme('day');
    await el('#loginEmail').fill('invalid');
    await el('#loginSubmit').click();
    await el('#loginEmail[aria-invalid=true]').waitFor();
    await el('#loginEmail').fill(email);
    await el('#loginSubmit').click();
    await el('#loginPassword[aria-invalid=true]').waitFor();
    assert.equal(state.logins, 0, '本地校验失败不得发送登录请求');
    await login('wrong-password');
    await el('#loginStatus[data-state=error]').waitFor();
    assert(await el('#loginSubmit').isEnabled());
    await passwordField.fill(password);
    for (const type of ['text', 'password', 'text']) {
      await el('#passwordToggle').click();
      assert.equal(await passwordField.getAttribute('type'), type);
      assert.equal(await passwordField.inputValue(), password);
    }
    await login(password);
    await el('#dashboard').waitFor();
    await assertMasked();
    await el('[data-log-date="' + dates[0] + '"]').waitFor();
    await inspect('website');
    await theme('night');
    await inspect('website-night');
    await theme('day');
    await el('#websiteDateButtons [data-date="' + dates[2] + '"]').click();
    await el('[data-log-date="' + dates[2] + '"]:focus').waitFor();
    await el('#websiteDateOlder').click();
    await el('[data-log-date="' + dates[7] + '"]').waitFor();
    await el('#websiteDateNewer').click();
    await el('[data-log-date="' + dates[0] + '"]').waitFor();

    await el('#adminTabs [data-tab=website]').press('ArrowRight');
    await el('[data-tab=maintenance][aria-selected=true]:focus').waitFor();
    await el('#maintenanceList').getByText('日报健康检查完成').waitFor();
    await inspect('maintenance');
    await el('#adminTabs [data-tab=messages]').click();
    const cards = el('#adminMessageList');
    await cards.getByText('小满', { exact: true }).waitFor();
    await inspect('messages');
    await el('#filterBar [data-status=approved]').click();
    await cards.getByText('山间来信', { exact: true }).waitFor();
    assert.equal(await cards.locator('em').count(), 0);
    assert.match(await cards.textContent(), /<em>游戏日报<\/em>/);
    const card = cards.locator('[data-id]');
    const field = card.locator('textarea');
    assert.equal(await field.getAttribute('maxlength'), '500');
    const reply = '谢谢你的反馈，祝阅读愉快。';
    await field.fill(reply);
    await card.locator('[data-action=save-reply]').click();
    const withdraw = card.locator('[data-action=withdraw-reply]');
    await card.locator('[data-action=withdraw-reply]:enabled').waitFor();
    await withdraw.click();
    await el('dialog[open] :focus').waitFor();
    await page.keyboard.press('Escape');
    await el('dialog[open]').waitFor({ state: 'hidden' });
    assert.deepEqual(state.patches, [{ id: await card.getAttribute('data-id'), reply }]);
    assert.equal(await field.inputValue(), reply);
    assert(await withdraw.evaluate(node => document.activeElement === node));
    await withdraw.click();
    await el('#withdrawDialog[open] button[value=confirm]').click();
    await el('#withdrawDialog[open]').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelector('#adminMessageList textarea')?.value === '');
    assert.deepEqual(state.patches, [{ id: await card.getAttribute('data-id'), reply }, { id: await card.getAttribute('data-id'), reply: null }]);
    await el('#filterBar [data-status=all]').click();
    const first = cards.locator('[data-id]').first();
    await first.getByText('小满', { exact: true }).waitFor();
    for (const [action, status] of [['approve', 'approved'], ['reject', 'rejected'], ['pending', 'pending']]) {
      await first.locator('[data-action=' + action + ']').click();
      await first.locator('[data-status=' + status + ']').waitFor();
      assert.deepEqual(state.patches.at(-1), { id: await first.getAttribute('data-id'), status });
    }
    await el('#logoutButton').click();
    await el('#loginPanel').waitFor();
    await assertMasked();
    assert.equal(state.logouts, 1);
    state.forbidden = true;
    await login(password);
    await el('#loginStatus[data-state=error]').waitFor();
    assert.equal(state.logins, 3);
    assert(await el('#dashboard').isHidden());
    assert.equal(await page.evaluate(() => sessionStorage.getItem('springhues-message-admin-session')), null);
    assert.deepEqual(state.errors, []);
    console.log(mode, width + '×' + height, 'offline admin checks passed');
  } catch (error) {
    if (state.errors.length) console.error(state.errors);
    throw error;
  } finally {
    await context.close();
  }
}

const browser = await launchCollectorBrowser({ loopback: true });
try {
  await checkWithoutScripts(browser);
  await check(browser, 'desktop', 1440, 960);
  await check(browser, 'mobile', 390, 844);
} finally {
  await browser.close();
}
