-- Persist which sessions actually used the Superadministrador entry point.
alter table sil_private.sessions add column owner_login boolean not null default false;
alter function public.sil_login(text,text) rename to issue_sil_session;
alter function public.issue_sil_session(text,text) set schema sil_private;
revoke all on function sil_private.issue_sil_session(text,text) from public,anon,authenticated;
create function public.sil_login(login text,pass text) returns text
language plpgsql security definer set search_path='' as $$
declare tok text;
begin
 tok:=sil_private.issue_sil_session(login,pass);
 if login is null and tok is not null then
  update sil_private.sessions set owner_login=true where token_hash=extensions.digest(tok,'sha256');
 end if;
 return tok;
end $$;
revoke all on function public.sil_login(text,text) from public;
grant execute on function public.sil_login(text,text) to anon,authenticated;

alter table public.cash_transactions add column receipt_sale_id uuid, add column account_entry_id uuid,
 add column customer_name text, add column customer_lot text;
create index cash_receipt_sale on public.cash_transactions(receipt_sale_id) where receipt_sale_id is not null;
create unique index cash_account_entry on public.cash_transactions(account_entry_id) where account_entry_id is not null;
update public.cash_transactions c set receipt_sale_id=s.id from public.sales s where c.category='venta' and c.type='income'
 and s.shift_id=c.shift_id and s.sale_number=split_part(c.description,' ',2);
-- The legacy client inserted these two records consecutively. Accept only unique pairs in both directions.
with pairs as (
 select c.id cash,t.id entry,count(*) over(partition by c.id) nc,count(*) over(partition by t.id) nt
 from public.cash_transactions c join public.current_account_transactions t on t.type='pago' and t.shift_id=c.shift_id
 and t.amount=c.amount and t.payment_method=c.payment_method and t.created_at between c.created_at-interval '3 seconds' and c.created_at
 where c.type='income' and c.category='cuenta_corriente'
)
update public.cash_transactions c set account_entry_id=p.entry from pairs p where c.id=p.cash and nc=1 and nt=1;

create function sil_private.link_cash() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.category='venta' and new.type='income' then
  select id into new.receipt_sale_id from public.sales where shift_id=new.shift_id and sale_number=split_part(new.description,' ',2);
 elsif new.category='cuenta_corriente' and new.type='income' and new.account_entry_id is null then
  select case when count(*)=1 then (array_agg(t.id))[1] end into new.account_entry_id
  from public.current_account_transactions t where t.type='pago' and t.shift_id=new.shift_id
   and t.amount=new.amount and t.payment_method=new.payment_method and t.created_at between new.created_at-interval '30 seconds' and new.created_at
   and new.description='Pago cta. cte. - '||t.customer_name||' (Lote '||coalesce(nullif(t.customer_lot,''),'-')||')'
   and not exists(select from public.cash_transactions where account_entry_id=t.id);
 end if;
 return new;
end $$;
revoke all on function sil_private.link_cash() from public,anon,authenticated;
create trigger sil_link_receipt before insert on public.cash_transactions for each row execute function sil_private.link_cash();

create table sil_private.cash_corrections(
 id bigint generated always as identity primary key, changed_at timestamptz not null default now(),
 actor uuid not null, cash_id uuid not null, previous jsonb not null, replacement jsonb);
revoke all on sil_private.cash_corrections from public,anon,authenticated;
create policy sil_cash_correct_update on public.cash_transactions as restrictive for update to anon,authenticated using(type<>'income') with check(type<>'income');
create policy sil_cash_correct_delete on public.cash_transactions as restrictive for delete to anon,authenticated using(type<>'income');
create policy sil_sale_correct_update on public.sales as restrictive for update to anon,authenticated using(false);
create policy sil_sale_correct_delete on public.sales as restrictive for delete to anon,authenticated using(false);

