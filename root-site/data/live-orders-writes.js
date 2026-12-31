import { addMonthsClamped, invoiceWarrantyMonths } from "../../supabase/functions/_shared/invoice-document/warranty.js";
import { fetchAllTable, getCurrentUser, getSession, getSupabaseClient } from "./auth.js";
import { fetchAllTablePages } from "./fetch-all-pages.js";
import { invalidateOrderQueriesAfterWrite } from "./live-orders-query.js";
import { allRows, invalidateLiveTables } from "./live-snapshot-utils.js";
import { normalizeAppOrderPhone } from "./app-order-phone.js";

const COMMISSION_CUTOFF = "2026-05-09";
const COMMISSION_RULES = { "轉插": 600 };
const EXTRA_ITEM_NAMES = new Set(["運費", "押金", "優惠", "手續費"]);

async function writeContext({ requireShip = false } = {}) {
  const [client, session, currentUser] = await Promise.all([
    getSupabaseClient(),
    getSession(),
    getCurrentUser()
  ]);
  if (!client || !session?.user || currentUser?.bizflowMainAccess !== true) {
    throw new Error("Authenticated order write context required");
  }
  if (requireShip && currentUser.canShip !== true) {
    throw new Error("Order shipping permission required");
  }
  return { client, currentUser };
}

function throwIfError(error) {
  if (error) throw error;
}

function textOrNull(value) {
  const text = String(value ?? "").trim();
  return text || null;
}

function positiveNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function moneyNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function invoiceLineId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function hongKongDate() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

export function normalizedItems(items, { allowZeroQuantity = false } = {}) {
  return (Array.isArray(items) ? items : []).map((item) => {
    const name = String(item?.name ?? "").trim();
    const qty = Number(item?.quantity ?? item?.qty);
    const price = moneyNumber(item?.price);
    const productId = item?.productId ?? item?.product_id;
    const warehouseId = item?.warehouseId ?? item?.warehouse_id;
    const warrantyMonths = item?.warrantyMonths ?? item?.warranty_months;
    const imeiCode = textOrNull(item?.imeiCode ?? item?.imei_code);
    if (!name || !Number.isFinite(qty) || qty < 0 || (!allowZeroQuantity && qty === 0)) {
      throw new Error("Order item requires a name and valid quantity");
    }
    return {
      id: item?.id || invoiceLineId(),
      name,
      qty,
      price,
      ...(productId ? { product_id: String(productId) } : {}),
      ...(warehouseId ? { warehouse_id: String(warehouseId) } : {}),
      ...(warrantyMonths != null ? { warranty_months: Number(warrantyMonths) } : {}),
      ...(imeiCode ? { imei_code: imeiCode } : {})
    };
  });
}

function finalInvoiceItems(items, fees = {}, options) {
  const rows = normalizedItems(items, options);
  const extras = [
    ["運費", moneyNumber(fees.shipping)],
    ["押金", moneyNumber(fees.deposit)],
    ["手續費", moneyNumber(fees.service)],
    ["優惠", -Math.abs(moneyNumber(fees.discount))]
  ];
  for (const [name, price] of extras) {
    if (price !== 0) rows.push({ id: invoiceLineId(), name, qty: 1, price });
  }
  return rows;
}

function invoiceTotal(items) {
  return items.reduce((sum, item) => sum + moneyNumber(item.price) * positiveNumber(item.qty), 0);
}

function validImei(value) {
  return /^\d{15}$/.test(String(value || "").replace(/[\s-]+/g, ""));
}

function itemImeis(items) {
  return [...new Set((items ?? [])
    .filter((item) => positiveNumber(item?.qty) > 0)
    .map((item) => String(item?.imei_code || "").replace(/[\s-]+/g, ""))
    .filter(validImei))];
}

async function invalidateOrderReads(...tables) {
  await invalidateLiveTables(...tables);
}

