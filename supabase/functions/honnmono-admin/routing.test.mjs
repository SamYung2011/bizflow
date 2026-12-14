import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { prepareSetparamBody } from "./setparam-password.mjs";

import {
  DEVICE_UNBIND_TIMEOUT_MS,
  MAX_REQUEST_JSON_BYTES,
  SIM_IMPORT_MAX_REQUEST_BYTES,
  SIM_LOOKUP_TIMEOUT_MS,
  UPSTREAM_TIMEOUT_MS,
  isAllowedFlashAdminBase,
  isAllowedHonnmonoApiBase,
  isAllowedHonnmonoUpstream,
  isAllowedOtaAdminBase,
  isMainAccessRoute,
  isOneLinkGroupPermissionError,
  mapHonnmonoAdminPath,
  mapFlashAdminPath,
  mapOtaAdminPath,
  maxRequestBytesFor,
  stripFunctionPrefix,
  upstreamTimeoutFor,
  validateOtaAdminBody,
} from "./routing.mjs";

test("passes only the explicit SIM discovery permission error to the administrator", () => {
  const error = { error: "onelink_group_not_subscribed", detail: "internal details" };
  const path = "/internal/admin/sim/cards/sync";
  assert.equal(isOneLinkGroupPermissionError(path, 403, error), true);
  assert.equal(isOneLinkGroupPermissionError(path, 401, error), false);
  assert.equal(isOneLinkGroupPermissionError(path, 403, { error: "Forbidden" }), false);
  assert.equal(isOneLinkGroupPermissionError("/internal/admin/sim/cards", 403, error), false);
});

test("promo permits staff reads, writes and PATCH while rejecting DELETE and traversal", () => {
  for (const [path, method] of [["/promo/offers", "GET"], ["/promo/offers", "POST"],
    ["/promo/offers/42", "PATCH"], ["/promo/coupons/9/use", "POST"], ["/promo/coupons/9/void", "POST"]]) {
    assert.equal(mapHonnmonoAdminPath(path, method), `/internal/admin${path}`);
    assert.equal(isMainAccessRoute(path, method), true);
  }
  for (const path of ["/promo/offers/42", "/promo/coupons/9"])
    assert.equal(mapHonnmonoAdminPath(path, "DELETE"), "");
  assert.equal(mapHonnmonoAdminPath("/promo/..%2Fsupport/cases", "GET"), "");
});

test("routes only flash parameter writes and recent reads to ota-admin", () => {
  const write = "/devices/flash-setparam";
  const recent = "/devices/flash-setparam/recent";
  assert.equal(mapOtaAdminPath(write, "POST"), write);
  assert.equal(mapOtaAdminPath(recent, "GET"), recent);
  assert.equal(mapOtaAdminPath(write, "GET"), "");
  assert.equal(mapOtaAdminPath(recent, "POST"), "");
  assert.equal(mapOtaAdminPath(`${recent}/extra`, "GET"), "");
  assert.equal(mapFlashAdminPath(write, "POST"), "");
  assert.equal(mapHonnmonoAdminPath(write, "POST"), "");
  assert.equal(mapOtaAdminPath("/devices/flash/A/unbind", "POST"), "");
  const body = JSON.stringify({ params: { rated_current: 4000 }, all: true });
  assert.equal(validateOtaAdminBody(body), body);
});

