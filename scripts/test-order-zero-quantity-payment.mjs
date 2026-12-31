import assert from 'node:assert/strict';
import { addMonthsClamped, invoiceWarrantyMonths } from '../supabase/functions/_shared/invoice-document/warranty.js';
import { instrumentModule, pageBindings, pageScope } from './test-support/bounded-page-runtime.mjs';

const copy = value => JSON.parse(JSON.stringify(value));
const zeroImei = '111111111111111', selectedImei = '222222222222222';
let count = 0;
async function check(label, run) { await run(); console.log(`ok ${++count} - ${label}`); }

// Keep the actual update/payment/stock logic; replace only Supabase IO with local rows.
function harness(items, {
  invoice = {},
  products = [{ id: 'charger', name: 'Selected charger', warranty_months: 0 }],
  stock = [{ id: 'stock', product_id: 'charger', warehouse_id: 'warehouse', qty: 10 }],
  aliases = [],
  failAuditOnce = false
} = {}) {
  const tables = {
    invoices: [{ id: 'order', status: 'Unpaid', total: 900, customer_id: 'customer', items, ...invoice }],
    products,
    warehouses: [{ id: 'warehouse', sort_order: 0 }],
    inventory_stock: stock,
    inventory_movements: [], stock_deduction_audit: [], inventory: [], customer_devices: [], line_item_aliases: aliases
  };
  const calls = [], invalidated = [];
  const client = { from(table) {
    assert.ok(table in tables, `unexpected table: ${table}`);
    const filters = [];
    let operation = 'select', payload;
    const run = single => {
      calls.push({ table, operation, payload: copy(payload ?? null) });
      if (failAuditOnce && table === 'stock_deduction_audit' && operation === 'insert') {
        failAuditOnce = false;
        return { data: null, error: new Error('Could not record the stock audit') };
      }
      let rows = tables[table].filter(row => filters.every(matches => matches(row)));
      if (operation === 'update') rows.forEach(row => Object.assign(row, copy(payload)));
      if (operation === 'delete') tables[table] = tables[table].filter(row => !rows.includes(row));
      if (operation === 'insert') {
        rows = copy(Array.isArray(payload) ? payload : [payload]);
        tables[table].push(...rows);
      }
      return { data: copy(single ? rows[0] ?? null : rows), error: null };
    };
    return {
      select() { return this; }, order() { return this; },
      eq(key, value) { filters.push(row => row[key] === value); return this; },
      in(key, values) { filters.push(row => values.includes(row[key])); return this; },
      update(value) { operation = 'update'; payload = value; return this; },
      insert(value) { operation = 'insert'; payload = value; return this; },
      delete() { operation = 'delete'; return this; },
      async single() { return run(true); }, async maybeSingle() { return run(true); },
      then(resolve, reject) { return Promise.resolve().then(() => run(false)).then(resolve, reject); }
    };
  } };
  const writes = instrumentModule(new URL('../root-site/data/live-orders-writes.js', import.meta.url), {
    addMonthsClamped, invoiceWarrantyMonths,
    getSupabaseClient: async () => client, getSession: async () => ({ user: { id: 'staff' } }),
    getCurrentUser: async () => ({ bizflowMainAccess: true, employeeId: 'employee' }),
    allRows: async table => copy(tables[table]),
    fetchAllTablePages: async ({ client: lookupClient, table, columns }) => {
      assert.equal(lookupClient, client);
      assert.equal(table, 'products');
      assert.equal(columns, 'id,name,category');
      return copy(tables.products.map(({ id, name, category }) => ({ id, name, category })));
    },
    fetchAllTable: async (table, _order, _asc, _secondary, { refresh }) => {
      assert.equal(table, 'line_item_aliases');
      assert.equal(refresh, true);
      calls.push({ table, operation: 'select', fresh: true });
      return copy(tables[table]);
    },
    invalidateLiveTables: async (...names) => invalidated.push(names),
    invalidateOrderQueriesAfterWrite: async () => invalidated.push(['order-queries'])
  }, '({updateLiveOrder, markLiveOrderPaid, buildOrderPaymentPlan})');
  return { writes, tables, calls, invalidated, client };
}
const remaining = [
  { id: 'zero-unmapped', name: 'Unselected option', qty: 0, price: 900, imei_code: zeroImei },
  { id: 'zero-mapped', name: 'Unselected archived option', qty: 0, price: 500, product_id: 'missing-product', warehouse_id: 'missing-warehouse', imei_code: zeroImei },
  { id: 'selected', name: 'Selected charger', qty: 2, price: 500, product_id: 'charger', warehouse_id: 'warehouse', imei_code: selectedImei }
];

