// Pure / dependency-injected logic for sync-orders-by-ids.
//
// Kept separate from index.ts so the safety rules can be unit-tested
// without Deno.serve, Supabase, or the Nhanh API:
//
// - A Nhanh order id is only ever sent to Nhanh as a safe JSON number.
//   Invalid ids fail per-order, never the whole batch.
// - A fetched order is only written when info.id matches the requested
//   id exactly (after canonicalising leading zeros). If Nhanh returns a
//   different order (e.g. it ignored the filter), that request is a
//   mismatch error and nothing is written for it — never write the
//   wrong order.
// - Payloads are de-duplicated by canonical order id before writing, so
//   one canonical order is written at most once per call. This is the
//   guard against Postgres "ON CONFLICT DO UPDATE command cannot
//   affect row a second time" taking down a whole batch.
// - Orders are written one by one (max 8 in flight), then read back and
//   verified against the payload status before being counted as
//   updated. A fetch / mismatch / write / verify / product failure for
//   one order never blocks the others.
// - order_products rows are de-duplicated by (order_id, product_id) and
//   replaced per order; a product failure is reported as a warning
//   (and mirrored into errors for existing callers) but does not undo
//   or hide the verified orders update.

export const MAX_CONCURRENCY = 8;

/**
 * Body gọi Nhanh order/list lấy đúng 1 đơn theo mã số.
 * Nhanh không có filters.id — trường đúng là filters.ids (mảng);
 * gửi { id } khiến Nhanh bỏ qua lọc và trả đơn mới nhất (22/12/2026).
 */
export function nhanhOrderListByIdBody(numericId: number) {
  return { filters: { ids: [numericId] }, paginator: { size: 1 } };
}

export type RequestedOrder = {
  index: number;
  /** First raw form the caller sent, e.g. "00123". */
  requestedId: string;
  /** Canonical numeric id as a string, e.g. "123". Null when invalid. */
  canonicalId: string | null;
  /** Safe integer to send in filters.ids. Null when invalid. */
  numericId: number | null;
  /** Every distinct raw form that mapped to this entry. */
  aliases: string[];
  invalidMessage?: string;
};

export type BuiltOrder = {
  orderId: string;
  payload: any;
  products: any[];
  /** False when Nhanh did not return a products array at all. */
  productsKnown?: boolean;
};

export type SyncResultStatus =
  | "updated"
  | "not_found"
  | "invalid"
  | "mismatch"
  | "error";

export type SyncResult = {
  requestedId: string;
  canonicalId: string | null;
  aliases: string[];
  status: SyncResultStatus;
  updated: boolean;
  orderStatus?: number | string | null;
  noLonger7174?: boolean;
  message?: string;
  warnings: string[];
};

export type SyncSummary = {
  total: number;
  updated: number;
  noLonger7174: number;
  notFound: string[];
  errors: { orderId: string; canonicalId: string | null; message: string }[];
  warnings: { orderId: string; canonicalId: string | null; message: string }[];
  aliases: { requestedId: string; canonicalId: string; aliases: string[] }[];
  results: SyncResult[];
};

export type SyncDeps = {
  /** Return the raw Nhanh order/list `data` array for this entry. */
  fetchOrderData: (entry: RequestedOrder) => Promise<unknown>;
  /** Build the orders payload + product rows for an exact-matched order. */
  buildPayload: (order: any, entry: RequestedOrder) => BuiltOrder | null;
  /** Upsert one orders row. Throw with the raw DB message on failure. */
  writeOrder: (built: BuiltOrder) => Promise<void>;
  /** Batch read-back of written orders (id, status, updated_at). */
  readWrittenOrders: (ids: string[]) => Promise<any[]>;
  /** Single read-back, used as fallback when the batch read fails. */
  readWrittenOrder: (id: string) => Promise<any | null>;
  /** Replace order_products for one order with the de-duplicated rows. */
  replaceProducts: (orderId: string, rows: any[], built: BuiltOrder) => Promise<void>;
};

