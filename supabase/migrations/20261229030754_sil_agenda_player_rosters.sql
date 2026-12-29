-- Agenda roster and editable opening of scheduled classes.
alter table public.court_reservations add column if not exists scheduled_players jsonb;
alter table sil_private.class_series add column if not exists scheduled_players jsonb;

create or replace function sil_private.resolve_scheduled_players(p_players jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare p jsonb; result jsonb:='[]'; nm text; lot text; sid uuid; active boolean; matches integer;
begin
  for p in select value from jsonb_array_elements(p_players) loop
    nm:=btrim(coalesce(p->>'name','')); lot:=btrim(coalesce(p->>'lot',''));
    if nm='' then raise exception 'invalid_players'; end if;
    if lot='' then raise exception 'player_lot_required:%',nm; end if;
    sid:=null; active:=false;
    select count(*) into matches from public.socios s where
      ((s.tipo_socio='INTERNO' and btrim(s.lot_number)=lot) or
       (s.tipo_socio='EXTERNO' and lot ~* '^ext' and regexp_replace(coalesce(s.external_id,''),'[^0-9]','','g')=regexp_replace(lot,'[^0-9]','','g') and regexp_replace(lot,'[^0-9]','','g')<>''))
      and (lower(btrim(s.first_name||' '||s.last_name))=lower(nm) or lower(btrim(s.last_name||' '||s.first_name))=lower(nm));
    select s.id,s.carnet_status='activo' into sid,active from public.socios s where
      ((s.tipo_socio='INTERNO' and btrim(s.lot_number)=lot) or
       (s.tipo_socio='EXTERNO' and lot ~* '^ext' and regexp_replace(coalesce(s.external_id,''),'[^0-9]','','g')=regexp_replace(lot,'[^0-9]','','g') and regexp_replace(lot,'[^0-9]','','g')<>''))
      and (lower(btrim(s.first_name||' '||s.last_name))=lower(nm) or lower(btrim(s.last_name||' '||s.first_name))=lower(nm))
      and (matches=1 or s.id::text=p->>'socio_id') limit 1;
    result:=result||jsonb_build_array(jsonb_build_object('name',nm,'lot',lot,'socio_id',sid,'is_socio',coalesce(active,false)));
  end loop;
  return result;
end;
$$;
revoke all on function sil_private.resolve_scheduled_players(jsonb) from public,anon,authenticated;

CREATE OR REPLACE FUNCTION sil_private.fill_class_series(p_id uuid, p_until date, p_strict boolean)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare s sil_private.class_series%rowtype; g uuid; d date;
begin
  select * into s from sil_private.class_series where id=p_id for update;
  if not found or not s.active then return; end if;
  d:=s.next_date;
  while d <= p_until loop
    begin
      g:=public.save_court_event(null,'clase',array[s.court],d,s.start_time,s.end_time,
        '','','',s.professor,s.student,s.notes,s.professor_id,s.created_by);
      update public.court_reservations set class_amount=s.amount,class_series_id=s.id,scheduled_players=s.scheduled_players where event_group=g;
    exception when others then
      if position('court_busy:' in sqlerrm)=0 then raise; end if;
      if p_strict then
        raise exception 'weekly_conflict:%: %',d,sqlerrm;
      end if;
      update sil_private.class_series set last_conflict=d where id=s.id;
      raise warning 'Clase recurrente %: cancha ocupada el %',s.id,d;
    end;
    d:=d+7;
  end loop;
  update sil_private.class_series set next_date=d where id=s.id;
end;
$function$
;
-- New overload preserves previous clients and all existing classes.
create or replace function public.save_court_event(
  p_group_id uuid,p_event_type text,p_courts smallint[],p_date date,p_start time,p_end time,
  p_titular_name text,p_titular_lot text,p_title text,p_professor text,p_student text,p_notes text,
  p_professor_id uuid,p_user text,p_class_amount numeric,p_repeat_weekly boolean,p_scheduled_players jsonb
) returns uuid language plpgsql security definer set search_path='' as $$
declare g uuid; sid uuid; roster jsonb; summary text;
begin
  if not sil_private.allowed('court_reservations',true) then raise exception 'permission_denied'; end if;
  if p_event_type<>'clase' or jsonb_typeof(p_scheduled_players) is distinct from 'array' then raise exception 'invalid_players'; end if;
  if jsonb_array_length(p_scheduled_players)>50 then raise exception 'invalid_players'; end if;
  if exists(select 1 from jsonb_array_elements(p_scheduled_players) p where jsonb_typeof(p)<>'object' or btrim(coalesce(p->>'name',''))='') then raise exception 'invalid_players'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('name',btrim(p->>'name'),'lot',btrim(coalesce(p->>'lot','')),'socio_id',null,'is_socio',false) order by ord),'[]'::jsonb),
    coalesce(string_agg(btrim(p->>'name'),', ' order by ord),'')
    into roster,summary from jsonb_array_elements(p_scheduled_players) with ordinality as a(p,ord);
  g:=public.save_court_event(p_group_id,p_event_type,p_courts,p_date,p_start,p_end,p_titular_name,p_titular_lot,p_title,p_professor,summary,p_notes,p_professor_id,p_user,p_class_amount,p_repeat_weekly);
  if p_repeat_weekly then
    select class_series_id into sid from public.court_reservations where event_group=g;
    update sil_private.class_series set scheduled_players=roster where id=sid;
    update public.court_reservations set scheduled_players=roster where class_series_id=sid;
  else
    update public.court_reservations set scheduled_players=roster where event_group=g and status='reservada';
  end if;
  return g;