await check('save after deleting one line then pay with other zero-quantity options retained', async () => {
  const { writes, tables, calls, invalidated } = harness([...remaining, { id: 'removed', name: 'Removed product', qty: 1, price: 99 }]);
  await writes.updateLiveOrder('order', { items: remaining, fees: { discount: 100 } });
  assert.equal(tables.invoices[0].total, 900);
  assert.ok(!tables.invoices[0].items.some(item => item.id === 'removed'));
  assert.deepEqual(tables.customer_devices.map(row => row.imei), [selectedImei]);
  const result = await writes.markLiveOrderPaid('order');
  assert.equal(result.invoice.status, 'Paid');
  assert.equal(result.alreadyPaid, false);
  assert.deepEqual(tables.invoices[0].items.slice(0, 2).map(item => item.qty), [0, 0]);
  assert.equal(tables.inventory_stock.length, 1);
  assert.equal(tables.inventory_stock[0].qty, 8);
  assert.deepEqual(tables.inventory_movements.map(row => [row.product_id, row.delta]), [['charger', -2]]);
  assert.deepEqual(tables.stock_deduction_audit.map(row => [row.item_name, row.mapped_qty]), [['Selected charger', 2]]);
  assert.deepEqual(tables.customer_devices.map(row => row.imei), [selectedImei]);
  assert.ok(!calls.some(call => call.table === 'inventory'));
  assert.ok(invalidated.some(names => names.includes('inventory_stock')));
  const repeat = await writes.markLiveOrderPaid('order');
  assert.equal(repeat.alreadyPaid, true);
  assert.equal(tables.inventory_stock[0].qty, 8);
  assert.equal(tables.inventory_movements.length, 1);
});
await check('paying imported zero-quantity options directly also binds only the selected IMEI', async () => {
  const { writes, tables } = harness(remaining);
  await writes.markLiveOrderPaid('order');
  assert.equal(tables.invoices[0].status, 'Paid');
  assert.equal(tables.inventory_stock[0].qty, 8);
  assert.deepEqual(tables.customer_devices.map(row => row.imei), [selectedImei]);
});
await check('all zero products plus positive fees cannot be saved or marked paid', async () => {
  const items = remaining.slice(0, 2);
  const { writes, tables, calls } = harness([...items, { id: 'fee', name: '運費', qty: 1, price: 100 }]);
  await assert.rejects(writes.updateLiveOrder('order', { items, fees: { shipping: 100 } }), /at least one product/);
  await assert.rejects(writes.markLiveOrderPaid('order'), /at least one product/);
  assert.equal(tables.invoices[0].status, 'Unpaid');
  assert.equal(tables.inventory_stock[0].qty, 10);
  assert.equal(calls.filter(call => call.operation !== 'select').length, 0);
});
await check('negative or missing quantities still fail before payment writes', async () => {
  for (const qty of [-1, undefined, 'invalid']) {
    const { writes, tables, calls } = harness([{ ...remaining[2], qty }]);
    await assert.rejects(writes.markLiveOrderPaid('order'), /valid quantity/);
    assert.equal(tables.invoices[0].status, 'Unpaid');
    assert.equal(calls.filter(call => call.operation !== 'select').length, 0);
  }
});

const formInvoice = { notes: '__FORMS_BUY__ Framer 表單意向', total: 3288 };
const formItem = { name: 'DC Adaptor', qty: 1, price: 3288, warranty_months: 24 };
const adaptor = { id: 'adaptor', name: 'GBT→CCS2 Adaptor', category: '轉插', warranty_months: 24 };
const alias = { alias_name: 'DC Adaptor', verified: true, products: [{ product_id: adaptor.id, qty: 1 }] };
const adaptorStock = { id: 'adaptor-stock', product_id: adaptor.id, warehouse_id: 'warehouse', qty: 10 };

