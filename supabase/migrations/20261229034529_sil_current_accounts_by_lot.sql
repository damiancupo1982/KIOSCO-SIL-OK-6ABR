-- Lot-level grouping preserves the original per-person accounts and cash links.
alter table public.current_account_transactions add column if not exists original_customer_name text;

create or replace function sil_private.keep_cc_buyer()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='INSERT' then
    new.original_customer_name:=new.customer_name;
  else
    new.original_customer_name:=coalesce(old.original_customer_name,old.customer_name);
  end if;
  return new;
end;
$$;
revoke all on function sil_private.keep_cc_buyer() from public,anon,authenticated;
drop trigger if exists sil_keep_cc_buyer on public.current_account_transactions;
create trigger sil_keep_cc_buyer before insert or update on public.current_account_transactions
for each row execute function sil_private.keep_cc_buyer();

create table if not exists sil_private.lot_payment_requests (
  id uuid primary key,
  lot text not null,
  shift_id uuid not null,
  amount numeric(14,2) not null,
  method text not null,
  created_at timestamptz not null default now()
);
alter table sil_private.lot_payment_requests enable row level security;
revoke all on sil_private.lot_payment_requests from public,anon,authenticated;

-- Same payment endpoint, with p_lot rather than p_account for the consolidated view.
create or replace function public.sil_receive_payment(p_id uuid,p_lot text,p_shift uuid,p_amount numeric,p_method text)
returns void language plpgsql security definer set search_path='' as $$
declare
  u public.users:=sil_private.who();
  lot_key text:=ltrim(btrim(coalesce(p_lot,'')),'0');
  previous sil_private.lot_payment_requests%rowtype;
  group_total numeric;
  allocated numeric:=0;
  a record;
begin
  if u.id is null or not coalesce(sil_private.allowed('customer_accounts',true),false) then raise exception 'Sin permiso'; end if;
  if btrim(coalesce(p_lot,'')) !~ '^[0-9]+$' or lot_key='' then raise exception 'El lote no está identificado.'; end if;
  if p_id is null or p_amount is null or p_amount not between 0.01 and 999999999 or p_amount<>round(p_amount,2)
    or p_method is null or p_method not in ('efectivo','transferencia','qr','expensas') then raise exception 'Revisá el monto y el medio de pago.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
  select * into previous from sil_private.lot_payment_requests where id=p_id;
  if found then
    if previous.lot=lot_key and previous.shift_id=p_shift and previous.amount=p_amount and previous.method=p_method then return; end if;
    raise exception 'El cobro ya fue registrado con otros datos.';
  end if;
  perform 1 from public.shifts where id=p_shift and active for share;
  if not found then raise exception 'El turno cambió. Actualizá la pantalla.'; end if;
  perform 1 from public.customer_accounts ca
    where btrim(coalesce(ca.customer_lot,'')) ~ '^[0-9]+$' and ltrim(btrim(ca.customer_lot),'0')=lot_key
    order by ca.id for update;
  select coalesce(sum(ca.total_debt),0) into group_total from public.customer_accounts ca
    where btrim(coalesce(ca.customer_lot,'')) ~ '^[0-9]+$' and ltrim(btrim(ca.customer_lot),'0')=lot_key;
  if p_amount>group_total then raise exception 'El monto supera la deuda actual del lote. Actualizá la pantalla.'; end if;

  -- Match outstanding charges to each individual balance, oldest unpaid consumption first.
  for a in
    with debtors as (
      select id,total_debt,created_at from public.customer_accounts ca
      where btrim(coalesce(ca.customer_lot,'')) ~ '^[0-9]+$' and ltrim(btrim(ca.customer_lot),'0')=lot_key and total_debt>0
    ), charges as (
      select t.id,t.customer_account_id,t.created_at,t.amount,d.total_debt,
        coalesce(sum(t.amount) over(partition by t.customer_account_id order by t.created_at desc,t.id desc rows between unbounded preceding and 1 preceding),0) newer
      from public.current_account_transactions t join debtors d on d.id=t.customer_account_id
      where t.type='cargo' and t.amount>0
    ), pieces as (
      select id,customer_account_id,created_at,greatest(0,least(amount,total_debt-newer)) as pending from charges
      union all
      select d.id,d.id,d.created_at,greatest(0,d.total_debt-coalesce((select sum(c.amount) from charges c where c.customer_account_id=d.id),0)) from debtors d
    ), assigned as (
      select customer_account_id,least(pending,greatest(0,p_amount-coalesce(sum(pending) over(order by created_at,id,customer_account_id rows between unbounded preceding and 1 preceding),0))) as amount
      from pieces where pending>0
    )
    select customer_account_id,sum(amount) as amount from assigned where amount>0 group by customer_account_id order by customer_account_id
  loop
    -- The existing payment operation preserves the link between cash and each account entry.
    perform public.sil_receive_payment(gen_random_uuid(),a.customer_account_id,p_shift,a.amount,p_method);
    allocated:=allocated+a.amount;
  end loop;
  if allocated<>p_amount then raise exception 'No se pudo distribuir el pago. No se registró ningún movimiento.'; end if;
  insert into sil_private.lot_payment_requests(id,lot,shift_id,amount,method) values(p_id,lot_key,p_shift,p_amount,p_method);
end;
$$;
revoke all on function public.sil_receive_payment(uuid,text,uuid,numeric,text) from public;
grant execute on function public.sil_receive_payment(uuid,text,uuid,numeric,text) to anon,authenticated;
notify pgrst,'reload schema';
