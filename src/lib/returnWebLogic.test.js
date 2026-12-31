import test from 'node:test';
import assert from 'node:assert/strict';
import {
  carrierKeyFromName,
  channelFromSaleChannel,
  channelFromPlatformName,
  selectHandover,
  deriveDailyHandoverMappings,
  vnDateKey,
  returnOrderBlockReason,
  applyBarcodeScan,
  applyManualReceive,
  summarizeCount,
  buildTickLines,
  buildAddReturnForm,
  buildLookupForm,
  buildHandoversForm,
  matchRestrictedOrder,
  normalizeRestrictedCode,
  normalizeReturnCanFlags,
  isNhanhSessionErrorCode,
  nhanhSessionErrorText,
  isNhanhSessionUsable,
  normalizeOwnerSessionRows,
  ownerSessionStatusLabel,
  formatAlreadyTickedMessage,
  buildTickJobExcelRows,
  selectVisibleTickJobs, splitTickJobsByDay,
  aggregateReturnExpectations, applyAmendmentBaseline, buildAmendmentSheetText, shouldAutoTick,
  applyMissingDisposition,
  buildShortTickConfirm,
  canPipelineNextOrder,
  inferReturnChannelFromCode,
  isLikelyProductBarcode,
  isSameOpenOrderCode,
  planUnknownLookupFallback,
  removeTickErrorTrayEntry,
  undoLastReceive,
  upsertTickErrorTray,
  parseBulkLostIds, buildBulkLostTickLines, bulkLostChannelCandidates, bulkLostResultState,
  stableReturnLineImage, stableReturnLineKey, summarizeRefundStatus,
} from './returnWebLogic.js';

test('carrier key chuan hoa tu HVC don goc', () => {
  assert.equal(carrierKeyFromName('SPX Express'), 'SPX');
  assert.equal(carrierKeyFromName('Giaohangnhanh'), 'GHN');
  assert.equal(carrierKeyFromName('GHN'), 'GHN');
  assert.equal(carrierKeyFromName('Viettel Post'), 'VTP');
  assert.equal(carrierKeyFromName('JT Express'), 'JT');
  assert.equal(carrierKeyFromName('J&T Express'), 'JT');
  assert.equal(carrierKeyFromName('Tự Vận Chuyển'), 'SELF');
  assert.equal(carrierKeyFromName('Grab Express'), 'GRAB');
  assert.equal(carrierKeyFromName('Ninja Van'), 'OTHER');
  assert.equal(carrierKeyFromName(''), 'OTHER');
});

test('kenh tu sale_channel va platform_name', () => {
  assert.equal(channelFromSaleChannel(42), 'shopee');
  assert.equal(channelFromSaleChannel('48'), 'tiktok');
  assert.equal(channelFromSaleChannel(99), null);
  assert.equal(channelFromPlatformName('Lazada'), 'lazada');
  assert.equal(channelFromPlatformName('TikTok Shop'), 'tiktok');
});

const mapping = (over = {}) => ({
  channel: 'tiktok', depot_id: 180540, carrier_key: 'GHN',
  handover_id: 6963, status: 'active', session_date: '2026-12-29', ...over,
});
const NOW = new Date('2026-12-29T03:00:00Z'); // 10:00 VN 29/12

test('selectHandover: chi bien ban hom nay, HVC don goc, trung chon moi nhat', () => {
  const mappings = [
    mapping({ carrier_key: 'SPX', handover_id: 7001 }),
    mapping({ handover_id: 6963, updated_at: '2026-12-29T01:00:00Z' }),
    mapping({ handover_id: 6993, updated_at: '2026-12-29T02:00:00Z' }),
    mapping({ handover_id: 8000, session_date: '2026-12-28', updated_at: '2026-12-29T02:30:00Z' }),
    mapping({ handover_id: 8001, session_date: null }),
  ];
  const picked = selectHandover(mappings, { channel: 'tiktok', depotId: 180540, carrierKey: 'GHN' }, NOW);
  assert.equal(picked.status, 'matched');
  assert.equal(picked.handover.handover_id, 6993);
  assert.equal(picked.duplicate, true);
  assert.equal(selectHandover([], { channel: 'shopee', depotId: 225005, carrierKey: 'SPX' }, NOW).status, 'none');
  assert.equal(selectHandover([mapping({ session_date: '2026-12-28' })], { channel: 'tiktok', depotId: 180540, carrierKey: 'GHN' }, NOW).status, 'none');
  assert.equal(selectHandover([mapping({ status: 'paused' })], { channel: 'tiktok', depotId: 180540, carrierKey: 'GHN' }, NOW).status, 'none');
  assert.equal(selectHandover([mapping()], { channel: 'tiktok', depotId: 225005, carrierKey: 'GHN' }, NOW).status, 'none');
  assert.equal(vnDateKey(new Date('2026-12-29T17:30:00Z')), '2026-12-30');
});