await check('invoice snapshots and legacy inventory respect the original issue date at delayed payment', async () => {
  for (const [date, months, end] of [
    ['2026-11-18', 24, '2028-11-18'], ['2026-11-19', 12, '2027-11-19'],
    ['2028-02-29', 12, '2029-02-28'], [null, 24, null]
  ]) {
    const line = { ...formItem, product_id: adaptor.id };
    const { writes, tables, client } = harness([line], {
      invoice: { date, total: 3288 }, stock: [{ ...adaptorStock }], products: [adaptor]
    });
    const draft = { ...line };
    delete draft.warranty_months;
    await writes.buildOrderPaymentPlan(client, [draft], date);
    assert.equal(draft.warranty_months, months);
    tables.inventory.push({ id: 'serial', product_id: adaptor.id, status: 'In Stock' });
    await writes.markLiveOrderPaid('order');
    assert.equal(tables.inventory[0].warranty_end, end);
    assert.equal(tables.invoices[0].items[0].warranty_months, 24);
  }
});

await check('a zero-warranty sale deducts stock without assigning any legacy warranty serial', async () => {
  const line = { ...formItem, product_id: adaptor.id, warranty_months: 0 };
  const { writes, tables, calls } = harness([line], {
    invoice: { date: '2026-11-19' }, stock: [{ ...adaptorStock }], products: [adaptor]
  });
  tables.inventory.push({ id: 'serial', product_id: adaptor.id, status: 'In Stock' });
  await writes.markLiveOrderPaid('order');
  assert.equal(tables.inventory_stock[0].qty, 9);
  assert.equal(tables.inventory_movements[0].delta, -1);
  assert.equal(tables.inventory[0].status, 'In Stock');
  assert.ok(!calls.some(call => call.table === 'inventory'));
});

await check('only covered units consume serials when a single product has mixed warranty terms', async () => {
  const line = { ...formItem, product_id: adaptor.id };
  const { writes, tables } = harness([{ ...line, warranty_months: 0 }, { ...line, qty: 2 }], {
    invoice: { date: '2026-11-19' }, stock: [{ ...adaptorStock }], products: [adaptor]
  });
  for (const id of ['first', 'second', 'third']) {
    tables.inventory.push({ id, product_id: adaptor.id, status: 'In Stock' });
  }
  await writes.markLiveOrderPaid('order');
  assert.equal(tables.inventory_stock[0].qty, 7);
  assert.deepEqual(tables.inventory_movements.map(row => row.delta), [-3]);
  assert.deepEqual(tables.stock_deduction_audit.map(row => row.mapped_qty), [1, 2]);
  assert.deepEqual(tables.inventory.map(row => [row.status, row.warranty_end]), [
    ['Sold', '2027-11-19'], ['Sold', '2027-11-19'], ['In Stock', undefined]
  ]);
});

await check('pay a Framer order with a verified alias and no stored product ID', async () => {
  const { writes, tables, calls } = harness([formItem], {
    invoice: formInvoice, stock: [{ ...adaptorStock }],
    products: [adaptor, { id: 'old-adaptor', name: 'DC Adaptor', category: '_archived' }],
    aliases: [alias]
  });
  const result = await writes.markLiveOrderPaid('order');
  assert.equal(result.invoice.status, 'Paid');
  assert.equal(result.invoice.total, 3288);
  assert.deepEqual(result.invoice.items, [formItem]);
  assert.equal(result.inventoryDeducted, true);
  assert.deepEqual(tables.inventory_movements.map(row => [row.product_id, row.delta]), [[adaptor.id, -1]]);
  assert.deepEqual(tables.stock_deduction_audit.map(row => [row.item_name, row.mapped_product_id, row.mapped_qty]),
    [['DC Adaptor', adaptor.id, 1]]);
  assert.equal(tables.inventory_stock[0].qty, 9);
  assert.ok(calls.some(call => call.table === 'line_item_aliases' && call.fresh));
  assert.equal((await writes.markLiveOrderPaid('order')).alreadyPaid, true);
  assert.equal(tables.inventory_stock[0].qty, 9);
  assert.equal(tables.inventory_movements.length, 1);
});