test("current changes require the operator password and strip it before forwarding", async () => {
  const common = { operatorEmail: "operator@example.com", supabaseUrl: "https://example.supabase.co", anonKey: "anon" };
  const current = { params: { rated_current: 4000 }, all: true };
  const noPassword = await prepareSetparamBody(JSON.stringify(current), { ...common, fetchImpl: () => { throw new Error("must not fetch"); } });
  assert.deepEqual(noPassword, { error: "password_required", status: 403 });

  const authCalls = [];
  const wrong = await prepareSetparamBody(JSON.stringify({ ...current, password: "incorrect-test-value" }), {
    ...common,
    fetchImpl: async (url, options) => {
      authCalls.push({ url, options });
      return { status: 400 };
    },
  });
  assert.deepEqual(wrong, { error: "password_incorrect", status: 403 });
  assert.equal(authCalls.length, 1);
  assert.match(authCalls[0].url, /\/auth\/v1\/token\?grant_type=password$/);
  assert.equal(JSON.parse(authCalls[0].options.body).email, common.operatorEmail);

  const validCalls = [];
  const valid = await prepareSetparamBody(JSON.stringify({ ...current, password: "correct-test-value" }), {
    ...common,
    fetchImpl: async (url, options) => {
      validCalls.push({ url, options });
      return url.includes("/token?")
        ? { status: 200, json: async () => ({ access_token: "new-temp-token" }) }
        : { status: 204 };
    },
  });
  assert.deepEqual(JSON.parse(valid.body), current);
  assert.equal(validCalls.length, 2);
  assert.match(validCalls[1].url, /\/auth\/v1\/logout\?scope=local$/);
  assert.equal(validCalls[1].options.headers.Authorization, "Bearer new-temp-token");

  const voltage = { params: { max_voltage: 6000 }, all: true, password: "unused-test-value" };
  const withoutCurrent = await prepareSetparamBody(JSON.stringify(voltage), {
    ...common, fetchImpl: () => { throw new Error("voltage must not reauthenticate"); },
  });
  assert.deepEqual(JSON.parse(withoutCurrent.body), { params: voltage.params, all: true });
  const source = await readFile(new URL("./index.ts", import.meta.url), "utf8");
  assert.match(source, /prepareSetparamBody\(otaBody,/);
  assert.match(source, /otaBody = prepared\.body/);
});

test("session-day calendars use the same upstream as each device's sessions", () => {
  const flash = "/devices/flash/0DB897000000000000000000/sessions/days";
  const dcPro = "/devices/dc-pro/CERT_DC_1/sessions/days";
  const upstream = "/internal/admin/adapter-devices/dc-pro/CERT_DC_1/sessions/days";
  assert.equal(mapOtaAdminPath(flash, "GET"), flash);
  assert.equal(mapHonnmonoAdminPath(flash, "GET"), "");
  assert.equal(mapHonnmonoAdminPath(dcPro, "GET"), upstream);
  assert.equal(mapOtaAdminPath(dcPro, "GET"), "");
  assert.equal(isAllowedHonnmonoUpstream(new URL(`https://app-api.honnmono.top${upstream}?month=2026-09`)), true);
  assert.equal(mapFlashAdminPath(flash, "GET"), "");
});

test("session-day calendars reject writes, extra path segments and unsupported devices", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.equal(mapOtaAdminPath("/devices/flash/A/sessions/days", method), "");
    assert.equal(mapHonnmonoAdminPath("/devices/dc-pro/A/sessions/days", method), "");
  }
  for (const suffix of ["/days/extra", "/days%2fextra", "/days-other"]) {
    assert.equal(mapOtaAdminPath(`/devices/flash/A/sessions${suffix}`, "GET"), "");
    assert.equal(mapHonnmonoAdminPath(`/devices/dc-pro/A/sessions${suffix}`, "GET"), "");
    assert.equal(isAllowedHonnmonoUpstream(new URL(`https://app-api.honnmono.top/internal/admin/adapter-devices/dc-pro/A/sessions${suffix}`)), false);
  }
  assert.equal(mapHonnmonoAdminPath("/devices/unknown/A/sessions/days", "GET"), "");
  assert.equal(mapOtaAdminPath("/devices/flash/%2e%2e/sessions/days", "GET"), "");
});


test("maps only the feedback and device-admin routes", () => {
  assert.equal(stripFunctionPrefix("/honnmono-admin/feedback"), "/feedback");
  assert.equal(mapHonnmonoAdminPath("/feedback", "GET"), "/internal/admin/feedback");
  assert.equal(mapHonnmonoAdminPath("/feedback/", "GET"), "/internal/admin/feedback");
  assert.equal(
    mapHonnmonoAdminPath("/feedback/42", "GET"),
    "/internal/admin/feedback/42",
  );
  assert.equal(
    mapHonnmonoAdminPath("/feedback/42/log-link", "POST"),
    "/internal/admin/feedback/42/log-link",
  );
  assert.equal(
    mapHonnmonoAdminPath("/device/binding", "GET"),
    "/internal/admin/device/binding",
  );
  assert.equal(
    mapHonnmonoAdminPath("/device/unbind", "POST"),
    "/internal/admin/device/unbind",
  );
});

