-- QA log truy vet duong lay so: tool nao / SQL nao AI da dung.
-- Chay tren DB-BOT (noi zalo_qa_log dang song) va DB chinh (rollback).
-- Code logQa tu fallback insert khong cot moi neu migration chua chay.
alter table public.zalo_qa_log add column if not exists tool_used text;
alter table public.zalo_qa_log add column if not exists sql_used text;
