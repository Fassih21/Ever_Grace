-- Lovable SQL for review. This follows the installment schema in lovable-invoice-installments.md.
-- Review the deployed ten-argument save_visit_invoice signature and ledger triggers before rollout.
begin;

alter table public.visit_invoices
  add column if not exists description text,
  add column if not exists patient_name text,
  add column if not exists patient_gender text;

-- The save wrapper stages the note for its transaction and clears it before returning.
create table if not exists public.visit_invoice_note_requests (
  transaction_id xid8 not null,
  invoice_id uuid not null,
  description text not null,
  primary key (transaction_id, invoice_id)
);

alter table public.visit_invoice_note_requests enable row level security;
revoke all on table public.visit_invoice_note_requests from public, anon, authenticated;

-- Apply the note only if the original save inserts the requested invoice in this transaction.
create or replace function public.set_visit_invoice_insert_description()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_description text;
begin
  select n.description into v_description
  from public.visit_invoice_note_requests as n
  where n.transaction_id = pg_current_xact_id() and n.invoice_id = new.id;

  if found then
    new.description := v_description;
  end if;
  return new;
end;
$$;

revoke all on function public.set_visit_invoice_insert_description() from public, anon, authenticated;

drop trigger if exists set_visit_invoice_insert_description on public.visit_invoices;
create trigger set_visit_invoice_insert_description
  before insert on public.visit_invoices
  for each row execute function public.set_visit_invoice_insert_description();

-- The note overload delegates the original save, including its locks and any first payment.
create or replace function public.save_visit_invoice(
  p_invoice_id uuid,
  p_appointment_id uuid,
  p_phone text,
  p_name text,
  p_gender text,
  p_date date,
  p_time time without time zone,
  p_items jsonb,
  p_discount integer,
  p_paid integer,
  p_method public.payment_method,
  p_description text
)
returns setof public.visit_invoices
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_description text := nullif(btrim(p_description, E' \t\n\r\f'), '');
  v_transaction_id xid8;
begin
  if not exists (
    select 1
    from public.profiles as p
    join public.user_roles as r on r.user_id = p.id
    where p.id = auth.uid() and p.is_active and r.role in ('owner', 'manager')
  ) then
    raise exception 'Only active clinic owners and managers can save invoices.' using errcode = '42501';
  end if;

  if v_description is not null then
    v_transaction_id := pg_current_xact_id();
    insert into public.visit_invoice_note_requests (transaction_id, invoice_id, description)
    values (v_transaction_id, p_invoice_id, v_description);
  end if;

  return query
  select * from public.save_visit_invoice(
    p_invoice_id, p_appointment_id, p_phone, p_name, p_gender, p_date,
    p_time, p_items, p_discount, p_paid, p_method
  );

  if v_transaction_id is not null then
    delete from public.visit_invoice_note_requests as n
    where n.transaction_id = v_transaction_id and n.invoice_id = p_invoice_id;
  end if;
end;
$$;

revoke all on function public.save_visit_invoice(uuid, uuid, text, text, text, date, time, jsonb, integer, integer, public.payment_method, text) from public, anon;
grant execute on function public.save_visit_invoice(uuid, uuid, text, text, text, date, time, jsonb, integer, integer, public.payment_method, text) to authenticated;

-- Incoming payments and edits take the same appointment row lock before checking the balance.
create or replace function public.check_invoiced_appointment_payment()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_total integer;
  v_paid numeric;
begin
  select a.total_amount into v_total
  from public.appointments as a
  where a.id = new.appointment_id
  for no key update;

  if not exists (select 1 from public.visit_invoices as i where i.appointment_id = new.appointment_id) then
    return new;
  end if;

  select coalesce(sum(p.amount), 0) into v_paid
  from public.payments as p
  where p.appointment_id = new.appointment_id and p.voided = false;

  if v_paid + new.amount > v_total then
    raise exception 'Payment exceeds the remaining amount due on this invoice.' using errcode = '22023';
  end if;
  return new;
end;
$$;

revoke all on function public.check_invoiced_appointment_payment() from public, anon, authenticated;

drop trigger if exists check_invoiced_appointment_payment on public.payments;
create trigger check_invoiced_appointment_payment
  before insert on public.payments
  for each row when (new.voided = false and new.amount > 0)
  execute function public.check_invoiced_appointment_payment();

-- Ensure appointment billing stays in sync when an invoice exists.
create or replace function public.check_invoiced_appointment_amounts()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if exists (
    select 1 from public.visit_invoices as i
    where i.appointment_id = new.id
      and (i.total, i.discount) is distinct from (new.total_amount, new.discount_amount)
  ) then
    raise exception 'Edit the visit total and discount from its saved invoice.' using errcode = '22023';
  end if;
  return new;
end;
$$;

