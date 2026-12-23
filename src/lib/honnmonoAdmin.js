// BizFlow browser -> HK Supabase Edge Function `honnmono-admin`.
// JSON always uses this bridge. Only the short-lived log URL returned by the
// bridge is downloaded directly from Shenzhen.

const PROXY_PATH = "/honnmono-admin";

export function insuranceErrorDetail(parsed) {
  const value = parsed?.des ?? parsed?.detail?.des ?? parsed?.error ?? parsed?.detail ?? parsed?.msg;
  const entries = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : [];
  if (entries.length) {
    const parts = entries.map(entry => {
      if (typeof entry === 'string') return entry;
      const field = Array.isArray(entry?.loc) ? entry.loc.filter(part => part !== 'body').join('.') : entry?.field;
      return [field, entry?.msg ?? entry?.reason ?? entry?.des].filter(Boolean).join('：');
    }).filter(Boolean);
    return parts.join('；') || '操作失敗，請重試';
  }
  return typeof value === 'string' && value.trim() ? value : '操作失敗，請重試';
}


export async function callHonnmonoAdmin(
  subPath,
  { accessToken, method = "GET", body, responseType = "json", signal } = {},
) {
  const base = import.meta.env.VITE_SUPABASE_URL;
  const anon = import.meta.env.VITE_SUPABASE_ANON_KEY;
  if (!base || !anon) throw new Error("Supabase env missing");
  if (!accessToken) throw new Error("Missing access token");
  if (!["GET", "POST", "PATCH"].includes(method)) throw new Error("Unsupported method");

  const response = await fetch(`${base}/functions/v1${PROXY_PATH}${subPath}`, {
    method,
    cache: "no-store",
    signal,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      apikey: anon,
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (response.ok && responseType === "blob") return response.blob();
  const text = await response.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  if (!response.ok) {
    const detail = parsed && typeof parsed === "object"
      ? ((subPath.startsWith('/northbound/') || subPath.startsWith('/insurance/') || subPath.startsWith('/promo/') || subPath.startsWith('/banner/') || subPath.startsWith('/knowledge/') || subPath.startsWith('/assistant/')) ? insuranceErrorDetail(parsed)
        : (parsed.error ?? parsed.detail ?? parsed.msg))
      : parsed;
    const error = new Error(`HTTP ${response.status}: ${detail ?? "Unknown error"}`);
    error.status = response.status;
    if (subPath.startsWith('/northbound/')) {
      error.result = parsed?.result ?? parsed?.detail?.result;
    }
    if (subPath.startsWith('/insurance/')) error.detail = parsed?.detail;
    throw error;
  }
  return parsed;
}


export function formatFeedbackTime(value, lang = "zh", unit = "auto", precision = "second") {
  if (value == null || value === "") return "—";
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return String(value);
  const millis = unit === "auto" && numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
  const date = new Date(millis);
  if (Number.isNaN(date.getTime())) return String(value);
  const locale = lang === "fr" ? "fr-FR" : lang === "en" ? "en-GB" : "zh-HK";
  return new Intl.DateTimeFormat(locale, {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: precision === "minute" ? undefined : "2-digit",
    hourCycle: "h23",
  }).format(date);
}
