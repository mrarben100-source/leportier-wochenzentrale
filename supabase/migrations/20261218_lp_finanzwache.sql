-- Finanzwache: zuletzt gesehen, Ratenpläne, Berichte (bereits angewendet via MCP)
alter table lp_members add column if not exists last_seen timestamptz;
create or replace function lp_seen() returns void language sql security definer set search_path=public as $$
  update lp_members set last_seen=now() where user_id=auth.uid() and (last_seen is null or last_seen<now()-interval '2 minutes');
$$;
grant execute on function lp_seen() to authenticated;
create table if not exists lp_raten(
  id uuid primary key default gen_random_uuid(), record_id uuid, glaeubiger text not null, faellig date not null,
  betrag numeric(12,2) not null, geschaetzt boolean default false, suchbegriff text,
  status text not null default 'offen' check (status in ('offen','bezahlt','erledigt_anders')),
  bezahlt_tx uuid, bezahlt_am date, notiz text, erinnert_vor timestamptz, erinnert_ueberfaellig timestamptz,
  created_at timestamptz default now(), updated_at timestamptz default now());
alter table lp_raten enable row level security;
create policy lp_raten_sel on lp_raten for select using (lp_role() in ('admin','partner'));
create policy lp_raten_ins on lp_raten for insert with check (lp_role()='admin');
create policy lp_raten_upd on lp_raten for update using (lp_role()='admin');
create table if not exists lp_berichte(
  id uuid primary key default gen_random_uuid(), art text not null, periode text not null, text text, daten jsonb,
  created_at timestamptz default now(), unique(art,periode));
alter table lp_berichte enable row level security;
create policy lp_berichte_sel on lp_berichte for select using (lp_role() in ('admin','partner'));
grant select on lp_raten, lp_berichte to lp_ai_reader;
