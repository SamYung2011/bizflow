-- psql only, after migration 143. Preview by default. Applying requires an
-- approved candidate count (-v expected=N), the migration owner and a quiet window.
-- Only pre-launch paid orders. Never derive live access from editable contact data.
\set ON_ERROR_STOP 1
\if :{?expected}
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';
LOCK TABLE public.customers, public.invoices, public.app_order_claims,
  public.app_product_registrations IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE app_order_scope ON COMMIT DROP AS
\else
BEGIN READ ONLY;
\endif
WITH phones AS MATERIALIZED (SELECT * FROM public.bizflow_app_import_phones()),
scope AS (
  SELECT i.id AS invoice_id,i.customer_id,p.phone,
    CASE
      WHEN i.app_order_phone IS NOT NULL THEN 'already_set'
      WHEN EXISTS (SELECT 1 FROM public.app_order_phone_backfill_202612 a WHERE a.invoice_id=i.id)
        THEN 'previously_backfilled'
      WHEN EXISTS (SELECT 1 FROM public.app_order_claims c WHERE c.invoice_id=i.id)
        OR EXISTS (SELECT 1 FROM public.app_product_registrations r WHERE r.invoice_id=i.id
          OR (r.source='manual' AND r.status IN ('pending','confirmed')
            AND public.bizflow_app_ref_key(r.order_ref)=public.bizflow_app_ref_key(i.invoice_number::text)))
        THEN 'claimed_or_reviewed'
      WHEN i.tracking_number='' AND i.shipped_at IS NULL THEN 'tracking_review'
      WHEN i.date IS NULL OR i.date > (now() AT TIME ZONE 'Asia/Hong_Kong')::date THEN 'date_review'
      WHEN i.date < (now() AT TIME ZONE 'Asia/Hong_Kong')::date - interval '2 years'
        AND strpos(coalesce(i.notes,''),'__NOTION_IMPORT__')=0 THEN 'out_of_scope'
      WHEN p.phone IS NULL THEN 'missing_or_invalid'
      WHEN NOT p.unambiguous THEN 'shared_phone'
      WHEN i.created_at IS NULL OR i.created_at >= timestamptz '2026-12-24 00:00+08' THEN 'after_launch_review'
      ELSE 'candidate'
    END AS reason
  FROM public.invoices i LEFT JOIN phones p ON p.customer_id=i.customer_id
  WHERE i.status='Paid'
)
\if :{?expected}
SELECT s.*,to_jsonb(i)-'app_order_phone' AS original FROM scope s
  JOIN public.invoices i ON i.id=s.invoice_id WHERE s.reason='candidate';
SELECT set_config('bizflow.expected', :'expected', true);
DO $check$
DECLARE
  n integer := current_setting('bizflow.expected')::integer;
  written integer;
BEGIN
  IF n IS NULL OR n < 0 OR n <> (SELECT count(*) FROM app_order_scope) THEN
    RAISE EXCEPTION 'Candidate count changed, rerun preview';
  END IF;
  -- Keep the primary key as a final guard against a concurrent audit insert.
  INSERT INTO public.app_order_phone_backfill_202612(invoice_id,customer_id,phone)
    SELECT invoice_id,customer_id,phone FROM app_order_scope;
  UPDATE public.invoices i SET app_order_phone=s.phone FROM app_order_scope s
    WHERE i.id=s.invoice_id AND i.customer_id=s.customer_id AND i.app_order_phone IS NULL;
  GET DIAGNOSTICS written = ROW_COUNT;
  IF written <> n OR EXISTS (
    SELECT 1 FROM app_order_scope s LEFT JOIN public.invoices i ON i.id=s.invoice_id
      WHERE i.app_order_phone IS DISTINCT FROM s.phone OR to_jsonb(i)-'app_order_phone' IS DISTINCT FROM s.original
  ) THEN RAISE EXCEPTION 'Unexpected invoice changes, aborting'; END IF;
END;
$check$;
SELECT count(*) AS applied FROM app_order_scope;
COMMIT;
\else
SELECT reason,count(*) AS invoices FROM scope GROUP BY reason ORDER BY reason;
ROLLBACK;
\endif
