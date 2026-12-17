import { getSupabaseClient } from "./auth.js";
import { normalizeAppOrderPhone } from "./app-order-phone.js";

export async function loadAppOrderReview(invoiceId) {
  const client = await getSupabaseClient();
  const [invoice, report] = await Promise.all([
    client.from("invoices").select("app_order_phone").eq("id", invoiceId).single(),
    client.from("app_order_claims").select("disputed_at,reviewed_at").eq("invoice_id", invoiceId).maybeSingle(),
  ]);
  if (invoice.error || report.error) throw invoice.error || report.error;
  return { phone: invoice.data.app_order_phone ?? "", report: report.data };
}

export async function loadAppOrderReports() {
  const client = await getSupabaseClient();
  const { data, error } = await client.from("app_order_claims")
    .select("invoice_id,invoices(invoice_number)").is("reviewed_at", null)
    .order("disputed_at", { ascending: false });
  if (error) throw error;
  return data;
}

export async function saveAppOrderPhone(invoiceId, phone) {
  const client = await getSupabaseClient();
  const normalized = normalizeAppOrderPhone(phone);
  if (phone.trim() && !normalized) throw new Error("Invalid invoice phone");
  const { data, error } = await client.from("invoices").update({ app_order_phone: normalized })
    .eq("id", invoiceId).select("app_order_phone").single();
  if (error) throw error;
  return data.app_order_phone ?? "";
}

export async function markAppOrderReviewed(invoiceId) {
  const client = await getSupabaseClient();
  const { error } = await client.from("app_order_claims").update({ reviewed_at: new Date().toISOString() })
    .eq("invoice_id", invoiceId).is("reviewed_at", null);
  if (error) throw error;
}
