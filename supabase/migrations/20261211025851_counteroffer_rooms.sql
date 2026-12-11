-- Room state is only accessed by the server-side Netlify function using the
-- service role. The JSON document includes private token hashes and deal limits.
create table public.codex_rooms (
  id uuid primary key,
  revision integer not null default 1 check (revision > 0),
  state jsonb not null check (jsonb_typeof(state) = 'object'),
  created_at timestamptz not null default now()
);

alter table public.codex_rooms enable row level security;
revoke all on table public.codex_rooms from public, anon, authenticated;
grant select, insert, update, delete on table public.codex_rooms to service_role;

-- Presence uses opaque per-browser UUIDs and expires by last_seen in the API.
create table public.codex_room_visitors (
  room_id uuid not null references public.codex_rooms (id) on delete cascade,
  viewer_id uuid not null,
  last_seen timestamptz not null,
  primary key (room_id, viewer_id)
);

create index codex_room_visitors_last_seen_idx
  on public.codex_room_visitors (room_id, last_seen);

alter table public.codex_room_visitors enable row level security;
revoke all on table public.codex_room_visitors from public, anon, authenticated;
grant select, insert, update, delete on table public.codex_room_visitors to service_role;
