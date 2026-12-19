BEGIN;
CREATE TABLE IF NOT EXISTS public.app_care_enrollments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id uuid NOT NULL UNIQUE REFERENCES public.app_product_registrations(id),
  account_key uuid NOT NULL, account_phone text NOT NULL,
  opted_in boolean NOT NULL,
  northbound_until date,                       -- 客户最近一次填的北上到期日（待核对值）
  submitted_at timestamptz NOT NULL DEFAULT now(),
  invite_stopped_at timestamptz,
  confirmed_at timestamptz, confirmed_by uuid, -- 同事确认加入（资格＋名额）
  reviewed_at timestamptz, reviewed_by uuid, review_note text,
  rule_version text NOT NULL DEFAULT 'HMC2026-12-10v2',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.app_care_submissions (   -- 客户每次提交留痕（原值、新值、时间）
  id bigserial PRIMARY KEY,
  enrollment_id uuid NOT NULL REFERENCES public.app_care_enrollments(id),
  opted_in boolean NOT NULL, northbound_until date,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.app_care_periods (       -- 同事确认的每段延保，append-only
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enrollment_id uuid NOT NULL REFERENCES public.app_care_enrollments(id),
  kind text NOT NULL CHECK (kind IN ('first','annual','reactivation')),
  starts_on date NOT NULL, ends_on date NOT NULL,
  northbound_until date,                       -- 同事核实的北上到期日
  evidence text NOT NULL CHECK (btrim(evidence) <> ''),   -- 北上单号或核对说明
  fee_note text,                               -- reactivation 必填：收费或豁免
  confirmed_by uuid NOT NULL, confirmed_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on >= starts_on), CHECK (ends_on < starts_on + interval '1 year'),
  CHECK (kind <> 'reactivation' OR btrim(COALESCE(fee_note,'')) <> ''),
  UNIQUE (enrollment_id, starts_on)
);

-- R2/R3/R11: policy card 5358:11192, sections 03, 04, 08 and 14.
-- Only staff review may append confirmed periods. Customer submissions preserve the audit trail.
CREATE INDEX IF NOT EXISTS app_care_account ON public.app_care_enrollments(account_key);
ALTER TABLE public.app_care_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_care_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_care_periods ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_care_enrollments, public.app_care_submissions, public.app_care_periods
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.app_care_enrollments TO service_role;
GRANT SELECT, INSERT ON public.app_care_submissions TO service_role;
GRANT USAGE ON SEQUENCE public.app_care_submissions_id_seq TO service_role;
GRANT SELECT ON public.app_care_periods TO service_role;
GRANT SELECT ON public.app_care_enrollments, public.app_care_submissions, public.app_care_periods TO authenticated;
CREATE POLICY care_staff_read ON public.app_care_enrollments FOR SELECT TO authenticated USING (public.has_bizflow_main_access());
CREATE POLICY care_staff_read ON public.app_care_submissions FOR SELECT TO authenticated USING (public.has_bizflow_main_access());
CREATE POLICY care_staff_read ON public.app_care_periods FOR SELECT TO authenticated USING (public.has_bizflow_main_access());

