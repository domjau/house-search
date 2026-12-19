-- Public groups and Airbnb-style lists. Additive: the old single-group tables keep working until the site switches over.
create table public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 80),
  owner_email text not null,
  join_code text not null unique default encode(gen_random_bytes(9), 'base64'),
  settings jsonb not null default '{}',          -- filters + workplaces for bike times
  created_at timestamptz not null default now()
);
create table public.group_members (
  group_id uuid not null references public.groups(id) on delete cascade,
  email text not null,
  role text not null default 'member' check (role in ('owner', 'member')),
  display_name text,
  joined_at timestamptz not null default now(),
  primary key (group_id, email)
);
create table public.lists (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  name text not null check (length(name) between 1 and 60),
  emoji text,
  created_by text not null,
  created_at timestamptz not null default now()
);
create table public.list_items (
  list_id uuid not null references public.lists(id) on delete cascade,
  listing_id text not null references public.listings(id) on delete cascade,
  added_by text not null,
  note text check (note is null or length(note) <= 500),
  added_at timestamptz not null default now(),
  primary key (list_id, listing_id)
);
-- Who may use the site at all (site admin approves requests).
create table public.app_users (
  email text primary key,
  status text not null default 'pending' check (status in ('pending', 'approved', 'blocked')),
  is_admin boolean not null default false,
  requested_at timestamptz not null default now(),
  decided_at timestamptz
);

-- Group-scoped likes and comments.
alter table public.votes add column group_id uuid references public.groups(id) on delete cascade;
alter table public.comments add column group_id uuid references public.groups(id) on delete cascade;

create function private.me() returns text language sql stable as $$ select lower(auth.jwt()->>'email') $$;
create function private.approved() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.app_users where email = private.me() and status = 'approved') $$;
create function private.admin() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.app_users where email = private.me() and is_admin) $$;
create function private.in_group(g uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.group_members where group_id = g and lower(email) = private.me()) $$;
create function private.owns_group(g uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.group_members where group_id = g and lower(email) = private.me() and role = 'owner') $$;

alter table public.groups enable row level security;
alter table public.group_members enable row level security;
alter table public.lists enable row level security;
alter table public.list_items enable row level security;
alter table public.app_users enable row level security;

create policy "see own access" on public.app_users for select to authenticated using (email = private.me() or private.admin());
create policy "request access" on public.app_users for insert to authenticated with check (email = private.me() and status = 'pending' and not is_admin);
create policy "admin decides" on public.app_users for update to authenticated using (private.admin()) with check (private.admin());

create policy "read my groups" on public.groups for select to authenticated using (private.in_group(id));
create policy "create group" on public.groups for insert to authenticated with check (private.approved() and lower(owner_email) = private.me());
create policy "owner edits group" on public.groups for update to authenticated using (private.owns_group(id)) with check (private.owns_group(id));
create policy "owner deletes group" on public.groups for delete to authenticated using (private.owns_group(id));

create policy "read group members" on public.group_members for select to authenticated using (private.in_group(group_id));
create policy "owner adds members" on public.group_members for insert to authenticated with check (private.owns_group(group_id) or (lower(email) = private.me() and role = 'owner' and exists (select 1 from public.groups g where g.id = group_id and lower(g.owner_email) = private.me())));
create policy "owner or self removes" on public.group_members for delete to authenticated using ((private.owns_group(group_id) and role <> 'owner') or lower(email) = private.me());
create policy "set own name" on public.group_members for update to authenticated using (lower(email) = private.me()) with check (lower(email) = private.me());

create policy "read lists" on public.lists for select to authenticated using (private.in_group(group_id));
create policy "make lists" on public.lists for insert to authenticated with check (private.in_group(group_id) and lower(created_by) = private.me());
create policy "rename lists" on public.lists for update to authenticated using (private.in_group(group_id)) with check (private.in_group(group_id));
create policy "delete lists" on public.lists for delete to authenticated using (private.in_group(group_id));

create policy "read items" on public.list_items for select to authenticated using (exists (select 1 from public.lists l where l.id = list_id and private.in_group(l.group_id)));
create policy "add items" on public.list_items for insert to authenticated with check (lower(added_by) = private.me() and exists (select 1 from public.lists l where l.id = list_id and private.in_group(l.group_id)));
create policy "edit items" on public.list_items for update to authenticated using (exists (select 1 from public.lists l where l.id = list_id and private.in_group(l.group_id)));
create policy "remove items" on public.list_items for delete to authenticated using (exists (select 1 from public.lists l where l.id = list_id and private.in_group(l.group_id)));

-- Joining by code goes through a function so codes can't be enumerated.
create function public.join_group(code text) returns uuid language plpgsql security definer set search_path = public as $$
declare g uuid;
begin
  if not private.approved() then raise exception 'not approved'; end if;
  select id into g from public.groups where join_code = code;
  if g is null then raise exception 'invalid code'; end if;
  insert into public.group_members (group_id, email) values (g, private.me()) on conflict do nothing;
  return g;
end $$;
revoke all on function public.join_group(text) from public, anon;
grant execute on function public.join_group(text) to authenticated;

alter table public.list_items replica identity full;
alter publication supabase_realtime add table public.list_items, public.lists;
