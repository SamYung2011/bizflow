BEGIN;
SET LOCAL lock_timeout='3s';

-- Do not substitute the import timestamp when an invoice has no issue date.
CREATE OR REPLACE FUNCTION public.bizflow_app_invoice_lines(p_invoice_id text)
RETURNS TABLE("position" integer, name text, quantity numeric, product_id uuid, kind text, warranty_ends_on date)
LANGUAGE sql STABLE SET search_path = '' AS $function$
  SELECT line.position::integer, line.item->>'name', quantity.value, product.id, product.app_product_kind,
    CASE WHEN warranty.months > 0 THEN COALESCE(
      renewal.new_end,
      public.bizflow_add_months_clamped(invoice.date, warranty.months)
    ) END
  FROM public.invoices AS invoice
  CROSS JOIN LATERAL jsonb_array_elements(public.bizflow_jsonb_array(invoice.items)) WITH ORDINALITY AS line(item, position)
    CROSS JOIN LATERAL (
      SELECT CASE WHEN line.item->>'qty' ~ '^[0-9]{1,8}(\.[0-9]{1,4})?$'
        THEN (line.item->>'qty')::numeric ELSE 1 END AS value
    ) AS quantity
    JOIN public.products AS product ON product.id = public.bizflow_app_line_product(line.item)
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
    WHERE invoice.id = p_invoice_id AND NULLIF(btrim(line.item->>'name'), '') IS NOT NULL AND quantity.value > 0
      AND product.app_product_kind IS NOT NULL;
$function$;

-- Internal lookup only. A customer-supplied reference is not proof of ownership.
-- No invoice details are returned to an App caller before staff verification.
CREATE OR REPLACE FUNCTION bizflow_order_private.review_terms(r public.app_product_registrations)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE
  ref text := public.bizflow_app_ref_key(r.order_ref);
  doc record;
  line_count integer;
  coverage date;
BEGIN
  IF ref ~ '^[0-9]{1,10}$' THEN
    SELECT id, date, status INTO doc FROM public.invoices
      WHERE invoice_number = ref::bigint;
    IF FOUND THEN
      IF doc.status='Unpaid' THEN RETURN jsonb_build_object('mode','unpaid'); END IF;
      SELECT count(*), min(l.warranty_ends_on) INTO line_count, coverage
        FROM public.bizflow_app_invoice_lines(doc.id) l WHERE l.kind=r.kind;
      IF doc.status IS DISTINCT FROM 'Paid' OR doc.date IS NULL OR doc.date > public.bizflow_app_care_today()
         OR line_count <> 1 OR coverage IS NULL THEN
        RETURN jsonb_build_object('mode','blocked');
      END IF;
      RETURN jsonb_build_object('mode','invoice','purchaseDate',doc.date,'warrantyEndsOn',coverage);
    END IF;
  END IF;
  RETURN jsonb_build_object('mode','receipt');
END
$$;
REVOKE ALL ON FUNCTION bizflow_order_private.review_terms(public.app_product_registrations)
  FROM PUBLIC, anon, authenticated, service_role;

-- PostgREST computed column. Look up the actual pending row, ignoring any
-- fields passed in by a caller other than the registration id.
CREATE OR REPLACE FUNCTION public.app_review_terms(r public.app_product_registrations)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT bizflow_order_private.review_terms(a) FROM public.app_product_registrations a
    WHERE public.has_bizflow_main_access() AND a.id=r.id AND a.source='manual' AND a.status='pending';
$$;
REVOKE ALL ON FUNCTION public.app_review_terms(public.app_product_registrations)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.app_review_terms(public.app_product_registrations) TO authenticated;

-- A legacy client can still send a date. Discard it at submission. Only the
-- staff review can supply a date from an external receipt. Recalculate at
-- approval so a stale page or a forged expiry cannot change the term.
CREATE OR REPLACE FUNCTION bizflow_order_private.set_review_warranty()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  terms jsonb;
  months integer;
BEGIN
  IF NEW.source <> 'manual' THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status='pending' THEN
      NEW.purchase_date := NULL;
      NEW.warranty_ends_on := NULL;
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'pending' OR NEW.status <> 'confirmed' THEN
    NEW.purchase_date := OLD.purchase_date;
    RETURN NEW;
  END IF;
  terms := bizflow_order_private.review_terms(OLD);
  IF terms->>'mode'='invoice' THEN
    NEW.purchase_date := (terms->>'purchaseDate')::date;
    NEW.warranty_ends_on := (terms->>'warrantyEndsOn')::date;
  ELSIF terms->>'mode'='receipt' THEN
    SELECT k.warranty_months INTO months FROM public.app_product_kinds k WHERE k.kind=OLD.kind;
    IF NEW.purchase_date IS NULL OR NEW.purchase_date > public.bizflow_app_care_today() OR COALESCE(months,0)<=0 THEN
      RAISE EXCEPTION 'Verify the original receipt date and product coverage';
    END IF;
    NEW.warranty_ends_on := public.bizflow_add_months_clamped(NEW.purchase_date, months);
  ELSE
    RAISE EXCEPTION 'Invoice cannot be confirmed for this registration';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION bizflow_order_private.set_review_warranty() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS app_review_warranty ON public.app_product_registrations;
CREATE TRIGGER app_review_warranty BEFORE INSERT OR UPDATE OF status, purchase_date, warranty_ends_on
  ON public.app_product_registrations FOR EACH ROW EXECUTE FUNCTION bizflow_order_private.set_review_warranty();
-- Existing staff_registration_review RLS restricts this to a single pending
-- manual review and checks the authenticated reviewer. No App write access.
GRANT UPDATE(purchase_date) ON public.app_product_registrations TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
