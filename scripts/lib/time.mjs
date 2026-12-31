const calendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
});

export function beijingDate(now = new Date()) {
  const parts = Object.fromEntries(calendar.formatToParts(now).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function assertPublishTime(date, now = new Date(), label = '日报') {
  const publishAt = new Date(`${date}T11:00:00+08:00`);
  if (!Number.isFinite(publishAt.getTime()) || beijingDate(publishAt) !== date ||
      !Number.isFinite(now.getTime()) || now < publishAt) {
    throw new Error(`${date} ${label}不得在北京时间 11:00 前发布`);
  }
}

// Discovery requests must finish before 08:00. A saved freeze may land exactly on the cutoff.
export function assertBeforeFreezeCutoff(date, now = new Date(), { inclusive = false } = {}) {
  if (!Number.isFinite(now.getTime()) || date !== beijingDate(now)) {
    throw new Error('DATE_NOT_TODAY: discovery must use actual Beijing date');
  }
  const cutoff = Date.parse(`${date}T08:00:00+08:00`);
  if (inclusive ? now.getTime() > cutoff : now.getTime() >= cutoff) {
    throw new Error('FREEZE_WINDOW_CLOSED: discovery must finish before 08:00 Beijing');
  }
}
