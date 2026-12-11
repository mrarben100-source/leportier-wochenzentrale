-- IBANs der Mitarbeitenden (Schlüssel = Mitarbeiter-ID der Stempeluhr). Nur Admin.
create table if not exists public.lp_ma_bank (
  ma_id integer primary key,
  name text not null,
  iban text not null check (iban ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$'),
  adresse text,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid()
);
alter table public.lp_ma_bank enable row level security;
create policy sel on public.lp_ma_bank for select to authenticated using ((select lp_role()) = 'admin');
create policy ins on public.lp_ma_bank for insert to authenticated with check ((select lp_role()) = 'admin');
create policy upd on public.lp_ma_bank for update to authenticated using ((select lp_role()) = 'admin') with check ((select lp_role()) = 'admin');
create policy del on public.lp_ma_bank for delete to authenticated using ((select lp_role()) = 'admin');
revoke all on public.lp_ma_bank from anon;