test('deriveDailyHandoverMappings: tu map ngay moi theo kho/HVC, trung lay moi nhat', () => {
  const derived = deriveDailyHandoverMappings([
    { id: 6993, label: '6993 - 29/12 - Amelie - Giaohangnhanh', depotName: 'Amelie', carrierName: 'Giaohangnhanh', createdDate: '2026-12-29 08:00:00' },
    { id: 6996, label: '6996 - 29/12 - Amelie - JT Express', depotName: 'Amelie', carrierName: 'JT Express', createdDate: '29/12/2026 08:05' },
    { id: 6997, label: '6997 - 29/12 - Amelie - JT Express', depotName: 'Amelie', carrierName: 'JT Express', createdDate: '29/12/2026 09:00' },
    { id: 6995, label: '6995 - 29/12 - Lunara - JT Express', depotName: 'Lunara', carrierName: 'JT Express' },
    { id: 6962, label: '6962 - 28/12 - Amelie - JT Express', depotName: 'Amelie', carrierName: 'JT Express' },
  ], 'tiktok', NOW);
  assert.equal(derived.dateKey, '2026-12-29');
  assert.deepEqual(derived.mappings.map((m) => [m.depot_id, m.carrier_key, m.handover_id]), [
    [180540, 'GHN', 6993],
    [180540, 'JT', 6997],
    [225005, 'JT', 6995],
  ]);
  assert.equal(derived.duplicates.length, 1);
  assert.deepEqual(derived.duplicates[0].candidateIds, [6997, 6996]);
  assert.ok(derived.mappings.every((m) => m.session_date === '2026-12-29' && m.valid_until.startsWith('2026-12-29T16:59:59')));
});

const line = (over = {}) => ({
  orderProductId: 270654, productId: 3090, productCode: 'SOMIN613-XL',
  name: 'SOMIN 613 - Xanh lá - L', quantity: 1, expectedReturn: 1,
  received: 0, price: 888000, missingDisposition: 'lost', ...over,
});

test('barcode: cong dung dong, thua khong cong, sai SP, khong nhan dien', () => {
  const lines = [line(), line({ orderProductId: 270655, productId: 3597, productCode: 'KAYLIE762-XM', name: 'KAYLIE 762', price: 999000 })];
  const inv = new Map([['OTHER-1', { product_id: 1, product_name: 'SP khac' }]]);
  let r = applyBarcodeScan(lines, ' somin613-xl ', inv);
  assert.equal(r.result, 'counted');
  assert.equal(r.lines[0].received, 1);
  r = applyBarcodeScan(r.lines, 'SOMIN613-XL', inv);
  assert.equal(r.result, 'over');
  assert.equal(r.lines[0].received, 1);
  assert.equal(applyBarcodeScan(lines, 'OTHER-1', inv).result, 'wrong_item');
  assert.equal(applyBarcodeScan(lines, 'NOPE-404', inv).result, 'unknown');
});

test('barcode: khac dau phan cach / bien the ma van dem dung dong PERNILLA 729', () => {
  const lines = [
    line({ orderProductId: 1, productId: 1981, productCode: '25AD12-VE438P-PK-M', name: 'VESPERA 438 - Hồng - M' }),
    line({ orderProductId: 2, productId: 3443, productCode: '26AD9-PE729P-PK-M', name: 'PERNILLA 729 - Hồng - M' }),
  ];
  // Sung quet/nhan bo dau gach: van la cung ma.
  let r = applyBarcodeScan(lines, '26AD9PE729PPKM');
  assert.equal(r.result, 'counted');
  assert.equal(r.lineIndex, 1);
  // Ma tren nhan la bien the khac product_code nhung danh muc ton kho
  // tro dung product_id cua dong trong don.
  const inv = new Map([['PE729-HONG-M', { product_id: 3443, product_name: 'PERNILLA 729 - Hồng - M' }]]);
  r = applyBarcodeScan(lines, 'PE729-HONG-M', inv);
  assert.equal(r.result, 'counted');
  assert.equal(r.lineIndex, 1);
  // SP khac that su van bi chan.
  const invOther = new Map([['XX-1', { product_id: 999, product_name: 'SP khac' }]]);
  assert.equal(applyBarcodeScan(lines, 'XX-1', invOther).result, 'wrong_item');
});

test('barcode: ma 13 so tren tem dem dung dong theo product_id', () => {
  const lines = [line({ productId: 3563, productCode: 'SKU-HIEN-TREN-DONG' })];
  const inv = new Map([['2000000033563', { product_id: 3563, product_name: 'SP trong don' }]]);
  const r = applyBarcodeScan(lines, '2000000033563', inv);
  assert.equal(r.result, 'counted');
  assert.equal(r.lines[0].received, 1);
});

test('barcode: 1 SKU nhieu chiec ban tung chiec den du ky vong', () => {
  let lines = [line({ quantity: 3, expectedReturn: 2 })];
  lines = applyBarcodeScan(lines, 'SOMIN613-XL').lines;
  lines = applyBarcodeScan(lines, 'SOMIN613-XL').lines;
  assert.equal(lines[0].received, 2);
  assert.equal(applyBarcodeScan(lines, 'SOMIN613-XL').result, 'over');
});

test('nhan tay: bam tung chiec, SL 2 bam 2 lan moi du', () => {
  // Tem mo, SL 2: bam lan 1 chi nhan 1, chua du de tu tick.
  let r = applyManualReceive([line({ quantity: 2, expectedReturn: 2, received: 0, manualReceived: 0 })], 0);
  assert.equal(r.result, 'counted');
  assert.equal(r.added, 1);
  assert.equal(r.lines[0].received, 1);
  assert.equal(r.lines[0].manualReceived, 1);
  // Bam lan 2 moi du 2.
  r = applyManualReceive(r.lines, 0);
  assert.equal(r.added, 1);
  assert.equal(r.lines[0].received, 2);
  assert.equal(r.lines[0].manualReceived, 2);
  // Da du ky vong thi khong cong them.
  r = applyManualReceive(r.lines, 0);
  assert.equal(r.result, 'over');
  assert.equal(r.lines[0].received, 2);
});

