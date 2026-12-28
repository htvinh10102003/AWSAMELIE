import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { getUserRole, isAdminRole } from '../lib/roles';
import { isOwnerUser } from '../lib/permissions';
import { complaintDeleteConfirmText, deleteComplaintWithDriveVideos } from '../lib/complaintDelete';
import ComplaintDriveLinks from '../components/ComplaintDriveLinks';
import { appAlert, appConfirm } from '../components/AppDialog';
import {
  RETURN_SELECT,
  complaintProducts,
  enrichComplaintsWithReturns,
  escapePostgrestLike,
  formatVnd,
  normalizeReturnCode,
  returnStatusLabel,
  returnTypeLabel,
} from '../lib/complaintReturns';
import {
  AlertTriangle,
  BarChart3,
  CalendarDays,
  CheckCircle2,
  Clock3,
  Edit3,
  FileWarning,
  Link2,
  Loader2,
  Package,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  WalletCards,
  X,
  XCircle,
} from 'lucide-react';

const COMPLAINT_STATUSES = ['Chưa khiếu nại', 'Đang khiếu nại', 'Đã hoàn tiền', 'Khiếu nại thất bại'];

function vnDateInput(offsetDays = 0) {
  const date = new Date(Date.now() + 7 * 60 * 60 * 1000 + offsetDays * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(new Date(value).getTime() + 7 * 60 * 60 * 1000);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

function chunk(values, size) {
  const result = [];
  for (let i = 0; i < values.length; i += size) result.push(values.slice(i, i + size));
  return result;
}

async function fetchReturnsForComplaints(complaints) {
  const codes = [...new Set((complaints || []).map((item) => normalizeReturnCode(item.hvc_code)).filter(Boolean))];
  if (!codes.length) return [];
  const rows = [];
  for (const group of chunk(codes, 80)) {
    const [byTracking, byReturnId] = await Promise.all([
      supabase.from('ecom_return_orders').select(RETURN_SELECT).in('return_tracking_number', group),
      supabase.from('ecom_return_orders').select(RETURN_SELECT).in('return_id', group),
    ]);
    if (byTracking.error) throw byTracking.error;
    if (byReturnId.error) throw byReturnId.error;
    rows.push(...(byTracking.data || []), ...(byReturnId.data || []));
  }

  const found = new Set();
  rows.forEach((row) => {
    [row.return_tracking_number, row.return_id].forEach((code) => {
      const normalized = normalizeReturnCode(code);
      if (normalized) found.add(normalized);
    });
  });
  const missing = codes.filter((code) => !found.has(code));
  // Mã cũ có thể khác hoa/thường trong DB; tra exact không phân biệt hoa thường cho phần còn thiếu.
  for (const group of chunk(missing, 30)) {
    if (!group.length) continue;
    const conditions = group.flatMap((code) => {
      const q = escapePostgrestLike(code);
      return [`return_tracking_number.ilike.${q}`, `return_id.ilike.${q}`];
    }).join(',');
    const { data, error } = await supabase
      .from('ecom_return_orders')
      .select(RETURN_SELECT)
      .or(conditions)
      .limit(200);
    if (error) throw error;
    rows.push(...(data || []));
  }
  return rows;
}

function statusTone(status) {
  if (status === 'Đã hoàn tiền') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (status === 'Khiếu nại thất bại') return 'bg-rose-50 text-rose-700 border-rose-200';
  if (status === 'Đang khiếu nại') return 'bg-amber-50 text-amber-800 border-amber-200';
  return 'bg-slate-100 text-slate-700 border-slate-200';
}

function StatusBadge({ status }) {
  const Icon = status === 'Đã hoàn tiền' ? CheckCircle2 : status === 'Khiếu nại thất bại' ? XCircle : status === 'Đang khiếu nại' ? Clock3 : FileWarning;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold whitespace-nowrap ${statusTone(status)}`}>
      <Icon size={14} /> {status || 'Chưa khiếu nại'}
    </span>
  );
}

function ReturnLinkBadge({ item }) {
  if (item.returnLinkState === 'linked') {
    return <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[11px] font-bold text-emerald-700"><Link2 size={12} /> Đã liên kết hoàn tiền</span>;
  }
  if (item.returnLinkState === 'duplicate') {
    return <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[11px] font-bold text-amber-800"><AlertTriangle size={12} /> Trùng {item.returnMatches?.length || 0} yêu cầu hoàn</span>;
  }
  return <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 border border-slate-200 px-2 py-0.5 text-[11px] font-bold text-slate-600"><AlertTriangle size={12} /> Chưa thấy trong dữ liệu hoàn</span>;
}

function ProductList({ item, compact = false }) {
  const products = complaintProducts(item);
  if (!products.length) return <span className="text-xs font-medium text-slate-400">Chưa có chi tiết sản phẩm</span>;
  return (
    <div className="space-y-2">
      {products.slice(0, compact ? 3 : 5).map((product) => (
        <div key={product.key} className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2">
          <div className="min-w-0">
            <div className="text-[13px] font-bold leading-snug text-slate-800 line-clamp-2">{product.name}</div>
            {product.sku && <div className="mt-0.5 font-mono text-[11px] text-slate-500 break-all">{product.sku}</div>}
          </div>
          <div className="shrink-0 text-right">
            <span className="rounded-md bg-white border border-slate-200 px-1.5 py-0.5 text-xs font-black text-slate-700">×{product.quantity}</span>
            {product.price !== null && <div className="mt-1 text-[11px] font-medium text-slate-500">{formatVnd(product.price)}</div>}
          </div>
        </div>
      ))}
      {products.length > (compact ? 3 : 5) && <div className="text-xs font-bold text-slate-500">+{products.length - (compact ? 3 : 5)} sản phẩm khác</div>}
      {!item.products?.length && item.returnOrder && <div className="text-[11px] font-medium text-slate-400">Sản phẩm lấy từ đơn trả hàng hoàn tiền</div>}
    </div>
  );
}

function ReturnSummary({ item }) {
  if (item.returnLinkState === 'duplicate') {
    return (
      <div className="space-y-2">
        <ReturnLinkBadge item={item} />
        {(item.returnMatches || []).slice(0, 3).map((row) => (
          <div key={row.return_id} className="rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs">
            <div className="flex justify-between gap-2"><strong className="text-slate-800">{row.platform_name || 'Chưa rõ sàn'}</strong><strong>{formatVnd(row.amount)}</strong></div>
            <div className="mt-0.5 text-slate-600">Đơn gốc {row.original_ecom_order_id || '—'} · {returnStatusLabel(row)}</div>
          </div>
        ))}
      </div>
    );
  }
  if (!item.returnOrder) {
    return (
      <div className="space-y-2">
        <ReturnLinkBadge item={item} />
        <p className="text-xs leading-relaxed text-slate-500">Mã trả chưa khớp dữ liệu hoàn tiền. Có thể dữ liệu chưa đồng bộ hoặc mã nhập sai.</p>
      </div>
    );
  }
  const row = item.returnOrder;
  return (
    <div className="space-y-2">
      <ReturnLinkBadge item={item} />
      <div>
        <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Tiền hoàn</div>
        <div className="text-lg font-black leading-tight text-slate-950">{formatVnd(row.amount)}</div>
      </div>
      <div className="text-xs leading-relaxed text-slate-600">
        <strong className="text-slate-800">{row.platform_name || 'Chưa rõ sàn'}</strong>
        {returnTypeLabel(row) ? ` · ${returnTypeLabel(row)}` : ''}
        <span className="block">Đơn gốc: <span className="font-mono font-bold text-slate-700 break-all">{row.original_ecom_order_id || '—'}</span></span>
        <span className="block">Trạng thái hoàn: <strong className="text-amber-800">{returnStatusLabel(row)}</strong>{row.ecom_status_name ? ` · Sàn: ${row.ecom_status_name}` : ''}</span>
        {row.reason_name && <span className="block">Lý do: {row.reason_name}</span>}
      </div>
    </div>
  );
}

export default function TongHopKhieuNai() {
  const [startDate, setStartDate] = useState(() => vnDateInput(-30));
  const [endDate, setEndDate] = useState(() => vnDateInput(0));
  const [complaints, setComplaints] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [linkFilter, setLinkFilter] = useState('all');
  const [platformFilter, setPlatformFilter] = useState('all');
  const [sortBy, setSortBy] = useState('newest');
  const [statusModal, setStatusModal] = useState({ isOpen: false, item: null });
  const [updatingStatus, setUpdatingStatus] = useState('');
  const [deletingId, setDeletingId] = useState(null);

  const fetchComplaints = useCallback(async () => {
    setIsLoading(true);
    setLoadError('');
    try {
      let query = supabase.from('order_complaints').select('*');
      if (startDate) query = query.gte('created_at', `${startDate}T00:00:00+07:00`);
      if (endDate) query = query.lte('created_at', `${endDate}T23:59:59.999+07:00`);
      const { data, error } = await query.order('created_at', { ascending: false }).limit(500);
      if (error) throw error;
      const rows = data || [];
      try {
        const returnRows = await fetchReturnsForComplaints(rows);
        setComplaints(enrichComplaintsWithReturns(rows, returnRows));
      } catch (returnError) {
        // Vẫn hiện khiếu nại/Drive nếu bảng hoàn tiền tạm lỗi, nhưng báo rõ phần liên kết chưa tải được.
        setComplaints(enrichComplaintsWithReturns(rows, []));
        setLoadError(`Đã tải khiếu nại nhưng chưa liên kết được dữ liệu hoàn tiền: ${returnError.message || returnError}`);
      }
    } catch (error) {
      setComplaints([]);
      setLoadError(error.message || 'Không tải được danh sách khiếu nại.');
    } finally {
      setIsLoading(false);
    }
  }, [startDate, endDate]);

  useEffect(() => {
    let active = true;
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (active) setIsAdmin(isAdminRole(getUserRole(user)) || isOwnerUser(user));
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => { fetchComplaints(); }, [fetchComplaints]);

  const platforms = useMemo(() => [...new Set(complaints.map((item) => item.returnOrder?.platform_name).filter(Boolean))].sort(), [complaints]);
  const statusCounts = useMemo(() => {
    const counts = { all: complaints.length };
    COMPLAINT_STATUSES.forEach((status) => { counts[status] = complaints.filter((item) => (item.status || 'Chưa khiếu nại') === status).length; });
    return counts;
  }, [complaints]);

  const filteredComplaints = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    const filtered = complaints.filter((item) => {
      if (statusFilter !== 'all' && (item.status || 'Chưa khiếu nại') !== statusFilter) return false;
      if (linkFilter !== 'all' && item.returnLinkState !== linkFilter) return false;
      if (platformFilter !== 'all' && item.returnOrder?.platform_name !== platformFilter) return false;
      if (!keyword) return true;
      const haystack = [
        item.hvc_code,
        item.nhanh_id,
        item.order_id,
        item.returnOrder?.original_ecom_order_id,
        item.returnOrder?.platform_name,
        item.returnOrder?.reason_name,
        ...complaintProducts(item).flatMap((product) => [product.name, product.sku]),
      ].filter(Boolean).join(' ').toLowerCase();
      return haystack.includes(keyword);
    });
    return [...filtered].sort((a, b) => {
      if (sortBy === 'amount-desc') return (Number(b.returnOrder?.amount) || 0) - (Number(a.returnOrder?.amount) || 0);
      if (sortBy === 'amount-asc') return (Number(a.returnOrder?.amount) || 0) - (Number(b.returnOrder?.amount) || 0);
      if (sortBy === 'oldest') return String(a.created_at || '').localeCompare(String(b.created_at || ''));
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });
  }, [complaints, linkFilter, platformFilter, search, sortBy, statusFilter]);

  const summary = useMemo(() => ({
    total: filteredComplaints.length,
    processing: filteredComplaints.filter((item) => item.status === 'Đang khiếu nại').length,
    refunded: filteredComplaints.filter((item) => item.status === 'Đã hoàn tiền').length,
    linked: filteredComplaints.filter((item) => item.returnLinkState === 'linked').length,
    attention: filteredComplaints.filter((item) => item.returnLinkState !== 'linked').length,
    amount: filteredComplaints.reduce((sum, item) => sum + (item.returnLinkState === 'linked' ? Number(item.returnOrder?.amount) || 0 : 0), 0),
  }), [filteredComplaints]);

  const applyPreset = (days) => {
    if (days === null) {
      setStartDate('');
      setEndDate('');
      return;
    }
    setStartDate(vnDateInput(-(days - 1)));
    setEndDate(vnDateInput(0));
  };

  const resetFilters = () => {
    setSearch('');
    setStatusFilter('all');
    setLinkFilter('all');
    setPlatformFilter('all');
    setSortBy('newest');
    applyPreset(30);
  };

  const handleUpdateStatus = async (newStatus) => {
    const item = statusModal.item;
    if (!item || updatingStatus) return;
    setUpdatingStatus(newStatus);
    try {
      const updatedAt = new Date().toISOString();
      const { error } = await supabase
        .from('order_complaints')
        .update({ status: newStatus, updated_at: updatedAt })
        .eq('id', item.id);
      if (error) throw error;
      setComplaints((prev) => prev.map((row) => row.id === item.id ? { ...row, status: newStatus, updated_at: updatedAt } : row));
      setStatusModal({ isOpen: false, item: null });
    } catch (error) {
      appAlert('Lỗi cập nhật trạng thái: ' + error.message);
    } finally {
      setUpdatingStatus('');
    }
  };

  const handleDelete = async (item) => {
    if (deletingId || !(await appConfirm(complaintDeleteConfirmText(item)))) return;
    setDeletingId(item.id);
    try {
      await deleteComplaintWithDriveVideos(supabase, item);
      setComplaints((prev) => prev.filter((row) => row.id !== item.id));
    } catch (error) {
      appAlert('Chưa xóa được khiếu nại, bản ghi vẫn được giữ để thử lại: ' + error.message);
    } finally {
      setDeletingId(null);
    }
  };

  const actionButtons = (item, compact = false) => (
    <div className={`flex ${compact ? 'gap-2' : 'flex-col items-stretch gap-2'}`}>
      <button type="button" onClick={() => setStatusModal({ isOpen: true, item })} className={`${compact ? 'flex-1 py-3' : 'px-3 py-2'} inline-flex items-center justify-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 text-xs font-bold text-indigo-700 hover:bg-indigo-100`}>
        <Edit3 size={15} /> Đổi trạng thái
      </button>
      {isAdmin && (
        <button type="button" onClick={() => handleDelete(item)} disabled={deletingId === item.id} className={`${compact ? 'flex-1 py-3' : 'px-3 py-2'} inline-flex items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-white text-xs font-bold text-rose-600 hover:bg-rose-50 disabled:opacity-50`}>
          {deletingId === item.id ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}
          {deletingId === item.id ? 'Đang xóa...' : 'Xóa kèm video'}
        </button>
      )}
    </div>
  );

  return (
    <div className="mx-auto max-w-[1500px] space-y-5 px-3 pb-12 pt-5 font-sans animate-fade-in sm:px-5 lg:px-8 lg:pt-8">
      <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-col gap-4 border-b border-slate-100 px-5 py-5 sm:px-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-4">
            <div className="rounded-2xl border border-indigo-100 bg-indigo-50 p-3 text-indigo-600"><BarChart3 size={27} strokeWidth={2.4} /></div>
            <div>
              <h2 className="text-xl font-black tracking-tight text-slate-950 sm:text-2xl">Tổng hợp đơn khiếu nại</h2>
              <p className="mt-1 max-w-2xl text-sm font-medium leading-relaxed text-slate-500">Đối chiếu mã vận đơn trả với dữ liệu trả hàng hoàn tiền, tiền hoàn, sản phẩm, trạng thái và video Drive trong cùng một nơi.</p>
            </div>
          </div>
          <button type="button" onClick={fetchComplaints} disabled={isLoading} className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-bold text-white shadow-sm hover:bg-slate-800 disabled:opacity-50">
            <RefreshCw size={17} className={isLoading ? 'animate-spin' : ''} /> Làm mới dữ liệu
          </button>
        </div>

        <div className="grid grid-cols-2 divide-x divide-y divide-slate-100 lg:grid-cols-5 lg:divide-y-0">
          {[
            { label: 'Khiếu nại đang xem', value: summary.total, icon: FileWarning, tone: 'text-slate-900' },
            { label: 'Đang khiếu nại', value: summary.processing, icon: Clock3, tone: 'text-amber-700' },
            { label: 'Đã hoàn tiền', value: summary.refunded, icon: CheckCircle2, tone: 'text-emerald-700' },
            { label: 'Đã liên kết đơn hoàn', value: `${summary.linked}/${summary.total}`, icon: Link2, tone: 'text-indigo-700' },
            { label: 'Tiền hoàn đã liên kết', value: formatVnd(summary.amount), icon: WalletCards, tone: 'text-slate-950' },
          ].map((card) => {
            const Icon = card.icon;
            return (
              <div key={card.label} className="min-w-0 px-4 py-4 sm:px-5">
                <div className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wide text-slate-400"><Icon size={14} /> <span className="truncate">{card.label}</span></div>
                <div className={`mt-1 truncate text-xl font-black sm:text-2xl ${card.tone}`}>{card.value}</div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex items-center gap-2 text-sm font-black text-slate-900"><SlidersHorizontal size={18} className="text-indigo-600" /> Bộ lọc</div>
        <div className="mt-4 grid gap-3 xl:grid-cols-[minmax(260px,1.4fr)_repeat(3,minmax(150px,0.7fr))_minmax(300px,1fr)]">
          <label className="relative block">
            <Search size={18} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Tìm mã trả, đơn gốc, ID Nhanh, sản phẩm..." className="w-full rounded-xl border border-slate-200 bg-slate-50 py-3 pl-11 pr-4 text-sm font-medium outline-none transition focus:border-indigo-500 focus:bg-white" />
          </label>
          <select value={linkFilter} onChange={(e) => setLinkFilter(e.target.value)} className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-sm font-bold text-slate-700 outline-none focus:border-indigo-500 focus:bg-white">
            <option value="all">Mọi liên kết hoàn</option>
            <option value="linked">Đã liên kết</option>
            <option value="duplicate">Trùng yêu cầu hoàn</option>
            <option value="not-found">Chưa thấy dữ liệu hoàn</option>
          </select>
          <select value={platformFilter} onChange={(e) => setPlatformFilter(e.target.value)} className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-sm font-bold text-slate-700 outline-none focus:border-indigo-500 focus:bg-white">
            <option value="all">Tất cả sàn</option>
            {platforms.map((platform) => <option key={platform} value={platform}>{platform}</option>)}
          </select>
          <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-sm font-bold text-slate-700 outline-none focus:border-indigo-500 focus:bg-white">
            <option value="newest">Mới nhất trước</option>
            <option value="oldest">Cũ nhất trước</option>
            <option value="amount-desc">Tiền hoàn cao nhất</option>
            <option value="amount-asc">Tiền hoàn thấp nhất</option>
          </select>
          <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
            <CalendarDays size={18} className="shrink-0 text-slate-400" />
            <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="min-w-0 flex-1 bg-transparent text-sm font-medium text-slate-700 outline-none" />
            <span className="text-slate-300">—</span>
            <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="min-w-0 flex-1 bg-transparent text-sm font-medium text-slate-700 outline-none" />
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {['all', ...COMPLAINT_STATUSES].map((status) => (
            <button key={status} type="button" onClick={() => setStatusFilter(status)} className={`rounded-full border px-3.5 py-2 text-xs font-black transition ${statusFilter === status ? 'border-slate-900 bg-slate-900 text-white shadow-sm' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
              {status === 'all' ? 'Tất cả trạng thái' : status} <span className={statusFilter === status ? 'text-slate-300' : 'text-slate-400'}>({statusCounts[status] || 0})</span>
            </button>
          ))}
          <span className="mx-1 hidden h-6 w-px bg-slate-200 sm:block" />
          {[7, 30, 90].map((days) => (
            <button key={days} type="button" onClick={() => applyPreset(days)} className="rounded-full border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100">{days} ngày</button>
          ))}
          <button type="button" onClick={() => applyPreset(null)} className="rounded-full border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100">Tất cả ngày</button>
          <button type="button" onClick={resetFilters} className="ml-auto rounded-full px-3 py-2 text-xs font-black text-indigo-700 hover:bg-indigo-50">Đặt lại bộ lọc</button>
        </div>
        {summary.attention > 0 && (
          <div className="mt-4 flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
            <AlertTriangle size={18} className="mt-0.5 shrink-0" />
            Có <strong>{summary.attention}</strong> khiếu nại chưa liên kết duy nhất với dữ liệu hoàn tiền. Tiền của các đơn này chưa cộng vào tổng tiền hoàn.
          </div>
        )}
        {loadError && (
          <div className="mt-4 flex items-start gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">
            <AlertTriangle size={18} className="mt-0.5 shrink-0" /> {loadError}
          </div>
        )}
      </section>

      <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-4">
          <div>
            <h3 className="font-black text-slate-950">Danh sách khiếu nại</h3>
            <p className="mt-0.5 text-xs font-medium text-slate-500">Hiển thị {filteredComplaints.length} / {complaints.length} bản ghi trong khoảng ngày đã chọn</p>
          </div>
          {isLoading && <span className="inline-flex items-center gap-2 text-xs font-bold text-slate-500"><Loader2 size={15} className="animate-spin" /> Đang tải và liên kết dữ liệu hoàn...</span>}
        </div>

        {isLoading ? (
          <div className="px-5 py-16 text-center text-slate-500">
            <Loader2 size={34} className="mx-auto animate-spin text-indigo-600" />
            <div className="mt-3 font-bold">Đang tải khiếu nại và đối chiếu đơn hoàn...</div>
          </div>
        ) : filteredComplaints.length === 0 ? (
          <div className="px-5 py-16 text-center">
            <Package size={42} className="mx-auto text-slate-300" />
            <div className="mt-3 font-black text-slate-800">Không có khiếu nại phù hợp</div>
            <p className="mx-auto mt-1 max-w-md text-sm font-medium text-slate-500">Thử mở rộng khoảng ngày, bỏ từ khóa tìm kiếm hoặc đặt lại bộ lọc.</p>
            <button type="button" onClick={resetFilters} className="mt-4 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white">Đặt lại bộ lọc</button>
          </div>
        ) : (
          <>
            <div className="hidden overflow-x-auto xl:block">
              <table className="w-full min-w-[1320px] border-collapse text-left text-sm">
                <thead className="sticky top-0 z-10 bg-slate-50 text-[11px] font-black uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="w-[210px] px-5 py-3.5">Khiếu nại</th>
                    <th className="w-[250px] px-4 py-3.5">Đơn trả / tiền hoàn</th>
                    <th className="w-[300px] px-4 py-3.5">Sản phẩm</th>
                    <th className="w-[250px] px-4 py-3.5">Thư mục & video Drive</th>
                    <th className="w-[170px] px-4 py-3.5">Trạng thái khiếu nại</th>
                    <th className="w-[150px] px-5 py-3.5 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredComplaints.map((item) => (
                    <tr key={item.id} className="border-t border-slate-100 align-top transition hover:bg-slate-50/70">
                      <td className="px-5 py-4">
                        <div className="font-mono text-sm font-black text-indigo-700 break-all">{normalizeReturnCode(item.hvc_code) || 'Chưa có mã trả'}</div>
                        <div className="mt-2 space-y-1 text-xs font-medium text-slate-500">
                          <div>Tạo: <strong className="text-slate-700">{formatDateTime(item.created_at)}</strong></div>
                          {item.nhanh_id && <div>ID Nhanh: <strong className="text-slate-700 break-all">{item.nhanh_id}</strong></div>}
                          {item.order_id && <div>Đơn kênh bán: <strong className="text-slate-700 break-all">{item.order_id}</strong></div>}
                        </div>
                      </td>
                      <td className="px-4 py-4"><ReturnSummary item={item} /></td>
                      <td className="px-4 py-4"><ProductList item={item} /></td>
                      <td className="px-4 py-4"><ComplaintDriveLinks item={item} /></td>
                      <td className="px-4 py-4">
                        <StatusBadge status={item.status || 'Chưa khiếu nại'} />
                        <div className="mt-2 text-xs font-medium leading-relaxed text-slate-400">Cập nhật<br /><strong className="text-slate-600">{formatDateTime(item.updated_at || item.created_at)}</strong></div>
                      </td>
                      <td className="px-5 py-4">{actionButtons(item)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="grid gap-4 p-4 sm:p-5 xl:hidden">
              {filteredComplaints.map((item) => (
                <article key={item.id} className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                  <div className="border-b border-slate-100 bg-slate-50/80 px-4 py-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-mono text-base font-black text-indigo-700 break-all">{normalizeReturnCode(item.hvc_code) || 'Chưa có mã trả'}</div>
                        <div className="mt-1 text-xs font-medium text-slate-500">Tạo {formatDateTime(item.created_at)}{item.nhanh_id ? ` · ID Nhanh ${item.nhanh_id}` : ''}</div>
                      </div>
                      <StatusBadge status={item.status || 'Chưa khiếu nại'} />
                    </div>
                  </div>
                  <div className="grid gap-4 p-4 md:grid-cols-2">
                    <div>
                      <div className="mb-2 text-[11px] font-black uppercase tracking-wide text-slate-400">Đơn trả / tiền hoàn</div>
                      <ReturnSummary item={item} />
                    </div>
                    <div>
                      <div className="mb-2 text-[11px] font-black uppercase tracking-wide text-slate-400">Sản phẩm</div>
                      <ProductList item={item} compact />
                    </div>
                    <div className="md:col-span-2">
                      <div className="mb-2 text-[11px] font-black uppercase tracking-wide text-slate-400">Thư mục mã đơn & video Drive</div>
                      <ComplaintDriveLinks item={item} compact />
                    </div>
                  </div>
                  <div className="border-t border-slate-100 px-4 py-3">{actionButtons(item, true)}</div>
                </article>
              ))}
            </div>
          </>
        )}
      </section>

      {statusModal.isOpen && statusModal.item && (
        <div className="fixed inset-0 z-[100] flex items-end justify-center bg-slate-950/55 p-0 backdrop-blur-sm sm:items-center sm:p-4" onClick={() => !updatingStatus && setStatusModal({ isOpen: false, item: null })}>
          <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl sm:rounded-3xl sm:p-6" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-black text-slate-950">Cập nhật trạng thái khiếu nại</h3>
                <p className="mt-1 font-mono text-sm font-bold text-indigo-700 break-all">{normalizeReturnCode(statusModal.item.hvc_code) || statusModal.item.nhanh_id || `#${statusModal.item.id}`}</p>
              </div>
              <button type="button" disabled={!!updatingStatus} onClick={() => setStatusModal({ isOpen: false, item: null })} className="rounded-full p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50"><X size={20} /></button>
            </div>

            <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <ReturnSummary item={statusModal.item} />
              <div className="mt-3 border-t border-slate-200 pt-3"><ProductList item={statusModal.item} compact /></div>
            </div>

            <div className="mt-5 space-y-2">
              {COMPLAINT_STATUSES.map((status) => {
                const active = (statusModal.item.status || 'Chưa khiếu nại') === status;
                return (
                  <button key={status} type="button" disabled={!!updatingStatus} onClick={() => handleUpdateStatus(status)} className={`flex w-full items-center justify-between rounded-2xl border px-4 py-3.5 text-left text-sm font-black transition disabled:opacity-50 ${active ? 'border-indigo-300 bg-indigo-50 text-indigo-800 ring-1 ring-indigo-200' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}>
                    <span>{status}</span>
                    {updatingStatus === status ? <Loader2 size={17} className="animate-spin" /> : active ? <CheckCircle2 size={17} /> : null}
                  </button>
                );
              })}
            </div>
            <button type="button" disabled={!!updatingStatus} onClick={() => setStatusModal({ isOpen: false, item: null })} className="mt-4 w-full rounded-2xl bg-slate-100 px-5 py-3 font-bold text-slate-700 hover:bg-slate-200 disabled:opacity-50">Hủy bỏ</button>
          </div>
        </div>
      )}
    </div>
  );
}
