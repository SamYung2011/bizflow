BEGIN;

-- The telephone chosen for this invoice. Older invoices stay empty until staff
-- can verify the number from the original invoice or order.
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS app_order_phone text;
ALTER TABLE public.invoices DROP CONSTRAINT IF EXISTS invoices_app_order_phone_e164;
ALTER TABLE public.invoices
  ADD CONSTRAINT invoices_app_order_phone_e164
  CHECK (app_order_phone IS NULL OR app_order_phone ~ '^\+[1-9][0-9]{7,14}$');

CREATE INDEX IF NOT EXISTS invoices_app_order_phone_idx
  ON public.invoices (app_order_phone)
  WHERE app_order_phone IS NOT NULL AND status = 'Paid';

CREATE TABLE IF NOT EXISTS public.app_order_claims (
  invoice_id text PRIMARY KEY REFERENCES public.invoices(id) ON DELETE CASCADE,
  account_key uuid NOT NULL,
  matched_phone text NOT NULL,
  phone_verified_at bigint NOT NULL DEFAULT 0,
  linked_at timestamptz NOT NULL DEFAULT now(),
  disputed_at timestamptz,
  reviewed_at timestamptz
);
ALTER TABLE public.app_order_claims ADD COLUMN IF NOT EXISTS phone_verified_at bigint NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS app_order_claims_account_idx
  ON public.app_order_claims (account_key);
CREATE INDEX IF NOT EXISTS app_order_claims_open_review_idx
  ON public.app_order_claims (disputed_at DESC)
  WHERE disputed_at IS NOT NULL AND reviewed_at IS NULL;

ALTER TABLE public.app_order_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_order_claims FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.app_order_claims TO service_role;
GRANT SELECT (invoice_id, disputed_at, reviewed_at), UPDATE (reviewed_at)
  ON public.app_order_claims TO authenticated;

DROP POLICY IF EXISTS app_order_claims_staff_read ON public.app_order_claims;
CREATE POLICY app_order_claims_staff_read ON public.app_order_claims
  FOR SELECT TO authenticated
  USING (
    disputed_at IS NOT NULL
    AND public.has_bizflow_main_access()
    AND EXISTS (SELECT 1 FROM public.invoices AS invoice WHERE invoice.id = app_order_claims.invoice_id)
  );

DROP POLICY IF EXISTS app_order_claims_staff_review ON public.app_order_claims;
CREATE POLICY app_order_claims_staff_review ON public.app_order_claims
  FOR UPDATE TO authenticated
  USING (
    disputed_at IS NOT NULL AND reviewed_at IS NULL
    AND public.has_bizflow_main_access()
    AND EXISTS (SELECT 1 FROM public.invoices AS invoice WHERE invoice.id = app_order_claims.invoice_id)
  )
  WITH CHECK (disputed_at IS NOT NULL AND reviewed_at IS NOT NULL);

DROP FUNCTION IF EXISTS public.bizflow_app_order_list(text, uuid);
DROP FUNCTION IF EXISTS public.bizflow_app_order_dispute(text, uuid);