async function insertInvoiceWithRetry(client, buildPayload, maxAttempts = 8) {
  const maxResult = await client.from("invoices")
    .select("invoice_number")
    .not("invoice_number", "is", null)
    .lt("invoice_number", 100000)
    .order("invoice_number", { ascending: false })
    .limit(1);
  throwIfError(maxResult.error);
  const base = (Number(maxResult.data?.[0]?.invoice_number) || 0) + 1;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const invoiceNumber = base + attempt;
    if (invoiceNumber >= 100000) throw new Error("Five-digit invoice number space exhausted");
    const result = await client.from("invoices").insert(buildPayload(invoiceNumber)).select("*").single();
    if (!result.error) return result.data;
    if (result.error.code !== "23505") throw result.error;
  }
  throw new Error("Invoice number conflict after retries");
}

function commissionAmount(invoice, products, aliases) {
  if (!invoice.salesperson_id || !invoice.date || invoice.date < COMMISSION_CUTOFF) return 0;
  if (String(invoice.notes || "").includes("__BROADWAY__")) return 0;
  const allowsFramerMapping = allowsFramerPaymentMapping(invoice);
  const productById = new Map(products.map((product) => [String(product.id), product]));
  const productByName = new Map(products.map((product) => [String(product.name || "").trim().toLowerCase(), product]));
  const aliasByName = new Map(aliases.map((alias) => [String(alias.alias_name || "").trim().toLowerCase(), alias]));
  return (Array.isArray(invoice.items) ? invoice.items : []).reduce((total, item) => {
    if (EXTRA_ITEM_NAMES.has(String(item?.name || "").trim())) return total;
    const qty = positiveNumber(item?.qty);
    const name = String(item?.name || "").trim().toLowerCase();
    const alias = aliasByName.get(name);
    // Framer items without a product ID use the same stock mapping as manual payment.
    const framerMapping = allowsFramerMapping && qty > 0 && !item?.product_id
      ? framerStockQuantities(item.name, matchingFramerAliases(item.name, aliases), products)
      : null;
    const resolved = framerMapping
      ? Array.from(framerMapping, ([product_id, qty]) => ({ product_id, qty }))
      : alias
        ? (alias.skip === true ? [] : (Array.isArray(alias.products) ? alias.products : []))
        : [{ product_id: item?.product_id || productByName.get(name)?.id, qty: 1 }];
    return total + resolved.reduce((sum, mapping) => {
      const product = productById.get(String(mapping?.product_id || ""));
      const rate = COMMISSION_RULES[product?.category];
      return sum + (rate ? rate * positiveNumber(mapping?.qty, 1) * qty : 0);
    }, 0);
  }, 0);
}

async function appendCustomerDevices(client, customerId, imeis) {
  if (!customerId || !imeis.length) return { inserted: [], conflicts: [] };
  const lookup = await client.from("customer_devices").select("imei,customer_id").in("imei", imeis);
  throwIfError(lookup.error);
  const existing = new Map((lookup.data ?? []).map((row) => [String(row.imei), row]));
  const conflicts = [];
  const additions = [];
  for (const imei of imeis) {
    const owner = existing.get(imei);
    if (!owner) additions.push(imei);
    else if (String(owner.customer_id) !== String(customerId)) conflicts.push(imei);
  }
  if (!additions.length) return { inserted: [], conflicts };
  const result = await client.from("customer_devices").insert(
    additions.map((imei) => ({ customer_id: customerId, imei, device_type: "adapter_pro" }))
  ).select("*");
  throwIfError(result.error);
  return { inserted: result.data ?? [], conflicts };
}

function customerPayload(values) {
  const name = textOrNull(values?.name);
  if (!name) throw new Error("Customer name is required");
  return {
    name,
    phone: textOrNull(values?.phone),
    email: textOrNull(values?.email),
    car_model: textOrNull(values?.carModel),
    address: textOrNull(values?.address)
  };
}