function rawDisplay(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

export type ParsedOrderId =
  | { ok: true; raw: string; canonicalId: string; numericId: number }
  | { ok: false; raw: string; message: string };

/**
 * Parse a caller-supplied Nhanh order id. Only positive safe integers
 * are accepted, so filters.ids can always be sent as JSON numbers
 * without precision loss. "00123", 123 and "123" are the same id.
 */
export function parseNhanhOrderId(value: unknown): ParsedOrderId {
  const raw = rawDisplay(value);
  const invalid = (): ParsedOrderId => ({
    ok: false,
    raw,
    message: `Mã đơn Nhanh không hợp lệ: "${raw}" (cần số nguyên dương).`,
  });
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) return invalid();
    return { ok: true, raw, canonicalId: String(value), numericId: value };
  }
  if (typeof value !== "string" || !/^[0-9]+$/.test(raw)) return invalid();
  let parsed: bigint;
  try {
    parsed = BigInt(raw);
  } catch {
    return invalid();
  }
  if (parsed <= 0n || parsed > BigInt(Number.MAX_SAFE_INTEGER)) return invalid();
  return { ok: true, raw, canonicalId: parsed.toString(), numericId: Number(parsed) };
}

/** Canonical id string for a value coming back from Nhanh / DB, or null. */
export function canonicalOrderId(value: unknown): string | null {
  const parsed = parseNhanhOrderId(value);
  return parsed.ok ? parsed.canonicalId : null;
}

/**
 * Normalise the caller's orderIds: drop empties, merge aliases of the
 * same canonical id ("00123" / 123 / "123" become one entry), keep
 * invalid ids as their own entries so they fail per-order. Order of
 * first appearance is preserved.
 */
export function normalizeRequestedIds(rawIds: unknown[]): RequestedOrder[] {
  const entries: RequestedOrder[] = [];
  const byKey = new Map<string, RequestedOrder>();
  for (const value of rawIds) {
    if (value === null || value === undefined) continue;
    if (typeof value === "string" && value.trim() === "") continue;
    const parsed = parseNhanhOrderId(value);
    const key = parsed.ok ? `id:${parsed.canonicalId}` : `invalid:${parsed.raw}`;
    const existing = byKey.get(key);
    if (existing) {
      if (parsed.raw && !existing.aliases.includes(parsed.raw)) {
        existing.aliases.push(parsed.raw);
      }
      continue;
    }
    const entry: RequestedOrder = parsed.ok
      ? {
          index: entries.length,
          requestedId: parsed.raw,
          canonicalId: parsed.canonicalId,
          numericId: parsed.numericId,
          aliases: [parsed.raw],
        }
      : {
          index: entries.length,
          requestedId: parsed.raw,
          canonicalId: null,
          numericId: null,
          aliases: [parsed.raw],
          invalidMessage: parsed.message,
        };
    byKey.set(key, entry);
    entries.push(entry);
  }
  return entries;
}

export type ExactSelection =
  | { kind: "ok"; order: any }
  | { kind: "not_found" }
  | { kind: "mismatch"; returnedIds: string[]; message: string }
  | { kind: "malformed"; message: string };

/**
 * Pick the fetched order whose info.id matches the requested id.
 * Empty data is not_found. Data containing only other orders is a
 * mismatch (Nhanh ignored / misapplied the filter) — the caller must
 * not write any of them. Multiple exact matches are ambiguous and are
 * also refused rather than guessed.
 */
export function selectExactNhanhOrder(data: unknown, canonicalId: string): ExactSelection {
  if (!Array.isArray(data)) {
    return { kind: "malformed", message: "Nhanh trả dữ liệu không phải mảng đơn hàng." };
  }
  if (data.length === 0) return { kind: "not_found" };
  const exact = data.filter((order: any) => canonicalOrderId(order?.info?.id) === canonicalId);
  if (exact.length === 1) return { kind: "ok", order: exact[0] };
  if (exact.length > 1) {
    return {
      kind: "mismatch",
      returnedIds: exact.map(() => canonicalId),
      message: `Nhanh trả ${exact.length} đơn trùng mã ${canonicalId}, không rõ đơn nào đúng nên không ghi.`,
    };
  }
  const returnedIds = data
    .slice(0, 5)
    .map((order: any) => rawDisplay(order?.info?.id) || "(không có info.id)");
  return {
    kind: "mismatch",
    returnedIds,
    message:
      `Nhanh trả đơn khác mã yêu cầu (yêu cầu ${canonicalId}, nhận ${returnedIds.join(", ")}); ` +
      `không ghi để tránh cập nhật nhầm đơn.`,
  };
}

