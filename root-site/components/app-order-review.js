const copy = {
  zh: {
    title: "App 產品登記待核實",
    refresh: "重新整理", loading: "正在讀取…", empty: "暫無待核實的登記", loadFailed: "無法載入登記，請重新整理。",
    guidance: "確認會登記產品和保養。App 會按客戶手機號碼查單，共用號碼須由客戶輸入發票編號核實。",
    product: "產品",
    channel: "購買渠道",
    online: "網店",
    dealer: "經銷商",
    event: "展覽／活動",
    other: "其他",
    date: "購買日期",
    unknown: "不記得",
    order: "訂單號碼",
    purchasePhone: "購買電話",
    accountPhone: "App 帳戶號碼",
    submitted: "提交時間",
    invoiceDate: "發票日期", receiptDate: "憑證上的購買日期", auto: "按憑證日期自動計算",
    unpaid: "系統查詢此訂單未付款", blocked: "請核對原發票、產品及保養資料後再處理。",
    expiry: "保養到期日",
    proof: "查看收據",
    confirm: "確認",
    reject: "不通過",

    phone: "App 訂單的發票電話", note: "App 預設按客戶手機號碼查單，無需逐單填寫。只有原發票電話不同時才需要指定。清除已指定的電話並儲存會停用此單的 App 查詢。",
    save: "儲存發票電話", reports: "App 訂單歸屬反饋", review: "標記已核實", reviewed: "歸屬反饋已核實",
    saved: "已儲存", invalid: "請輸入有效的發票電話", failed: "儲存失敗，請重試",
  },
  en: {
    title: "App product registrations to review",
    refresh: "Refresh", loading: "Loading…", empty: "No registrations to review", loadFailed: "Couldn’t load registrations. Please refresh.",
    guidance: "Confirmation registers the product and warranty. The app uses the customer’s phone for lookup. A shared number requires the invoice number.",
    product: "Product",
    channel: "Purchase channel",
    online: "Online store",
    dealer: "Dealer",
    event: "Event",
    other: "Other",
    date: "Purchase date",
    unknown: "Not remembered",
    order: "Order number",
    purchasePhone: "Purchase phone",
    accountPhone: "App account phone",
    submitted: "Submitted",
    invoiceDate: "Invoice date", receiptDate: "Purchase date on receipt", auto: "Calculated from the receipt date",
    unpaid: "Our records show that this order is unpaid.", blocked: "Check the original invoice, product and warranty before approval.",
    expiry: "Warranty end",
    proof: "View receipt",
    confirm: "Confirm",
    reject: "Reject",

    phone: "Invoice phone used in the app", note: "The app uses the customer’s phone by default. Only set a different phone if needed for this invoice. Clearing a saved number disables lookup for this invoice.",
    save: "Save invoice phone", reports: "Reported app orders", review: "Mark as reviewed", reviewed: "Order report reviewed",
    saved: "Saved", invalid: "Enter a valid invoice phone number", failed: "Could not save. Try again.",
  },
  fr: {
    title: "Enregistrements de produits à vérifier",
    refresh: "Actualiser", loading: "Chargement…", empty: "Aucun enregistrement à vérifier", loadFailed: "Chargement impossible. Veuillez actualiser.",
    guidance: "La confirmation enregistre le produit et la garantie. L’application recherche les commandes avec le téléphone du client et demande le numéro de facture si ce téléphone est partagé.",
    product: "Produit",
    channel: "Canal d’achat",
    online: "Boutique en ligne",
    dealer: "Revendeur",
    event: "Événement",
    other: "Autre",
    date: "Date d’achat",
    unknown: "Date inconnue",
    order: "Numéro de commande",
    purchasePhone: "Téléphone à l’achat",
    accountPhone: "Téléphone du compte",
    submitted: "Date d’envoi",
    invoiceDate: "Date de facture", receiptDate: "Date d’achat sur le reçu", auto: "Calculée à partir de la date du reçu",
    unpaid: "Cette commande est impayée.", blocked: "Vérifiez la facture, le produit et la garantie avant de confirmer.",
    expiry: "Fin de garantie",
    proof: "Voir le justificatif",
    confirm: "Confirmer",
    reject: "Refuser",

    phone: "Téléphone de la facture utilisé dans l’application",
    note: "Par défaut, l’application utilise le téléphone du client. Indiquez un autre numéro uniquement si la facture le nécessite. Effacer le numéro enregistré désactive la recherche de cette facture.",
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

export function productReviewState(row) {
  const { mode, purchaseDate, warrantyEndsOn } = row.app_review_terms || {};
  if (mode === "invoice" && purchaseDate && warrantyEndsOn) return "invoice";
  if (mode === "receipt" || mode === "unpaid") return mode;
  return "blocked";
}

export function productReviewFields(row, t) {
  const mode = productReviewState(row);
  const terms = row.app_review_terms;
  return [
    ["product", row.app_product_kinds?.name_zh_hant || row.product_name],
    ["channel", t(row.channel)], ["invoiceDate", terms?.purchaseDate], ["order", row.order_ref],
    ["purchasePhone", row.purchase_phone], ["accountPhone", row.account_phone],
    ["submitted", new Date(row.created_at).toLocaleString()],
    ["expiry", mode === "invoice" ? terms.warrantyEndsOn : t(mode === "receipt" ? "auto" : mode)],
  ];
}

export function renderProductReviews(rows, { escapeHtml: e, lang }) {
  const t = key => appOrderText(lang, key);
  return rows.map(row => {
    const mode = productReviewState(row);
    const fields = productReviewFields(row, t).map(([key, value]) =>
      `<div><b>${e(t(key))}</b> ${e(value || "—")}</div>`).join("");
    return `<fieldset data-registration="${e(row.id)}">
      ${fields}
      ${mode === "receipt" ? `<label>${e(t("receiptDate"))} <input type="date" required></label>` : ""}
      <div class="orders-card-actions">
        ${row.proof_path ? reviewButton("proof", t) : ""}
        ${mode === "invoice" || mode === "receipt" ? reviewButton("confirm", t) : ""}
        ${reviewButton("reject", t)}
      </div>
      <output role="status"></output>
    </fieldset>`;
  }).join("");
}

function reviewButton(key, t) {
  const style = key === "confirm" ? "orders-primary" : "orders-secondary";
  return `<button type="button" class="${style}" data-registration-action="${key}">${t(key)}</button>`;
}

export async function openProductProof(path, sign) {
  const tab = window.open("about:blank", "_blank");
  if (!tab) throw new Error("Could not open receipt");
  tab.opener = null;
  try { tab.location.replace(await sign(path)); }
  catch (error) { tab.close(); throw error; }
}

export async function handleProductReviewClick(event, rows, lang, save, sign, remove) {
  const action = event.target.closest("[data-registration-action]")?.dataset.registrationAction;
  if (action) {
    const card = event.target.closest("[data-registration]");
    const row = rows.find(item => item.id === card.dataset.registration);
    const input = card.querySelector("input");
    if (!row || (action === "confirm" && input && !input.reportValidity())) return true;
    card.disabled = true;
    try {
      if (action === "proof") await openProductProof(row.proof_path, sign);
      else {
        await save(row.id, action === "confirm", input?.value || null);
        remove(row.id);
        card.remove();
      }
    } catch {
      card.querySelector("output").textContent = appOrderText(lang, "failed");
    } finally { card.disabled = false; }
    return true;
  }
  return false;
}