async function orderSalespeople(client) {
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    const result = await client.from("employees").select("id,name,email")
      .eq("role", "銷售").or("active.is.null,active.eq.true")
      .order("created_at", { ascending: true }).order("id", { ascending: true })
      .range(offset, offset + 999);
    throwIfError(result.error);
    rows.push(...(result.data ?? []));
    if ((result.data ?? []).length < 1000) return rows.map((person) => ({
      id: person.id, name: person.name || person.email || "—"
    }));
  }
}

export async function getLiveOrderWriteOptions(invoiceId = "") {
  const { client } = await writeContext();
  const [salespeople, warehouseResult, invoiceResult] = await Promise.all([
    orderSalespeople(client),
    client.from("warehouses").select("id").order("sort_order", { ascending: true })
      .order("id", { ascending: true }).limit(1),
    invoiceId ? client.from("invoices").select("*").eq("id", invoiceId).maybeSingle()
      : Promise.resolve({ data: null, error: null })
  ]);
  throwIfError(warehouseResult.error);
  throwIfError(invoiceResult.error);
  return {
    invoice: invoiceResult.data ?? null,
    defaultWarehouseId: warehouseResult.data?.[0]?.id ?? null,
    salespeople
  };
}

export async function createLiveOrderCustomer(values) {
  const { client } = await writeContext();
  const imei = String(values?.imei || "").replace(/[\s-]+/g, "");
  if (imei && !validImei(imei)) throw new Error("Customer IMEI must contain 15 digits");
  const result = await client.from("customers").insert(customerPayload(values)).select("*").single();
  throwIfError(result.error);
  let deviceResult = { inserted: [], conflicts: [] };
  let deviceError = null;
  if (imei) {
    try {
      deviceResult = await appendCustomerDevices(client, result.data.id, [imei]);
    } catch (error) {
      deviceError = error;
    }
  }
  await invalidateOrderReads("customers", "customer_devices");
  await invalidateOrderQueriesAfterWrite();
  return { customer: result.data, deviceConflicts: deviceResult.conflicts, deviceError };
}

export async function updateLiveOrderCustomer(customerId, values, { preserveCarModel = false } = {}) {
  const { client } = await writeContext();
  const imei = String(values?.imei || "").replace(/[\s-]+/g, "");
  if (imei && !validImei(imei)) throw new Error("Customer IMEI must contain 15 digits");
  const payload = customerPayload(values);
  // A pre-release cached customer snapshot may only contain the combined make/model
  // display string. Preserve the database model when that untouched fallback is saved.
  if (preserveCarModel) delete payload.car_model;
  const result = await client.from("customers")
    .update(payload)
    .eq("id", customerId)
    .select("*")
    .single();
  throwIfError(result.error);
  let deviceResult = { inserted: [], conflicts: [] };
  let deviceError = null;
  if (imei) {
    try {
      deviceResult = await appendCustomerDevices(client, customerId, [imei]);
    } catch (error) {
      deviceError = error;
    }
  }
  await invalidateOrderReads("customers", "customer_devices");
  await invalidateOrderQueriesAfterWrite();
  return { customer: result.data, deviceConflicts: deviceResult.conflicts, deviceError };
}

function shippingPayload(shipping, canShip) {
  if (!canShip || !shipping) return {};
  if (shipping.mode === "pickup") {
    const now = new Date().toISOString();
    return {
      carrier: "self_pickup",
      tracking_number: null,
      shipping_status: "已簽收",
      shipped_at: now,
      delivered_at: now
    };
  }
  const trackingNumber = textOrNull(shipping.trackingNumber);
  if (!trackingNumber) return {};
  if (!/^[A-Za-z0-9]{6,}$/.test(trackingNumber)) throw new Error("Invalid tracking number");
  return {
    carrier: "SF HK",
    tracking_number: trackingNumber,
    shipping_status: "已發貨",
    shipped_at: new Date().toISOString(),
    delivered_at: null
  };
}

function isPayableProduct(item) {
  return !EXTRA_ITEM_NAMES.has(item.name) && positiveNumber(item.qty) > 0;
}

function allowsFramerPaymentMapping(invoice) {
  return String(invoice.notes || "").includes("__FORMS_BUY__") && invoice.legacy_skip_deduct !== true;
}

