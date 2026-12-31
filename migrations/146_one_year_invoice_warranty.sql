-- 146: Basic cover is determined by the issue date, including existing orders.
-- No changes to invoice JSON, catalogue defaults, reviewed evidence or extensions.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL search_path = pg_catalog, public;

-- NULL means the original product / invoice terms still apply.
CREATE OR REPLACE FUNCTION public.bizflow_fixed_warranty_months(p_purchase_date date)
RETURNS integer LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER AS $$
  SELECT CASE WHEN p_purchase_date >= DATE '2026-11-19' THEN 12 END;
$$;

CREATE OR REPLACE FUNCTION public.bizflow_invoice_warranty_months(p_purchase_date date, p_original_months integer)
RETURNS integer LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER AS $$
  SELECT CASE WHEN p_original_months > 0
    THEN coalesce(public.bizflow_fixed_warranty_months(p_purchase_date), p_original_months)
    ELSE p_original_months END;
$$;
REVOKE ALL ON FUNCTION public.bizflow_fixed_warranty_months(date),
  public.bizflow_invoice_warranty_months(date,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bizflow_fixed_warranty_months(date),
  public.bizflow_invoice_warranty_months(date,integer) TO authenticated, service_role;

-- Wrap only the resolved month expression in the three independent staff RPCs
-- (108, 119, 131). Preserve their access gates, bounded reads and renewal overlays.
-- Abort the entire migration on definition drift instead of silently missing a page.
DO $staff$
DECLARE
  target regprocedure;
  definition text;
  before_case constant text := 'COALESCE(product_by_id.id, product_by_name.id) AS resolved_product_id,';
  after_case constant text := 'END AS warranty_months';
  wrapper constant text := 'public.bizflow_invoice_warranty_months(invoice.order_date,';
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'public.bizflow_warranty_page(text,text,date,date,integer,integer)'::regprocedure,
    'public.bizflow_customer_detail(uuid)'::regprocedure,
    'public.bizflow_home_dashboard(uuid)'::regprocedure
  ] LOOP
    definition := pg_get_functiondef(target);
    IF strpos(definition, wrapper) > 0 THEN CONTINUE; END IF;
    IF cardinality(string_to_array(definition, before_case)) <> 2
       OR cardinality(string_to_array(definition, after_case)) <> 2
       OR strpos(definition, 'invoice.order_date AS purchase_date') = 0
       OR strpos(definition, before_case) >= strpos(definition, after_case) THEN
      RAISE EXCEPTION 'Unexpected warranty expression in %', target;
    END IF;
    definition := replace(definition, before_case, before_case || chr(10) || '      ' || wrapper);
    EXECUTE replace(definition, after_case, 'END) AS warranty_months');
  END LOOP;
END
$staff$;

