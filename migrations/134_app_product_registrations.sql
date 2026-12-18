BEGIN;

CREATE TABLE IF NOT EXISTS public.app_product_kinds (
  kind text PRIMARY KEY,
  name_zh_hant text NOT NULL, name_zh_hans text NOT NULL, name_en text NOT NULL,
  warranty_months integer, needs_connection boolean NOT NULL DEFAULT false,
  sort integer NOT NULL, active boolean NOT NULL DEFAULT true
);
ALTER TABLE public.app_product_kinds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_product_kinds FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.app_product_kinds TO authenticated;
GRANT ALL ON public.app_product_kinds TO service_role;
DROP POLICY IF EXISTS app_kinds_read ON public.app_product_kinds;
CREATE POLICY app_kinds_read ON public.app_product_kinds FOR SELECT TO authenticated USING (true);
INSERT INTO public.app_product_kinds
  (kind, name_zh_hant, name_zh_hans, name_en, warranty_months, needs_connection, sort, active)
VALUES
  ('dc_adaptor','DC Adaptor','DC Adaptor','DC Adaptor',24,false,1,true),
  ('dc_adaptor_pro','DC Adaptor Pro','DC Adaptor Pro','DC Adaptor Pro',24,true,2,true),
  ('ac_adaptor','GBT–Type 2 AC 轉插','GBT–Type 2 AC 转接器','GBT–Type 2 AC Adaptor',12,false,3,true),
  ('d09','AI Camera D09','AI Camera D09','AI Camera D09',12,true,4,true),
  ('magcar_3','Magcar 3','Magcar 3','Magcar 3',12,false,5,true),
  ('p023','P023 極速充氣泵','P023 极速充气泵','P023 Fast Air Pump',NULL,false,6,true),
  ('cable','充電線','充电线','Charging cable',12,false,7,false),
  ('charger','家用充電樁','家用充电桩','Home charger',24,false,8,false)
ON CONFLICT (kind) DO NOTHING;
UPDATE public.app_product_kinds SET warranty_months=12 WHERE kind='magcar_3' AND warranty_months IS NULL;