function directPaymentTarget(item) {
  if (!item.product_id) {
    throw Object.assign(new Error("Inventory product ID is missing for " + item.name), {
      code: "ORDER_PAYMENT_PRODUCT_REQUIRED",
      itemName: item.name
    });
  }
  return { item, productId: item.product_id, qty: item.qty };
}

function orderPaymentMappingError(item) {
  return Object.assign(new Error("No confirmed inventory mapping for " + item.name), {
    code: "ORDER_PAYMENT_MAPPING_REQUIRED",
    itemName: item.name
  });
}

function normalizeFramerProductName(value) {
  // Use the same product name matching as the forms-buy webhook.
  return String(value || "").toLowerCase().replace(/[\s-]+/g, "");
}

function matchingFramerAliases(name, aliases) {
  const normalized = normalizeFramerProductName(name);
  return aliases.filter((alias) => normalizeFramerProductName(alias.alias_name) === normalized);
}

function aliasStockQuantities(alias) {
  const quantities = new Map();
  if (alias.skip === true) return quantities;
  if (!Array.isArray(alias.products) || !alias.products.length) return null;
  for (const mapping of alias.products) {
    if (!mapping?.product_id) return null;
    const productId = String(mapping.product_id);
    quantities.set(productId, (quantities.get(productId) ?? 0) + positiveNumber(mapping.qty, 1));
  }
  return quantities;
}

function framerStockQuantities(name, matches, products) {
  if (!matches.length) {
    const normalized = normalizeFramerProductName(name);
    const candidates = products.filter((product) =>
      product.category !== "_archived" && normalizeFramerProductName(product.name) === normalized);
    return candidates.length === 1 ? new Map([[String(candidates[0].id), 1]]) : null;
  }

  const confirmed = matches.find((alias) => alias.verified === true);
  if (!confirmed) return null;
  const quantities = aliasStockQuantities(confirmed);
  if (!quantities) return null;
  for (const alias of matches) {
    if (alias === confirmed) continue;
    const other = aliasStockQuantities(alias);
    if (!other || other.size !== quantities.size) return null;
    for (const [productId, qty] of quantities) {
      if (other.get(productId) !== qty) return null;
    }
  }
  return quantities;
}

async function framerPaymentTargets(client, productItems, aliases) {
  const lines = productItems.map((item) => ({
    item,
    matches: item.product_id ? [] : matchingFramerAliases(item.name, aliases)
  }));
  const needsProductNames = lines.some(({ item, matches }) => !item.product_id && !matches.length);
  const products = needsProductNames
    ? await fetchAllTablePages({ client, table: "products", columns: "id,name,category" })
    : [];

  return lines.flatMap(({ item, matches }) => {
    if (item.product_id) return [directPaymentTarget(item)];
    const quantities = framerStockQuantities(item.name, matches, products);
    if (!quantities) throw orderPaymentMappingError(item);
    return Array.from(quantities, ([productId, qty]) => ({ item, productId, qty: item.qty * qty }));
  });
}

