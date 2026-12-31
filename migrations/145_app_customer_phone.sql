BEGIN;
SET LOCAL lock_timeout = '3s';

-- A match never writes an invoice or changes its payment status. The receipt proof
-- lives separately from the paid claim so an unpaid invoice can be viewed safely.
CREATE TABLE IF NOT EXISTS bizflow_order_private.invoice_verifications (
  invoice_id text NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  account_key uuid NOT NULL, phone text NOT NULL,
  customer_id uuid, invoice_number text NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (invoice_id, account_key)
);
CREATE TABLE IF NOT EXISTS bizflow_order_private.invoice_limits (
  phone text PRIMARY KEY, failures timestamptz[] NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS bizflow_order_private.lookup_disabled (
  invoice_id text PRIMARY KEY REFERENCES public.invoices(id) ON DELETE CASCADE
);
REVOKE ALL ON bizflow_order_private.invoice_verifications, bizflow_order_private.invoice_limits,
  bizflow_order_private.lookup_disabled FROM PUBLIC, anon, authenticated, service_role;

-- An intentional clear by staff must not silently re-enable contact matching.
CREATE OR REPLACE FUNCTION bizflow_order_private.invalidate_lookup()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_ARGV[0]='phone' THEN
    IF NEW.app_order_phone IS NULL THEN
      INSERT INTO bizflow_order_private.lookup_disabled VALUES(NEW.id) ON CONFLICT DO NOTHING;
    ELSE
      DELETE FROM bizflow_order_private.lookup_disabled WHERE invoice_id=NEW.id;
    END IF;
  END IF;
  DELETE FROM bizflow_order_private.invoice_verifications WHERE invoice_id=NEW.id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION bizflow_order_private.invalidate_lookup() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS app_lookup_phone_changed ON public.invoices;
CREATE TRIGGER app_lookup_phone_changed AFTER UPDATE OF app_order_phone ON public.invoices
  FOR EACH ROW WHEN (OLD.app_order_phone IS DISTINCT FROM NEW.app_order_phone)
  EXECUTE FUNCTION bizflow_order_private.invalidate_lookup('phone');
DROP TRIGGER IF EXISTS app_lookup_identity_changed ON public.invoices;
CREATE TRIGGER app_lookup_identity_changed AFTER UPDATE OF customer_id,invoice_number ON public.invoices
  FOR EACH ROW WHEN (OLD.customer_id IS DISTINCT FROM NEW.customer_id OR
                     OLD.invoice_number IS DISTINCT FROM NEW.invoice_number)
  EXECUTE FUNCTION bizflow_order_private.invalidate_lookup('invoice');

-- Normalize the same HK, mainland and explicitly international formats as the order form.
CREATE OR REPLACE FUNCTION public.bizflow_app_contact_phone(raw text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path='' AS $$
  SELECT COALESCE(public.bizflow_app_import_phone(raw),
    CASE WHEN international ~ '^\+[1-9][0-9]{7,14}$' AND international !~ '^\+(852|86)'
      THEN international END)
  FROM (SELECT regexp_replace(regexp_replace(btrim(raw), E'[ \t()-]','','g'),'^00','+') AS international) x;
$$;
REVOKE ALL ON FUNCTION public.bizflow_app_contact_phone(text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bizflow_app_contact_phone(text) TO authenticated,service_role;
CREATE INDEX IF NOT EXISTS app_lookup_main_idx ON public.customers(public.bizflow_app_contact_phone(phone));
CREATE INDEX IF NOT EXISTS app_lookup_alt_idx ON public.customers(public.bizflow_app_contact_phone(phone_mainland));
CREATE INDEX IF NOT EXISTS app_lookup_customer_idx ON public.invoices(customer_id) WHERE status IN ('Paid','Unpaid');

-- A phone on several rows belonging to ONE profile is not a shared phone.
-- Count alternate contacts and explicitly assigned invoice numbers too. Each
-- proof unlocks a single invoice for the verified account, never the profile.
CREATE OR REPLACE FUNCTION public.bizflow_app_phone_matches(p_account_key uuid,p_phone text)
RETURNS TABLE(invoice_id text, needs_reference boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  WITH contacts AS MATERIALIZED (
    SELECT c.id, COALESCE(public.bizflow_app_contact_phone(c.phone),
                         public.bizflow_app_contact_phone(c.phone_mainland)) AS preferred
    FROM public.customers c
    WHERE public.bizflow_app_contact_phone(c.phone)=p_phone
       OR public.bizflow_app_contact_phone(c.phone_mainland)=p_phone
  ), owners AS (
    SELECT c.id::text AS owner FROM contacts c
    UNION SELECT COALESCE(i.customer_id::text,'invoice:'||i.id)
      FROM public.invoices i WHERE i.app_order_phone=p_phone
  ), candidates AS (
    SELECT i.id, i.customer_id, i.invoice_number, i.app_order_phone
      FROM public.invoices i WHERE i.status IN ('Paid','Unpaid') AND i.app_order_phone=p_phone
    UNION ALL
    SELECT i.id, i.customer_id, i.invoice_number, i.app_order_phone
      FROM contacts c JOIN public.invoices i ON i.customer_id=c.id
    WHERE i.status IN ('Paid','Unpaid') AND i.app_order_phone IS NULL AND c.preferred=p_phone
      AND NOT EXISTS (SELECT FROM bizflow_order_private.lookup_disabled b WHERE b.invoice_id=i.id)
      AND NOT EXISTS (SELECT FROM public.app_order_phone_backfill_202612 b WHERE b.invoice_id=i.id)
  )
  SELECT i.id, ((SELECT count(*)>1 FROM owners) AND proof.invoice_id IS NULL)
    FROM candidates i
    LEFT JOIN bizflow_order_private.invoice_verifications proof
      ON proof.invoice_id=i.id AND proof.account_key=p_account_key AND proof.phone=p_phone
        AND proof.customer_id IS NOT DISTINCT FROM i.customer_id AND proof.invoice_number=i.invoice_number::text
    LEFT JOIN public.app_order_claims claim ON claim.invoice_id=i.id
    WHERE p_account_key IS NOT NULL AND p_phone ~ '^\+[1-9][0-9]{7,14}$'
      AND (claim.disputed_at IS NULL OR
        (claim.reviewed_at IS NOT NULL AND claim.matched_phone<>p_phone AND i.app_order_phone=p_phone))
      AND (claim.matched_phone IS NULL OR claim.matched_phone=p_phone OR i.app_order_phone=p_phone);
$$;
REVOKE ALL ON FUNCTION public.bizflow_app_phone_matches(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_phone_matches(uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.bizflow_app_verify_invoice(p_account_key uuid,p_phone text,p_reference text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  ref text;
  attempts timestamptz[];
  target text;
  accepted boolean;
BEGIN
  IF p_account_key IS NULL OR p_phone IS NULL OR p_phone !~ '^\+[1-9][0-9]{7,14}$'
     OR p_reference IS NULL OR length(p_reference)>40 THEN RETURN '{"verified":false}'; END IF;
  ref := public.bizflow_app_ref_key(p_reference);
  IF ref IS NULL OR ref !~ '^[0-9]{1,18}$' THEN RETURN '{"verified":false}'; END IF;
  -- Serialize guesses per verified number, even across sessions. Never store guesses.
  INSERT INTO bizflow_order_private.invoice_limits(phone) VALUES(p_phone) ON CONFLICT DO NOTHING;
  SELECT failures INTO attempts FROM bizflow_order_private.invoice_limits WHERE phone=p_phone FOR UPDATE;
  attempts := ARRAY(SELECT t FROM unnest(attempts) t WHERE t>now()-interval '24 hours');
  IF cardinality(attempts)>=12 OR
      (SELECT count(*) FROM unnest(attempts) t WHERE t>now()-interval '15 minutes')>=5 THEN
    RETURN '{"verified":false,"rateLimited":true}';
  END IF;

  SELECT CASE WHEN count(*)=1 THEN min(i.id) END INTO target
  FROM public.bizflow_app_phone_matches(p_account_key,p_phone) m
  JOIN public.invoices i ON i.id=m.invoice_id
  WHERE i.invoice_number::text=ref;
  IF target IS NOT NULL THEN
    PERFORM 1 FROM public.invoices WHERE id=target FOR SHARE;
    INSERT INTO bizflow_order_private.invoice_verifications(invoice_id,account_key,phone,customer_id,invoice_number)
      SELECT i.id,p_account_key,p_phone,i.customer_id,i.invoice_number::text
      FROM public.bizflow_app_phone_matches(p_account_key,p_phone) m JOIN public.invoices i ON i.id=m.invoice_id
      WHERE i.id=target AND i.invoice_number::text=ref
    ON CONFLICT(invoice_id,account_key) DO UPDATE SET phone=EXCLUDED.phone,customer_id=EXCLUDED.customer_id,
      invoice_number=EXCLUDED.invoice_number,verified_at=now();
    accepted := FOUND;
  END IF;
  IF accepted THEN RETURN '{"verified":true}'; END IF;
  UPDATE bizflow_order_private.invoice_limits SET failures=array_append(attempts,now()) WHERE phone=p_phone;
  RETURN '{"verified":false}';
END;
$$;
REVOKE ALL ON FUNCTION public.bizflow_app_verify_invoice(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_verify_invoice(uuid,text,text) TO service_role;

-- All customer-facing reads and writes recheck the same eligibility.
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
  WHERE invoice.id IN (SELECT m.invoice_id FROM public.bizflow_app_phone_matches(p_account_key,p_phone) m WHERE NOT m.needs_reference) AND invoice.status = 'Paid'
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
    AND claim.invoice_id IN (SELECT m.invoice_id FROM public.bizflow_app_phone_matches(p_account_key,p_phone) m WHERE NOT m.needs_reference)
    AND EXISTS (SELECT 1 FROM public.invoices i WHERE i.id=claim.invoice_id AND i.status='Paid')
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
  WHERE invoice.id IN (SELECT m.invoice_id FROM public.bizflow_app_phone_matches(p_account_key,p_phone) m WHERE NOT m.needs_reference) AND (invoice.status='Unpaid' OR (invoice.status='Paid' AND EXISTS(
    SELECT 1 FROM public.app_order_claims c WHERE c.invoice_id=invoice.id AND c.account_key=p_account_key
      AND c.matched_phone=p_phone AND c.disputed_at IS NULL)));
  RETURN orders;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bizflow_app_invoice_owned(p_account_key uuid, p_phone text, p_invoice_id text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.invoices i JOIN public.app_order_claims c ON c.invoice_id = i.id
    WHERE i.id = p_invoice_id AND i.status = 'Paid' AND i.id IN (SELECT m.invoice_id FROM public.bizflow_app_phone_matches(p_account_key,p_phone) m WHERE NOT m.needs_reference)
      AND c.account_key = p_account_key AND c.matched_phone = p_phone AND c.disputed_at IS NULL
  );
$$;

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
          AND invoice.id IN (SELECT m.invoice_id FROM public.bizflow_app_phone_matches(p_account_key,p_phone) m WHERE NOT m.needs_reference) AND invoice.status = 'Paid'
      )
    RETURNING claim.invoice_id
  )
  , removed AS (
    UPDATE public.app_product_registrations SET status='removed' WHERE source='order'
      AND account_key=p_account_key AND invoice_id IN (SELECT invoice_id FROM reported)
  )
  SELECT EXISTS (SELECT 1 FROM reported);
$function$;

CREATE OR REPLACE FUNCTION public.bizflow_app_product_confirm(p_account_key uuid,p_phone text,p_invoice_id text,p_positions integer[])
RETURNS jsonb LANGUAGE sql SET search_path='' AS $$
  WITH eligible AS (
    SELECT invoice.id FROM public.app_order_claims claim JOIN public.invoices invoice ON invoice.id=claim.invoice_id
    WHERE invoice.id=p_invoice_id AND claim.account_key=p_account_key AND claim.matched_phone=p_phone
      AND invoice.status='Paid' AND invoice.id IN (SELECT m.invoice_id FROM public.bizflow_app_phone_matches(p_account_key,p_phone) m WHERE NOT m.needs_reference) AND claim.disputed_at IS NULL
    FOR SHARE OF invoice,claim
  ), inserted AS (
    INSERT INTO public.app_product_registrations(account_key,account_phone,source,invoice_id,line_position,kind,product_name,status)
    SELECT p_account_key,p_phone,'order',eligible.id,line.position,line.kind,line.name,'confirmed'
    FROM eligible CROSS JOIN LATERAL public.bizflow_app_invoice_lines(eligible.id) line
    WHERE line.position=ANY(p_positions) ORDER BY line.position ON CONFLICT DO NOTHING RETURNING line_position
  ) SELECT jsonb_build_object('registered',COALESCE(jsonb_agg(line_position ORDER BY line_position),'[]'::jsonb)) FROM inserted;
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
    AND i.status='Paid' AND i.id IN (SELECT m.invoice_id FROM public.bizflow_app_phone_matches(p_account_key,p_phone) m WHERE NOT m.needs_reference) AND NOT public.bizflow_app_line_registered(i.id,l.position);
  RETURN jsonb_build_object('items', public.bizflow_app_product_list(p_account_key,p_phone),'newPurchases',purchases);
END;
$$;

CREATE OR REPLACE FUNCTION public.bizflow_app_product_list(p_account_key uuid,p_phone text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'source',r.source,'kind',r.kind,'productName',r.product_name,
    'needsConnection',coalesce(k.needs_connection,false),'status',r.status,
    'purchaseDate',CASE WHEN r.source='order' THEN coalesce(i.date,i.created_at::date) ELSE r.purchase_date END,
    'warrantyEndsOn',care->'baseEndsOn','invoiceId',r.invoice_id,'invoiceNumber',i.invoice_number::text,
    'orderRef',r.order_ref,'channel',r.channel,'careEligible',EXISTS (
      SELECT 1 FROM public.bizflow_app_care_owned(p_account_key,p_phone) owned WHERE owned.id=r.id),
    'careCoveredUntil',CASE WHEN e.id IS NOT NULL AND (care->>'coveredUntil')::date>(care->>'baseEndsOn')::date
                           THEN care->'coveredUntil' END) ORDER BY r.created_at DESC,r.id),'[]')
  FROM public.app_product_registrations r LEFT JOIN public.app_product_kinds k ON k.kind=r.kind
    LEFT JOIN public.invoices i ON i.id=r.invoice_id
    LEFT JOIN public.app_care_enrollments e ON e.registration_id=r.id AND e.account_key=r.account_key AND e.account_phone=r.account_phone
    CROSS JOIN LATERAL public.bizflow_app_care_state(e,r,public.bizflow_app_care_today()) care
  WHERE r.account_key=p_account_key AND r.account_phone=p_phone AND r.status IN ('pending','confirmed')
    AND (r.source='manual' OR (public.bizflow_app_invoice_owned(p_account_key,p_phone,i.id)));
$$;

CREATE OR REPLACE FUNCTION public.bizflow_app_order_lookup(p_phone text,p_account_key uuid,p_verified_at bigint)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  orders jsonb;
BEGIN
  orders := public.bizflow_app_order_list(p_phone,p_account_key,p_verified_at);
  RETURN jsonb_build_object('items',orders,'needsInvoiceNumber',COALESCE(p_verified_at,0)>0 AND EXISTS (
    SELECT 1 FROM public.bizflow_app_phone_matches(p_account_key,p_phone) m
    JOIN public.invoices i ON i.id=m.invoice_id WHERE m.needs_reference AND i.invoice_number IS NOT NULL
  ));
END;
$$;
REVOKE ALL ON FUNCTION public.bizflow_app_order_lookup(text,uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_order_lookup(text,uuid,bigint) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
