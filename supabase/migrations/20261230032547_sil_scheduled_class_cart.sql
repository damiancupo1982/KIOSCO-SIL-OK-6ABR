CREATE OR REPLACE FUNCTION public.sync_court_guest_charge(p_session_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE
  s public.court_sessions;
  fee numeric;
  n integer;
  guests integer;
  lesson public.court_session_items;
  tariff public.products;
  expected text;
BEGIN
  SELECT * INTO s FROM public.court_sessions WHERE id=p_session_id AND status='abierta' FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF s.event_type='clase' THEN
    IF NOT s.guest_charge_manual THEN
      DELETE FROM public.court_session_items WHERE session_id=s.id AND kind='invitado';
    END IF;
    n:=jsonb_array_length(s.players);
    IF n IS NULL OR n<1 THEN RAISE EXCEPTION 'invalid_players'; END IF;
    expected:=CASE WHEN n<=4 THEN 'clase x'||n::text ELSE 'escuelita' END;
    SELECT x.* INTO lesson FROM public.court_session_items x JOIN public.products p ON p.id=x.product_id
      WHERE x.session_id=s.id AND p.requires_professor ORDER BY x.created_at,x.id LIMIT 1 FOR UPDATE OF x;
    IF NOT FOUND THEN
      SELECT * INTO tariff FROM public.products WHERE active AND requires_professor AND lower(trim(name))=expected ORDER BY id LIMIT 1;
      IF NOT FOUND THEN RAISE EXCEPTION 'No se encontró la tarifa de clase para % jugadores.',n; END IF;
      SELECT class_amount INTO fee FROM public.court_reservations WHERE id=s.reservation_id AND event_type='clase';
      INSERT INTO public.court_session_items(session_id,product_id,product_name,price,quantity,kind)
      VALUES(s.id,tariff.id,tariff.name,coalesce(fee,0),n,'producto');
    ELSE
      IF lower(trim(lesson.product_name)) ~ '^clase *x[1-4]$' AND lower(trim(lesson.product_name))<>expected THEN
        SELECT * INTO tariff FROM public.products WHERE active AND requires_professor AND lower(trim(name))=expected ORDER BY id LIMIT 1;
        IF NOT FOUND THEN RAISE EXCEPTION 'No se encontró la tarifa de clase para % jugadores.',n; END IF;
        UPDATE public.court_session_items SET product_id=tariff.id,product_name=tariff.name,quantity=n WHERE id=lesson.id;
      ELSE
        UPDATE public.court_session_items SET quantity=n WHERE id=lesson.id AND quantity<>n;
      END IF;
    END IF;
    RETURN;
  END IF;
  IF s.guest_charge_manual THEN RETURN; END IF;
  SELECT count(*) INTO guests FROM jsonb_array_elements(s.players) p WHERE coalesce((p->>'is_socio')::boolean,false)=false;
  IF guests=0 THEN
    DELETE FROM public.court_session_items WHERE session_id=s.id AND kind='invitado';
  ELSE
    INSERT INTO public.court_session_items(session_id,product_id,product_name,price,quantity,kind)
    VALUES(s.id,NULL,'INVITADO',public.court_guest_price(),guests,'invitado')
    ON CONFLICT (session_id) WHERE kind='invitado' DO UPDATE SET quantity=EXCLUDED.quantity;
  END IF;
END;
$function$;

-- Repair only currently open scheduled classes missing their class item.
-- Does not create sales, close courts, or change historical records.
DO $repair$
DECLARE sid uuid;
BEGIN
  FOR sid IN SELECT s.id FROM public.court_sessions s
    WHERE s.status='abierta' AND s.event_type='clase' AND s.reservation_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.court_session_items i JOIN public.products p ON p.id=i.product_id WHERE i.session_id=s.id AND p.requires_professor)
  LOOP
    PERFORM public.sync_court_guest_charge(sid);
  END LOOP;
END;
$repair$;