test('buildTickLines: du / thieu mat status2 / khach giu receipt / mat toan bo', () => {
  const full = buildTickLines([line({ received: 1 })]);
  assert.equal(full.ok, true);
  assert.deepEqual(
    full.lines.map(({ lost, receipt, status }) => ({ lost, receipt, status })),
    [{ lost: 0, receipt: 0, status: 0 }],
  );

  // Nhan SOMIN, mat KAYLIE (mau that muc 14.5).
  const partial = buildTickLines([
    line({ received: 1 }),
    line({ orderProductId: 270655, productId: 3597, received: 0, price: 999000 }),
  ]);
  assert.equal(partial.ok, true);
  assert.deepEqual(
    partial.lines.map(({ lost, receipt, status }) => ({ lost, receipt, status })),
    [{ lost: 0, receipt: 0, status: 0 }, { lost: 1, receipt: 0, status: 2 }],
  );

  const kept = buildTickLines([line({ quantity: 2, expectedReturn: 1, received: 1, missingDisposition: 'receipt' })]);
  assert.deepEqual(
    kept.lines.map(({ lost, receipt, status }) => ({ lost, receipt, status })),
    [{ lost: 0, receipt: 1, status: 0 }],
  );

  const lostAll = buildTickLines([line({ received: 0 })]);
  assert.equal(lostAll.lines[0].lost, 1);
  assert.equal(lostAll.lines[0].status, 2);
});

test('buildTickLines: chan du lieu sai', () => {
  assert.equal(buildTickLines([line({ received: 2 })]).ok, false);
  assert.equal(buildTickLines([line({ orderProductId: 0, received: 1 })]).ok, false);
  assert.equal(buildTickLines([]).ok, false);
});

test('summarizeCount: complete / partial / lost_all', () => {
  assert.equal(summarizeCount([line({ received: 1 })]).state, 'complete');
  assert.equal(summarizeCount([line({ received: 1 }), line({ received: 0 })]).state, 'partial');
  assert.equal(summarizeCount([line({ received: 0 })]).state, 'lost_all');
  const s = summarizeCount([line({ quantity: 2, expectedReturn: 1, received: 1, missingDisposition: 'receipt' })]);
  assert.equal(s.receipt, 1);
  assert.equal(s.lost, 0);
});

test('payload form khop mau da bat muc 14.5 (co bien ban va khong bien ban)', () => {
  const lines = buildTickLines([
    line({ received: 1 }),
    line({ orderProductId: 270655, productId: 3597, received: 0, price: 999000 }),
  ]).lines;
  const form = buildAddReturnForm({ appId: 8855, orderId: 889524048, handoverId: 6962, lines });
  assert.equal(form.get('appId'), '8855');
  assert.equal(form.get('id'), '889524048');
  assert.equal(form.get('handoverId'), '6962');
  assert.equal(form.get('products[0][orderProductId]'), '270654');
  assert.equal(form.get('products[0][lost]'), '0');
  assert.equal(form.get('products[0][status]'), '0');
  assert.equal(form.get('products[1][lost]'), '1');
  assert.equal(form.get('products[1][receipt]'), '0');
  assert.equal(form.get('products[1][price]'), '999000');
  assert.equal(form.get('products[1][status]'), '2');
  assert.equal(form.get('businessId'), '176023');

  const noHandover = buildAddReturnForm({ appId: 8855, orderId: 905178352, handoverId: null, lines });
  assert.equal(noHandover.get('handoverId'), '');
});

test('lookup + handovers form khop mau muc 14.3/14.6', () => {
  const lookup = buildLookupForm({ appId: 8855, suggestType: 'returnIdOrReturnTrackingNumber', keyword: '854177901979' });
  assert.equal(lookup.get('tab'), 'suggestorder');
  assert.equal(lookup.get('keyword'), '854177901979');
  const handovers = buildHandoversForm();
  assert.equal(handovers.get('types[0]'), '1');
  assert.equal(handovers.get('mode'), '16');
  assert.equal(handovers.get('act'), 'loadhandovers');
});

test('shouldAutoTick: du moi auto, partial/mat/ambiguous khong auto', async () => {
  const { shouldAutoTick } = await import('./returnWebLogic.js');
  assert.equal(shouldAutoTick([line({ received: 1 })]), true);
  assert.equal(shouldAutoTick([line({ received: 1 }), line({ received: 0 })]), false);
  assert.equal(shouldAutoTick([line({ received: 0 })]), false);
  assert.equal(shouldAutoTick([line({ received: 1 })], { handoverStatus: 'ambiguous' }), false);
  // Chua map tay bien ban hom nay: khong auto-tick khong bien ban.
  assert.equal(shouldAutoTick([line({ received: 1 })], { handoverStatus: 'none' }), false);
  assert.equal(shouldAutoTick([line({ received: 1 })], { returnRequestAmbiguous: true }), false);
  assert.equal(shouldAutoTick([line({ received: 1 })], { canProcess: false }), false);
});


