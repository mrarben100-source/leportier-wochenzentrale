-- Finanzwache: täglicher Raten-Abgleich mit der Bank + Wochenbericht am Montag.
-- Mitteilungen nur an Admins (pro user_id in lp_push_queue; lp-notify verschickt sie).
-- Es wird nie etwas bezahlt; nur Status in lp_raten und Berichte/Mitteilungen.

create or replace function lp_push_admins(p_title text, p_body text, p_url text)
returns void language sql security definer set search_path=public as $$
  insert into lp_push_queue(title, body, url, user_id)
  select p_title, p_body, p_url, user_id from lp_members where role='admin';
$$;

create or replace function lp_raten_check() returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  r record; t record; heute date := (now() at time zone 'Europe/Zurich')::date;
  n_bez int := 0; n_vor int := 0; n_ueb int := 0; tol numeric;
  vor_txt text := ''; ueb_txt text := '';
begin
  -- 1) bezahlte Raten in der Bank finden
  for r in select * from lp_raten where status='offen' order by faellig loop
    tol := case when r.geschaetzt then greatest(r.betrag*0.10, 1) else 0.01 end;
    select x.id, x.booking_date into t from lp_bank_tx x
     where x.amount_chf < 0 and x.review_state <> 'duplikat'
       and coalesce(x.notes,'') not like '[AG]%'
       and x.booking_date >= r.faellig - 30
       and r.suchbegriff is not null and x.description ilike '%'||r.suchbegriff||'%'
       and abs(-x.amount_chf - r.betrag) <= tol
       and not exists (select 1 from lp_raten z where z.bezahlt_tx = x.id)
     order by x.booking_date limit 1;
    if found then
      update lp_raten set status='bezahlt', bezahlt_tx=t.id, bezahlt_am=t.booking_date, updated_at=now(),
        notiz = coalesce(notiz||E'\n','')||'Automatisch erkannt: Bankbuchung vom '||to_char(t.booking_date,'DD.MM.YYYY')
       where id=r.id;
      n_bez := n_bez+1;
    end if;
  end loop;
  -- 2) Erinnerung 5 Tage vorher (einmal)
  for r in select * from lp_raten where status='offen' and faellig between heute and heute+5 and erinnert_vor is null order by faellig loop
    vor_txt := vor_txt || r.glaeubiger||' CHF '||to_char(r.betrag,'FM9999990D00')||' am '||to_char(r.faellig,'DD.MM.')||case when r.geschaetzt then ' (geschätzt)' else '' end||'; ';
    update lp_raten set erinnert_vor=now() where id=r.id; n_vor := n_vor+1;
  end loop;
  -- 3) überfällig: sofort, dann wöchentlich
  for r in select * from lp_raten where status='offen' and faellig < heute and (erinnert_ueberfaellig is null or erinnert_ueberfaellig < now() - interval '7 days') order by faellig loop
    ueb_txt := ueb_txt || r.glaeubiger||' CHF '||to_char(r.betrag,'FM9999990D00')||' seit '||to_char(r.faellig,'DD.MM.YYYY')||'; ';
    update lp_raten set erinnert_ueberfaellig=now() where id=r.id; n_ueb := n_ueb+1;
  end loop;
  if n_vor > 0 then perform lp_push_admins('Rate bald fällig', rtrim(vor_txt,'; ')||'. Bezahlen musst du selbst; die App zahlt nichts.', './#finanzen'); end if;
  if n_ueb > 0 then perform lp_push_admins(n_ueb||' Rate(n) überfällig', rtrim(ueb_txt,'; ')||'. Falls schon bezahlt: Auszug importieren, dann wird es automatisch erkannt.', './#finanzen'); end if;
  return jsonb_build_object('bezahlt',n_bez,'erinnert_vor',n_vor,'ueberfaellig',n_ueb);
end $$;

create or replace function lp_wochenbericht(p_force boolean default false) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  heute date := (now() at time zone 'Europe/Zurich')::date;
  mo date := heute - ((extract(isodow from heute)::int) - 1) - 7;  -- Montag der Vorwoche
  so date := mo + 6; v_periode text := to_char(mo,'IYYY-"W"IW');
  kasse numeric; bank_in numeric; bank_out numeric; evs text;
  off_n int; off_sum numeric; ueb_n int; ueb_sum numeric; mahn text; raten text; raten_ueb text;
  bal record; vorschl int; fristen text; zp int; txt text; d jsonb; neu boolean;
