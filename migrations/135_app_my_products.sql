BEGIN;

CREATE OR REPLACE FUNCTION public.bizflow_app_line_registered(p_invoice_id text, p_position integer)
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT EXISTS(SELECT 1 FROM public.app_product_registrations r WHERE r.source='order'
    AND r.status='confirmed' AND r.invoice_id=p_invoice_id AND r.line_position=p_position);
$$;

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

  UPDATE public.app_product_registrations AS reg SET account_key=p_account_key, account_phone=p_phone
  FROM public.app_order_claims AS claim WHERE reg.source='order' AND reg.invoice_id=claim.invoice_id
    AND claim.account_key=p_account_key AND claim.matched_phone=p_phone AND claim.disputed_at IS NULL
    AND (reg.account_key,reg.account_phone) IS DISTINCT FROM (p_account_key,p_phone);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'invoiceId',invoice.id, 'invoiceNumber',COALESCE(invoice.invoice_number::text,''),
    'date',COALESCE(invoice.date,invoice.created_at::date), 'paid',invoice.status='Paid',
    'items',(SELECT COALESCE(jsonb_agg(jsonb_build_object('position',line.position,'name',line.name,
        'quantity',line.quantity,'kind',line.kind,'warrantyEndsOn',line.warranty_ends_on,
        'registered',public.bizflow_app_line_registered(invoice.id,line.position)
      ) ORDER BY line.position),'[]'::jsonb) FROM public.bizflow_app_invoice_lines(invoice.id) line)
  ) ORDER BY COALESCE(invoice.date,invoice.created_at::date) DESC NULLS LAST, invoice.id),'[]'::jsonb)
  INTO orders FROM public.invoices invoice
  WHERE invoice.app_order_phone=p_phone AND (invoice.status='Unpaid' OR (invoice.status='Paid' AND EXISTS(
    SELECT 1 FROM public.app_order_claims c WHERE c.invoice_id=invoice.id AND c.account_key=p_account_key
      AND c.matched_phone=p_phone AND c.disputed_at IS NULL)));
  RETURN orders;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bizflow_app_product_list(p_account_key uuid,p_phone text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',r.id,'source',r.source,'kind',r.kind,'productName',r.product_name,
    'needsConnection',COALESCE(k.needs_connection,false),'status',r.status,
    'purchaseDate',CASE WHEN r.source='order' THEN COALESCE(i.date,i.created_at::date) ELSE r.purchase_date END,
    'warrantyEndsOn',CASE WHEN r.source='order' THEN line.warranty_ends_on WHEN r.status='confirmed' THEN r.warranty_ends_on
      ELSE public.expected_warranty_ends_on(r) END,
    'invoiceId',r.invoice_id,'invoiceNumber',i.invoice_number::text,'orderRef',r.order_ref,'channel',r.channel) ORDER BY r.created_at DESC,r.id),'[]'::jsonb)
  FROM public.app_product_registrations r LEFT JOIN public.app_product_kinds k ON k.kind=r.kind
    LEFT JOIN public.invoices i ON i.id=r.invoice_id LEFT JOIN public.app_order_claims c ON c.invoice_id=i.id
    LEFT JOIN LATERAL public.bizflow_app_invoice_lines(i.id) line ON line.position=r.line_position
  WHERE r.account_key=p_account_key AND r.account_phone=p_phone AND r.status IN ('pending','confirmed')
    AND (r.source='manual' OR (c.account_key=p_account_key AND c.matched_phone=p_phone AND c.disputed_at IS NULL AND i.app_order_phone=p_phone));
$$;

CREATE OR REPLACE FUNCTION public.bizflow_app_my_products(p_account_key uuid,p_phone text,p_verified_at bigint)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE purchases jsonb;
BEGIN
  PERFORM public.bizflow_app_order_list(p_phone,p_account_key,p_verified_at);
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'invoiceId',i.id,'invoiceNumber',i.invoice_number::text,'date',COALESCE(i.date,i.created_at::date),
    'position',l.position,'name',l.name,'kind',l.kind,'warrantyEndsOn',l.warranty_ends_on
  ) ORDER BY COALESCE(i.date,i.created_at::date) DESC NULLS LAST,i.id,l.position),'[]'::jsonb)
  INTO purchases FROM public.app_order_claims c JOIN public.invoices i ON i.id=c.invoice_id
  CROSS JOIN LATERAL public.bizflow_app_invoice_lines(i.id) l
  WHERE c.account_key=p_account_key AND c.matched_phone=p_phone AND c.disputed_at IS NULL
    AND i.status='Paid' AND i.app_order_phone=p_phone AND NOT public.bizflow_app_line_registered(i.id,l.position);
  RETURN jsonb_build_object('items', public.bizflow_app_product_list(p_account_key,p_phone),'newPurchases',purchases);
END;
$$;

REVOKE ALL ON FUNCTION public.bizflow_app_line_registered(text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_line_registered(text,integer) TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_my_products(uuid,text,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_my_products(uuid,text,bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.bizflow_app_invoice_owned(p_account_key uuid, p_phone text, p_invoice_id text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.invoices i JOIN public.app_order_claims c ON c.invoice_id = i.id
    WHERE i.id = p_invoice_id AND i.status = 'Paid' AND i.app_order_phone = p_phone
      AND c.account_key = p_account_key AND c.matched_phone = p_phone AND c.disputed_at IS NULL
  );
$$;

CREATE OR REPLACE FUNCTION public.bizflow_app_invoice_document(p_account_key uuid, p_phone text, p_invoice_id text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object('invoice', to_jsonb(i), 'customer', to_jsonb(c))
  FROM public.invoices i LEFT JOIN public.customers c ON c.id = i.customer_id
  WHERE i.id = p_invoice_id AND public.bizflow_app_invoice_owned(p_account_key, p_phone, i.id);
$$;

REVOKE ALL ON FUNCTION public.bizflow_app_invoice_owned(uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_invoice_owned(uuid,text,text) TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_invoice_document(uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_invoice_document(uuid,text,text) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
