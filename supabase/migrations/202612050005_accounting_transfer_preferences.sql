-- Per-customer accounting transfer preferences. No accounting records are created by these settings.
create table if not exists public.accounting_transfer_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  transfer_mode text not null default 'manual'
    check (transfer_mode in ('manual','approval')),
  accounting_platform text not null default 'quickbooks'
    check (accounting_platform in ('quickbooks','xero')),
  require_po_match boolean not null default true,
  duplicate_check boolean not null default true,
  validate_line_items boolean not null default true,
  require_approved_supplier boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.accounting_transfer_preferences enable row level security;

drop policy if exists "Users can view their own accounting transfer preferences"
  on public.accounting_transfer_preferences;
create policy "Users can view their own accounting transfer preferences"
  on public.accounting_transfer_preferences for select
  to authenticated using (auth.uid() = user_id);

drop policy if exists "Users can insert their own accounting transfer preferences"
  on public.accounting_transfer_preferences;
create policy "Users can insert their own accounting transfer preferences"
  on public.accounting_transfer_preferences for insert
  to authenticated with check (auth.uid() = user_id);

drop policy if exists "Users can update their own accounting transfer preferences"
  on public.accounting_transfer_preferences;
create policy "Users can update their own accounting transfer preferences"
  on public.accounting_transfer_preferences for update
  to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

grant select, insert, update on public.accounting_transfer_preferences to authenticated;