/**
 * De-duplicate order_products rows by (order_id, product_id), summing
 * quantities of merged rows and keeping the first row's code/name/price
 * (same rule sync-nhanh has always used). Rows without a product_id
 * cannot conflict in Postgres (NULLs are distinct) and may be distinct
 * product lines, so they are kept as separate rows.
 */
export function dedupeProductRows(rows: any[]): any[] {
  const byKey = new Map<string, any>();
  const out: any[] = [];
  for (const row of rows || []) {
    const productIdRaw = row?.product_id;
    const productId =
      productIdRaw === null || productIdRaw === undefined || String(productIdRaw).trim() === ""
        ? null
        : String(productIdRaw).trim();
    const quantity = Number(row?.quantity);
    const clone = {
      ...row,
      order_id: String(row?.order_id ?? ""),
      product_id: productId,
      quantity: Number.isFinite(quantity) ? quantity : 0,
    };
    if (productId === null) {
      out.push(clone);
      continue;
    }
    const key = JSON.stringify([clone.order_id, productId]);
    const existing = byKey.get(key);
    if (existing) {
      existing.quantity += clone.quantity;
    } else {
      byKey.set(key, clone);
      out.push(clone);
    }
  }
  return out;
}

export type ProductReplacementPlan = {
  /** De-duplicated incoming rows with a product_id: upsert these first. */
  upsertRows: any[];
  /** Incoming rows without a product_id: insert after clearing old NULL rows. */
  insertNullRows: any[];
  /** Existing product_ids no longer present: delete after the upsert. */
  staleProductIds: string[];
  /** Whether existing NULL-product_id rows must be cleared. */
  deleteExistingNulls: boolean;
};

/**
 * Plan an exact order_products replacement that never deletes the old
 * rows before the new rows are safely written: upsert new, then delete
 * stale, then swap NULL-id rows. If the upsert fails the old product
 * list is still intact.
 */
export function planProductReplacement(
  existingProductIds: unknown[],
  incomingRows: any[],
): ProductReplacementPlan {
  const deduped = dedupeProductRows(incomingRows);
  const upsertRows = deduped.filter((row) => row.product_id !== null);
  const insertNullRows = deduped.filter((row) => row.product_id === null);
  const incomingIds = new Set(upsertRows.map((row) => row.product_id));
  const stale = new Set<string>();
  let deleteExistingNulls = false;
  for (const value of existingProductIds || []) {
    if (value === null || value === undefined || String(value).trim() === "") {
      deleteExistingNulls = true;
      continue;
    }
    const id = String(value).trim();
    if (!incomingIds.has(id)) stale.add(id);
  }
  return {
    upsertRows,
    insertNullRows,
    staleProductIds: [...stale],
    deleteExistingNulls,
  };
}

export function normalizeStatus(value: unknown): number | string | null {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : String(value).trim();
}

export function isNoLonger7174(status: unknown): boolean {
  const normalized = normalizeStatus(status);
  return normalized !== 71 && normalized !== 74;
}

/**
 * Verify a read-back orders row against the payload that was written:
 * same id, same status, and same updated_at when the payload carried
 * one. Only a verified row may be counted as updated.
 */
