-- Woodshed shared library (plan §13.3, §22). Run once in the Supabase SQL editor of a new project.
-- Safe to run again: everything is created only if missing, and policies are replaced.

-- ---- tables -------------------------------------------------------------------------------

-- One row of switches for the whole site.
create table if not exists public.settings (
  id boolean primary key default true check (id),
  -- false: only invited emails get in (invite-only, §13.3 suggestion 1).
  open_signup boolean not null default false
);
insert into public.settings (id) values (true) on conflict do nothing;

-- The allowlist. The admin is the first invite, with role 'admin'.
create table if not exists public.invites (
  email text primary key check (email = lower(email) and position('@' in email) > 1),
  role text not null default 'member' check (role in ('admin', 'member')),
  created_at timestamptz not null default now()
);

-- One per Google account that has signed in.
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  name text,
  role text not null default 'member' check (role in ('admin', 'member')),
  daily_limit integer not null default 5 check (daily_limit >= 0),
  blocked boolean not null default false,
  joined_at timestamptz not null default now()
);

-- The shared songs. Ids are the ones the app already uses, so a song or file is stored once.
create table if not exists public.songs (
  id text primary key check (id ~ '^(songsterr|file)-[a-z0-9][a-z0-9-]*$'),
  kind text not null check (kind in ('songsterr', 'file')),
  title text not null,
  artist text not null default '',
  tracks integer not null check (tracks > 0),
  default_track integer not null default 0,
  instruments jsonb not null,
  format text not null,
  link text,
  revision_id bigint,
  original_name text,
  note text,
  added_by uuid default auth.uid() references public.profiles (id) on delete set null,
  added_by_name text,
  added_at timestamptz not null default now()
);
create index if not exists songs_added_by_at on public.songs (added_by, added_at);

-- "Report this tab" (§13.3 suggestion 2).
create table if not exists public.reports (
  id bigint generated always as identity primary key,
  song_id text not null references public.songs (id) on delete cascade,
  reported_by uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  reason text not null check (length(reason) between 1 and 1000),
  created_at timestamptz not null default now()
);

-- ---- who may do what ------------------------------------------------------------------------
-- Security definer, so the rules can look at profiles without tripping over their own rules.

-- Signed in, invited (or sign-up open), not blocked.
create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from profiles p
    where p.id = auth.uid() and not p.blocked
      and (exists (select 1 from invites i where i.email = p.email) or (select open_signup from settings))
  )
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_member() and exists (select 1 from profiles where id = auth.uid() and role = 'admin')
$$;

-- Songs this account may still add: daily_limit minus songs added in the last 24 hours
-- (rolling, §13.3 suggestion 3). Admins: no limit. Not a member: 0.
create or replace function public.adds_left() returns integer
language sql stable security definer set search_path = public as $$
  select case
    when not public.is_member() then 0
    when public.is_admin() then 1000000
    else greatest(0, p.daily_limit - (
      select count(*) from songs s where s.added_by = p.id and s.added_at > now() - interval '24 hours'
    ))::integer
  end
  from profiles p where p.id = auth.uid()
$$;

create or replace function public.can_add() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.adds_left(), 0) > 0
$$;

-- For the admin page: songs added per account, all time and in the last 24 hours.
create or replace function public.user_stats()
returns table (id uuid, songs bigint, last_day bigint)
language sql stable security definer set search_path = public as $$
  select p.id,
    (select count(*) from songs s where s.added_by = p.id),
    (select count(*) from songs s where s.added_by = p.id and s.added_at > now() - interval '24 hours')
  from profiles p
  where public.is_admin()
$$;

-- ---- triggers -------------------------------------------------------------------------------

-- A new sign-in gets a profile; an invite with role 'admin' makes it an admin.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, email, name, role)
  values (
    new.id,
    lower(new.email),
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'),
    coalesce((select role from invites where email = lower(new.email)), 'member')
  )
  on conflict (id) do nothing;
  return new;
