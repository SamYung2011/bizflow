import { supportUpstreamPath, northboundUpstreamPath, insuranceUpstreamPath, promoUpstreamPath, bannerUpstreamPath, knowledgeUpstreamPath, assistantUpstreamPath, isStaffUpstream } from "./support-proxy.mjs";

// Per-route upstream budgets. The defaults are 10 s / 16 KB; three routes need
// more room, and they are named here so index.ts and its tests read the same
// numbers instead of each keeping a copy.
export const UPSTREAM_TIMEOUT_MS = 10_000;
export const DEVICE_UNBIND_TIMEOUT_MS = 90_000;
export const SIM_LOOKUP_TIMEOUT_MS = 60_000;
export const MAX_REQUEST_JSON_BYTES = 16_384;
export const SIM_IMPORT_MAX_REQUEST_BYTES = 65_536;

const SIM_ACCOUNT_RECHARGE = /^\/sim\/accounts\/[0-9]{1,32}\/recharge$/;
const SIM_ACCOUNT_RECHARGE_CHECK = /^\/sim\/accounts\/[0-9]{1,32}\/recharge\/[0-9a-f]{32}\/check$/;
const SIM_CARD_ACTIVATION = /^\/sim\/cards\/[0-9A-Za-z]{19,20}\/activation$/;

function isSimActivationUpstream(path) {
  const prefix = "/internal/admin";
  return path.startsWith(prefix) && SIM_CARD_ACTIVATION.test(path.slice(prefix.length));
}

function isSimAccountRoute(path, method) {
  if (path === "/sim/accounts") return method === "GET";
  if (SIM_ACCOUNT_RECHARGE_CHECK.test(path)) return method === "POST";
  return (method === "GET" || method === "POST") && SIM_ACCOUNT_RECHARGE.test(path);
}

function isSimAccountUpstream(path) {
  const prefix = "/internal/admin";
  if (!path.startsWith(prefix + "/sim/accounts")) return false;
  const subPath = path.slice(prefix.length);
  return isSimAccountRoute(subPath, "GET") || isSimAccountRoute(subPath, "POST");
}

export function isOneLinkGroupPermissionError(upstreamPath, status, body) {
  return upstreamPath === "/internal/admin/sim/cards/sync" && status === 403 &&
    body?.error === "onelink_group_not_subscribed";
}

// One SIM lookup fans out to five or six OneLink calls behind Shenzhen
// (S00 -> R00 -> U07/U12 -> B08 -> S04/M40/S02), and a forced refresh repeats the
// whole chain, so both get a minute instead of the default ten seconds.
export function upstreamTimeoutFor(upstreamPath) {
  if (upstreamPath === "/internal/admin/device/unbind") {
    return DEVICE_UNBIND_TIMEOUT_MS;
  }
  if (
    upstreamPath === "/internal/admin/sim/lookup" ||
    upstreamPath === "/internal/admin/sim/cards/sync" ||
    upstreamPath === "/internal/admin/sim/refresh" ||
    upstreamPath === "/internal/admin/sim/cards/import" ||
    isSimActivationUpstream(upstreamPath) ||
    isSimAccountUpstream(upstreamPath)
  ) {
    return SIM_LOOKUP_TIMEOUT_MS;
  }
  return UPSTREAM_TIMEOUT_MS;
}

// The bulk paste carries up to 500 lines of "iccid[,imei][,remark]", roughly
// 22 KB, which the default 16 KB cap would turn into a 413.
export function maxRequestBytesFor(upstreamPath) {
  if (upstreamPath === "/internal/admin/sim/cards/import") {
    return SIM_IMPORT_MAX_REQUEST_BYTES;
  }
  return MAX_REQUEST_JSON_BYTES;
}

export function stripFunctionPrefix(pathname) {
  return pathname.replace(/^\/honnmono-admin(?=\/|$)/, "") || "/";
}