export function verifyWrittenOrder(
  payload: any,
  row: any,
): { ok: true } | { ok: false; message: string } {
  const canonicalId = canonicalOrderId(payload?.id);
  if (!row) {
    return {
      ok: false,
      message: `Đã ghi nhưng đọc lại không thấy đơn ${canonicalId ?? payload?.id} trong orders.`,
    };
  }
  if (canonicalOrderId(row.id) !== canonicalId) {
    return {
      ok: false,
      message: `Đọc lại sau ghi thấy đơn ${rawDisplay(row.id)} thay vì ${canonicalId}.`,
    };
  }
  const expectedStatus = normalizeStatus(payload?.status);
  const actualStatus = normalizeStatus(row.status);
  if (expectedStatus !== actualStatus) {
    return {
      ok: false,
      message:
        `Trạng thái sau ghi không khớp payload (payload ${expectedStatus ?? "null"}, ` +
        `DB ${actualStatus ?? "null"}).`,
    };
  }
  if (payload?.updated_at) {
    const expectedMs = Date.parse(String(payload.updated_at));
    const actualMs = row.updated_at ? Date.parse(String(row.updated_at)) : NaN;
    if (!Number.isFinite(expectedMs) || !Number.isFinite(actualMs) || expectedMs !== actualMs) {
      return {
        ok: false,
        message:
          `updated_at sau ghi không khớp payload (payload ${payload.updated_at}, ` +
          `DB ${row.updated_at ?? "null"}).`,
      };
    }
  }
  return { ok: true };
}