ALTER TABLE public.products ADD COLUMN IF NOT EXISTS app_product_kind text REFERENCES public.app_product_kinds(kind);
UPDATE public.products AS product SET app_product_kind = mapping.kind
FROM (VALUES
  ('cc09ab7f-1940-4381-9e9e-7bc145a283c5'::uuid, 'ac_adaptor'),
  ('c2202014-2011-4f30-9f7d-359db3e19acd'::uuid, 'ac_adaptor'),
  ('3343d4c4-2c71-4b69-a19a-7fa188447944'::uuid, 'ac_adaptor'),
  ('1178a308-65c3-4027-b2d8-f5f28547970f'::uuid, 'ac_adaptor'),
  ('fc28a62b-710e-427b-9ad7-f44916e0803b'::uuid, 'ac_adaptor'),
  ('e9884759-3cf1-458e-94df-20e7d90d1273'::uuid, 'ac_adaptor'),
  ('5d97cc76-7438-476d-8c2a-858670f7e3ca'::uuid, 'ac_adaptor'),
  ('582af9c2-fb69-40fd-b7a3-13bab38cdc31'::uuid, 'ac_adaptor'),
  ('ca8951bc-77b2-4ab0-b3e1-e2947e2264ee'::uuid, 'ac_adaptor'),
  ('7043a62d-d553-4bb1-b3d7-42dc9ef9a40c'::uuid, 'ac_adaptor'),
  ('0fbb59e0-5d26-48de-9949-abd3990bfaa7'::uuid, 'ac_adaptor'),
  ('cde6d789-ab44-4acc-84f6-4f880b7b20cd'::uuid, 'ac_adaptor'),
  ('c961e285-052c-4f5b-a8a8-2da8675b8f32'::uuid, 'ac_adaptor'),
  ('888fb841-cabb-4b89-84f2-8fc68daa52da'::uuid, 'ac_adaptor'),
  ('2843be38-c5b6-43bf-9e23-92d307f508dd'::uuid, 'cable'),
  ('d24072e4-606c-4700-a12e-5b29a0ce66a1'::uuid, 'cable'),
  ('a9a366f5-45f0-4d97-842e-3f542889b97c'::uuid, 'cable'),
  ('09c9ead3-a703-4a01-9f37-bc0d3dfab855'::uuid, 'cable'),
  ('7bb7e7e8-2ace-483c-a51a-b2dd44995b9c'::uuid, 'cable'),
  ('d219fa92-d293-480b-b643-bf73d7ce7a52'::uuid, 'cable'),
  ('0ceb26d6-efb8-41aa-8d90-306b849a0c18'::uuid, 'cable'),
  ('f9a2fda2-6b6a-46ff-932b-f94379bf30cd'::uuid, 'cable'),
  ('d1d8085f-5625-407a-9d0a-563929b0d547'::uuid, 'cable'),
  ('4e6cd5d0-fa9e-4ee9-8fa0-3d88b185e41a'::uuid, 'cable'),
  ('be23162d-8cb8-418e-b7c1-f854a4c49c04'::uuid, 'cable'),
  ('03415a1f-e93f-43bc-8523-c2016b755806'::uuid, 'cable'),
  ('f332b31b-e3ea-4e54-a1fb-b2124f36d326'::uuid, 'cable'),
  ('3910f44f-ca94-4188-b5ca-fcf937449082'::uuid, 'cable'),
  ('f2af4f62-24d5-42e2-b8d3-05f648d28f7f'::uuid, 'cable'),
  ('e9714225-9c52-4905-b1ac-1c82730fa5b0'::uuid, 'cable'),
  ('28ffbebf-fd9e-463d-8971-17e7e2ca4110'::uuid, 'cable'),
  ('2698153f-8413-44d6-9f1e-15610b8ff98c'::uuid, 'cable'),
  ('09239762-0c5e-4e2e-a438-287009e32816'::uuid, 'cable'),
  ('98eeea29-4048-4100-bdd3-a9b779e39106'::uuid, 'cable'),
  ('44f31ade-fb07-406d-b774-4bb6147f3fba'::uuid, 'cable'),
  ('0a12420c-8c9e-403a-b1e9-c476b1b04d89'::uuid, 'cable'),
  ('3ff1821b-23a6-4d6d-abd0-0706a0b901c2'::uuid, 'cable'),
  ('2a7051da-3691-46b6-8336-bf4609cb4083'::uuid, 'cable'),
  ('4f764c4a-8fc9-47b3-a3eb-a9c799bc7c7a'::uuid, 'cable'),
  ('a2794b7f-8a05-4f0f-817a-f1171eb740fc'::uuid, 'cable'),
  ('ed932896-5bdb-496a-ac05-456ad163a46b'::uuid, 'cable'),
  ('e913d4ad-2fe2-4c82-b504-f81f9c2b0cfe'::uuid, 'cable'),
  ('eff92f6e-639f-436e-994a-5d9cd29d5e6b'::uuid, 'cable'),
  ('162ef389-6116-4dc3-97ea-2019fa806dde'::uuid, 'd09'),
  ('f08d0e53-a8af-4b61-a1b8-1327360bfac0'::uuid, 'd09'),
  ('5f9719fe-0903-4355-aebd-18d1d0eccc02'::uuid, 'd09'),
  ('28123cfc-17a6-4e1f-b684-78f1482e1e5f'::uuid, 'dc_adaptor'),
  ('2ae44fd2-9632-4895-84b7-40912137fd49'::uuid, 'dc_adaptor'),
  ('37c9a4c1-51d5-4e1a-8fbf-4a624e21c09e'::uuid, 'dc_adaptor'),
  ('bba39d15-4630-4d3a-bf1c-e8ed4aa44ab1'::uuid, 'dc_adaptor'),
  ('da4d1ac7-d11b-48a7-a0e0-833094a35705'::uuid, 'dc_adaptor'),
  ('f53fea2f-4ec1-4c35-b6b1-0972733c77d8'::uuid, 'dc_adaptor'),
  ('6035d0cc-8722-4415-9df7-1559eadc53f8'::uuid, 'dc_adaptor'),
  ('3e477837-c0b7-4fe0-a8c3-c83cd076dca9'::uuid, 'dc_adaptor'),
  ('c8048136-fd03-4577-9875-fcc4cd948913'::uuid, 'dc_adaptor'),
  ('973091ab-4406-4906-98cb-7a7f794c8263'::uuid, 'dc_adaptor'),
  ('5a12a0fc-b2af-42e7-9f62-249ec379b45c'::uuid, 'dc_adaptor'),
  ('6cb18b46-41a3-4737-9aba-00855bda143a'::uuid, 'dc_adaptor'),
  ('74747230-0a96-4afc-9d1c-24fcb740c319'::uuid, 'dc_adaptor'),
  ('5f42d464-f33e-47be-a2fb-75c7eaf6f6d2'::uuid, 'dc_adaptor'),
  ('64e5552b-60ed-42c8-8d34-f82d895d9e37'::uuid, 'dc_adaptor'),
  ('f6cec444-8966-44fe-9c89-b023d84681a3'::uuid, 'dc_adaptor'),
  ('d877bde3-81ee-42a3-a742-ca1449ba041c'::uuid, 'dc_adaptor'),
  ('c028144f-e4f1-4934-88a0-600617e6ece6'::uuid, 'dc_adaptor'),
  ('ba13b193-9f72-4772-9311-d0c76792f269'::uuid, 'dc_adaptor'),
  ('654f4c4f-7fbe-4fd7-81d3-db6c6a58a25b'::uuid, 'dc_adaptor'),
  ('b28f1f4a-c080-4de4-8887-e457d43a60dc'::uuid, 'dc_adaptor'),
  ('08e25388-9625-4f5e-8722-da0ba390ad43'::uuid, 'dc_adaptor'),
  ('35a7a3ff-1182-498f-a037-d32497ea4e4a'::uuid, 'dc_adaptor'),
  ('935aadad-5414-4305-98d4-6d8cfd4dda5e'::uuid, 'dc_adaptor'),
  ('13c2f4ed-a208-4f92-9fd4-8a5bae0de4c0'::uuid, 'dc_adaptor'),
  ('3ab1379c-b41d-4a01-919f-570a1c4d620b'::uuid, 'dc_adaptor'),
  ('e3ef12d2-2dd1-47b6-830d-2e82e7a04847'::uuid, 'dc_adaptor'),
  ('bdda7746-465d-493d-8a89-5e57f6bdaf93'::uuid, 'dc_adaptor'),
  ('74fdb6f1-c039-42b4-a159-48c5dd9c5d91'::uuid, 'dc_adaptor'),
  ('a0c87133-5805-4b38-8fb0-ac179599839f'::uuid, 'dc_adaptor'),
  ('37c31566-8b3c-4ea4-8882-9188fc5de248'::uuid, 'dc_adaptor'),
  ('f4760b84-08f8-4824-b303-1f7b7a9db04c'::uuid, 'dc_adaptor'),
  ('b1988e6b-8868-4b10-9dc5-816ee8cd1665'::uuid, 'dc_adaptor'),
  ('9d1e849f-b9d1-4ad9-bb4f-74df384e7581'::uuid, 'dc_adaptor'),
  ('2da009a7-ca18-44de-91e1-94e7b37acaf3'::uuid, 'dc_adaptor'),
  ('8be4fefb-76d8-4971-bbe7-77c0a34df92d'::uuid, 'dc_adaptor'),
  ('aca0ba4e-7ac6-4cc8-9281-f5e2182bac7e'::uuid, 'dc_adaptor'),
  ('1bfce874-4f9d-4597-800b-9014ef5d12b4'::uuid, 'dc_adaptor'),
  ('6f30ea13-f998-43b6-a11d-e3a22f2455d3'::uuid, 'dc_adaptor'),
  ('46fa4d83-b4f8-46db-8b15-3b9d62e2bf9a'::uuid, 'dc_adaptor'),
  ('d9357ff8-4cb7-45bd-970d-ba83381fc1ce'::uuid, 'dc_adaptor'),
  ('59b5d3c4-486e-4d43-a08b-5724aaa7e550'::uuid, 'dc_adaptor'),
  ('2337cae0-abe7-4bcc-b954-f7138ad15741'::uuid, 'dc_adaptor'),
  ('0574b4b9-30a0-4a60-b323-98ce69290621'::uuid, 'dc_adaptor'),
  ('493ed793-bea1-4d3c-ae27-2f6dec07bde4'::uuid, 'dc_adaptor_pro'),
  ('4dc0d950-073d-445a-945d-a3f6b62805b2'::uuid, 'dc_adaptor_pro'),
  ('5dd3dfbd-47d9-4e09-bfa3-e8b064de9ef1'::uuid, 'dc_adaptor_pro'),
  ('d517d929-4b53-49c5-afab-e61329634b60'::uuid, 'dc_adaptor_pro'),
  ('bb702748-e88d-49b9-9e33-691678ef91ce'::uuid, 'dc_adaptor_pro'),
  ('b055acb9-3157-4dcc-aa77-851b0ab87fa5'::uuid, 'dc_adaptor_pro'),
  ('29302826-ad53-46a5-8ad7-ebea1d55cadc'::uuid, 'dc_adaptor_pro'),
  ('546e401d-2cdd-40a0-ba19-54461c5b7ce5'::uuid, 'dc_adaptor_pro'),
  ('26a83b14-44b4-4ea5-832d-8a9c166c8c22'::uuid, 'dc_adaptor_pro'),
  ('11feeec0-f7d2-4d01-a99f-fc5cb6e4657c'::uuid, 'charger'),
  ('16e44e1b-2139-442f-b5e8-c8d0336c7220'::uuid, 'charger'),
  ('a8641ea8-16b4-4d89-b018-2edecb407388'::uuid, 'charger'),
  ('7b0a4591-8e67-43d5-b6e5-4b371638a991'::uuid, 'charger'),
  ('92a25213-6876-4503-829d-c4ab1586499e'::uuid, 'charger'),
  ('c47a7a1a-3392-4362-92ba-1992629f6669'::uuid, 'charger'),
  ('479817d3-4dc6-4282-bd96-9cc8e9bdc37a'::uuid, 'charger'),
  ('c9ce1c9d-eb1b-4887-a3f2-fa20d42aa52f'::uuid, 'charger'),
  ('6dea102e-d0c8-40c4-b150-6f93fe7de35e'::uuid, 'charger'),
  ('5ada8b9f-d1a1-4f0a-ae21-4a9b7a324b3d'::uuid, 'charger'),
  ('875c64d2-46cb-4fdd-ad9a-525a01efa107'::uuid, 'charger'),
  ('227881ab-f222-46eb-bdab-97fd067261d0'::uuid, 'charger'),
  ('68feef47-a1a9-4c05-a264-6b7c10a0e264'::uuid, 'charger'),
  ('afc54f09-6204-4a64-8df1-ce4d3ebaf466'::uuid, 'charger'),
  ('6102566a-0b76-4b71-8ef7-3c928004f5f9'::uuid, 'charger'),
  ('1d0bd8d1-73fa-4d73-9f89-e57c112ef558'::uuid, 'charger'),
  ('5fb12b00-bc13-43c8-8a4e-289d52114519'::uuid, 'charger'),
  ('75d4b259-2e86-49d3-8bc5-44916c7fdde0'::uuid, 'charger'),
  ('4fe4f9ac-4396-4c45-9fe2-31117953481b'::uuid, 'charger'),
  ('94427e0b-ce05-466e-85f6-bd57618d1026'::uuid, 'charger'),
  ('b403fa30-0a66-437f-b64f-f1d60ea785f7'::uuid, 'charger'),
  ('c41c2011-cba0-4580-b6ce-597874a9f38d'::uuid, 'magcar_3'),
  ('b8e8e780-de47-4dcb-8bd5-9f073bb23e12'::uuid, 'magcar_3'),
  ('1d6986ec-d315-48b9-b143-a5d306629956'::uuid, 'magcar_3'),
  ('9cdf06d5-1691-4a96-a6e2-28e4ca590e5e'::uuid, 'magcar_3'),
  ('390fff19-7241-4902-a7a4-76562edea005'::uuid, 'magcar_3')
) AS mapping(id,kind)
WHERE product.id = mapping.id AND product.app_product_kind IS DISTINCT FROM mapping.kind;

