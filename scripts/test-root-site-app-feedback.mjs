import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  HonnmonoAdminError,
  assertHonnmonoAdminRequest,
  formatFeedbackTime,
  normalizeFeedbackLogStatus,
  safeHttpUrl,
} from "../root-site/bizflow/app-feedback-api.js";
import {
  appFeedbackCopy,
  translateAppFeedback,
} from "../root-site/bizflow/app-feedback-i18n.js";
import {
  ADAPTER_SESSION_HISTORY_DAYS,
  adapterActionsForKind,
  adapterLiveMetrics,
  adapterListSignature,
  adapterOtaPackages,
  adapterSessionMinDate,
  adapterSessionSubPath,
  flashUnbindDisabled,
  flashUnbindRequest,
  flashLockSourceKeys,
} from "../root-site/bizflow/app-feedback.js";
import {
  createDeviceUnbindController,
  createDeviceUnbindState,
  deviceExpectedUserId,
  isValidDeviceImei,
  renderDeviceUnbind,
} from "../root-site/bizflow/app-feedback-device.js";
import {
  OTA_MAX_FILE_BYTES,
  createOtaPackageController,
  createOtaPackageState,
  otaFileToBase64,
  parseOtaVersion,
  renderOtaPackage,
  validateLegacyOtaFile,
  validateOtaFile,
  validateOtaVersion,
} from "../root-site/bizflow/app-feedback-ota.js";
import {
  SIM_CARDS_PAGE_SIZE,
  SIM_IMPORT_MAX_LINES,
  createSimCardController,
  createSimCardState,
  detectSimQueryKind,
  formatSimData,
  normalizeSimQuery,
  renderSimCards,
  simCardsPageCount,
  simCardsSubPath,
  simDaysLeftLevel,
  simImportLineCount,
  simLookupSubPath,
  simManualRequestBody,
  simUsagePercent,
} from "../root-site/bizflow/app-feedback-sim.js";
import {
  MAX_REQUEST_JSON_BYTES,
  SIM_IMPORT_MAX_REQUEST_BYTES,
  SIM_LOOKUP_TIMEOUT_MS,
  UPSTREAM_TIMEOUT_MS,
  isAllowedHonnmonoUpstream,
  mapHonnmonoAdminPath,
  maxRequestBytesFor,
  upstreamTimeoutFor,
} from "../supabase/functions/honnmono-admin/routing.mjs";
import {
  DEVICES_POLL_INTERVAL_MS,
  FEEDBACK_POLL_INTERVAL_MS,
  FEEDBACK_POLL_MAX_INTERVAL_MS,
  applyFeedbackListPayload,
  createFeedbackPoller,
  feedbackListSignature,
  feedbackPollDelay,
} from "../root-site/bizflow/app-feedback-poller.js";
import { createAdapterOtaLoader, renderAdapterLocation, renderAdapterOta } from "../root-site/bizflow/app-feedback-device-live.js";
import {
  createFlashSetparamController,
  createFlashSetparamState,
  formatSetparamValue,
  matchFlashCertid,
  renderFlashSetparam,
  selectedWorkMode,
  setparamConfirmationLines,
  setparamCurrentStepNote,
  setparamErrorText,
  setparamOperatorText,
  setparamStatusText,
  toSetparamProtocolValue,
  WORK_MODES,
} from "../root-site/bizflow/app-feedback-setparam.js";
import { wgs84ToGcj02 } from "../root-site/bizflow/geo-coords.js";
import { SECTION_MENU_ITEMS } from "../root-site/components/navigation-registry.js";
import { dictionaries } from "../root-site/shell/shell-i18n.js";
import { createRouteFrame } from "../root-site/spa/route-menu.js";
import { routeManifest, spaRouteAllowlist } from "../root-site/spa/route-manifest.js";

const read = (relative) =>
  readFile(new URL(`../${relative}`, import.meta.url), "utf8");

