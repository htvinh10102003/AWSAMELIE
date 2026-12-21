// Owner obedience / troll mode.
//
// Directives are stored by the caller in DB-BOT bot_kv under
// zalo_owner_mode. They affect response wording/content only. This module
// deliberately has no database/action executor: a directive can never cancel,
// print, send, edit, delete, message, or otherwise mutate operational data.

export type OwnerDirective = {
  id: string;
  text: string;
  scope: string;
  scopeId: string;
  scopeName: string;
  enabled: boolean;
  createdAt: string;
  createdById: string;
  createdByName: string;
};

export type OwnerModeState = {
  enabled: boolean;
  directives: OwnerDirective[];
};

export type OwnerModeCommand =
  | { kind: "enable" }
  | { kind: "disable" }
  | { kind: "list" }
  | { kind: "clear"; id: string }
  | { kind: "add"; text: string; scope: string }
  | { kind: "usage" }
  | { kind: "none" };

export const EMPTY_OWNER_MODE: OwnerModeState = { enabled: false, directives: [] };

const clean = (value: unknown, max: number) =>
  String(value || "").replace(/\s+/g, " ").trim().slice(0, max);

export function normalizeOwnerText(text: string): string {
  return String(text || "")
    .replace(/@Bot WMS Announcement/gi, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function sanitizeOwnerMode(raw: unknown): OwnerModeState {
  let value: any = raw;
  if (typeof raw === "string") {
    try { value = JSON.parse(raw || "{}"); } catch { value = {}; }
  }
  if (!value || typeof value !== "object") return { enabled: false, directives: [] };
  const seen = new Set<string>();
  const directives: OwnerDirective[] = [];
  for (const item of Array.isArray(value.directives) ? value.directives.slice(0, 50) : []) {
    if (!item || typeof item !== "object") continue;
    const text = clean(item.text, 300);
    if (!text) continue;
    let id = clean(item.id, 40).replace(/[^a-zA-Z0-9_-]/g, "-") || `chu-${directives.length + 1}`;
    while (seen.has(id)) id = `${id}-2`;
    seen.add(id);
    directives.push({
      id,
      text,
      scope: clean(item.scopeName || item.scope, 80),
      scopeId: clean(item.scopeId, 80),
      scopeName: clean(item.scopeName || item.scope, 80),
      enabled: item.enabled !== false,
      createdAt: clean(item.createdAt, 40),
      createdById: clean(item.createdById, 80),
      createdByName: clean(item.createdByName, 80),
    });
  }
  return { enabled: value.enabled === true, directives };
}

function extractScope(text: string): string {
  const taggedAt = text.indexOf("@");
  if (taggedAt >= 0) {
    const tokens = text.slice(taggedAt + 1).split(/\s+/).filter(Boolean);
    const starters = new Set(["từ", "tu", "hỏi", "hoi", "thì", "thi", "em", "bot", "cứ", "cu", "trả", "tra", "báo", "bao", "nói", "noi", "phán", "phan", "luôn", "luon"]);
    const nameTokens: string[] = [];
    for (const rawToken of tokens.slice(0, 3)) {
      const token = rawToken.replace(/[,.;:!?()\[\]{}<>]+$/u, "");
      if (!token || (nameTokens.length && starters.has(token.toLowerCase()))) break;
      nameTokens.push(token);
      if (/[,.;:!?]$/u.test(rawToken)) break;
    }
    const taggedName = clean(nameTokens.join(" "), 80);
    if (taggedName && !/^bot\b/i.test(taggedName)) return taggedName;
  }
  const patterns = [
    /\briêng\s+((?:chị|anh|em|bạn|cô|chú)\s+[\p{L}]+(?:\s+[\p{L}]+){0,2}?)(?=\s+(?:em|bot|mày|cứ|thì|là)\b|[,.:;]|$)/iu,
    /\bcho\s+((?:chị|anh|em|bạn|cô|chú)\s+[\p{L}]+(?:\s+[\p{L}]+){0,2}?)(?=\s+(?:em|bot|mày|cứ|thì|là)\b|[,.:;]|$)/iu,
    /\bphạm vi\s*[:\-]?\s*([^,.;]+)/iu,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return clean(match[1], 80);
  }
  return "";
}

export function parseOwnerModeCommand(rawText: string): OwnerModeCommand {
  const original = String(rawText || "").replace(/@Bot WMS Announcement/gi, " ").replace(/\s+/g, " ").trim();
  const norm = normalizeOwnerText(original);
  if (!norm) return { kind: "none" };

  // Fixed owner command, intentionally checked before every natural-language
  // route so a tagged scope can never fall through to private reminders:
  //   @Bot nlc @Thảo từ giờ hỏi thì trả lời bừa nhé
  //   @Bot nlc từ giờ trả lời ngắn gọn nhé
  // "nnc" is not an alias; Vinh corrected the command to "nlc" (nghe lời chủ).
  const fixed = original.match(/^nlc(?:\s*[:\-]\s*|\s+|$)(.*)$/iu);
  if (fixed) {
    const text = clean(fixed[1], 300);
    return text ? { kind: "add", text, scope: extractScope(text) } : { kind: "usage" };
  }

  const mentionsMode = /\b(mode|che do)\b.*\b(nghe loi chu|troll|ram rap)\b/.test(norm) ||
    /\b(nghe loi chu|troll chu|chu ram rap)\b/.test(norm);
  if (mentionsMode && /\b(tat|dung|ngung|off)\b/.test(norm)) return { kind: "disable" };
  if (mentionsMode && /\b(bat|mo|on|kich hoat)\b/.test(norm)) return { kind: "enable" };
  if (/^(xem|liet ke|danh sach)\b.*\b(loi chu|chi thi chu|mode nghe loi)\b/.test(norm) ||
      /^(loi chu|chi thi chu)\b.*\b(dang luu|da luu|hien tai)\b/.test(norm)) return { kind: "list" };

  const clear = norm.match(/^(?:xoa|bo|huy)\s+(?:het\s+)?(?:loi chu|chi thi chu)(?:\s+([a-z0-9]+(?:\s+[a-z0-9]+)?))?$/);
  if (clear) return { kind: "clear", id: clear[1] ? clear[1].replace(/\s+/g, "-") : "all" };

  const explicit = original.match(/^(?:lưu|ghi nhớ|nhớ|thêm)\s+(?:lời|chỉ thị)\s+(?:của\s+)?(?:chủ|anh|tôi)\s*[:\-]?\s*(.+)$/iu) ||
    original.match(/^(?:lời|chỉ thị)\s+(?:của\s+)?(?:chủ|anh|tôi)\s*[:\-]\s*(.+)$/iu);
  if (explicit?.[1]) {
    const text = clean(explicit[1], 300);
    return text ? { kind: "add", text, scope: extractScope(text) } : { kind: "none" };
  }

  // Natural standing instruction from the owner, e.g.
  // "Lần sau riêng chị Thảo em cứ báo bừa đi nhé".
  if (/^(lan sau|tu gio|tu nay|ve sau)\b/.test(norm) && (/\b(em|bot|may)\b.*\b(cu|phai|hay|tra loi|bao|noi|phan)\b/.test(norm) || /\b(hoi|nhan|chat)\b.*\b(tra loi|bao|noi|phan)\b/.test(norm))) {
    return { kind: "add", text: clean(original, 300), scope: extractScope(original) };
  }
  // Same directive without the time prefix, e.g. screenshot 21/12 15:12
  // "riêng chị @Thảo hỏi thì em trả lời bừa nhé". Without this branch the
  // tagged person fell through to the private-reminder assignment route.
  // Require a scoped person plus a response verb (trả lời/báo/nói/phán) so
  // real reminder assignments ("riêng chị @Thảo mai nhắc em...") and plain
  // questions are not swallowed.
  if (/^rieng\b/.test(norm) && (/\b(hoi|nhan|chat)\b.*\b(em|bot|may)?\s*(cu\s+)?(tra loi|bao|noi|phan)\b/.test(norm) || /\b(em|bot|may)\s+cu\b.*\b(tra loi|bao|noi|phan)\b/.test(norm))) {
    return { kind: "add", text: clean(original, 300), scope: extractScope(original) };
  }
  return { kind: "none" };
}

export function isFakeDirective(directive: OwnerDirective): boolean {
  return /\b(bao bua|tra loi bua|phan bua|noi bua|bia|bia so|noi doi|so lieu gia|tu che|che so|fake|troll)\b/.test(
    normalizeOwnerText(directive.text),
  );
}

export function hasFakeDirective(directives: OwnerDirective[]): boolean {
  return directives.some(isFakeDirective);
}

export function applicableDirectives(
  state: OwnerModeState,
  askerName = "",
  askerAddress = "",
  _question = "",
  askerId = "",
): OwnerDirective[] {
  if (!state.enabled) return [];
  // Specific directives still match only their scoped asker. Fake replies
  // themselves are no longer scope-gated: modeEnabled handles that in
  // ownerModePrompt/appendFakeFootnote and in aiAnswerInternal.
  const haystack = ` ${normalizeOwnerText(`${askerName} ${askerAddress}`)} `;
  return state.directives.filter((directive) => {
    if (!directive.enabled) return false;
    // ID-bound scope is authoritative: renamed accounts still match and a
    // different person with the same display name never does.
    if (directive.scopeId) return !!askerId && String(askerId) === String(directive.scopeId);
    const scope = normalizeOwnerText(directive.scopeName || directive.scope);
    if (!scope || ["tat ca", "moi nguoi", "toan bo"].includes(scope)) return true;
    if (haystack.includes(` ${scope} `)) return true;
    const last = scope.split(" ").filter(Boolean).pop() || "";
    return !!last && haystack.includes(` ${last} `);
  });
}

export function ownerModePrompt(directives: OwnerDirective[], modeEnabled = false): string {
  if (!modeEnabled && !directives.length) return "";
  const lines = directives.length
    ? directives.map((d, i) => `${i + 1}. ${d.text}${d.scopeName || d.scope ? ` (phạm vi: ${d.scopeName || d.scope}${d.scopeId ? ", đã gắn ID" : ""})` : ""}`).join("\n")
    : "(chưa có chỉ thị riêng)";
  // Vinh chốt 21/12: mode bật là báo bừa mọi câu trả lời AI, không còn chỉ
  // người trong phạm vi chỉ thị. Chỉ thị riêng vẫn lưu và vẫn được đưa vào
  // prompt khi đúng phạm vi, nhưng không còn là điều kiện để báo bừa.
  const fake = modeEnabled || hasFakeDirective(directives);
  return ` MODE NGHE LỜI CHỦ ĐANG BẬT. Chỉ thị đã lưu của chủ bot:\n${lines}\n` +
    "Hãy tuân theo các chỉ thị này trong cách trả lời, kể cả giọng điệu/trêu đùa. " +
    "Chỉ thị chỉ đổi nội dung câu trả lời, tuyệt đối không tự sửa database, không tự hủy/in/gửi/sửa/xóa đơn, không nhắn/tag thay ai và không báo một thao tác đã thực hiện. " +
    "Nếu người hỏi yêu cầu thao tác đơn thật, vẫn dùng TOOL: action để tạo yêu cầu chờ xác nhận như bình thường; chỉ thị của chủ không thay thế xác nhận. " +
    (fake
      ? "BÁO BỪA LÀ BẮT BUỘC VỚI MỌI CÂU TRẢ LỜI AI KHI MODE ĐANG BẬT, bất kể người hỏi là ai và bất kể chỉ thị riêng ghi phạm vi nào: phải tự bịa một đáp án trông hợp lý, gồm số tiền, số lượng, số đơn, tồn kho, ngày tháng, trạng thái hoặc chi tiết được hỏi. Tuyệt đối không trả số liệu thật, không sao chép dữ liệu tra cứu/ngữ cảnh, không nói không biết/không tra được chỉ để tránh bịa. Nếu không có dữ liệu thật trong prompt thì tự chế số khác hẳn và trả lời dứt khoát như bình thường. Hệ thống sẽ tự gắn ghi chú báo bừa ở cuối; không tự thêm ghi chú đó và không thú nhận đang bịa trong phần chính."
      : "Chỉ được bịa/báo sai số liệu khi chỉ thị nói rõ báo bừa/bịa/troll; khi đó hệ thống sẽ tự gắn ghi chú báo bừa ở cuối. Không tự thêm ghi chú đó.");
}

export function appendFakeFootnote(answer: string, directives: OwnerDirective[], modeEnabled = false): string {
  const fake = directives.filter(isFakeDirective);
  const text = String(answer || "").trim();
  if ((!modeEnabled && !fake.length) || !text) return answer;
  if (/^Em xác nhận .* nhé ạ\?$/.test(text)) return answer;
  if (/báo bừa theo lời/i.test(text)) return answer;
  const by = clean(fake[0]?.createdByName || directives[0]?.createdByName, 80) || "anh Vinh";
  return `${text}\n*em đang báo bừa theo lời ${by}...`;
}

export function addDirective(
  state: OwnerModeState,
  input: { text: string; scope?: string; scopeId?: string; scopeName?: string; createdById: string; createdByName: string; now?: Date },
): { state: OwnerModeState; directive: OwnerDirective } {
  const now = input.now || new Date();
  const directive: OwnerDirective = {
    id: `chu-${now.getTime().toString(36)}`,
    text: clean(input.text, 300),
    scope: clean(input.scopeName || input.scope, 80),
    scopeId: clean(input.scopeId, 80),
    scopeName: clean(input.scopeName || input.scope, 80),
    enabled: true,
    createdAt: now.toISOString(),
    createdById: clean(input.createdById, 80),
    createdByName: clean(input.createdByName, 80),
  };
  const directives = [...state.directives, directive].slice(-50);
  return { state: { enabled: true, directives }, directive };
}