-- Keep the security-invoker export in sync with the paged reads.
CREATE OR REPLACE VIEW public.bizflow_warranty_rows
WITH (security_invoker = true)
AS
WITH ranked AS (
  SELECT i.*,
         row_number() OVER (
           PARTITION BY COALESCE(i.invoice_number::text, i.id::text)
           ORDER BY i.created_at ASC, i.id ASC
         ) AS duplicate_rank
  FROM public.invoices AS i
  WHERE i.items IS NOT NULL AND i.date IS NOT NULL
), deduped AS (
  SELECT * FROM ranked WHERE duplicate_rank = 1
), lines AS (
  SELECT i.id AS invoice_id, i.invoice_number, i.customer_id, i.date AS purchase_date,
         line.value AS item, line.position
  FROM deduped AS i
  CROSS JOIN LATERAL jsonb_array_elements(public.bizflow_jsonb_array(i.items)) WITH ORDINALITY AS line(value, position)
  WHERE COALESCE(line.value->>'name', '') <> ''
    AND COALESCE(line.value->>'name', '') !~* '運費|郵費|shipping|freight|防水盒|防水袋|押金|手續費'
), resolved AS (
  SELECT lines.*,
         product.id AS resolved_product_id,
         public.bizflow_invoice_warranty_months(lines.purchase_date,
           COALESCE(NULLIF(lines.item->>'warranty_months', '')::integer, product.warranty_months, 0)) AS warranty_months
  FROM lines
  LEFT JOIN LATERAL (
    SELECT p.id, p.warranty_months
    FROM public.products AS p
    WHERE p.id::text = COALESCE(lines.item->>'product_id', '')
       OR lower(regexp_replace(p.name, '\s+-\s+Default Title$', '', 'i')) =
          lower(regexp_replace(COALESCE(lines.item->>'name', ''), '\s+-\s+Default Title$', '', 'i'))
    ORDER BY (p.id::text = COALESCE(lines.item->>'product_id', '')) DESC, p.id
    LIMIT 1
  ) AS product ON true
), effective AS (
  SELECT resolved.*,
         renewal.months AS renewal_months,
         renewal.paid_at AS renewal_paid_at,
         renewal.previous_end AS renewal_previous_end,
         renewal.new_end AS renewal_new_end,
         COALESCE(
           renewal.new_end,
           public.bizflow_add_months_clamped(resolved.purchase_date, resolved.warranty_months)
         ) AS expiry
  FROM resolved
  LEFT JOIN LATERAL (
    SELECT r.months, r.paid_at, r.previous_end, r.new_end
    FROM public.warranty_renewals AS r
    WHERE r.invoice_id = resolved.invoice_id
      AND r.product_id = resolved.resolved_product_id
    ORDER BY r.created_at DESC, r.id DESC
    LIMIT 1
  ) AS renewal ON true
  WHERE resolved.warranty_months > 0
)
SELECT effective.invoice_id,
       effective.resolved_product_id AS product_id,
       effective.customer_id,
       CASE WHEN effective.invoice_number IS NULL THEN '#' || left(effective.invoice_id::text, 8) ELSE '#' || effective.invoice_number::text END AS no,
       COALESCE(effective.item->>'name', '—') AS product,
       COALESCE(NULLIF(customer.name, ''), '—') AS customer,
       COALESCE(customer.phone, '') AS phone,
       effective.purchase_date,
       effective.expiry,
       effective.warranty_months,
       effective.renewal_months,
       effective.renewal_paid_at,
       effective.renewal_previous_end,
       effective.renewal_new_end
FROM effective
LEFT JOIN public.customers AS customer ON customer.id = effective.customer_id;

-- Only the first previous_end is based on the invoice. Subsequent renewals
-- still follow the latest paid record and keep their own 12/24 month terms.
CREATE OR REPLACE FUNCTION public.apply_warranty_renewal()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_invoice public.invoices%ROWTYPE;
  v_product public.products%ROWTYPE;
  v_items jsonb;
  v_item jsonb;
  v_line_months integer;
  v_previous_end date;
BEGIN
  IF NOT public.has_bizflow_main_access() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Warranty renewal permission required';
  END IF;
  IF NEW.months IS NULL OR NEW.months NOT IN (12, 24) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Warranty renewal months must be 12 or 24';
  END IF;
  IF NEW.paid_at IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Warranty renewal payment date is required';
  END IF;
  IF NEW.invoice_id IS NULL OR NEW.product_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Warranty renewal invoice and product are required';
  END IF;

  -- 鎖發票可讓同一張單的並發續保串行化；後到者會看見先到者的 new_end。
  SELECT * INTO v_invoice
  FROM public.invoices
  WHERE id = NEW.invoice_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Warranty invoice not found';
  END IF;
  IF v_invoice.customer_id IS NULL OR v_invoice.date IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Warranty invoice is incomplete';
  END IF;
  IF NEW.paid_at < v_invoice.date::date THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Warranty renewal payment date cannot be earlier than invoice date';
  END IF;

  SELECT * INTO v_product
  FROM public.products
  WHERE id = NEW.product_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Warranty product not found';
  END IF;

  v_items := COALESCE(to_jsonb(v_invoice.items), '[]'::jsonb);
  IF jsonb_typeof(v_items) = 'object' AND v_items ? 'root' THEN
    v_items := v_items->'root';
  ELSIF jsonb_typeof(v_items) = 'object' THEN
    v_items := jsonb_build_array(v_items);
  END IF;
  IF jsonb_typeof(v_items) <> 'array' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Warranty invoice items are invalid';
  END IF;

  SELECT line.item INTO v_item
  FROM jsonb_array_elements(v_items) WITH ORDINALITY AS line(item, position)
  WHERE NULLIF(btrim(line.item->>'product_id'), '') = NEW.product_id::text
     OR lower(btrim(regexp_replace(COALESCE(line.item->>'name', ''), '[[:space:]]+-[[:space:]]+Default Title$', '', 'i')))
        = lower(btrim(regexp_replace(COALESCE(v_product.name, ''), '[[:space:]]+-[[:space:]]+Default Title$', '', 'i')))
  ORDER BY CASE WHEN NULLIF(btrim(line.item->>'product_id'), '') = NEW.product_id::text THEN 0 ELSE 1 END,
           line.position
  LIMIT 1;

  IF v_item IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Warranty product is not present on the invoice';
  END IF;

  v_line_months := CASE
    WHEN COALESCE(v_item->>'warranty_months', '') ~ '^[0-9]+$' THEN (v_item->>'warranty_months')::integer
    ELSE COALESCE(v_product.warranty_months, 0)::integer
  END;
  IF v_line_months <= 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Warranty product has no warranty term';
  END IF;

  SELECT renewal.new_end INTO v_previous_end
  FROM public.warranty_renewals AS renewal
  WHERE renewal.invoice_id = NEW.invoice_id
    AND renewal.product_id = NEW.product_id
  ORDER BY renewal.created_at DESC, renewal.id DESC
  LIMIT 1;

  NEW.customer_id := v_invoice.customer_id;
  NEW.previous_end := COALESCE(
    v_previous_end,
    public.bizflow_add_months_clamped(v_invoice.date,
      public.bizflow_invoice_warranty_months(v_invoice.date, v_line_months))
  );
  NEW.new_end := (NEW.paid_at + make_interval(months => NEW.months))::date;
  NEW.created_by := auth.uid();

  RETURN NEW;
