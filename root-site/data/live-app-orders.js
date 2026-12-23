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

export async function loadProductReviews(client) {
  client ??= await getSupabaseClient();
  const { data, error } = await client.from("app_product_registrations")
    .select("id,product_name,channel,purchase_date,order_ref,purchase_phone,account_phone,created_at,proof_path,expected_warranty_ends_on,app_product_kinds(name_zh_hant)")
    .eq("source", "manual").eq("status", "pending").order("created_at");
  if (error) throw error;
  return data;
}

export async function productProofUrl(path, client) {
  client ??= await getSupabaseClient();
  const { data, error } = await client.storage.from("app-product-proofs").createSignedUrl(path, 300);
  if (error) throw error;
  return data.signedUrl;
}

export async function reviewProduct(id, confirmed, date, client) {
  client ??= await getSupabaseClient();
  const { data: { session }, error: authError } = await client.auth.getSession();
  const user = session?.user;
  if (authError || !user) throw authError || new Error("Authentication required");
  const { error } = await client.from("app_product_registrations").update({
    status: confirmed ? "confirmed" : "rejected", warranty_ends_on: confirmed ? date : null,
    reviewed_at: new Date().toISOString(), reviewed_by: user.id,
  }).eq("id", id).eq("source", "manual").eq("status", "pending").select("id").single();
  if (error) throw error;
}
