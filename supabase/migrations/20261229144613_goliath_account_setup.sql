create table public.goliath_setups (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  revision uuid not null default gen_random_uuid(),
  setup jsonb not null check (
    jsonb_typeof(setup) = 'object' and octet_length(setup::text) <= 3145728 and
    setup - array['prompts','agents','agent','voice','speak','model'] = '{}'::jsonb
  )
);

alter table public.goliath_setups enable row level security;
revoke all on public.goliath_setups from public, anon, authenticated;
grant select, insert (setup), update (setup) on public.goliath_setups to authenticated;

create policy read_own_setup on public.goliath_setups for select to authenticated
  using (user_id = (select auth.uid()));
create policy create_own_setup on public.goliath_setups for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy update_own_setup on public.goliath_setups for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Each client conditions PATCH on the revision it read. A stale write updates zero rows.
create function public.goliath_rotate_revision() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  new.revision := gen_random_uuid();
  return new;
end;
$$;
revoke execute on function public.goliath_rotate_revision() from public, anon, authenticated;
create trigger rotate_revision before update on public.goliath_setups
  for each row execute function public.goliath_rotate_revision();