CREATE TABLE IF NOT EXISTS public.app_product_registrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_key uuid NOT NULL, account_phone text NOT NULL,
  source text NOT NULL CHECK (source IN ('order','manual')),
  invoice_id text REFERENCES public.invoices(id) ON DELETE SET NULL,
  line_position integer,
  kind text REFERENCES public.app_product_kinds(kind), product_name text NOT NULL,
  channel text CHECK (channel IN ('online','event','dealer','other')), purchase_date date,
  order_ref text, purchase_phone text CHECK (purchase_phone ~ '^\+[1-9][0-9]{7,14}$'), proof_path text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected','removed')),
  warranty_ends_on date, reviewed_at timestamptz, reviewed_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (source <> 'order' OR (line_position IS NOT NULL AND (invoice_id IS NOT NULL OR status = 'removed'))),
  CHECK (source <> 'manual' OR status <> 'confirmed' OR warranty_ends_on IS NOT NULL)
);
ALTER TABLE public.app_product_registrations ADD COLUMN IF NOT EXISTS submission_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS app_registration_submission
  ON public.app_product_registrations(account_key,submission_id);

CREATE OR REPLACE FUNCTION public.expected_warranty_ends_on(r public.app_product_registrations)
RETURNS date LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT public.bizflow_add_months_clamped(r.purchase_date,k.warranty_months)
  FROM public.app_product_kinds k WHERE k.kind=r.kind;
