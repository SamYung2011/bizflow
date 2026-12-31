BEGIN;
SET LOCAL lock_timeout = '3s';

-- One App registration is keyed by (invoice_id, line_position). Resolve only
-- a single identifiable product per line, even when a bundle includes packaging.
CREATE OR REPLACE FUNCTION public.bizflow_app_line_product(item jsonb)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $function$
DECLARE
  explicit_id text := NULLIF(btrim(item->>'product_id'), '');
  variant text := NULLIF(btrim(item->>'shopify_variant_id'), '');
  label text := lower(btrim(item->>'name'));
  matches uuid[];
  variant_rows integer;
  mapping jsonb;
BEGIN
  -- Never substitute a different product for a stored local ID.
  IF explicit_id IS NOT NULL THEN
    RETURN (SELECT p.id FROM public.products p WHERE p.id::text = explicit_id);
  END IF;

  IF variant IS NOT NULL THEN
    SELECT count(*), array_agg(DISTINCT p.id) FILTER (WHERE p.app_product_kind IS NOT NULL AND v.qty > 0)
      INTO variant_rows, matches FROM public.shopify_variant_links v
      LEFT JOIN public.products p ON p.id = v.bizflow_product_id
      WHERE v.shopify_variant_id = variant;
    IF variant_rows > 0 THEN
      RETURN CASE WHEN cardinality(matches) = 1 THEN matches[1] END;
    END IF;
  END IF;

  -- Keep the original unique-name match for legacy invoices.
  SELECT array_agg(p.id) INTO matches FROM public.products p WHERE lower(btrim(p.name)) = label;
  IF matches IS NOT NULL THEN
    RETURN CASE WHEN cardinality(matches) = 1 THEN matches[1] END;
  END IF;

  -- Older imports may have no variant ID. Never guess from a substring or
  -- use a pending mapping. Different aliases with the same folded name are ambiguous.
  SELECT CASE WHEN count(*) = 1 THEN (jsonb_agg(a.products) FILTER
      (WHERE a.verified IS TRUE AND a.skip IS NOT TRUE))->0 END
    INTO mapping FROM public.line_item_aliases a WHERE lower(btrim(a.alias_name)) = label;
  SELECT array_agg(DISTINCT p.id) INTO matches
    FROM jsonb_array_elements(public.bizflow_jsonb_array(mapping)) component
    JOIN public.products p ON p.id::text = component->>'product_id'
    WHERE p.app_product_kind IS NOT NULL AND
      (component->>'qty' IS NULL OR component->>'qty' ~ '^[1-9][0-9]*$');
  RETURN CASE WHEN cardinality(matches) = 1 THEN matches[1] END;
END;
$function$;

REVOKE ALL ON FUNCTION public.bizflow_app_line_product(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_line_product(jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.bizflow_app_invoice_lines(p_invoice_id text)
RETURNS TABLE("position" integer, name text, quantity numeric, product_id uuid, kind text, warranty_ends_on date)
LANGUAGE sql STABLE SET search_path = '' AS $function$
  SELECT line.position::integer, line.item->>'name', quantity.value, product.id, product.app_product_kind,
    CASE WHEN warranty.months > 0 THEN COALESCE(
      renewal.new_end,
      public.bizflow_add_months_clamped(COALESCE(invoice.date, invoice.created_at::date), warranty.months)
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

-- The app, printed document and staff UI use different forms of one number.
-- Compare on the numeric part for conflict checks; keep the submitted text for staff.
CREATE OR REPLACE FUNCTION public.bizflow_app_ref_key(ref text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
  SELECT CASE WHEN parts IS NULL THEN NULLIF(v,'')
    ELSE COALESCE(NULLIF(ltrim(parts[1],'0'),''),'0') END
  FROM (SELECT lower(btrim(ref)) AS v) trimmed
  CROSS JOIN LATERAL (SELECT regexp_match(v,
    '^(?:dc[[:space:]]*-?[[:space:]]*#?|#)?[[:space:]]*([0-9]+)$') AS parts) parsed;
$$;
-- Staff maintain the expression index when reviewing a receipt. This only formats the input.
REVOKE ALL ON FUNCTION public.bizflow_app_ref_key(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bizflow_app_ref_key(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.bizflow_app_product_manual(
  p_account_key uuid,p_phone text,p_kind text,p_purchase_phone text,p_purchase_date date,
  p_channel text,p_order_ref text,p_proof_path text,p_submission_id uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  category public.app_product_kinds%ROWTYPE;
  registration public.app_product_registrations%ROWTYPE;
BEGIN
  SELECT * INTO registration FROM public.app_product_registrations
    WHERE account_key=p_account_key AND submission_id=p_submission_id;
  IF NOT FOUND THEN
    SELECT * INTO category FROM public.app_product_kinds WHERE kind=p_kind AND active;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','invalid_kind'); END IF;
    IF EXISTS (SELECT 1 FROM public.invoices i JOIN public.app_order_claims c ON c.invoice_id=i.id
      JOIN public.app_product_registrations r ON r.invoice_id=i.id AND r.source='order' AND r.status='confirmed'
      WHERE public.bizflow_app_ref_key(i.invoice_number::text) = public.bizflow_app_ref_key(p_order_ref)
        AND c.account_key<>p_account_key) THEN RETURN jsonb_build_object('conflict',true); END IF;
    INSERT INTO public.app_product_registrations(account_key,account_phone,submission_id,source,kind,product_name,
      channel,purchase_date,order_ref,purchase_phone,proof_path)
    VALUES(p_account_key,p_phone,p_submission_id,'manual',p_kind,category.name_zh_hant,p_channel,p_purchase_date,
      NULLIF(btrim(p_order_ref),''),p_purchase_phone,p_proof_path)
    ON CONFLICT (account_key,submission_id) DO NOTHING RETURNING * INTO registration;
    IF NOT FOUND THEN
      SELECT * INTO STRICT registration FROM public.app_product_registrations
        WHERE account_key=p_account_key AND submission_id=p_submission_id;
    END IF;
  END IF;
  RETURN jsonb_build_object('id',registration.id,'status',registration.status,'expectedWarrantyEndsOn',
    public.expected_warranty_ends_on(registration),'proofPath',registration.proof_path);
END;
$$;

COMMIT;
