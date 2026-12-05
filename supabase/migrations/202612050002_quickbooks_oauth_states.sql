-- One-time QuickBooks OAuth state records.
-- The nonce is consumed by a single DELETE ... RETURNING operation in the callback.
create table if not exists public.quickbooks_oauth_states (
  nonce uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists quickbooks_oauth_states_expires_at_idx
  on public.quickbooks_oauth_states (expires_at);

alter table public.quickbooks_oauth_states enable row level security;
revoke all on table public.quickbooks_oauth_states from public, anon, authenticated;
grant select, insert, delete on table public.quickbooks_oauth_states to service_role;

comment on table public.quickbooks_oauth_states is
  'Short-lived, single-use OAuth state nonces for QuickBooks; accessible only to server-side service-role code.';