$$;
REVOKE ALL ON FUNCTION public.expected_warranty_ends_on(public.app_product_registrations)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.expected_warranty_ends_on(public.app_product_registrations) TO authenticated;

-- Preserve the registration audit trail if the underlying invoice is deleted.
CREATE OR REPLACE FUNCTION public.bizflow_registration_invoice_removed() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.status := 'removed';
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS app_registration_invoice_removed ON public.app_product_registrations;
CREATE TRIGGER app_registration_invoice_removed BEFORE UPDATE OF invoice_id ON public.app_product_registrations
FOR EACH ROW WHEN (OLD.invoice_id IS NOT NULL AND NEW.invoice_id IS NULL)
EXECUTE FUNCTION public.bizflow_registration_invoice_removed();

CREATE UNIQUE INDEX IF NOT EXISTS app_registered_invoice_line ON public.app_product_registrations(invoice_id,line_position)
  WHERE source='order' AND status IN ('pending','confirmed');
CREATE INDEX IF NOT EXISTS app_registrations_owner ON public.app_product_registrations(account_key);
CREATE INDEX IF NOT EXISTS app_registrations_pending ON public.app_product_registrations(status) WHERE status='pending';
ALTER TABLE public.app_product_registrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_product_registrations FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.app_product_registrations TO service_role;
GRANT SELECT, UPDATE(status,warranty_ends_on,reviewed_at,reviewed_by) ON public.app_product_registrations TO authenticated;
DROP POLICY IF EXISTS staff_registration_read ON public.app_product_registrations;
CREATE POLICY staff_registration_read ON public.app_product_registrations FOR SELECT TO authenticated USING (public.has_bizflow_main_access());
DROP POLICY IF EXISTS staff_registration_review ON public.app_product_registrations;
CREATE POLICY staff_registration_review ON public.app_product_registrations FOR UPDATE TO authenticated
  USING (public.has_bizflow_main_access() AND source='manual' AND status='pending')
  WITH CHECK (source='manual' AND status IN ('confirmed','rejected') AND reviewed_at IS NOT NULL AND reviewed_by=auth.uid());