test('don han che: khop alias ma tra/goc/san, het han/thu hoi khong khop, chan auto', async () => {
  const rows = [{
    status: 'active', input_code: '8541-739', normalized_code: '8541739',
    aliases: ['862748352878', '587296327993821014'], original_order_id: 889524048,
    reason: 'Nghi trao hang', expires_at: '2027-01-01T00:00:00Z',
  }];
  assert.equal(normalizeRestrictedCode(' 8541-739 '), '8541739');
  assert.equal(matchRestrictedOrder(rows, { scannedCode: '862748352878' })?.reason, 'Nghi trao hang');
  assert.equal(matchRestrictedOrder(rows, { originalOrderId: 889524048 })?.reason, 'Nghi trao hang');
  assert.equal(matchRestrictedOrder(rows, { ecomOrderId: '587296327993821014' })?.reason, 'Nghi trao hang');
  assert.equal(matchRestrictedOrder([{ ...rows[0], status: 'revoked' }], { scannedCode: '8541739' }), null);
  assert.equal(matchRestrictedOrder(rows, { scannedCode: '8541739' }, new Date('2027-01-02T00:00:00Z')), null);
  const { shouldAutoTick } = await import('./returnWebLogic.js');
  assert.equal(shouldAutoTick([line({ received: 1 })], { restricted: true }), false);
});

test('can flags: doc tu status.can moi, fallback field cu, mac dinh khoa', () => {
  const can = normalizeReturnCanFlags({
    can: {
      process: true, restrictedManage: false, restrictedOverride: true,
      sessionManage: true, handoverMappingManage: false, jobRetry: true,
      isOwner: true,
    },
    // Field cu trai nguoc phai thua can moi.
    canProcess: false, canManageSession: false,
  });
  assert.deepEqual(can, {
    process: true, restrictedManage: false, restrictedOverride: true,
    sessionManage: true, handoverMappingManage: false, jobRetry: true,
    isOwner: true,
  });
  const legacy = normalizeReturnCanFlags(
    { canProcess: true, canManageRestricted: true, canManageMapping: true },
    true,
  );
  assert.equal(legacy.process, true);
  assert.equal(legacy.restrictedManage, true);
  assert.equal(legacy.handoverMappingManage, true);
  assert.equal(legacy.jobRetry, true);
  assert.deepEqual(normalizeReturnCanFlags(null), {
    process: false, restrictedManage: false, restrictedOverride: false,
    sessionManage: false, handoverMappingManage: false, jobRetry: false,
    isOwner: false,
  });
});

test('loi phien actor: nhan dien 2 ma, text nhac lien ket lai phien cua minh', () => {
  assert.equal(isNhanhSessionErrorCode('nhanh_session_not_linked'), true);
  assert.equal(isNhanhSessionErrorCode('nhanh_session_expired'), true);
  assert.equal(isNhanhSessionErrorCode('restricted_order'), false);
  assert.equal(isNhanhSessionErrorCode(undefined), false);
  assert.match(nhanhSessionErrorText({ code: 'nhanh_session_not_linked' }), /chưa được liên kết/);
  assert.match(nhanhSessionErrorText({ code: 'nhanh_session_expired' }), /hết hạn hoặc bị Nhanh từ chối/);
});

test('phien tot de thu gon UI: linked + CSRF + chua het han', () => {
  const now = Date.parse('2026-12-29T00:00:00Z');
  assert.equal(isNhanhSessionUsable({ linked: true, csrfPresent: true }, now), true);
  assert.equal(isNhanhSessionUsable({ linked: false }, now), false);
  assert.equal(isNhanhSessionUsable({ linked: true, csrfPresent: false }, now), false);
  assert.equal(
    isNhanhSessionUsable({ linked: true, csrfPresent: true, cookieExpiresAt: '2026-12-28T00:00:00Z' }, now),
    false,
  );
  assert.equal(
    isNhanhSessionUsable({ linked: true, csrfPresent: true, cookieExpiresAt: '2027-01-05T00:00:00Z' }, now),
    true,
  );
  assert.equal(isNhanhSessionUsable(null, now), false);
});

test('owner sessions: chuan hoa metadata + nhan trang thai tung nguoi', () => {
  const rows = normalizeOwnerSessionRows([
    {
      userId: 'u1', name: 'An', email: 'an@example.com', linked: true,
      csrfPresent: true, lastCheckedAt: '2026-12-29T01:00:00Z',
    },
    { user_id: 'u2', displayName: 'Binh', userEmail: 'binh@example.com', status: 'linked', csrfPresent: false },
    { id: 'u3', email: 'cuong@example.com', linked: false },
    {
      userId: 'u4', email: 'dung@example.com', linked: true, csrfPresent: true,
      cookieExpiresAt: '2026-12-01T00:00:00Z',
    },
  ]);
  assert.equal(rows[0].name, 'An');
  assert.equal(rows[1].userId, 'u2');
  assert.equal(rows[1].linked, true);
  const now = Date.parse('2026-12-29T00:00:00Z');
  assert.equal(ownerSessionStatusLabel(rows[0], now), 'Đã liên kết');
  assert.equal(ownerSessionStatusLabel(rows[1], now), 'Đã liên kết · thiếu CSRF');
  assert.equal(ownerSessionStatusLabel(rows[2], now), 'Chưa liên kết');
  assert.equal(ownerSessionStatusLabel(rows[3], now), 'Đã hết hạn');
  assert.deepEqual(normalizeOwnerSessionRows(undefined), []);
});


