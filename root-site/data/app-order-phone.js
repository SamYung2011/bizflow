export function normalizeAppOrderPhone(value) {
  let phone = String(value ?? "").trim().replace(/[ \t()\-]/g, "")
  if (phone.startsWith("00")) phone = "+" + phone.slice(2)
  else if (/^\d{8}$/.test(phone)) phone = "+852" + phone
  else if (/^1\d{10}$/.test(phone)) phone = "+86" + phone
  else if (/^(852\d{8}|861\d{10})$/.test(phone)) phone = "+" + phone
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) return null
  if (phone.startsWith("+852") && !/^\+852[2-9]\d{7}$/.test(phone)) return null
  if (phone.startsWith("+86") && !/^\+861\d{10}$/.test(phone)) return null
  return phone
}