INSERT INTO storage.buckets (id,name,public) VALUES ('app-product-proofs','app-product-proofs',false)
  ON CONFLICT (id) DO UPDATE SET public=false;
DROP POLICY IF EXISTS app_product_proofs_read ON storage.objects;
CREATE POLICY app_product_proofs_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id='app-product-proofs' AND public.has_bizflow_main_access());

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
    LEFT JOIN LATERAL (
      SELECT candidate.id, candidate.app_product_kind, candidate.warranty_months
      FROM (
        SELECT product.id, product.app_product_kind, product.warranty_months, count(*) OVER () AS matches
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
    WHERE invoice.id = p_invoice_id AND NULLIF(btrim(line.item->>'name'), '') IS NOT NULL AND quantity.value > 0
      AND product.app_product_kind IS NOT NULL;
$function$;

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
        'registered',EXISTS(SELECT 1 FROM public.app_product_registrations r WHERE r.source='order'
          AND r.status='confirmed' AND r.invoice_id=invoice.id AND r.line_position=line.position)
      ) ORDER BY line.position),'[]'::jsonb) FROM public.bizflow_app_invoice_lines(invoice.id) line)
  ) ORDER BY COALESCE(invoice.date,invoice.created_at::date) DESC NULLS LAST, invoice.id),'[]'::jsonb)
  INTO orders FROM public.invoices invoice
  WHERE invoice.app_order_phone=p_phone AND (invoice.status='Unpaid' OR (invoice.status='Paid' AND EXISTS(
    SELECT 1 FROM public.app_order_claims c WHERE c.invoice_id=invoice.id AND c.account_key=p_account_key
      AND c.matched_phone=p_phone AND c.disputed_at IS NULL)));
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
      AND invoice.status='Paid' AND invoice.app_order_phone=p_phone AND claim.disputed_at IS NULL
    FOR SHARE OF invoice,claim
  ), inserted AS (
    INSERT INTO public.app_product_registrations(account_key,account_phone,source,invoice_id,line_position,kind,product_name,status)
    SELECT p_account_key,p_phone,'order',eligible.id,line.position,line.kind,line.name,'confirmed'
    FROM eligible CROSS JOIN LATERAL public.bizflow_app_invoice_lines(eligible.id) line
    WHERE line.position=ANY(p_positions) ORDER BY line.position ON CONFLICT DO NOTHING RETURNING line_position
  ) SELECT jsonb_build_object('registered',COALESCE(jsonb_agg(line_position ORDER BY line_position),'[]'::jsonb)) FROM inserted;