test('popup chan tick chong: ngan gon, thoi gian Viet Nam, khong lap', () => {
  const text = formatAlreadyTickedMessage({
    error: 'Đơn đã được tick hoàn mã hoàn 913392196 trước đó. Tick chồng rất dễ gây lỗi.',
    priorTick: {
      returnOrderId: '913392196', handoverId: 6962,
      tickedAt: '2026-12-29T03:00:00Z', tickedBy: 'kho@example.com', status: 'ticked',
    },
    records: [{ id: '913392196', typeId: 16, typeName: 'Đơn hoàn một phần', statusName: 'Đã hoàn', totalQuantity: 1, handoverId: 6962, createdAt: '2026-12-29T03:00:00Z', createdBy: 'kho@example.com' }],
  });
  assert.equal(text, [
    'Đã tick hoàn trước đó.',
    'Mã hoàn 913392196, biên bản 6962, 29/12/2026 10:00:00, người tick kho@example.com.',
    'Lên Nhanh xóa cũ rồi thêm mới.',
  ].join('\n'));
});


test('returnOrderBlockReason: da hoan/da huy chan, dang hoan van tick', () => {
  assert.equal(returnOrderBlockReason(72).code, 'order_already_returned');
  assert.equal(returnOrderBlockReason(63).code, 'order_cancelled');
  assert.equal(returnOrderBlockReason(71), null);
  assert.equal(returnOrderBlockReason(74), null);
  assert.equal(returnOrderBlockReason(60), null);
});

test('Excel job tick hom nay: dong moi san pham, du ma/trang thai/nguoi tick', () => {
  const rows = buildTickJobExcelRows([{
    createdAt: '2026-12-29T04:00:00Z', verifiedAt: '2026-12-29T04:00:05Z',
    originalOrderId: 910237519, returnId: '4043679034630178684',
    ecomOrderId: '058876336059614352', scannedCode: '854179531514',
    channel: 'tiktok', depotId: 180540, carrierKey: 'JT', handoverId: 6996,
    nhanhReturnOrderId: 913800001, status: 'ticked',
    createdByEmail: 'kho@example.com',
    manifest: [
      { name: 'TIARE 709 - Hồng - M', productCode: '26AD9-TI709P-PK-M', quantity: 1, received: 1, lost: 0, receipt: 0, price: 500000 },
      { name: 'PERNILLA 729 - Hồng - M', productCode: '26AD9-PE729P-PK-M', quantity: 2, received: 1, lost: 0, receipt: 1, price: 600000 },
    ],
  }, {
    createdAt: '2026-12-29T05:00:00Z', originalOrderId: 904680981,
    channel: 'shopee', depotId: 225005, carrierKey: 'SPX', status: 'ticked',
    createdByEmail: 'kho2@example.com',
    manifest: [{ name: 'SP mất', productCode: 'X1', quantity: 1, received: 0, lost: 1, receipt: 0 }],
  }]);
  assert.equal(rows.length, 3);
  assert.equal(rows[0]['Thời gian tick'], '29/12/2026 11:00:05');
  assert.equal(rows[0]['Đơn sàn'], '058876336059614352');
  assert.equal(rows[0]['Kênh'], 'TikTok');
  assert.equal(rows[0]['Kho'], 'AMELIE');
  assert.equal(rows[0]['HVC gốc'], 'JT Express');
  assert.equal(rows[1]['SL khách giữ'], 1);
  assert.equal(rows[2]['Trạng thái'], 'Đơn tick mất hàng');
  assert.equal(rows[2]['Biên bản'], 'Không biên bản');
  assert.equal(rows[2]['Người tick'], 'kho2@example.com');
});

test('job tick hom nay: thu gon toi da 5 dong ke ca loi/unknown', () => {
  const jobs = Array.from({ length: 10 }, (_, i) => ({
    id: i + 1,
    status: i === 7 ? 'unknown' : i === 9 ? 'failed' : 'ticked',
  }));
  assert.deepEqual(
    selectVisibleTickJobs(jobs).map((job) => job.id),
    [1, 2, 3, 4, 5],
  );
  assert.equal(selectVisibleTickJobs(jobs, true).length, 10);
});

test('job tick hom nay: unknown cu tach rieng, khong tinh vao hom nay', () => {
  const jobs = [
    // 31/12/2026 00:30 gio VN = 30/12 17:30 UTC: job hom nay.
    { id: 1, status: 'ticked', createdAt: '2026-12-30T17:30:00Z' },
    // 30/12/2026 23:30 gio VN: unknown cu, tach rieng.
    { id: 2, status: 'unknown', createdAt: '2026-12-30T16:30:00Z' },
    { id: 3, status: 'failed', createdAt: '2026-12-29T03:00:00Z' },
    // Job cu da tick xong thi khong hien o ca hai danh sach.
    { id: 4, status: 'ticked', createdAt: '2026-12-29T03:00:00Z' },
    { id: 2, status: 'unknown', createdAt: '2026-12-30T16:30:00Z' },
  ];
  const { todayJobs, oldUnresolvedJobs } = splitTickJobsByDay(jobs, '2026-12-31');
  assert.deepEqual(todayJobs.map((job) => job.id), [1]);
  assert.deepEqual(oldUnresolvedJobs.map((job) => job.id), [2, 3]);
  // Ngay moi chua tick don nao: danh sach hom nay trong du con unknown cu.
  assert.equal(splitTickJobsByDay(jobs.slice(1), '2026-12-31').todayJobs.length, 0);
});


