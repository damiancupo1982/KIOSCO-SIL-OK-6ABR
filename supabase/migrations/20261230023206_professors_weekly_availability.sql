alter table public.professors add column if not exists weekly_availability smallint[] not null default '{}';
alter table public.professors add constraint professors_weekly_availability_valid check (cardinality(weekly_availability) <= 224 and array_position(weekly_availability,null) is null and 0 <= all(weekly_availability) and 223 >= all(weekly_availability));
comment on column public.professors.weekly_availability is 'Weekly half-hour slots, Monday=0, 32 slots per day from 07:00 to 23:00; index day*32+slot.';