/* The phone, account key and verification time come from the same verified App session. */
CREATE OR REPLACE FUNCTION public.bizflow_app_order_list(p_phone text, p_account_key uuid, p_verified_at bigint)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  orders jsonb;
BEGIN
  IF p_phone IS NULL OR p_phone !~ '^\+[1-9][0-9]{7,14}$' OR p_account_key IS NULL
     OR COALESCE(p_verified_at, 0) <= 0 THEN
    RETURN '[]'::jsonb;
  END IF;

  INSERT INTO public.app_order_claims (invoice_id, account_key, matched_phone, phone_verified_at)
  SELECT invoice.id, p_account_key, p_phone, p_verified_at
  FROM public.invoices AS invoice
  WHERE invoice.app_order_phone = p_phone AND invoice.status = 'Paid'
  ORDER BY invoice.id
  FOR SHARE
  ON CONFLICT (invoice_id) DO UPDATE
    SET account_key = EXCLUDED.account_key, matched_phone = EXCLUDED.matched_phone,
        phone_verified_at = EXCLUDED.phone_verified_at,
        linked_at = CASE WHEN app_order_claims.account_key = EXCLUDED.account_key
          THEN app_order_claims.linked_at ELSE now() END,
        disputed_at = NULL, reviewed_at = NULL
    WHERE (
      app_order_claims.disputed_at IS NULL
      AND (app_order_claims.matched_phone <> EXCLUDED.matched_phone
        OR app_order_claims.phone_verified_at < EXCLUDED.phone_verified_at)
    ) OR (
      app_order_claims.reviewed_at IS NOT NULL
      AND app_order_claims.matched_phone <> EXCLUDED.matched_phone
    );

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'invoiceId', invoice.id::text,
      'invoiceNumber', COALESCE(invoice.invoice_number::text, ''),
      'date', COALESCE(invoice.date, invoice.created_at::date),
      'items', COALESCE(lines.items, '[]'::jsonb)
    )
    ORDER BY COALESCE(invoice.date, invoice.created_at::date) DESC NULLS LAST, invoice.id
  ), '[]'::jsonb)
  INTO orders
  FROM public.app_order_claims AS claim
  JOIN public.invoices AS invoice ON invoice.id = claim.invoice_id
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object(
      'name', line.item->>'name',
      'quantity', quantity.value,
      'warrantyEndsOn', CASE WHEN warranty.months > 0 THEN COALESCE(
        renewal.new_end,
        public.bizflow_add_months_clamped(COALESCE(invoice.date, invoice.created_at::date), warranty.months)
      ) END
    ) ORDER BY line.position) AS items
    FROM jsonb_array_elements(public.bizflow_jsonb_array(invoice.items)) WITH ORDINALITY AS line(item, position)
    CROSS JOIN LATERAL (
      SELECT CASE WHEN line.item->>'qty' ~ '^[0-9]{1,8}(\.[0-9]{1,4})?$'
        THEN (line.item->>'qty')::numeric ELSE 1 END AS value
    ) AS quantity
    LEFT JOIN LATERAL (
      SELECT candidate.id, candidate.warranty_months
      FROM (
        SELECT product.id, product.warranty_months, count(*) OVER () AS matches
        FROM public.products AS product
        WHERE product.id::text = line.item->>'product_id'
           OR (
             NULLIF(line.item->>'product_id', '') IS NULL
             AND lower(btrim(product.name)) = lower(btrim(line.item->>'name'))
           )
      ) AS candidate
      WHERE candidate.matches = 1
    ) AS product ON true
    LEFT JOIN LATERAL (
      SELECT CASE
        WHEN line.item->>'name' ~* '運費|郵費|shipping|freight|防水盒|防水袋|押金|手續費' THEN 0
        WHEN line.item->>'warranty_months' ~ '^[0-9]{1,3}(\.[0-9]{1,4})?$'
          THEN trunc((line.item->>'warranty_months')::numeric)::integer
        WHEN line.item ? 'warranty_months' AND line.item->>'warranty_months' IS NOT NULL THEN 0
        ELSE COALESCE(product.warranty_months, 0)
      END AS months
    ) AS warranty ON true
    LEFT JOIN LATERAL (
      SELECT entry.new_end FROM public.warranty_renewals AS entry
      WHERE entry.invoice_id = invoice.id AND entry.product_id = product.id
      ORDER BY entry.created_at DESC, entry.id DESC
      LIMIT 1
    ) AS renewal ON true
    WHERE NULLIF(btrim(line.item->>'name'), '') IS NOT NULL AND quantity.value > 0
  ) AS lines ON true
  WHERE claim.account_key = p_account_key AND claim.disputed_at IS NULL
    AND claim.matched_phone = p_phone AND invoice.app_order_phone = p_phone
    AND invoice.status = 'Paid';

  RETURN orders;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bizflow_app_order_dispute(p_invoice_id text, p_account_key uuid, p_phone text)
RETURNS boolean
LANGUAGE sql
SET search_path = ''
AS $function$
  WITH reported AS (
    UPDATE public.app_order_claims AS claim
    SET disputed_at = COALESCE(disputed_at, now())
    WHERE claim.invoice_id = p_invoice_id AND claim.account_key = p_account_key
      AND claim.matched_phone = p_phone
      AND EXISTS (
        SELECT 1 FROM public.invoices AS invoice WHERE invoice.id = claim.invoice_id
          AND invoice.app_order_phone = p_phone AND invoice.status = 'Paid'
      )
    RETURNING claim.invoice_id
  )
  SELECT EXISTS (SELECT 1 FROM reported);
$function$;

REVOKE ALL ON FUNCTION public.bizflow_app_order_list(text, uuid, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bizflow_app_order_dispute(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_order_list(text, uuid, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.bizflow_app_order_dispute(text, uuid, text) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