async function buildOrderPaymentPlan(client, invoiceItems, invoiceDate, framerAliases = null) {
  const productItems = invoiceItems.filter(isPayableProduct);
  if (!productItems.length) throw new Error("Order requires at least one product");
  const targets = framerAliases
    ? await framerPaymentTargets(client, productItems, framerAliases)
    : productItems.map(directPaymentTarget);
  if (!targets.length) return { products: [], deductions: [] };

  const productIds = [...new Set(targets.map(({ productId }) => productId))];
  const [productsResult, warehousesResult] = await Promise.all([
    client.from("products").select("*").in("id", productIds),
    client.from("warehouses").select("*").order("sort_order", { ascending: true })
  ]);
  throwIfError(productsResult.error);
  throwIfError(warehousesResult.error);
  const products = productsResult.data ?? [];
  const productById = new Map(products.map((product) => [String(product.id), product]));
  const defaultWarehouseId = warehousesResult.data?.[0]?.id ?? null;
  if (!defaultWarehouseId) throw new Error("Order inventory warehouse is unavailable");

  const deductionsByKey = new Map();
  for (const { item, productId, qty } of targets) {
    const product = productById.get(productId);
    if (!item.product_id && (!product || product.category === "_archived")) throw orderPaymentMappingError(item);
    if (!product) throw new Error("One or more selected products no longer exist");
    if (product.is_virtual === true || product.category === "_archived") continue;
    const warehouseId = item.warehouse_id || defaultWarehouseId;
    const warrantyMonths = invoiceWarrantyMonths(invoiceDate, item.warranty_months ?? product.warranty_months);
    if (item.product_id) {
      item.warehouse_id = warehouseId;
      if (item.warranty_months != null || product.warranty_months != null) {
        item.warranty_months = warrantyMonths;
      }
    }
    const key = `${product.id}|${warehouseId}`;
    const row = deductionsByKey.get(key) ?? { product, warehouseId, qty: 0, itemRows: [] };
    row.qty += qty;
    row.itemRows.push({ name: item.name, qty, warrantyMonths });
    deductionsByKey.set(key, row);
  }
  return { products, deductions: [...deductionsByKey.values()] };
}

async function insertUnpaidLiveOrder(context, { customerId, invoicePhone, salespersonId, items, fees, shipping }) {
  const { client, currentUser } = context;
  if (!customerId) throw new Error("Order customer is required");
  const invoiceItems = finalInvoiceItems(items, fees);
  const total = invoiceTotal(invoiceItems);
  if (total <= 0) throw new Error("Order total must be greater than zero");
  const invoiceDate = hongKongDate();
  const paymentPlan = await buildOrderPaymentPlan(client, invoiceItems, invoiceDate);
  const invoice = await insertInvoiceWithRetry(client, (invoiceNumber) => ({
    invoice_number: invoiceNumber,
    customer_id: customerId,
    app_order_phone: normalizeAppOrderPhone(invoicePhone),
    salesperson_id: salespersonId || null,
    date: invoiceDate,
    items: invoiceItems,
    total,
    status: "Unpaid",
    notes: null,
    legacy_skip_deduct: false,
    ...shippingPayload(shipping, currentUser.canShip === true)
  }));
  return { invoice, paymentPlan };
}

async function restoreAfterPaidFailure(client, recovery) {
  const failures = [];
  const attempt = async (operation) => {
    try {
      const result = await operation();
      if (result?.error) throw result.error;
    } catch (error) {
      failures.push(error);
    }
  };
  if (recovery.claimed && recovery.invoiceId) {
    await attempt(() => client.from("stock_deduction_audit").delete().eq("invoice_id", recovery.invoiceId));
    await attempt(() => client.from("inventory_movements").delete().eq("invoice_id", recovery.invoiceId));
  }
  for (const stock of [...recovery.stocks].reverse()) {
    if (stock.existed) {
      await attempt(async () => {
        const result = await client.from("inventory_stock")
          .update({ qty: stock.qty, updated_at: stock.updatedAt })
          .eq("id", stock.id)
          .eq("qty", stock.afterQty)
          .select("id")
          .maybeSingle();
        throwIfError(result.error);
        if (!result.data) throw new Error("Inventory changed before recovery completed");
        return result;
      });
    } else {
      await attempt(async () => {
        const result = await client.from("inventory_stock")
          .delete()
          .eq("product_id", stock.productId)
          .eq("warehouse_id", stock.warehouseId)
          .eq("qty", stock.afterQty)
          .select("id")
          .maybeSingle();
        throwIfError(result.error);
        if (!result.data) throw new Error("Inventory changed before recovery completed");
        return result;
      });
    }
  }
  for (const item of [...recovery.inventory].reverse()) {
    await attempt(() => client.from("inventory").update(item.before).eq("id", item.id));
  }
  if (recovery.deleteInvoiceOnFailure && recovery.invoiceId) {
    await attempt(() => client.from("invoices").delete().eq("id", recovery.invoiceId));
  } else if (recovery.claimed && recovery.invoiceId) {
    await attempt(async () => {
      const result = await client.from("invoices")
        .update({
          status: recovery.invoiceStatus,
          commission_amount: recovery.commissionAmount
        })
        .eq("id", recovery.invoiceId)
        .eq("status", "Paid")
        .select("id")
        .maybeSingle();
      throwIfError(result.error);
      if (!result.data) throw new Error("Order payment status changed before recovery completed");
      return result;
    });
  }
  return failures;
}