-- Apply a signed delta to the account and all subsequent running balances, keeping any opening balance.
create function sil_private.cash_delta(acct uuid, stamp timestamptz, entry uuid, delta numeric) returns numeric
language plpgsql set search_path='' as $$
declare closing numeric; later numeric;
begin
 update public.customer_accounts set total_debt=total_debt+delta,updated_at=now() where id=acct returning total_debt into strict closing;
 update public.current_account_transactions set balance_after=balance_after+delta where customer_account_id=acct and (created_at,id)>(stamp,entry);
 select coalesce(sum(case when type='cargo' then amount else -amount end),0) into later from public.current_account_transactions
 where customer_account_id=acct and (created_at,id)>(stamp,entry);
 return closing-later;
end $$;
revoke all on function sil_private.cash_delta(uuid,timestamptz,uuid,numeric) from public,anon,authenticated;

create function public.sil_receive_payment(p_id uuid,p_account uuid,p_shift uuid,p_amount numeric,p_method text)
returns void language plpgsql security definer set search_path='' as $$
declare u public.users:=sil_private.who(); a public.customer_accounts; entry uuid; c public.cash_transactions;
begin
 if u.id is null or not coalesce(sil_private.allowed('customer_accounts',true),false) then raise exception 'Sin permiso'; end if;
 if p_id is null or p_amount is null or p_amount not between 0.01 and 999999999 or p_amount<>round(p_amount,2)
 or p_method is null or p_method not in ('efectivo','transferencia','qr','expensas') then raise exception 'Revisá el monto y el medio de pago.'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
 select * into c from public.cash_transactions where id=p_id;
 if found then
  if c.category='cuenta_corriente' and c.amount=p_amount and c.payment_method=p_method and c.shift_id=p_shift and exists(
   select from public.current_account_transactions where id=c.account_entry_id and customer_account_id=p_account) then return;end if;
  raise exception 'El cobro ya fue registrado con otros datos.';
 end if;
 perform 1 from public.shifts where id=p_shift and active for share;
 if not found then raise exception 'El turno cambió. Actualizá la pantalla.';end if;
 select * into strict a from public.customer_accounts where id=p_account for update;
 if p_amount>a.total_debt then raise exception 'El monto supera la deuda actual.';end if;
 update public.customer_accounts set total_debt=total_debt-p_amount,updated_at=now() where id=a.id;
 insert into public.current_account_transactions(customer_account_id,customer_name,customer_lot,type,amount,balance_after,payment_method,description,user_name,shift_id)
 values(a.id,a.customer_name,a.customer_lot,'pago',p_amount,a.total_debt-p_amount,p_method,'Pago de cuenta corriente',u.full_name,p_shift) returning id into entry;
 insert into public.cash_transactions(id,shift_id,type,category,amount,payment_method,account_entry_id,customer_name,customer_lot,description)
 values(p_id,p_shift,'income','cuenta_corriente',p_amount,p_method,entry,a.customer_name,a.customer_lot,'Pago cta. cte. - '||a.customer_name||' (Lote '||coalesce(nullif(a.customer_lot,''),'-')||')');
end $$;
revoke all on function public.sil_receive_payment(uuid,uuid,uuid,numeric,text) from public;
grant execute on function public.sil_receive_payment(uuid,uuid,uuid,numeric,text) to anon,authenticated;

create function public.sil_correct_cash(p_id uuid,p_action text default 'read',p_version text default null,
 p_method text default null,p_amount numeric default null,p_name text default '',p_lot text default '')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 u public.users:=sil_private.who(); c public.cash_transactions; s public.sales; old public.current_account_transactions;
 acct public.customer_accounts; nm text:=trim(coalesce(p_name,'')); lotno text:=trim(coalesce(p_lot,''));
 rev text; removing boolean; before_data jsonb; suffix text; total_paid numeric; outstanding numeric;
 ledger_kind text; ledger_amount numeric; entry uuid; stamp timestamptz; balance_at numeric;
 full_payments jsonb; main_method text; sid uuid; anchor uuid; court_amount numeric; court_method text;
 new_items jsonb; denom numeric; running numeric; allocated numeric; part numeric; line jsonb;
