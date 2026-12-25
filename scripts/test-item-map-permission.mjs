import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import test from "node:test";
import { renderSegment } from "../root-site/components/segment.js";
import { inventoryWriteAccess } from "../root-site/bizflow/inventory-health.js";

const read = (path) => readFile(new URL(`../root-site/${path}`, import.meta.url), "utf8");
const [inventory, itemMap, suppliers, pending, lifecycle] = await Promise.all([
  read("bizflow/inventory.js"), read("bizflow/inventory-item-map.js"), read("bizflow/inventory-suppliers.js"), read("bizflow/inventory-pending.js"), read("spa/page-lifecycle.js")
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

async function renderTab(tab, user, health = null) {
  const document = { documentElement: { lang: "en" }, querySelector: () => null, addEventListener() {}, removeEventListener() {} };
  const globals = { document, AbortController, DOMException, queueMicrotask, console, setTimeout, clearTimeout };
  const { createPageScope, throwIfPageAborted } = load(lifecycle, globals, ["createPageScope", "throwIfPageAborted"]);
  const scope = createPageScope();
  const itemMapApi = load(itemMap, {
    ...globals, t: (lang, key) => key, getInventoryAliasesData: async () => ({ aliases: [] }), getOrdersPageData: async () => ({ orders: [] })
  }, ["attachItemMapBehaviors", "captureItemMapState", "disposeItemMapState", "ensureItemMapData", "hasItemMapUnsavedChanges", "renderItemMap", "restoreItemMapState"]);
  const supplierApi = load(suppliers, { ...globals, getSuppliersData: async () => ({ suppliers: [] }) }, ["attachSupplierBehaviors", "disposeSupplierState", "ensureSuppliersData", "hasSupplierUnsavedChanges", "renderSuppliers", "restoreSupplierState", "captureSupplierState"]);
  const pendingApi = load(pending, {
    ...globals, t: (lang, key) => key, renderManagementList: ({ content }) => content,
    getPendingDeductionData: async () => ({ invoices: [{ orderNo: "INV-1", amount: 10, items: [] }] }), getOrdersPageData: async () => ({ orders: [] })
  }, ["attachPendingDeductionBehaviors", "disposePendingDeductionState", "ensurePendingDeductionData", "ensurePendingOrderLinks", "renderPendingDeduction"]);
  const pageApi = load(inventory, {
    ...globals, ...itemMapApi, ...supplierApi, ...pendingApi,
    throwIfPageAborted, inventoryWriteAccess, renderSharedSegment: renderSegment,
    createDebouncedTask: () => ({ schedule() {}, cancel() {} }),
    navigationPresetKeys: { inventorySearch: "search" }, createBizflowMenu: () => [],
    cachedPageUnread: () => ({ unread: {}, watermarks: {} }),
    getInventoryPageData: async () => ({ products: [], mappingProducts: [], categories: [], variants: [] }),
    getCurrentUser: async () => ({ hasPermission() {}, ...user }),
    runInventoryHealthCheck: async ({ onSettled }) => { if (health) onSettled(health); return true; }
  }, ["mountPage", "renderInventory"]);
  const mounted = await pageApi.mountPage({ scope, signal: scope.signal, historyState: { tab } });
  if (health) await mounted.activate();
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

// The pending page has no data-live-read-only flag: its review / dismiss buttons carry disabled instead.
const pendingButtons = (html) => [...html.matchAll(/<button[^>]*data-pending-(?:review|dismiss)[^>]*>/g)].map((match) => match[0]);
const pendingLocked = (html) => pendingButtons(html).map((button) => /\sdisabled\b/.test(button) && /aria-disabled="true"/.test(button));
const pender = { isBfAdmin: false, canManagePendingDeduction: true, bizflowMainAccess: true };

test("non-admin with canManagePendingDeduction can review and dismiss pending deductions", async () => {
  assert.deepEqual(pendingLocked(await renderTab("pending", pender)), [false, false]);
});
test("non-admin without canManagePendingDeduction sees pending deductions locked", async () => {
  assert.deepEqual(pendingLocked(await renderTab("pending", { ...pender, canManagePendingDeduction: false })), [true, true]);
});
test("canManagePendingDeduction without bizflow main access stays locked", async () => {
  assert.deepEqual(pendingLocked(await renderTab("pending", { ...pender, bizflowMainAccess: false })), [true, true]);
});
test("the pending permission does not open suppliers or Item mapping", async () => {
  assert.equal(readOnlyFlag(await renderTab("suppliers", pender), "suppliers"), "true");
  assert.equal(readOnlyFlag(await renderTab("itemMap", pender), "item-map"), "true");
});
test("the item-map permission does not open pending deductions", async () => {
  assert.deepEqual(pendingLocked(await renderTab("pending", mapper)), [true, true]);
});
test("admin keeps pending deductions", async () => {
  assert.deepEqual(pendingLocked(await renderTab("pending", { ...admin, canManagePendingDeduction: true })), [false, false]);
});

// Products tab: the add button carries disabled when the page is read-only. Health is stubbed ready so only the permission differs.
const readyHealth = { connected: true, readReady: true, writeReady: true };
const addLocked = (html) => /<button[^>]*data-inventory-add\b[^>]*>/.exec(html)?.[0].includes("disabled");
const productUser = { isBfAdmin: false, canManageProducts: true, bizflowMainAccess: true };

test("non-admin with canManageProducts can add products", async () => {
  assert.equal(addLocked(await renderTab("products", productUser, readyHealth)), false);
});
test("non-admin without canManageProducts sees products read-only", async () => {
  assert.equal(addLocked(await renderTab("products", { ...productUser, canManageProducts: false }, readyHealth)), true);
});
test("canManageProducts without bizflow main access stays read-only", async () => {
  assert.equal(addLocked(await renderTab("products", { ...productUser, bizflowMainAccess: false }, readyHealth)), true);
});
test("the products permission does not open suppliers, Item mapping, or pending tabs", async () => {
  assert.equal(readOnlyFlag(await renderTab("suppliers", productUser), "suppliers"), "true");
  assert.equal(readOnlyFlag(await renderTab("itemMap", productUser), "item-map"), "true");
  assert.deepEqual(pendingLocked(await renderTab("pending", productUser)), [true, true]);
});
test("admin keeps adding products", async () => {
  assert.equal(addLocked(await renderTab("products", { ...admin, canManageProducts: true }, readyHealth)), false);
});

// Browser writers: product writes use canManageProducts, delete / binding / supplier writes stay admin-only.
const writes = await readFile(new URL("../root-site/data/live-inventory-writes.js", import.meta.url), "utf8");
const detail = await readFile(new URL("../root-site/bizflow/inventory-detail.js", import.meta.url), "utf8");
const edgeIndex = await readFile(new URL("../supabase/functions/shopify-catalog-write/index.ts", import.meta.url), "utf8");
const bodyOf = (source, name) => {
  const start = source.search(new RegExp(`function ${name}\\b`));
  assert.notEqual(start, -1, `${name} must exist`);
  return source.slice(start, source.indexOf("\nexport ", start + 1) === -1 ? undefined : source.indexOf("\nexport ", start + 1));
};
test("product writes use canManageProducts, delete and suppliers stay admin-only", () => {
  for (const name of ["uploadLiveInventoryImage", "updateBizflowOnlyInventoryProduct"]) {
    assert.match(bodyOf(writes, name), /adminContext\("canManageProducts"\)/, `${name} must use canManageProducts`);
  }
  assert.match(writes, /PRODUCT_ACTIONS = \["health", "create", "update", "prepare-image-upload", "verify-image-upload", "cleanup-image-upload"\]/);
  assert.match(bodyOf(writes, "invokeCatalog"), /PRODUCT_ACTIONS\.includes\(action\) \? "canManageProducts" : "isBfAdmin"/);
  for (const name of ["deleteLiveInventoryProduct", "createLiveInventorySupplier", "updateLiveInventorySupplier", "deleteLiveInventorySupplier"]) {
    assert.doesNotMatch(bodyOf(writes, name), /canManageProducts/, `${name} must stay admin-only`);
  }
  assert.match(detail, /data-detail-delete[^>]*\$\{currentUser\?\.isBfAdmin === true \? writeAttributes : ' disabled aria-disabled="true"'\}/,
    "the delete button must stay disabled for non-admins");
});
test("the edge function opens only the product actions to can_manage_products", () => {
  assert.match(edgeIndex, /PRODUCT_ACTIONS = \["health", "create", "update", "prepare-image-upload", "verify-image-upload", "cleanup-image-upload"\]/);
  assert.match(edgeIndex, /requireBizflowAdmin\(\s*req,\s*undefined,\s*PRODUCT_ACTIONS\.includes\(String\(body\.action\)\) \? "can_manage_products" : undefined,?\s*\)/);
});
