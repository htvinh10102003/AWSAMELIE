// Link cu /in-bill?ids=1,2&template=a4|k80|location:
// khong ve bill tu che nua, tao bill Nhanh qua API printlabel.
// template=location -> cung popup preview keo khung vi tri nhu trang
// Don hang, khong chen thang/tu chuyen trang nua.
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Printer, RefreshCw } from 'lucide-react';
import { createNhanhPrintLinks } from '../lib/nhanhPrintLabel';
import { confirmPrintCustomerAlerts } from '../lib/printCustomerAlertsApi';
import { logOrderPrint } from '../lib/presence';
import InsertLocationPrint from '../components/InsertLocationPrint';

export default function BillPrint() {
  const [params] = useSearchParams();
  const ids = (params.get('ids') || '').split(',').map((s) => s.trim()).filter(Boolean);
  const template = params.get('template') || 'a4';
  const isLocation = template === 'location';
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [links, setLinks] = useState([]);
  const [showLocationPreview, setShowLocationPreview] = useState(false);

  const create = async () => {
    if (!ids.length) { setError('Không có ID đơn nào để in.'); return; }
    if (params.get('alertAck') !== '1' && !(await confirmPrintCustomerAlerts(ids))) return;
    if (isLocation) {
      setError('');
      setShowLocationPreview(true);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const result = await createNhanhPrintLinks(ids, template === 'k80' ? 'K80' : 'A6');
      setLinks(result.printUrls);
      logOrderPrint(result.orderIds, template);
      window.location.href = result.printUrls[0];
    } catch (e) {
      setError(e?.message || 'Không tạo được bill Nhanh.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mở link in cũ là tự tạo bill/preview
    create();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="min-h-screen bg-slate-100 p-6 flex items-start justify-center">
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 w-full max-w-lg space-y-3">
        <h1 className="font-bold text-slate-900 flex items-center gap-2"><Printer size={18} /> Bill Nhanh</h1>
        <p className="text-sm text-slate-600">
          {isLocation
            ? 'Đang tải PDF bill Nhanh khổ A6 để xem trước và kéo khung vị trí trước khi in...'
            : 'Đang tạo bill Nhanh qua API printlabel...'}
        </p>
        {loading && <p className="text-sm text-slate-500 flex items-center gap-2"><RefreshCw size={15} className="animate-spin" /> Đang tạo link in...</p>}
        {error && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
        {links.map((url, i) => (
          <a key={url} href={url} target="_blank" rel="noreferrer" className="block text-sm font-bold text-blue-700 hover:underline">
            Mở file bill {links.length > 1 ? i + 1 : ''}
          </a>
        ))}
        {!loading && (
          <button onClick={create} className="px-4 py-2 bg-slate-900 text-white text-sm font-bold rounded-lg hover:bg-slate-800">
            {isLocation ? 'Mở lại xem trước vị trí' : 'Tạo lại link bill Nhanh'}
          </button>
        )}
      </div>
      {showLocationPreview && (
        <InsertLocationPrint
          mode="bill"
          billOrderIds={ids}
          onClose={() => setShowLocationPreview(false)}
          onPrinted={(printedIds) => logOrderPrint(printedIds, 'nhanh-location')}
        />
      )}
    </div>
  );
}
