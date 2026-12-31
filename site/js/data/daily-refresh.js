// 北京时间 11:00 为 UTC 03:00。发布可能晚于这个时间，先核对索引再换期。
const MINUTE = 60000;
const DAY = 1440 * MINUTE;
const RELEASE = 180 * MINUTE;

export function nextCheckAt(date, now) {
  const lastRelease = Math.floor((now - RELEASE) / DAY) * DAY + RELEASE;
  const nextRelease = lastRelease + DAY;
  if (Date.parse(date + 'T11:00:00+08:00') >= lastRelease) return nextRelease;
  // 覆盖 11:01、11:31 两轮和部署延迟，长时间缺刊时降低频率。
  const interval = now - lastRelease < 60 * MINUTE ? MINUTE : 15 * MINUTE;
  return Math.min(nextRelease, now + interval);
}

export function followLatest({ date, checkedAt, manifestUrl, publishedEditions, loadEdition }) {
  // 首次取索引到正文和脚本加载完成的过程中，也可能正好跨过 11 点。
  let due = nextCheckAt(date, checkedAt);
  let timer, checking = false;
  const archive = document.getElementById('archiveDialog');

  async function check() {
    clearTimeout(timer);
    if (checking || document.hidden || archive.open) return;
    const wait = due - Date.now();
    if (wait > 0) {
      timer = setTimeout(check, wait);
      return;
    }
    checking = true;
    try {
      const signal = AbortSignal.timeout?.(15000);
      const response = await fetch(manifestUrl, { cache: 'no-store', signal });
      if (!response.ok) return;
      const manifest = await response.json();
      const latest = publishedEditions(manifest)[0];
      if (latest && latest.date > date && !document.hidden && !archive.open) {
        if (await loadEdition(latest, manifest, signal)) date = latest.date;
      }
    } catch (error) {
      // 索引和正文可能尚未同步到同一节点，保留读者已经打开的日报。
      console.warn('暂时无法更新日报', error);
    } finally {
      checking = false;
      due = nextCheckAt(date, Date.now());
      check();
    }
  }

  document.addEventListener('visibilitychange', check);
  window.addEventListener('pageshow', check);
  archive.addEventListener('close', check);
  check();
}