function createFakeDocument(initialVisibility = "visible") {
  const listeners = new Map();
  return {
    visibilityState: initialVisibility,
    addEventListener(type, handler) {
      const handlers = listeners.get(type) ?? new Set();
      handlers.add(handler);
      listeners.set(type, handlers);
    },
    removeEventListener(type, handler) {
      listeners.get(type)?.delete(handler);
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
    async setVisibility(nextVisibility) {
      this.visibilityState = nextVisibility;
      for (const handler of listeners.get("visibilitychange") ?? []) {
        await handler({ type: "visibilitychange" });
      }
    },
  };
}

function createFakeScope() {
  const cleanups = [];
  const timers = new Map();
  const abortController = new AbortController();
  let nextTimerId = 1;
  let current = true;
  return {
    timers,
    signal: abortController.signal,
    isCurrent: () => current,
    onCleanup(cleanup) {
      cleanups.push(cleanup);
      return cleanup;
    },
    listen(target, type, handler) {
      target.addEventListener(type, handler);
      this.onCleanup(() => target.removeEventListener(type, handler));
    },
    timeout(callback, delay) {
      const id = nextTimerId;
      nextTimerId += 1;
      timers.set(id, { callback, delay });
      this.onCleanup(() => timers.delete(id));
      return id;
    },
    nextDelay() {
      return timers.values().next().value?.delay ?? null;
    },
    async runNextTimer() {
      const entry = timers.entries().next().value;
      assert.ok(entry, "a polling timer must be scheduled");
      const [id, timer] = entry;
      timers.delete(id);
      await timer.callback();
    },
    dispose() {
      current = false;
      abortController.abort();
      for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    },
  };
}

for (const subPath of [
  "/feedback",
  "/feedback?page=2&pageSize=20&clientModel=Android",
  "/feedback/1",
  "/feedback/999",
]) {
  assert.doesNotThrow(() => assertHonnmonoAdminRequest(subPath, "GET"));
}
assert.doesNotThrow(() =>
  assertHonnmonoAdminRequest("/feedback/9/log-link", "POST"),
);
assert.doesNotThrow(() =>
  assertHonnmonoAdminRequest(
    "/device/binding?imei=862635066123456",
    "GET",
  ),
);
assert.doesNotThrow(() =>
  assertHonnmonoAdminRequest("/device/unbind", "POST"),
);
assert.doesNotThrow(() =>
  assertHonnmonoAdminRequest("/ota/package", "GET"),
);
assert.doesNotThrow(() =>
  assertHonnmonoAdminRequest("/ota/package", "POST"),
);
for (const [method, subPath] of [
  ["GET", "/ota/legacy-packages"],
  ["POST", "/ota/legacy-packages/150001"],
  ["GET", "/devices/flash?page=1&pageSize=20&query=flash"],
  ["GET", "/devices/dc-pro?page=2&pageSize=20"],
  ["GET", "/devices/flash/CERT_1/sessions?date=2026-08-17&page=1&pageSize=20"],
  ["GET", "/devices/dc-pro/CERT_2/sessions?date=2026-08-17&page=1&pageSize=20"],
  ["GET", "/devices/flash/CERT_1/uploads/9"],
  ["POST", "/devices/flash/CERT_1/actions"],
  ["POST", "/devices/flash/CERT_1/unbind"],
]) {
  assert.doesNotThrow(() => assertHonnmonoAdminRequest(subPath, method));
}
for (const [method, subPath] of [
  ["GET", "/feedback/0"],
  ["GET", "/feedback/-1"],
  ["GET", "/feedback/1/log-link"],
  ["POST", "/feedback"],
  ["POST", "/feedback/1"],
  ["DELETE", "/feedback/1"],
  ["GET", "//evil.example/feedback"],
  ["GET", "/feedback#https://evil.example"],
  ["GET", "/device/binding"],
  ["GET", "/device/binding?imei=123"],
  ["GET", "/device/binding?imei=862635066123456&extra=1"],
  ["POST", "/device/binding?imei=862635066123456"],
  ["GET", "/device/unbind"],
  ["POST", "/device/unbind/extra"],
  ["DELETE", "/ota/package"],
  ["GET", "/ota/package?extra=1"],
  ["POST", "/ota/backups"],
  ["POST", "/ota/legacy-packages/150005"],
  ["GET", "/devices/flash/CERT_1/uploads/0"],
  ["POST", "/devices/dc-pro/CERT_2/actions"],
  ["POST", "/devices/dc-pro/CERT_2/unbind"],
]) {
  assert.throws(
    () => assertHonnmonoAdminRequest(subPath, method),
    (error) =>
      error instanceof HonnmonoAdminError && error.code === "requestError",
    `${method} ${subPath} must remain outside the browser allowlist`,
  );
}

assert.equal(safeHttpUrl("https://logs.example/x.zip"), "https://logs.example/x.zip");
assert.equal(safeHttpUrl("http://logs.example/x.zip"), "http://logs.example/x.zip");
assert.equal(safeHttpUrl("https://user:pass@logs.example/x.zip"), "");
assert.equal(safeHttpUrl("javascript:alert(1)"), "");
assert.equal(safeHttpUrl("//logs.example/x.zip"), "");
assert.equal(normalizeFeedbackLogStatus({ logStatus: "available" }), "available");
assert.equal(
  normalizeFeedbackLogStatus({
    logStatus: "external",
    logExternalUrl: "https://logs.example/x.zip",
  }),
  "external",
);
assert.equal(
  normalizeFeedbackLogStatus({
    logStatus: "external",
    logExternalUrl: "https://user:pass@logs.example/x.zip",
  }),
  "expired",
);
assert.equal(normalizeFeedbackLogStatus({ logStatus: "expired" }), "expired");
assert.equal(normalizeFeedbackLogStatus({ logStatus: "mystery" }), "expired");
assert.match(formatFeedbackTime(1_700_000_000, "zh"), /\d/);
assert.equal(formatFeedbackTime("not-a-timestamp", "en"), "not-a-timestamp");

assert.deepEqual(adapterActionsForKind("flash"), [
  "unbind",
  "force_ota",
  "lock",
  "unlock",
  "untask",
]);
assert.deepEqual(adapterActionsForKind("dc-pro"), ["unbind"]);
assert.deepEqual(adapterActionsForKind("flash", false), ["force_ota", "lock", "unlock", "untask"]);
assert.deepEqual(adapterActionsForKind("dc-pro", false), ["unbind"]);
assert.deepEqual(adapterActionsForKind("unknown"), []);
const boundIdleFlash = {
  certid: "0D99170909940000102020D3",
  charging: false,
  binding: { userId: "owner-42" },
};
assert.equal(flashUnbindDisabled(boundIdleFlash), false);
assert.deepEqual(flashUnbindRequest(boundIdleFlash), {
  path: "/devices/flash/0D99170909940000102020D3/unbind",
  body: { expectedUserId: "owner-42" },
});
assert.equal(
  flashUnbindDisabled({ ...boundIdleFlash, charging: true }),
  true,
);
assert.throws(
  () => flashUnbindRequest({ ...boundIdleFlash, charging: true }),
  (error) =>
    error instanceof HonnmonoAdminError &&
    error.code === "device_charging" &&
    error.status === 409,
);
assert.equal(
  flashUnbindDisabled({ ...boundIdleFlash, binding: { userId: "" } }),
  true,
);
assert.equal(
  adapterSessionSubPath({
    kind: "dc-pro",
    certid: "CERT_2",
    date: "2026-08-17",
    page: 3,
  }),
  "/devices/dc-pro/CERT_2/sessions?page=3&pageSize=20&date=2026-08-17",
);
assert.equal(
  adapterSessionSubPath({
    kind: "dc-pro",
    certid: "CERT_2",
    date: "",
    page: 1,
  }),
  "/devices/dc-pro/CERT_2/sessions?page=1&pageSize=20",
);
const otaPackageSource = {
  current: { filename: "current.bin" },
  backups: [{ filename: "backup.bin" }],
};
const otaPackageSnapshot = adapterOtaPackages(otaPackageSource);
otaPackageSource.current.filename = "changed-after-dialog-open.bin";
assert.deepEqual(
  otaPackageSnapshot.map((item) => item.filename),
  ["current.bin", "backup.bin"],
);

const feedbackLanguages = Object.keys(appFeedbackCopy);
assert.deepEqual(feedbackLanguages, ["zh", "en", "fr"]);
const feedbackKeys = Object.keys(appFeedbackCopy.zh).sort();
for (const language of feedbackLanguages) {
  assert.deepEqual(
    Object.keys(appFeedbackCopy[language]).sort(),
    feedbackKeys,
    `${language} feedback copy must match the Traditional Chinese key set`,
  );
  assert.equal(typeof appFeedbackCopy[language].external, "string");
  assert.equal(typeof appFeedbackCopy[language].expired, "string");
  assert.equal(typeof appFeedbackCopy[language].available, "string");
  assert.equal(typeof appFeedbackCopy[language].stepUnverified, "string");
  assert.equal(
    typeof appFeedbackCopy[language].providerUnverifiedWarning,
    "string",
  );
  assert.equal(typeof appFeedbackCopy[language].imeiAmbiguousError, "string");
  assert.equal(typeof appFeedbackCopy[language].otaPackageTitle, "string");
  assert.equal(typeof appFeedbackCopy[language].otaVersionPlaceholder, "string");
  assert.equal(typeof appFeedbackCopy[language].otaVersionNotRecorded, "string");
  assert.equal(typeof appFeedbackCopy[language].otaVersionFormat, "string");
  assert.equal(typeof appFeedbackCopy[language].otaMd5Hint, "string");
  assert.equal(typeof appFeedbackCopy[language].otaPermissionError, "string");
  assert.equal(typeof appFeedbackCopy[language].flashUnbindDevice, "string");
  assert.equal(typeof appFeedbackCopy[language].flashUnbindConfirmText, "string");
  assert.equal(typeof appFeedbackCopy[language].flashUnbindSuccess, "string");
  assert.equal(typeof appFeedbackCopy[language].flashUnbindChargingBlocked, "string");
  for (const key of ["lockSource", "adminLockSource", "userLostModeSource"]) {
    assert.equal(typeof appFeedbackCopy[language][key], "string");
  }
  assert.match(appFeedbackCopy[language].chargeCountLabel, /90/);
  assert.match(appFeedbackCopy[language].chargeCountValue, /\{count\}/);
}

assert.deepEqual(flashLockSourceKeys({ lockSources: ["app_lost", "admin", "unknown"] }), ["adminLockSource", "userLostModeSource"]);
assert.deepEqual(flashLockSourceKeys({ lockSources: [] }), []);
assert.deepEqual(flashLockSourceKeys({ locked: true }), []);

for (const language of ["zh", "en", "fr"]) {
  assert.equal(
    dictionaries[language]["nav.honnmonoApp"],
    "Honnmono APP",
    `${language} shell navigation must use the approved brand label`,
  );
  assert.equal(
    typeof dictionaries[language]["nav.appFeedback"],
    "string",
    `${language} feedback title copy must remain available`,
  );
  for (const key of [
    "quickCreate.title",
    "quickCreate.task",
    "quickCreate.order",
    "quickCreate.customer",
    "quickCreate.close",
    "nav.updates",
  ]) {
    assert.equal(
      typeof dictionaries[language][key],
      "string",
      `${language} shell additions must survive the incremental dictionary edit: ${key}`,
    );
  }
}

const registryItems = SECTION_MENU_ITEMS.bizflow;
const financeIndex = registryItems.findIndex((item) => item.id === "ocpp-finance");
assert.deepEqual(registryItems[financeIndex + 1], {
  id: "app-feedback",
  labelKey: "nav.honnmonoApp",
  icon: "icon-nav-messenger",
  canonicalHref: "/bizflow/app-feedback.html",
});

const feedbackRoute = routeManifest["/bizflow/app-feedback.html"];
assert.ok(feedbackRoute, "the live SPA manifest must include app feedback");
assert.equal(spaRouteAllowlist.includes(feedbackRoute.path), true);
assert.equal(feedbackRoute.menuKey, "app-feedback");
assert.equal(feedbackRoute.section, "bizflow");
assert.equal(feedbackRoute.frame.access, "default");
assert.deepEqual(feedbackRoute.frame, createRouteFrame(feedbackRoute.path));
assert.equal(feedbackRoute.frame.title, "Honnmono APP · 用戶反饋");
assert.equal(feedbackRoute.entry.endsWith("/bizflow/app-feedback.js"), true);
assert.deepEqual(
  feedbackRoute.styles.map((url) => new URL(url).pathname.split("/root-site/").at(-1)),
  ["components/date-range-panel.css", "bizflow/app-feedback.css"],
  "the session date picker reuses the live date panel stylesheet",
);
const loadedPage = await feedbackRoute.load();
assert.equal(typeof loadedPage.mountPage, "function");

const [pageSource, apiSource, deviceSource, otaSource, pollerSource, htmlSource, cssSource] =
  await Promise.all([
    read("root-site/bizflow/app-feedback.js"),
    read("root-site/bizflow/app-feedback-api.js"),
    read("root-site/bizflow/app-feedback-device.js"),
    read("root-site/bizflow/app-feedback-ota.js"),
    read("root-site/bizflow/app-feedback-poller.js"),
    read("root-site/bizflow/app-feedback.html"),
    read("root-site/bizflow/app-feedback.css"),
  ]);

assert.match(pageSource, /export\s+async\s+function\s+mountPage\s*\(/);
assert.match(pageSource, /throwIfPageAborted\(signal,\s*scope\)/);
assert.match(pageSource, /createBizflowMenu\("app-feedback"\)/);
for (const eventName of ["click", "input", "change", "submit", "keydown"]) {
  assert.match(
    pageSource,
    new RegExp(`scope\\.listen\\(document,\\s*"${eventName}"`),
    `${eventName} listener must be owned by the page lifecycle scope`,
  );
}
assert.doesNotMatch(
  pageSource,
  /document\.addEventListener\(/,
  "the SPA page must not leak document listeners across navigation",
);
assert.match(pageSource, /target="_blank"\s+rel="noopener noreferrer"/);
assert.match(pageSource, /data-feedback-download=/);
assert.match(pageSource, /busy\s*=\s*state\.downloadingId\s*===\s*detail\.id/);
assert.match(pageSource, /\$\{busy\s*\?\s*" disabled"\s*:\s*""\}/);
assert.match(pageSource, /class="app-feedback-button" disabled/);
assert.match(pageSource, /normalizeFeedbackLogStatus\(state\.detail\)\s*!==\s*"available"/);
assert.match(pageSource, /helpers\.escapeHtml/);
assert.doesNotMatch(pageSource, /HONNMONO_ADMIN_INTERNAL_TOKEN/);
assert.doesNotMatch(pageSource, /app-api/i);
assert.doesNotMatch(apiSource, /HONNMONO_ADMIN_INTERNAL_TOKEN/);
assert.doesNotMatch(apiSource, /app-api/i);
assert.doesNotMatch(`${pageSource}\n${apiSource}`, /FLASH_ADMIN_(?:URL|TOKEN)/);
assert.doesNotMatch(deviceSource, /HONNMONO_ADMIN_INTERNAL_TOKEN/);
assert.doesNotMatch(deviceSource, /app-api/i);
assert.doesNotMatch(otaSource, /HONNMONO_ADMIN_INTERNAL_TOKEN/);
assert.doesNotMatch(otaSource, /app-api/i);
assert.match(apiSource, /functions\/v1\/\$\{EDGE_FUNCTION\}/);
assert.match(apiSource, /Authorization:\s*`Bearer \$\{context\.accessToken\}`/);
assert.match(apiSource, /apikey:\s*context\.anonKey/);
assert.match(apiSource, /signal,/);
assert.match(apiSource, /"Content-Type":\s*"application\/json"/);
assert.match(apiSource, /body:\s*serializedBody/);
assert.match(apiSource, /allowedBackendCodes\.has\(backendCode\)/);
assert.match(pageSource, /error\.code === "imei_ambiguous"/);
assert.match(pageSource, /error\.code === "device_charging"/);
assert.match(pageSource, /\["feedback", "feedbackTab"\]/);
assert.match(pageSource, /\["device", "deviceUnbindTab"\]/);
assert.match(pageSource, /\["devices", "deviceListTab"\]/);
assert.match(pageSource, /data-adapter-kind="flash"/);
assert.match(pageSource, /data-adapter-kind="dc-pro"/);
assert.match(pageSource, /data-adapter-action="force_ota"/);
assert.match(pageSource, /data-adapter-action="lock"/);
assert.match(pageSource, /data-adapter-action="unlock"/);
assert.match(pageSource, /data-adapter-action="unbind"/);
assert.match(pageSource, /flashUnbindConfirmText/);
assert.match(pageSource, /data-adapter-report=/);
assert.match(pageSource, /pageSize:\s*String\(PAGE_SIZE\)/);
assert.match(pageSource, /activeOtaController\?\.load\(\)/);
assert.match(pageSource, /data-ota-file/);
assert.match(pageSource, /data-ota-version/);
assert.match(pageSource, /activePoller\?\.pause\(\)/);
assert.match(pageSource, /state\.activeTab\s*!==\s*"feedback"/);
assert.match(deviceSource, /expected_userid:\s*expectedUserid/);
assert.match(deviceSource, /pattern="\[0-9\]\{15\}"/);
assert.match(deviceSource, /escapeHtml/);
assert.match(deviceSource, /data-device-confirm-submit/);
assert.match(deviceSource, /noAccountWarning/);
assert.match(deviceSource, /providerUnverifiedWarning/);
assert.match(otaSource, /accept="\.bin"/);
assert.match(otaSource, /pattern="\[0-9\]\+\[\.\]\[0-9\]\+"/);
assert.match(otaSource, /data-ota-confirm-submit/);
assert.match(otaSource, /content_base64:/);
assert.match(otaSource, /OTA_MAX_FILE_BYTES = 2 \* 1024 \* 1024/);
assert.match(otaSource, /accept="\.UPG,\.upg"/);
assert.match(otaSource, /data-legacy-ota-confirm-submit/);
assert.doesNotMatch(otaSource, /window\.confirm/);
assert.match(pageSource, /document\.visibilityState\s*!==\s*"visible"/);
assert.match(pageSource, /pendingListPayload/);
assert.match(pageSource, /data-feedback-new/);
assert.match(pageSource, /rerender\(\{\s*preserveScroll:\s*true\s*\}\)/);
assert.doesNotMatch(pageSource, /\bsetInterval\s*\(/);
assert.doesNotMatch(pageSource, /\bsetTimeout\s*\(/);
assert.match(pollerSource, /scope\.timeout\(/);
assert.match(
  pollerSource,
  /scope\.listen\(documentRef,\s*"visibilitychange"/,
);
assert.match(pollerSource, /scope\.onCleanup\(/);
assert.doesNotMatch(pollerSource, /\bsetInterval\s*\(/);

assert.equal(isValidDeviceImei("862635066123456"), true);
assert.equal(isValidDeviceImei("86263506612345"), false);
assert.equal(isValidDeviceImei("86263506612345x"), false);
assert.equal(deviceExpectedUserId({ dev_cloud: { userid: 0 } }), 0);
assert.equal(deviceExpectedUserId({ dev_cloud: { userid: 101 } }), 101);
assert.equal(deviceExpectedUserId({ dev_cloud: { userid: "bad" } }), null);
assert.equal(ADAPTER_SESSION_HISTORY_DAYS, 90);
assert.equal(adapterSessionMinDate("2026-08-17"), "2026-05-19");

const [expenseSource, taskSubmitSource, datePanelSource] = await Promise.all([
  read("root-site/bizflow/expense.js"),
  read("root-site/team/tasks-submit.js"),
  read("root-site/components/date-range-panel.js"),
]);
const sharedDateTrigger =
  /class="date-panel-trigger"[^>]*aria-haspopup="dialog"[^>]*>\$\{(?:helpers\.)?icon\("icon-task-calendar", "icon"\)\}<span class="date-panel-trigger__value">/;
for (const [page, source] of [
  ["expense", expenseSource],
  ["team tasks-submit", taskSubmitSource],
  ["app feedback sessions", pageSource],
]) {
  assert.match(
    source,
    sharedDateTrigger,
    `${page} must render the shared .date-panel-trigger markup`,
  );
}
assert.doesNotMatch(
  pageSource,
  /type="date"/,
  "the session filter must reuse the live date panel instead of a hand-rolled native date input",
);
assert.match(pageSource, /createDateRangePanel\(\)/);
assert.match(
  pageSource,
  /adapterSessionDatePanel\.open\(\{[\s\S]*?mode: "single",[\s\S]*?minDate: adapterSessionMinDate\(\),/,
  "the drawer must open the shared panel in single-date mode with the 90 day floor",
);
for (const hook of [
  /function closeAdapterSessions\(\) \{\n  adapterSessionDatePanel\.close\(\);/,
  /function rerender\(\{[^}]*\} = \{\}\) \{[\s\S]*?adapterSessionDatePanel\.close\(\);/,
  /dispose\(\) \{\n      adapterSessionDatePanel\.close\(\);/,
]) {
  assert.match(pageSource, hook, "the shared panel must be torn down with the page");
}
assert.match(datePanelSource, /function blockedDay\(value\) \{\n    return Boolean\(minDate\)/);
assert.match(
  datePanelSource,
  /if \(!normalized \|\| blockedDay\(normalized\)\) return;/,
  "the shared panel must refuse days before minDate rather than let each page re-implement it",
);
assert.match(datePanelSource, /blocked \? " disabled" : ""/);
for (const key of ["today", "previousMonth", "nextMonth", "year", "chooseMonth", "clear"]) {
  for (const language of feedbackLanguages) {
    assert.equal(
      typeof appFeedbackCopy[language][key],
      "string",
      `${language}.${key} must exist so the shared date panel reads in all three languages`,
    );
  }
}

assert.deepEqual(
  adapterLiveMetrics({
    charging: true,
    charger: { watts: 2880, volts: 360, amps: 8, kwh: 12.5 },
  }),
  { watts: 2880, volts: 360, amps: 8, kwh: 12.5 },
  "a charging adapter shows its live heartbeat values",
);
assert.deepEqual(
  adapterLiveMetrics({
    charging: false,
    charger: { watts: 2880, volts: 360, amps: 8, kwh: 12.5 },
  }),
  { watts: 0, volts: 0, amps: 0, kwh: 0 },
  "an idle adapter must read 0 instead of the previous session's leftover heartbeat",
);
assert.deepEqual(adapterLiveMetrics({ charger: { watts: 2880 } }), {
  watts: 0,
  volts: 0,
  amps: 0,
  kwh: 0,
});
assert.deepEqual(adapterLiveMetrics(undefined), {
  watts: 0,
  volts: 0,
  amps: 0,
  kwh: 0,
});
assert.match(pageSource, /const live = adapterLiveMetrics\(device\);/);
for (const [field, unit] of [
  ["watts", " W"],
  ["volts", " V"],
  ["amps", " A"],
  ["kwh", " kWh"],
]) {
  assert.match(
    pageSource,
    new RegExp(`metric\\(live\\.${field}, "${unit}"\\)`),
    `card ${field} must render through the charging gate on both adapter tabs`,
  );
}
assert.doesNotMatch(
  pageSource,
  /metric\(charger\./,
  "no card metric may read the raw heartbeat directly",
);
assert.match(
  pageSource,
  /detailRow\("chargedKwh", metric\(session\.kwh, " kWh"\)\)/,
  "historical session energy in the drawer stays untouched by the live zeroing rule",
);
const deviceState = createDeviceUnbindState({
  deviceImeiInput: "86x2635066123456overflow",
});
assert.equal(deviceState.imeiInput, "862635066123456");
deviceState.queriedImei = "862635066123456";
deviceState.binding = {
  imei: "862635066123456",
  unbound: false,
  dev_cloud: {
    uuid: "<img src=x onerror=alert(1)>",
    userid: 101,
    bindtime: 1_700_000_000_000,
  },
  binding_user: {
    username: "<script>alert(1)</script>",
    contact: "+852<unsafe>",
  },
  sr_iot_device: { binder: "owner@example.com" },
  sr_iot_config_value: { mapping: { vin: "VIN<unsafe>" } },
  lufengzhe_account: { exists: false, id: null },
};
deviceState.confirmOpen = true;
deviceState.result = {
  status: "unbound",
  lufengzhe: "no_account",
  steps: [
    { key: "dev_cloud", status: "ok" },
    { key: "lufengzhe", status: "skip" },
  ],
};
const escapeHtml = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
const deviceHtml = renderDeviceUnbind({
  deviceState,
  t: (key) => key,
  escapeHtml,
  formatTime: () => "2026-08-12 12:00:00",
  errorCopy: () => "error",
});
assert.doesNotMatch(deviceHtml, /<script>alert\(1\)<\/script>/);
assert.doesNotMatch(deviceHtml, /<img src=x/);
assert.match(deviceHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
assert.match(deviceHtml, /VIN&lt;unsafe&gt;/);
assert.match(deviceHtml, /noAccountWarning/);
assert.match(deviceHtml, /2026-08-12 12:00:00/);

deviceState.result = {
  status: "unbound",
  lufengzhe: { status: "unverified" },
  steps: [{ key: "lufengzhe", status: "unverified" }],
};
const unverifiedHtml = renderDeviceUnbind({
  deviceState,
  t: (key) => key,
  escapeHtml,
  formatTime: () => "2026-08-12 12:00:00",
  errorCopy: () => "error",
});
assert.match(unverifiedHtml, /app-feedback-device-check--unverified/);
assert.match(unverifiedHtml, />stepUnverified</);
assert.match(unverifiedHtml, /providerUnverifiedWarning/);

deviceState.result = {
  status: "unbound",
  lufengzhe: { status: "already_unbound" },
  steps: [{ key: "lufengzhe_inner", status: "already_unbound" }],
};
const alreadyUnboundHtml = renderDeviceUnbind({
  deviceState,
  t: (key) => key,
  escapeHtml,
  formatTime: () => "2026-08-12 12:00:00",
  errorCopy: () => "error",
});
assert.match(alreadyUnboundHtml, /app-feedback-device-check--ok/);
assert.match(alreadyUnboundHtml, />stepOk</);
assert.doesNotMatch(alreadyUnboundHtml, /app-feedback-device-check--fail/);

const controllerState = createDeviceUnbindState();
const controllerCalls = [];
let controllerRenders = 0;
const controller = createDeviceUnbindController({
  deviceState: controllerState,
  scope: { signal: new AbortController().signal },
  isActive: () => true,
  isDeviceTab: () => true,
  rerender: () => {
    controllerRenders += 1;
  },
  focus: () => {},
  request: async (path, options = {}) => {
    controllerCalls.push([path, options]);
    if (path.startsWith("/device/binding")) {
      return {
        imei: "862635066123456",
        unbound: false,
        dev_cloud: { userid: 101 },
      };
    }
    return {
      status: "unbound",
      lufengzhe: "no_account",
      binding: {
        imei: "862635066123456",
        unbound: true,
        dev_cloud: { userid: 0 },
      },
      steps: [],
    };
  },
});
assert.equal(
  controller.setImeiInput("862-635-066-123-456"),
  "862635066123456",
);
await controller.lookup();
assert.equal(
  controllerCalls[0][0],
  "/device/binding?imei=862635066123456",
);
assert.equal(controllerState.binding.dev_cloud.userid, 101);
controller.openConfirm();
assert.equal(controllerState.confirmOpen, true);
await controller.submitUnbind();
assert.deepEqual(controllerCalls[1][1].body, {
  imei: "862635066123456",
  expected_userid: 101,
});
assert.equal(controllerState.binding.unbound, true);
assert.equal(controllerState.confirmOpen, false);
assert.equal(controllerState.result.lufengzhe, "no_account");
assert.ok(controllerRenders >= 5);

const conflictState = createDeviceUnbindState({
  deviceImeiInput: "862635066123456",
});
conflictState.queriedImei = "862635066123456";
conflictState.binding = {
  imei: "862635066123456",
  unbound: false,
  dev_cloud: { userid: 101 },
};
const conflictController = createDeviceUnbindController({
  deviceState: conflictState,
  scope: { signal: new AbortController().signal },
  isActive: () => true,
  isDeviceTab: () => true,
  rerender: () => {},
  focus: () => {},
  request: async () => {
    throw new HonnmonoAdminError("upstreamError", 409);
  },
});
await conflictController.submitUnbind();
assert.equal(conflictState.binding, null);
assert.equal(conflictState.unbindError.status, 409);

assert.equal(validateOtaFile({ name: "gbccs25.bin", size: 1024 }), null);
assert.equal(parseOtaVersion(""), null);
assert.deepEqual(parseOtaVersion("1.20"), { mainver: 1, subver: 20 });
assert.deepEqual(parseOtaVersion(" 0.0 "), { mainver: 0, subver: 0 });
assert.equal(validateOtaVersion("1").code, "otaVersionFormat");
assert.equal(validateOtaVersion("-1.20").code, "otaVersionFormat");
assert.equal(validateOtaFile({ name: `${"a".repeat(60)}.bin`, size: 1 }), null);
assert.equal(
  validateOtaFile({ name: `${"a".repeat(61)}.bin`, size: 1 }).code,
  "otaFileType",
);
assert.equal(
  validateOtaFile({ name: "../gbccs25.bin", size: 1024 }).code,
  "otaFileType",
);
assert.equal(
  validateOtaFile({ name: "gbccs25.bin", size: OTA_MAX_FILE_BYTES + 1 }).code,
  "otaFileTooLarge",
);
assert.equal(
  await otaFileToBase64({
    arrayBuffer: async () => Uint8Array.from([0, 1, 2, 255]).buffer,
  }),
  "AAEC/w==",
);

const otaState = createOtaPackageState();
const otaCalls = [];
let otaRenders = 0;
const otaFile = {
  name: "gbccs25.bin",
  size: 4,
  arrayBuffer: async () => Uint8Array.from([1, 2, 3, 4]).buffer,
};
const legacyOtaFile = {
  name: "general.UPG",
  size: 3,
  arrayBuffer: async () => Uint8Array.from([5, 6, 7]).buffer,
};
assert.equal(validateLegacyOtaFile(legacyOtaFile), null);
assert.equal(validateLegacyOtaFile({ ...legacyOtaFile, name: "bad.bin" }).code, "legacyOtaFileType");
let otaGetCount = 0;
const otaController = createOtaPackageController({
  otaState,
  scope: { signal: new AbortController().signal },
  isActive: () => true,
  isDeviceTab: () => true,
  rerender: () => {
    otaRenders += 1;
  },
  focus: () => {},
  encodeFile: async () => "AQIDBA==",
  request: async (path, options = {}) => {
    otaCalls.push([path, options]);
    if (path === "/ota/package/inspect") return { version: null };
    if (path === "/ota/legacy-packages") {
      return {
        items: [
          {
            id: 150001,
            name: "General",
            carModel: "general",
            filename: "general.UPG",
            url: "http://ota.example/legacy/general.UPG",
            md5: "legacy-md5",
            updatedAt: 1_700_000_000,
          },
        ],
      };
    }
    if (path === "/ota/legacy-packages/150001") {
      return {
        storage: { filename: "general.UPG", md5: "new-legacy-md5" },
        metadata: { id: 150001 },
      };
    }
    if (options.method === "POST" && path === "/ota/package") {
      return { filename: "gbccs25.bin", size: 4, md5: "server-md5" };
    }
    otaGetCount += 1;
    return otaGetCount === 1
      ? {
          current: {
            filename: "gbccs24.bin",
            size: 3,
            md5: "old-md5",
            mtime: 1_700_000_000,
            version: null,
          },
          backups: [],
        }
      : {
          current: {
            filename: "gbccs25.bin",
            size: 4,
            md5: "server-md5",
            mtime: 1_700_000_100,
            version: { mainver: 1, subver: 20 },
          },
          backups: [
            {
              filename: "gbccs24.bin.bak-20260813-120000",
              size: 3,
              mtime: 1_700_000_000,
            },
          ],
        };
  },
});
await otaController.load();
assert.equal(otaState.packageInfo.current.filename, "gbccs24.bin");
await otaController.selectFile(otaFile);
otaController.setVersionInput("1");
otaController.openConfirm();
assert.equal(otaState.confirmOpen, false);
assert.equal(otaState.versionError.code, "otaVersionFormat");
assert.equal(otaCalls.length, 3);
otaController.setVersionInput("1.20");
otaController.openConfirm();
assert.equal(otaState.confirmOpen, true);
await otaController.submit();
assert.deepEqual(otaCalls.map(([path, options]) => [path, options.method || "GET"]), [
  ["/ota/package", "GET"],
  ["/ota/legacy-packages", "GET"],
  ["/ota/package/inspect", "POST"],
  ["/ota/package", "POST"],
  ["/ota/package", "GET"],
]);
assert.deepEqual(otaCalls[3][1].body, {
  filename: "gbccs25.bin",
  content_base64: "AQIDBA==",
  mainver: 1,
  subver: 20,
});
assert.equal(otaState.packageInfo.current.filename, "gbccs25.bin");
assert.equal(otaState.uploadResult.md5, "server-md5");
assert.equal(otaState.selectedFile, null);
assert.equal(otaState.versionInput, "");
otaController.selectLegacyFile(150001, legacyOtaFile);
otaController.openLegacyConfirm(150001);
assert.equal(otaState.legacyConfirmSlot, 150001);
await otaController.submitLegacy();
assert.deepEqual(otaCalls.at(-2).slice(0, 1), ["/ota/legacy-packages/150001"]);
assert.equal(otaCalls.at(-2)[1].method, "POST");
assert.equal(otaCalls.at(-2)[1].body.previousFilename, "general.UPG");
assert.equal(otaCalls.at(-1)[0], "/ota/legacy-packages");
assert.equal(otaState.legacyUploadResults["150001"].metadata.id, 150001);
assert.ok(otaRenders >= 6);

const legacyRetryState = createOtaPackageState();
legacyRetryState.legacyPackages = [
  { id: 150001, filename: "old-general.UPG" },
];
let legacyRetryAttempts = 0;
const legacyRetryBodies = [];
const legacyRetryController = createOtaPackageController({
  otaState: legacyRetryState,
  scope: { signal: new AbortController().signal },
  isActive: () => true,
  isDeviceTab: () => true,
  rerender: () => {},
  focus: () => {},
  encodeFile: async () => "BQYH",
  request: async (path, options = {}) => {
    if (path === "/ota/legacy-packages/150001") {
      legacyRetryAttempts += 1;
      legacyRetryBodies.push(options.body);
      if (legacyRetryAttempts === 1) {
        throw new HonnmonoAdminError("upstreamError", 504);
      }
      return {
        storage: {
          filename: "new-general.UPG",
          md5: "retry-md5",
          idempotent: true,
        },
        metadata: { id: 150001 },
      };
    }
    if (path === "/ota/legacy-packages") {
      return { items: [{ id: 150001, filename: "new-general.UPG" }] };
    }
    throw new Error(`unexpected retry path: ${path}`);
  },
});
const retriedLegacyFile = { ...legacyOtaFile, name: "new-general.UPG" };
legacyRetryController.selectLegacyFile(150001, retriedLegacyFile);
legacyRetryController.openLegacyConfirm(150001);
await legacyRetryController.submitLegacy();
assert.equal(legacyRetryState.legacyUploadErrors["150001"].status, 504);
assert.equal(legacyRetryState.legacySelectedFiles["150001"], retriedLegacyFile);
legacyRetryController.openLegacyConfirm(150001);
await legacyRetryController.submitLegacy();
assert.equal(legacyRetryAttempts, 2);
assert.deepEqual(legacyRetryBodies[0], legacyRetryBodies[1]);
assert.equal(
  legacyRetryState.legacyUploadResults["150001"].storage.idempotent,
  true,
);
assert.equal(legacyRetryState.legacySelectedFiles["150001"], null);

let resolveRacingLoad;
let resolveRacingPost;
let racingGetCount = 0;
const racingState = createOtaPackageState();
const racingController = createOtaPackageController({
  otaState: racingState,
  scope: { signal: new AbortController().signal },
  isActive: () => true,
  isDeviceTab: () => true,
  rerender: () => {},
  focus: () => {},
  encodeFile: async () => "AQIDBA==",
  request: async (path, options = {}) => {
    if (path === "/ota/legacy-packages") return { items: [] };
    if (path === "/ota/package/inspect") return { version: null };
    if (options.method === "POST") {
      assert.equal("mainver" in options.body, false);
      assert.equal("subver" in options.body, false);
      return new Promise((resolve) => {
        resolveRacingPost = resolve;
      });
    }
    racingGetCount += 1;
    if (racingGetCount === 1) {
      return new Promise((resolve) => {
        resolveRacingLoad = resolve;
      });
    }
    return { current: null, backups: [] };
  },
});
const racingLoad = racingController.load();
await racingController.selectFile(otaFile);
racingController.openConfirm();
const racingSubmit = racingController.submit();
await Promise.resolve();
resolveRacingLoad({ current: null, backups: [] });
await racingLoad;
assert.equal(racingState.loading, false);
assert.equal(racingState.uploadLoading, true);
resolveRacingPost({ filename: "gbccs25.bin", size: 4, md5: "server-md5" });
await racingSubmit;
assert.equal(racingState.uploadLoading, false);

otaState.packageInfo.backups.push({
  filename: '<img src=x onerror="alert(1)">.bak-unsafe',
  size: 1,
  mtime: 1_700_000_000,
});
const otaHtml = renderOtaPackage({
  otaState,
  t: (key, values = {}) =>
    Object.entries(values).reduce(
      (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
      key,
    ),
  escapeHtml,
  formatTime: () => "2026-08-13 12:00:00",
  errorCopy: (error) => error?.code || "error",
});
assert.doesNotMatch(otaHtml, /<img src=x/);
assert.match(otaHtml, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
assert.match(otaHtml, /server-md5/);
assert.match(otaHtml, /1\.20/);
assert.match(otaHtml, /otaMd5Hint/);

const unversionedOtaHtml = renderOtaPackage({
  otaState: {
    ...createOtaPackageState(),
    loaded: true,
    packageInfo: {
      current: {
        filename: "legacy.bin",
        size: 1,
        md5: "legacy-md5",
        mtime: 1_700_000_000,
        version: null,
      },
      backups: [],
    },
  },
  t: (key) => key,
  escapeHtml,
  formatTime: () => "2026-08-14 12:00:00",
  errorCopy: (error) => error?.code || "error",
});
assert.match(unversionedOtaHtml, /otaVersionNotRecorded/);

assert.match(htmlSource, /<script src="\.\.\/shell\/shell-skeleton\.js"><\/script>/);
assert.match(htmlSource, /<script type="module" src="\.\.\/spa\/entry\.js"><\/script>/);
assert.match(htmlSource, /<title>Honnmono APP · 用戶反饋<\/title>/);
assert.doesNotMatch(htmlSource, /app-feedback\.js"><\/script>/);
assert.deepEqual(
  [...htmlSource.matchAll(/rel="modulepreload" href="([^"]+)"/g)].map(
    (match) => match[1],
  ),
  [
    "../spa/entry.js",
    "./app-feedback.js",
    "../vendor/supabase-js.esm.js",
  ],
);
assert.match(cssSource, /@media\s+\(max-width:/);
assert.match(cssSource, /\.app-feedback-device-check--unverified/);
assert.match(cssSource, /\.app-feedback-ota-card/);
assert.match(cssSource, /\.app-feedback-adapter-grid/);
assert.match(cssSource, /\.app-feedback-legacy-ota-grid/);
assert.doesNotMatch(cssSource, /(?:^|[;:{\s])#[0-9a-f]{3,8}\b/i);

assert.equal(feedbackPollDelay(0), FEEDBACK_POLL_INTERVAL_MS);
assert.equal(feedbackPollDelay(1), 60_000);
assert.equal(feedbackPollDelay(2), FEEDBACK_POLL_MAX_INTERVAL_MS);
assert.equal(feedbackPollDelay(99), FEEDBACK_POLL_MAX_INTERVAL_MS);

const preservedState = {
  rows: [{ id: 1 }],
  total: 1,
  facets: {},
  page: 3,
  clientModel: "Android",
  appVersion: "1.0.31",
  status: "0",
  searchInput: "contact@example.com",
  keyword: "contact@example.com",
  selectedId: 7,
  detail: { id: 7 },
};
applyFeedbackListPayload(preservedState, {
  items: [{ id: 2, createTime: 200 }],
  total: 22,
  facets: {
    clientModels: ["Android"],
    appVersions: ["1.0.31"],
    statuses: [0],
  },
});
assert.deepEqual(
  {
    page: preservedState.page,
    clientModel: preservedState.clientModel,
    appVersion: preservedState.appVersion,
    status: preservedState.status,
    searchInput: preservedState.searchInput,
    keyword: preservedState.keyword,
    selectedId: preservedState.selectedId,
    detail: preservedState.detail,
  },
  {
    page: 3,
    clientModel: "Android",
    appVersion: "1.0.31",
    status: "0",
    searchInput: "contact@example.com",
    keyword: "contact@example.com",
    selectedId: 7,
    detail: { id: 7 },
  },
  "poll payload application must not reset filters, pagination or the open drawer",
);
assert.equal(
  feedbackListSignature({
    items: [{ id: 2, createTime: 200 }],
    total: 22,
    facets: preservedState.facets,
  }),
  feedbackListSignature({
    items: [{ id: 2, createTime: 200 }],
    total: 22,
    facets: preservedState.facets,
  }),
);
assert.notEqual(
  feedbackListSignature({
    items: [{ id: 2, createTime: 200 }],
    total: 22,
    facets: preservedState.facets,
  }),
  feedbackListSignature({
    items: [{ id: 3, createTime: 300 }],
    total: 23,
    facets: preservedState.facets,
  }),
);

const fakeDocument = createFakeDocument();
const fakeScope = createFakeScope();
const pollOutcomes = [true, false, false, true, true];
let pollCalls = 0;
const poller = createFeedbackPoller({
  scope: fakeScope,
  documentRef: fakeDocument,
  poll: async () => {
    const outcome = pollOutcomes[pollCalls] ?? true;
    pollCalls += 1;
    return outcome;
  },
  clearTimeoutFn: (id) => fakeScope.timers.delete(id),
});
poller.start();
assert.equal(fakeScope.nextDelay(), 30_000);
await fakeScope.runNextTimer();
assert.equal(pollCalls, 1);
assert.equal(fakeScope.nextDelay(), 30_000);
await fakeScope.runNextTimer();
assert.equal(fakeScope.nextDelay(), 60_000);
await fakeScope.runNextTimer();
assert.equal(fakeScope.nextDelay(), 120_000);
await fakeScope.runNextTimer();
assert.equal(fakeScope.nextDelay(), 30_000);

await fakeDocument.setVisibility("hidden");
assert.equal(fakeScope.timers.size, 0, "hidden pages must cancel polling");
const callsBeforeResume = pollCalls;
await fakeDocument.setVisibility("visible");
assert.equal(
  pollCalls,
  callsBeforeResume + 1,
  "returning to a visible page must poll immediately",
);
assert.equal(fakeScope.nextDelay(), 30_000);
assert.equal(fakeDocument.listenerCount("visibilitychange"), 1);
fakeScope.dispose();
assert.equal(fakeScope.timers.size, 0, "page-scope disposal must clear timers");
assert.equal(
  fakeDocument.listenerCount("visibilitychange"),
  0,
  "page-scope disposal must remove the visibility listener",
);

const pausedDocument = createFakeDocument();
const pausedScope = createFakeScope();
let pausedPollCalls = 0;
const pausablePoller = createFeedbackPoller({
  scope: pausedScope,
  documentRef: pausedDocument,
  poll: async () => {
    pausedPollCalls += 1;
    return true;
  },
  clearTimeoutFn: (id) => pausedScope.timers.delete(id),
});
pausablePoller.start();
assert.equal(pausedScope.timers.size, 1);
pausablePoller.pause();
assert.equal(pausedScope.timers.size, 0);
await pausedDocument.setVisibility("hidden");
await pausedDocument.setVisibility("visible");
assert.equal(pausedPollCalls, 0, "paused device tab must not poll");
pausablePoller.resume();
assert.equal(pausedScope.timers.size, 1);
pausedScope.dispose();
await fakeDocument.setVisibility("hidden");
await fakeDocument.setVisibility("visible");
assert.equal(
  pollCalls,
  callsBeforeResume + 1,
  "disposed routes must never resume polling",
);

const abortDocument = createFakeDocument();
const abortScope = createFakeScope();
let inFlightSignal = null;
const abortPoller = createFeedbackPoller({
  scope: abortScope,
  documentRef: abortDocument,
  poll: ({ signal }) =>
    new Promise((resolve) => {
      inFlightSignal = signal;
      signal.addEventListener("abort", () => resolve(false), { once: true });
    }),
  clearTimeoutFn: (id) => abortScope.timers.delete(id),
});
const inFlightPoll = abortPoller.refreshNow();
await Promise.resolve();
assert.equal(inFlightSignal?.aborted, false);
await abortDocument.setVisibility("hidden");
await inFlightPoll;
assert.equal(
  inFlightSignal?.aborted,
  true,
  "hiding an active page must abort its in-flight poll request",
);
abortScope.dispose();

for (let cycle = 0; cycle < 30; cycle += 1) {
  const cycleDocument = createFakeDocument();
  const cycleScope = createFakeScope();
  const cyclePoller = createFeedbackPoller({
    scope: cycleScope,
    documentRef: cycleDocument,
    poll: async () => true,
    clearTimeoutFn: (id) => cycleScope.timers.delete(id),
  });
  cyclePoller.start();
  assert.equal(cycleScope.timers.size, 1);
  cycleScope.dispose();
  assert.equal(
    cycleScope.timers.size,
    0,
    `cycle ${cycle + 1} must release its polling timer`,
  );
  assert.equal(
    cycleDocument.listenerCount("visibilitychange"),
    0,
    `cycle ${cycle + 1} must release its visibility listener`,
  );
}

// The adapter list is live data (online / charging), so the devices tab has to
// keep polling; only the single-device unbind tab stops. One poller serves both
// lists and dispatches on the active tab.
const tabDocument = createFakeDocument();
const tabScope = createFakeScope();
const tabState = { activeTab: "feedback" };
const polledLists = [];
const tabPoller = createFeedbackPoller({
  scope: tabScope,
  documentRef: tabDocument,
  poll: async () => {
    polledLists.push(tabState.activeTab === "devices" ? "adapters" : "feedback");
    return true;
  },
  clearTimeoutFn: (id) => tabScope.timers.delete(id),
});
function switchPolledTab(nextTab) {
  tabState.activeTab = nextTab;
  if (nextTab === "device") tabPoller.pause();
  else tabPoller.resume(nextTab === "devices" ? DEVICES_POLL_INTERVAL_MS : FEEDBACK_POLL_INTERVAL_MS);
}

if (tabState.activeTab !== "device") tabPoller.start();
await tabScope.runNextTimer();
assert.deepEqual(polledLists, ["feedback"]);

switchPolledTab("devices");
assert.equal(tabScope.timers.size, 1, "devices tab must stay on the poller");
assert.equal(tabScope.nextDelay(), 10_000);
await tabScope.runNextTimer();
assert.deepEqual(
  polledLists,
  ["feedback", "adapters"],
  "devices tab must poll the adapter list, not the feedback list",
);

switchPolledTab("device");
assert.equal(tabScope.timers.size, 0, "device unbind tab must stop polling");
await tabDocument.setVisibility("hidden");
await tabDocument.setVisibility("visible");
assert.deepEqual(
  polledLists,
  ["feedback", "adapters"],
  "device unbind tab must stay silent across visibility changes",
);

switchPolledTab("feedback");
assert.equal(tabScope.timers.size, 1, "feedback tab must re-arm the poller");
assert.equal(tabScope.nextDelay(), 30_000);
await tabScope.runNextTimer();
assert.deepEqual(polledLists, ["feedback", "adapters", "feedback"]);

switchPolledTab("devices");
await tabDocument.setVisibility("hidden");
assert.equal(tabScope.timers.size, 0);
await tabDocument.setVisibility("visible");
assert.deepEqual(
  polledLists,
  ["feedback", "adapters", "feedback", "adapters"],
  "returning to a visible devices tab must refresh the adapter list at once",
);
tabScope.dispose();

// Source contracts for the tab-dispatched, silent adapter refresh.
assert.match(pageSource, /poll:\s*pollActiveTab/);
assert.match(
  pageSource,
  /if \(!\["support", "northbound", "insurance", "offers", "banners", "knowledge", "prompts", "device", "sim", "registrations", "care"\]\.includes\(state\.activeTab\) && !\(state\.activeTab === "devices" && state\.adapters\.kind === "setparam"\)\) poller\.start\(state\.activeTab === "devices" \? DEVICES_POLL_INTERVAL_MS : FEEDBACK_POLL_INTERVAL_MS\)/,
  "the support, Northbound, insurance, offers and knowledge iframes and SIM lookup do not start the feedback poller",
);
assert.match(pageSource, /return pollAdapterList\(\{ signal \}\)/);
assert.match(pageSource, /loadAdapters\(\{ silent: true, signal \}\)/);
// A poll must not flash the spinner, blank the table on a failed request, or
// repaint over an open dialog / a field the operator is typing in.
assert.match(pageSource, /if \(!silent\) \{\s*state\.adapters\.loading = true;/);
assert.match(pageSource, /if \(silent\) return false;/);
assert.match(pageSource, /adapterRefreshWouldInterrupt\(\)/);
assert.match(pageSource, /state\.adapters\.loading\s*\)\s*\{\s*return true;/);

// ---------------------------------------------------------------------------
// SIM cards (OneLink) tab
// ---------------------------------------------------------------------------

// Browser allowlist: the lookup route pins the ICCID / card-number shapes so a
// hand-built sub-path cannot smuggle extra query parameters past the bridge.
for (const [method, subPath] of [
  ["GET", "/sim/lookup?iccid=89860480192090995900"],
  ["GET", "/sim/lookup?iccid=8986048019209099590"],
  ["GET", "/sim/lookup?iccid=8986048019209099590A"],
  ["GET", "/sim/lookup?msisdn=14765004176"],
  ["GET", "/sim/lookup?msisdn=1"],
  ["GET", "/sim/lookup?iccid=89860480192090995900&refresh=1"],
  ["GET", "/sim/lookup?msisdn=14765004176&refresh=1"],
  ["GET", "/sim/cards"],
  ["GET", "/sim/cards?page=1&size=50"],
  ["GET", "/sim/cards?page=2&size=50&q=8986"],
  ["POST", "/sim/cards"],
  ["POST", "/sim/cards/import"],
  ["POST", "/sim/refresh"],
]) {
  assert.doesNotThrow(() => assertHonnmonoAdminRequest(subPath, method));
}
for (const [method, subPath] of [
  ["GET", "/sim/lookup"],
  ["GET", "/sim/lookup?iccid=898604801920909959001"],
  ["GET", "/sim/lookup?iccid=898604801920909959"],
  ["GET", "/sim/lookup?iccid=8986048019209099590_"],
  ["GET", "/sim/lookup?msisdn=14765004176543"],
  ["GET", "/sim/lookup?msisdn=1476500417a"],
  ["GET", "/sim/lookup?iccid=89860480192090995900&msisdn=14765004176"],
  ["GET", "/sim/lookup?iccid=89860480192090995900&refresh=2"],
  ["GET", "/sim/lookup?iccid=89860480192090995900#https://evil.example"],
  ["POST", "/sim/lookup?iccid=89860480192090995900"],
  ["GET", "/sim/refresh"],
  ["POST", "/sim/lookup"],
  ["POST", "/sim/cards/import/extra"],
  ["POST", "/sim/cards/89860480192090995900"],
  ["DELETE", "/sim/cards"],
  ["GET", "/sim/cards#https://evil.example"],
  ["GET", "//evil.example/sim/cards"],
]) {
  assert.throws(
    () => assertHonnmonoAdminRequest(subPath, method),
    (error) =>
      error instanceof HonnmonoAdminError && error.code === "requestError",
    `${method} ${subPath} must remain outside the browser allowlist`,
  );
}

// HK bridge: the same five routes, and nothing else, reach /internal/admin/sim.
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
for (const [pathname, method] of [
  ["/sim/lookup", "POST"],
  ["/sim/lookup", "DELETE"],
  ["/sim/refresh", "GET"],
  ["/sim/cards/import", "GET"],
  ["/sim/cards/89860480192090995900", "GET"],
  ["/sim", "GET"],
  ["/sim/anything", "GET"],
]) {
  assert.equal(
    mapHonnmonoAdminPath(pathname, method),
    "",
    `${method} ${pathname} must not map to a Shenzhen admin route`,
  );
}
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
    `${pathname} must be reachable upstream`,
  );
}
assert.equal(
  isAllowedHonnmonoUpstream(
    new URL("https://app-api.honnmono.top/internal/admin/sim/cards/extra"),
  ),
  false,
);
assert.equal(
  isAllowedHonnmonoUpstream(new URL("https://evil.example/internal/admin/sim/lookup")),
  false,
);

const edgeFunctionSource = await read(
  "supabase/functions/honnmono-admin/index.ts",
);
for (const route of [
  "GET  /honnmono-admin/sim/lookup",
  "GET  /honnmono-admin/sim/cards",
  "POST /honnmono-admin/sim/cards",
  "POST /honnmono-admin/sim/cards/import",
  "POST /honnmono-admin/sim/refresh",
]) {
  assert.ok(
    edgeFunctionSource.includes(route),
    `the bridge header must list ${route}`,
  );
}

// Per-route budgets: a lookup chains five or six OneLink calls behind
// Shenzhen, and the bulk paste is far bigger than a normal admin body.
assert.equal(upstreamTimeoutFor("/internal/admin/sim/lookup"), 60_000);
assert.equal(upstreamTimeoutFor("/internal/admin/sim/refresh"), 60_000);
assert.equal(SIM_LOOKUP_TIMEOUT_MS, 60_000);
assert.equal(maxRequestBytesFor("/internal/admin/sim/cards/import"), 65_536);
assert.equal(SIM_IMPORT_MAX_REQUEST_BYTES, 65_536);
for (const upstreamPath of [
  "/internal/admin/sim/cards",
  "/internal/admin/feedback",
  "/internal/admin/device/binding",
]) {
  assert.equal(
    upstreamTimeoutFor(upstreamPath),
    UPSTREAM_TIMEOUT_MS,
    `${upstreamPath} must keep the 10s default`,
  );
  assert.equal(
    maxRequestBytesFor(upstreamPath),
    MAX_REQUEST_JSON_BYTES,
    `${upstreamPath} must keep the 16 KB default`,
  );
}
assert.equal(maxRequestBytesFor("/internal/admin/sim/lookup"), MAX_REQUEST_JSON_BYTES);
assert.equal(upstreamTimeoutFor("/internal/admin/sim/cards/import"), SIM_LOOKUP_TIMEOUT_MS);
// The Deno entrypoint cannot be imported from Node, so pin that it actually
// asks routing.mjs for the budget instead of hard-coding one.
assert.match(
  edgeFunctionSource,
  /const upstreamTimeoutMs = upstreamTimeoutFor\(upstreamPath\);/,
);
assert.match(
  edgeFunctionSource,
  /const maxRequestBytes = maxRequestBytesFor\(upstreamPath\);/,
);
assert.doesNotMatch(
  edgeFunctionSource,
  /requestLength > MAX_REQUEST_JSON_BYTES[\s\S]{0,400}upstreamBody = await req\.text\(\)/,
  "the Shenzhen branch must size its body cap per route, not by the shared default",
);
// A 500-line paste at the page's own limit must fit inside the raised cap.
const worstCaseImportBody = JSON.stringify({
  lines: Array.from(
    { length: SIM_IMPORT_MAX_LINES },
    (_, index) =>
      `8986048019209099${String(index).padStart(4, "0")},86263506612${String(
        index,
      ).padStart(4, "0")},備註`,
  ).join("\n"),
});
assert.ok(
  new TextEncoder().encode(worstCaseImportBody).byteLength >
    MAX_REQUEST_JSON_BYTES,
  "a full paste would have been rejected by the old 16 KB cap",
);
assert.ok(
  new TextEncoder().encode(worstCaseImportBody).byteLength <=
    maxRequestBytesFor("/internal/admin/sim/cards/import"),
  "a full 500-line paste must fit inside the SIM import cap",
);

// ICCID vs card number is decided by shape alone: 19-20 alphanumerics is an
// ICCID, up to 13 digits is the card number (msisdn). Nothing else is queried.
for (const [value, kind] of [
  ["89860480192090995900", "iccid"],
  ["8986048019209099590", "iccid"],
  ["8986048019209099590A", "iccid"],
  ["14765004176", "msisdn"],
  ["1234567890123", "msisdn"],
  ["1", "msisdn"],
]) {
  assert.equal(detectSimQueryKind(value), kind, `${value} must read as ${kind}`);
}
for (const value of [
  "",
  "   ",
  "12345678901234",
  "898604801920909959",
  "898604801920909959001",
  "8986048019209099590!",
  "iccid=89860480192090995900",
]) {
  assert.equal(detectSimQueryKind(value), null, `${value} must not be queried`);
}
assert.equal(
  normalizeSimQuery(" 8986 0480 1920 9099 5900 "),
  "89860480192090995900",
);

assert.equal(
  simLookupSubPath("89860480192090995900"),
  "/sim/lookup?iccid=89860480192090995900",
);
assert.equal(
  simLookupSubPath(" 14765004176 ", { refresh: true }),
  "/sim/lookup?msisdn=14765004176&refresh=1",
);
assert.equal(simLookupSubPath("nope"), "");
assert.equal(SIM_CARDS_PAGE_SIZE, 50);
assert.equal(SIM_IMPORT_MAX_LINES, 500);
assert.equal(simCardsSubPath(), "/sim/cards?page=1&size=50");
assert.equal(
  simCardsSubPath({ page: 3, query: " 8986 " }),
  "/sim/cards?page=3&size=50&q=8986",
);
assert.equal(simCardsSubPath({ page: 0 }), "/sim/cards?page=1&size=50");
for (const subPath of [
  simLookupSubPath("89860480192090995900"),
  simLookupSubPath("89860480192090995900", { refresh: true }),
  simLookupSubPath("14765004176"),
  simCardsSubPath({ page: 2, query: "8986" }),
  simCardsSubPath({ page: 1, query: "a&b=c" }),
]) {
  assert.doesNotThrow(
    () => assertHonnmonoAdminRequest(subPath, "GET"),
    `${subPath} is built by the page, so it must satisfy the allowlist`,
  );
}

// OneLink reports KB; the page rescales to MB / GB with two decimals.
assert.deepEqual(formatSimData(87214), { key: "simSizeMb", size: "85.17" });
assert.deepEqual(formatSimData(102400), { key: "simSizeMb", size: "100.00" });
assert.deepEqual(formatSimData(1024), { key: "simSizeMb", size: "1.00" });
assert.deepEqual(formatSimData(1024 * 1024), { key: "simSizeGb", size: "1.00" });
assert.deepEqual(formatSimData(2_621_440), { key: "simSizeGb", size: "2.50" });
assert.deepEqual(formatSimData(1023), { key: "simSizeKb", size: "1023" });
assert.deepEqual(formatSimData(0), { key: "simSizeKb", size: "0" });
assert.deepEqual(formatSimData(1.5), { key: "simSizeKb", size: "1.50" });
assert.equal(formatSimData(null), null);
assert.equal(formatSimData(""), null);
assert.equal(formatSimData("abc"), null);

for (const [days, level] of [
  [119, "normal"],
  [31, "normal"],
  [30, "warning"],
  [8, "warning"],
  [7, "danger"],
  [1, "danger"],
  [0, "danger"],
  [-1, "expired"],
  [-33, "expired"],
]) {
  assert.equal(
    simDaysLeftLevel(days),
    level,
    `${days} days left must colour as ${level}`,
  );
}
assert.equal(simDaysLeftLevel(null), null);
assert.equal(simDaysLeftLevel(undefined), null);
assert.equal(simDaysLeftLevel("soon"), null);

assert.equal(simUsagePercent({ totalKb: 102400, usedKb: 15186 }), 15);
assert.equal(simUsagePercent({ totalKb: 102400, usedKb: 204800 }), 100);
assert.equal(simUsagePercent({ totalKb: 0, usedKb: 10 }), null);
assert.equal(simUsagePercent(null), null);
assert.equal(simCardsPageCount(0), 1);
assert.equal(simCardsPageCount(50), 1);
assert.equal(simCardsPageCount(51), 2);
assert.equal(simCardsPageCount(null), 1);
assert.equal(simImportLineCount("a\n\n  b  \n"), 2);
assert.equal(simImportLineCount(""), 0);

assert.deepEqual(
  simManualRequestBody({
    value: " 89860480192090995900 ",
    imei: "862635066123456",
    remark: " 測試機 ",
  }),
  {
    iccid: "89860480192090995900",
    imei: "862635066123456",
    remark: "測試機",
  },
);
assert.deepEqual(simManualRequestBody({ value: "14765004176" }), {
  msisdn: "14765004176",
});
assert.throws(
  () => simManualRequestBody({ value: "12345678901234" }),
  (error) => error.code === "simQueryValidation",
);
assert.throws(
  () => simManualRequestBody({ value: "14765004176", imei: "12345" }),
  (error) => error.code === "simManualImeiValidation",
);

// Fixtures are the sample payloads from the task contract (sections 3.1 / 3.2);
// nothing here touches a real OneLink endpoint.
const simLookupFixture = {
  query: { iccid: "89860480192090995900", msisdn: "14765004176" },
  card: {
    iccid: "89860480192090995900",
    msisdn: "14765004176",
    imsi: "460041234567890",
    openDate: "2018-04-21 08:00:00",
    activeDate: "2018-04-22 08:00:00",
    remark: "",
  },
  status: { code: "1", label: "正常", changedAt: "2026-08-01 10:00:00" },
  offerings: [
    {
      offeringId: "21000032",
      offeringName: "全國通用流量 8 元套餐",
      effectiveDate: "2026-01-01 00:00:00",
      expiriedDate: "2026-12-31 23:59:59",
      apnName: "CMIOT",
    },
  ],
  renewal: { expiresAt: "2026-12-31 23:59:59", daysLeft: 119, dueAt: "2026-12-31" },
  usage: {
    month: "2026-09",
    totalKb: 102400,
    usedKb: 15186,
    remainKb: 87214,
    items: [
      {
        offeringName: "全國通用流量 8 元套餐",
        totalKb: 102400,
        usedKb: 15186,
        remainKb: 87214,
      },
    ],
  },
  accountTail: "654006",
  device: {
    certid: "0DB897034096400000EC7547",
    imei: "862635066123456",
    uuid: "uuid-1",
    userid: 123,
    username: "xx@qq.com",
  },
  fetchedAt: 1788345671734,
  cached: false,
  errors: {},
};
const simCardsFixture = {
  total: 8,
  page: 1,
  size: 50,
  items: [
    {
      iccid: "89860480192090995900",
      msisdn: "14765004176",
      imsi: "460041234567890",
      certid: "0DB897034096400000EC7547",
      imei: "862635066123456",
      source: "device_report",
      remark: "",
      statusLabel: "正常",
      expiresAt: "2026-12-31 23:59:59",
      daysLeft: 119,
      usedKb: 0,
      remainKb: 87214,
      snapshotAt: 1788345671734,
      snapshotError: null,
    },
  ],
};

const simState = createSimCardState({
  simQueryInput: " 8986 0480 1920 9099 5900 ",
});
assert.equal(simState.queryInput, "89860480192090995900");
assert.equal(simState.cards.page, 1);
const simCalls = [];
let simRenders = 0;
const simController = createSimCardController({
  simState,
  scope: { signal: new AbortController().signal },
  isActive: () => true,
  isSimTab: () => true,
  rerender: () => {
    simRenders += 1;
  },
  focus: () => {},
  request: async (path, options = {}) => {
    if (path === "/sim/accounts") return { items: [], pending: false };
    simCalls.push([path, options]);
    assert.doesNotThrow(
      () => assertHonnmonoAdminRequest(path, options.method ?? "GET"),
      `the SIM controller must only issue allowlisted requests (${path})`,
    );
    if (path.startsWith("/sim/lookup")) return simLookupFixture;
    if (path === "/sim/refresh") return { ...simLookupFixture, cached: false };
    if (path === "/sim/cards/import") {
      return {
        added: 1,
        updated: 1,
        failed: [{ line: 3, reason: "iccid 不合法" }],
      };
    }
    if (path === "/sim/cards") return simCardsFixture.items[0];
    if (path.startsWith("/sim/cards?")) return simCardsFixture;
    throw new Error(`unexpected sub-path ${path}`);
  },
});

await simController.lookup();
assert.equal(simCalls[0][0], "/sim/lookup?iccid=89860480192090995900");
assert.equal(simState.lookup.renewal.daysLeft, 119);
assert.equal(simState.queriedValue, "89860480192090995900");
await simController.refetch();
assert.equal(
  simCalls[1][0],
  "/sim/lookup?iccid=89860480192090995900&refresh=1",
  "『重新拉取』must bypass the backend cache",
);
simController.setQueryInput("14765004176");
await simController.lookup();
assert.equal(
  simCalls[2][0],
  "/sim/lookup?msisdn=14765004176",
  "a card number must be sent as msisdn, not iccid",
);
simController.setQueryInput("12345678901234");
await simController.lookup();
assert.equal(simCalls.length, 3, "an unparseable query must not hit the bridge");
assert.equal(simState.lookupError.code, "simQueryValidation");

simController.setCardsQueryInput("8986");
await simController.searchCards();
assert.equal(simCalls[3][0], "/sim/cards?page=1&size=50&q=8986");
assert.equal(simState.cards.total, 8);
assert.equal(simState.cards.rows.length, 1);
assert.equal(simState.cards.loaded, true);
await simController.goToCardsPage(2);
assert.equal(simCalls[4][0], "/sim/cards?page=2&size=50&q=8986");

simController.setManualField("valueInput", "89860480192090995901");
simController.setManualField("imeiInput", "862635066123456");
simController.setManualField("remarkInput", " 測試機 ");
await simController.submitManual();
const manualCall = simCalls.find(
  ([path, options]) => path === "/sim/cards" && options.method === "POST",
);
assert.deepEqual(manualCall[1].body, {
  iccid: "89860480192090995901",
  imei: "862635066123456",
  remark: "測試機",
});
assert.equal(simState.manual.valueInput, "");
assert.ok(simState.manual.result);

simController.setManualField("valueInput", "14765004176");
simController.setManualField("imeiInput", "12345");
const manualCallCount = simCalls.length;
await simController.submitManual();
assert.equal(simCalls.length, manualCallCount, "a bad IMEI must not be posted");
assert.equal(simState.manual.error.code, "simManualImeiValidation");

simController.setImportInput("   ");
const importCallCount = simCalls.length;
await simController.submitImport();
assert.equal(simCalls.length, importCallCount);
assert.equal(simState.importer.error.code, "simImportRequired");
simController.setImportInput(
  Array.from({ length: SIM_IMPORT_MAX_LINES + 1 }, (_, index) =>
    String(14765004176 + index),
  ).join("\n"),
);
await simController.submitImport();
assert.equal(simCalls.length, importCallCount);
assert.equal(simState.importer.error.code, "simImportTooManyLines");
// The card table is keyed by ICCID, so a bulk paste carries ICCID-led lines
// only; a bare card number has to go through the single-card form instead.
const importLines =
  "89860480192090995900,862635066123456,測試機\n89860480192090995901";
simController.setImportInput(importLines);
await simController.submitImport();
const importCall = simCalls.find(([path]) => path === "/sim/cards/import");
assert.deepEqual(importCall[1].body, { lines: importLines });
assert.equal(simState.importer.result.added, 1);
assert.equal(simState.importer.result.failed[0].line, 3);
assert.equal(simState.importer.linesInput, "");

await simController.refreshCard("89860480192090995900");
const refreshCall = simCalls.find(([path]) => path === "/sim/refresh");
assert.deepEqual(refreshCall[1].body, { iccid: "89860480192090995900" });
assert.equal(simState.queriedValue, "89860480192090995900");
assert.equal(simState.cards.refreshingIccid, "");
assert.ok(simRenders >= 10);

const batchCards = Array.from({ length: 51 }, (_, index) => ({
  iccid: `898604A019209009${String(index).padStart(4, "0")}`,
}));
const batchState = createSimCardState({ simCardsQuery: "8986" });
const batchCalls = [];
const batchScope = new AbortController();
let abortBatch = false;
const batchController = createSimCardController({
  simState: batchState,
  scope: batchScope,
  isActive: () => true,
  isSimTab: () => true,
  rerender: () => {},
  request: async (path, options) => {
    if (path === "/sim/accounts") return { items: [], pending: false };
    assert.equal(options.signal, batchScope.signal);
    assertHonnmonoAdminRequest(path, options.method ?? "GET");
    if (path.startsWith("/sim/cards?")) {
      batchCalls.push(path);
      const secondPage = path.includes("page=2");
      return {
        total: batchCards.length,
        items: secondPage ? batchCards.slice(50) : batchCards.slice(0, 50),
      };
    }
    assert.equal(path, "/sim/refresh");
    assert.equal(options.method, "POST");
    const { iccid } = options.body;
    batchCalls.push(iccid);
    if (abortBatch) batchScope.abort();
    if (iccid === batchCards[0].iccid) return { errors: { usage: "<img src=x>" } };
    if (iccid === batchCards[1].iccid) throw new Error("unavailable");
    return { errors: {} };
  },
});
await batchController.loadCards();
batchCalls.length = 0;
const batchPromise = batchController.refreshBatch();
assert.equal(batchState.cards.batch.running, true);
await Promise.all([
  batchPromise,
  batchController.refreshBatch(),
  batchController.refreshCard(batchCards[0].iccid),
]);
assert.deepEqual(batchCalls, [
  "/sim/cards?page=1&size=50&q=8986",
  "/sim/cards?page=2&size=50&q=8986",
  ...batchCards.map(({ iccid }) => iccid),
  "/sim/cards?page=1&size=50&q=8986",
]);
const batchResult = batchState.cards.batch;
assert.equal(batchResult.running, false);
assert.equal(batchResult.progress.completed, 51);
assert.equal(batchResult.progress.failed[0].iccid, batchCards[1].iccid);
assert.equal(batchResult.progress.partial[0].iccid, batchCards[0].iccid);
assert.equal(batchState.lookup, null);
const batchHtml = renderSimCards({
  simState: batchState,
  t: (key, values) => translateAppFeedback("zh", key, values),
  escapeHtml,
  formatTime: () => "",
  errorCopy: (error) => error.message,
});
assert.match(batchHtml, /data-sim-batch-refresh/);
assert.match(batchHtml, /已處理 51 \/ 51 張，成功 49 張、部分資料 1 張、失敗 1 張/);
assert.match(batchHtml, /&lt;img src=x&gt;/);
assert.doesNotMatch(batchHtml, /<img src=x>/);

abortBatch = true;
batchCalls.length = 0;
await batchController.refreshBatch();
assert.equal(batchState.cards.batch.running, false);
assert.equal(batchState.cards.batch.progress.completed, 0);
assert.equal(batchState.cards.batch.error, null);
assert.deepEqual(batchCalls, [
  "/sim/cards?page=1&size=50&q=8986",
  "/sim/cards?page=2&size=50&q=8986",
  batchCards[0].iccid,
]);

const simT = (key, values = {}) => translateAppFeedback("zh", key, values);
const simRenderState = createSimCardState();
simRenderState.queryInput = "89860480192090995900";
simRenderState.queriedValue = "89860480192090995900";
simRenderState.lookup = {
  ...simLookupFixture,
  card: { ...simLookupFixture.card, remark: "<script>alert(1)</script>" },
  status: null,
  renewal: { expiresAt: "2026-09-05 23:59:59", daysLeft: 4, dueAt: "2026-09-05" },
  cached: true,
  errors: { status: "<img src=x onerror=alert(1)> 12010 查不到" },
};
simRenderState.cards.rows = simCardsFixture.items.map((row) => ({ ...row, accountTail: "654006" }));
simRenderState.accounts.rows = [{ id: "800000654006", tail: "654006", cardCount: 1, stoppedCount: 0, arrearsFen: 1018 }];
simRenderState.cards.total = simCardsFixture.total;
simRenderState.cards.loaded = true;
const simHtml = renderSimCards({
  simState: simRenderState,
  t: simT,
  escapeHtml,
  formatTime: () => "2026-09-03 12:00:00",
  errorCopy: () => "error",
});
assert.doesNotMatch(simHtml, /<script>alert\(1\)<\/script>/);
assert.doesNotMatch(simHtml, /<img src=x/);
assert.match(simHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
assert.match(simHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);
assert.ok(
  simHtml.includes(appFeedbackCopy.zh.simSectionUnavailable.split("{")[0]),
  "a null section must show its errors[] copy instead of a blank block",
);
assert.match(simHtml, /app-feedback-sim-days--danger/);
assert.match(
  simHtml,
  /--sim-usage-percent:15%/,
  "the monthly data bar must reflect used / total",
);
assert.ok(simHtml.includes("85.17"), "87214 KB must render as 85.17 MB");
assert.match(simHtml, /data-sim-query/);
assert.match(simHtml, /data-sim-refetch/);
assert.match(simHtml, /data-sim-cards-search/);
assert.match(simHtml, /data-sim-view="89860480192090995900"/);
assert.match(simHtml, /data-sim-refresh-card="89860480192090995900"/);
assert.match(simHtml, /data-sim-manual/);
assert.match(simHtml, /data-sim-import-lines/);
assert.match(simHtml, /data-sim-account-open="800000654006"/);
assert.ok(simHtml.indexOf("data-sim-account-open") < simHtml.indexOf("data-sim-query"));
assert.match(simHtml, /¥10\.18/);
assert.ok(simHtml.includes(appFeedbackCopy.zh.simCached));
const simListHtml = simHtml.slice(simHtml.indexOf("data-sim-cards-search"), simHtml.indexOf("data-sim-manual"));
assert.match(simListHtml, />當月已使用流量</);
assert.match(simListHtml, />0 KB</);
assert.doesNotMatch(simListHtml, />來源</);

simRenderState.lookup = {
  ...simLookupFixture,
  renewal: { expiresAt: "2026-08-01 00:00:00", daysLeft: -33, dueAt: "2026-08-01" },
  usage: null,
  offerings: null,
  errors: {},
};
const simExpiredHtml = renderSimCards({
  simState: simRenderState,
  t: simT,
  escapeHtml,
  formatTime: () => "2026-09-03 12:00:00",
  errorCopy: () => "error",
});
assert.match(simExpiredHtml, /app-feedback-sim-days--expired/);
assert.match(simExpiredHtml, /app-feedback-sim-expired/);
assert.ok(
  simExpiredHtml.includes(
    appFeedbackCopy.zh.simExpiredDays.replaceAll("{days}", "33"),
  ),
);
assert.ok(
  simExpiredHtml.includes(appFeedbackCopy.zh.simSectionUnknownError),
  "a null section without an errors[] entry still gets readable copy",
);

simRenderState.lookup = null;
simRenderState.cards.rows = [];
simRenderState.cards.total = 0;
const simEmptyHtml = renderSimCards({
  simState: simRenderState,
  t: simT,
  escapeHtml,
  formatTime: () => "2026-09-03 12:00:00",
  errorCopy: () => "error",
});
assert.ok(simEmptyHtml.includes(appFeedbackCopy.zh.simQueryPrompt));
assert.ok(simEmptyHtml.includes(appFeedbackCopy.zh.simNoCards));

const simSource = await read("root-site/bizflow/app-feedback-sim.js");
assert.doesNotMatch(simSource, /HONNMONO_ADMIN_INTERNAL_TOKEN/);
assert.doesNotMatch(simSource, /app-api/i);
assert.doesNotMatch(simSource, /\bsetInterval\s*\(/);
assert.doesNotMatch(simSource, /\bsetTimeout\s*\(/);
assert.doesNotMatch(simSource, /window\.confirm/);
assert.match(simSource, /escapeHtml/);
assert.match(pageSource, /\["sim", "simCardTab"\]/);
assert.match(pageSource, /if \(nextTab === "sim"\)/);
assert.match(pageSource, /isSimTab: \(\) => state\?\.activeTab === "sim"/);
// 413 is what the bridge answers when a paste outruns the import cap.
assert.match(
  pageSource,
  /if \(error\.status === 413\) return t\("simImportTooLarge"\);/,
);
for (const language of feedbackLanguages) {
  assert.equal(typeof appFeedbackCopy[language].simImportTooLarge, "string");
  assert.notEqual(appFeedbackCopy[language].simImportTooLarge.trim(), "");
}
// The bulk paste must not offer a bare card number: sim_cards is keyed by
// ICCID, so those rows would come back in failed[]. Every example line is an
// ICCID, and the copy points at the single-card form for the other case.
for (const language of feedbackLanguages) {
  const placeholderLines =
    appFeedbackCopy[language].simImportPlaceholder.split("\n");
  assert.ok(placeholderLines.length >= 2);
  for (const line of placeholderLines) {
    assert.match(
      line,
      /^[0-9A-Za-z]{19,20}(?:,|$)/,
      `${language}.simImportPlaceholder must show ICCID-led lines only`,
    );
  }
  assert.doesNotMatch(
    appFeedbackCopy[language].simImportHint,
    /ICCID (?:或|or |ou )/,
    `${language}.simImportHint must not offer a card number for bulk paste`,
  );
}
assert.ok(appFeedbackCopy.zh.simImportHint.includes("單條補錄"));
assert.ok(appFeedbackCopy.en.simImportHint.includes("single-card entry"));
assert.ok(appFeedbackCopy.fr.simImportHint.includes("saisie unitaire"));
assert.match(pageSource, /simState: state\.sim/);
for (const [label, source] of [
  ["the SIM module", simSource],
  ["the SIM copy", JSON.stringify(appFeedbackCopy)],
]) {
  assert.doesNotMatch(source, /老板|老闆/, `${label} must not say 老板`);
}

// Every literal copy key the SIM module reaches for must exist in all three
// languages -- a missing key would silently render as the raw key name.
const simCopyKeys = [
  ...new Set(
    [...simSource.matchAll(/"(sim[A-Za-z0-9]+)"/g)].map((match) => match[1]),
  ),
];
assert.ok(simCopyKeys.length >= 25, "the SIM module must be fully translated");
const simDictionaryKeys = Object.keys(appFeedbackCopy.zh).filter((key) =>
  key.startsWith("sim"),
);
assert.ok(simDictionaryKeys.length >= 90);
for (const language of feedbackLanguages) {
  for (const key of [
    ...simCopyKeys,
    ...simDictionaryKeys,
    "basicInfo",
    "bindingUser",
    "status",
    "actions",
    "search",
    "refresh",
    "refreshing",
    "page",
    "previous",
    "next",
  ]) {
    assert.equal(
      typeof appFeedbackCopy[language][key],
      "string",
      `${language}.${key} must exist for the SIM card tab`,
    );
    assert.notEqual(appFeedbackCopy[language][key].trim(), "");
  }
}
assert.equal(appFeedbackCopy.zh.simCardTab, "流量卡");
assert.equal(appFeedbackCopy.en.simCardTab, "SIM cards");
assert.equal(appFeedbackCopy.fr.simCardTab, "Cartes SIM");

assert.match(cssSource, /\.app-feedback-sim-days--expired/);
assert.match(cssSource, /\.app-feedback-sim-days--warning/);
assert.match(cssSource, /\.app-feedback-sim-progress/);
assert.doesNotMatch(
  cssSource,
  /border-radius:\s*var\(--radius-40\)/,
  "the feedback page keeps its 20px corner ceiling",
);

let deviceLiveChecks = 0;
async function liveCheck(name, run) {
  await run();
  deviceLiveChecks++;
  console.log(`device-live ${deviceLiveChecks}: ${name}`);
}
const liveHelpers = {
  t: (key, values) => translateAppFeedback("en", key, values),
  escapeHtml,
  formatTime: (value) => value == null ? "—" : String(value),
};

await liveCheck("map coordinates equal backend outputs, including unshifted Hong Kong", () => {
  for (const [point, expected] of [
    [[22.630705, 114.107971], [22.62803262594255, 114.11309108661798]],
    [[22.524790, 113.935379], [22.521760699482595, 113.94024618926493]],
    [[22.3193, 114.1694], [22.3193, 114.1694]],
  ]) wgs84ToGcj02(...point).forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-10));
});
await liveCheck("location address, coordinate fallback and missing location render safely", () => {
  const location = { latitude: 22.630705, longitude: 114.107971, address: "Main <street>", starnum: 0 };
  const address = renderAdapterLocation(location, liveHelpers);
  assert.match(address, /Main &lt;street&gt;/);
  assert.match(address, /Non-satellite location/);
  assert.match(address, /position=114.11309108661798,22.62803262594255/);
  assert.match(address, /rel="noopener noreferrer"/);
  const fallback = renderAdapterLocation({ ...location, address: "", starnum: null }, liveHelpers);
  assert.match(fallback, /22.630705, 114.107971/);
  assert.doesNotMatch(fallback, /Non-satellite/);
  assert.match(renderAdapterLocation(null, liveHelpers), /No heartbeat location/);
});
for (const state of ["none", "armed", "delivered", "downloading", "downloaded", "failed", "installing", "installed", "expired", "untasked"]) {
  await liveCheck(`OTA ${state} renders its task and timeline`, () => {
    const details = { state, task: state === "none" ? null : { package: "test.bin", mainver: 1, subver: 2, force: 1, armedAt: 1000, expiresAt: Date.now() + (state === "expired" ? -60_000 : 60_000) }, downloads: [{ status: 200, bytes: 300, at: 1500 }], versionNow: { software: "v1.2" }, versionChangedAt: state === "installed" ? 1600 : null, stillPending: !["none", "untasked"].includes(state) };
    const html = renderAdapterOta({ certid: "CERT_1" }, details, liveHelpers);
    assert.match(html, new RegExp(`data-ota-state="${state === "untasked" ? "none" : state}"`));
    if (["none", "untasked"].includes(state)) {
      assert.match(html, /No upgrade task/);
      assert.doesNotMatch(html, /data-adapter-action/);
    } else {
      assert.match(html, /test.bin/);
      assert.match(html, /1.2/);
      assert.match(html, /1 requests \/ 300 bytes/);
      assert.equal((html.match(/<li /g) || []).length, 4);
      assert.match(html, /data-adapter-action="untask"/);
      if (state === "installed") assert.match(html, /still pending/);
    }
  });
}
await liveCheck("OTA failed device progress is visible and confirmed completion clears stale pending UI", () => {
  const task = { package: "gbccs2.bin", armedAt: 1000 };
  const failure = renderAdapterOta({ certid: "A", ota: { state: "delivered", pending: true } }, {
    task, state: "failed", stillPending: true, progress: { status: 3, load: 34694, size: 602284 },
    downloads: [{ status: 200, bytes: 602284 }],
  }, liveHelpers);
  assert.match(failure, /Download or verification failed/);
  assert.match(failure, /Device received 34694 \/ 602284 bytes/);
  assert.doesNotMatch(failure, /<li class="is-complete"><strong>Download/);
  const success = renderAdapterOta({ certid: "A", ota: { state: "delivered", pending: true } }, {
    task, state: "installed", stillPending: false, installedAt: 3000, versionChangedAt: null,
  }, liveHelpers);
  assert.match(success, /Install<\/strong><span>3000/);
  assert.doesNotMatch(success, /data-adapter-action="untask"|still pending/);
  const newTask = renderAdapterOta({ certid: "A", ota: { state: "delivered", pending: true, updatedAt: 4000 } }, {
    task, state: "installed", stillPending: false, installedAt: 3000,
  }, liveHelpers);
  assert.match(newTask, /data-ota-state="delivered"/);
  assert.match(newTask, /data-adapter-action="untask"/);
  for (const locale of ["zh-TW", "en", "fr"]) {
    for (const key of ["otaState.failed", "otaState.installing", "otaDeviceProgress"]) {
      assert.notEqual(translateAppFeedback(locale, key, { loaded: 1, total: 2 }), key);
    }
  }
});
await liveCheck("OTA remote text is escaped and summary errors stay visible", () => {
  const html = renderAdapterOta({ certid: "CERT_1" }, { state: "armed", task: { package: '<img src=x onerror="x">' }, versionNow: { software: "<script>x</script>" } }, liveHelpers);
  assert.doesNotMatch(html, /<img|<script>/);
  assert.match(html, /&lt;img/);
  assert.match(renderAdapterOta({ certid: "CERT_1", ota: { state: "armed" } }, null, { ...liveHelpers, error: true }), /could not be refreshed/);
});
await liveCheck("OTA API allows only a flash detail GET", () => {
  assert.doesNotThrow(() => assertHonnmonoAdminRequest("/devices/flash/CERT_1/ota"));
  for (const method of ["POST", "DELETE", "PUT"]) assert.throws(() => assertHonnmonoAdminRequest("/devices/flash/CERT_1/ota", method));
  assert.throws(() => assertHonnmonoAdminRequest("/devices/dc-pro/CERT_1/ota"));
});
await liveCheck("list signature includes location, OTA and firmware date changes", () => {
  const before = adapterListSignature([{ certid: "A" }], 1);
  for (const changed of [
    { location: { address: "new address" } }, { location: { latitude: 22, longitude: 114 } },
    { location: { starnum: 0 } }, { ota: { state: "armed" } }, { ota: { updatedAt: 123 } },
    { firmware: { softwareDate: "20260909" } }, { lastStatusTime: 999 },
  ]) assert.notEqual(adapterListSignature([{ certid: "A", ...changed }], 1), before);
  assert.match(pageSource, /if \(!unchanged\) state\.adapters\.adaptersDirty = true;\s*flushAdapterUpdates\(\);\s*void refreshAdapterOta/);
});
await liveCheck("OTA loader limits concurrency to three even across overlapping refresh rounds", async () => {
  let inflight = 0, peak = 0;
  const gates = [];
  const calls = [];
  const loader = createAdapterOtaLoader((path) => {
    calls.push(path);
    inflight++;
    peak = Math.max(peak, inflight);
    return new Promise((resolve) => gates.push(() => { inflight--; resolve({ state: "delivered" }); }));
  });
  const rows = Array.from({ length: 5 }, (_, i) => ({ certid: `OLD_${i}`, ota: { state: "armed" } }));
  const old = loader.load(rows);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 3);
  const next = loader.load([{ certid: "NEW", ota: { state: "armed" } }, { certid: "NONE", ota: { state: "none" } }]);
  while (gates.length) gates.shift()();
  assert.equal(await old, null);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.slice(3), ["/devices/flash/NEW/ota"]);
  gates.shift()();
  assert.deepEqual(await next, { items: { NEW: { state: "delivered" } }, failed: [] });
  assert.equal(peak, 3);
});
await liveCheck("OTA failures remain scoped and aborted or stale rounds cannot apply", async () => {
  const loader = createAdapterOtaLoader(async () => { throw new Error("offline"); });
  const rows = [{ certid: "A", ota: { state: "armed" } }];
  assert.deepEqual(await loader.load(rows), { items: {}, failed: ["A"] });
  const controller = new AbortController();
  controller.abort();
  assert.equal(await loader.load(rows, { signal: controller.signal }), null);
  assert.equal(await loader.load(rows, { isCurrent: () => false }), null);
});
await liveCheck("OTA responses update memory but preserve an input opened while in flight", async () => {
  const source = pageSource.slice(pageSource.indexOf("async function refreshAdapterOta"), pageSource.indexOf("async function pollAdapterList"));
  const flushSource = pageSource.slice(pageSource.indexOf("function flushAdapterUpdates"), pageSource.indexOf("function onAdapterFocusOut"));
  const target = { activeTab: "devices", adapters: { kind: "flash", request: 1, rows: [{ certid: "A", ota: { state: "armed" } }], ota: {}, otaErrors: {} } };
  let resolve, blocked = false, renders = 0;
  const loader = { load: () => new Promise((done) => { resolve = done; }) };
  const refresh = new Function("state", "isActive", "document", "activeAdapterOtaLoader", "adapterRefreshWouldInterrupt", "rerender", `${flushSource}; ${source}; return refreshAdapterOta;`)(target, () => true, { visibilityState: "visible" }, loader, () => blocked, () => { renders++; target.adapters.otaDirty = false; });
  const first = refresh(1, { signal: new AbortController().signal }, 1);
  blocked = true;
  resolve({ items: { A: { state: "downloaded" } }, failed: [] });
  await first;
  assert.equal(target.adapters.ota.A.state, "downloaded");
  assert.equal(renders, 0);
  blocked = false;
  const second = refresh(1, {}, 1);
  resolve({ items: { A: { state: "downloaded" } }, failed: [] });
  await second;
  assert.equal(renders, 1);
  const stale = refresh(1, {}, 1);
  target.adapters.request++;
  resolve({ items: { A: { state: "armed" } }, failed: [] });
  await stale;
  assert.equal(target.adapters.ota.A.state, "downloaded");
});
await liveCheck("untask submit uses the existing actions POST and reloads", async () => {
  const source = pageSource.slice(pageSource.indexOf("async function submitAdapterAction"), pageSource.indexOf("async function downloadAdapterReport"));
  const target = { isAdmin: true, adapters: { kind: "flash", actionConfirm: { action: "untask", device: { certid: "CERT_1" } }, actionLoading: false, ota: { CERT_1: { state: "armed" } } } };
  const calls = [];
  let reloads = 0;
  const submit = new Function("state", "activeInstance", "activeScope", "callHonnmonoAdmin", "isActive", "loadAdapters", "rerender", "adapterActionsForKind", `${source}; return submitAdapterAction;`)(target, 1, {}, async (path, options) => { calls.push({ path, method: options.method, body: options.body }); return { ok: true }; }, () => true, () => { reloads++; }, () => {}, adapterActionsForKind);
  await submit();
  assert.deepEqual(calls, [{ path: "/devices/flash/CERT_1/actions", method: "POST", body: { action: "untask" } }]);
  assert.equal(reloads, 1);
  assert.equal(target.adapters.actionLoading, false);
  assert.equal(target.adapters.actionConfirm, null);
});
await liveCheck("devices use 10 seconds with 120-second maximum backoff and feedback resets to 30", async () => {
  assert.equal(DEVICES_POLL_INTERVAL_MS, 10_000);
  const scope = createFakeScope(), doc = createFakeDocument();
  const poll = createFeedbackPoller({ scope, documentRef: doc, poll: async () => false, clearTimeoutFn: (id) => scope.timers.delete(id) });
  poll.start(DEVICES_POLL_INTERVAL_MS);
  assert.equal(scope.nextDelay(), 10_000);
  for (const delay of [20_000, 40_000, 80_000, 120_000, 120_000]) {
    await scope.runNextTimer();
    assert.equal(scope.nextDelay(), delay);
  }
  await doc.setVisibility("hidden");
  assert.equal(scope.timers.size, 0);
  poll.resume();
  await doc.setVisibility("visible");
  poll.resume();
  assert.equal(scope.nextDelay(), 30_000);
  scope.dispose();
});
await liveCheck("all live-device copy is present in three languages", () => {
  const keys = ["location", "noLocation", "notSatelliteFix", "viewMap", "ota", "otaNoTask", "otaArmedAt", "otaExpiresAt", "otaUntask", "otaUntaskConfirm", "otaDownloads", "otaPackage", "otaTargetVersion", "otaForced", "otaNormal", "otaReceived", "otaDownload", "otaInstalled", "otaStillPending", "otaExpiredStillPending", "otaDetailsPending", "otaDetailsUnavailable", ...["armed", "delivered", "downloading", "downloaded", "installed", "expired", "untasked"].map((state) => `otaState.${state}`)];
  for (const lang of ["zh", "en", "fr"]) for (const key of keys) assert.equal(typeof appFeedbackCopy[lang][key], "string", `${lang}:${key}`);
});
console.log(`DEVICE_PAGE_LIVE=${deviceLiveChecks}/${deviceLiveChecks}`);

await import("./test-app-feedback-live-r2.mjs");
await import("./test-app-feedback-firmware-version.mjs");
await import("./test-session-calendar-days.mjs");

console.log(
  "Honnmono APP root-site contracts: PASS (feedback + device unbind + OTA package card + SIM card lookup, allowlists, confirmations, escaped fields, tab-dispatched polling, i18n)",
);

await import("./test-app-feedback-unbind-access.mjs");

const setparamDevices = [
  { certid: "0D8C97034096400000EC7477", online: true, params: { maxVoltage: 5000, ratedCurrent: 4000, workMode: 1 } },
  { certid: "0D8C98034096400000EC7477", online: false, params: null },
  { certid: "0DB897034096400000EC7477", online: true, params: { maxVoltage: 3505, ratedCurrent: 3000, workMode: 2 } },
];
assert.match(pageSource, /data-adapter-kind="setparam"/);
assert.match(pageSource, /adapterKind: state\.adapters\.kind/);
assert.equal(toSetparamProtocolValue("rated_current", "400"), 4000);
assert.equal(toSetparamProtocolValue("max_voltage", "350.5"), 3505);
assert.equal(toSetparamProtocolValue("work_mode", "2"), 2);
assert.equal(matchFlashCertid(setparamDevices, "0DB897").certid, setparamDevices[2].certid);
assert.equal(matchFlashCertid(setparamDevices, "0D8C97").certid, setparamDevices[0].certid);
assert.equal(matchFlashCertid(setparamDevices, "0D8C9").error, "setparamIdShort");
assert.equal(matchFlashCertid(setparamDevices, "0D8C9X").error, "setparamIdMissing");
assert.equal(matchFlashCertid(setparamDevices, "0D8C9X034096").error, "setparamIdMissing");
assert.equal(matchFlashCertid([...setparamDevices, { certid: "0D8C970000000000000000", params: null }], "0D8C97").error, "setparamIdAmbiguous");
assert.equal(formatSetparamValue("rated_current", 4000), "400 A");
assert.equal(formatSetparamValue("max_voltage", 3505), "350.5 V");
assert.deepEqual(setparamConfirmationLines(setparamDevices, "rated_current", 4500).map((line) => line.certid), [setparamDevices[0].certid, setparamDevices[2].certid]);
const setparamView = createFlashSetparamState();
assert.equal(setparamView.param, "max_voltage");
setparamView.param = "rated_current";
setparamView.devices = setparamDevices;
setparamView.valueInput = "450";
setparamView.confirm = { kind: "all", param: "rated_current", value: 4500, lines: setparamConfirmationLines(setparamDevices, "rated_current", 4500) };
const setparamT = (key, values) => translateAppFeedback("zh", key, values);
const html = renderFlashSetparam(setparamView, { t: setparamT, escape: (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;"), lang: "zh" });
assert.match(html, /0D8C97034096400000EC7477: 400 A → 450 A/);
assert.match(html, /0DB897034096400000EC7477: 300 A → 450 A/);
assert.match(html, /1 台固件太舊，這次不改/);
assert.match(html, /type="password" autocomplete="current-password"/);
assert.match(html, /一般不要動/);
assert.match(html, /1 台固件太舊，這次不改<\/p><p>會先設一次 299\.8 A，設備回覆成功後再設 450 A。<\/p>/, "set all explains the 299.8 A step after the device list");
// Above 300 A the firmware needs 299.8 A first; the server queues that step, the confirmation only says so.
assert.equal(setparamCurrentStepNote("rated_current", 3500, setparamT), "會先設一次 299.8 A，設備回覆成功後再設 350 A。");
assert.equal(setparamCurrentStepNote("rated_current", 3001, setparamT), "會先設一次 299.8 A，設備回覆成功後再設 300.1 A。");
for (const [param, value] of [["rated_current", 3000], ["rated_current", 2500], ["max_voltage", 6000], ["work_mode", 4]]) {
  assert.equal(setparamCurrentStepNote(param, value, setparamT), "", `${param} ${value} has no first step`);
}
assert.equal(setparamCurrentStepNote("rated_current", 3500, (key, values) => translateAppFeedback("en", key, values)), "It will first set 299.8 A, then set 350 A once the device confirms.");
assert.equal(setparamCurrentStepNote("rated_current", 3500, (key, values) => translateAppFeedback("fr", key, values)), "L'appareil passera d'abord à 299.8 A, puis à 350 A une fois ce premier réglage confirmé.");
const singleCurrentHtml = (value) => renderFlashSetparam(
  { ...createFlashSetparamState(), param: "rated_current", confirm: { kind: "single", param: "rated_current", value, certid: setparamDevices[0].certid } },
  { t: setparamT, escape: String, lang: "zh" },
);
assert.match(singleCurrentHtml(3500), /<p>會先設一次 299\.8 A，設備回覆成功後再設 350 A。<\/p><p>改電流需要再輸入一次登入密碼。<\/p>/);
assert.match(singleCurrentHtml(3000), /<p>改電流需要再輸入一次登入密碼。<\/p>/);
assert.doesNotMatch(singleCurrentHtml(3000), /299\.8/, "300 A and below go out directly");
const voltageView = createFlashSetparamState();
voltageView.confirm = { kind: "all", param: "max_voltage", value: 6000, lines: [] };
const voltageHtml = renderFlashSetparam(voltageView, { t: setparamT, escape: String, lang: "zh" });
assert.doesNotMatch(voltageHtml, /type="password"/);
assert.doesNotMatch(voltageHtml, /會先設一次/);
assert.match(voltageHtml, /data-setparam-voltage="500"[^>]*>大部分車 500V<\/button>/);
assert.match(voltageHtml, /data-setparam-voltage="1000"[^>]*>800V 平台 1000V<\/button>/);
for (const param of ["rated_current", "work_mode"]) {
  const otherView = { ...voltageView, param };
  assert.doesNotMatch(renderFlashSetparam(otherView, { t: setparamT, escape: String, lang: "zh" }), /data-setparam-voltage=/);
}
const workModeDevices = [...setparamDevices, { certid: "0DC517040000000000000001", online: false, params: { maxVoltage: 5000, ratedCurrent: 4000, workMode: 7 } }];
assert.deepEqual(WORK_MODES.map((mode) => formatSetparamValue("work_mode", mode.value, setparamT)), ["模式 1 · 標準（預設）", "模式 2 · 比亞迪", "模式 3 · 先讀車輛資料", "模式 4 · 先等絕緣檢查"]);
assert.equal(formatSetparamValue("work_mode", 7, setparamT), "模式 7（未開放設置）");
assert.equal(formatSetparamValue("work_mode", null, setparamT), "—");
assert.equal(formatSetparamValue("work_mode", 4, (key, values) => translateAppFeedback("en", key, values)), "Mode 4 · Wait for insulation check");
const workModeView = { ...createFlashSetparamState(), param: "work_mode", devices: workModeDevices };
assert.equal(selectedWorkMode(workModeView).value, 1, "set all starts at mode 1");
assert.equal(selectedWorkMode({ ...workModeView, certidInput: "0DB897" }).value, 2, "one device starts at its current mode");
assert.equal(selectedWorkMode({ ...workModeView, certidInput: "0DC517" }).value, 1, "a mode that cannot be set starts at mode 1");
assert.equal(selectedWorkMode({ ...workModeView, certidInput: "0DB897", valueInput: "3" }).value, 3, "a chosen mode wins");
const workModeHtml = renderFlashSetparam({ ...workModeView, certidInput: "0DB897" }, { t: setparamT, escape: String, lang: "zh" });
assert.match(workModeHtml, /<select class="app-feedback-control" data-setparam-value>/);
assert.doesNotMatch(workModeHtml, /type="number"/);
assert.equal(workModeHtml.match(/<option /g).length, 4);
assert.match(workModeHtml, /<option value="2" selected>模式 2 · 比亞迪<\/option>/);
assert.match(workModeHtml, /<option value="4">模式 4 · 先等絕緣檢查<\/option>/);
assert.match(workModeHtml, /比亞迪（BYD）的車用這個。/);
assert.match(workModeHtml, /<td>模式 1 · 標準（預設）<\/td>/);
assert.match(workModeHtml, /<td>模式 7（未開放設置）<\/td>/);
assert.deepEqual(setparamConfirmationLines(workModeDevices, "work_mode", 1, setparamT).map((line) => `${line.before} → ${line.after}`), [
  "模式 1 · 標準（預設） → 模式 1 · 標準（預設）",
  "模式 2 · 比亞迪 → 模式 1 · 標準（預設）",
  "模式 7（未開放設置） → 模式 1 · 標準（預設）",
]);
for (const lang of ["zh", "en", "fr"]) {
  const modeCopy = WORK_MODES.flatMap((mode) => [appFeedbackCopy[lang][mode.name], appFeedbackCopy[lang][mode.hint]]).join(" ");
  assert.doesNotMatch(modeCopy, /GB\/T|CCS|BHM|BRO|CC1/, `${lang} work mode copy stays plain`);
}
assert.equal(setparamErrorText({ backendDetail: { error: "param_out_of_range", param: "rated_current", min: 1, max: 20000 } }, setparamT), "最大充電電流不能超過 2000 A");
assert.equal(setparamErrorText({ backendDetail: { error: "param_out_of_range", param: "max_voltage", min: 2000, max: 10000 } }, setparamT), "最高充電電壓只能填 200 V–1000 V");
assert.equal(setparamErrorText({ backendDetail: { error: "password_incorrect" } }, setparamT), "密碼不對，請重新輸入");
assert.equal(setparamErrorText({ backendDetail: { error: "password_required" } }, setparamT), "請輸入登入密碼");
assert.equal(setparamErrorText({ backendDetail: { error: "unmapped_server_sentence" } }, setparamT), "沒改成，請稍後再試");
assert.equal(setparamErrorText({ backendDetail: { error: "password_incorrect" } }, (key, values) => translateAppFeedback("fr", key, values)), "Mot de passe incorrect. Réessayez.");
const baseRecord = { params: { rated_current: 4000 }, values: { ratedCurrent: 4000 }, result: null };
for (const [status, expected] of [["queued", "等設備上線"], ["waiting", "等設備回話"], ["no_reply", "設備沒回話"], ["success", "改好了"], ["failed", "沒改成"]]) {
  const record = { ...baseRecord, status, result: status === "failed" ? -3 : 0 };
  assert.match(setparamStatusText(record, setparamT), new RegExp(expected));
}
// Cancelled records use the same plain status for current chains and AI voltage requests.
const chainRecord = { params: { rated_current: 3500 }, values: null, result: null, afterReqid: "admin-setparam-1790000000000", afterResult: null };
const chainTexts = [
  [{ ...chainRecord, status: "held" }, "等 299.8 A 生效"],
  [{ ...chainRecord, status: "cancelled", afterResult: -3 }, "已取消"],
  [{ ...chainRecord, status: "cancelled", afterResult: -5 }, "已取消"],
  [{ ...chainRecord, status: "superseded" }, "沒送出：後來又改了電流，以最新一次為準"],
];
for (const [record, expected] of chainTexts) {
  assert.equal(setparamStatusText(record, setparamT), expected);
  assert.doesNotMatch(expected, /[B-Zb-z]|-\d/, "chain status copy has no English sentence or raw result code");
}
assert.equal(setparamStatusText({ ...chainRecord, status: "cancelled", afterResult: -3 }, (key, values) => translateAppFeedback("en", key, values)),
  "Cancelled");
assert.equal(setparamStatusText({ ...chainRecord, status: "held" }, (key, values) => translateAppFeedback("fr", key, values)), "En attente de l'application de 299.8 A");
for (const [lang, cancelled, aiName] of [["zh", "已取消", "AI 助手"], ["en", "Cancelled", "AI assistant"], ["fr", "Annulé", "Assistant IA"]]) {
  const t = (key, values) => translateAppFeedback(lang, key, values);
  const aiRecord = { params: { max_voltage: 10000 }, status: "cancelled", source: "assistant", operator: "customer@example.com" };
  assert.equal(setparamStatusText(aiRecord, t), cancelled);
  assert.equal(setparamOperatorText(aiRecord, t), `${aiName} · customer@example.com`);
  assert.equal(setparamOperatorText({ source: "admin", operator: "admin@example.com" }, t), "admin@example.com");
  assert.equal(setparamOperatorText({ reqid: "ai-v-legacy", operator: "legacy@example.com" }, t), "legacy@example.com");
  assert.equal(setparamOperatorText({}, t), "—");
  const rendered = renderFlashSetparam({ ...createFlashSetparamState(), records: [{ ...aiRecord, certid: "TEST123", operator: "<unsafe>@example.com" }] }, {
    t, lang, escape: (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;"),
  });
  assert.ok(rendered.includes(`${aiName} · &lt;unsafe>@example.com`));
  assert.ok(rendered.includes(`<td>${cancelled}</td>`));
  assert.doesNotMatch(rendered, /<unsafe>/);
}
const setparamCopyKeys = [
  "setparamChoose", "setparam.max_voltage", "setparam.rated_current", "setparam.work_mode",
  "setparamValue", "setparamVoltageHint", "setparamCurrentHint",
  "setparamModeNamed", "setparamModeClosed",
  ...WORK_MODES.flatMap((mode) => [mode.name, mode.hint]),
  "setparamPreset500", "setparamPreset1000", "setparamDevicePlaceholder",
  "setparamSend", "setparamAll", "setparamCurrentValues", "setparamUnsupported",
  "setparamHistory", "setparamNoHistory", "setparamConfirmTitle", "setparamConfirmIntro",
  "setparamSkippedCount", "setparamConfirmSend", "setparamQueuedCount", "setparamQueued",
  "setparamWaiting", "setparamNoReply", "setparamSuccess", "setparamFailed",
  "setparamResultRange", "setparamResultCharging", "setparamResultMissing",
  "setparamResultCondition", "setparamResultOther", "setparamVoltageOutOfRange",
  "setparamCurrentOutOfRange", "setparamModeOutOfRange", "setparamInvalidTarget",
  "setparamServiceError", "setparamCurrentStepNote", "setparamStepHeld",
  "setparamSuperseded", "setparamCancelled", "setparamAiOperator",
];
for (const lang of ["zh", "en", "fr"]) {
  for (const key of setparamCopyKeys) {
    assert.equal(typeof appFeedbackCopy[lang][key], "string", `${lang}:${key}`);
    assert.ok(appFeedbackCopy[lang][key].trim(), `${lang}:${key}`);
  }
}
assert.doesNotMatch(setparamCopyKeys.map((key) => appFeedbackCopy.zh[key]).join(" "), /下發|統一設置|固件不支持/);
const priorDocument = globalThis.document;
globalThis.document = { visibilityState: "visible" };
try {
  const sent = [];
  const controllerView = createFlashSetparamState();
  let active = true;
  let failPassword = false;
  let deferSend = false;
  let resolveSend;
  const controller = createFlashSetparamController({
    view: controllerView,
    call: async (path, options) => {
      if (path === "/devices/flash?page=1&pageSize=20") return { items: setparamDevices, total: setparamDevices.length };
      if (path === "/devices/flash-setparam/recent?limit=50") return { items: [] };
      if (path === "/devices/flash-setparam") {
        sent.push(options.body);
        if (failPassword) {
          const error = new HonnmonoAdminError("upstreamError", 403);
          error.backendDetail = { error: "password_incorrect" };
          throw error;
        }
        if (deferSend) return new Promise((resolve) => { resolveSend = resolve; });
        return { items: [{ certid: setparamDevices[0].certid, reqid: `test-${sent.length}` }], skipped: [] };
      }
      throw new Error(`Unexpected setparam path: ${path}`);
    },
    signal: new AbortController().signal,
    isActive: () => active,
    rerender: () => {},
    t: setparamT,
    setPolling: () => {},
  });
  const click = (selector, node = {}) => ({ closest: (candidate) => candidate === selector ? node : null, matches: () => false });
  await controller.read();
  controller.onClick(click("[data-setparam-voltage]", { dataset: { setparamVoltage: "500" } }));
  assert.equal(controllerView.valueInput, "500");
  assert.equal(toSetparamProtocolValue(controllerView.param, controllerView.valueInput), 5000);
  assert.equal(sent.length, 0, "a preset only fills the input");
  controller.onClick(click("[data-setparam-voltage]", { dataset: { setparamVoltage: "1000" } }));
  assert.equal(controllerView.valueInput, "1000");
  assert.equal(toSetparamProtocolValue(controllerView.param, controllerView.valueInput), 10000);
  assert.equal(sent.length, 0, "the second preset also does not send");
  controller.onInput({ matches: (selector) => selector === "[data-setparam-value]", value: "400" });
  controller.onInput({ matches: (selector) => selector === "[data-setparam-certid]", value: "0D8C97" });
  controller.onClick(click("[data-setparam-send]"));
  await new Promise(setImmediate);
  assert.deepEqual(sent[0], { params: { max_voltage: 4000 }, certids: [setparamDevices[0].certid] });
  controller.onClick(click("[data-setparam-param]", { dataset: { setparamParam: "rated_current" } }));
  controller.onClick(click("[data-setparam-voltage]", { dataset: { setparamVoltage: "500" } }));
  assert.equal(controllerView.valueInput, "", "a voltage preset cannot fill the current field");
  controller.onInput({ matches: (selector) => selector === "[data-setparam-value]", value: "400" });
  controller.onClick(click("[data-setparam-send]"));
  assert.equal(sent.length, 1, "a single current change waits for the password dialog");
  assert.equal(controllerView.confirm.kind, "single");
  assert.match(renderFlashSetparam(controllerView, { t: setparamT, escape: String, lang: "zh" }), /會先設一次 299\.8 A，設備回覆成功後再設 400 A。/);
  controller.onInput({ matches: (selector) => selector === "[data-setparam-password]", value: "wrong-test-password" });
  failPassword = true;
  controller.onClick(click("[data-setparam-confirm]"));
  await new Promise(setImmediate);
  assert.equal(controllerView.passwordError, "密碼不對，請重新輸入");
  assert.equal(controllerView.passwordInput, "");
  assert.equal(controllerView.confirm.kind, "single");
  assert.match(renderFlashSetparam(controllerView, { t: setparamT, escape: String, lang: "zh" }), /密碼不對，請重新輸入/);
  controller.onInput({ matches: (selector) => selector === "[data-setparam-password]", value: "correct-test-password" });
  failPassword = false;
  controller.onClick(click("[data-setparam-confirm]"));
  await new Promise(setImmediate);
  assert.deepEqual(sent[2], { params: { rated_current: 4000 }, certids: [setparamDevices[0].certid], password: "correct-test-password" });
  assert.equal(controllerView.confirm, null);
  controller.onClick(click("[data-setparam-all]"));
  assert.equal(sent.length, 3, "set all waits for confirmation");
  assert.equal(controllerView.confirm.lines.length, 2);
  assert.match(renderFlashSetparam(controllerView, { t: setparamT, escape: String, lang: "zh" }), /type="password"/);
  assert.match(renderFlashSetparam(controllerView, { t: setparamT, escape: String, lang: "zh" }), /會先設一次 299\.8 A，設備回覆成功後再設 400 A。/);
  controller.onInput({ matches: (selector) => selector === "[data-setparam-password]", value: "all-test-password" });
  controller.onClick(click("[data-setparam-confirm]"));
  await new Promise(setImmediate);
  assert.deepEqual(sent[3], { params: { rated_current: 4000 }, all: true, password: "all-test-password" });

  // A target still waiting for its 299.8 A step keeps the page polling until it settles.
  const polling = [];
  let history = [{ ...chainRecord, status: "held" }];
  const pollController = createFlashSetparamController({
    view: createFlashSetparamState(),
    call: async (path) => path.startsWith("/devices/flash-setparam/recent") ? { items: history } : { items: setparamDevices, total: setparamDevices.length },
    signal: new AbortController().signal,
    isActive: () => true,
    rerender: () => {},
    t: setparamT,
    setPolling: (value) => polling.push(value),
  });
  await pollController.read();
  history = [{ ...chainRecord, status: "cancelled", afterResult: -3 }];
  await pollController.read();
  assert.deepEqual(polling, [true, false]);

  controller.onClick(click("[data-setparam-param]", { dataset: { setparamParam: "max_voltage" } }));
  controller.onInput({ matches: (selector) => selector === "[data-setparam-value]", value: "600" });
  deferSend = true;
  controller.onClick(click("[data-setparam-send]"));
  assert.equal(controllerView.sending, true);
  active = false; // The operator switches tabs before the request settles.
  resolveSend({ items: [{ certid: setparamDevices[0].certid, reqid: "late" }], skipped: [] });
  await new Promise(setImmediate);
  assert.equal(controllerView.sending, false);
  active = true;
  assert.doesNotMatch(renderFlashSetparam(controllerView, { t: setparamT, escape: String, lang: "zh" }), /data-setparam-send disabled/);

  // Work mode sends exactly what the picker shows; the picker follows the typed device until a mode is chosen.
  const modeSent = [];
  const modeView = createFlashSetparamState();
  let modeRerenders = 0;
  const refocused = [];
  globalThis.document.querySelector = (selector) => ({ focus: () => refocused.push(selector), setSelectionRange: (start, end) => refocused.push([start, end]) });
  const modeController = createFlashSetparamController({
    view: modeView,
    call: async (path, options) => {
      if (path === "/devices/flash?page=1&pageSize=20") return { items: workModeDevices, total: workModeDevices.length };
      if (path === "/devices/flash-setparam/recent?limit=50") return { items: [] };
      modeSent.push(options.body);
      return { items: [], skipped: [] };
    },
    signal: new AbortController().signal,
    isActive: () => true,
    rerender: () => { modeRerenders += 1; },
    t: setparamT,
    setPolling: () => {},
  });
  await modeController.read();
  modeController.onClick(click("[data-setparam-param]", { dataset: { setparamParam: "work_mode" } }));
  modeController.onClick(click("[data-setparam-all]"));
  assert.equal(modeView.confirm.value, 1);
  assert.equal(modeView.confirm.lines[1].after, "模式 1 · 標準（預設）");
  modeController.onClick(click("[data-setparam-confirm]"));
  await new Promise(setImmediate);
  assert.deepEqual(modeSent[0], { params: { work_mode: 1 }, all: true });
  modeRerenders = 0;
  const typeId = (value) => modeController.onInput({ matches: (selector) => selector === "[data-setparam-certid]", value, selectionStart: value.length, selectionEnd: value.length });
  typeId("0D8C97");
  assert.equal(modeRerenders, 0, "a device already in mode 1 leaves the picker alone");
  typeId("0DB897");
  assert.equal(modeRerenders, 1, "the picker moves to the typed device's current mode");
  assert.deepEqual(refocused, ["[data-setparam-certid]", [6, 6]], "typing in the device ID continues after the redraw");
  modeController.onInput({ matches: (selector) => selector === "[data-setparam-value]", value: "3" });
  assert.equal(modeRerenders, 2, "choosing a mode redraws its description");
  typeId("0D8C97");
  assert.equal(modeRerenders, 2, "a chosen mode stays when the device ID changes");
  modeController.onClick(click("[data-setparam-send]"));
  await new Promise(setImmediate);
  assert.deepEqual(modeSent[1], { params: { work_mode: 3 }, certids: [workModeDevices[0].certid] });
} finally {
  globalThis.document = priorDocument;
}
console.log("FLASH_SETPARAM=PASS");