-- R1: Sam, 12-17, decision 5 and HMC/01 FAQ.
CREATE FUNCTION public.bizflow_app_care_kind(kind text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path='' AS $$ SELECT kind IN ('dc_adaptor','dc_adaptor_pro') $$;

-- R4: 5358:11192 section 02. Keep invoice-line snapshots including paid renewals.
CREATE FUNCTION public.bizflow_app_base_warranty_end(r public.app_product_registrations) RETURNS date
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT CASE WHEN r.source='order' THEN (SELECT l.warranty_ends_on FROM public.bizflow_app_invoice_lines(r.invoice_id) l
                                           WHERE l.position=r.line_position)
              WHEN r.status='confirmed' THEN r.warranty_ends_on ELSE public.expected_warranty_ends_on(r) END;
$$;

CREATE FUNCTION public.bizflow_app_care_today() RETURNS date LANGUAGE sql STABLE SET search_path='' AS
$$ SELECT (now() AT TIME ZONE 'Asia/Hong_Kong')::date $$;

-- R10: 5358:11192 sections 02, 06, 13. Future segments are shown separately from today's cover.
CREATE FUNCTION public.bizflow_app_care_state(e public.app_care_enrollments,r public.app_product_registrations,today date)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE
  base_end date := public.bizflow_app_base_warranty_end(r);
  in_base boolean := today <= base_end AND (r.purchase_date IS NULL OR today >= r.purchase_date);
  covered date;
  last_end date;
  current_period jsonb;
  next_period jsonb;
  periods jsonb := '[]';
  period record;
  entry jsonb;
  state text;
BEGIN
  IF in_base THEN covered := base_end;
  ELSIF base_end < today THEN last_end := base_end; END IF;
  FOR period IN SELECT p.* FROM public.app_care_periods p WHERE p.enrollment_id=e.id ORDER BY p.starts_on LOOP
    entry := jsonb_build_object('kind',period.kind,'startsOn',period.starts_on,'endsOn',period.ends_on,
        'confirmedOn',(period.confirmed_at AT TIME ZONE 'Asia/Hong_Kong')::date,'upcoming',period.starts_on>today);
    periods := periods || jsonb_build_array(entry);
    IF today BETWEEN period.starts_on AND period.ends_on THEN
      current_period := entry;
      covered := greatest(covered,period.ends_on);
    ELSIF period.starts_on > today THEN
      next_period := coalesce(next_period,entry);
      IF current_period IS NOT NULL AND period.starts_on <= covered + 1 THEN covered := greatest(covered,period.ends_on); END IF;
    ELSE last_end := greatest(last_end,period.ends_on);
    END IF;
  END LOOP;
  state := CASE
    WHEN e.id IS NULL THEN 'not_joined'
    WHEN e.confirmed_at IS NULL AND NOT e.opted_in THEN 'declined'
    WHEN e.confirmed_at IS NULL AND e.northbound_until IS NULL THEN 'missing_date'
    WHEN e.confirmed_at IS NULL AND (e.reviewed_at IS NULL OR e.reviewed_at<e.submitted_at) THEN 'pending'
    WHEN e.confirmed_at IS NULL THEN 'needs_help'
    WHEN covered IS NOT NULL AND next_period IS NOT NULL THEN 'active_next'
    WHEN current_period IS NOT NULL THEN 'active'
    WHEN in_base THEN 'joined_base'
    WHEN next_period IS NOT NULL OR e.reviewed_at<e.submitted_at THEN 'gap'
    WHEN periods <> '[]' THEN 'expired' ELSE 'base_expired' END;
  RETURN jsonb_build_object('state',state,'baseEndsOn',base_end,'coveredUntil',covered,'lastEndedOn',last_end,
    'currentPeriod',current_period,'nextPeriod',next_period,'periods',periods,'optedIn',coalesce(e.opted_in,false),
    'northboundUntil',e.northbound_until,'inviteStopped',e.invite_stopped_at IS NOT NULL,
    'invite',coalesce(state='not_joined' AND base_end>=today AND e.invite_stopped_at IS NULL,false));
END $$;

-- R5: 5358:11192 section 08. Compare the other confirmed products; the same registration never consumes a second place.
CREATE FUNCTION public.bizflow_app_care_quota(r public.app_product_registrations) RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT jsonb_build_object('used',count(*),'limit',2,'seriesTaken',coalesce(bool_or(s.kind=r.kind AND s.id<>r.id),false),
    'blocked',CASE WHEN bool_or(s.id=r.id) THEN NULL WHEN count(*)>=2 THEN 'account'
                   WHEN bool_or(s.kind=r.kind) THEN 'series' END)
  FROM public.app_care_enrollments e JOIN public.app_product_registrations s ON s.id=e.registration_id
  WHERE e.account_key=r.account_key AND s.account_key=e.account_key AND s.account_phone=e.account_phone
    AND s.status IN ('pending','confirmed') AND e.confirmed_at IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION public.bizflow_app_product_list(p_account_key uuid,p_phone text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'source',r.source,'kind',r.kind,'productName',r.product_name,
    'needsConnection',coalesce(k.needs_connection,false),'status',r.status,
    'purchaseDate',CASE WHEN r.source='order' THEN coalesce(i.date,i.created_at::date) ELSE r.purchase_date END,
    'warrantyEndsOn',care->'baseEndsOn','invoiceId',r.invoice_id,'invoiceNumber',i.invoice_number::text,
    'orderRef',r.order_ref,'channel',r.channel,'careEligible',public.bizflow_app_care_kind(r.kind),
    'careCoveredUntil',CASE WHEN e.id IS NOT NULL AND (care->>'coveredUntil')::date>(care->>'baseEndsOn')::date
                           THEN care->'coveredUntil' END) ORDER BY r.created_at DESC,r.id),'[]')
  FROM public.app_product_registrations r LEFT JOIN public.app_product_kinds k ON k.kind=r.kind
    LEFT JOIN public.invoices i ON i.id=r.invoice_id LEFT JOIN public.app_order_claims c ON c.invoice_id=i.id
    LEFT JOIN public.app_care_enrollments e ON e.registration_id=r.id AND e.account_key=r.account_key AND e.account_phone=r.account_phone
    CROSS JOIN LATERAL public.bizflow_app_care_state(e,r,public.bizflow_app_care_today()) care
  WHERE r.account_key=p_account_key AND r.account_phone=p_phone AND r.status IN ('pending','confirmed')
    AND (r.source='manual' OR (c.account_key=p_account_key AND c.matched_phone=p_phone AND c.disputed_at IS NULL AND i.app_order_phone=p_phone));
