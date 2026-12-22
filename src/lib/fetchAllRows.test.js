import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchAllRows } from './fetchAllRows.js';

// Mock client kiểu Supabase: from().select(cols, {count}).order()...range()
// Mỗi lần range() lấy 1 response trong hàng đợi script; ghi lại thứ tự
// gọi để kiểm chứng .order luôn đứng trước .range và count exact được xin.
function mockClient(script) {
  const calls = [];
  const queue = [...script];
  const client = {
    from(table) {
      calls.push(['from', table]);
      const builder = {
        select(columns, opts) {
          calls.push(['select', columns, opts]);
          return builder;
        },
        order(column, opts) {
          calls.push(['order', column, opts]);
          return builder;
        },
        in(column, values) {
          calls.push(['in', column, values]);
          return builder;
        },
        not(column, op, value) {
          calls.push(['not', column, op, value]);
          return builder;
        },
        neq(column, value) {
          calls.push(['neq', column, value]);
          return builder;
        },
        range(from, to) {
          calls.push(['range', from, to]);
          const next = queue.shift();
          if (!next) return Promise.resolve({ data: [], error: null, count: 0 });
          return Promise.resolve(next);
        },
      };
      return builder;
    },
  };
  return { client, calls, remaining: () => queue.length };
}

const page = (ids, count) => ({ data: ids.map((id) => ({ id })), error: null, count });

test('thiếu orderBy thì throw ngay, không truy vấn', async () => {
  const { client, calls } = mockClient([]);
  await assert.rejects(() => fetchAllRows(client, 'partial_return_orders', 'id'), TypeError);
  await assert.rejects(
    () => fetchAllRows(client, 'partial_return_orders', 'id', { orderBy: [] }),
    TypeError,
  );
  assert.equal(calls.length, 0);
});

test('khóa duy nhất không nằm trong cột select thì throw ngay', async () => {
  const { client, calls } = mockClient([]);
  await assert.rejects(
    () => fetchAllRows(client, 'partial_return_orders', 'original_order_id', { orderBy: ['id'] }),
    TypeError,
  );
  assert.equal(calls.length, 0);
});

test('nhiều trang: order trước range, xin count exact, đủ dòng duy nhất', async () => {
  const { client, calls } = mockClient([page([1, 2], 5), page([3, 4], 5), page([5], 5)]);
  const rows = await fetchAllRows(client, 'partial_return_orders', 'id, original_order_id', {
    orderBy: ['id'],
    pageSize: 2,
  });
  assert.deepEqual(rows.map((r) => r.id), [1, 2, 3, 4, 5]);
  // Mỗi trang: select(count exact) -> order(id) -> range, đúng thứ tự.
  const seq = calls.filter(([name]) => name !== 'from').map(([name]) => name);
  assert.deepEqual(seq, [
    'select', 'order', 'range',
    'select', 'order', 'range',
    'select', 'order', 'range',
  ]);
  for (const [name, , opts] of calls) {
    if (name === 'select') assert.deepEqual(opts, { count: 'exact' });
    if (name === 'order') assert.deepEqual(opts, { ascending: true });
  }
  assert.deepEqual(
    calls.filter(([name]) => name === 'range').map(([, from, to]) => [from, to]),
    [[0, 1], [2, 3], [4, 5]],
  );
});

test('bảng rỗng trả []', async () => {
  const { client } = mockClient([{ data: [], error: null, count: 0 }]);
  const rows = await fetchAllRows(client, 'order_carrier_checks', '*', { orderBy: ['order_id'] });
  assert.deepEqual(rows, []);
});

test('trang trùng/thiếu dòng: thử lại và thành công ở lượt 2', async () => {
  const { client } = mockClient([
    // Lượt 1: trùng id 2, sót id 3 (lỗi phân trang không sắp xếp cũ).
    page([1, 2], 4), page([2, 4], 4),
    // Lượt 2: đủ.
    page([1, 2], 4), page([3, 4], 4),
  ]);
  const rows = await fetchAllRows(client, 'return_receipt_checks', '*', {
    orderBy: ['return_id'],
    uniqueKey: 'id',
    pageSize: 2,
  });
  assert.deepEqual(rows.map((r) => r.id), [1, 2, 3, 4]);
});

test('thiếu dòng cả 2 lượt thì throw kèm số nhận/đủ, không trả số sai', async () => {
  const { client, remaining } = mockClient([
    page([1, 2], 4), page([2, 4], 4),
    page([1, 2], 4), page([2, 4], 4),
  ]);
  await assert.rejects(
    () => fetchAllRows(client, 'partial_return_orders', 'id', { orderBy: ['id'], pageSize: 2 }),
    /Không nạp đủ bảng partial_return_orders: nhận 3\/4 dòng duy nhất sau 2 lần thử/,
  );
  assert.equal(remaining(), 0);
});

test('tổng số dòng đổi giữa chừng (ghi song song) thì thử lại', async () => {
  const { client } = mockClient([
    page([1, 2], 4), page([3, 4], 5),
    page([1, 2], 5), page([3, 4], 5), page([5], 5),
  ]);
  const rows = await fetchAllRows(client, 'partial_return_orders', 'id', {
    orderBy: ['id'],
    pageSize: 2,
  });
  assert.deepEqual(rows.map((r) => r.id), [1, 2, 3, 4, 5]);
});