// Only these method/path pairs are available to main-site employees.
export function isMainAccessRoute(subPath, method) {
  const path = subPath.split("?", 1)[0];
  const certid = "[A-Za-z0-9_-]{1,64}";
  return (
    path.startsWith("/support/") ||
    path.startsWith("/northbound/") ||
    path.startsWith("/insurance/") ||
    path.startsWith("/promo/") ||
    path.startsWith("/banner/") ||
    path.startsWith("/knowledge/") ||
    (method === "GET" && (
      path === "/device/binding" ||
      path === "/devices/flash" ||
      path === "/devices/dc-pro" ||
      path === "/ota/package" ||
      new RegExp(`^/devices/flash/${certid}/ota$`).test(path) ||
      new RegExp(`^/devices/(?:flash|dc-pro)/${certid}/sessions(?:/days)?$`).test(path) ||
      new RegExp(`^/devices/flash/${certid}/uploads/[1-9]\\d*$`).test(path)
    )) ||
    (method === "POST" && (
      path === "/device/unbind" ||
      new RegExp(`^/devices/flash/${certid}/actions$`).test(path)
    ))
  );
}

export function mapHonnmonoAdminPath(pathname, method) {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (normalized.startsWith("/support/")) return supportUpstreamPath(normalized, method);
  if (normalized.startsWith("/northbound/")) return northboundUpstreamPath(normalized, method);
  if (normalized.startsWith("/insurance/")) return insuranceUpstreamPath(normalized, method);
  if (normalized.startsWith("/banner/")) return bannerUpstreamPath(normalized, method);
  if (normalized.startsWith("/promo/")) return promoUpstreamPath(normalized, method);
  if (normalized.startsWith("/knowledge/")) return knowledgeUpstreamPath(normalized, method);
  if (normalized.startsWith("/assistant/")) return assistantUpstreamPath(normalized, method);
  if (method === "GET" && normalized === "/feedback") {
    return "/internal/admin/feedback";
  }
  if (method === "GET" && /^\/feedback\/[1-9]\d*$/.test(normalized)) {
    return `/internal/admin${normalized}`;
  }
  if (method === "POST" && /^\/feedback\/[1-9]\d*\/log-link$/.test(normalized)) {
    return `/internal/admin${normalized}`;
  }
  if (method === "GET" && normalized === "/device/binding") {
    return "/internal/admin/device/binding";
  }
  if (method === "POST" && normalized === "/device/unbind") {
    return "/internal/admin/device/unbind";
  }
  if (method === "GET" && normalized === "/devices/dc-pro") {
    return "/internal/admin/adapter-devices/dc-pro";
  }
  if (
    method === "GET" &&
    /^\/devices\/dc-pro\/[A-Za-z0-9_-]{1,64}\/sessions(?:\/days)?$/.test(normalized)
  ) {
    return `/internal/admin/adapter-devices${normalized.slice("/devices".length)}`;
  }
  if (method === "GET" && normalized === "/sim/lookup") {
    return "/internal/admin/sim/lookup";
  }
  if (["GET", "POST"].includes(method) && normalized === "/sim/cards") {
    return "/internal/admin/sim/cards";
  }
  if (method === "POST" && normalized === "/sim/cards/import") {
    return "/internal/admin/sim/cards/import";
  }
  if (method === "POST" && normalized === "/sim/cards/sync") {
    return "/internal/admin/sim/cards/sync";
  }
  if (method === "DELETE" && /^\/sim\/cards\/[0-9A-Za-z]{19,20}$/.test(normalized)) {
    return `/internal/admin${normalized}`;
  }
  if ((method === "GET" || method === "POST") && SIM_CARD_ACTIVATION.test(normalized)) {
    return `/internal/admin${normalized}`;
  }
  if (method === "POST" && normalized === "/sim/refresh") {
    return "/internal/admin/sim/refresh";
  }
  if (isSimAccountRoute(normalized, method)) {
    return `/internal/admin${normalized}`;
  }
  if (method === "GET" && normalized === "/ota/legacy-packages") {
    return "/internal/admin/ota/legacy-packages";
  }
  if (
    method === "POST" &&
    /^\/ota\/legacy-packages\/(150001|150002|150003|150004)$/.test(normalized)
  ) {
    return `/internal/admin${normalized}`;
  }
  return "";
}

