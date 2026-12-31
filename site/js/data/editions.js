// 旧索引可能缺少 publishAt，仍以当日北京时间 11:00 为准。有字段时必须和期次相符。
export function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function publishedEditions(manifest, now = Date.now()) {
  const items = Array.isArray(manifest) ? manifest : manifest?.editions;
  if (!Array.isArray(items)) throw new Error('日报索引格式不正确');
  return items.filter(item => {
    if (!validDate(item?.date)) return false;
    const release = item.date + 'T11:00:00+08:00';
    return (item.publishAt === undefined || item.publishAt === release) && Date.parse(release) <= now;
  }).sort((a, b) => b.date.localeCompare(a.date));
}

export function latestEdition(manifest, now = Date.now()) {
  return publishedEditions(manifest, now)[0] || null;
}
