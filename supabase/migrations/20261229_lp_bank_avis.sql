-- Valiant-Kontobenachrichtigungen (Mail an contact@): Gutschrift/Belastung + neuer Saldo.
-- Enthalten keine Gegenpartei. Dienen für aktuellen Kontostand und «Bewegungen seit letztem Auszug».
create table if not exists public.lp_bank_avis (
  id uuid primary key default gen_random_uuid(),
  mail_key text not null unique,
  received_at timestamptz not null,
  as_of date not null,
  art text not null check (art in ('gutschrift','belastung')),
  amount_chf numeric not null,
  saldo_chf numeric,
  konto text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now()
);
alter table public.lp_bank_avis enable row level security;
create policy sel on public.lp_bank_avis for select to authenticated using ((select lp_role()) = any (array['admin','partner']));
create policy upd on public.lp_bank_avis for update to authenticated using ((select lp_role()) = 'admin') with check ((select lp_role()) = 'admin');
create index if not exists lp_bank_avis_as_of on public.lp_bank_avis (as_of desc);

select cron.schedule('lp-bankmail-alle-15-min', '7,22,37,52 * * * *', $$ select net.http_post(url := 'https://pvrvhkyvnlafipbmidon.supabase.co/functions/v1/lp-bankmail', headers := jsonb_build_object('Content-Type','application/json','x-cron-secret',(select cron_secret from public.lp_push_config where id=1)), body := '{}'::jsonb, timeout_milliseconds := 120000) $$);