test("northbound staff routes map to Shenzhen and reject traversal or unsupported verbs", () => {
  assert.equal(mapHonnmonoAdminPath("/northbound/cases", "GET"), "/internal/admin/northbound/cases");
  assert.equal(mapHonnmonoAdminPath("/northbound/cases/42/stage", "POST"), "/internal/admin/northbound/cases/42/stage");
  assert.equal(mapHonnmonoAdminPath("/northbound/files/abc/proof%20one.jpg", "GET"),
    "/internal/admin/northbound/files/abc/proof%20one.jpg");
  assert.equal(isMainAccessRoute("/northbound/cases", "GET"), true);
  assert.equal(isAllowedHonnmonoUpstream(new URL("https://app-api.honnmono.top/internal/admin/northbound/cases")), true);
  for (const path of ["/northbound/..%2Fsupport/cases", "/northbound/%2e%2e%5csupport/cases",
    "/northbound/cases//42", "/northbound/cases/%2e%2e%2f42"]) {
    assert.equal(mapHonnmonoAdminPath(path, "GET"), "", path);
  }
  assert.equal(mapHonnmonoAdminPath("/northbound/cases", "DELETE"), "");
  assert.equal(isAllowedHonnmonoUpstream(new URL("https://app-api.honnmono.top/internal/admin/northbound/%2e%2e%2Fsupport")), false);
});

test("insurance staff routes require main access and reject path traversal", () => {
  assert.equal(mapHonnmonoAdminPath("/insurance/items", "GET"), "/internal/admin/insurance/items");
  assert.equal(mapHonnmonoAdminPath("/insurance/claims/42/stage", "POST"), "/internal/admin/insurance/claims/42/stage");
  assert.equal(mapHonnmonoAdminPath("/insurance/files/abc/proof%20one.jpg", "GET"),
    "/internal/admin/insurance/files/abc/proof%20one.jpg");
  assert.equal(isMainAccessRoute("/insurance/items", "GET"), true);
  assert.equal(isAllowedHonnmonoUpstream(new URL("https://app-api.honnmono.top/internal/admin/insurance/items")), true);
  for (const path of ["/insurance/..%2Fsupport/items", "/insurance/%2e%2e%5csupport/items",
    "/insurance/items//42", "/insurance/items/%2e%2e%2f42"]) {
    assert.equal(mapHonnmonoAdminPath(path, "GET"), "", path);
  }
  assert.equal(mapHonnmonoAdminPath("/insurance/items", "DELETE"), "");
  assert.equal(isAllowedHonnmonoUpstream(new URL("https://app-api.honnmono.top/internal/admin/insurance/%2e%2e%2Fsupport")), false);
});


test("rejects writes, raw download proxying, and unrelated routes", () => {
  assert.equal(mapHonnmonoAdminPath("/feedback", "POST"), "");
  assert.equal(mapHonnmonoAdminPath("/feedback/42", "DELETE"), "");
  assert.equal(mapHonnmonoAdminPath("/feedback-log/token", "GET"), "");
  assert.equal(mapHonnmonoAdminPath("/internal/admin/feedback", "GET"), "");
  assert.equal(mapHonnmonoAdminPath("/feedback/0", "GET"), "");
  assert.equal(mapHonnmonoAdminPath("/feedback/not-an-id", "GET"), "");
  assert.equal(mapHonnmonoAdminPath("/device/binding", "POST"), "");
  assert.equal(mapHonnmonoAdminPath("/device/unbind", "GET"), "");
  assert.equal(mapHonnmonoAdminPath("/device/unbind/extra", "POST"), "");
});


