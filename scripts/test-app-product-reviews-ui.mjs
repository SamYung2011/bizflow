import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "vite";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const server = await createServer({
  configFile: false, envFile: false, envDir: false, esbuild: { jsx: "automatic" },
  server: { host: "127.0.0.1", port: 0 },
  define: {
    "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("http://127.0.0.1:1"),
    "import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify("fixture"),
  },
  plugins: [{ name: "test-page", configureServer(server) {
    server.middlewares.use("/registration-check", (req, res) => {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end('<meta charset="utf-8"><div id="root"></div><script type="module" src="/scripts/fixtures/product-review-ui.jsx"></script>');
    });
  } }],
});
await server.listen();
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const app of ["root", "src"]) {
    const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
    page.on("pageerror", error => console.error(error.message));
    const url = server.resolvedUrls.local[0] + "registration-check?app=" + app;
    await page.goto(url + "&empty=1");
    await page.waitForFunction(() => window.reads === 1);
    await page.getByRole("heading", { name: "App 產品登記待核實 (0)" }).waitFor();
    await page.getByText("暫無待核實的登記").waitFor();
    await page.evaluate(() => window.addRegistration());
    await page.getByRole("button", { name: "重新整理" }).click();
    await page.getByRole("heading", { name: "App 產品登記待核實 (1)" }).waitFor();
    await page.getByText("DC Adaptor Pro").waitFor();
    assert.equal(await page.evaluate(() => window.reads), 2);
    await page.goto(url + "&error=1");
    await page.getByRole("alert").filter({ hasText: "無法載入登記" }).waitFor();
    assert.equal(await page.getByText("暫無待核實的登記").count(), 0);
    await page.evaluate(() => { window.failRead = false; });
    await page.getByRole("button", { name: "重新整理" }).click();
    await page.getByText("DC Adaptor Pro").waitFor();
    assert.equal(await page.evaluate(() => window.saved), undefined);
    await page.goto(url);
    await page.getByText("DC Adaptor Pro").waitFor();
    assert.equal(await page.getByText("+85260000001", { exact: false }).count(), 1);
    await page.getByText("2026-04-09", { exact: false }).waitFor();
    await page.getByText("2028-04-09", { exact: false }).waitFor();
    assert.equal(await page.locator('input[type=date]').count(), 0);
    if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, "after-bizflow-" + app + ".png") });
    const newTab = page.waitForEvent("popup");
    await page.getByRole("button", { name: "查看收據" }).click();
    const receipt = await newTab;
    await receipt.waitForURL("about:blank#q1-receipt");
    assert.equal(await receipt.evaluate(() => window.opener), null);
    assert.deepEqual(await page.evaluate(() => window.signed),
      { bucket: "app-product-proofs", path: "test-owner/receipt.pdf", seconds: 300 });
    await receipt.close();
    await page.getByRole("button", { name: "確認", exact: true }).click();
    await page.getByRole("heading", { name: "App 產品登記待核實 (0)" }).waitFor();
    await page.getByText("暫無待核實的登記").waitFor();
    assert.equal(await page.locator("fieldset").count(), 0);
    const saved = await page.evaluate(() => ({ values: window.saved, filters: window.filters }));
    assert.equal(saved.values.status, "confirmed"); assert.equal(saved.values.purchase_date, null);
    assert.equal(saved.values.warranty_ends_on, undefined);
    assert.equal(saved.values.reviewed_by, "staff-1"); assert.ok(Date.parse(saved.values.reviewed_at));
    assert.deepEqual(saved.filters, { id: "reg-1", source: "manual", status: "pending" });
    await page.goto(url);
    await page.getByRole("button", { name: "不通過" }).click();
    await page.getByRole("heading", { name: "App 產品登記待核實 (0)" }).waitFor();
    await page.getByText("暫無待核實的登記").waitFor();
    assert.equal(await page.locator("fieldset").count(), 0);
    const rejected = await page.evaluate(() => window.saved);
    assert.equal(rejected.status, "rejected");
    assert.equal(rejected.purchase_date, null);
    for (const mode of ["blocked", "unpaid"]) {
      await page.goto(url + "&mode=" + mode);
      await page.getByText("DC Adaptor Pro").waitFor();
      if (mode === "unpaid") await page.getByText("系統查詢此訂單未付款", { exact: false }).waitFor();
      assert.equal(await page.getByRole("button", { name: "確認", exact: true }).count(), 0);
      assert.equal(await page.locator("input[type=date]").count(), 0);
    }
    await page.goto(url + "&mode=receipt");
    await page.getByRole("button", { name: "確認", exact: true }).click();
    assert.equal(await page.evaluate(() => window.saved), undefined);
    await page.getByLabel("憑證上的購買日期").fill("2024-02-29");
    await page.getByRole("button", { name: "確認", exact: true }).click();
    await page.getByText("暫無待核實的登記").waitFor();
    assert.equal(await page.evaluate(() => window.saved.purchase_date), "2024-02-29");
    if (app === "root") {
      for (const [lang, refresh] of [["en", "Refresh"], ["fr", "Actualiser"]]) {
        await page.goto(url + "&lang=" + lang);
        await page.getByText("DC Adaptor Pro").waitFor();
        await page.getByRole("button", { name: refresh }).waitFor();
        assert.ok(await page.locator("section").evaluate(el => el.scrollWidth <= el.clientWidth));
      }
    }
    console.log(app + " passed"); await page.close();
  }
} finally { await browser.close(); await server.close(); }
