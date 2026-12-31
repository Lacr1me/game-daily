// 首页的 WebGL 与回退图层通过 app 事件同步昼夜。
import { emit } from '../core/app.js';
import { bindTheme } from '../core/theme.js';
export { currentTheme } from '../core/theme.js';

export function initTheme() {
  bindTheme(document.getElementById('btnTheme'), theme => emit('theme', theme));
}
