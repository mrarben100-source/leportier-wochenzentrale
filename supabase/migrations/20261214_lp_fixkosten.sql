-- Monatliche Fixkosten für den Fixkostenanteil in der internen Eventabrechnung (Monatsfixkosten ÷ Anzahl Events im Monat).
-- Angewendet über apply_migration «lp_fixkosten» inkl. Startwerten (Miete, NK, EWB, AXA, SUISA, Sunrise, Kassensystem).
create table if not exists public.lp_fixkosten (
  id serial primary key, posten text not null, betrag_monat numeric(12,2) not null default 0,
  aktiv boolean not null default true, sort int not null default 0, notiz text, updated_at timestamptz not null default now()
);
alter table public.lp_fixkosten enable row level security;
create policy sel on public.lp_fixkosten for select to authenticated using ((select lp_role()) = any (array['admin','editor','partner']));
create policy ins on public.lp_fixkosten for insert to authenticated with check ((select lp_role()) = 'admin');
create policy upd on public.lp_fixkosten for update to authenticated using ((select lp_role()) = 'admin') with check ((select lp_role()) = 'admin');
create policy del on public.lp_fixkosten for delete to authenticated using ((select lp_role()) = 'admin');
revoke all on public.lp_fixkosten from anon;
