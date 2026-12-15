import { callHonnmonoAdmin } from './honnmonoAdmin.js';
import { uploadSignedAttachment } from './uploadSignedAttachment.js';

export const bannerStates = { live: '上架中', scheduled: '已排期', ended: '已過期', off: '已下架' };
export const bannerLimitMb = 5;

async function request(path, options, method = 'GET', body) {
  const payload = await callHonnmonoAdmin('/banner' + path, { ...options, method, body });
  if (payload?.code !== 0) throw new Error(payload?.des || 'Banner request failed');
  return payload.result;
}

export const listBanners = options => request('/items', options);
export const saveBanner = (id, body, options) => id == null
  ? request('/items', options, 'POST', body)
  : request('/items/' + encodeURIComponent(id), options, 'PATCH', body);
export const toggleBanner = (row, options) => saveBanner(row.id, { status: row.status === 1 ? 0 : 1 }, options);
export const reorderBanners = (ids, options) => request('/items/reorder', options, 'POST', { ids });

export function moveBanner(rows, index, step) {
  const ids = rows.map(row => row.id);
  const target = index + step;
  if (target >= 0 && target < ids.length) [ids[index], ids[target]] = [ids[target], ids[index]];
  return ids;
}

export function hongKongInput(ms) {
  if (!Number(ms)) return '';
  return new Date(Number(ms) + 8 * 3600000).toISOString().slice(0, 16);
}

const minuteMs = 60_000;

export function fromHongKongInput(value, fallback = null) {
  return value ? Date.parse(value.slice(0, 16) + '+08:00') : fallback;
}

export function bannerTimes(row, start, end, now = Date.now()) {
  // An undefined edit leaves the stored timestamp (including its seconds) untouched.
  return {
    startTime: row && start === undefined ? row.startTime : fromHongKongInput(start, Math.floor(now / minuteMs) * minuteMs),
    endTime: row && end === undefined ? row.endTime : fromHongKongInput(end),
  };
}

export function bannerEndMin({ startTime, endTime }) {
  const nextMinute = Math.ceil(startTime / minuteMs) * minuteMs;
  // An untouched end can already be valid within the start's partial minute.
  return hongKongInput(endTime >= startTime && endTime < nextMinute ? startTime : nextMinute);
}

export async function uploadBanner(file, options) {
  const signed = await uploadSignedAttachment(file, ({ filename, size }) =>
    request('/upload', options, 'POST', { filename, size }), {
    ...options, limits: { attachmentMaxMb: bannerLimitMb },
  });
  return request('/images', options, 'POST', { cfid: signed.cfid });
}