$$;

CREATE FUNCTION public.bizflow_app_care_owned(p_account_key uuid,p_phone text) RETURNS SETOF public.app_product_registrations
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT r.* FROM public.app_product_registrations r
  WHERE r.account_key=p_account_key AND r.account_phone=p_phone AND r.status IN ('pending','confirmed')
    AND public.bizflow_app_care_kind(r.kind) AND (r.source='manual' OR public.bizflow_app_invoice_owned(p_account_key,p_phone,r.invoice_id));
$$;

CREATE FUNCTION public.bizflow_app_care_item(r public.app_product_registrations) RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT jsonb_build_object('registrationId',r.id,'kind',r.kind,'productName',r.product_name,'source',r.source,'status',r.status,
    'purchaseDate',CASE WHEN r.source='order' THEN coalesce(i.date,i.created_at::date) ELSE r.purchase_date END,
    'invoiceId',r.invoice_id,'invoiceNumber',i.invoice_number::text,'orderRef',r.order_ref,'channel',r.channel,
    'baseEndsOn',care->'baseEndsOn','care',care,'quota',public.bizflow_app_care_quota(r)-'blocked')
  FROM (SELECT 1) seed LEFT JOIN public.invoices i ON i.id=r.invoice_id
    LEFT JOIN public.app_care_enrollments e ON e.registration_id=r.id AND e.account_key=r.account_key AND e.account_phone=r.account_phone
    CROSS JOIN LATERAL public.bizflow_app_care_state(e,r,public.bizflow_app_care_today()) care;
$$;

CREATE FUNCTION public.bizflow_app_care_list(p_account_key uuid,p_phone text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT jsonb_build_object('items',coalesce(jsonb_agg(public.bizflow_app_care_item(r) ORDER BY r.created_at DESC,r.id),'[]'))
  FROM public.bizflow_app_care_owned(p_account_key,p_phone) r;
$$;

-- R2, R5, R11, R13: policy sections 07, 08, 10, 14. Client changes only the proposed dates and preferences.
CREATE FUNCTION public.bizflow_app_care_submit(p_account_key uuid,p_phone text,p_registration_id uuid,p_opt_in boolean,p_northbound_until date)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r public.app_product_registrations; eid uuid; scope text; today date:=public.bizflow_app_care_today();
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_account_key::text,0));
  SELECT s.* INTO r FROM public.bizflow_app_care_owned(p_account_key,p_phone) s WHERE s.id=p_registration_id;
  IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
  IF p_opt_in IS NULL OR p_northbound_until NOT BETWEEN today-interval '1 year' AND today+interval '5 years' THEN RETURN '{"error":"invalid_date"}'; END IF;
  IF p_opt_in THEN
    scope := public.bizflow_app_care_quota(r)->>'blocked';
    IF scope IS NOT NULL THEN RETURN jsonb_build_object('error','quota','scope',scope); END IF;
  END IF;
  INSERT INTO public.app_care_enrollments AS e (registration_id,account_key,account_phone,opted_in,northbound_until,invite_stopped_at)
    VALUES (r.id,p_account_key,p_phone,p_opt_in,p_northbound_until,CASE WHEN NOT p_opt_in THEN now() END)
    ON CONFLICT(registration_id) DO UPDATE SET opted_in=excluded.opted_in,northbound_until=excluded.northbound_until,
      submitted_at=clock_timestamp(),invite_stopped_at=excluded.invite_stopped_at
    WHERE e.account_key=p_account_key AND e.account_phone=p_phone RETURNING id INTO eid;
  IF eid IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
  INSERT INTO public.app_care_submissions(enrollment_id,opted_in,northbound_until) VALUES(eid,p_opt_in,p_northbound_until);
  RETURN public.bizflow_app_care_item(r);
