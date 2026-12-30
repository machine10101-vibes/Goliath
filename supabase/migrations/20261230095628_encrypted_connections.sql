create table public.goliath_connections (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  revision uuid not null default gen_random_uuid(),
  nonce text not null check (length(nonce) = 16 and nonce ~ '^[A-Za-z0-9+/]+$'),
  ciphertext text not null check (octet_length(ciphertext) between 24 and 4194304
    and ciphertext ~ '^[A-Za-z0-9+/]+=*$')
);

alter table public.goliath_connections enable row level security;
revoke all on public.goliath_connections from public, anon, authenticated;
grant select, insert (nonce,ciphertext), update (nonce,ciphertext) on public.goliath_connections to authenticated;

create policy read_connections on public.goliath_connections for select to authenticated
  using (user_id = (select auth.uid()));
create policy create_connections on public.goliath_connections for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy change_connections on public.goliath_connections for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create trigger rotate_revision before update on public.goliath_connections
  for each row execute function public.goliath_rotate_revision();
