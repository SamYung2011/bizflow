import { createClient } from "jsr:@supabase/supabase-js@2";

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

Deno.serve(async (request) => {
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
    if (typeof body.accountKey !== "string" || !uuid.test(body.accountKey)) {
      return reply({ error: "invalid request" }, 400);
    }
    const supabase = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
    if (typeof body.phone !== "string" || !e164.test(body.phone)) {
      return reply({ error: "invalid request" }, 400);
    }
    if (body.action === "orders" && Number.isSafeInteger(body.verifiedAt) && body.verifiedAt > 0) {
      const { data, error } = await supabase.rpc("bizflow_app_order_list", {
        p_phone: body.phone, p_account_key: body.accountKey, p_verified_at: body.verifiedAt,
      });
      return error ? reply({ error: "order lookup failed" }, 502) : reply({ items: data });
    }
    if (body.action === "dispute" && typeof body.invoiceId === "string" && body.invoiceId.length > 0
        && body.invoiceId.length <= 255 && !/[\u0000-\u001f\u007f]/.test(body.invoiceId)) {
      const { data, error } = await supabase.rpc("bizflow_app_order_dispute", {
        p_invoice_id: body.invoiceId, p_account_key: body.accountKey, p_phone: body.phone,
      });
      return error ? reply({ error: "order report failed" }, 502) : reply({ recorded: data });
    }
    return reply({ error: "invalid request" }, 400);
  } catch {
    return reply({ error: "request failed" }, 502);
  }
});