END $$;

-- R12: policy section 14. Closing an invitation never alters entitlement or a confirmed period.
CREATE FUNCTION public.bizflow_app_care_stop(p_account_key uuid,p_phone text,p_registration_id uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r public.app_product_registrations;
BEGIN
  SELECT s.* INTO r FROM public.bizflow_app_care_owned(p_account_key,p_phone) s WHERE s.id=p_registration_id;
  IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
  INSERT INTO public.app_care_enrollments AS e (registration_id,account_key,account_phone,opted_in,invite_stopped_at)
    VALUES (r.id,p_account_key,p_phone,false,now())
    ON CONFLICT(registration_id) DO UPDATE SET invite_stopped_at=excluded.invite_stopped_at
    WHERE e.account_key=p_account_key AND e.account_phone=p_phone;
  IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
  RETURN public.bizflow_app_care_item(r);
END $$;

-- R3: staff identity from the signed-in session, not from the customer or the form.
CREATE FUNCTION public.bizflow_app_care_review(p_enrollment_id uuid,p_action text,p_kind text,p_starts_on date,
  p_ends_on date,p_northbound_until date,p_evidence text,p_fee_note text,p_note text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  e public.app_care_enrollments; r public.app_product_registrations;
  staff uuid := auth.uid(); account uuid; scope text; base_end date;
  today date := public.bizflow_app_care_today(); starts date := p_starts_on; ends date := p_ends_on;
BEGIN
  IF staff IS NULL OR NOT coalesce(public.has_bizflow_main_access(),false) THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE='42501';
  END IF;
  SELECT account_key INTO account FROM public.app_care_enrollments WHERE id=p_enrollment_id;
  IF NOT FOUND THEN RETURN '{"error":"not_eligible"}'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(account::text,0));
  SELECT * INTO e FROM public.app_care_enrollments WHERE id=p_enrollment_id FOR UPDATE;
  SELECT s.* INTO r FROM public.bizflow_app_care_owned(e.account_key,e.account_phone) s WHERE s.id=e.registration_id;
  IF NOT FOUND THEN RETURN '{"error":"not_eligible"}'; END IF;
  CASE p_action
  WHEN 'join' THEN
    IF NOT e.opted_in OR e.northbound_until IS NULL THEN RETURN '{"error":"not_eligible"}'; END IF;
    IF r.status<>'confirmed' THEN RETURN '{"error":"registration_pending"}'; END IF;
    scope := public.bizflow_app_care_quota(r)->>'blocked';
    IF scope IS NOT NULL THEN RETURN jsonb_build_object('error','quota','scope',scope); END IF;
    UPDATE public.app_care_enrollments SET confirmed_at=coalesce(confirmed_at,now()),confirmed_by=coalesce(confirmed_by,staff)
      WHERE id=e.id;
  WHEN 'period' THEN
    IF e.confirmed_at IS NULL THEN RETURN '{"error":"not_joined"}'; END IF;
    -- R6: 5358:11192 section 03. Add only the uncovered tail of a live base warranty.
    IF p_kind='first' THEN
      base_end := public.bizflow_app_base_warranty_end(r);
      IF base_end IS NULL OR base_end<today THEN RETURN '{"error":"base_expired"}'; END IF;
      IF p_northbound_until IS NULL OR p_northbound_until<=base_end THEN RETURN '{"error":"no_tail"}'; END IF;
      starts := base_end+1;
      ends := p_northbound_until;
    END IF;
    -- R7/R8: policy sections 02 and 04; actual renewal interval, evidence and no overlap.
    IF p_kind IS NULL OR p_kind NOT IN ('first','annual','reactivation') OR starts IS NULL OR ends IS NULL OR ends<starts THEN
      RETURN '{"error":"invalid_date"}';
    END IF;
    IF ends>=starts+interval '1 year' THEN RETURN '{"error":"too_long"}'; END IF;
    IF nullif(btrim(p_evidence),'') IS NULL THEN RETURN '{"error":"evidence_required"}'; END IF;
    -- R9: section 16. Reactivation cannot backfill a lapse, and records a fee or waiver.
    IF p_kind='reactivation' THEN
      IF nullif(btrim(p_fee_note),'') IS NULL THEN RETURN '{"error":"fee_note_required"}'; END IF;
      IF starts<today THEN RETURN '{"error":"invalid_date"}'; END IF;
    END IF;
    IF EXISTS(SELECT 1 FROM public.app_care_periods p WHERE p.enrollment_id=e.id
              AND p.starts_on<=ends AND p.ends_on>=starts) THEN RETURN '{"error":"overlap"}'; END IF;
    INSERT INTO public.app_care_periods(enrollment_id,kind,starts_on,ends_on,northbound_until,evidence,fee_note,confirmed_by)
      VALUES(e.id,p_kind,starts,ends,p_northbound_until,btrim(p_evidence),nullif(btrim(p_fee_note),''),staff);
  WHEN 'help' THEN NULL;
  ELSE RETURN '{"error":"not_eligible"}';
  END CASE;
  UPDATE public.app_care_enrollments SET reviewed_at=clock_timestamp(),reviewed_by=staff,review_note=nullif(btrim(p_note),'')
    WHERE id=e.id;
  RETURN public.bizflow_app_care_item(r);
END $$;

-- The staff gate protects this read, including invoice dates from the private invoice-line RPC.
CREATE FUNCTION public.bizflow_app_care_queue(p_joined boolean DEFAULT false) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('id',e.id,'phone',e.account_phone,'name',r.product_name,'orderRef',coalesce(i.invoice_number::text,r.order_ref),
    'purchaseDate',coalesce(r.purchase_date,i.date,i.created_at::date),'care',care,'periods',coalesce(history.periods,'[]'))
  FROM public.app_care_enrollments e JOIN public.app_product_registrations r ON r.id=e.registration_id
    AND r.account_key=e.account_key AND r.account_phone=e.account_phone
    LEFT JOIN public.invoices i ON i.id=r.invoice_id
    CROSS JOIN LATERAL public.bizflow_app_care_state(e,r,public.bizflow_app_care_today()) care
    LEFT JOIN LATERAL (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.starts_on) periods FROM public.app_care_periods p WHERE p.enrollment_id=e.id) history ON true
  WHERE public.has_bizflow_main_access() AND r.status IN ('pending','confirmed')
    AND CASE WHEN p_joined THEN e.confirmed_at IS NOT NULL
             ELSE e.opted_in AND e.northbound_until IS NOT NULL AND (e.reviewed_at IS NULL OR e.reviewed_at<e.submitted_at) END
  ORDER BY e.submitted_at,e.id;
$$;
REVOKE ALL ON FUNCTION public.bizflow_app_care_kind(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_care_kind(text) TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_base_warranty_end(public.app_product_registrations) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_base_warranty_end(public.app_product_registrations) TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_care_today() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_care_today() TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_care_state(public.app_care_enrollments,public.app_product_registrations,date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_care_state(public.app_care_enrollments,public.app_product_registrations,date) TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_care_quota(public.app_product_registrations) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_care_quota(public.app_product_registrations) TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_care_owned(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_care_owned(uuid,text) TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_care_item(public.app_product_registrations) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_care_item(public.app_product_registrations) TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_care_list(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_care_list(uuid,text) TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_care_submit(uuid,text,uuid,boolean,date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_care_submit(uuid,text,uuid,boolean,date) TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_care_stop(uuid,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_care_stop(uuid,text,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.bizflow_app_care_review(uuid,text,text,date,date,date,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_care_review(uuid,text,text,date,date,date,text,text,text) TO authenticated;
REVOKE ALL ON FUNCTION public.bizflow_app_care_queue(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bizflow_app_care_queue(boolean) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
