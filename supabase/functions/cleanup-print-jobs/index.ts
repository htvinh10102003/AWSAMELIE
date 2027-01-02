import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { planPrintCleanup } from "./cleanup.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function fetchAll(sb: any, table: string, columns: string) {
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from(table).select(columns)
      .order("created_at", { ascending: true }).order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < 1000) return rows;
  }
}

async function listObjects(sb: any) {
  const objects: any[] = [];
  // print-requests: nhãn sàn gộp sẵn. printlabel: bill Nhanh lưu
  // Storage (A6 Admin theo lịch, K80, xem trước vị trí) — link ký
  // hạn 24h nên file quá 3 ngày là rác, planPrintCleanup xóa theo
  // luật orphan.
  for (const prefix of ["print-requests", "printlabel"]) {
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await sb.storage.from("print-jobs").list(prefix, {
        limit: 1000, offset, sortBy: { column: "created_at", order: "asc" },
      });
      if (error) throw error;
      for (const o of data || []) {
        if (o.id) objects.push({
          name: `${prefix}/${o.name}`,
          created_at: o.created_at,
          size: Number(o.metadata?.size || 0),
        });
      }
      if (!data || data.length < 1000) break;
    }
  }
  return objects;
}

serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Method Not Allowed" }, 405);
  const secret = Deno.env.get("CRON_SECRET") || "";
  if (!secret || req.headers.get("x-cron-secret") !== secret) return json({ error: "unauthorized" }, 401);
  let dryRun = false;
  try { dryRun = !!(await req.clone().json())?.dry_run; } catch { /* cron body rong */ }

  const sb = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
  try {
    const rows = await fetchAll(sb, "print_requests", "id,status,created_at,expires_at");
    const objects = await listObjects(sb);
    const plan = planPrintCleanup(rows, objects);
    const summary = {
      dry_run: dryRun,
      printed_rows_to_delete: plan.deleteRows.filter((r) => r.status === "printed").length,
      pending_expired_rows_to_delete: plan.deleteRows.filter((r) => r.status === "pending").length,
      pending_expired_rows_to_close: plan.closeRows.length,
      pending_unexpired_kept: plan.keepPending.length,
      orphan_files: plan.orphanFiles.length,
      files_to_delete: plan.files.length,
      bytes_to_free: plan.bytes,
    };
    if (dryRun) return json({ success: true, ...summary });

    const removed = new Set<string>();
    const errors: string[] = [];
    for (let i = 0; i < plan.files.length; i += 100) {
      const batch = plan.files.slice(i, i + 100).map((o) => o.name);
      const { data, error } = await sb.storage.from("print-jobs").remove(batch);
      if (error) { errors.push(error.message); continue; }
      for (const o of data || []) removed.add(o.name);
      // Storage remove idempotent: file da mat coi nhu da xoa.
      for (const name of batch) if (!(data || []).some((o: any) => o.name === name)) removed.add(name);
    }
    const rowFilesRemoved = (id: string) =>
      (plan.filesById.get(id.toLowerCase()) || []).every((o) => removed.has(o.name));

    let rowsDeleted = 0;
    for (const r of plan.deleteRows) {
      if (!rowFilesRemoved(r.id)) continue;
      const { error } = await sb.from("print_requests").delete().eq("id", r.id).eq("status", r.status);
      if (error) errors.push(error.message); else rowsDeleted++;
    }
    let rowsClosed = 0;
    for (const r of plan.closeRows) {
      if (!rowFilesRemoved(r.id)) continue;
      const { error } = await sb.from("print_requests")
        .update({ status: "printed", print_url: null, signed_url: null, print_urls: [] })
        .eq("id", r.id).eq("status", "pending");
      if (error) errors.push(error.message); else rowsClosed++;
    }
    const result = { success: errors.length === 0, ...summary, files_deleted: removed.size, rows_deleted: rowsDeleted, rows_closed: rowsClosed, errors };
    console.log("cleanup-print-jobs", JSON.stringify(result));
    return json(result, errors.length ? 500 : 200);
  } catch (e: any) {
    console.error("cleanup-print-jobs", e?.message || e);
    return json({ success: false, error: e?.message || String(e) }, 500);
  }
});
