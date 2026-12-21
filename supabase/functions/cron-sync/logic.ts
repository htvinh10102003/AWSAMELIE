// Pure decision logic for cron-sync. Kept separate from index.ts so the
// changed/unchanged/stale rules can be unit-tested without Deno.serve,
// Supabase, or the Nhanh API.

export type SyncDecision = "insert" | "changed" | "unchanged" | "stale";

const COMPARE_FIELDS = [
  "order_value",
  "customer_name",
  "customer_phone",
  "customer_address",
  "order_total",
  "cod_amount",
  "ecom_order_id",
  "depot_id",
  "created_by_name",
  "created_at",
  "packed_at",
  "description",
  "private_description",
  "status",
  "tracking_url",
  "sale_channel",
  "traffic_source",
  "carrier_name",
  "carrier_code",
  "is_declared_fee",
] as const;

const DATE_FIELDS = new Set(["created_at", "packed_at", "carrier_date"]);
const NUMBER_FIELDS = new Set([
  "order_value",
  "order_total",
  "cod_amount",
  "depot_id",
  "status",
  "sale_channel",
  "is_declared_fee",
]);

function normalized(field: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  if (DATE_FIELDS.has(field)) {
    const ms = Date.parse(String(value));
    return Number.isNaN(ms) ? String(value) : String(ms);
  }
  if (NUMBER_FIELDS.has(field)) {
    const n = Number(value);
    return Number.isNaN(n) ? String(value) : String(n);
  }
  if (Array.isArray(value)) return value.map(String).sort().join(",");
  return String(value);
}

function timeMs(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const ms = Date.parse(String(value));
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Decide whether an order pulled from Nhanh order/list must be written.
 *
 * - No existing row: insert.
 * - Existing updated_at is newer than the pulled copy: stale. This is the
 *   webhook guard — a webhook may have written a newer state after this
 *   sync page was fetched, and the older list copy must not overwrite it.
 * - Pulled updated_at is newer: changed (Nhanh says the order moved).
 * - Same updated_at: changed only if a compared operational field differs
 *   (status, packed_at, carrier code, value, slim customer/money fields...).
 *   Raw payload shape differences alone (webhook payload vs order/list
 *   payload for the same updated_at) do not force a rewrite.
 *
 * Optional incoming fields (carrier_date, handover_ids) are only compared
 * when present, because the mapper omits them when Nhanh returns nothing
 * and the upsert then preserves the stored value.
 */
export function decideOrderSync(existing: any, incoming: any): SyncDecision {
  if (!existing) return "insert";

  const existingUpdated = timeMs(existing.updated_at);
  const incomingUpdated = timeMs(incoming.updated_at);
  if (
    existingUpdated !== null && incomingUpdated !== null &&
    existingUpdated > incomingUpdated
  ) {
    return "stale";
  }
  if (
    incomingUpdated !== null &&
    (existingUpdated === null || incomingUpdated > existingUpdated)
  ) {
    return "changed";
  }

  // Stored raw payload was cleaned up / never written: restore it once.
  if ("raw_marker" in existing || "raw_marker_webhook" in existing) {
    if (!existing.raw_marker && !existing.raw_marker_webhook) return "changed";
  }

  for (const field of COMPARE_FIELDS) {
    if (normalized(field, existing[field]) !== normalized(field, incoming[field])) {
      return "changed";
    }
  }
  if ("carrier_date" in incoming) {
    if (
      normalized("carrier_date", existing.carrier_date) !==
        normalized("carrier_date", incoming.carrier_date)
    ) {
      return "changed";
    }
  }
  if ("handover_ids" in incoming) {
    if (
      normalized("handover_ids", existing.handover_ids) !==
        normalized("handover_ids", incoming.handover_ids)
    ) {
      return "changed";
    }
  }
  return "unchanged";
}

/** Columns to select for existing orders before deciding. raw markers are
 * tiny probes into raw_data (order/list and webhook shapes) so we never pull the full raw payload
 * just to compare. */
export const EXISTING_ORDER_SELECT = [
  "id",
  "updated_at",
  ...COMPARE_FIELDS,
  "carrier_date",
  "handover_ids",
  "raw_marker:raw_data->info->>id",
  "raw_marker_webhook:raw_data->data->info->>id",
].join(",");

/** Validate one Nhanh order/list response. Throws on HTTP/API errors so a
 * failed pull is reported as a failed sync instead of silent success. */
export function assertNhanhListOk(httpOk: boolean, httpStatus: number, result: any): void {
  if (!httpOk) {
    throw new Error(`Nhanh order/list HTTP ${httpStatus}`);
  }
  if (!result || result.code !== 1) {
    const code = result?.code ?? "unknown";
    const message = String(result?.message || result?.msg || "").slice(0, 200);
    throw new Error(`Nhanh order/list loi code=${code}${message ? `: ${message}` : ""}`);
  }
  if (!Array.isArray(result.data)) {
    throw new Error("Nhanh order/list tra data khong phai mang");
  }
}