test("maps only the five OneLink SIM routes", () => {
  assert.equal(
    stripFunctionPrefix("/honnmono-admin/sim/lookup"),
    "/sim/lookup",
  );
  assert.equal(
    mapHonnmonoAdminPath("/sim/lookup", "GET"),
    "/internal/admin/sim/lookup",
  );
  assert.equal(
    mapHonnmonoAdminPath("/sim/cards", "GET"),
    "/internal/admin/sim/cards",
  );
  assert.equal(
    mapHonnmonoAdminPath("/sim/cards", "POST"),
    "/internal/admin/sim/cards",
  );
  assert.equal(
    mapHonnmonoAdminPath("/sim/cards/", "POST"),
    "/internal/admin/sim/cards",
  );
  assert.equal(
    mapHonnmonoAdminPath("/sim/cards/import", "POST"),
    "/internal/admin/sim/cards/import",
  );
  assert.equal(
    mapHonnmonoAdminPath("/sim/refresh", "POST"),
    "/internal/admin/sim/refresh",
  );
  // The lookup itself is read-only, the refresh is the only write that reaches
  // OneLink, and nothing else under /sim is proxied.
  assert.equal(mapHonnmonoAdminPath("/sim/lookup", "POST"), "");
  assert.equal(mapHonnmonoAdminPath("/sim/lookup", "DELETE"), "");
  assert.equal(mapHonnmonoAdminPath("/sim/refresh", "GET"), "");
  assert.equal(mapHonnmonoAdminPath("/sim/cards/import", "GET"), "");
  assert.equal(mapHonnmonoAdminPath("/sim/cards/89860480192090995900", "GET"), "");
  assert.equal(mapHonnmonoAdminPath("/sim", "GET"), "");
  assert.equal(mapHonnmonoAdminPath("/sim/recharge", "POST"), "");
  // SIM paths must not leak into the OTA or flash-admin branches.
  assert.equal(mapOtaAdminPath("/sim/lookup", "GET"), "");
  assert.equal(mapFlashAdminPath("/sim/refresh", "POST"), "");
});


test("gives the SIM lookup and refresh a 60s upstream budget", () => {
  assert.equal(UPSTREAM_TIMEOUT_MS, 10_000);
  assert.equal(DEVICE_UNBIND_TIMEOUT_MS, 90_000);
  assert.equal(SIM_LOOKUP_TIMEOUT_MS, 60_000);
  // Shenzhen chains five or six OneLink calls per lookup, so ten seconds is
  // not enough; a forced refresh repeats the same chain.
  assert.equal(
    upstreamTimeoutFor("/internal/admin/sim/lookup"),
    SIM_LOOKUP_TIMEOUT_MS,
  );
  assert.equal(
    upstreamTimeoutFor("/internal/admin/sim/refresh"),
    SIM_LOOKUP_TIMEOUT_MS,
  );
  assert.equal(
    upstreamTimeoutFor("/internal/admin/device/unbind"),
    DEVICE_UNBIND_TIMEOUT_MS,
  );
  assert.equal(upstreamTimeoutFor("/internal/admin/sim/cards/import"), SIM_LOOKUP_TIMEOUT_MS);
  assert.equal(upstreamTimeoutFor("/internal/admin/sim/accounts"), SIM_LOOKUP_TIMEOUT_MS);
  for (const upstreamPath of [
    "/internal/admin/sim/cards",
    "/internal/admin/feedback",
    "/internal/admin/feedback/42/log-link",
    "/internal/admin/device/binding",
    "/internal/admin/adapter-devices/dc-pro",
    "/internal/admin/ota/legacy-packages",
    "",
  ]) {
    assert.equal(
      upstreamTimeoutFor(upstreamPath),
      UPSTREAM_TIMEOUT_MS,
      `${upstreamPath} must keep the default upstream timeout`,
    );
  }
});


test("gives the SIM bulk import a 64 KB request body budget", () => {
  assert.equal(MAX_REQUEST_JSON_BYTES, 16_384);
  assert.equal(SIM_IMPORT_MAX_REQUEST_BYTES, 65_536);
  // 500 pasted lines of "iccid,imei,remark" run to roughly 22 KB, which the
  // default 16 KB cap would reject with a 413.
  assert.equal(
    maxRequestBytesFor("/internal/admin/sim/cards/import"),
    SIM_IMPORT_MAX_REQUEST_BYTES,
  );
  assert.ok(SIM_IMPORT_MAX_REQUEST_BYTES > 500 * 45);
  for (const upstreamPath of [
    "/internal/admin/sim/cards",
    "/internal/admin/sim/refresh",
    "/internal/admin/sim/lookup",
    "/internal/admin/device/unbind",
    "/internal/admin/feedback/42/log-link",
    "/internal/admin/ota/legacy-packages/150001",
    "",
  ]) {
    assert.equal(
      maxRequestBytesFor(upstreamPath),
      MAX_REQUEST_JSON_BYTES,
      `${upstreamPath} must keep the default request body cap`,
    );
  }
});