END;
$$;

-- App order search, product registration, review preview and Care all
-- consume the same dated invoice line. Missing invoice dates stay missing.
CREATE OR REPLACE FUNCTION public.bizflow_app_invoice_lines(p_invoice_id text)
RETURNS TABLE("position" integer, name text, quantity numeric, product_id uuid, kind text, warranty_ends_on date)
LANGUAGE sql STABLE SET search_path = '' AS $function$
  SELECT line.position::integer, line.item->>'name', quantity.value, product.id, product.app_product_kind,
    CASE WHEN warranty.months > 0 THEN COALESCE(
      renewal.new_end,
      public.bizflow_add_months_clamped(invoice.date,
        public.bizflow_invoice_warranty_months(invoice.date, warranty.months))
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

-- External receipts use only the original date verified by staff.
CREATE OR REPLACE FUNCTION public.expected_warranty_ends_on(r public.app_product_registrations)
RETURNS date LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT public.bizflow_add_months_clamped(r.purchase_date,
    public.bizflow_invoice_warranty_months(r.purchase_date, k.warranty_months))
  FROM public.app_product_kinds k WHERE k.kind=r.kind AND k.warranty_months > 0;
$$;

CREATE OR REPLACE FUNCTION bizflow_order_private.set_review_warranty()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  terms jsonb;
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
    NEW.warranty_ends_on := public.expected_warranty_ends_on(NEW);
    IF NEW.purchase_date IS NULL OR NEW.purchase_date > public.bizflow_app_care_today() OR NEW.warranty_ends_on IS NULL THEN
      RAISE EXCEPTION 'Verify the original receipt date and product coverage';
    END IF;
  ELSE
    RAISE EXCEPTION 'Invoice cannot be confirmed for this registration';
  END IF;
  RETURN NEW;
END
$$;

-- Confirmed manual registrations retain their original evidence. Apply the
-- new base on read as well, without claiming an invoice from a receipt number.
-- A previously approved paid renewal can only keep its exact recorded expiry.
CREATE OR REPLACE FUNCTION public.bizflow_app_base_warranty_end(r public.app_product_registrations)
RETURNS date LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT CASE
    WHEN r.source='order' THEN (SELECT l.warranty_ends_on FROM public.bizflow_app_invoice_lines(r.invoice_id) l
                                WHERE l.position=r.line_position)
    WHEN r.status<>'confirmed' THEN public.expected_warranty_ends_on(r)
    WHEN term.ends_on IS NULL OR term.ends_on = r.warranty_ends_on THEN r.warranty_ends_on
    WHEN EXISTS (
      SELECT 1 FROM public.invoices i
      JOIN public.warranty_renewals w ON w.invoice_id=i.id AND w.new_end=r.warranty_ends_on
      JOIN public.products p ON p.id=w.product_id AND p.app_product_kind=r.kind
      WHERE i.invoice_number::text=public.bizflow_app_ref_key(r.order_ref)
        AND i.date=r.purchase_date AND i.status='Paid'
    ) THEN r.warranty_ends_on
    ELSE term.ends_on
  END
  FROM (SELECT public.bizflow_add_months_clamped(r.purchase_date,
          public.bizflow_fixed_warranty_months(r.purchase_date)) AS ends_on) term;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