revoke all on function public.check_invoiced_appointment_amounts() from public, anon, authenticated;

drop trigger if exists check_invoiced_appointment_amounts on public.appointments;
create trigger check_invoiced_appointment_amounts
  before update of total_amount, discount_amount on public.appointments
  for each row when ((old.total_amount, old.discount_amount) is distinct from (new.total_amount, new.discount_amount))
  execute function public.check_invoiced_appointment_amounts();

create or replace function public.update_visit_invoice(
  p_invoice_id uuid,
  p_name text,
  p_gender text,
  p_date date,
  p_time time without time zone,
  p_items jsonb,
  p_discount integer,
  p_description text
)
returns setof public.visit_invoices
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_name text := nullif(btrim(p_name, E' \t\n\r\f'), '');
  v_gender text := nullif(btrim(p_gender, E' \t\n\r\f'), '');
  v_items jsonb;
  v_subtotal numeric;
  v_total integer;
  v_paid numeric;
  v_appointment_id uuid;
  v_invoice public.visit_invoices%rowtype;
begin
  if not exists (
    select 1
    from public.profiles as p
    join public.user_roles as r on r.user_id = p.id
    where p.id = auth.uid() and p.is_active and r.role in ('owner', 'manager')
  ) then
    raise exception 'Only active clinic owners and managers can edit invoices.' using errcode = '42501';
  end if;

  if v_name is null or p_date is null or not isfinite(p_date) then
    raise exception 'Enter a patient name and a valid invoice date.' using errcode = '22023';
  end if;
  if v_gender is not null and v_gender not in ('female', 'male', 'other') then
    raise exception 'Select a valid gender.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Add at least one procedure with a unit price.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) = 0 then
    raise exception 'Add at least one procedure with a unit price.' using errcode = '22023';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_items) as item(value)
    where jsonb_typeof(item.value -> 'name') is distinct from 'string'
      or nullif(btrim(item.value ->> 'name', E' \t\n\r\f'), '') is null
      or case when jsonb_typeof(item.value -> 'qty') = 'number' and jsonb_typeof(item.value -> 'price') = 'number'
        then (item.value ->> 'qty')::numeric <= 0 or (item.value ->> 'price')::numeric <= 0
        else true
      end
  ) then
    raise exception 'Enter a procedure name, positive quantity and positive unit price for each item.' using errcode = '22023';
  end if;

  select sum((item.value ->> 'qty')::numeric * (item.value ->> 'price')::numeric),
         jsonb_agg(jsonb_build_object(
           'name', btrim(item.value ->> 'name', E' \t\n\r\f'),
           'qty', item.value -> 'qty',
           'price', item.value -> 'price'
         ) order by item.position)
    into v_subtotal, v_items
  from jsonb_array_elements(p_items) with ordinality as item(value, position);

  if v_subtotal <> trunc(v_subtotal) or v_subtotal > 2147483647 then
    raise exception 'Enter valid whole-rupee billing amounts.' using errcode = '22023';
  end if;
  if p_discount is null or p_discount < 0 or p_discount > v_subtotal then
    raise exception 'Enter a whole-rupee discount between zero and the subtotal.' using errcode = '22023';
  end if;
  v_total := v_subtotal::integer - p_discount;

  select a.id into v_appointment_id
  from public.visit_invoices as i
  join public.appointments as a on a.id = i.appointment_id
  where i.id = p_invoice_id
  for no key update of a;
  if not found then
    raise exception 'Saved visit invoice was not found.' using errcode = 'P0002';
  end if;

  select coalesce(sum(p.amount), 0) into v_paid
  from public.payments as p
  where p.appointment_id = v_appointment_id and p.voided = false;
  if v_total < v_paid then
    raise exception 'Total cannot be less than the amount already paid (Rs %).', v_paid using errcode = '22023';
  end if;

  update public.visit_invoices as i
  set patient_name = v_name,
      patient_gender = v_gender,
      inv_date = p_date,
      inv_time = p_time,
      items = v_items,
      discount = p_discount,
      total = v_total,
      description = nullif(btrim(p_description, E' \t\n\r\f'), '')
  where i.id = p_invoice_id and i.appointment_id = v_appointment_id
  returning i.* into v_invoice;
  if not found then
    raise exception 'Saved visit invoice was not found.' using errcode = 'P0002';
  end if;

  update public.appointments as a
  set total_amount = v_total, discount_amount = p_discount
  where a.id = v_appointment_id;

  return next v_invoice;
end;
$$;

revoke all on function public.update_visit_invoice(uuid, text, text, date, time, jsonb, integer, text) from public, anon;
grant execute on function public.update_visit_invoice(uuid, text, text, date, time, jsonb, integer, text) to authenticated;

notify pgrst, 'reload schema';
commit;
