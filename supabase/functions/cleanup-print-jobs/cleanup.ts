export type PrintRow = {
  id: string;
  status: "pending" | "printed";
  created_at: string;
  expires_at: string | null;
};
export type PrintObject = { name: string; created_at: string; size: number };

const DAY = 24 * 3600 * 1000;
export function requestIdFromPath(name: string): string | null {
  const m = name.match(/^print-requests\/([0-9a-f-]{36})-\d+\.pdf$/i);
  return m ? m[1].toLowerCase() : null;
}

export function planPrintCleanup(rows: PrintRow[], objects: PrintObject[], now = new Date()) {
  const t = now.getTime();
  const byId = new Map(rows.map((r) => [r.id.toLowerCase(), r]));
  const filesById = new Map<string, PrintObject[]>();
  const orphans: PrintObject[] = [];
  for (const o of objects) {
    const id = requestIdFromPath(o.name);
    if (!id || !byId.has(id)) {
      if (new Date(o.created_at).getTime() < t - 3 * DAY) orphans.push(o);
    } else {
      const arr = filesById.get(id) || [];
      arr.push(o);
      filesById.set(id, arr);
    }
  }
  const deleteRows: PrintRow[] = [];
  const closeRows: PrintRow[] = [];
  const keepPending: PrintRow[] = [];
  for (const r of rows) {
    const age = t - new Date(r.created_at).getTime();
    const expired = !!r.expires_at && new Date(r.expires_at).getTime() <= t;
    if (r.status === "printed" && age > 3 * DAY) deleteRows.push(r);
    else if (r.status === "pending" && !expired) keepPending.push(r);
    else if (r.status === "pending" && expired && age > 7 * DAY) deleteRows.push(r);
    else if (r.status === "pending" && expired) closeRows.push(r);
  }
  const rowFiles = [...deleteRows, ...closeRows].flatMap((r) => filesById.get(r.id.toLowerCase()) || []);
  const files = [...new Map([...rowFiles, ...orphans].map((o) => [o.name, o])).values()];
  return {
    deleteRows,
    closeRows,
    keepPending,
    orphanFiles: orphans,
    files,
    bytes: files.reduce((s, o) => s + (Number(o.size) || 0), 0),
    filesById,
  };
}