end
$$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- An invite added or changed later carries its role to an account that already signed in.
create or replace function public.sync_invite_role() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update profiles set role = new.role where email = new.email;
  return new;
end
$$;
drop trigger if exists on_invite_saved on public.invites;
create trigger on_invite_saved after insert or update on public.invites
  for each row execute function public.sync_invite_role();

-- Who added a song, readable by everyone without opening up the profiles table.
create or replace function public.stamp_song() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.added_by := auth.uid();
  new.added_at := now();
  new.added_by_name := (select coalesce(name, split_part(email, '@', 1)) from profiles where id = auth.uid());
  return new;
end
$$;
drop trigger if exists on_song_added on public.songs;
create trigger on_song_added before insert on public.songs
  for each row execute function public.stamp_song();

-- ---- row-level security ---------------------------------------------------------------------

alter table public.settings enable row level security;
alter table public.invites enable row level security;
alter table public.profiles enable row level security;
alter table public.songs enable row level security;
alter table public.reports enable row level security;

drop policy if exists "settings: anyone signed in reads" on public.settings;
create policy "settings: anyone signed in reads" on public.settings for select to authenticated using (true);
drop policy if exists "settings: admin changes" on public.settings;
create policy "settings: admin changes" on public.settings for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "invites: admin manages" on public.invites;
create policy "invites: admin manages" on public.invites for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "profiles: read your own" on public.profiles;
create policy "profiles: read your own" on public.profiles for select to authenticated using (id = auth.uid());
drop policy if exists "profiles: admin reads all" on public.profiles;
create policy "profiles: admin reads all" on public.profiles for select to authenticated using (public.is_admin());
drop policy if exists "profiles: admin changes" on public.profiles;
create policy "profiles: admin changes" on public.profiles for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "songs: members read" on public.songs;
create policy "songs: members read" on public.songs for select to authenticated using (public.is_member());
drop policy if exists "songs: members add within their limit" on public.songs;
create policy "songs: members add within their limit" on public.songs for insert to authenticated
  with check (public.can_add());
drop policy if exists "songs: admin removes" on public.songs;
create policy "songs: admin removes" on public.songs for delete to authenticated using (public.is_admin());

drop policy if exists "reports: members report" on public.reports;
create policy "reports: members report" on public.reports for insert to authenticated
  with check (public.is_member() and reported_by = auth.uid());
drop policy if exists "reports: admin reads" on public.reports;
create policy "reports: admin reads" on public.reports for select to authenticated using (public.is_admin());
drop policy if exists "reports: admin clears" on public.reports;
create policy "reports: admin clears" on public.reports for delete to authenticated using (public.is_admin());

grant select on public.settings to authenticated;
grant update (open_signup) on public.settings to authenticated;
grant select, insert, update, delete on public.invites to authenticated;
grant select on public.profiles to authenticated;
grant update (name, role, daily_limit, blocked) on public.profiles to authenticated;
grant select, insert, delete on public.songs to authenticated;
grant select, insert, delete on public.reports to authenticated;
grant execute on function public.is_member, public.is_admin, public.adds_left, public.can_add, public.user_stats to authenticated;

-- ---- file storage ---------------------------------------------------------------------------
-- Private bucket: <song id>/score.gp and <song id>/extras.json.

insert into storage.buckets (id, name, public) values ('songs', 'songs', false) on conflict (id) do nothing;

drop policy if exists "song files: members read" on storage.objects;
create policy "song files: members read" on storage.objects for select to authenticated
  using (bucket_id = 'songs' and public.is_member());
drop policy if exists "song files: members upload within their limit" on storage.objects;
create policy "song files: members upload within their limit" on storage.objects for insert to authenticated
  with check (bucket_id = 'songs' and public.can_add());
drop policy if exists "song files: admin removes" on storage.objects;
create policy "song files: admin removes" on storage.objects for delete to authenticated
  using (bucket_id = 'songs' and public.is_admin());