async function payLiveOrderRecord(context, invoice, { deleteInvoiceOnFailure = false, paymentPlan = null } = {}) {
  const { client, currentUser } = context;
  if (String(invoice?.status || "").trim().toLowerCase() === "paid") {
    return { invoice, deviceConflicts: [], alreadyPaid: true };
  }
  const recovery = {
    invoiceId: invoice?.id || "",
    invoiceStatus: invoice?.status || "Unpaid",
    commissionAmount: invoice?.commission_amount ?? null,
    deleteInvoiceOnFailure,
    claimed: false,
    stocks: [],
    inventory: []
  };
  try {
    if (!invoice?.id) throw new Error("Order invoice is required");
    const invoiceItems = normalizedItems(invoice.items, { allowZeroQuantity: true });
    if (invoiceTotal(invoiceItems) <= 0 || Number(invoice.total) <= 0) {
      throw new Error("Order total must be greater than zero");
    }
    const needsFramerMapping = !paymentPlan && allowsFramerPaymentMapping(invoice)
      && invoiceItems.some((item) => isPayableProduct(item) && !item.product_id);
    const framerAliases = needsFramerMapping
      ? await fetchAllTable("line_item_aliases", "created_at", true, "id", { refresh: true })
      : null;
    const { products, deductions } = paymentPlan ?? await buildOrderPaymentPlan(client, invoiceItems, invoice.date, framerAliases);
    const aliases = framerAliases ?? await allRows("line_item_aliases", "created_at");
    const commission = commissionAmount({ ...invoice, items: invoiceItems }, products, aliases);
    const claimResult = await client.from("invoices")
      .update({ status: "Paid", commission_amount: commission })
      .eq("id", invoice.id)
      .eq("status", recovery.invoiceStatus)
      .select("*")
      .maybeSingle();
    throwIfError(claimResult.error);
    if (!claimResult.data) {
      throw new Error("Order payment status changed while payment was starting");
    }
    recovery.claimed = true;

    for (const deduction of deductions) {
      const stockResult = await client.from("inventory_stock")
        .select("*")
        .eq("product_id", deduction.product.id)
        .eq("warehouse_id", deduction.warehouseId)
        .maybeSingle();
      throwIfError(stockResult.error);
      const stock = stockResult.data;
      const currentQty = Number(stock?.qty) || 0;
      if (stock) {
        const update = await client.from("inventory_stock")
          .update({ qty: currentQty - deduction.qty, updated_at: new Date().toISOString() })
          .eq("id", stock.id)
          .eq("qty", currentQty)
          .select("id")
          .maybeSingle();
        throwIfError(update.error);
        if (!update.data) throw new Error("Inventory changed while the order was being paid");
        recovery.stocks.push({
          existed: true,
          id: stock.id,
          qty: currentQty,
          afterQty: currentQty - deduction.qty,
          updatedAt: stock.updated_at,
          productId: deduction.product.id,
          warehouseId: deduction.warehouseId
        });
      } else {
        const insert = await client.from("inventory_stock").insert({
          product_id: deduction.product.id,
          warehouse_id: deduction.warehouseId,
          qty: -deduction.qty,
          updated_at: new Date().toISOString()
        });
        throwIfError(insert.error);
        recovery.stocks.push({
          existed: false,
          productId: deduction.product.id,
          warehouseId: deduction.warehouseId,
          afterQty: -deduction.qty
        });
      }
    }

    if (deductions.length) {
      const movementResult = await client.from("inventory_movements").insert(deductions.map((deduction) => ({
        product_id: deduction.product.id,
        warehouse_id: deduction.warehouseId,
        delta: -deduction.qty,
        type: "sale",
        reason: `發票 #${invoice.invoice_number || invoice.id} 標記已付款`,
        invoice_id: invoice.id
      })));
      throwIfError(movementResult.error);

      const auditResult = await client.from("stock_deduction_audit").insert(deductions.flatMap((deduction) =>
        deduction.itemRows.map((item) => ({
          invoice_id: invoice.id,
          item_name: item.name,
          mapped_product_id: deduction.product.id,
          mapped_qty: item.qty,
          warehouse_id: deduction.warehouseId,
          decision: "confirm",
          audited_by: currentUser.employeeId || null
        }))
      ));
      throwIfError(auditResult.error);
    }

    // A delayed payment still uses the issue date. Keep each invoice line's
    // own term when multiple lines draw from the same stock.
    const warrantyProducts = deductions
      .filter(({ product }) => Number(product.warranty_months) > 0)
      .flatMap(({ product, itemRows }) => itemRows
        .filter(item => item.warrantyMonths > 0)
        .map(item => ({ product, ...item })));
    if (warrantyProducts.length) {
      const legacyResult = await client.from("inventory")
        .select("*")
        .in("product_id", warrantyProducts.map((deduction) => deduction.product.id))
        .eq("status", "In Stock");
      throwIfError(legacyResult.error);
      const availableByProduct = new Map();
      for (const row of legacyResult.data ?? []) {
        const list = availableByProduct.get(row.product_id) ?? [];
        list.push(row);
        availableByProduct.set(row.product_id, list);
      }
      for (const deduction of warrantyProducts) {
        const warrantyEnd = addMonthsClamped(invoice.date, deduction.warrantyMonths);
        const rows = (availableByProduct.get(deduction.product.id) ?? []).splice(0, deduction.qty);
        for (const row of rows) {
          recovery.inventory.push({
            id: row.id,
            before: {
              status: row.status,
              customer_id: row.customer_id,
              sold_date: row.sold_date,
              warranty_end: row.warranty_end,
              invoice_id: row.invoice_id
            }
          });
          const legacyUpdate = await client.from("inventory").update({
            status: "Sold",
            customer_id: invoice.customer_id,
            sold_date: hongKongDate(),
            warranty_end: warrantyEnd,
            invoice_id: invoice.id
          }).eq("id", row.id);
          throwIfError(legacyUpdate.error);
        }
      }
    }

    const imeiResult = await appendCustomerDevices(client, invoice.customer_id, itemImeis(invoiceItems));
    await invalidateOrderReads(
      "invoices",
      "inventory_stock",
      "inventory_movements",
      "stock_deduction_audit",
      "inventory",
      "customer_devices"
    );
    await invalidateOrderQueriesAfterWrite(claimResult.data);
    return {
      invoice: claimResult.data,
      deviceConflicts: imeiResult.conflicts,
      alreadyPaid: false,
      inventoryDeducted: deductions.length > 0
    };
  } catch (error) {
    const recoveryFailures = await restoreAfterPaidFailure(client, recovery);
    await invalidateOrderReads(
      "invoices",
      "inventory_stock",
      "inventory_movements",
      "stock_deduction_audit",
      "inventory",
      "customer_devices"
    );
    await invalidateOrderQueriesAfterWrite();
    if (recoveryFailures.length) {
      console.error("[orders] paid-order recovery failed", recoveryFailures);
      const recoveryError = new Error("Order payment failed and automatic recovery was incomplete");
      recoveryError.cause = error;
      throw recoveryError;
    }
    throw error;
  }
}