end;
$$;
revoke all on function public.save_court_event(uuid,text,smallint[],date,time,time,text,text,text,text,text,text,uuid,text,numeric,boolean,jsonb) from public;
grant execute on function public.save_court_event(uuid,text,smallint[],date,time,time,text,text,text,text,text,text,uuid,text,numeric,boolean,jsonb) to anon,authenticated;

CREATE OR REPLACE FUNCTION public.open_court_session(p_court smallint, p_reservation_id uuid, p_players jsonb, p_titular_name text, p_titular_lot text, p_titular_socio_id uuid, p_user text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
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

IF p_reservation_id IS NOT NULL THEN
SELECT event_type INTO v_event_type FROM public.court_reservations
WHERE id = p_reservation_id AND court = p_court AND status = 'reservada'
AND event_type IN ('reserva','clase')
AND reservation_date = v_now::date
AND (reservation_date + start_time) <= v_now AND (reservation_date + end_time) > v_now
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
WHERE r.court = p_court AND r.status = 'reservada' AND r.id IS DISTINCT FROM p_reservation_id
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
$function$
;
CREATE OR REPLACE FUNCTION public.update_court_session_players(p_session_id uuid, p_players jsonb, p_titular_name text, p_titular_lot text, p_titular_socio_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_type text; v_reservation uuid;
BEGIN
IF btrim(coalesce(p_titular_name,'')) = '' THEN
RAISE EXCEPTION 'titular_required';
END IF;
SELECT event_type,reservation_id INTO v_type,v_reservation FROM public.court_sessions WHERE id=p_session_id AND status='abierta' FOR UPDATE;
IF NOT FOUND THEN RAISE EXCEPTION 'session_not_open'; END IF;
IF jsonb_typeof(p_players) IS DISTINCT FROM 'array' OR jsonb_array_length(p_players) NOT BETWEEN 1 AND (CASE WHEN v_type='clase' THEN 50 ELSE 4 END) THEN
RAISE EXCEPTION 'invalid_players';
END IF;
IF v_reservation IS NOT NULL OR v_type='clase' THEN
  IF NOT sil_private.allowed('court_sessions',true) THEN RAISE EXCEPTION 'permission_denied'; END IF;
  p_players := sil_private.resolve_scheduled_players(p_players);
  p_titular_name := p_players->0->>'name';
  p_titular_lot := p_players->0->>'lot';
  p_titular_socio_id := case when (p_players->0->>'is_socio')::boolean then nullif(p_players->0->>'socio_id','')::uuid else null end;
END IF;

UPDATE public.court_sessions
SET players = p_players,
titular_name = btrim(p_titular_name),
titular_lot = btrim(coalesce(p_titular_lot,'')),
titular_socio_id = p_titular_socio_id
WHERE id = p_session_id AND status = 'abierta';
IF NOT FOUND THEN
RAISE EXCEPTION 'session_not_open';
END IF;

PERFORM public.sync_court_guest_charge(p_session_id);
END;
$function$
;
CREATE OR REPLACE FUNCTION public.sil_charge_class(p_session uuid, p_shift uuid, p_players jsonb, p_items jsonb, p_professor uuid, p_methods jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 u public.users:=sil_private.who(); s public.court_sessions; f public.professors;
 r record; cls public.court_session_items; player jsonb; entry jsonb; choices jsonb;
 n integer; i integer; units int; nr int:=0; numclasses int:=0;
 nm text; lot text; method text; lines jsonb; paid numeric; amount numeric; grand numeric:=0;
 sale uuid; sn text; nums text[]:='{}'; acc uuid; debt numeric; rate numeric; dt timestamp;
begin
 if u.id is null or not coalesce(sil_private.allowed('court_sessions',true),false) then raise exception 'Necesitás permiso de Reservas.';end if;
 perform 1 from public.shifts where id=p_shift and active for share;
 if not found then raise exception 'El turno de caja cambió. Actualizá la pantalla.';end if;
 select * into s from public.court_sessions where id=p_session for update;
 if not found or s.status<>'abierta' then raise exception 'La cancha ya se cerró. Revisá el historial antes de reintentar.';end if;
 n:=jsonb_array_length(s.players);
 if n is null or n not between 1 and (case when s.event_type='clase' then 50 else 4 end) or p_players is distinct from s.players or jsonb_array_length(p_methods) is distinct from n then raise exception 'Cambiaron los jugadores. Volvé a abrir la cancha desde Reservas.';end if;
 select * into f from public.professors where id=p_professor and active for share;
 if not found then raise exception 'Seleccioná un profesor activo.'; end if;
 rate:=coalesce(f.commission_rate,0); dt:=s.opened_at at time zone 'America/Argentina/Buenos_Aires';
 for r in select x.*,coalesce(p.requires_professor,false) as lesson from public.court_session_items x left join public.products p on p.id=x.product_id where x.session_id=s.id order by x.product_id,x.id for update of x loop
  nr:=nr+1;
  select value into entry from jsonb_array_elements(p_items) where value->>'id'=r.id::text;
  if entry is null or (entry->>'price')::numeric is distinct from r.price or (entry->>'quantity')::int is distinct from r.quantity or (entry->>'product_id')::uuid is distinct from r.product_id then raise exception 'Los consumos cambiaron. Actualizá el turno.';end if;
  if (entry->>'is_class')::boolean is distinct from r.lesson then raise exception 'Actualizá los productos de la cancha.';end if;
  if r.lesson then
   numclasses:=numclasses+1;
   select * into cls from public.court_session_items where id=r.id;
   if r.price<=0 or r.quantity not in (1,n) then raise exception 'Revisá el precio y la cantidad de clases.';end if;
   if lower(trim(r.product_name)) ~ '^clase *x[1-4]$' and right(trim(r.product_name),1)<>n::text then raise exception 'La clase elegida no coincide con la cantidad de jugadores.';end if;
   update public.court_session_items set quantity=n where id=r.id;
  else
   choices:=entry->'owners';
   if jsonb_array_length(choices) is distinct from r.quantity or exists(select from jsonb_array_elements_text(choices) v where case when v ~ '^[0-9]{1,2}$' then v::int>=n else true end) then raise exception 'Asigná cada consumo a un jugador.';end if;
  end if;
  if r.product_id is not null then
   units:=case when r.lesson then n else r.quantity end;
   update public.products set stock=stock-units where id=r.product_id and active and stock>=units;
   if not found then raise exception 'Producto inactivo o sin stock suficiente: %',r.product_name;end if;
  end if;
 end loop;
 if numclasses<>1 or nr is distinct from jsonb_array_length(p_items) then raise exception 'Seleccioná una sola tarifa de clase para el grupo.'; end if;
 for i in 0..n-1 loop
  player:=s.players->i; nm:=trim(player->>'name'); lot:=coalesce(trim(player->>'lot'),'');method:=p_methods->>i;
  if coalesce(nm,'')='' or method is null or method not in ('efectivo','transferencia','qr','expensas','cuenta_corriente') then raise exception 'Revisá los datos y el medio de pago de cada jugador.';end if;
  if method<>'efectivo' and (lot='' or lot ~ '^0+$') then raise exception 'Falta el lote válido de %.',nm;end if;
  if method in ('expensas','cuenta_corriente') and coalesce(player->>'socio_id','')<>'' and not exists(select 1 from public.socios where id=(player->>'socio_id')::uuid and trim(lot_number)=lot) then raise exception 'Revisá el lote registrado de %.',nm;end if;
  if method='expensas' and coalesce(player->>'socio_id','')='' and not exists(select 1 from public.socios where trim(lot_number)=lot and (lower(trim(first_name||' '||last_name))=lower(nm) or lower(trim(last_name||' '||first_name))=lower(nm))) then raise exception 'Seleccioná al socio registrado para facturar expensas a %.',nm; end if;
  lines:='[]'; amount:=0;
  for r in select * from public.court_session_items where session_id=s.id order by created_at,id loop
   if r.id=cls.id then units:=1; else
    select count(*) into units from jsonb_array_elements(p_items) a cross join lateral jsonb_array_elements_text(a->'owners') owner_index where a->>'id'=r.id::text and owner_index=i::text;
   end if;
   if units>0 then
    lines:=lines||jsonb_build_array(jsonb_build_object('product_id',coalesce(r.product_id::text,''),'product_name',r.product_name,'quantity',units,'price',r.price,'subtotal',r.price*units,'professor_id',case when r.id=cls.id then f.id end,'professor_name',case when r.id=cls.id then f.name end));
    amount:=amount+r.price*units;
   end if;
  end loop;
  grand:=grand+amount; sn:='V-'||s.session_number||'-'||(i+1)||'-'||left(s.id::text,8);nums:=array_append(nums,sn);
  insert into public.sales(sale_number,user_id,user_name,shift_id,items,subtotal,discount,total,payment_method,customer_name,customer_lot,payments,court_session_id,class_session_id)
  values(sn,u.id,u.full_name,p_shift,lines,amount,0,amount,method,nm,nullif(lot,''),jsonb_build_array(jsonb_build_object('method',method,'amount',amount)),case when i=0 then s.id end,s.id) returning id into sale;
  insert into public.cash_transactions(shift_id,type,category,amount,payment_method,description) values(p_shift,'income','venta',amount,method,'Venta '||sn||' - '||nm||' (Lote '||coalesce(nullif(lot,''),'-')||')'||case when method='cuenta_corriente' then ' [Cuenta Corriente]' else '' end);
  if method='cuenta_corriente' then
   perform pg_advisory_xact_lock(hashtextextended(lower(nm)||'/'||lot,0));
   select id into acc from public.customer_accounts where lower(trim(customer_name))=lower(nm) and trim(customer_lot)=lot order by created_at limit 1 for update;
   if acc is null then insert into public.customer_accounts(customer_name,customer_lot,total_debt) values(nm,lot,0) returning id into acc;end if;
   update public.customer_accounts set total_debt=coalesce(total_debt,0)+amount,updated_at=now() where id=acc returning total_debt into debt;
   insert into public.current_account_transactions(customer_account_id,customer_name,customer_lot,type,amount,balance_after,sale_id,sale_number,description,user_name,shift_id)
   values(acc,nm,lot,'cargo',amount,debt,sale,sn,'Venta '||sn,u.full_name,p_shift);
  end if;
  paid:=case when method='cuenta_corriente' then 0 else cls.price end;
  insert into public.professor_classes(professor_id,professor_name,product_id,product_name,sale_id,sale_number,court_session_id,court,class_date,class_time,quantity,gross_amount,collected_amount,commission_rate,commission_amount,collection_status)
  values(f.id,f.name,cls.product_id,cls.product_name,sale,sn,s.id,s.court,dt::date,dt::time,1,cls.price,paid,rate,round(cls.price*rate/100,2),case when paid=0 then 'pendiente' else 'pagada' end);
 end loop;
 if grand is distinct from (select sum(price*quantity) from public.court_session_items where session_id=s.id) then raise exception 'El detalle no coincide con el total.';end if;
 update public.court_sessions set total=grand,payment_method=case when (select count(distinct value) from jsonb_array_elements_text(p_methods))=1 then p_methods->>0 else 'mixto' end,professor_id=f.id,professor_name=f.name where id=s.id and status='cerrada';
 if not found then raise exception 'No se pudo confirmar el cierre de cancha.'; end if;
 return jsonb_build_object('numbers',nums,'total',grand);
end $function$
;
notify pgrst, 'reload schema';
