import { useState, useRef, useEffect } from 'react';
import { supabase } from '../lib/supabase';
import ComplaintDriveLinks from '../components/ComplaintDriveLinks';
import { RETURN_SELECT, classifyReturnMatches, dedupeReturnRows, escapePostgrestLike, formatVnd, normalizeReturnCode as normalizeLinkedReturnCode, productsToComplaintSelection, returnCodeOf, returnProducts, returnStatusLabel, returnTypeLabel } from '../lib/complaintReturns';
import { 
  UploadCloud, Settings, Loader2, X, Video, FileVideo, 
  CheckCircle2, AlertCircle, PackageSearch,
  Search, Plus, Minus, Trash2, Box, Link2, AlertTriangle, WalletCards
} from 'lucide-react';

export default function UploadVideoHoan({ compact = false } = {}) {
  const [formData, setFormData] = useState({
    nhanhId: '',
    orderId: '',
    hvcCode: ''
  });

  const [packingVideo, setPackingVideo] = useState(null);
  const [returnVideo, setReturnVideo] = useState(null);
  
  const [isUploading, setIsUploading] = useState(false);
  const [logs, setLogs] = useState([]);
  const [lastUpload, setLastUpload] = useState(null);
  const [uploadProgress, setUploadProgress] = useState({ packing: null, return: null });
  const uploadedDriveFilesRef = useRef(new Map());
  const [recentComplaints, setRecentComplaints] = useState([]);
  const [recentLoading, setRecentLoading] = useState(false);
  const [recentError, setRecentError] = useState('');
  const [returnResults, setReturnResults] = useState([]);
  const [selectedReturn, setSelectedReturn] = useState(null);
  const [returnLookupState, setReturnLookupState] = useState('idle');
  const [returnLookupError, setReturnLookupError] = useState('');
  const [isSearchingReturn, setIsSearchingReturn] = useState(false);
  const [showReturnResults, setShowReturnResults] = useState(false);

  // === STATE QUẢN LÝ SẢN PHẨM ===
  const [productSearch, setProductSearch] = useState('');
  const [productResults, setProductResults] = useState([]);
  const [selectedProducts, setSelectedProducts] = useState([]);
  const [isSearchingProduct, setIsSearchingProduct] = useState(false);
  
  const searchTimeoutRef = useRef(null);
  const returnSearchTimeoutRef = useRef(null);
  const returnSearchSeqRef = useRef(0);
  const returnDropdownRef = useRef(null);
  const packingInputRef = useRef(null);
  const returnInputRef = useRef(null);
  const searchDropdownRef = useRef(null);

  // Xử lý click ra ngoài để đóng dropdown tìm kiếm
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (searchDropdownRef.current && !searchDropdownRef.current.contains(event.target)) {
        setProductResults([]);
      }
      if (returnDropdownRef.current && !returnDropdownRef.current.contains(event.target)) {
        setShowReturnResults(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const fetchRecentComplaints = async () => {
    if (!compact) return;
    setRecentLoading(true);
    setRecentError('');
    try {
      const { data, error } = await supabase
        .from('order_complaints')
        .select('id, nhanh_id, hvc_code, created_at, packing_video_url, return_video_url, drive_return_folder_id')
        .order('created_at', { ascending: false })
        .limit(10);
      if (error) throw error;
      setRecentComplaints(data || []);
    } catch (error) {
      setRecentError(error.message || 'Không tải được khiếu nại gần đây.');
    } finally {
      setRecentLoading(false);
    }
  };

  useEffect(() => {
    if (compact) fetchRecentComplaints();
    // Chỉ tải danh sách gần đây khi mở bản điện thoại.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compact]);

  // ==========================================
  // HỆ THỐNG LOG
  // ==========================================
  const addLog = (message, type = 'info') => {
    setLogs(prev => [...prev, { message, type, time: new Date() }]);
  };

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));
  };

  const selectReturnOrder = (row) => {
    if (!row) return;
    setSelectedReturn(row);
    setReturnLookupState('linked');
    setReturnLookupError('');
    setShowReturnResults(false);
    setFormData(prev => ({
      ...prev,
      hvcCode: returnCodeOf(row),
      orderId: row.original_ecom_order_id || prev.orderId,
    }));
    const linkedProducts = productsToComplaintSelection(row);
    if (linkedProducts.length) setSelectedProducts(linkedProducts);
  };

  const handleReturnCodeChange = (value) => {
    setFormData(prev => ({ ...prev, hvcCode: value }));
    setSelectedReturn(null);
    setReturnLookupError('');
    const code = normalizeLinkedReturnCode(value);
    if (returnSearchTimeoutRef.current) clearTimeout(returnSearchTimeoutRef.current);
    if (code.length < 3) {
      setReturnResults([]);
      setReturnLookupState('idle');
      setShowReturnResults(false);
      return;
    }
    setReturnLookupState('searching');
    setShowReturnResults(true);
    const seq = ++returnSearchSeqRef.current;
    returnSearchTimeoutRef.current = setTimeout(async () => {
      setIsSearchingReturn(true);
      try {
        const q = escapePostgrestLike(code);
        const [exactResult, suggestionResult] = await Promise.all([
          supabase
            .from('ecom_return_orders')
            .select(RETURN_SELECT)
            .or(`return_tracking_number.ilike.${q},return_id.ilike.${q}`)
            .order('return_updated_at', { ascending: false })
            .limit(20),
          supabase
            .from('ecom_return_orders')
            .select(RETURN_SELECT)
            .or(`return_tracking_number.ilike.%${q}%,return_id.ilike.%${q}%,original_ecom_order_id.ilike.%${q}%`)
            .order('return_updated_at', { ascending: false })
            .limit(12),
        ]);
        if (seq !== returnSearchSeqRef.current) return;
        if (exactResult.error) throw exactResult.error;
        if (suggestionResult.error) throw suggestionResult.error;
        const rows = dedupeReturnRows([...(exactResult.data || []), ...(suggestionResult.data || [])]);
        setReturnResults(rows);
        const classified = classifyReturnMatches(rows, code);
        if (classified.state === 'linked') {
          selectReturnOrder(classified.exact[0]);
        } else {
          setReturnLookupState(classified.state === 'duplicate' ? 'duplicate' : rows.length ? 'suggestions' : 'not-found');
        }
      } catch (err) {
        if (seq !== returnSearchSeqRef.current) return;
        setReturnResults([]);
        setReturnLookupState('error');
        setReturnLookupError(err.message || 'Không tra được dữ liệu trả hàng hoàn tiền.');
      } finally {
        if (seq === returnSearchSeqRef.current) setIsSearchingReturn(false);
      }
    }, 300);
  };

  // ==========================================
  // TÌM KIẾM & CHỌN SẢN PHẨM
  // ==========================================
  const handleSearchProduct = async (query) => {
    setProductSearch(query);
    
    if (!query.trim()) {
      setProductResults([]);
      return;
    }

    // Debounce: Đợi người dùng gõ xong mới gọi DB để tránh spam request
    if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);
    
    searchTimeoutRef.current = setTimeout(async () => {
      setIsSearchingProduct(true);
      try {
        const { data, error } = await supabase
          .from('product_inventories')
          .select('product_code, product_name')
          .or(`product_code.ilike.%${query}%,product_name.ilike.%${query}%`)
          .limit(10);
        
        if (error) throw error;
        setProductResults(data || []);
      } catch (err) {
        console.error('Lỗi tìm sản phẩm:', err);
      } finally {
        setIsSearchingProduct(false);
      }
    }, 400);
  };

  const addProduct = (prod) => {
    setSelectedProducts(prev => {
      const existing = prev.find(p => p.product_code === prod.product_code);
      if (existing) {
        // Nếu đã có trong danh sách thì tăng số lượng lên 1
        return prev.map(p => 
          p.product_code === prod.product_code 
            ? { ...p, quantity: p.quantity + 1 } 
            : p
        );
      }
      // Chưa có thì thêm mới với số lượng là 1
      return [...prev, { ...prod, quantity: 1 }];
    });
    setProductSearch('');
    setProductResults([]);
  };

  const updateQuantity = (code, delta) => {
    setSelectedProducts(prev => prev.map(p => {
      if (p.product_code === code) {
        const newQ = p.quantity + delta;
        return { ...p, quantity: newQ > 0 ? newQ : 1 }; // Ít nhất là 1
      }
      return p;
    }));
  };

  const removeProduct = (code) => {
    setSelectedProducts(prev => prev.filter(p => p.product_code !== code));
  };

  // ==========================================
  // XỬ LÝ CHỌN FILE VIDEO
  // ==========================================
  const handleFileChange = (e, type) => {
    if (e.target.files && e.target.files.length > 0) {
      const file = e.target.files[0];
      if (file.size > 500 * 1024 * 1024) {
        addLog(`File ${file.name} quá lớn (>500MB)`, 'error');
        e.target.value = '';
        return;
      }
      const isVideo = String(file.type || '').startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv|avi|3gp)$/i.test(file.name || '');
      if (!isVideo) {
        addLog(`File ${file.name} không phải video`, 'error');
        e.target.value = '';
        return;
      }

      if (type === 'packing') {
        setPackingVideo(file);
        addLog(`Đã chọn video đóng hàng: ${file.name}`, 'info');
      } else {
        setReturnVideo(file);
        addLog(`Đã chọn video bóc hoàn: ${file.name}`, 'info');
      }
    }
  };

  const removeFile = (type) => {
    if (type === 'packing') {
      setPackingVideo(null);
      if (packingInputRef.current) packingInputRef.current.value = '';
    } else {
      setReturnVideo(null);
      if (returnInputRef.current) returnInputRef.current.value = '';
    }
  };

  // ==========================================
  // XỬ LÝ UPLOAD LÊN GOOGLE DRIVE
  // Cấu trúc: thư mục gốc / DD.MM.YYYY / mã vận đơn trả / 2 video.
  // Edge Function tìm thư mục có sẵn trước, chỉ tạo khi chưa có; cùng ngày
  // dùng chung thư mục ngày, cùng mã trả dùng chung thư mục con.
  // ==========================================
  const normalizeReturnCode = (value) => String(value || '').trim().replace(/\s+/g, '').toUpperCase();

  const readFunctionError = async (error) => {
    try {
      const context = error?.context;
      if (context && typeof context.clone === 'function') {
        const body = await context.clone().json().catch(() => null);
        if (body?.error) return body.error;
      }
    } catch {
      // Dùng message gốc bên dưới.
    }
    return error?.message || 'Không gọi được chức năng chuẩn bị upload.';
  };

  const friendlyDriveError = (status, bodyText) => {
    let reason = '';
    let detail = '';
    try {
      const parsed = JSON.parse(bodyText);
      reason = parsed?.error?.errors?.[0]?.reason || parsed?.error?.status || '';
      detail = parsed?.error?.message || '';
    } catch {
      detail = String(bodyText || '').slice(0, 300);
    }
    if (reason === 'storageQuotaExceeded' || /storage quota|quota.*exceeded|insufficient.*storage/i.test(detail)) {
      return 'Google Drive đã hết dung lượng hoặc gói cloud đã hết hạn, chưa upload được video.';
    }
    if (status === 401 || status === 403) {
      return `Google Drive từ chối quyền truy cập (${status})${detail ? `: ${detail}` : ''}`;
    }
    return `Upload Google Drive thất bại (${status})${detail ? `: ${detail}` : ''}`;
  };

  const prepareDriveUpload = async (returnCarrierCode) => {
    addLog('Đang chuẩn bị thư mục Drive theo ngày và mã vận đơn trả...', 'info');
    const { data, error } = await supabase.functions.invoke('get-upload-url', {
      body: { returnCarrierCode },
    });
    if (error || !data?.accessToken || !data?.folderId) {
      throw new Error(await readFunctionError(error));
    }
    addLog(`Thư mục Drive: ${data.folderPath || returnCarrierCode}`, 'info');
    (data.warnings || []).forEach((warning) => addLog(warning, 'warning'));
    return data;
  };

  const uploadFileWithProgress = (uploadUrl, file, accessToken, progressKey) => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl);
    xhr.setRequestHeader('Authorization', `Bearer ${accessToken}`);
    xhr.setRequestHeader('Content-Type', file.type || 'video/mp4');
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      const percent = Math.min(100, Math.round((event.loaded / event.total) * 100));
      setUploadProgress(prev => ({ ...prev, [progressKey]: percent }));
    };
    xhr.onload = () => resolve({ status: xhr.status, text: xhr.responseText || '' });
    xhr.onerror = () => reject(new Error('Mất kết nối khi đang upload video. Hãy thử lại, video đã lên Drive sẽ không bị đẩy lại.'));
    xhr.onabort = () => reject(new Error('Upload video đã bị hủy.'));
    xhr.send(file);
  });

  const uploadToDrive = async (file, fileType, drive) => {
    const { accessToken, folderId, returnCarrierCode } = drive;
    const progressKey = fileType === 'DongHang' ? 'packing' : 'return';
    const cacheKey = [returnCarrierCode, fileType, file.name, file.size, file.lastModified || 0].join('|');
    const cached = uploadedDriveFilesRef.current.get(cacheKey);
    if (cached) {
      setUploadProgress(prev => ({ ...prev, [progressKey]: 100 }));
      addLog(`Video ${fileType} đã có trên Drive, dùng lại để tránh upload trùng.`, 'info');
      return cached;
    }
    const rawExt = String(file.name || '').split('.').pop()?.toLowerCase();
    const ext = /^[a-z0-9]{2,5}$/.test(rawExt || '') ? rawExt : 'mp4';
    const filename = `${returnCarrierCode}_${fileType}_${Date.now()}.${ext}`;

    addLog(`Đang khởi tạo luồng upload ${fileType}...`, 'info');
    setUploadProgress(prev => ({ ...prev, [progressKey]: 0 }));
    const initRes = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'X-Upload-Content-Type': file.type || 'video/mp4',
      },
      body: JSON.stringify({
        name: filename,
        parents: [folderId]
      })
    });

    if (!initRes.ok) {
      throw new Error(friendlyDriveError(initRes.status, await initRes.text()));
    }

    const uploadUrl = initRes.headers.get('Location');
    if (!uploadUrl) throw new Error('Không lấy được link upload từ Google');

    addLog(`Đang đẩy video ${fileType} lên Google Drive...`, 'warning');
    const uploadResponse = await uploadFileWithProgress(uploadUrl, file, accessToken, progressKey);

    if (uploadResponse.status < 200 || uploadResponse.status >= 300) {
      throw new Error(friendlyDriveError(uploadResponse.status, uploadResponse.text));
    }

    let driveFile = null;
    try { driveFile = JSON.parse(uploadResponse.text); } catch { driveFile = null; }
    if (!driveFile?.id) throw new Error('Google Drive không trả về mã file video.');
    const uploaded = { id: driveFile.id, url: `https://drive.google.com/file/d/${driveFile.id}/view` };
    uploadedDriveFilesRef.current.set(cacheKey, uploaded);
    setUploadProgress(prev => ({ ...prev, [progressKey]: 100 }));
    return uploaded;
  };

  // ==========================================
  // SUBMIT FORM VÀ LƯU DATABASE
  // ==========================================
  const handleSubmit = async () => {
    const returnCarrierCode = normalizeReturnCode(formData.hvcCode);
    if (!returnCarrierCode) {
      addLog('Vui lòng nhập Mã vận đơn trả để tạo thư mục Drive!', 'error');
      return;
    }
    if (returnLookupState === 'duplicate' && !selectedReturn) {
      addLog('Mã vận đơn trả đang trùng nhiều yêu cầu hoàn tiền. Hãy chọn đúng đơn trong danh sách gợi ý trước khi upload.', 'error');
      setShowReturnResults(true);
      return;
    }
    if (!packingVideo && !returnVideo) {
      addLog('Vui lòng chọn ít nhất 1 video để upload!', 'error');
      return;
    }

    setIsUploading(true);
    setLastUpload(null);
    setUploadProgress({ packing: packingVideo ? 0 : null, return: returnVideo ? 0 : null });
    addLog(selectedReturn ? `Đã liên kết đơn trả ${returnCarrierCode}: ${formatVnd(selectedReturn.amount)} · ${returnStatusLabel(selectedReturn)}` : 'Bắt đầu tiến trình xử lý...', 'info');

    try {
      let packingVideoDrive = null;
      let returnVideoDrive = null;
      const drive = await prepareDriveUpload(returnCarrierCode);

      if (packingVideo) {
        packingVideoDrive = await uploadToDrive(packingVideo, 'DongHang', drive);
        addLog('Tải lên video Đóng Hàng thành công!', 'success');
      }

      if (returnVideo) {
        returnVideoDrive = await uploadToDrive(returnVideo, 'BocHoan', drive);
        addLog('Tải lên video Bóc Hoàn thành công!', 'success');
      }

      addLog('Đang lưu thông tin vào Database...', 'info');
      
      const { error: dbError } = await supabase
        .from('order_complaints')
        .insert([
          { 
            nhanh_id: formData.nhanhId, 
            order_id: formData.orderId,
            hvc_code: returnCarrierCode,
            packing_video_url: packingVideoDrive?.url || null,
            return_video_url: returnVideoDrive?.url || null,
            packing_video_drive_file_id: packingVideoDrive?.id || null,
            return_video_drive_file_id: returnVideoDrive?.id || null,
            drive_date_folder_id: drive.dateFolderId || null,
            drive_return_folder_id: drive.returnFolderId || drive.folderId || null,
            products: selectedProducts // Truyền mảng sản phẩm đã chọn vào cột JSONB
          }
        ]);

      if (dbError) throw dbError;

      addLog('LƯU TRỮ THÀNH CÔNG! Đã cập nhật vào hệ thống.', 'success');
      setLastUpload({
        hvc_code: returnCarrierCode,
        packing_video_url: packingVideoDrive?.url || null,
        return_video_url: returnVideoDrive?.url || null,
        drive_return_folder_id: drive.returnFolderId || drive.folderId || null,
      });
      if (compact) fetchRecentComplaints();
      
      // Reset form sau khi thành công
      setFormData({ nhanhId: '', orderId: '', hvcCode: '' });
      setSelectedReturn(null);
      setReturnResults([]);
      setReturnLookupState('idle');
      setSelectedProducts([]);
      removeFile('packing');
      removeFile('return');

    } catch (error) {
      addLog(`Lỗi xử lý: ${error.message}`, 'error');
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <div className={compact ? "space-y-3 animate-fade-in pb-4 font-sans" : "max-w-[1400px] mx-auto space-y-6 animate-fade-in pb-12 mt-8 font-sans"}>
      
      {/* HEADER TÍNH NĂNG */}
      <div className={`bg-white border border-slate-200 rounded-2xl shadow-sm flex items-center gap-3 ${compact ? "p-4" : "p-6 gap-4"}`}>
        <div className="p-3 bg-indigo-50 text-indigo-600 rounded-2xl shadow-sm border border-indigo-100">
          <UploadCloud size={26} strokeWidth={2.5} />
        </div>
        <div>
          <h2 className={`${compact ? "text-base" : "text-xl"} font-bold text-slate-800 uppercase tracking-wide`}>Upload Video Khiếu Nại / Hàng Hoàn</h2>
          <p className="text-xs text-slate-500 font-medium mt-1">Lưu trữ video bóc hàng, đóng hàng trực tiếp lên Google Drive</p>
        </div>
      </div>

      <div className={compact ? "flex flex-col gap-3" : "grid grid-cols-1 lg:grid-cols-12 gap-6"}>
        
        {/* CỘT NHẬP LIỆU VÀ UPLOAD */}
        <div className={compact ? "flex flex-col gap-3" : "lg:col-span-8 flex flex-col gap-6"}>
          
          <div className={`bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden ${compact ? "p-4 space-y-5" : "p-6 space-y-8"}`}>
            
            {/* BƯỚC 1: THÔNG TIN ĐƠN HÀNG */}
            <div>
              <h3 className="text-sm font-bold text-slate-700 uppercase flex items-center gap-2 mb-4">
                <PackageSearch size={18} /> 1. Thông tin tra cứu
              </h3>
              <div className={compact ? "grid grid-cols-1 gap-3" : "grid grid-cols-1 md:grid-cols-3 gap-4"}>
                <div>
                  <label className="block text-xs font-bold text-slate-500 mb-1">ID Nhanh</label>
                  <input 
                    type="text" 
                    name="nhanhId"
                    value={formData.nhanhId}
                    onChange={handleInputChange}
                    placeholder="VD: 123456789"
                    className={`w-full px-4 bg-slate-50 border border-slate-200 rounded-xl font-medium outline-none focus:border-indigo-500 focus:bg-white transition-all ${compact ? "py-3 text-base" : "py-2.5 text-sm"}`} disabled={isUploading} 
                  />
                </div>
                <div className="relative" ref={returnDropdownRef}>
                  <label className="block text-xs font-bold text-slate-500 mb-1">Mã vận đơn trả <span className="text-red-500">*</span></label>
                  <div className="relative">
                    <input
                      type="text"
                      name="hvcCode"
                      value={formData.hvcCode}
                      onChange={(e) => handleReturnCodeChange(e.target.value)}
                      onFocus={() => { if (returnResults.length) setShowReturnResults(true); }}
                      placeholder="Gõ SPXVN... để tra đơn hoàn"
                      autoCapitalize="characters"
                      autoCorrect="off"
                      autoComplete="off"
                      className={`w-full pl-4 pr-11 bg-slate-50 border rounded-xl font-medium outline-none focus:bg-white transition-all ${selectedReturn ? 'border-emerald-300 focus:border-emerald-500' : 'border-slate-200 focus:border-indigo-500'} ${compact ? "py-3 text-base" : "py-2.5 text-sm"}`} disabled={isUploading}
                    />
                    <span className="absolute inset-y-0 right-3 flex items-center text-slate-400">
                      {isSearchingReturn ? <Loader2 size={18} className="animate-spin" /> : selectedReturn ? <Link2 size={18} className="text-emerald-600" /> : <Search size={18} />}
                    </span>
                  </div>
                  {showReturnResults && normalizeLinkedReturnCode(formData.hvcCode).length >= 3 && (
                    <div className="absolute z-30 left-0 right-0 mt-2 max-h-[420px] overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl">
                      {isSearchingReturn && <div className="px-4 py-4 text-sm font-medium text-slate-500 flex items-center gap-2"><Loader2 size={16} className="animate-spin" /> Đang tra dữ liệu trả hàng hoàn tiền...</div>}
                      {!isSearchingReturn && returnLookupState === 'duplicate' && (
                        <div className="px-4 py-3 bg-amber-50 text-amber-800 text-xs font-bold flex gap-2"><AlertTriangle size={16} className="shrink-0" /> Mã này trùng nhiều yêu cầu hoàn. Chọn đúng đơn bên dưới.</div>
                      )}
                      {!isSearchingReturn && returnResults.length === 0 && returnLookupState !== 'error' && (
                        <div className="px-4 py-4 text-sm text-slate-500">Không tìm thấy mã này trong dữ liệu trả hàng hoàn tiền. Vẫn có thể upload thủ công nếu dữ liệu chưa đồng bộ.</div>
                      )}
                      {!isSearchingReturn && returnLookupState === 'error' && (
                        <div className="px-4 py-4 text-sm font-medium text-red-600">{returnLookupError}</div>
                      )}
                      {returnResults.map((row) => {
                        const products = returnProducts(row);
                        return (
                          <button key={row.return_id} type="button" onClick={() => selectReturnOrder(row)} className="w-full text-left px-4 py-3 border-t border-slate-100 first:border-t-0 hover:bg-indigo-50 transition-colors">
                            <span className="flex items-start justify-between gap-3">
                              <span className="min-w-0">
                                <span className="block font-mono font-bold text-sm text-indigo-700 break-all">{returnCodeOf(row) || row.return_id}</span>
                                <span className="block text-xs text-slate-500 mt-0.5">{row.platform_name || 'Chưa rõ sàn'} · Đơn gốc {row.original_ecom_order_id || '—'}</span>
                              </span>
                              <span className="shrink-0 text-right">
                                <span className="block font-bold text-slate-900">{formatVnd(row.amount)}</span>
                                <span className="block text-xs font-bold text-amber-700 mt-0.5">{returnStatusLabel(row)}</span>
                              </span>
                            </span>
                            {products.length > 0 && (
                              <span className="block mt-2 text-xs text-slate-600 line-clamp-2">
                                {products.map((product) => `${product.name} ×${product.quantity}`).join(' · ')}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 mb-1">ID Đơn hàng (Kênh bán)</label>
                  <input 
                    type="text" 
                    name="orderId"
                    value={formData.orderId}
                    onChange={handleInputChange}
                    placeholder="Tiktok, Shopee..."
                    className={`w-full px-4 bg-slate-50 border border-slate-200 rounded-xl font-medium outline-none focus:border-indigo-500 focus:bg-white transition-all ${compact ? "py-3 text-base" : "py-2.5 text-sm"}`} disabled={isUploading} 
                  />
                </div>
              </div>
              {selectedReturn && (
                <div className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 font-bold text-emerald-900"><Link2 size={18} /> Đã liên kết đơn trả hàng hoàn tiền</div>
                      <div className="text-xs font-medium text-emerald-800 mt-1">
                        {selectedReturn.platform_name || 'Chưa rõ sàn'}{returnTypeLabel(selectedReturn) ? ` · ${returnTypeLabel(selectedReturn)}` : ''} · Đơn gốc {selectedReturn.original_ecom_order_id || '—'}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-xs font-bold uppercase tracking-wide text-emerald-700 flex items-center justify-end gap-1"><WalletCards size={14} /> Tiền hoàn</div>
                      <div className="text-xl font-black text-emerald-950">{formatVnd(selectedReturn.amount)}</div>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2 text-xs font-bold">
                    <span className="rounded-full bg-white border border-emerald-200 px-3 py-1 text-emerald-800">Nhanh: {returnStatusLabel(selectedReturn)}</span>
                    {selectedReturn.ecom_status_name && <span className="rounded-full bg-white border border-emerald-200 px-3 py-1 text-emerald-800">Sàn: {selectedReturn.ecom_status_name}</span>}
                    {selectedReturn.reason_name && <span className="rounded-full bg-white border border-emerald-200 px-3 py-1 text-slate-700">Lý do: {selectedReturn.reason_name}</span>}
                  </div>
                  {returnProducts(selectedReturn).length > 0 && (
                    <div className="mt-3 grid gap-2 sm:grid-cols-2">
                      {returnProducts(selectedReturn).map((product) => (
                        <div key={product.key} className="rounded-xl bg-white border border-emerald-100 px-3 py-2 flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-sm font-bold text-slate-800 line-clamp-2">{product.name}</div>
                            {product.sku && <div className="text-xs font-mono text-slate-500 mt-0.5">{product.sku}</div>}
                          </div>
                          <div className="shrink-0 text-right text-xs font-bold text-slate-700">×{product.quantity}{product.price !== null && <span className="block text-slate-500 mt-0.5">{formatVnd(product.price)}</span>}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {!selectedReturn && returnLookupState === 'not-found' && (
                <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-800 flex gap-2">
                  <AlertTriangle size={18} className="shrink-0" /> Chưa tìm thấy mã này trong dữ liệu trả hàng hoàn tiền. Kiểm tra lại mã; nếu dữ liệu chưa đồng bộ vẫn upload thủ công được.
                </div>
              )}
              {!selectedReturn && returnLookupState === 'duplicate' && (
                <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-bold text-amber-800 flex gap-2">
                  <AlertTriangle size={18} className="shrink-0" /> Mã trả đang trùng nhiều yêu cầu hoàn tiền, hãy chọn đúng đơn trong danh sách gợi ý.
                </div>
              )}
            </div>

            <hr className="border-slate-100" />

            {/* BƯỚC 2: CHỌN SẢN PHẨM KHIẾU NẠI */}
            <div>
              <h3 className="text-sm font-bold text-slate-700 uppercase flex items-center gap-2 mb-4">
                <Box size={18} /> 2. Sản phẩm khiếu nại <span className="text-slate-400 font-medium normal-case text-xs">(Không bắt buộc)</span>
              </h3>
              
              <div className="relative" ref={searchDropdownRef}>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                    {isSearchingProduct ? <Loader2 size={18} className="animate-spin text-slate-400" /> : <Search size={18} className="text-slate-400" />}
                  </div>
                  <input
                    type="text"
                    value={productSearch}
                    onChange={(e) => handleSearchProduct(e.target.value)}
                    onFocus={() => { if(productSearch) handleSearchProduct(productSearch) }}
                    placeholder="Gõ mã hoặc tên sản phẩm để tra cứu..."
                    className="w-full pl-10 pr-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-medium outline-none focus:border-indigo-500 focus:bg-white transition-all"
                  />
                </div>

                {/* Dropdown Kết quả */}
                {productResults.length > 0 && (
                  <div className="absolute z-10 w-full mt-2 bg-white border border-slate-200 rounded-xl shadow-xl max-h-60 overflow-y-auto overflow-hidden">
                    {productResults.map((prod, idx) => (
                      <div 
                        key={idx} 
                        onClick={() => addProduct(prod)}
                        className="px-4 py-3 hover:bg-indigo-50 cursor-pointer border-b border-slate-100 last:border-0 flex justify-between items-center group"
                      >
                        <div>
                          <p className="text-sm font-bold text-slate-800 line-clamp-1">{prod.product_name}</p>
                          <p className="text-xs font-medium text-slate-500 mt-0.5">{prod.product_code}</p>
                        </div>
                        <Plus size={18} className="text-indigo-500 opacity-0 group-hover:opacity-100 transition-opacity" />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Danh sách đã chọn */}
              {selectedProducts.length > 0 && (
                <div className={`mt-4 grid grid-cols-1 gap-3 ${compact ? "" : "md:grid-cols-2"}`}>
                  {selectedProducts.map((prod, idx) => (
                    <div key={idx} className="flex items-center justify-between p-3 bg-white border border-slate-200 rounded-xl shadow-sm">
                      <div className="flex-1 pr-3">
                        <p className="text-xs font-bold text-slate-800 line-clamp-2 leading-tight mb-1">{prod.product_name}</p>
                        <p className="text-xs text-slate-500 font-mono bg-slate-100 inline-block px-1.5 py-0.5 rounded">{prod.product_code}</p>
                      </div>
                      <div className="flex items-center gap-3 border-l border-slate-100 pl-3">
                        <div className="flex items-center bg-slate-50 rounded-lg border border-slate-200 overflow-hidden">
                          <button type="button" onClick={() => updateQuantity(prod.product_code, -1)} className="p-1.5 text-slate-500 hover:bg-slate-200 hover:text-slate-700 transition-colors">
                            <Minus size={14} />
                          </button>
                          <span className="w-8 text-center text-sm font-bold text-slate-800 select-none">{prod.quantity}</span>
                          <button type="button" onClick={() => updateQuantity(prod.product_code, 1)} className="p-1.5 text-slate-500 hover:bg-slate-200 hover:text-slate-700 transition-colors">
                            <Plus size={14} />
                          </button>
                        </div>
                        <button type="button" onClick={() => removeProduct(prod.product_code)} className="p-2 text-rose-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors">
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <hr className="border-slate-100" />

            {/* BƯỚC 3: UPLOAD VIDEO */}
            <div>
              <h3 className="text-sm font-bold text-slate-700 uppercase flex items-center gap-2 mb-4">
                <Video size={18} /> 3. File Video Lưu Trữ
              </h3>
              
              <div className={compact ? "grid grid-cols-1 gap-4" : "grid grid-cols-1 md:grid-cols-2 gap-6"}>
                
                {/* Khu vực Video Đóng Hàng */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-2">Video đóng hàng</label>
                  {!packingVideo ? (
                    <div 
                      className="border-2 border-dashed border-slate-300 rounded-2xl p-6 text-center hover:bg-slate-50 transition-colors cursor-pointer flex flex-col items-center justify-center h-40" 
                      onClick={() => packingInputRef.current?.click()}
                    >
                      <input type="file" accept="video/*" className="hidden" ref={packingInputRef} onChange={(e) => handleFileChange(e, 'packing')} />
                      <div className="p-3 bg-blue-50 text-blue-500 rounded-full mb-3">
                        <FileVideo size={24} />
                      </div>
                      <p className="text-sm font-bold text-slate-600">Chọn hoặc quay video đóng hàng</p>
                      <p className="text-xs font-medium text-slate-400 mt-1">MP4, MOV (Tối đa 500MB)</p>
                    </div>
                  ) : (
                    <div className="flex flex-col justify-center h-40 bg-blue-50/50 border border-blue-200 p-4 rounded-2xl relative group">
                      <div className="absolute top-2 right-2">
                        <button onClick={() => removeFile('packing')} disabled={isUploading} className="p-1.5 bg-white text-slate-400 hover:text-red-500 rounded-full shadow-sm">
                          <X size={16} />
                        </button>
                      </div>
                      <div className="flex flex-col items-center text-center gap-2">
                        <CheckCircle2 size={32} className="text-blue-500" />
                        <div>
                          <p className="text-sm font-bold text-slate-800 line-clamp-1 break-all">{packingVideo.name}</p>
                          <p className="text-xs font-medium text-slate-500">{(packingVideo.size / 1024 / 1024).toFixed(2)} MB{uploadProgress.packing !== null ? ` · Đã upload ${uploadProgress.packing}%` : ""}</p>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Khu vực Video Bóc Hoàn */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-2">Video bóc hoàn</label>
                  {!returnVideo ? (
                    <div 
                      className="border-2 border-dashed border-slate-300 rounded-2xl p-6 text-center hover:bg-slate-50 transition-colors cursor-pointer flex flex-col items-center justify-center h-40" 
                      onClick={() => returnInputRef.current?.click()}
                    >
                      <input type="file" accept="video/*" className="hidden" ref={returnInputRef} onChange={(e) => handleFileChange(e, 'return')} />
                      <div className="p-3 bg-rose-50 text-rose-500 rounded-full mb-3">
                        <FileVideo size={24} />
                      </div>
                      <p className="text-sm font-bold text-slate-600">Chọn hoặc quay video bóc hoàn</p>
                      <p className="text-xs font-medium text-slate-400 mt-1">MP4, MOV (Tối đa 500MB)</p>
                    </div>
                  ) : (
                    <div className="flex flex-col justify-center h-40 bg-rose-50/50 border border-rose-200 p-4 rounded-2xl relative group">
                      <div className="absolute top-2 right-2">
                        <button onClick={() => removeFile('return')} disabled={isUploading} className="p-1.5 bg-white text-slate-400 hover:text-red-500 rounded-full shadow-sm">
                          <X size={16} />
                        </button>
                      </div>
                      <div className="flex flex-col items-center text-center gap-2">
                        <CheckCircle2 size={32} className="text-rose-500" />
                        <div>
                          <p className="text-sm font-bold text-slate-800 line-clamp-1 break-all">{returnVideo.name}</p>
                          <p className="text-xs font-medium text-slate-500">{(returnVideo.size / 1024 / 1024).toFixed(2)} MB{uploadProgress.return !== null ? ` · Đã upload ${uploadProgress.return}%` : ""}</p>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

              </div>
            </div>

            {lastUpload && (
              <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 space-y-3">
                <div className="flex items-center gap-2 font-bold text-emerald-800">
                  <CheckCircle2 size={19} /> Đã upload khiếu nại {lastUpload.hvc_code}
                </div>
                <div className="text-xs font-medium text-emerald-700">Mở hoặc copy link thư mục mã đơn và từng video:</div>
                <ComplaintDriveLinks item={lastUpload} compact={compact} />
              </div>
            )}

            {/* ACTION UPLOAD */}
            <div className="pt-4 border-t border-slate-100">
              <button
                onClick={handleSubmit}
                disabled={isUploading || (!packingVideo && !returnVideo)}
                className="w-full bg-slate-700 hover:bg-slate-800 text-white font-bold py-3.5 rounded-xl flex items-center justify-center gap-2 disabled:bg-slate-300 transition-all shadow-sm"
              >
                {isUploading ? <Loader2 size={18} className="animate-spin" /> : <UploadCloud size={18} />}
                {isUploading ? 'Hệ thống đang xử lý, vui lòng không tắt trang...' : 'Tải lên & Lưu hệ thống'}
              </button>
            </div>

          </div>

          {compact && (
            <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-bold text-slate-800 uppercase">Khiếu nại gần đây</h3>
                <button type="button" onClick={fetchRecentComplaints} disabled={recentLoading} className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 disabled:opacity-50">
                  {recentLoading ? 'Đang tải...' : 'Làm mới'}
                </button>
              </div>
              {recentError && <div className="text-sm font-medium text-red-600">{recentError}</div>}
              {!recentLoading && !recentError && recentComplaints.length === 0 && (
                <div className="text-sm text-slate-500 py-4 text-center">Chưa có khiếu nại nào.</div>
              )}
              {recentComplaints.map((item) => (
                <div key={item.id} className="border border-slate-200 rounded-2xl p-3 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 break-all">{item.hvc_code || item.nhanh_id || `Khiếu nại #${item.id}`}</div>
                      {item.nhanh_id && item.hvc_code && <div className="text-xs text-slate-500 mt-0.5">ID Nhanh: {item.nhanh_id}</div>}
                    </div>
                    <div className="shrink-0 text-xs font-medium text-slate-500 text-right">
                      {item.created_at ? new Date(item.created_at).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''}
                    </div>
                  </div>
                  <ComplaintDriveLinks item={item} compact />
                </div>
              ))}
            </div>
          )}
        </div>

        {/* CỘT TRẠNG THÁI & LOG */}
        <div className={compact ? "flex flex-col gap-3" : "lg:col-span-4 flex flex-col gap-6"}>
          
          {/* LƯU Ý */}
          <div className={`bg-amber-50 border border-amber-200 rounded-2xl shadow-sm ${compact ? "p-4" : "p-5"}`}>
            <h3 className="text-sm font-bold text-amber-800 flex items-center gap-2 mb-2">
              <AlertCircle size={18} /> Hướng dẫn & Lưu ý
            </h3>
            <ul className="text-xs font-medium text-amber-700 space-y-2 list-disc pl-4">
              <li>Mã ID Nhanh là thông tin quan trọng nhất để đồng bộ, vui lòng nhập chính xác.</li>
              <li>Có thể gõ tên hoặc mã sản phẩm để hệ thống tự động gọi dữ liệu từ kho.</li>
              <li>Video được lưu theo cấu trúc ngày tạo / mã vận đơn trả trên Google Drive; cùng ngày dùng chung thư mục ngày.</li>
            </ul>
          </div>

          {/* BOX LOG TERMINAL */}
          <div className={`bg-slate-900 border border-slate-800 rounded-2xl shadow-sm overflow-hidden flex flex-col flex-1 ${compact ? "min-h-[180px]" : "min-h-[300px]"}`}>
            <div className="p-3 bg-slate-800 text-xs font-bold text-slate-400 uppercase tracking-wider shrink-0 flex items-center gap-2">
              <Settings size={14} /> Trạng thái tiến trình
            </div>
            <div className="p-4 overflow-y-auto flex-1 space-y-2 font-mono text-xs bg-slate-950">
              {logs.length === 0 ? (
                <div className="text-slate-600 h-full flex items-center justify-center">Chưa có tiến trình nào...</div>
              ) : (
                logs.map((log, idx) => (
                  <div key={idx} className={`flex items-start gap-2 ${
                    log.type === 'error' ? 'text-rose-400' : 
                    log.type === 'success' ? 'text-emerald-400' : 
                    log.type === 'warning' ? 'text-amber-400' : 'text-blue-300'
                  }`}>
                    <span className="shrink-0 opacity-50">[{log.time.toLocaleTimeString('vi-VN')}]</span>
                    <span className="break-words">{log.message}</span>
                  </div>
                ))
              )}
            </div>
          </div>

        </div>

      </div>
    </div>
  );
}