export async function createLiveOrder({ customerId, invoicePhone, salespersonId, items, fees, shipping, paymentStatus = "Paid" }) {
  const normalizedStatus = String(paymentStatus || "Paid").trim().toLowerCase();
  if (!new Set(["paid", "unpaid"]).has(normalizedStatus)) throw new Error("Unsupported order payment status");
  const context = await writeContext();
  const { invoice, paymentPlan } = await insertUnpaidLiveOrder(context, {
    customerId,
    invoicePhone,
    salespersonId,
    items,
    fees,
    shipping
  });
  if (normalizedStatus === "unpaid") {
    await invalidateOrderReads("invoices");
    await invalidateOrderQueriesAfterWrite(invoice);
    return { invoice, deviceConflicts: [], alreadyPaid: false };
  }
  return payLiveOrderRecord(context, invoice, { deleteInvoiceOnFailure: true, paymentPlan });
}

export async function createAndPayLiveOrder(values) {
  return createLiveOrder({ ...values, paymentStatus: "Paid" });
}

export async function markLiveOrderPaid(invoiceId) {
  const context = await writeContext();
  const invoiceResult = await context.client.from("invoices").select("*").eq("id", invoiceId).single();
  throwIfError(invoiceResult.error);
  return payLiveOrderRecord(context, invoiceResult.data);
}

