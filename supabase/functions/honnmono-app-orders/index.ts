import { createClient } from "jsr:@supabase/supabase-js@2";

import { Buffer } from "node:buffer";
import { buildInvoiceDocument, printableInvoice, invoiceNumber } from "../_shared/invoice-document/invoice-document.js";

const env = (name: string) => Deno.env.get(name)?.trim() ?? "";
const secret = env("HONNMONO_PHONE_RELAY_TOKEN");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const e164 = /^\+[1-9][0-9]{7,14}$/;
const reply = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function authorized(token: string) {
  if (secret.length < 32 || token.length > 256) return false;
  const encode = new TextEncoder();
  const signature = await crypto.subtle.importKey(
    "raw", encode.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"],
  );
  const data = encode.encode("honnmono-phone-relay");
  const supplied = token.length ? token : "-";
  const candidate = await crypto.subtle.importKey(
    "raw", encode.encode(supplied), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return crypto.subtle.verify("HMAC", signature, await crypto.subtle.sign("HMAC", candidate, data), data);
}

function templateLanguage(language: string) {
  const requested = language.replaceAll("-", "_").toLowerCase();
  if (requested === "zh_tw" || requested === "zh_hant" || requested === "zh_hk") {
    return env("HONNMONO_PHONE_WA_ZH_HK");
  }
  if (requested === "zh_cn" || requested === "zh_hans") return env("HONNMONO_PHONE_WA_ZH_CN");
  return env("HONNMONO_PHONE_WA_LANGUAGE");
}

async function sendCode(phone: string, code: string, language: string) {
  const phoneId = env("HONNMONO_PHONE_WA_PHONE_ID");
  const token = env("HONNMONO_PHONE_WA_ACCESS_TOKEN");
  const version = env("HONNMONO_PHONE_WA_GRAPH_VERSION");
  const template = env("HONNMONO_PHONE_WA_TEMPLATE");
  const locale = templateLanguage(language) || env("HONNMONO_PHONE_WA_LANGUAGE");
  if (!/^\d+$/.test(phoneId) || !/^v\d+\.\d+$/.test(version) || !token || !template || !locale) {
    return reply({ error: "messaging unavailable" }, 503);
  }
  const parameter = { type: "text", text: code };
  const upstream = await fetch(`https://graph.facebook.com/${version}/${phoneId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(8000),
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: phone.slice(1),
      type: "template",
      template: {
        name: template,
        language: { code: locale },
        components: [
          { type: "body", parameters: [parameter] },
          { type: "button", sub_type: "url", index: "0", parameters: [parameter] },
        ],
      },
    }),
  });
  const result = upstream.ok ? await upstream.json() : null;
  return result?.messages?.[0]?.id ? reply({ accepted: true }) : reply({ error: "messaging rejected" }, 502);
}

function validInvoiceId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 255 && !/[\u0000-\u001f\u007f]/.test(value);
}

export async function handler(request: Request) {
  if (request.method !== "POST") return reply({ error: "method not allowed" }, 405);
  if (!await authorized(request.headers.get("x-honnmono-phone-token") ?? "")) {
    return reply({ error: "unauthorized" }, 401);
  }
  try {
    const body = await request.json();
    if (body.action === "code" && typeof body.phone === "string" && e164.test(body.phone)
        && typeof body.code === "string" && /^\d{6}$/.test(body.code) && typeof body.language === "string") {
      return await sendCode(body.phone, body.code, body.language);
    }
    const supabase = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
    if (body.action === "product-kinds") {
      const { data, error } = await supabase.rpc("bizflow_app_product_kinds");
      return error ? reply({ error: "product lookup failed" }, 502) : reply({ kinds: data });
    }
    if (typeof body.accountKey !== "string" || !uuid.test(body.accountKey)) {
      return reply({ error: "invalid request" }, 400);
    }
    if (typeof body.phone !== "string" || !e164.test(body.phone)) {
      return reply({ error: "invalid request" }, 400);
    }
    if (["care-list", "care-submit", "care-stop"].includes(body.action)) {
      const args: Record<string, unknown> = { p_account_key: body.accountKey, p_phone: body.phone };
      if (body.action !== "care-list") {
        if (typeof body.registrationId !== "string" || !uuid.test(body.registrationId)) return reply({ error: "invalid request" }, 400);
        args.p_registration_id = body.registrationId;
      }
      if (body.action === "care-submit") {
        const until = body.northboundUntil;
        if (typeof body.optIn !== "boolean" || (until !== null && (typeof until !== "string" || !/^\d{4}-\d\d-\d\d$/.test(until)
            || !Number.isFinite(Date.parse(until)) || new Date(until).toISOString().slice(0,10) !== until))) {
          return reply({ error: "invalid request" }, 400);
        }
        args.p_opt_in = body.optIn;
        args.p_northbound_until = until;
      }
      const { data, error } = await supabase.rpc("bizflow_app_" + body.action.replace("-", "_"), args);
      return error ? reply({ error: "care unavailable" }, 502) : reply(data);
    }
    if (body.action === "orders" && Number.isSafeInteger(body.verifiedAt) && body.verifiedAt > 0) {
      const { data, error } = await supabase.rpc("bizflow_app_order_lookup", {
        p_phone: body.phone, p_account_key: body.accountKey, p_verified_at: body.verifiedAt,
      });
      return error ? reply({ error: "order lookup failed" }, 502) : reply(data);
    }
    if (body.action === "verify-invoice" && typeof body.reference === "string"
        && body.reference.length <= 40 && Number.isSafeInteger(body.verifiedAt) && body.verifiedAt > 0) {
      const { data, error } = await supabase.rpc("bizflow_app_verify_invoice", {
        p_account_key: body.accountKey, p_phone: body.phone, p_reference: body.reference,
      });
      return error ? reply({ error: "verification failed" }, 502)
        : reply({ verified: data?.verified === true, rateLimited: data?.rateLimited === true });
    }
    if (body.action === "products" && Number.isSafeInteger(body.verifiedAt) && body.verifiedAt > 0) {
      const { data, error } = await supabase.rpc("bizflow_app_my_products", {
        p_account_key: body.accountKey, p_phone: body.phone, p_verified_at: body.verifiedAt,
      });
      return error ? reply({ error: "product lookup failed" }, 502) : reply(data);
    }
    if (body.action === "products-confirm" && validInvoiceId(body.invoiceId)
        && Array.isArray(body.positions) && body.positions.length >= 1 && body.positions.length <= 50
        && body.positions.every((n: number) => Number.isSafeInteger(n) && n > 0)) {
      const { data, error } = await supabase.rpc("bizflow_app_product_confirm", {
        p_account_key: body.accountKey, p_phone: body.phone, p_invoice_id: body.invoiceId, p_positions: body.positions,
      });
      return error ? reply({ error: "product confirmation failed" }, 502) : reply(data);
    }
    if (body.action === "products-manual"
        && typeof body.kind === "string" && typeof body.purchasePhone === "string" && typeof body.channel === "string"
        && (body.purchaseDate == null || typeof body.purchaseDate === "string")
        && (body.orderRef == null || typeof body.orderRef === "string")
        && (body.proof == null || (typeof body.proof.mime === "string" && typeof body.proof.data === "string"))) {
      const bucket = supabase.storage.from("app-product-proofs");
      let path: string | null = null;
      if (body.proof) {
        const suffix = body.proof.mime === "image/jpeg" ? "jpg" : body.proof.mime === "image/png" ? "png" : "pdf";
        path = body.accountKey + "/" + crypto.randomUUID() + "." + suffix;
        const bytes = Uint8Array.from(atob(body.proof.data), c => c.charCodeAt(0));
        const { error } = await bucket.upload(path, bytes, { contentType: body.proof.mime });
        if (error) return reply({ error: "proof upload failed" }, 502);
      }
      let keep = false;
      try {
        const { data, error } = await supabase.rpc("bizflow_app_product_manual", {
          p_account_key: body.accountKey, p_phone: body.phone, p_kind: body.kind, p_submission_id: body.submissionId,
          p_purchase_phone: body.purchasePhone, p_purchase_date: body.purchaseDate ?? null,
          p_channel: body.channel, p_order_ref: body.orderRef ?? null, p_proof_path: path,
        });
        if (error) return reply({ error: "registration failed" }, 502);
        if (!data?.id) return reply(data);
        const { proofPath, ...registration } = data;
        keep = proofPath === path;
        return reply(registration);
      } finally {
        if (path && !keep) {
          try {
            const { error } = await bucket.remove([path]);
            if (error) throw error;
          } catch {
            console.warn("product_proof_cleanup_failed");
          }
        }
      }
    }
    if (body.action === "invoice-pdf" && validInvoiceId(body.invoiceId)) {
      const { data, error } = await supabase.rpc("bizflow_app_invoice_document", {
        p_account_key: body.accountKey, p_phone: body.phone, p_invoice_id: body.invoiceId,
      });
      if (error) return reply({ error: "invoice lookup failed" }, 502);
      if (!data) return reply({ found: false });
      const order = printableInvoice(data.invoice, data.customer);
      const form = new FormData();
      form.append("files", new Blob([buildInvoiceDocument(order)], { type: "text/html" }), "index.html");
      form.append("preferCssPageSize", "true");
      form.append("printBackground", "true");
      form.append("waitDelay", "500ms");
      const url = new URL("/forms/chromium/convert/html", env("INVOICE_PDF_RENDER_URL"));
      const result = await fetch(url, { method: "POST", body: form });
      if (!result.ok) return reply({ error: "invoice render failed" }, 502);
      const number = "DC" + invoiceNumber(order);
      return reply({ found: true, invoiceNumber: number, fileName: number + ".pdf",
        pdf: Buffer.from(await result.arrayBuffer()).toString("base64") });
    }
    if (body.action === "dispute" && validInvoiceId(body.invoiceId)) {
      const { data, error } = await supabase.rpc("bizflow_app_order_dispute", {
        p_invoice_id: body.invoiceId, p_account_key: body.accountKey, p_phone: body.phone,
      });
      return error ? reply({ error: "order report failed" }, 502) : reply({ recorded: data });
    }
    return reply({ error: "invalid request" }, 400);
  } catch {
    return reply({ error: "request failed" }, 502);
  }
}

Deno.serve(handler);
