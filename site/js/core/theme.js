import { KEYS, read, write } from './store.js';
import { wipe } from './wipe.js';

const COLORS = { day: '#F4F6FF', night: '#0D1850' };
const validTheme = value => value === 'day' || value === 'night';
export const THEME_REQUEST = 'springhues:request-theme';
export const currentTheme = () => document.documentElement.getAttribute('data-theme') === 'night' ? 'night' : 'day';

// 首页和子页共用主题状态。外壳未就绪时，场景页仍可直接更新根节点。
export function requestTheme(theme) {
  if (!validTheme(theme) || theme === currentTheme()) return;
  const event = new CustomEvent(THEME_REQUEST, { detail: theme, cancelable: true });
  if (window.dispatchEvent(event)) document.documentElement.setAttribute('data-theme', theme);
}

export function bindTheme(button, onChange, transition = wipe) {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const meta = document.querySelector('meta[name="theme-color"]');
  let busy = false;
  let pending = null;

  function apply(theme) {
    // 其他标签页的更新可以取代仍在等待擦除动画的本地请求。
    pending = null;
    document.documentElement.setAttribute('data-theme', theme);
    if (meta) meta.setAttribute('content', COLORS[theme]);
    button.setAttribute('aria-label', theme === 'night' ? '切换到昼间主题（当前夜间）' : '切换到夜间主题（当前昼间）');
    onChange?.(theme);
  }

  async function change(next) {
    if (busy || !validTheme(next) || next === currentTheme()) return;
    busy = true;
    pending = next;
    write('local', KEYS.theme, next);
    const commit = () => { if (pending === next) apply(next); };
    try {
      await transition({ top: COLORS[next], onCover: commit });
    } catch { /* WAAPI 不可用时仍完成切换。 */ }
    finally {
      busy = false;
      commit(); // 动画被另一轮擦除取消时也要应用选择。
    }
  }

  apply(currentTheme());
  button.addEventListener('click', () => change(currentTheme() === 'night' ? 'day' : 'night'));
  mq.addEventListener('change', e => {
    if (!validTheme(read('local', KEYS.theme))) apply(e.matches ? 'night' : 'day');
  });
  window.addEventListener('storage', e => {
    if (e.key !== KEYS.theme && e.key !== null) return;
    if (validTheme(e.newValue)) apply(e.newValue);
    else if (e.newValue === null) apply(mq.matches ? 'night' : 'day');
  });
  return change;
}