test("maps only the OTA package read and replace routes", () => {
  assert.equal(stripFunctionPrefix("/honnmono-admin/ota/package"), "/ota/package");
  assert.equal(mapOtaAdminPath("/ota/package", "GET"), "/package");
  assert.equal(mapOtaAdminPath("/ota/package/", "POST"), "/package");
  assert.equal(mapOtaAdminPath("/ota/package", "DELETE"), "");
  assert.equal(mapOtaAdminPath("/ota/package/inspect", "POST"), "/package/inspect");
  assert.equal(mapOtaAdminPath("/ota/package/inspect", "GET"), "");
  assert.equal(isMainAccessRoute("/ota/package/inspect", "POST"), false);
  assert.equal(mapOtaAdminPath("/ota/backups", "GET"), "");
  assert.equal(mapOtaAdminPath("/package", "GET"), "");
});


test("routes flash OTA detail reads without widening other methods or services", () => {
  assert.equal(mapOtaAdminPath("/devices/flash/CERT_1/ota", "GET"), "/devices/flash/CERT_1/ota");
  for (const method of ["POST", "DELETE", "PUT"]) assert.equal(mapOtaAdminPath("/devices/flash/CERT_1/ota", method), "");
  for (const path of ["/devices/dc-pro/CERT_1/ota", "/devices/flash/CERT_1/ota/extra", "/devices/flash/CERT%2F1/ota"]) assert.equal(mapOtaAdminPath(path, "GET"), "");
  assert.equal(mapHonnmonoAdminPath("/devices/flash/CERT_1/ota", "GET"), "");
  assert.equal(mapFlashAdminPath("/devices/flash/CERT_1/ota", "GET"), "");
  assert.equal(validateOtaAdminBody('{"action":"untask"}'), '{"action":"untask"}');
});

test("maps only the flash-device key-rotation write to the HK test-server", () => {
  assert.equal(
    mapFlashAdminPath("/devices/flash/CERT_1/unbind", "POST"),
    "/internal/admin/devices/flash/CERT_1/unbind",
  );
  assert.equal(mapFlashAdminPath("/devices/flash/CERT_1/unbind/", "POST"), "/internal/admin/devices/flash/CERT_1/unbind");
  assert.equal(mapFlashAdminPath("/devices/flash/CERT_1/unbind", "GET"), "");
  assert.equal(mapFlashAdminPath("/devices/dc-pro/CERT_1/unbind", "POST"), "");
  assert.equal(mapFlashAdminPath("/devices/flash/CERT_1/actions", "POST"), "");
});


test("preserves optional OTA package version fields in the forwarded JSON", () => {
  const body = {
    filename: "gbccs25.bin",
    content_base64: "AQIDBA==",
    mainver: 1,
    subver: 20,
  };
  const rawBody = JSON.stringify(body);
  assert.equal(validateOtaAdminBody(rawBody), rawBody);
  assert.deepEqual(JSON.parse(validateOtaAdminBody(rawBody)), body);
  assert.throws(() => validateOtaAdminBody("[]"), TypeError);
  assert.throws(() => validateOtaAdminBody("not-json"), SyntaxError);
});


