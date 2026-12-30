CREATE OR REPLACE FUNCTION sil_private.open_court_session_impl(p_court smallint, p_reservation_id uuid, p_players jsonb, p_titular_name text, p_titular_lot text, p_titular_socio_id uuid, p_user text, p_skip_reservation_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE
v_id uuid;
v_now timestamp := now() AT TIME ZONE 'America/Argentina/Buenos_Aires';
v_busy text;
v_event_type text := 'reserva';
BEGIN
IF btrim(coalesce(p_titular_name,'')) = '' THEN
RAISE EXCEPTION 'titular_required';
END IF;
IF jsonb_typeof(p_players) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'invalid_players'; END IF;
PERFORM pg_advisory_xact_lock(hashtext('court_agenda'), p_court);
IF EXISTS (SELECT 1 FROM public.court_sessions WHERE court = p_court AND status = 'abierta' AND NOT is_late_entry) THEN
RAISE EXCEPTION 'court_already_open';
END IF;

IF p_skip_reservation_id IS NOT NULL THEN
  IF p_reservation_id IS NOT NULL OR NOT sil_private.allowed('court_sessions',true) THEN
    RAISE EXCEPTION 'permission_denied';
  END IF;
  PERFORM 1 FROM public.court_reservations
    WHERE id = p_skip_reservation_id AND court = p_court AND status = 'reservada'
      AND event_type IN ('reserva','clase')
      AND (reservation_date + start_time) <= v_now + interval '10 minutes'
      AND (reservation_date + end_time) > v_now
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'reservation_not_available'; END IF;
END IF;

IF p_reservation_id IS NOT NULL THEN
SELECT event_type INTO v_event_type FROM public.court_reservations
WHERE id = p_reservation_id AND court = p_court AND status = 'reservada'
AND event_type IN ('reserva','clase')
AND (reservation_date + start_time) <= v_now + interval '10 minutes' AND (reservation_date + end_time) > v_now
FOR UPDATE;
IF NOT FOUND THEN
RAISE EXCEPTION 'reservation_not_available';
END IF;
END IF;

IF jsonb_array_length(p_players) NOT BETWEEN 1 AND (CASE WHEN v_event_type='clase' THEN 50 ELSE 4 END) THEN
RAISE EXCEPTION 'invalid_players';
END IF;
IF p_reservation_id IS NOT NULL THEN
  IF NOT sil_private.allowed('court_sessions',true) THEN RAISE EXCEPTION 'permission_denied'; END IF;
  p_players := sil_private.resolve_scheduled_players(p_players);
  p_titular_name := p_players->0->>'name';
  p_titular_lot := p_players->0->>'lot';
  p_titular_socio_id := case when (p_players->0->>'is_socio')::boolean then nullif(p_players->0->>'socio_id','')::uuid else null end;
END IF;

SELECT to_char(r.reservation_date + r.start_time, 'HH24:MI') || '-' || to_char(r.reservation_date + r.end_time, 'HH24:MI')
INTO v_busy
FROM public.court_reservations r
WHERE r.court = p_court AND r.status = 'reservada' AND r.id IS DISTINCT FROM p_reservation_id AND r.id IS DISTINCT FROM p_skip_reservation_id
AND (r.reservation_date + r.start_time) <= v_now AND (r.reservation_date + r.end_time) > v_now
LIMIT 1;
IF v_busy IS NOT NULL THEN
RAISE EXCEPTION 'court_busy:%', v_busy;
END IF;

INSERT INTO public.court_sessions(court, reservation_id, players, titular_name, titular_lot, titular_socio_id, opened_by, event_type)
VALUES (p_court, p_reservation_id, p_players, btrim(p_titular_name), btrim(coalesce(p_titular_lot,'')), p_titular_socio_id, coalesce(p_user,''),v_event_type)
RETURNING id INTO v_id;

IF p_reservation_id IS NOT NULL THEN
UPDATE public.court_reservations
SET status = 'abierta', session_id = v_id, updated_at = now()
WHERE id = p_reservation_id;
END IF;

PERFORM public.sync_court_guest_charge(v_id);

RETURN v_id;
EXCEPTION WHEN unique_violation THEN
RAISE EXCEPTION 'court_already_open';
END;
$function$;
REVOKE ALL ON FUNCTION sil_private.open_court_session_impl(smallint,uuid,jsonb,text,text,uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.open_court_session(p_court smallint, p_reservation_id uuid, p_players jsonb, p_titular_name text, p_titular_lot text, p_titular_socio_id uuid, p_user text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN sil_private.open_court_session_impl(p_court,p_reservation_id,p_players,p_titular_name,p_titular_lot,p_titular_socio_id,p_user,NULL);
END;
$function$;
CREATE OR REPLACE FUNCTION public.open_court_session(
  p_court smallint, p_reservation_id uuid, p_players jsonb, p_titular_name text,
  p_titular_lot text, p_titular_socio_id uuid, p_user text, p_skip_reservation_id uuid
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
BEGIN
  IF p_reservation_id IS NOT NULL OR p_skip_reservation_id IS NULL
     OR NOT sil_private.allowed('court_sessions',true) THEN
    RAISE EXCEPTION 'permission_denied';
  END IF;
  RETURN sil_private.open_court_session_impl(p_court,NULL,p_players,p_titular_name,p_titular_lot,p_titular_socio_id,p_user,p_skip_reservation_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.open_court_session(smallint,uuid,jsonb,text,text,uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.open_court_session(smallint,uuid,jsonb,text,text,uuid,text,uuid) TO anon,authenticated,service_role;
