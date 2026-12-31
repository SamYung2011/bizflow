BEGIN;
SET LOCAL lock_timeout = '3s';

-- Conservative subset of normalizeAppOrderPhone for unattended imports.
-- Staff can still choose a different international number on the invoice.
CREATE OR REPLACE FUNCTION public.bizflow_app_import_phone(raw text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $phone$
  SELECT CASE
    WHEN digits ~ '^[2-9][0-9]{7}$' THEN '+852'||digits
    WHEN digits ~ '^1[0-9]{10}$' THEN '+86'||digits
    WHEN digits ~ '^(\+|00)?(852[2-9][0-9]{7}|861[0-9]{10})$'
      THEN '+'||regexp_replace(digits,'^(\+|00)','')
  END
  FROM (SELECT regexp_replace(btrim(raw), E'[ \t()-]', '', 'g') AS digits) cleaned
$phone$;
-- Expression indexes execute as the writer. This pure formatter has no data access.
REVOKE ALL ON FUNCTION public.bizflow_app_import_phone(text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bizflow_app_import_phone(text) TO authenticated,service_role;

-- A customer's alternate number also counts against uniqueness. A phone already
-- used on someone else's invoice (even an unlinked one) is not a safe default.
CREATE OR REPLACE FUNCTION public.bizflow_app_import_phones()
RETURNS TABLE(customer_id uuid, phone text, unambiguous boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $contacts$
  WITH contacts AS MATERIALIZED (
    SELECT c.id, public.bizflow_app_import_phone(c.phone) AS primary_phone,
      public.bizflow_app_import_phone(c.phone_mainland) AS other_phone,
      NULLIF(btrim(c.phone),'') IS NULL AS use_other
    FROM public.customers c
  ), numbers AS (
    SELECT id, primary_phone AS number FROM contacts
    UNION ALL SELECT id, other_phone FROM contacts
    UNION ALL SELECT i.customer_id, i.app_order_phone FROM public.invoices i WHERE i.app_order_phone IS NOT NULL
  ), unique_numbers AS (
    SELECT number FROM numbers WHERE number IS NOT NULL GROUP BY number
    HAVING count(DISTINCT id) = 1 AND bool_and(id IS NOT NULL)
  )
  SELECT c.id, n.number, u.number IS NOT NULL
  FROM contacts c
  CROSS JOIN LATERAL (VALUES (CASE WHEN c.use_other THEN c.other_phone ELSE c.primary_phone END)) n(number)
  LEFT JOIN unique_numbers u ON u.number=n.number
$contacts$;
REVOKE ALL ON FUNCTION public.bizflow_app_import_phones() FROM PUBLIC,anon,authenticated,service_role;

-- Only the batch preview needs the full contact map. Live sync checks the
-- candidate against indexed primary, alternate and previously assigned numbers.
CREATE INDEX IF NOT EXISTS app_customer_primary_phone_idx
  ON public.customers (public.bizflow_app_import_phone(phone));
CREATE INDEX IF NOT EXISTS app_customer_other_phone_idx
  ON public.customers (public.bizflow_app_import_phone(phone_mainland));
CREATE INDEX IF NOT EXISTS app_invoice_contact_owner_idx
  ON public.invoices(app_order_phone, customer_id) WHERE app_order_phone IS NOT NULL;

CREATE INDEX IF NOT EXISTS app_registration_invoice_lookup_idx
  ON public.app_product_registrations(invoice_id) WHERE invoice_id IS NOT NULL;
-- Also support upgrading a database that ran 142 with the earlier grants.
REVOKE ALL ON FUNCTION public.bizflow_app_ref_key(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bizflow_app_ref_key(text) TO authenticated, service_role;
CREATE INDEX IF NOT EXISTS app_registration_manual_ref_idx
  ON public.app_product_registrations(public.bizflow_app_ref_key(order_ref))
  WHERE source='manual' AND status IN ('pending','confirmed');

-- Empty on install. A cleared invoice stays excluded even in read-only previews.
CREATE TABLE IF NOT EXISTS public.app_order_phone_backfill_202612 (
  invoice_id text PRIMARY KEY, customer_id uuid NOT NULL,
  phone text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.app_order_phone_backfill_202612 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_order_phone_backfill_202612 FROM PUBLIC,anon,authenticated,service_role;

-- Preserve Make's original contact across a later paid webhook, poll or staff
-- confirmation. Never expose pending numbers via an App query or a public RPC.
CREATE SCHEMA IF NOT EXISTS bizflow_order_private;
REVOKE ALL ON SCHEMA bizflow_order_private FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE IF NOT EXISTS bizflow_order_private.pending_contacts (
  invoice_id text PRIMARY KEY REFERENCES public.invoices(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL, phone text NOT NULL
);
REVOKE ALL ON bizflow_order_private.pending_contacts FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION bizflow_order_private.cancel_contact()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM bizflow_order_private.pending_contacts WHERE invoice_id=NEW.id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION bizflow_order_private.cancel_contact() FROM PUBLIC,anon,authenticated,service_role;

-- Even an explicit clear while still unpaid must cancel deferred assignment.
DROP TRIGGER IF EXISTS app_order_contact_edited ON public.invoices;
CREATE TRIGGER app_order_contact_edited AFTER UPDATE OF app_order_phone ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION bizflow_order_private.cancel_contact();
DROP TRIGGER IF EXISTS app_order_customer_changed ON public.invoices;
CREATE TRIGGER app_order_customer_changed AFTER UPDATE OF customer_id ON public.invoices
  FOR EACH ROW WHEN (OLD.customer_id IS DISTINCT FROM NEW.customer_id)
  EXECUTE FUNCTION bizflow_order_private.cancel_contact();

-- Called inside 137's invoice lock. First contact means new Make invoice or
-- first customer link to an API-created invoice. Paid replays never re-enter.
CREATE OR REPLACE FUNCTION bizflow_order_private.sync_contact(
  invoice text, first_contact boolean, raw_phone text
)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  doc public.invoices%ROWTYPE;
  candidate text;
  original_customer uuid;
BEGIN
  SELECT * INTO STRICT doc FROM public.invoices WHERE id=invoice;
  IF first_contact THEN
    candidate := public.bizflow_app_import_phone(raw_phone);
  ELSE
    -- Only the unpaid -> paid transition can consume a pending original.
    DELETE FROM bizflow_order_private.pending_contacts WHERE invoice_id=invoice
      RETURNING phone,customer_id INTO candidate,original_customer;
    IF original_customer IS DISTINCT FROM doc.customer_id THEN RETURN; END IF;
  END IF;
  IF candidate IS NULL OR doc.customer_id IS NULL OR doc.app_order_phone IS NOT NULL
     OR (doc.tracking_number='' AND doc.shipped_at IS NULL) THEN RETURN; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('app_order_phone'),hashtext(candidate));
  IF NOT EXISTS (
    SELECT 1 FROM public.customers c WHERE c.id=doc.customer_id
      AND public.bizflow_app_import_phone(CASE WHEN NULLIF(btrim(c.phone),'') IS NULL
        THEN c.phone_mainland ELSE c.phone END)=candidate
  ) OR EXISTS (
    SELECT 1 FROM public.customers c WHERE c.id<>doc.customer_id
      AND (public.bizflow_app_import_phone(c.phone)=candidate
        OR public.bizflow_app_import_phone(c.phone_mainland)=candidate)
  ) OR EXISTS (
    SELECT 1 FROM public.invoices i WHERE i.app_order_phone=candidate
      AND i.customer_id IS DISTINCT FROM doc.customer_id
  ) OR EXISTS (
    SELECT 1 FROM public.app_order_claims c WHERE c.invoice_id=invoice
  ) OR EXISTS (
    SELECT 1 FROM public.app_product_registrations r WHERE r.invoice_id=invoice
      OR (r.source='manual' AND r.status IN ('pending','confirmed')
          AND public.bizflow_app_ref_key(r.order_ref)=public.bizflow_app_ref_key(doc.invoice_number::text))
  ) THEN RETURN; END IF;

  IF doc.status='Paid' THEN
    UPDATE public.invoices SET app_order_phone=candidate
      WHERE id=invoice AND app_order_phone IS NULL;
  ELSIF first_contact AND doc.status='Unpaid' THEN
    INSERT INTO bizflow_order_private.pending_contacts(invoice_id,customer_id,phone)
      VALUES(invoice,doc.customer_id,candidate) ON CONFLICT DO NOTHING;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION bizflow_order_private.sync_contact(text,boolean,text)
  FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