test('trang ngắn hơn count exact (sót dòng cuối) thì throw sau khi thử lại', async () => {
  const { client } = mockClient([
    page([1, 2], 5), page([3], 5), page([], 5),
    page([1, 2], 5), page([3], 5), page([], 5),
  ]);
  await assert.rejects(
    () => fetchAllRows(client, 'partial_return_orders', 'id', { orderBy: ['id'], pageSize: 2 }),
    /nhận 3\/5/,
  );
});

test('không có count exact thì không tin số liệu, throw sau khi thử lại', async () => {
  const noCount = { data: [{ id: 1 }], error: null, count: null };
  const { client } = mockClient([noCount, noCount]);
  await assert.rejects(
    () => fetchAllRows(client, 'partial_return_orders', 'id', { orderBy: ['id'] }),
    /không nhận được count exact/,
  );
});

test('lỗi truy vấn throw ngay, không thử lại', async () => {
  const boom = new Error('relation does not exist');
  const { client, remaining } = mockClient([
    { data: null, error: boom, count: null },
    page([1], 1),
  ]);
  await assert.rejects(
    () => fetchAllRows(client, 'order_carrier_checks', '*', { orderBy: ['order_id'] }),
    (err) => err === boom,
  );
  assert.equal(remaining(), 1);
});

test('orderBy thời gian + id: khóa duy nhất mặc định là cột cuối', async () => {
  const rowsIn = [
    { created_at: '2026-12-22T01:00:00Z', id: 'a' },
    { created_at: '2026-12-22T01:00:00Z', id: 'b' },
    { created_at: '2026-12-22T02:00:00Z', id: 'c' },
  ];
  const { client, calls } = mockClient([
    { data: rowsIn.slice(0, 2), error: null, count: 3 },
    { data: rowsIn.slice(2), error: null, count: 3 },
  ]);
  const rows = await fetchAllRows(client, 'partial_return_orders', 'created_at, id', {
    orderBy: ['created_at', 'id'],
    pageSize: 2,
  });
  assert.deepEqual(rows.map((r) => r.id), ['a', 'b', 'c']);
  assert.deepEqual(
    calls.filter(([name]) => name === 'order').map(([, column]) => column),
    ['created_at', 'id', 'created_at', 'id'],
  );
});

test('dòng thiếu khóa duy nhất bị coi là nạp lỗi, throw sau khi thử lại', async () => {
  const bad = { data: [{ id: 1 }, { original_order_id: 'x' }], error: null, count: 2 };
  const { client } = mockClient([bad, bad]);
  await assert.rejects(
    () => fetchAllRows(client, 'partial_return_orders', 'id, original_order_id', { orderBy: ['id'] }),
    /thiếu khóa "id"/,
  );
});

test('applyFilters: lọc áp ở mọi trang, sau select trước order/range (đơn 71/74)', async () => {
  const { client, calls } = mockClient([page([3, 2], 3), page([1], 3)]);
  const rows = await fetchAllRows(
    client,
    'orders',
    'id,carrier_code,status,updated_at',
    {
      orderBy: [
        { column: 'updated_at', ascending: false },
        { column: 'id', ascending: false },
      ],
      applyFilters: (q) => q
        .in('status', [71, 74])
        .not('carrier_code', 'is', null)
        .neq('carrier_code', ''),
      pageSize: 2,
    },
  );
  assert.deepEqual(rows.map((r) => r.id), [3, 2, 1]);
  const seq = calls.filter(([name]) => name !== 'from').map(([name]) => name);
  assert.deepEqual(seq, [
    'select', 'in', 'not', 'neq', 'order', 'order', 'range',
    'select', 'in', 'not', 'neq', 'order', 'order', 'range',
  ]);
  assert.deepEqual(
    calls.filter(([name]) => name === 'order').map(([, column, opts]) => [column, opts]),
    [
      ['updated_at', { ascending: false }], ['id', { ascending: false }],
      ['updated_at', { ascending: false }], ['id', { ascending: false }],
    ],
  );
  for (const [name, , opts] of calls) {
    if (name === 'select') assert.deepEqual(opts, { count: 'exact' });
  }
});

test('applyFilters có lọc vẫn khử trùng/kiểm count: thiếu dòng thì throw, không trả số sai', async () => {
  const { client } = mockClient([
    page([3, 2], 3), page([2], 3),
    page([3, 2], 3), page([2], 3),
  ]);
  await assert.rejects(
    () => fetchAllRows(client, 'orders', 'id,status,updated_at', {
      orderBy: [{ column: 'updated_at', ascending: false }, { column: 'id', ascending: false }],
      applyFilters: (q) => q.in('status', [71, 74]),
      pageSize: 2,
    }),
    /Không nạp đủ bảng orders: nhận 2\/3 dòng duy nhất sau 2 lần thử/,
  );
});

test('applyFilters không phải hàm thì throw ngay, không truy vấn', async () => {
  const { client, calls } = mockClient([]);
  await assert.rejects(
    () => fetchAllRows(client, 'orders', 'id', { orderBy: ['id'], applyFilters: 'status=71' }),
    TypeError,
  );
  assert.equal(calls.length, 0);
});