test('fallback unknown: barcode SP 0 lookup, suy kenh SPX, tran 6 tuan tu', () => {
  assert.equal(isLikelyProductBarcode('26AD9-PE729P-PK-M'), true);
  assert.equal(isLikelyProductBarcode('SPXVN06190082845B'), false);
  assert.equal(isLikelyProductBarcode('854179531514'), false);
  assert.deepEqual(planUnknownLookupFallback('26AD9-PE729P-PK-M'), []);
  assert.equal(inferReturnChannelFromCode('SPXVN06190082845B'), 'shopee');
  assert.equal(inferReturnChannelFromCode('854179531514'), null);
  const spxPlan = planUnknownLookupFallback('SPXVN06190082845B');
  assert.equal(spxPlan.length, 2);
  assert.ok(spxPlan.every((step) => step.channel === 'shopee'));
  assert.deepEqual(planUnknownLookupFallback('854179531514'), []);
  const unknownPlan = planUnknownLookupFallback('854179531514', {
    allowedChannels: ['lazada', 'tiktok', 'shopee'],
  });
  assert.equal(unknownPlan.length, 6);
  assert.deepEqual(unknownPlan.map((step) => step.channel),
    ['tiktok', 'shopee', 'lazada', 'tiktok', 'shopee', 'lazada']);
  const hinted = planUnknownLookupFallback('854179531514', { hintChannel: 'lazada' });
  assert.ok(hinted.every((step) => step.channel === 'lazada'));
});

test('nhieu yeu cau tra: gom, loc huy, khop productId/barcode, tach dong', () => {
  const lines = [
    line({ orderProductId: 1, productId: 10, productCode: 'AAA-1', name: 'A', quantity: 2 }),
    line({ orderProductId: 2, productId: 10, productCode: 'AAA-1', name: 'A', quantity: 1 }),
    line({ orderProductId: 3, productId: 20, productCode: 'BBB-2', name: 'B', quantity: 1 }),
  ];
  const result = aggregateReturnExpectations([
    { return_id: 'R1', nhanh_status_id: 2, products: [{ productId: 10, quantity: 2 }] },
    { return_id: 'R2', nhanh_status_id: 2, products: [{ sku: 'AAA-1', quantity: 1 }] },
    { return_id: 'R3', nhanh_status_id: 3, nhanh_status_name: 'Đã hủy yêu cầu', products: [{ productId: 20, quantity: 1 }] },
    { return_id: 'R1', nhanh_status_id: 2, products: [{ productId: 10, quantity: 2 }] },
  ], lines);
  assert.equal(result.requestCount, 2);
  assert.equal(result.cancelledRows.length, 1);
  assert.deepEqual(result.expectations.map((e) => e.expectedReturn), [2, 1, 0]);
  assert.equal(result.ambiguous, false);
});

test('nhieu yeu cau tra: chi khop ten / khong khop thi mo, khong auto', () => {
  const lines = [line({ productId: 10, productCode: 'AAA-1', name: 'Váy A', quantity: 1 })];
  const byName = aggregateReturnExpectations([
    { return_id: 'R1', products: [{ name: 'Váy A', quantity: 1 }] },
  ], lines);
  assert.equal(byName.expectations[0].expectedReturn, 1);
  assert.equal(byName.expectations[0].match, 'name');
  assert.equal(byName.ambiguous, true);
  const unmatched = aggregateReturnExpectations([
    { return_id: 'R2', products: [{ sku: 'ZZZ-9', name: 'Khác', quantity: 1 }] },
  ], lines);
  assert.equal(unmatched.expectations[0].expectedReturn, 0);
  assert.equal(unmatched.ambiguous, true);
  const allCancelled = aggregateReturnExpectations([
    { return_id: 'R3', nhanh_status_name: 'Đã hủy yêu cầu', products: [{ productId: 3090, quantity: 1 }] },
  ], [line()]);
  assert.equal(allCancelled.requestCount, 0);
  assert.equal(allCancelled.ambiguous, true);
});

test('hoan tac nhan cuoi + pill ap dung toan bo thieu', () => {
  const lines = [
    line({ quantity: 2, expectedReturn: 2, received: 2, manualReceived: 1 }),
    line({ quantity: 1, expectedReturn: 1, received: 0 }),
  ];
  const undone = undoLastReceive(lines, [
    { lineIndex: 0, kind: 'barcode' }, { lineIndex: 0, kind: 'manual' },
  ]);
  assert.equal(undone.result, 'undone');
  assert.equal(undone.lines[0].received, 1);
  assert.equal(undone.lines[0].manualReceived, 0);
  assert.equal(undone.history.length, 1);
  assert.equal(undoLastReceive(lines, []).result, 'empty');
  const allReceipt = applyMissingDisposition(undone.lines, 'receipt');
  assert.equal(allReceipt[0].missingDisposition, 'receipt');
  assert.equal(allReceipt[1].missingDisposition, 'receipt');
});

test('quet lai ma don dang mo bo qua, ma khac la don tiep theo', () => {
  const current = {
    scannedCode: '854179531514',
    order: { id: 910237519, ecom_order_id: '058876336059614352', carrier_code: '854100000000' },
    returnRow: { return_id: 'R1', return_tracking_number: '854179531514' },
    returnRows: [{ return_id: 'R2', return_tracking_number: 'SPXVN123' }],
  };
  assert.equal(isSameOpenOrderCode('854179531514', current), true);
  assert.equal(isSameOpenOrderCode('910237519', current), true);
  assert.equal(isSameOpenOrderCode('SPXVN123', current), true);
  assert.equal(isSameOpenOrderCode('854100000001', current), false);
});

