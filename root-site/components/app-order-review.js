const copy = {
  zh: {
    title: "App 產品登記待核實",
    refresh: "重新整理", loading: "正在讀取…", empty: "暫無待核實的登記", loadFailed: "無法載入登記，請重新整理。",
    guidance: "確認只會登記產品和保養。若要讓客戶在 App 查閱原單，請先核對原始發票，再到訂單詳情儲存「App 訂單的發票電話」。",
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
    expected: "預計保養到期日",
    expiry: "保養到期日",
    proof: "查看收據",
    confirm: "確認",
    reject: "不通過",

    phone: "App 訂單的發票電話", note: "請對照原始發票確認電話。",
    save: "儲存發票電話", reports: "App 訂單歸屬反饋", review: "標記已核實", reviewed: "歸屬反饋已核實",
    saved: "已儲存", invalid: "請輸入有效的發票電話", failed: "儲存失敗，請重試",
  },
  en: {
    title: "App product registrations to review",
    refresh: "Refresh", loading: "Loading…", empty: "No registrations to review", loadFailed: "Couldn’t load registrations. Please refresh.",
    guidance: "Confirmation registers the product and warranty. For app access to the order, check the original invoice and save the invoice phone in order details.",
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
    expected: "Estimated warranty end",
    expiry: "Warranty end",
    proof: "View receipt",
    confirm: "Confirm",
    reject: "Reject",

    phone: "Invoice phone used in the app", note: "Verify the number on the original invoice.",
    save: "Save invoice phone", reports: "Reported app orders", review: "Mark as reviewed", reviewed: "Order report reviewed",
    saved: "Saved", invalid: "Enter a valid invoice phone number", failed: "Could not save. Try again.",
  },
  fr: {
    title: "Enregistrements de produits à vérifier",
    refresh: "Actualiser", loading: "Chargement…", empty: "Aucun enregistrement à vérifier", loadFailed: "Chargement impossible. Veuillez actualiser.",
    guidance: "La confirmation enregistre le produit et la garantie. Pour rendre la commande visible dans l’application, vérifiez la facture originale et enregistrez son numéro de téléphone dans la fiche de commande.",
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
    expected: "Fin de garantie estimée",
    expiry: "Fin de garantie",
    proof: "Voir le justificatif",
    confirm: "Confirmer",
    reject: "Refuser",

    phone: "Téléphone de la facture utilisé dans l’application",
    note: "Vérifiez le numéro sur la facture d’origine.",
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

export function productReviewFields(row, t) {
  return [
    ["product", row.app_product_kinds?.name_zh_hant || row.product_name],
    ["channel", t(row.channel)], ["date", row.purchase_date || t("unknown")], ["order", row.order_ref],
    ["purchasePhone", row.purchase_phone], ["accountPhone", row.account_phone],
    ["submitted", new Date(row.created_at).toLocaleString()], ["expected", row.expected_warranty_ends_on],
  ];
}

export function renderProductReviews(rows, { escapeHtml: e, lang }) {
  const t = key => appOrderText(lang, key);
  return rows.map(row =>
    '<fieldset data-registration="' + e(row.id) + '">' + productReviewFields(row, t).map(([key, value]) =>
      '<div><b>' + e(t(key)) + '</b> ' + e(value || "—") + '</div>').join("") +
    '<label>' + e(t("expiry")) + ' <input type="date" required value="' + e(row.expected_warranty_ends_on || "") + '"></label>' +
    '<div class="orders-card-actions">' + (row.proof_path ? reviewButton("proof", t) : "") +
    reviewButton("confirm", t) + reviewButton("reject", t) + '</div><output role="status"></output></fieldset>'
  ).join("");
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
    if (!row || (action === "confirm" && !input.reportValidity())) return true;
    card.disabled = true;
    try {
      if (action === "proof") await openProductProof(row.proof_path, sign);
      else {
        await save(row.id, action === "confirm", input.value);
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
