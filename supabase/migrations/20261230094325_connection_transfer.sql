-- No plaintext credentials or decryption keys. One encrypted package per user.
create schema if not exists goliath_private;
revoke all on schema goliath_private from public, anon;
grant usage on schema goliath_private to authenticated;

create table goliath_private.transfers (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  ticket uuid not null default gen_random_uuid(),
  ciphertext text not null check (octet_length(ciphertext) between 40 and 65536),
  expires_at timestamptz not null default (now() + interval '10 minutes')
);
alter table goliath_private.transfers enable row level security;
revoke all on goliath_private.transfers from public, anon, authenticated;
grant select, delete, insert (ciphertext) on goliath_private.transfers to authenticated;
create policy transfer_owner on goliath_private.transfers for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Keep the table out of the Data API. Each function runs with caller privileges.
create function public.goliath_send_connections(payload text) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare result uuid;
begin
  delete from goliath_private.transfers where user_id = auth.uid();
  insert into goliath_private.transfers(ciphertext) values (payload) returning ticket into result;
  return result;
end;
$$;
create function public.goliath_get_connections() returns table(ticket uuid, ciphertext text)
language sql security invoker set search_path = '' as $$
  select t.ticket, t.ciphertext from goliath_private.transfers t
    where t.user_id = auth.uid() and t.expires_at > now();
$$;
create function public.goliath_finish_connections(expected uuid) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  delete from goliath_private.transfers where user_id = auth.uid()
    and ticket = expected and expires_at > now();
  return found;
end;
$$;
revoke execute on function public.goliath_send_connections(text), public.goliath_get_connections(),
  public.goliath_finish_connections(uuid) from public, anon;
grant execute on function public.goliath_send_connections(text), public.goliath_get_connections(),
  public.goliath_finish_connections(uuid) to authenticated;
