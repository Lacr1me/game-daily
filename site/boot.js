/* SHARD 子页面启动脚本（经典脚本，放在 <head> 里同步执行，首帧前完成）。
   主题（与首页共用 localStorage 键 springhues.home.theme，缺省跟随系统）→ html[data-theme]、
   html.shard-live、html.sd-reveal、html.shard-arrive（站内到达）；日报下载在实际期次就绪前禁用。
   无依赖，存储读取全部 try/catch。

   日报导出器（artifact-template-*-daily-brief/scripts/render.mjs）会把 Date 换成冻结类 FixedDate 再截图，
   并注入 __SHARD_FORCE__ 让导出图使用线上 SHARD 外观；该标记只由导出器和本地验收脚本注入，线上不存在。 */
(function () {
  'use strict';
  if (Date.name !== 'Date' && !globalThis.__SHARD_FORCE__) return;
  var d = document.documentElement, theme = null, reduced = false;
  try { theme = localStorage.getItem('springhues.home.theme'); } catch (e) {}
  try { reduced = matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
  if (theme !== 'day' && theme !== 'night') {
    try { theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'day'; } catch (e) { theme = 'day'; }
  }
  d.setAttribute('data-theme', theme);
  d.classList.add('shard-live');
  if (!reduced) d.classList.add('sd-reveal');
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'night' ? '#0D1850' : '#F4F6FF');
  // 站内到达：同源 referrer + 导航类型为 navigate + 非 reduced-motion → 首帧盖住，脚本就绪后擦出（见 wipe.css）
  try {
    var nav = performance.getEntriesByType('navigation')[0], ref = document.referrer && new URL(document.referrer);
    if (!reduced && ref && ref.origin === location.origin && nav && nav.type === 'navigate') d.classList.add('shard-arrive');
  } catch (e) {}

  // 只保护线上交互：冻结 Date 的导出器（包括强制 SHARD 外观）保持原始 DOM。
  if (Date.name === 'Date') guardDailyDownload();

  function guardDailyDownload() {
    var link = null, dateNode = null, label = null, originalLabel = '', channel = '';
    function isReady() {
      if (!link || !dateNode) return false;
      var date = dateNode.textContent.trim(), href = link.getAttribute('href');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !href) return false;
      var filename = date + (channel === 'game' ? '-游戏简报.png' : '-民生日报.png');
      var target = new URL((channel === 'game' ? 'downloads/game/' : '../downloads/minsheng/') + date + '.png', document.baseURI);
      return new URL(href, document.baseURI).href === target.href && link.getAttribute('download') === filename;
    }
    function sync() {
      var ready = isReady();
      if (!ready) {
        // 去掉真实地址，右键复制 / 新标签页和 JS 主动 click 也不会命中模板中的旧图。
        if (link.hasAttribute('href')) link.removeAttribute('href');
        if (link.hasAttribute('download')) link.removeAttribute('download');
        link.setAttribute('aria-disabled', 'true');
        link.setAttribute('role', 'link');
        link.setAttribute('tabindex', '-1');
      } else {
        link.removeAttribute('aria-disabled');
        link.removeAttribute('role');
        link.removeAttribute('tabindex');
      }
      var text = ready ? originalLabel : '等待日报加载';
      if (label && label.textContent !== text) label.textContent = text;
    }
    function attach() {
      if (link) return;
      channel = document.body && document.body.getAttribute('data-site-page');
      if (channel !== 'game' && channel !== 'minsheng') return;
      link = document.getElementById('downloadPng');
      dateNode = document.getElementById('navDate');
      if (!link || !dateNode) { link = null; return; }
      discovery.disconnect();
      label = link.querySelector('span');
      originalLabel = label ? label.textContent : '';
      sync();
      var updates = new MutationObserver(sync);
      updates.observe(link, { attributes: true, attributeFilter: ['href', 'download'] });
      updates.observe(dateNode, { childList: true, characterData: true, subtree: true });
    }
    // 从 head 同步注册，不能等异步 shell 模块或 DOMContentLoaded 才保护链接。
    function blockPending(event) {
      if (event.type === 'keydown' && event.key !== 'Enter') return;
      var target = event.target.closest && event.target.closest('#downloadPng');
      if (!target) return;
      attach();
      if (!isReady()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }
    ['click', 'auxclick', 'keydown'].forEach(function (type) {
      document.addEventListener(type, blockPending, true);
    });
    var discovery = new MutationObserver(attach);
    discovery.observe(d, { childList: true, subtree: true });
    attach();
    document.addEventListener('DOMContentLoaded', function () {
      attach();
      discovery.disconnect();
    }, { once: true });
  }
})();