test("pins the bridge to the Shenzhen app-api host and JSON endpoints", () => {
  assert.equal(isAllowedHonnmonoApiBase("https://app-api.honnmono.top"), true);
  assert.equal(isAllowedHonnmonoApiBase("https://app-api.honnmono.top/"), true);
  assert.equal(isAllowedHonnmonoApiBase("http://app-api.honnmono.top"), false);
  assert.equal(isAllowedHonnmonoApiBase("https://evil.example"), false);
  assert.equal(
    isAllowedHonnmonoUpstream(
      new URL("https://app-api.honnmono.top/internal/admin/feedback?page=1"),
    ),
    true,
  );
  assert.equal(
    isAllowedHonnmonoUpstream(
      new URL("https://app-api.honnmono.top/internal/admin/feedback/42/log-link"),
    ),
    true,
  );
  assert.equal(
    isAllowedHonnmonoUpstream(
      new URL(
        "https://app-api.honnmono.top/internal/admin/device/binding?imei=862635066123456",
      ),
    ),
    true,
  );
  assert.equal(
    isAllowedHonnmonoUpstream(
      new URL("https://app-api.honnmono.top/internal/admin/device/unbind"),
    ),
    true,
  );
  for (const pathname of [
    "/internal/admin/sim/lookup",
    "/internal/admin/sim/cards",
    "/internal/admin/sim/cards/import",
    "/internal/admin/sim/refresh",
  ]) {
    assert.equal(
      isAllowedHonnmonoUpstream(
        new URL(`https://app-api.honnmono.top${pathname}`),
      ),
      true,
    );
  }
  assert.equal(
    isAllowedHonnmonoUpstream(
      new URL("https://app-api.honnmono.top/internal/admin/sim"),
    ),
    false,
  );
  assert.equal(
    isAllowedHonnmonoUpstream(
      new URL("https://app-api.honnmono.top/internal/admin/sim/cards/extra"),
    ),
    false,
  );
  assert.equal(
    isAllowedHonnmonoUpstream(
      new URL("https://app-api.honnmono.top/internal/admin/feedback-log/token"),
    ),
    false,
  );
});


test("accepts a clean internal OTA service base and rejects unsafe URL shapes", () => {
  assert.equal(isAllowedOtaAdminBase("http://172.18.0.1:8086"), true);
  assert.equal(isAllowedOtaAdminBase("http://127.0.0.1:8086/"), false);
  assert.equal(isAllowedOtaAdminBase("ftp://172.18.0.1:8086"), false);
  assert.equal(isAllowedOtaAdminBase("http://user:pass@172.18.0.1:8086"), false);
  assert.equal(isAllowedOtaAdminBase("http://172.18.0.1:8086/base"), false);
  assert.equal(isAllowedOtaAdminBase("http://172.18.0.1:8086?next=evil"), false);
});


test("pins the flash admin service to the HK Docker bridge", () => {
  assert.equal(isAllowedFlashAdminBase("http://172.18.0.1:8090"), true);
  assert.equal(isAllowedFlashAdminBase("http://127.0.0.1:8090"), false);
  assert.equal(isAllowedFlashAdminBase("https://172.18.0.1:8090"), false);
  assert.equal(isAllowedFlashAdminBase("http://user:pass@172.18.0.1:8090"), false);
  assert.equal(isAllowedFlashAdminBase("http://172.18.0.1:8090/base"), false);
  assert.equal(isAllowedFlashAdminBase("http://172.18.0.1:8090?next=evil"), false);
});


test("main-site employees can read device lists and details, and queue flash actions", () => {
  for (const [path, method] of [
    ["/device/binding", "GET"], ["/device/unbind", "POST"],
    ["/devices/flash?page=2&limit=20", "GET"], ["/devices/dc-pro?query=A", "GET"],
    ["/devices/flash/A_1/ota", "GET"],
    ["/devices/flash/A_1/sessions?page=2", "GET"],
    ["/devices/flash/A_1/sessions/days?month=2026-09", "GET"],
    ["/devices/dc-pro/A_1/sessions?page=2", "GET"],
    ["/devices/dc-pro/A_1/sessions/days?month=2026-09", "GET"],
    ["/devices/flash/A_1/uploads/42", "GET"],
    ["/ota/package", "GET"], ["/devices/flash/A_1/actions", "POST"],
  ]) assert.equal(isMainAccessRoute(path, method), true, `${method} ${path}`);
});

test("main-site employees cannot change packages, parameters, bindings or admin-only data", () => {
  for (const [path, method] of [
    ["/device/binding", "POST"], ["/device/unbind", "GET"],
    ["/device/unbind/extra", "POST"], ["/device/unbind/", "POST"],
    ["/device/binding/", "GET"], ["/device/unbind%2fextra", "POST"],
    ["/feedback", "GET"], ["/feedback/1", "GET"], ["/feedback/1/log-link", "POST"],
    ["/devices/flash-setparam", "POST"], ["/devices/flash-setparam/recent", "GET"],
    ["/devices/flash/A/unbind", "POST"], ["/devices/flash/A/actions", "GET"],
    ["/devices/flash/A/uploads/0", "GET"], ["/devices/dc-pro/A/ota", "GET"],
    ["/devices/flash/A/ota/extra", "GET"], ["/devices/flash/%2f/actions", "POST"],
    ["/sim/lookup", "GET"], ["/sim/cards", "GET"], ["/sim/refresh", "POST"],
    ["/ota/package", "POST"],
    ["/ota/legacy-packages", "GET"], ["/ota/legacy-packages/150001", "POST"],
  ]) assert.equal(isMainAccessRoute(path, method), false, `${method} ${path}`);
});


