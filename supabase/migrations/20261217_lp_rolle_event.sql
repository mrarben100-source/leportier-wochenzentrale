-- Rolle «event» (Eventabrechnung, Oberfläche italienisch): nur Events sehen/erfassen/ändern,
-- Dokumente der Kategorie Eventabrechnungen (Ordner eventabrechnungen), Fixkosten lesen. Angewendet am 17.12.2026.
alter table lp_members drop constraint lp_members_role_check;
alter table lp_members add constraint lp_members_role_check check (role = any (array['admin','editor','viewer','partner','pending','bestellung','event']));
drop policy sel on lp_records;
create policy sel on lp_records for select using (
  ((select lp_role()) = any (array['admin','editor','viewer','partner']))
  or (((select lp_role()) = 'bestellung') and ((details ? 'preise_provisorisch') or (((details ->> 'art') = 'bestellung') and ((details ->> 'lieferant') = 'stardrinks'))))
  or (((select lp_role()) = 'event') and category = 'event'));
drop policy ins on lp_records;
create policy ins on lp_records for insert with check (
  ((select lp_role()) = 'admin') or (((select lp_role()) = 'editor') and (category <> all (array['zahlung','vertrag'])))
  or (((select lp_role()) = 'event') and category = 'event'));
drop policy upd on lp_records;
create policy upd on lp_records for update using (
  ((select lp_role()) = 'admin') or (((select lp_role()) = 'editor') and (category <> all (array['zahlung','vertrag'])))
  or (((select lp_role()) = 'event') and category = 'event'))
with check (
  ((select lp_role()) = 'admin') or (((select lp_role()) = 'editor') and (category <> all (array['zahlung','vertrag'])))
  or (((select lp_role()) = 'event') and category = 'event'));
create policy event_sel on lp_documents for select using ((select lp_role()) = 'event' and category = 'Eventabrechnungen');
create policy event_ins on lp_documents for insert with check ((select lp_role()) = 'event' and category = 'Eventabrechnungen');
create policy event_upd on lp_documents for update using ((select lp_role()) = 'event' and category = 'Eventabrechnungen') with check ((select lp_role()) = 'event' and category = 'Eventabrechnungen');
drop policy sel on lp_fixkosten;
create policy sel on lp_fixkosten for select using ((select lp_role()) = any (array['admin','editor','partner','event']));
create policy lp_docs_event_read on storage.objects for select using (bucket_id = 'lp-dokumente' and (select lp_role()) = 'event' and (storage.foldername(name))[1] = 'eventabrechnungen');
create policy lp_docs_event_insert on storage.objects for insert with check (bucket_id = 'lp-dokumente' and (select lp_role()) = 'event' and (storage.foldername(name))[1] = 'eventabrechnungen');
