-- KI-Assistent: Gespräche, Vorschläge (warten auf Bestätigung) und eine reine Lese-Abfrage (bereits angewendet)
create table if not exists public.lp_ai_chat (
  id uuid primary key default gen_random_uuid(), user_id uuid, titel text,
  messages jsonb not null default '[]', status text not null default 'bereit', fehler text,
  verbrauch jsonb not null default '{}', auto boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table if not exists public.lp_ai_vorschlag (
  id uuid primary key default gen_random_uuid(), chat_id uuid references public.lp_ai_chat(id) on delete cascade,
  art text not null, titel text not null, begruendung text, daten jsonb not null default '{}',
  status text not null default 'offen', ergebnis text, erledigt_von uuid, erledigt_at timestamptz,
  created_at timestamptz not null default now());
alter table public.lp_ai_chat enable row level security;
alter table public.lp_ai_vorschlag enable row level security;
create policy sel on public.lp_ai_chat for select using ((select lp_role()) = 'admin');
create policy sel on public.lp_ai_vorschlag for select using ((select lp_role()) = 'admin');

-- Leserolle ohne Schreibrechte; lp_push_config/lp_export_token/lp_push_subs/lp_members bewusst nicht freigegeben
create role lp_ai_reader nologin bypassrls;
grant lp_ai_reader to postgres;
grant usage on schema public to lp_ai_reader;
grant select on public.lp_bank_balance, public.lp_bank_tx, public.lp_bexio, public.lp_changes, public.lp_comments,
  public.lp_documents, public.lp_fixkosten, public.lp_integrations, public.lp_kasse, public.lp_ma_bank,
  public.lp_records, public.lp_recurring, public.lp_ai_vorschlag to lp_ai_reader;

create or replace function public.lp_ai_query(q text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb; s text := lower(coalesce(q, ''));
begin
  if s ~ '[a-z0-9_"]+\s*\.\s*[a-z0-9_"]+\s*\(' then raise exception 'Nur einfache Abfragen erlaubt (keine Funktionen aus anderen Schemas)'; end if;
  if s ~ '(query_to_xml|cursor_to_xml|table_to_xml|schema_to_xml|database_to_xml|set_config|pg_sleep|pg_terminate|pg_cancel|pg_notify|pg_advisory|pg_read|pg_ls_|pg_stat_file|lo_[a-z]+|nextval|setval|dblink|http_|lp_ai_query|copy\s|\minto\s)' then raise exception 'Diese Funktion ist im Assistenten nicht erlaubt'; end if;
  set local statement_timeout = '8s';
  execute format('select coalesce(jsonb_agg(t), ''[]''::jsonb) from (select * from (%s) x limit 300) t', q) into r;
  return r;
end $$;
grant create on schema public to lp_ai_reader;
alter function public.lp_ai_query(text) owner to lp_ai_reader;
revoke create on schema public from lp_ai_reader;
revoke all on function public.lp_ai_query(text) from public, anon, authenticated;
grant execute on function public.lp_ai_query(text) to service_role;

-- Tagesprüfung 07:23 (Zürich, Winterzeit)
-- select cron.schedule('lp-assistent-taeglich', '23 6 * * *', $$ select net.http_post(url := 'https://pvrvhkyvnlafipbmidon.supabase.co/functions/v1/lp-assistent', headers := jsonb_build_object('Content-Type','application/json','x-cron-secret',(select cron_secret from public.lp_push_config where id=1)), body := '{"auto":true}'::jsonb, timeout_milliseconds := 30000) $$);