export async function updateLiveOrder(invoiceId, { items, fees, salespersonId, totalOverride }) {
  const { client } = await writeContext();
  const invoiceResult = await client.from("invoices").select("*").eq("id", invoiceId).single();
  throwIfError(invoiceResult.error);
  const invoice = invoiceResult.data;
  // Imported form orders can contain unselected, zero-quantity product lines.
  // Editing one line must not reject or change the other imported quantities.
  const invoiceItems = finalInvoiceItems(items, fees, { allowZeroQuantity: true });
  if (!invoiceItems.some((item) => !EXTRA_ITEM_NAMES.has(item.name) && item.qty > 0)) {
    throw new Error("Order requires at least one product");
  }
  const updates = {
    items: invoiceItems,
    total: Number.isFinite(Number(totalOverride)) ? Number(totalOverride) : invoiceTotal(invoiceItems),
    salesperson_id: salespersonId || null
  };
  if (updates.total <= 0) throw new Error("Order total must be greater than zero");
  if (String(invoice.status || "").trim().toLowerCase() === "paid") {
    const [products, aliases] = await Promise.all([
      allRows("products", "name"),
      allRows("line_item_aliases", "created_at")
    ]);
    updates.commission_amount = commissionAmount({ ...invoice, ...updates }, products, aliases);
  }
  const result = await client.from("invoices").update(updates).eq("id", invoiceId).select("*").single();
  throwIfError(result.error);
  let imeiResult = { conflicts: [] };
  let deviceError = null;
  try {
    imeiResult = await appendCustomerDevices(client, invoice.customer_id, itemImeis(invoiceItems));
  } catch (error) {
    deviceError = error;
  }
  await invalidateOrderReads("invoices", "customer_devices");
  await invalidateOrderQueriesAfterWrite(result.data);
  return { invoice: result.data, deviceConflicts: imeiResult.conflicts, deviceError };
}

export async function updateLiveOrderShipping(invoiceId, { mode, trackingNumber }) {
  const { client } = await writeContext({ requireShip: true });
  const updates = shippingPayload({ mode, trackingNumber }, true);
  if (!Object.keys(updates).length) throw new Error("Tracking number is required");
  const result = await client.from("invoices").update(updates).eq("id", invoiceId).select("*").single();
  throwIfError(result.error);
  await invalidateOrderReads("invoices");
  await invalidateOrderQueriesAfterWrite(result.data);
  return result.data;
}

export async function deleteLiveOrder(invoiceId) {
  const { client } = await writeContext();
  const result = await client.rpc("bizflow_delete_order", { p_invoice_id: invoiceId });
  if (result.error?.code !== "P0002") throwIfError(result.error);
  await invalidateOrderReads("invoices", "inventory_stock", "inventory_movements", "inventory", "shipment_events", "stock_deduction_audit", "warranty_renewals", "customers");
  await invalidateOrderQueriesAfterWrite(null, { deletedInvoiceId: invoiceId });
  throwIfError(result.error);
}
