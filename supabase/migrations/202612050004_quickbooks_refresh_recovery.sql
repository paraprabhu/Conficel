-- Prevent automatic reuse of a potentially rotated QuickBooks refresh token.
alter table public.quickbooks_connections
  add column if not exists refresh_recovery_required boolean not null default false;

create or replace function public.claim_quickbooks_refresh(
  p_user_id uuid,
  p_realm_id text,
  p_lock_id uuid,
  p_lock_until timestamptz
)
returns setof public.quickbooks_connections
language sql
security definer
set search_path = public
as $$
  update public.quickbooks_connections
     set refresh_lock_id = p_lock_id,
         refresh_lock_until = p_lock_until,
         updated_at = now()
   where user_id = p_user_id
     and realm_id = p_realm_id
     and refresh_recovery_required = false
     and (refresh_lock_until is null or refresh_lock_until < now())
  returning *;
$$;

revoke all on function public.claim_quickbooks_refresh(uuid, text, uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.claim_quickbooks_refresh(uuid, text, uuid, timestamptz)
  to service_role;

comment on column public.quickbooks_connections.refresh_recovery_required is
  'True when Intuit may have rotated a refresh token that ConfiCel could not persist; requires a fresh OAuth authorization before refresh can resume.';
