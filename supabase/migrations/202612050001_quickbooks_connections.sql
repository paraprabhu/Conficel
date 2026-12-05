-- ConfiCel QuickBooks OAuth token storage.
-- Run only against the confirmed ConfiCel Supabase project after reviewing the target project ID.
create table if not exists public.quickbooks_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  realm_id text not null,
  access_token_encrypted text not null,
  refresh_token_encrypted text not null,
  access_token_expires_at timestamptz not null,
  refresh_token_expires_at timestamptz,
  token_type text not null default 'bearer',
  scopes text[] not null default '{}',
  environment text not null check (environment in ('development','production')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, realm_id)
);

alter table public.quickbooks_connections enable row level security;
revoke all on table public.quickbooks_connections from public, anon, authenticated;
grant select, insert, update, delete on table public.quickbooks_connections to service_role;

comment on table public.quickbooks_connections is
  'QuickBooks OAuth credentials encrypted by Cloudflare Pages Functions; never exposed to browser clients.';
