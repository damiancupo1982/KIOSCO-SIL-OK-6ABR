-- Agenda: importes informativos y series semanales sin vencimiento. No genera ventas.
alter table public.court_reservations
  add column if not exists class_amount numeric(12,2) check (class_amount >= 0),
  add column if not exists class_series_id uuid;

create table if not exists sil_private.class_series (
  id uuid primary key default gen_random_uuid(),
  court smallint not null,
  first_date date not null,
  start_time time not null,
  end_time time not null,
  professor_id uuid not null references public.professors(id),
  professor text not null,
  student text not null,
  notes text not null,
  amount numeric(12,2),
  created_by text not null,
  next_date date not null,
  active boolean not null default true,
  last_conflict date
);
alter table sil_private.class_series enable row level security;
revoke all on sil_private.class_series from public, anon, authenticated;
create index if not exists court_reservations_class_series_idx
  on public.court_reservations(class_series_id, reservation_date) where class_series_id is not null;

create or replace function sil_private.fill_class_series(p_id uuid, p_until date, p_strict boolean)
returns void language plpgsql security invoker set search_path = '' as $$
declare s sil_private.class_series%rowtype; g uuid; d date;
begin
  select * into s from sil_private.class_series where id=p_id for update;
  if not found or not s.active then return; end if;
  d:=s.next_date;
  while d <= p_until loop
    begin
      g:=public.save_court_event(null,'clase',array[s.court],d,s.start_time,s.end_time,
        '','','',s.professor,s.student,s.notes,s.professor_id,s.created_by);
      update public.court_reservations set class_amount=s.amount,class_series_id=s.id where event_group=g;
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
$$;
revoke all on function sil_private.fill_class_series(uuid,date,boolean) from public,anon,authenticated;

-- An overload keeps old clients and every other event type unchanged.
create or replace function public.save_court_event(
  p_group_id uuid,p_event_type text,p_courts smallint[],p_date date,p_start time,p_end time,
  p_titular_name text,p_titular_lot text,p_title text,p_professor text,p_student text,p_notes text,
  p_professor_id uuid,p_user text,p_class_amount numeric,p_repeat_weekly boolean
) returns uuid language plpgsql security definer set search_path = '' as $$
declare g uuid; sid uuid;
begin
  if not sil_private.allowed('court_reservations',true) then raise exception 'permission_denied'; end if;
  if p_event_type <> 'clase' then raise exception 'invalid_event'; end if;
  if p_class_amount is not null and (p_class_amount < 0 or p_class_amount > 9999999999.99) then raise exception 'invalid_amount'; end if;
  if p_repeat_weekly then
    if p_group_id is not null or cardinality(p_courts)<>1 or p_courts[1] not between 0 and 3
       or p_date is null or p_start is null or p_end is null or p_end<=p_start
       or p_professor_id is null or nullif(btrim(p_student),'') is null or p_class_amount is null
    then raise exception 'invalid_weekly_class'; end if;
    insert into sil_private.class_series(court,first_date,start_time,end_time,professor_id,professor,student,notes,amount,created_by,next_date)
      values(p_courts[1],p_date,p_start,p_end,p_professor_id,coalesce(p_professor,''),p_student,coalesce(p_notes,''),p_class_amount,coalesce(p_user,''),p_date)
      returning id into sid;
    perform sil_private.fill_class_series(sid,p_date+364,true);
    select event_group into g from public.court_reservations where class_series_id=sid and reservation_date=p_date;
  else
    g:=public.save_court_event(p_group_id,p_event_type,p_courts,p_date,p_start,p_end,
      p_titular_name,p_titular_lot,p_title,p_professor,p_student,p_notes,p_professor_id,p_user);
    update public.court_reservations set class_amount=p_class_amount where event_group=g and status='reservada';
  end if;
  return g;
end;
$$;
revoke all on function public.save_court_event(uuid,text,smallint[],date,time,time,text,text,text,text,text,text,uuid,text,numeric,boolean) from public;
grant execute on function public.save_court_event(uuid,text,smallint[],date,time,time,text,text,text,text,text,text,uuid,text,numeric,boolean) to anon,authenticated;

create or replace function public.cancel_court_event(p_group_id uuid,p_future boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.court_reservations%rowtype;
begin
  if not sil_private.allowed('court_reservations',true) then raise exception 'permission_denied'; end if;
  if not p_future then perform public.cancel_court_event(p_group_id); return; end if;
  select * into r from public.court_reservations where event_group=p_group_id and status='reservada' and event_type='clase';
  if not found or r.class_series_id is null or r.reservation_date < (now() at time zone 'America/Argentina/Buenos_Aires')::date then raise exception 'event_not_editable'; end if;
  update sil_private.class_series set active=false where id=r.class_series_id;
  update public.court_reservations set status='cancelada',updated_at=now()
    where class_series_id=r.class_series_id and reservation_date>=r.reservation_date and status='reservada';
end;
$$;
revoke all on function public.cancel_court_event(uuid,boolean) from public;
grant execute on function public.cancel_court_event(uuid,boolean) to anon,authenticated;

create or replace function sil_private.extend_class_series()
returns void language plpgsql security invoker set search_path = '' as $$
declare s record; today date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
begin
  for s in select id from sil_private.class_series where active and next_date<=today+364 loop
    perform sil_private.fill_class_series(s.id,today+364,false);
  end loop;
end;
$$;
revoke all on function sil_private.extend_class_series() from public,anon,authenticated;
create extension if not exists pg_cron with schema pg_catalog;
select cron.schedule('sil-extend-weekly-classes','15 6 * * *','select sil_private.extend_class_series()');
notify pgrst, 'reload schema';