await check('equivalent Pro aliases resolve once regardless of case or numeric representation', async () => {
  const pro = { id: 'pro', name: 'GBT→CCS2 Adaptor Pro', category: '轉插' };
  const { writes, tables } = harness([{ ...formItem, name: 'DC Adaptor Pro' }], {
    invoice: formInvoice,
    stock: [{ ...adaptorStock, product_id: pro.id }],
    products: [pro],
    aliases: [
      { alias_name: 'DC Adaptor Pro', verified: true, products: [{ product_id: pro.id, qty: 1 }] },
      { alias_name: 'DC Adaptor PRO', verified: true, products: [{ product_id: pro.id, qty: '1' }] }
    ]
  });
  assert.equal((await writes.markLiveOrderPaid('order')).invoice.status, 'Paid');
  assert.deepEqual(tables.inventory_movements.map(row => [row.product_id, row.delta]), [[pro.id, -1]]);
  assert.deepEqual(tables.stock_deduction_audit.map(row => row.mapped_qty), [1]);
  assert.equal(tables.inventory_stock[0].qty, 9);
});

await check('Framer aliases ignore internal spaces and hyphens for stock and commission', async () => {
  const item = { ...formItem, name: 'DC- Adap tor' };
  const { writes, tables } = harness([item], {
    invoice: { ...formInvoice, date: '2026-12-09', salesperson_id: 'staff' },
    products: [adaptor],
    stock: [{ ...adaptorStock }],
    aliases: [alias]
  });
  const result = await writes.markLiveOrderPaid('order');
  assert.equal(result.invoice.status, 'Paid');
  assert.equal(result.invoice.commission_amount, 600);
  assert.deepEqual(result.invoice.items, [item]);
  assert.deepEqual(tables.inventory_movements.map(row => [row.product_id, row.delta]), [[adaptor.id, -1]]);
  const saved = await writes.updateLiveOrder('order', { items: [item], salespersonId: 'staff' });
  assert.equal(saved.invoice.commission_amount, 600);
});

await check('use confirmed bundle quantities and retain explicit product IDs', async () => {
  const caseProduct = { id: 'case', name: 'Carrying case' };
  const stock = [
    { ...adaptorStock, qty: 12 },
    { id: 'case-stock', product_id: caseProduct.id, warehouse_id: 'warehouse', qty: 12 }
  ];
  const { writes, tables } = harness([
    { name: 'Bundle', qty: 2, price: 1644 },
    { ...formItem, product_id: caseProduct.id, price: 0 },
    { name: 'Final balance', qty: 1, price: 100 }
  ], {
    invoice: formInvoice, products: [adaptor, caseProduct], stock,
    aliases: [
      alias,
      { alias_name: 'Bundle', verified: true, products: [
        { product_id: adaptor.id, qty: 2 }, { product_id: caseProduct.id, qty: 1 }
      ] },
      { alias_name: 'BUN-DLE', verified: true, products: [
        { product_id: caseProduct.id, qty: 1 }, { product_id: adaptor.id, qty: 2 }
      ] },
      { alias_name: 'Final balance', verified: true, skip: true, products: [] }
    ]
  });
  assert.equal((await writes.markLiveOrderPaid('order')).inventoryDeducted, true);
  assert.deepEqual(tables.inventory_movements.map(row => [row.product_id, row.delta]),
    [[adaptor.id, -4], [caseProduct.id, -3]]);
  assert.deepEqual(tables.inventory_stock.map(row => row.qty), [8, 9]);
});

await check('a uniquely matching active product can resolve a spaced or hyphenated Framer line without an alias', async () => {
  const { writes, tables } = harness([{ ...formItem, name: 'GBT→CCS2-Adap tor' }], {
    invoice: formInvoice, stock: [{ ...adaptorStock }],
    products: [adaptor, { ...adaptor, id: 'old-adaptor', category: '_archived' }]
  });
  await writes.markLiveOrderPaid('order');
  assert.deepEqual(tables.inventory_movements.map(row => [row.product_id, row.delta]), [[adaptor.id, -1]]);
});

await check('a verified no-deduction alias records payment without an inventory movement', async () => {
  const { writes, tables } = harness([formItem], {
    invoice: formInvoice,
    aliases: [{ ...alias, skip: true, products: [] }]
  });
  const result = await writes.markLiveOrderPaid('order');
  assert.equal(result.invoice.status, 'Paid');
  assert.equal(result.inventoryDeducted, false);
  assert.equal(tables.stock_deduction_audit.length, 0);
  assert.equal(tables.inventory_movements.length, 0);
});

