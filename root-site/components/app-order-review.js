const copy = {
  zh: {
    phone: "App 訂單的發票電話", note: "請對照原始發票確認此電話。App 會用它配對已付款的訂單。",
    save: "儲存發票電話", reports: "App 訂單歸屬反饋", review: "標記已核實", reviewed: "歸屬反饋已核實",
    saved: "已儲存", invalid: "請輸入有效的發票電話", failed: "儲存失敗，請重試",
  },
  en: {
    phone: "Invoice phone used in the app", note: "Verify the number on the original invoice. The app uses it to match paid orders.",
    save: "Save invoice phone", reports: "Reported app orders", review: "Mark as reviewed", reviewed: "Order report reviewed",
    saved: "Saved", invalid: "Enter a valid invoice phone number", failed: "Could not save. Try again.",
  },
  fr: {
    phone: "Téléphone de la facture utilisé dans l’application",
    note: "Vérifiez le numéro sur la facture d’origine. L’application l’utilise pour retrouver les commandes payées.",
    save: "Enregistrer le téléphone", reports: "Commandes signalées dans l’application",
    review: "Marquer comme vérifiée", reviewed: "Signalement vérifié",
    saved: "Enregistré", invalid: "Saisissez un numéro de téléphone valide", failed: "Échec de l’enregistrement. Réessayez.",
  },
};

export function appOrderText(lang, key) {
  return copy[lang]?.[key] ?? copy.zh[key];
}

export function renderAppOrderReview(review, { escapeHtml: e, lang }) {
  if (!review) return "";
  const t = (key) => e(appOrderText(lang, key));
  return `<section class="orders-detail-card">
    <form data-app-order-review>
      <label class="orders-field">${t("phone")}
        <input type="tel" name="appOrderPhone" value="${e(review.phone)}">
      </label>
      <p>${t("note")}</p>
      <div class="orders-card-actions">
        <button name="appOrderAction" value="save" type="submit" class="orders-secondary">${t("save")}</button>
        ${review.report?.reviewed_at ? `<span>${t("reviewed")}</span>` :
          review.report?.disputed_at ? `<button name="appOrderAction" value="review" type="submit" class="orders-secondary">${t("review")}</button>` : ""}
      </div>
      <output data-app-order-status aria-live="polite"></output>
    </form>
  </section>`;
}

export function renderAppOrderReports(reports, { escapeHtml: e, lang }) {
  if (!reports.length) return "";
  const links = reports.map((item) =>
    `<a class="orders-chip orders-chip--yellow" href="./orders-detail.html?id=${encodeURIComponent(item.invoice_id)}">#${e(item.invoices?.invoice_number || item.invoice_id)}</a>`
  );
  return `<section class="orders-detail-card">
    <strong>${e(appOrderText(lang, "reports"))}</strong>
    <div class="orders-card-actions">${links.join("")}</div>
  </section>`;
}