test('pipeline: chi don du/khong han che/PC ready, mobile PC ngu khong pipeline', () => {
  const complete = {
    lookupVerified: true, restricted: null,
    lines: [line({ received: 1 })],
  };
  assert.equal(canPipelineNextOrder({ current: complete, deviceReady: true }).allowed, true);
  assert.equal(canPipelineNextOrder({ current: complete, deviceReady: false, compact: true }).reason,
    'mobile_pc_sleeping');
  assert.equal(canPipelineNextOrder({ current: { ...complete, restricted: { reason: 'x' } }, deviceReady: true }).allowed, false);
  assert.equal(canPipelineNextOrder({ current: complete, deviceReady: true, tickInFlight: true }).allowed, false);
  assert.equal(canPipelineNextOrder({ current: complete, deviceReady: true, errorLocked: true }).allowed, false);
  assert.equal(canPipelineNextOrder({
    current: { ...complete, lines: [line({ received: 0 })] }, deviceReady: true,
  }).allowed, false);
});

test('khay loi ghim dedupe + xac nhan tick ngan Enter + nhan SL', () => {
  let tray = upsertTickErrorTray([], { originalOrderId: 1, status: 'unknown', message: 'a' });
  tray = upsertTickErrorTray(tray, { originalOrderId: 1, status: 'failed', message: 'b' });
  tray = upsertTickErrorTray(tray, { originalOrderId: 2, status: 'blocked', message: 'c' });
  assert.equal(tray.length, 2);
  assert.equal(tray[1].message, 'b');
  assert.equal(removeTickErrorTrayEntry(tray, 1).length, 1);
  const confirm = buildShortTickConfirm({
    summary: { received: 1, expected: 2, lost: 1, receipt: 0 },
    handoverLabel: 'Biên bản 6996',
  });
  assert.match(confirm, /Nhận 1\/2 · mất 1 · khách giữ 0/);
  assert.match(confirm, /Enter để Tick/);
  const rows = buildTickJobExcelRows([{
    status: 'ticked', manifest: [{ quantity: 2, received: 1 }],
  }]);
  assert.equal(rows[0]['SL Xuất'], 2);
  assert.equal('SL xuất' in rows[0], false);
});


test('tick bo sung: baseline, delta, tong luy ke, Sheet chi phan moi', () => {
  const applied = applyAmendmentBaseline([
    line({ quantity: 3, expectedReturn: 3, received: 0 }),
  ], [{ orderProductId: 270654, productId: 3090, received: 1, lost: 2, receipt: 0 }]);
  assert.equal(applied.remaining, 2);
  assert.equal(applied.lines[0].priorReceived, 1);
  assert.equal(applied.lines[0].expectedReturn, 2);
  const counted = [{ ...applied.lines[0], received: 1, missingDisposition: 'lost' }];
  assert.deepEqual(summarizeCount(counted), { state: 'partial', expected: 2, received: 1, lost: 1, receipt: 0 });
  const built = buildTickLines(counted);
  assert.equal(built.ok, true);
  assert.equal(built.lines[0].received, 2);
  assert.equal(built.lines[0].lost, 1);
  assert.equal(built.lines[0].receipt, 0);
  assert.equal(buildAmendmentSheetText(910237519, counted), '910237519 - SOMIN 613 - Xanh lá - L - 1');
  const complete = [{ ...applied.lines[0], received: 2 }];
  assert.equal(shouldAutoTick(complete, { handoverStatus: 'none', amendment: true }), true);
  assert.equal(shouldAutoTick(complete, { handoverStatus: 'none' }), false);
  assert.equal(canPipelineNextOrder({
    current: { lookupVerified: true, amendment: {}, lines: complete }, deviceReady: true,
  }).reason, 'amendment_no_pipeline');
});

test('tick mat hang loat: parse ID, dong mat toan bo, phan loai ket qua', () => {
  const parsed = parseBulkLostIds('ABC123\n5880001\nABC123\n');
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.rows[2].duplicate, true);
  const built = buildBulkLostTickLines([
    { orderProductId: 11, productId: 101, quantity: 2, price: 100 },
    { orderProductId: 12, productId: 102, quantity: 1, price: 200 },
  ]);
  assert.equal(built.ok, true);
  assert.equal(built.totalQuantity, 3);
  assert.deepEqual(built.lines.map((l) => [l.received, l.missingDisposition]), [[0, 'lost'], [0, 'lost']]);
  assert.equal(buildBulkLostTickLines([{ productId: 1, quantity: 1 }]).ok, false);
  assert.equal(bulkLostResultState({ ok: true, code: 'lost_ticked' }), 'ticked');
  assert.equal(bulkLostResultState({ code: 'tick_unknown' }), 'unknown');
  assert.equal(bulkLostResultState({ code: 'restricted_order' }), 'blocked');
  assert.equal(bulkLostResultState({ code: 'extension_job_failed' }), 'failed');
  assert.deepEqual(bulkLostChannelCandidates('260815CCTVPJH3'), ['shopee']);
  assert.deepEqual(bulkLostChannelCandidates('588076336059614352'), ['tiktok']);
  assert.deepEqual(bulkLostChannelCandidates('ABC123'), ['shopee', 'tiktok']);
});