$$;

DROP FUNCTION IF EXISTS public.bizflow_app_product_manual(uuid,text,text,text,date,text,text,text);
CREATE OR REPLACE FUNCTION public.bizflow_app_product_manual(
  p_account_key uuid,p_phone text,p_kind text,p_purchase_phone text,p_purchase_date date,
  p_channel text,p_order_ref text,p_proof_path text,p_submission_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  category public.app_product_kinds%ROWTYPE;
  registration public.app_product_registrations%ROWTYPE;
BEGIN
  IF p_submission_id IS NULL THEN RAISE EXCEPTION 'submission id required' USING ERRCODE='22023'; END IF;
  SELECT * INTO registration FROM public.app_product_registrations
    WHERE account_key=p_account_key AND submission_id=p_submission_id;
  IF NOT FOUND THEN
    SELECT * INTO category FROM public.app_product_kinds WHERE kind=p_kind AND active;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','invalid_kind'); END IF;
    IF EXISTS (SELECT 1 FROM public.invoices i JOIN public.app_order_claims c ON c.invoice_id=i.id
      JOIN public.app_product_registrations r ON r.invoice_id=i.id AND r.source='order' AND r.status='confirmed'
      WHERE lower(btrim(i.invoice_number::text))=lower(NULLIF(btrim(p_order_ref),''))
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

CREATE OR REPLACE FUNCTION public.bizflow_app_product_list(p_account_key uuid,p_phone text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',r.id,'source',r.source,'kind',r.kind,'productName',r.product_name,
    'needsConnection',COALESCE(k.needs_connection,false),'status',r.status,
    'purchaseDate',CASE WHEN r.source='order' THEN COALESCE(i.date,i.created_at::date) ELSE r.purchase_date END,
    'warrantyEndsOn',CASE WHEN r.source='order' THEN line.warranty_ends_on WHEN r.status='confirmed' THEN r.warranty_ends_on
      ELSE public.expected_warranty_ends_on(r) END,
    'invoiceNumber',i.invoice_number::text,'channel',r.channel) ORDER BY r.created_at DESC,r.id),'[]'::jsonb)
  FROM public.app_product_registrations r LEFT JOIN public.app_product_kinds k ON k.kind=r.kind
    LEFT JOIN public.invoices i ON i.id=r.invoice_id LEFT JOIN public.app_order_claims c ON c.invoice_id=i.id
    LEFT JOIN LATERAL public.bizflow_app_invoice_lines(i.id) line ON line.position=r.line_position
  WHERE r.account_key=p_account_key AND r.account_phone=p_phone AND r.status IN ('pending','confirmed')
    AND (r.source='manual' OR (c.account_key=p_account_key AND c.matched_phone=p_phone AND c.disputed_at IS NULL AND i.app_order_phone=p_phone));
$$;

CREATE OR REPLACE FUNCTION public.bizflow_app_product_kinds() RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('kind',kind,'name_zh_hant',name_zh_hant,'name_zh_hans',name_zh_hans,
    'name_en',name_en,'warrantyMonths',warranty_months,'needsConnection',needs_connection) ORDER BY sort),'[]'::jsonb)
  FROM public.app_product_kinds WHERE active;
$$;
REVOKE ALL ON FUNCTION public.bizflow_registration_invoice_removed() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_registration_invoice_removed() TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_invoice_lines(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_invoice_lines(text) TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_order_list(text,uuid,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_order_list(text,uuid,bigint) TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_order_dispute(text,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_order_dispute(text,uuid,text) TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_product_confirm(uuid,text,text,integer[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_product_confirm(uuid,text,text,integer[]) TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_product_manual(uuid,text,text,text,date,text,text,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_product_manual(uuid,text,text,text,date,text,text,text,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_product_list(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_product_list(uuid,text) TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_product_kinds() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_product_kinds() TO service_role;

GRANT EXECUTE ON FUNCTION public.bizflow_jsonb_array(jsonb), public.bizflow_add_months_clamped(date,integer) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
