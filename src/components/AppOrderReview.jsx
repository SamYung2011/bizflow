import { appOrderText, productReviewFields, productReviewState, openProductProof } from "../../root-site/components/app-order-review.js"
import { loadProductReviews, productProofUrl, reviewProduct } from "../../root-site/data/live-app-orders.js"
import React, { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useT } from "../i18n.jsx"
import { supabase } from "../lib/supabaseClient.js"
import { normalizeAppOrderPhone } from "../../root-site/data/app-order-phone.js"
import { toastError, toastSuccess } from "../lib/toast.js"

export function AppOrderInvoicePhone({ invoiceId }) {
  const { t, lang } = useT()
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState(null)
  const [saving, setSaving] = useState(false)
  const queryKey = ["bf", "app-order-phone", invoiceId]
  const { data, isError } = useQuery({
    queryKey,
    queryFn: async () => {
      const { data, error } = await supabase.from("invoices")
        .select("app_order_phone").eq("id", invoiceId).single()
      if (error) throw error
      return data.app_order_phone ?? ""
    },
  })

  async function save() {
    const value = draft?.trim() || ""
    const phone = normalizeAppOrderPhone(value)
    if (value && !phone) {
      toastError(t("請輸入有效的發票電話"))
      return
    }
    setSaving(true)
    try {
      const { error } = await supabase.from("invoices")
        .update({ app_order_phone: phone }).eq("id", invoiceId)
        .select("app_order_phone").single()
      if (error) throw error
      queryClient.setQueryData(queryKey, phone ?? "")
      setDraft(null)
      toastSuccess(t("已儲存"))
    } catch (error) {
      toastError(t("儲存失敗"), { detail: error })
    } finally {
      setSaving(false)
    }
  }

  return (
    <section style={{ marginBottom: 16, padding: 12, border: "1px solid #e0e0e0", borderRadius: 10 }}>
      <label style={{ display: "block", fontSize: 13, fontWeight: 700 }}>
        {t("App 訂單的發票電話")}
        <input type="tel" value={draft ?? data ?? ""} disabled={data === undefined || saving}
          onChange={event => setDraft(event.target.value)} style={{ display: "block", marginTop: 6, padding: 8, width: "100%", boxSizing: "border-box" }} />
      </label>
      <p style={{ fontSize: 13, margin: "8px 0" }}>{appOrderText(lang, "note")}</p>
      {isError && <p role="alert">{t("無法載入 App 訂單資料")}</p>}
      <button type="button" onClick={save} disabled={saving || draft === null || data === undefined || (!draft.trim() && !data)}>
        {t("儲存發票電話")}
      </button>
    </section>
  )
}

const reviewKey = ["bf", "app-order-reviews"]

export function AppOrderReviews({ onOpenInvoice }) {
  const { t } = useT()
  const queryClient = useQueryClient()
  const [reviewing, setReviewing] = useState(null)
  const { data = [], isError } = useQuery({
    queryKey: reviewKey,
    queryFn: async () => {
      const { data, error } = await supabase.from("app_order_claims")
        .select("invoice_id, disputed_at, invoices(invoice_number)")
        .is("reviewed_at", null).order("disputed_at", { ascending: false })
      if (error) throw error
      return data
    },
  })

  async function review(invoiceId) {
    setReviewing(invoiceId)
    try {
      const { error } = await supabase.from("app_order_claims")
        .update({ reviewed_at: new Date().toISOString() })
        .eq("invoice_id", invoiceId).is("reviewed_at", null)
        .select("invoice_id").maybeSingle()
      if (error) throw error
      await queryClient.invalidateQueries({ queryKey: reviewKey })
    } catch (error) {
      toastError(t("儲存失敗"), { detail: error })
    } finally {
      setReviewing(null)
    }
  }

  if (isError) return <p role="alert">{t("無法載入 App 訂單資料")}</p>
  if (!data.length) return null
  return (
    <section style={{ marginBottom: 16, padding: 14, background: "#fff", border: "1px solid #e0e0e0", borderRadius: 12 }}>
      <h2 style={{ fontSize: 16, margin: "0 0 8px" }}>{t("App 訂單歸屬反饋")}</h2>
      {data.map(item => (
        <div key={item.invoice_id} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, marginTop: 8 }}>
          <button type="button" onClick={() => onOpenInvoice(item.invoice_id)}>
            #{item.invoices?.invoice_number || item.invoice_id}
          </button>
          <time dateTime={item.disputed_at}>{new Date(item.disputed_at).toLocaleString()}</time>
          <button type="button" disabled={reviewing !== null} onClick={() => review(item.invoice_id)}>
            {t("標記已核實")}
          </button>
        </div>
      ))}
    </section>
  )
}

const registrationsKey = ["bf", "manual-product-reviews"]

export function ProductReviews({ client = supabase }) {
  const { t, lang } = useT()
  const label = key => appOrderText(lang, key)
  const query = useQueryClient()
  const { data = [], isError, isFetching, refetch } = useQuery({
    queryKey: registrationsKey, queryFn: () => loadProductReviews(client), retry: false,
  })
  const [busy, setBusy] = useState(null)

  async function act(event, row, action) {
    const input = event.currentTarget.closest("fieldset").querySelector("input")
    if (action === "confirm" && input && !input.reportValidity()) return
    setBusy(row.id)
    try {
      if (action === "proof") await openProductProof(row.proof_path, path => productProofUrl(path, client))
      else {
        await reviewProduct(row.id, action === "confirm", input?.value || null, client)
        query.setQueryData(registrationsKey, rows => rows.filter(item => item.id !== row.id))
      }
    } catch (error) { toastError(t("儲存失敗"), { detail: error }) }
    finally { setBusy(null) }
  }

  return <section>
    <h2>{label("title")} {!isError && !isFetching && `(${data.length})`}</h2>
    <button type="button" disabled={busy !== null || isFetching} onClick={() => refetch()}>{label("refresh")}</button>
    {isError ? <p role="alert">{label("loadFailed")}</p> :
      <p role="status">{label(isFetching ? "loading" : data.length ? "guidance" : "empty")}</p>}
    {!isError && data.map(row =>
    <fieldset key={row.id} disabled={busy !== null || isFetching}>
      {productReviewFields(row, label).map(([key, value]) => <div key={key}><strong>{label(key)}</strong> {value || "—"}</div>)}
      {productReviewState(row) === "receipt" && <label>{label("receiptDate")} <input type="date" required /></label>}
      {row.proof_path && <button onClick={e => act(e, row, "proof")}>{label("proof")}</button>}
      {["receipt", "invoice"].includes(productReviewState(row)) &&
        <button onClick={e => act(e, row, "confirm")}>{label("confirm")}</button>}
      <button onClick={e => act(e, row, "reject")}>{label("reject")}</button>
    </fieldset>)}</section>
}
