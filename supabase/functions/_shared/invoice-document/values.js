const HK_TIME_ZONE = "Asia/Hong_Kong";

export function asArray(value) {
  return Array.isArray(value) ? value : [];
}

export function asNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

export function asText(value, fallback = "") {
  return value == null ? fallback : String(value);
}

export function dateParts(value, includeTime = false) {
  if (!value) return null;
  const dateOnly = String(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) {
    return { year: dateOnly[1], month: dateOnly[2], day: dateOnly[3], hour: "00", minute: "00", second: "00" };
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const fields = new Intl.DateTimeFormat("en-CA", {
    timeZone: HK_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    ...(includeTime ? { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" } : {})
  }).formatToParts(date).reduce((out, part) => {
    if (part.type !== "literal") out[part.type] = part.value;
    return out;
  }, {});
  return {
    year: fields.year,
    month: fields.month,
    day: fields.day,
    hour: fields.hour ?? "00",
    minute: fields.minute ?? "00",
    second: fields.second ?? "00"
  };
}

export function formatDate(value, { compact = false } = {}) {
  const parts = dateParts(value);
  if (!parts) return "";
  return compact
    ? `${parts.year}/${Number(parts.month)}/${Number(parts.day)}`
    : `${parts.year}/${parts.month}/${parts.day}`;
}