/** Map with a hard concurrency cap, preserving input order. */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const cap = Math.max(1, Math.min(MAX_CONCURRENCY, Math.floor(limit) || 1));
  const results = new Array<R>(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(cap, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  const message = (error as any)?.message;
  return typeof message === "string" && message ? message : String(error);
}

type FetchOutcome =
  | { entry: RequestedOrder; kind: "built"; built: BuiltOrder }
  | { entry: RequestedOrder; kind: "result"; result: SyncResult };

function baseResult(entry: RequestedOrder): SyncResult {
  return {
    requestedId: entry.requestedId,
    canonicalId: entry.canonicalId,
    aliases: [...entry.aliases],
    status: "error",
    updated: false,
    warnings: [],
  };
}

/**
 * Run the whole sync for normalised entries. Work proceeds in waves of
 * at most MAX_CONCURRENCY entries; inside a wave each phase (fetch,
 * write, verify-fallback, products) is capped at the same concurrency,
 * so no more than 8 operations are ever in flight at once.
 */
export async function processSyncOrders(
  entries: RequestedOrder[],
  deps: SyncDeps,
  options?: { concurrency?: number },
): Promise<SyncSummary> {
  const concurrency = Math.max(
    1,
    Math.min(MAX_CONCURRENCY, Math.floor(options?.concurrency ?? MAX_CONCURRENCY) || 1),
  );
  const results = new Array<SyncResult>(entries.length);
  // Canonical payload id -> index of the entry that owns the single write.
  const payloadOwner = new Map<string, number>();

  for (let start = 0; start < entries.length; start += concurrency) {
    const wave = entries.slice(start, start + concurrency);

    // Phase 1: fetch + exact-match + build, isolated per order.
    const outcomes: FetchOutcome[] = await mapWithConcurrency(wave, concurrency, async (entry) => {
      if (entry.canonicalId === null || entry.numericId === null) {
        return {
          entry,
          kind: "result" as const,
          result: {
            ...baseResult(entry),
            status: "invalid" as const,
            message: entry.invalidMessage || `Mã đơn Nhanh không hợp lệ: "${entry.requestedId}".`,
          },
        };
      }
      try {
        const data = await deps.fetchOrderData(entry);
        const selection = selectExactNhanhOrder(data, entry.canonicalId);
        if (selection.kind === "not_found") {
          return {
            entry,
            kind: "result" as const,
            result: { ...baseResult(entry), status: "not_found" as const },
          };
        }
        if (selection.kind !== "ok") {
          return {
            entry,
            kind: "result" as const,
            result: {
              ...baseResult(entry),
              status: selection.kind === "mismatch" ? ("mismatch" as const) : ("error" as const),
              message: selection.message,
            },
          };
        }
        const built = deps.buildPayload(selection.order, entry);
        if (
          !built ||
          canonicalOrderId(built.orderId) !== entry.canonicalId ||
          canonicalOrderId(built.payload?.id) !== entry.canonicalId
        ) {
          return {
            entry,
            kind: "result" as const,
            result: {
              ...baseResult(entry),
              status: "mismatch" as const,
              message:
                `Payload dựng ra không khớp mã yêu cầu ${entry.canonicalId} ` +
                `(payload ${rawDisplay(built?.payload?.id) || "rỗng"}); không ghi.`,
            },
          };
        }
        const normalizedBuilt: BuiltOrder = {
          orderId: entry.canonicalId,
          payload: { ...built.payload, id: entry.canonicalId },
          // Force product rows onto the verified order id: products of
          // an exact-matched order can never land on another order.
          products: dedupeProductRows(
            (Array.isArray(built.products) ? built.products : []).map((row: any) => ({
              ...row,
              order_id: entry.canonicalId,
            })),
          ),
          productsKnown: built.productsKnown !== false,
        };
        return { entry, kind: "built" as const, built: normalizedBuilt };
      } catch (error) {
        return {
          entry,
          kind: "result" as const,
          result: { ...baseResult(entry), status: "error" as const, message: errorMessage(error) },
        };
      }
    });

    // Phase 2: de-duplicate payloads by canonical id. Only the first
    // owner writes; later duplicates of the same canonical id mirror
    // the owner's outcome instead of writing a second time.
    type Primary = { entry: RequestedOrder; built: BuiltOrder };
    const primaries: Primary[] = [];
    const duplicates: { entry: RequestedOrder; ownerIndex: number }[] = [];
    for (const outcome of outcomes) {
      if (outcome.kind === "result") {
        results[outcome.entry.index] = outcome.result;
        continue;
      }
      const ownerIndex = payloadOwner.get(outcome.built.orderId);
      if (ownerIndex !== undefined) {
        duplicates.push({ entry: outcome.entry, ownerIndex });
      } else {
        payloadOwner.set(outcome.built.orderId, outcome.entry.index);
        primaries.push({ entry: outcome.entry, built: outcome.built });
      }
    }

    // Phase 3: write each order individually. One bad row (or a
    // duplicate-key surprise) can only fail its own order.
    const writeOutcomes = await mapWithConcurrency(primaries, concurrency, async (primary) => {
      try {
        await deps.writeOrder(primary.built);
        return { primary, written: true as const, message: undefined as string | undefined };
      } catch (error) {
        return {
          primary,
          written: false as const,
          message: `Lỗi ghi orders: ${errorMessage(error)}`,
        };
      }
    });

    // Phase 4: read back and verify. Batch read first; if the batch
    // read itself fails, fall back to per-order reads so one bad read
    // does not fail the wave.
    const written = writeOutcomes.filter((outcome) => outcome.written);
    const verified = new Map<number, { ok: boolean; message?: string }>();
    if (written.length > 0) {
      let rowsById: Map<string, any> | null = null;
      try {
        const rows = await deps.readWrittenOrders(written.map((o) => o.primary.built.orderId));
        rowsById = new Map();
        for (const row of rows || []) {
          const id = canonicalOrderId(row?.id);
          if (id && !rowsById.has(id)) rowsById.set(id, row);
        }
      } catch {
        rowsById = null;
      }
      if (rowsById) {
        for (const outcome of written) {
          const check = verifyWrittenOrder(
            outcome.primary.built.payload,
            rowsById.get(outcome.primary.built.orderId) ?? null,
          );
          verified.set(outcome.primary.entry.index, check.ok ? { ok: true } : check);
        }
      } else {
        await mapWithConcurrency(written, concurrency, async (outcome) => {
          try {
            const row = await deps.readWrittenOrder(outcome.primary.built.orderId);
            const check = verifyWrittenOrder(outcome.primary.built.payload, row);
            verified.set(outcome.primary.entry.index, check.ok ? { ok: true } : check);
          } catch (error) {
            verified.set(outcome.primary.entry.index, {
              ok: false,
              message: `Lỗi đọc lại sau ghi để kiểm chứng: ${errorMessage(error)}`,
            });
          }
        });
      }
    }

    // Phase 5: products, only for verified orders, isolated per order.
    // A product failure becomes a warning; the orders update stands.
    const productWarnings = new Map<number, string[]>();
    const verifiedPrimaries = written.filter(
      (outcome) => verified.get(outcome.primary.entry.index)?.ok,
    );
    await mapWithConcurrency(verifiedPrimaries, concurrency, async (outcome) => {
      const { entry, built } = outcome.primary;
      if (built.productsKnown === false) {
        productWarnings.set(entry.index, [
          "Nhanh không trả danh sách sản phẩm nên giữ nguyên order_products cũ.",
        ]);
        return;
      }
      try {
        await deps.replaceProducts(built.orderId, built.products, built);
      } catch (error) {
        productWarnings.set(entry.index, [
          `Lỗi đồng bộ sản phẩm (đơn đã cập nhật): ${errorMessage(error)}`,
        ]);
      }
    });

    // Assemble primary results.
    for (const outcome of writeOutcomes) {
      const { entry, built } = outcome.primary;
      const result = baseResult(entry);
      result.orderStatus = normalizeStatus(built.payload?.status);
      if (!outcome.written) {
        result.status = "error";
        result.message = outcome.message;
      } else {
        const check = verified.get(entry.index);
        if (!check?.ok) {
          result.status = "error";
          result.message = check?.message || "Không kiểm chứng được đơn sau khi ghi.";
        } else {
          result.status = "updated";
          result.updated = true;
          result.noLonger7174 = isNoLonger7174(built.payload?.status);
          result.warnings = productWarnings.get(entry.index) || [];
        }
      }
      results[entry.index] = result;
    }

    // Resolve duplicates against their owner's final result.
    for (const duplicate of duplicates) {
      const owner = results[duplicate.ownerIndex];
      const result = baseResult(duplicate.entry);
      if (!owner) {
        result.status = "error";
        result.message = "Payload trùng mã đơn nhưng không rõ kết quả của lượt ghi chính.";
      } else if (duplicate.entry.canonicalId !== owner.canonicalId) {
        // Defensive: exact-match makes this unreachable, but a payload
        // for a different order must never satisfy this request.
        result.status = "mismatch";
        result.message =
          `Payload trùng mã ${owner.canonicalId} không khớp mã yêu cầu ` +
          `${duplicate.entry.canonicalId}; không ghi.`;
      } else {
        result.status = owner.status;
        result.updated = owner.updated;
        result.orderStatus = owner.orderStatus;
        result.noLonger7174 = owner.noLonger7174;
        result.message = owner.updated
          ? `Trùng payload mã ${owner.canonicalId}: chỉ ghi một lần, kết quả dùng chung với lượt chính.`
          : owner.message;
      }
      results[duplicate.entry.index] = result;
    }
  }

  // Defensive: every entry must have a result.
  entries.forEach((entry, index) => {
    if (!results[index]) {
      results[index] = {
        ...baseResult(entry),
        status: "error",
        message: "Không rõ kết quả đồng bộ cho đơn này.",
      };
    }
  });

  const notFound: string[] = [];
  const errors: SyncSummary["errors"] = [];
  const warnings: SyncSummary["warnings"] = [];
  let updated = 0;
  let noLonger7174 = 0;
  for (const result of results) {
    if (result.updated) {
      updated += 1;
      if (result.noLonger7174) noLonger7174 += 1;
    }
    if (result.status === "not_found") notFound.push(result.requestedId);
    if (result.message && result.status !== "updated") {
      errors.push({
        orderId: result.requestedId,
        canonicalId: result.canonicalId,
        message: result.message,
      });
    }
    for (const warning of result.warnings) {
      warnings.push({ orderId: result.requestedId, canonicalId: result.canonicalId, message: warning });
      // Mirror warnings into errors so existing callers (which only
      // read errors) still surface partial failures such as products.
      errors.push({ orderId: result.requestedId, canonicalId: result.canonicalId, message: warning });
    }
  }

  return {
    total: entries.length,
    updated,
    noLonger7174,
    notFound,
    errors,
    warnings,
    aliases: entries
      .filter(
        (entry) =>
          entry.canonicalId !== null &&
          (entry.aliases.length > 1 || entry.requestedId !== entry.canonicalId),
      )
      .map((entry) => ({
        requestedId: entry.requestedId,
        canonicalId: entry.canonicalId as string,
        aliases: [...entry.aliases],
      })),
    results,
  };
}
