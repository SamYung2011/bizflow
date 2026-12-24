import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import test from "node:test";
import { renderSegment } from "../root-site/components/segment.js";
import { inventoryWriteAccess } from "../root-site/bizflow/inventory-health.js";

const read = (path) => readFile(new URL(`../root-site/${path}`, import.meta.url), "utf8");
const [inventory, itemMap, suppliers, lifecycle] = await Promise.all([
  read("bizflow/inventory.js"), read("bizflow/inventory-item-map.js"), read("bizflow/inventory-suppliers.js"), read("spa/page-lifecycle.js")
]);
// Run the real inventory page, item-map and supplier renderers with data/DOM boundaries stubbed.
function load(source, globals, exports) {
  const imports = /import\s+\{([^}]+)\}\s+from\s+["'][^"']+["'];/g;
  const defaults = {};
  for (const match of source.matchAll(imports)) for (const name of match[1].split(",")) {
    defaults[name.trim().split(/\s+as\s+/).at(-1)] = () => {};
  }
  const body = source.replace(imports, "").replace(/^export /gm, "");
  return vm.runInNewContext(`${body}\n;({${exports.join(",")}})`, { ...defaults, ...globals });
}

async function renderTab(tab, user) {
  const document = { documentElement: { lang: "en" }, querySelector: () => null, addEventListener() {}, removeEventListener() {} };
  const globals = { document, AbortController, DOMException, queueMicrotask, console, setTimeout, clearTimeout };
  const { createPageScope, throwIfPageAborted } = load(lifecycle, globals, ["createPageScope", "throwIfPageAborted"]);
  const scope = createPageScope();
  const itemMapApi = load(itemMap, {
    ...globals, t: (lang, key) => key, getInventoryAliasesData: async () => ({ aliases: [] }), getOrdersPageData: async () => ({ orders: [] })
  }, ["attachItemMapBehaviors", "captureItemMapState", "disposeItemMapState", "ensureItemMapData", "hasItemMapUnsavedChanges", "renderItemMap", "restoreItemMapState"]);
  const supplierApi = load(suppliers, { ...globals, getSuppliersData: async () => ({ suppliers: [] }) }, ["attachSupplierBehaviors", "disposeSupplierState", "ensureSuppliersData", "hasSupplierUnsavedChanges", "renderSuppliers", "restoreSupplierState", "captureSupplierState"]);
  const pageApi = load(inventory, {
    ...globals, ...itemMapApi, ...supplierApi,
    throwIfPageAborted, inventoryWriteAccess, renderSharedSegment: renderSegment,
    navigationPresetKeys: { inventorySearch: "search" }, createBizflowMenu: () => [],
    cachedPageUnread: () => ({ unread: {}, watermarks: {} }),
    getInventoryPageData: async () => ({ products: [], mappingProducts: [], categories: [], variants: [] }),
    getCurrentUser: async () => ({ hasPermission() {}, ...user }),
    runInventoryHealthCheck: async () => true
  }, ["mountPage", "renderInventory"]);
  const mounted = await pageApi.mountPage({ scope, signal: scope.signal, historyState: { tab } });
  const html = pageApi.renderInventory({ escapeHtml: String, icon: () => "", lang: "en" });
  mounted.dispose(); scope.dispose();
  return html;
}
const readOnlyFlag = (html, page) => html.match(new RegExp(`data-${page}-page data-live-read-only="(true|false)"`))?.[1];

const mapper = { isBfAdmin: false, canManageItemMap: true, bizflowMainAccess: true };
const plain = { isBfAdmin: false, canManageItemMap: false, bizflowMainAccess: true };
const admin = { isBfAdmin: true, canManageItemMap: true, bizflowMainAccess: true };

test("non-admin with canManageItemMap can edit Item mapping", async () => {
  assert.equal(readOnlyFlag(await renderTab("itemMap", mapper), "item-map"), "false");
});
test("non-admin without canManageItemMap sees Item mapping read-only", async () => {
  assert.equal(readOnlyFlag(await renderTab("itemMap", plain), "item-map"), "true");
});
test("canManageItemMap without bizflow main access stays read-only", async () => {
  assert.equal(readOnlyFlag(await renderTab("itemMap", { ...mapper, bizflowMainAccess: false }), "item-map"), "true");
});
test("the item-map permission does not open suppliers", async () => {
  assert.equal(readOnlyFlag(await renderTab("suppliers", mapper), "suppliers"), "true");
});
test("admin keeps editing item mapping and suppliers", async () => {
  assert.equal(readOnlyFlag(await renderTab("itemMap", admin), "item-map"), "false");
  assert.equal(readOnlyFlag(await renderTab("suppliers", { ...admin, canManageItemMap: undefined }), "suppliers"), "false");
});
