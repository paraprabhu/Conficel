-- ConfiCel admin email notification idempotency log
-- Run once in Supabase SQL Editor before deploying the admin-notification branch.

create table if not exists public.conficel_admin_notification_log (
  event_key text primary key,
  event_type text not null check (event_type in ('customer_verified', 'payment_captured')),
  user_id uuid,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);

alter table public.conficel_admin_notification_log enable row level security;

-- Intentionally create no anon/authenticated policies.
-- Cloudflare Pages Functions access this table using the Supabase service-role key only.