test("support maps JSON, file and upload routes and admits main-site employees", () => {
  for (const method of ["GET", "POST", "DELETE"]) {
    assert.equal(isMainAccessRoute("/support/conversations", method), true);
    assert.equal(mapHonnmonoAdminPath("/support/conversations", method), "/internal/admin/support/conversations");
  }
  assert.equal(mapHonnmonoAdminPath("/support/upload/cf-one", "POST"), "/internal/cloud-storage/upload/cf-one");
  assert.equal(mapHonnmonoAdminPath("/support/files/cf-one/photo.png", "GET"), "/internal/admin/support/files/cf-one/photo.png");
  assert.equal(mapHonnmonoAdminPath("/support/upload/cf-one", "GET"), "");
  for (const path of ["/support/../feedback", "/support/%2e%2e/feedback", "/support/files/%2f/one", "/support//feedback"])
    assert.equal(mapHonnmonoAdminPath(path, "GET"), "");
  for (const path of ["/internal/admin/support/conversations", "/internal/admin/support/files/id/image.png", "/internal/cloud-storage/upload/cf-one"])
    assert.equal(isAllowedHonnmonoUpstream(new URL(`https://app-api.honnmono.top${path}`)), true);
  assert.equal(isAllowedHonnmonoUpstream(new URL("https://app-api.honnmono.top/internal/cloud-storage/file/cf-one/name")), false);
  assert.equal(isAllowedHonnmonoUpstream(new URL("https://evil.test/internal/admin/support/conversations")), false);
});


test("knowledge SK1-SK8 mapping, staff access, unsupported methods and traversal", () => {
  for (const [path, method] of [["/knowledge/topics", "GET"], ["/knowledge/topics", "POST"],
    ["/knowledge/topics/1", "GET"], ["/knowledge/topics/1", "PATCH"],
    ["/knowledge/articles", "GET"], ["/knowledge/articles", "POST"],
    ["/knowledge/articles/2", "GET"], ["/knowledge/articles/2", "PATCH"]]) {
    assert.equal(mapHonnmonoAdminPath(path, method), `/internal/admin${path}`);
    assert.equal(isMainAccessRoute(path, method), true);
    assert.equal(isAllowedHonnmonoUpstream(new URL(`https://app-api.honnmono.top/internal/admin${path}`)), true);
  }
  for (const path of ["/knowledge/topics/1", "/knowledge/articles/2"])
    assert.equal(mapHonnmonoAdminPath(path, "DELETE"), "");
  for (const path of ["/knowledge/..%2Fsupport/cases", "/knowledge/%2e%2e/topics", "/knowledge/%5c/topics", "/knowledge/%broken"])
    assert.equal(mapHonnmonoAdminPath(path, "GET"), "");
});

test("banner staff routes map only their documented methods with promo permissions", () => {
  for (const [path, method] of [["/items", "GET"], ["/items", "POST"], ["/items/32", "PATCH"],
    ["/items/reorder", "POST"], ["/upload", "POST"], ["/images", "POST"]]) {
    assert.equal(mapHonnmonoAdminPath("/banner" + path, method), "/internal/admin/banner" + path);
    assert.equal(isMainAccessRoute("/banner" + path, method), isMainAccessRoute("/promo/offers", method));
  }
  assert.equal(mapHonnmonoAdminPath("/banner/upload/xy-11", "POST"), "/internal/cloud-storage/upload/xy-11");
  for (const [path, method] of [["/items/32", "DELETE"], ["/upload/abc", "GET"], ["/items/reorder", "PATCH"],
    ["/items/0", "PATCH"], ["/upload/a%2fb", "POST"], ["/unused", "GET"]]) {
    assert.equal(mapHonnmonoAdminPath("/banner" + path, method), "");
  }
});