begin
  select coalesce(sum((k->>'netto')::numeric),0) into kasse from lp_records e, jsonb_array_elements(coalesce(e.details->'kassen','[]'::jsonb)) k where e.category='event' and e.due_date between mo and so;
  select coalesce(sum(amount_chf) filter (where amount_chf>0),0), coalesce(-sum(amount_chf) filter (where amount_chf<0),0)
    into bank_in, bank_out from lp_bank_tx
   where booking_date between mo and so and review_state<>'duplikat' and coalesce(notes,'') not like '[AG]%' and coalesce(category,'') not like 'Interner Transfer%';
  select string_agg(split_part(e.title,' · ',1)||' '||to_char(e.due_date,'DD.MM.')||': CHF '||to_char(coalesce((select sum((k->>'netto')::numeric) from jsonb_array_elements(coalesce(e.details->'kassen','[]'::jsonb)) k),0),'FM9999990'), ', ' order by e.due_date) into evs from lp_records e where e.category='event' and e.due_date between mo and so and e.title !~* '^kein event';
  select count(*), coalesce(sum(amount_chf),0) into off_n, off_sum from lp_records where category='zahlung' and status<>'erledigt' and coalesce(details->>'art','')<>'kundenrechnung';
  select count(*), coalesce(sum(amount_chf),0) into ueb_n, ueb_sum from lp_records where category='zahlung' and status<>'erledigt' and coalesce(details->>'art','')<>'kundenrechnung' and due_date < heute;
  select string_agg(title, '; ' order by due_date nulls last) into mahn from (select title, due_date from lp_records where status<>'erledigt' and (title||' '||coalesce(notes,'')) ~* '(mahnung|betreibung|inkasso)' order by due_date nulls last limit 6) m;
  select string_agg(glaeubiger||' CHF '||to_char(betrag,'FM9999990D00')||' am '||to_char(faellig,'DD.MM.'), '; ' order by faellig) into raten from lp_raten where status='offen' and faellig between heute and heute+14;
  select string_agg(glaeubiger||' CHF '||to_char(betrag,'FM9999990D00')||' seit '||to_char(faellig,'DD.MM.'), '; ' order by faellig) into raten_ueb from lp_raten where status='offen' and faellig < heute;
  select as_of, amount_chf into bal from lp_bank_balance where source not like '[AG]%' order by as_of desc, created_at desc limit 1;
  select count(*) into vorschl from lp_ai_vorschlag where status='offen';
  select string_agg(title||' bis '||to_char(due_date,'DD.MM.YYYY'), '; ' order by due_date) into fristen from lp_records where status<>'erledigt' and details->>'art'='behoerdenfrist' and due_date <= heute+30;
  select count(*) into zp from lp_bank_tx where review_state='zu_pruefen';

  txt := 'Woche '||to_char(mo,'DD.MM.')||'–'||to_char(so,'DD.MM.YYYY')||E'\n'
    ||'• Umsatz Events (Kasse netto): CHF '||to_char(kasse,'FM9999990D00')||coalesce(' · '||evs,'')||E'\n'
    ||'• Bank GmbH: Eingänge CHF '||to_char(bank_in,'FM9999990D00')||', Ausgänge CHF '||to_char(bank_out,'FM9999990D00')||E'\n'
    ||'• Kontostand: '||coalesce('CHF '||to_char(bal.amount_chf,'FM9999990D00')||' per '||to_char(bal.as_of,'DD.MM.YYYY')||case when heute-bal.as_of>7 then ' (älter als 7 Tage – Auszug importieren)' else '' end,'kein Stand')||E'\n'
    ||'• Offene Rechnungen: '||off_n||' (CHF '||to_char(off_sum,'FM9999990D00')||'), davon überfällig '||ueb_n||' (CHF '||to_char(ueb_sum,'FM9999990D00')||')'||E'\n'
    ||coalesce('• Mahnungen/Betreibungen: '||mahn||E'\n','')
    ||coalesce('• Raten nächste 14 Tage: '||raten||E'\n','')
    ||coalesce('• Raten überfällig: '||raten_ueb||E'\n','')
    ||coalesce('• Behördenfristen (30 Tage): '||fristen||E'\n','')
    ||'• Assistent: '||vorschl||' Vorschläge offen · '||zp||' Bankbuchungen «zu prüfen»';
  d := jsonb_build_object('von',mo,'bis',so,'kasse',kasse,'bank_in',bank_in,'bank_out',bank_out,'offen_n',off_n,'offen_sum',off_sum,'ueberfaellig_n',ueb_n,'ueberfaellig_sum',ueb_sum,'saldo',bal.amount_chf,'saldo_per',bal.as_of,'vorschlaege',vorschl);
  insert into lp_berichte(art, periode, text, daten) values ('woche', v_periode, txt, d)
    on conflict (art, periode) do update set text=excluded.text, daten=excluded.daten, created_at=now()
    returning (xmax = 0) into neu;
  if neu or p_force then
    perform lp_push_admins('Wochenbericht '||to_char(mo,'DD.MM.')||'–'||to_char(so,'DD.MM.'),
      'Kasse CHF '||to_char(kasse,'FM9999990')||' · Konto CHF '||coalesce(to_char(bal.amount_chf,'FM9999990'),'–')||' · '||ueb_n||' Rechnungen überfällig'||case when raten_ueb is not null then ' · Raten überfällig' else '' end||'. Details in der Übersicht.', './#uebersicht');
  end if;
  return d;
end $$;

revoke all on function lp_push_admins(text,text,text), lp_raten_check(), lp_wochenbericht(boolean) from public, anon, authenticated;

select cron.schedule('lp-raten-taeglich', '13 6 * * *', $$select public.lp_raten_check()$$);
select cron.schedule('lp-wochenbericht-montag', '41 5 * * 1', $$select public.lp_wochenbericht()$$);
