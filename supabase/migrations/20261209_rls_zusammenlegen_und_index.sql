-- Index für Push-Abos und je Tabelle/Befehl nur noch eine Zugriffsregel (gleiche Rechte wie vorher, schneller).
-- Angewendet am 09.12.2026 über die Supabase-Verwaltung (Migration «rls_zusammenlegen_und_index»).
create index if not exists lp_push_subs_user_id_idx on public.lp_push_subs(user_id);
-- lp_bank_balance, lp_bank_tx, lp_bexio: sel = admin|partner; ins/upd/del = admin
-- lp_documents: sel = admin|editor|viewer|partner; ins/upd = admin|editor; del = admin
-- lp_members: sel = eigene Zeile oder admin|partner; self_request (insert) und admin_update unverändert
-- lp_records: sel = admin|editor|viewer|partner oder bestellung (nur Stardrinks/Preise); ins/upd = admin oder editor (ohne zahlung/vertrag); del = admin
-- lp_recurring: sel = admin|editor|viewer|partner; ins/upd/del = admin