test('yeu cau tra ten set Ame369 sku size S khop SYLVIE 369 Beige S, auto tick', () => {
  const lines = [line({ productId: 1736, productCode: '25ATS9-SY369P-BE-S', name: 'SYLVIE 369 - Beige - S', quantity: 1 })];
  const result = aggregateReturnExpectations([
    { return_id: '4043670599369459061', products: [{ sku: 'S', name: 'AMELIE - Set áo + váy tơ ánh sang trọng - Sylvie set Ame369', quantity: 1 }] },
  ], lines);
  assert.equal(result.expectations[0].expectedReturn, 1);
  assert.equal(result.expectations[0].match, 'set-name');
  assert.equal(result.ambiguous, false);
  assert.deepEqual(result.warnings, []);
  // Hai mau cung size S: khong doan mau, van mo.
  const twoColors = aggregateReturnExpectations([
    { return_id: 'R9', products: [{ sku: 'S', name: 'Sylvie set Ame369', quantity: 1 }] },
  ], [
    line({ productId: 1736, productCode: '25ATS9-SY369P-BE-S', name: 'SYLVIE 369 - Beige - S', quantity: 1 }),
    line({ productId: 1737, productCode: '25ATS9-SY369P-WH-S', name: 'SYLVIE 369 - White - S', quantity: 1 }),
  ]);
  assert.equal(twoColors.ambiguous, true);
});

test('yeu cau tra Ellis Dress khong ma mau khop ELLIS 189 khi duy nhat 1 dong/1 yeu cau', () => {
  const lines = [line({
    productId: 1890,
    productCode: '25AD1-EL189P-WH-S',
    name: 'ELLIS 189 - Trắng - S',
    quantity: 1,
  })];
  const request = (over = {}) => ({
    return_id: 'R-ELLIS',
    products: [{
      sku: 'S',
      name: 'Váy Amelie - Ellis Dress tơ ống tay dài bồng bềnh',
      quantity: 1,
      ...over,
    }],
  });

  const result = aggregateReturnExpectations([request()], lines);
  assert.equal(result.expectations[0].expectedReturn, 1);
  assert.equal(result.expectations[0].match, 'single-line-name');
  assert.equal(result.ambiguous, false);
  assert.deepEqual(result.warnings, []);

  // Mo ho/lech dieu kien thi van chan auto-tick.
  const twoLines = aggregateReturnExpectations([request()], [
    ...lines,
    line({ productId: 1891, productCode: '25AD1-EL189P-BK-S', name: 'ELLIS 189 - Đen - S', quantity: 1 }),
  ]);
  assert.equal(twoLines.ambiguous, true);
  assert.deepEqual(twoLines.expectations.map((e) => e.expectedReturn), [0, 0]);

  const twoRequests = aggregateReturnExpectations([
    request(),
    { ...request(), return_id: 'R-ELLIS-2' },
  ], lines);
  assert.equal(twoRequests.ambiguous, true);

  for (const bad of [
    request({ sku: 'M' }),
    request({ quantity: 2 }),
    request({ name: 'Váy Amelie - Sylvie Dress tơ ống tay dài bồng bềnh' }),
    request({ productId: 9999 }),
    request({ sku: 'EL189P-WH-M' }),
  ]) {
    const blocked = aggregateReturnExpectations([bad], lines);
    assert.equal(blocked.expectations[0].expectedReturn, 0);
    assert.equal(blocked.ambiguous, true);
  }
});

test('inspect xong giu key DOM va anh provisional, khong remount gay nhay', () => {
  const provisional = [
    { orderProductId: null, productId: 1736, productCode: 'SY369-BE-S', image: 'https://cdn.example/local.jpg' },
    { orderProductId: null, productId: 1736, productCode: 'SY369-BE-S', image: 'https://cdn.example/local.jpg' },
  ];
  const verified = [
    { orderProductId: 991001, productId: 1736, productCode: 'SY369-BE-S', image: 'https://nhanh.example/verified.jpg' },
    { orderProductId: 991002, productId: 1736, productCode: 'SY369-BE-S', image: 'https://nhanh.example/verified.jpg' },
  ];

  assert.deepEqual(
    provisional.map((line, i) => stableReturnLineKey(provisional, line, i)),
    verified.map((line, i) => stableReturnLineKey(verified, line, i)),
  );
  assert.equal(
    stableReturnLineImage(verified[0].image, provisional[0].image),
    provisional[0].image,
  );
  assert.equal(stableReturnLineImage(verified[0].image, ''), verified[0].image);
});

test('trang thai hoan tien tren popup lay tu yeu cau tra Nhanh/san', () => {
  assert.deepEqual(summarizeRefundStatus([]), {
    label: 'Chưa rõ', tone: 'slate', requestCount: 0, statuses: [],
  });
  assert.equal(summarizeRefundStatus([
    { return_id: 'R1', nhanh_status_id: 1, nhanh_status_name: 'Đã hoàn tiền' },
  ]).label, 'Đã hoàn tiền');
  assert.equal(summarizeRefundStatus([
    { return_id: 'R1', nhanh_status_id: 5 },
    { return_id: 'R1', nhanh_status_id: 5 },
    { return_id: 'R2', nhanh_status_id: 2 },
    { return_id: 'R3', nhanh_status_id: 3 },
  ]).label, 'Đang hoàn tiền · Đang xử lý');
  assert.equal(summarizeRefundStatus([
    { return_id: 'R1', nhanh_status_id: 1 },
    { return_id: 'R2', nhanh_status_id: 1 },
  ]).label, 'Đã hoàn tiền ×2');
  assert.equal(summarizeRefundStatus([
    { return_id: 'R1', ecom_status_name: 'Refund approved' },
  ]).label, 'Refund approved');
  assert.equal(summarizeRefundStatus([
    { return_id: 'R1', nhanh_status_id: 3 },
  ]).label, 'Đã hủy yêu cầu');
});