export function mapOtaAdminPath(pathname, method) {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (["GET", "POST"].includes(method) && normalized === "/ota/package") {
    return "/package";
  }
  if (method === "POST" && normalized === "/ota/package/inspect") {
    return "/package/inspect";
  }
  if (method === "GET" && normalized === "/devices/flash") {
    return "/devices/flash";
  }
  if (method === "POST" && normalized === "/devices/flash-setparam") {
    return normalized;
  }
  if (method === "GET" && normalized === "/devices/flash-setparam/recent") {
    return normalized;
  }
  if (method === "GET" && /^\/devices\/flash\/[A-Za-z0-9_-]{1,64}\/ota$/.test(normalized)) {
    return normalized;
  }
  if (
    method === "GET" &&
    /^\/devices\/flash\/[A-Za-z0-9_-]{1,64}\/sessions(?:\/days)?$/.test(normalized)
  ) {
    return normalized;
  }
  if (
    method === "GET" &&
    /^\/devices\/flash\/[A-Za-z0-9_-]{1,64}\/uploads\/[1-9]\d*$/.test(normalized)
  ) {
    return normalized;
  }
  if (
    method === "POST" &&
    /^\/devices\/flash\/[A-Za-z0-9_-]{1,64}\/actions$/.test(normalized)
  ) {
    return normalized;
  }
  if (
    method === "POST" &&
    /^\/ota\/legacy-packages\/(150001|150002|150003|150004)$/.test(normalized)
  ) {
    return normalized.replace(/^\/ota/, "");
  }
  return "";
}

export function mapFlashAdminPath(pathname, method) {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (
    method === "POST" &&
    /^\/devices\/flash\/[A-Za-z0-9_-]{1,64}\/unbind$/.test(normalized)
  ) {
    return `/internal/admin${normalized}`;
  }
  return "";
}

export function validateOtaAdminBody(rawBody) {
  const parsed = JSON.parse(rawBody);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new TypeError("Invalid OTA JSON body");
  }
  return rawBody;
}

export function isAllowedHonnmonoApiBase(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "app-api.honnmono.top" &&
      url.port === "" &&
      url.username === "" &&
      url.password === "" &&
      (url.pathname === "" || url.pathname === "/") &&
      url.search === "" &&
      url.hash === ""
    );
  } catch {
    return false;
  }
}

export function isAllowedHonnmonoUpstream(url) {
  return (
    url.protocol === "https:" &&
    url.hostname === "app-api.honnmono.top" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    (
      isStaffUpstream(url.pathname) ||
      url.pathname === "/internal/admin/feedback" ||
      /^\/internal\/admin\/feedback\/[1-9]\d*$/.test(url.pathname) ||
      /^\/internal\/admin\/feedback\/[1-9]\d*\/log-link$/.test(url.pathname) ||
      url.pathname === "/internal/admin/device/binding" ||
      url.pathname === "/internal/admin/device/unbind" ||
      url.pathname === "/internal/admin/adapter-devices/dc-pro" ||
      /^\/internal\/admin\/adapter-devices\/dc-pro\/[A-Za-z0-9_-]{1,64}\/sessions(?:\/days)?$/.test(url.pathname) ||
      url.pathname === "/internal/admin/sim/lookup" ||
      url.pathname === "/internal/admin/sim/cards" ||
      url.pathname === "/internal/admin/sim/cards/import" ||
      url.pathname === "/internal/admin/sim/cards/sync" ||
      /^\/internal\/admin\/sim\/cards\/[0-9A-Za-z]{19,20}$/.test(url.pathname) ||
      url.pathname === "/internal/admin/sim/refresh" ||
      isSimActivationUpstream(url.pathname) ||
      isSimAccountUpstream(url.pathname) ||
      url.pathname === "/internal/admin/ota/legacy-packages" ||
      /^\/internal\/admin\/ota\/legacy-packages\/(150001|150002|150003|150004)$/.test(url.pathname)
    )
  );
}

export function isAllowedOtaAdminBase(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "http:" &&
      url.hostname === "172.18.0.1" &&
      url.port === "8086" &&
      url.username === "" &&
      url.password === "" &&
      (url.pathname === "" || url.pathname === "/") &&
      url.search === "" &&
      url.hash === ""
    );
  } catch {
    return false;
  }
}

export function isAllowedFlashAdminBase(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "http:" &&
      url.hostname === "172.18.0.1" &&
      url.port === "8090" &&
      url.username === "" &&
      url.password === "" &&
      (url.pathname === "" || url.pathname === "/") &&
      url.search === "" &&
      url.hash === ""
    );
  } catch {
    return false;
  }
}