begin
 if u.id is null or u.role<>'admin' or not exists(select from sil_private.sessions ss join sil_private.owner_access o on o.uid=ss.uid
  where ss.uid=u.id and ss.owner_login and ss.expires>now() and ss.token_hash=extensions.digest(split_part(current_setting('request.headers',true)::jsonb->>'x-client-info','/',2),'sha256'))
 then raise exception 'Volvé a ingresar con la clave de superadministrador.';end if;
 if p_action is null or p_action not in ('read','save','delete') then raise exception 'Acción inválida.';end if;
 perform pg_advisory_xact_lock(824608);
 select * into c from public.cash_transactions where id=p_id and type='income' for update;
 if not found then raise exception 'Este cobro ya no está disponible. Actualizá la caja.';end if;
 select * into s from public.sales where id=c.receipt_sale_id for update;
 if c.category='venta' and s.id is null then raise exception 'Falta el vínculo con la venta original.';end if;
 if s.id is not null then
  select sum(amount) into total_paid from public.cash_transactions where receipt_sale_id=s.id;
  select * into old from public.current_account_transactions where sale_id=s.id and type='cargo' for update;
 else
  select * into old from public.current_account_transactions where id=c.account_entry_id for update;
  if c.category='cuenta_corriente' and old.id is null then raise exception 'Falta el vínculo con el pago de cuenta corriente.';end if;
 end if;
 select concat_ws('/',x.xmin::text,(select y.xmin::text from public.sales y where y.id=s.id),
  (select z.xmin::text from public.current_account_transactions z where z.id=old.id)) into rev from public.cash_transactions x where x.id=c.id;
 if p_action='read' then return jsonb_build_object('version',rev,'name',coalesce(s.customer_name,old.customer_name,c.customer_name,''),
  'lot',coalesce(s.customer_lot,old.customer_lot,c.customer_lot,''),'amount',c.amount,'method',c.payment_method,
  'receipt',s.sale_number,'receiptTotal',s.total,'otherPayments',coalesce(total_paid-c.amount,0),'repayment',c.category='cuenta_corriente');end if;
 if p_version is distinct from rev then raise exception 'El cobro cambió. Volvé a abrir el detalle.';end if;
 if p_action='save' and (p_method is null or p_method not in ('efectivo','transferencia','qr','expensas','cuenta_corriente')
  or p_amount is null or p_amount not between 0.01 and 999999999 or round(p_amount,2)<>p_amount or length(nm)>200 or length(lotno)>100)
 then raise exception 'Revisá los datos del cobro.';end if;
 removing:=p_action='delete' or (c.category='cuenta_corriente' and p_method='cuenta_corriente');
 if p_action='save' and removing and (p_amount<>c.amount or nm<>old.customer_name or lotno<>coalesce(old.customer_lot,'')) then
  raise exception 'Para deshacer un pago de deuda, conservá el monto y el cliente originales.';end if;
 if p_action='delete' then nm:=coalesce(s.customer_name,c.customer_name,'');lotno:=coalesce(s.customer_lot,c.customer_lot,'');end if;
 if not removing and p_method<>'efectivo' and (nm='' or lotno='' or lotno~'^0+$') then raise exception 'Ingresá el nombre y un lote válido.';end if;
 before_data:=jsonb_build_object('movement',to_jsonb(c),'sale',to_jsonb(s),'account',to_jsonb(old));
 suffix:=case when nm<>'' or lotno<>'' then ' - '||nm||' (Lote '||coalesce(nullif(lotno,''),'-')||')' else '' end;
 if removing then delete from public.cash_transactions where id=c.id;
 else update public.cash_transactions set amount=p_amount,payment_method=p_method,customer_name=nullif(nm,''),customer_lot=nullif(lotno,''),
  description=case when c.category='cuenta_corriente' then 'Pago cta. cte.'||suffix else c.description end where id=c.id;end if;
 if s.id is not null then
  update public.cash_transactions set customer_name=nullif(nm,''),customer_lot=nullif(lotno,''),
   description='Venta '||s.sale_number||suffix||case when payment_method='cuenta_corriente' then ' [Cuenta Corriente]' else '' end
   where receipt_sale_id=s.id;
  select coalesce(sum(v),0),coalesce(sum(v)filter(where m='cuenta_corriente'),0),jsonb_agg(jsonb_build_object('method',m,'amount',v) order by m),
   (array_agg(m order by m<>'efectivo',m))[1] into total_paid,outstanding,full_payments,main_method
   from(select payment_method m,sum(amount) v from public.cash_transactions where receipt_sale_id=s.id group by 1) pay;
  ledger_amount:=outstanding;
 else ledger_amount:=case when removing then 0 when p_method='cuenta_corriente' or c.category='cuenta_corriente' then p_amount else 0 end;end if;
 ledger_kind:=case when c.category='cuenta_corriente' then 'pago' else 'cargo' end;
 if old.id is not null then
  perform sil_private.cash_delta(old.customer_account_id,old.created_at,old.id,case when old.type='pago' then old.amount else -old.amount end);
  delete from public.current_account_transactions where id=old.id;
 end if;
 if ledger_amount>0 then
  if nm='' or (ledger_kind='cargo' and (lotno='' or lotno~'^0+$')) then raise exception 'Ingresá el cliente y su lote.';end if;
  perform pg_advisory_xact_lock(hashtextextended(lower(nm)||'/'||lotno,0));
  select * into acct from public.customer_accounts where lower(trim(customer_name))=lower(nm) and coalesce(trim(customer_lot),'')=lotno
   order by (id=old.customer_account_id) desc,created_at,id limit 1 for update;
  if acct.id is null then
   if ledger_kind='pago' then raise exception 'No existe cuenta corriente para ese cliente y lote.';end if;
   insert into public.customer_accounts(customer_name,customer_lot,total_debt) values(nm,lotno,0) returning * into acct;
  end if;
  if ledger_kind='pago' and ledger_amount>acct.total_debt then raise exception 'El pago supera la deuda disponible.';end if;
  entry:=coalesce(old.id,gen_random_uuid());stamp:=coalesce(old.created_at,c.created_at);
  balance_at:=sil_private.cash_delta(acct.id,stamp,entry,case when ledger_kind='pago' then -ledger_amount else ledger_amount end);
  insert into public.current_account_transactions(id,customer_account_id,customer_name,customer_lot,type,amount,balance_after,
   sale_id,sale_number,payment_method,description,user_name,shift_id,created_at)
   values(entry,acct.id,acct.customer_name,acct.customer_lot,ledger_kind,ledger_amount,balance_at,s.id,s.sale_number,
   case when ledger_kind='pago' then p_method end,case when ledger_kind='pago' then 'Pago de cuenta corriente' else coalesce('Venta '||s.sale_number,c.description) end,u.full_name,c.shift_id,stamp);
 end if;
 if s.id is null and not removing then update public.cash_transactions set account_entry_id=entry where id=c.id;end if;
 if s.id is not null then
  sid:=coalesce(s.class_session_id,s.court_session_id);
  if total_paid=0 then
   update sil_private.lessons set sale_id=null,paid_by=null where sale_id=s.id;
   delete from public.professor_classes pc where sale_id=s.id and settlement_id is null and not exists(select from public.professor_settlement_items where professor_class_id=pc.id);
   update public.professor_classes set sale_id=null,collection_status='anulada',collected_amount=0 where sale_id=s.id;
   update public.products p set stock=p.stock+b.qty from (select nullif(it->>'product_id','')::uuid product,sum((it->>'quantity')::int)::int qty
    from jsonb_array_elements(s.items) it group by 1)b where p.id=b.product;
   delete from public.sales where id=s.id;
  else
   new_items:=s.items;
   if total_paid<>s.total then
    select sum((it->>'subtotal')::numeric) into denom from jsonb_array_elements(s.items) it;
    if coalesce(denom,0)<=0 then raise exception 'El detalle del comprobante no tiene importes distribuibles.';end if;
    new_items:='[]';running:=0;allocated:=0;
    for line in select * from jsonb_array_elements(s.items) loop
     running:=running+(line->>'subtotal')::numeric;part:=round(total_paid*running/denom,2)-allocated;allocated:=allocated+part;
     new_items:=new_items||jsonb_build_array(line||jsonb_build_object('subtotal',part,'price',part/(line->>'quantity')::numeric));
    end loop;
   end if;
   update public.sales set customer_name=nullif(nm,''),customer_lot=nullif(lotno,''),total=total_paid,
    subtotal=case when total_paid=s.total then s.subtotal else total_paid end,discount=case when total_paid=s.total then s.discount else 0 end,
    payments=full_payments,payment_method=main_method,items=new_items where id=s.id;
   update sil_private.lessons set student=nm,lot=lotno,amount=total_paid where sale_id=s.id;
   update public.professor_classes pc set gross_amount=round(pc.gross_amount*total_paid/nullif(s.total,0),2),
    collected_amount=round(pc.gross_amount*(total_paid-outstanding)/nullif(s.total,0),2),
    commission_amount=round(pc.gross_amount*total_paid/nullif(s.total,0)*pc.commission_rate/100,2),
    collection_status=case when outstanding=0 then 'pagada' else 'pendiente' end,updated_at=now() where sale_id=s.id;
  end if;
  if sid is not null then
   perform 1 from public.court_sessions where id=sid for update;
   select (array_agg(id order by court_session_id is null,date,id))[1],coalesce(sum(total),0) into anchor,court_amount
    from public.sales where coalesce(class_session_id,court_session_id)=sid;
   select case when count(distinct p->>'method')>1 then 'mixto' else min(p->>'method') end into court_method
    from public.sales r cross join lateral jsonb_array_elements(r.payments)p where coalesce(class_session_id,court_session_id)=sid;
   update public.court_sessions set total=court_amount,sale_id=anchor,payment_method=court_method where id=sid;
  end if;
  update public.shifts set total_sales=(select coalesce(sum(total),0) from public.sales where shift_id=c.shift_id) where id=c.shift_id and not active;
 end if;
 insert into sil_private.cash_corrections(actor,cash_id,previous,replacement) values(u.id,c.id,before_data,(select to_jsonb(x) from public.cash_transactions x where x.id=c.id));
 return jsonb_build_object('removed',removing);
end $$;
revoke all on function public.sil_correct_cash(uuid,text,text,text,numeric,text,text) from public;
grant execute on function public.sil_correct_cash(uuid,text,text,text,numeric,text,text) to anon,authenticated;

CREATE OR REPLACE FUNCTION public.sil_check()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare path text:=ltrim(current_setting('request.path',true),'/'); verb text:=current_setting('request.method',true);
begin
 if current_setting('role',true) not in ('anon','authenticated') or verb='OPTIONS' then return;end if;
 if path in ('rpc/sil_login','rpc/sil_logout','rpc/sil_context','rpc/sil_lessons','rpc/sil_lesson','rpc/sil_shift','rpc/sil_accounts','rpc/sil_save_account','rpc/sil_report','rpc/sil_charge_class','rpc/sil_receive_payment','rpc/sil_correct_cash') then return;end if;
 if not coalesce(sil_private.allowed(path,verb not in ('GET','HEAD')),false) then raise sqlstate 'PT403' using message='Sin autorización. Volvé a ingresar en SIL.';end if;
end $function$
;
