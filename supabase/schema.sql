-- Database schema (already applied to the Supabase project "house-search").
create table public.listings (
  id text primary key, address_id text, address text not null, zip int, city text, municipality text,
  kind text, price bigint, living_area int, rooms int, lot_area int, year_built int, energy_label text,
  monthly_expense int, lat double precision, lon double precision, url text,
  images text[] not null default '{}', floor_plans text[] not null default '{}',
  station_name text, station_m int,
  noise_db numeric,            -- lower bound of road Lden band (55,60,..75); 0 = below 55 dB
  school_name text, school_grade numeric, school_walk_m int,
  school_id text, school_rank int, school_rank_of int, school_wellbeing numeric,
  realtor text, days_on_market int, open_house timestamptz, matches boolean not null default true,
  first_seen timestamptz not null default now(), last_seen timestamptz not null default now(),
  gone_at timestamptz, sold_price bigint, sold_date date, price_history jsonb not null default '[]'
);
create table public.members (email text primary key, role text not null default 'member' check (role in ('owner','member')), invited_at timestamptz not null default now());
create table public.votes (
  listing_id text references public.listings(id) on delete cascade, user_email text not null,
  vote smallint not null check (vote in (-1, 1)), updated_at timestamptz not null default now(),
  primary key (listing_id, user_email)
);
create table public.scan_runs (id bigint generated always as identity primary key, started_at timestamptz not null default now(),
  finished_at timestamptz, seen int, new_count int, gone_count int, sold_count int, error text);

create schema private;
create function private.is_member() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members where lower(email) = lower(auth.jwt()->>'email')); $$;
create function private.is_owner() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members where lower(email) = lower(auth.jwt()->>'email') and role = 'owner'); $$;

-- Row-level security: only invited members can read anything; votes are per person.
alter table public.listings enable row level security;
alter table public.members enable row level security;
alter table public.votes enable row level security;
alter table public.scan_runs enable row level security;
create policy "members read listings" on public.listings for select to authenticated using (private.is_member());
create policy "members read members" on public.members for select to authenticated using (private.is_member());
create policy "owner adds members" on public.members for insert to authenticated with check (private.is_owner());
create policy "owner removes members" on public.members for delete to authenticated using (private.is_owner() and role <> 'owner');
create policy "members read votes" on public.votes for select to authenticated using (private.is_member());
create policy "members write own votes" on public.votes for insert to authenticated with check (private.is_member() and lower(user_email) = lower(auth.jwt()->>'email'));
create policy "members change own votes" on public.votes for update to authenticated using (lower(user_email) = lower(auth.jwt()->>'email')) with check (private.is_member());
create policy "members delete own votes" on public.votes for delete to authenticated using (lower(user_email) = lower(auth.jwt()->>'email'));
create policy "members read runs" on public.scan_runs for select to authenticated using (private.is_member());

-- Group discussion (added later)
alter table public.members add column display_name text;
create table public.comments (
  id bigint generated always as identity primary key,
  listing_id text not null references public.listings(id) on delete cascade,
  parent_id bigint references public.comments(id) on delete cascade,
  user_email text not null, body text not null check (length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);
alter table public.comments enable row level security;
create policy "members read comments" on public.comments for select to authenticated using (private.is_member());
create policy "members write own comments" on public.comments for insert to authenticated with check (private.is_member() and lower(user_email) = lower(auth.jwt()->>'email'));
create policy "authors delete own comments" on public.comments for delete to authenticated using (lower(user_email) = lower(auth.jwt()->>'email'));
create policy "members set own name" on public.members for update to authenticated using (lower(email) = lower(auth.jwt()->>'email')) with check (lower(email) = lower(auth.jwt()->>'email'));
revoke update on public.members from authenticated;
grant update (display_name) on public.members to authenticated;
alter table public.votes replica identity full;
alter table public.comments replica identity full;
alter publication supabase_realtime add table public.comments, public.votes;

-- Real bike routes to the workplaces (OSRM bicycle profile), filled by the scanner.
alter table public.listings add column if not exists bike jsonb;  -- [{"who","place","m","min"}]