await check('missing, ambiguous or invalid Framer mappings fail before writing payment or inventory', async () => {
  const exact = { ...adaptor, name: formItem.name };
  const secondProduct = { id: 'second-adaptor', name: 'Other adaptor' };
  const alternate = { ...alias, alias_name: 'DC-ADAPTOR' };
  for (const [aliases, products] of [
    [[], []],
    [[], [exact, { ...exact, id: 'duplicate', name: 'DC-Adaptor' }]],
    [[{ ...alias, verified: false }], [exact]],
    [[alias, { ...alternate, products: [{ product_id: adaptor.id, qty: 2 }] }], [adaptor]],
    [[alias, { ...alternate, products: [{ product_id: secondProduct.id, qty: 1 }] }], [adaptor, secondProduct]],
    [[alias, { ...alternate, skip: true, products: [] }], [adaptor]],
    [[alias], []],
    [[alias], [{ ...adaptor, category: '_archived' }]]
  ]) {
    const { writes, tables, calls } = harness([formItem], { invoice: formInvoice, aliases, products });
    await assert.rejects(writes.markLiveOrderPaid('order'), {
      code: 'ORDER_PAYMENT_MAPPING_REQUIRED', itemName: 'DC Adaptor'
    });
    assert.equal(tables.invoices[0].status, 'Unpaid');
    assert.equal(calls.filter(call => call.operation !== 'select').length, 0);
  }
});

await check('marking a non-Framer order paid names the line missing an inventory product ID', async () => {
  const item = { ...formItem, name: '門市快充轉插' };
  const { writes, tables, calls } = harness([item], { invoice: { total: item.price }, aliases: [alias] });
  const detail = {
    order: { id: 'order', status: 'in-progress', channel: 'Manual' },
    detail: {
      fees: {}, timeline: [], shippingStatus: 'unshipped', paymentTotal: item.price,
      items: [{ id: 'manual-line', name: item.name, quantity: item.qty, price: item.price }]
    }
  };
  const errors = [];
  const page = instrumentModule(new URL('../root-site/bizflow/orders-detail.js', import.meta.url), {
    ...pageBindings,
    console: { error: (_message, error) => errors.push(error) },
    getCurrentUser: async () => ({ bizflowMainAccess: true, hasPermission: () => true }),
    getOrderDetailData: async () => copy(detail),
    getOrderProductPickerData: async () => ({ productGroups: [] }),
    getLiveOrderWriteOptions: async () => ({ invoice: tables.invoices[0], salespeople: [] }),
    confirmInPage: async () => true,
    markLiveOrderPaid: writes.markLiveOrderPaid
  }, '({mountPage,onOrderDetailClick})');
  const click = selector => ({ target: { closest: matching => matching === selector ? {} : null } });
  const scope = pageScope();
  const mounted = await page.mountPage({ scope, signal: scope.signal });
  const helpers = { lang: 'zh', escapeHtml: value => String(value ?? ''), icon: () => '' };
  await page.onOrderDetailClick(click('[data-order-edit-open]'));
  assert.match(mounted.page.render(helpers), /data-order-mark-paid/);
  await page.onOrderDetailClick(click('[data-order-mark-paid]'));
  const rendered = mounted.page.render(helpers);
  assert.match(rendered, /「門市快充轉插」缺少庫存商品編號/);
  assert.match(rendered, /請在訂單內重新選擇該商品並儲存/);
  assert.doesNotMatch(rendered, /data-print-open="receipt"/);
  assert.equal(errors[0]?.code, 'ORDER_PAYMENT_PRODUCT_REQUIRED');
  assert.equal(tables.invoices[0].status, 'Unpaid');
  assert.equal(calls.filter(call => call.operation !== 'select').length, 0);
  mounted.dispose();
});

await check('an inventory audit failure restores Framer payment and stock before retry', async () => {
  const { writes, tables } = harness([formItem], {
    invoice: formInvoice, stock: [{ ...adaptorStock }], products: [adaptor], aliases: [alias], failAuditOnce: true
  });
  await assert.rejects(writes.markLiveOrderPaid('order'), /Could not record the stock audit/);
  assert.equal(tables.invoices[0].status, 'Unpaid');
  assert.equal(tables.inventory_stock[0].qty, 10);
  assert.equal(tables.inventory_movements.length, 0);
  assert.equal(tables.stock_deduction_audit.length, 0);
  assert.equal((await writes.markLiveOrderPaid('order')).invoice.status, 'Paid');
  assert.equal(tables.inventory_stock[0].qty, 9);
  assert.equal(tables.inventory_movements.length, 1);
});
console.log(`ORDER_ZERO_QUANTITY_PAYMENT=${count}/${count}`);
