export function normalizeAppOrderPhone(value) {
  let phone = String(value ?? "").trim().replace(/[ \t()\-]/g, "")
  if (phone.startsWith("00")) phone = "+" + phone.slice(2)
  else if (/^\d{8}$/.test(phone)) phone = "+852" + phone
  else if (/^1\d{10}$/.test(phone)) phone = "+86" + phone
  else if (/^(852\d{8}|861\d{10})$/.test(phone)) phone = "+" + phone
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) return null
  if (phone.startsWith("+852") && !/^\+852\d{8}$/.test(phone)) return null
  if (phone.startsWith("+86") && !/^\+861\d{10}$/.test(phone)) return null
  return phone
}

export async function insertWithAppOrderPhone(insert, payload) {
  const result = await insert(payload)
  const error = result.error
  if (error?.code !== "PGRST204" || !error.message?.includes("'app_order_phone'") || !("app_order_phone" in payload)) return result
  const { app_order_phone: _phone, ...legacy } = payload
  return insert(legacy)
}
