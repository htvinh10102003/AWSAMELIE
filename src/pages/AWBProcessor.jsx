import React, { useState, useRef, useEffect } from 'react';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import * as pdfjsLib from 'pdfjs-dist';
import Papa from 'papaparse'; 

pdfjsLib.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjsLib.version}/build/pdf.worker.min.mjs`;

import { BrowserMultiFormatReader } from '@zxing/library';
import { supabase } from '../lib/supabase';
import { orderSortKey } from '../lib/printSort';
import { 
  FileText, UploadCloud, Settings, Download, Loader2, 
  LayoutTemplate, X, MousePointerClick, Maximize, FileSpreadsheet, Printer, Database, ScanLine
} from 'lucide-react';

const codeReader = new BrowserMultiFormatReader();

export default function AWBProcessor() {
  const [file, setFile] = useState(null);
  
  // Tùy chọn chế độ quét (Mặc định HVC, Shopee, TikTok)
  const [scanMode, setScanMode] = useState('default');
  
  // State cho file Danh sách đơn hàng (chèn vào AWB)
  const [csvFile, setCsvFile] = useState(null);
  const [csvOrders, setCsvOrders] = useState(null); 
  
  // State cho file Cập nhật Mã đơn HVC vào Database
  const [trackingCsvFile, setTrackingCsvFile] = useState(null);
  const [trackingUpdates, setTrackingUpdates] = useState([]); 
  const [isUpdatingDB, setIsUpdatingDB] = useState(false);
  
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [downloadUrl, setDownloadUrl] = useState(null);
  const [logs, setLogs] = useState([]);
  
  // Trạng thái cho hệ thống Preview
  const [previewImg, setPreviewImg] = useState(null);
  const [pdfDim, setPdfDim] = useState({ width: 0, height: 0 }); 
  const [previewScale, setPreviewScale] = useState(1);
  const previewContainerRef = useRef(null);

  // Cấu hình linh hoạt
  const [config, setConfig] = useState({
    x: 8,
    y: 218,
    boxWidth: 156,
    fontSize: 8,
    lineHeight: 10,
    textFormat: '{product} x{qty} · {location}',
    autoFillEmptyRows: true, 
    optimizeName: false,
    autoPrint: false,
    sortPages: (() => { try { return localStorage.getItem('wms_awb_sort_pages') === '1'; } catch (e) { return false; } })()
  });

  const fileInputRef = useRef(null);
  const csvInputRef = useRef(null);
  const trackingCsvInputRef = useRef(null);

  // Dữ liệu giả lập cho Preview
  const mockProducts = [
    { product_name: 'CLAIRE 412 - Màu da đậm - S', location_code: 'KỆ A1', qty: '1' },
    { product_name: 'QUẦN MẪU 02 - L', location_code: 'KỆ B2', qty: '2' }
  ];

  // ==========================================
  // LẮNG NGHE KÍCH THƯỚC CONTAINER ĐỂ SCALE CHUẨN XÁC
  // ==========================================
  useEffect(() => {
    if (!previewContainerRef.current || pdfDim.width === 0) return;
    const resizeObserver = new ResizeObserver((entries) => {
      for (let entry of entries) {
        const currentScale = entry.contentRect.width / pdfDim.width;
        setPreviewScale(currentScale);
      }
    });
    resizeObserver.observe(previewContainerRef.current);
    return () => resizeObserver.disconnect();
  }, [pdfDim.width]);

  // ==========================================
  // HỆ THỐNG LOG
  // ==========================================
  const addLog = (message, type = 'info') => {
    setLogs(prev => [...prev, { message, type, time: new Date() }]);
  };

  // ==========================================
  // XỬ LÝ UPLOAD PDF & TẠO PREVIEW
  // ==========================================
  const handleFileChange = async (e) => {
    if (e.target.files && e.target.files.length > 0) {
      const selectedFile = e.target.files[0];
      setFile(selectedFile);
      setDownloadUrl(null);
      setLogs([]);
      setProgress({ current: 0, total: 0 });
      addLog(`Đã tải PDF: ${selectedFile.name}`, 'info');

      try {
        const arrayBuffer = await selectedFile.arrayBuffer();
        const pdfjsDoc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
        const page = await pdfjsDoc.getPage(1);
        const viewport = page.getViewport({ scale: 1.5 });
        setPdfDim({ width: viewport.width / 1.5, height: viewport.height / 1.5 });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
        
        setPreviewImg(canvas.toDataURL('image/jpeg', 0.8));
        addLog(`Đã tạo preview thành công. Click vào ảnh để chọn vị trí in!`, 'success');
      } catch (err) {
        addLog(`Lỗi tạo preview: ${err.message}`, 'error');
      }
    }
  };

  const removeFile = () => {
    setFile(null);
    setPreviewImg(null);
    setDownloadUrl(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // ==========================================
  // TẢI FILE CSV MẪU (DANH SÁCH ĐƠN HÀNG)
  // ==========================================
  const downloadSampleCSV = () => {
    const csvContent = "ID,Mã sản phẩm,Số lượng,Mã đối chiếu (HVC hoặc Mã Đơn)\n"
                     + "834366779,26AD2-JU488P-WH-S,1,SPXVN060413516178\n"
                     + ",26AD2-JU488P-WH-M,2,\n"
                     + "834366780,CLAIRE 412 - Màu da đậm - S,1,SPXVN060413516179";
                     
    const blob = new Blob([new Uint8Array([0xEF, 0xBB, 0xBF]), csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.setAttribute("download", "Mau_Danh_Sach_Don_Hang.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    addLog(`Đã tải file CSV mẫu (Danh sách đơn hàng)`, 'info');
  };

  // ==========================================
  // TẢI FILE CSV MẪU (CẬP NHẬT MÃ HVC)
  // ==========================================
  const downloadTrackingSampleCSV = () => {
    const csvContent = "ID đơn hàng,Mã đơn HVC\n"
                     + "834366779,SPXVN060413516178\n"
                     + "834366780,SPXVN060413516179";
                     
    const blob = new Blob([new Uint8Array([0xEF, 0xBB, 0xBF]), csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.setAttribute("download", "Mau_Cap_Nhat_Ma_HVC.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    addLog(`Đã tải file CSV mẫu (Cập nhật mã HVC)`, 'info');
  };

  // ==========================================
  // XỬ LÝ UPLOAD DANH SÁCH ĐƠN HÀNG (CSV)
  // ==========================================
  const handleCsvChange = (e) => {
    if (e.target.files && e.target.files.length > 0) {
      const selectedFile = e.target.files[0];
      setCsvFile(selectedFile);
      
      Papa.parse(selectedFile, {
        header: false,
        skipEmptyLines: true,
        complete: (results) => {
          const rows = results.data;
          let startIndex = 0;
          
          if (rows[0] && (String(rows[0][0]).toLowerCase().includes('id') || String(rows[0][1]).toLowerCase().includes('mã'))) {
            startIndex = 1;
          }

          const orders = {};
          let currentId = '';
          let currentTracking = '';

          for (let i = startIndex; i < rows.length; i++) {
            const row = rows[i];
            let id = row[0]?.trim();
            let product = row[1]?.trim();
            let qty = row[2]?.trim();
            let tracking = row[3]?.trim();

            if (config.autoFillEmptyRows) {
              if (id) currentId = id; else id = currentId;
              if (tracking) currentTracking = tracking; else tracking = currentTracking;
            }

            if (tracking && product) {
              if (!orders[tracking]) orders[tracking] = [];
              orders[tracking].push({
                product_name: product,
                qty: qty || '1',
                location_code: '' 
              });
            }
          }
          
          setCsvOrders(orders);
          addLog(`Đã nạp CSV: Nhận diện được ${Object.keys(orders).length} mã đối chiếu`, 'success');
        },
        error: (error) => {
          addLog(`Lỗi đọc CSV: ${error.message}`, 'error');
        }
      });
    }
  };

  const removeCsv = () => {
    setCsvFile(null);
    setCsvOrders(null);
    if (csvInputRef.current) csvInputRef.current.value = '';
    addLog(`Đã gỡ bỏ file danh sách đơn hàng. Hệ thống sẽ lọc từ Database.`, 'info');
  };

  // ==========================================
  // XỬ LÝ UPLOAD & CẬP NHẬT MÃ HVC VÀO DATABASE
  // ==========================================
  const handleTrackingCsvChange = (e) => {
    if (e.target.files && e.target.files.length > 0) {
      const selectedFile = e.target.files[0];
      setTrackingCsvFile(selectedFile);
      
      Papa.parse(selectedFile, {
        header: false,
        skipEmptyLines: true,
        complete: (results) => {
          const rows = results.data;
          let startIndex = 0;
          
          // Kiểm tra dòng tiêu đề
          if (rows[0] && (String(rows[0][0]).toLowerCase().includes('id') || String(rows[0][1]).toLowerCase().includes('mã'))) {
            startIndex = 1;
          }

          const updates = [];
          for (let i = startIndex; i < rows.length; i++) {
            const id = rows[i][0]?.trim();
            const tracking_code = rows[i][1]?.trim();
            
            if (id && tracking_code) {
              updates.push({ id, tracking_code });
            }
          }
          
          setTrackingUpdates(updates);
          addLog(`Đã nạp CSV Cập nhật HVC: Tìm thấy ${updates.length} dòng hợp lệ`, 'success');
        },
        error: (error) => {
          addLog(`Lỗi đọc CSV Cập nhật HVC: ${error.message}`, 'error');
        }
      });
    }
  };

  const removeTrackingCsv = () => {
    setTrackingCsvFile(null);
    setTrackingUpdates([]);
    if (trackingCsvInputRef.current) trackingCsvInputRef.current.value = '';
  };

  const updateTrackingCodesInDB = async () => {
    if (!trackingUpdates.length) return;
    setIsUpdatingDB(true);
    addLog(`Bắt đầu cập nhật ${trackingUpdates.length} mã HVC vào Database...`, 'info');
    
    let successCount = 0;
    let errorCount = 0;

    try {
      // Xử lý theo batch để tránh quá tải
      const batchSize = 50;
      for (let i = 0; i < trackingUpdates.length; i += batchSize) {
        const batch = trackingUpdates.slice(i, i + batchSize);
        const promises = batch.map(item => 
          supabase
            .from('orders')
            .update({ carrier_code: item.tracking_code })
            .eq('id', item.id)
        );
        
        const results = await Promise.all(promises);
        results.forEach(res => {
          if (res.error) {
            console.error(res.error);
            errorCount++;
          } else {
            successCount++;
          }
        });
      }
      
      addLog(`Đã lưu xong vào DB: Thành công ${successCount}, Lỗi ${errorCount}`, successCount > 0 ? 'success' : 'warning');
      
    } catch (err) {
      addLog(`Lỗi hệ thống khi cập nhật DB: ${err.message}`, 'error');
    } finally {
      setIsUpdatingDB(false);
    }
  };

  // ==========================================
  // XỬ LÝ IN PDF TRỰC TIẾP TỪ TRÌNH DUYỆT
  // ==========================================
  const printPDF = (pdfUrl) => {
    if (!pdfUrl) return;
    addLog('Đang chuẩn bị lệnh in...', 'info');
    const iframe = document.createElement('iframe');
    iframe.style.display = 'none';
    iframe.src = pdfUrl;
    document.body.appendChild(iframe);
    
    iframe.onload = () => {
      setTimeout(() => {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
        addLog('Đã gửi lệnh in thành công', 'success');
      }, 500);
    };
  };

  const handlePreviewClick = (e) => {
    if (!previewContainerRef.current || !pdfDim.width) return;
    const rect = previewContainerRef.current.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;
    const scaleX = pdfDim.width / rect.width;
    const scaleY = pdfDim.height / rect.height;
    setConfig({
      ...config,
      x: Math.round(clickX * scaleX),
      y: Math.round(clickY * scaleY)
    });
  };

  const fetchOrderDetails = async (extractedCode) => {
    if (!extractedCode) return [];
    try {
      let rpcName = 'get_awb_products'; // RPC Mặc định tìm theo HVC
      let params = { p_tracking_code: extractedCode };

      // Nếu quét theo mã đơn Ecom (Shopee/TikTok), gọi RPC mới
      if (scanMode === 'shopee' || scanMode === 'tiktok') {
        rpcName = 'get_awb_products_by_ecom_id'; 
        params = { p_ecom_id: extractedCode };
      }

      const { data, error } = await supabase.rpc(rpcName, params);
      if (error) throw error;
      return data || [];
    } catch (err) {
      console.error(err);
      return [];
    }
  };

  const formatProductName = (name) => {
    if (!config.optimizeName) return name;
    const match = name.match(/\d+/);
    return match ? match[0] : name;
  };

  const processPDF = async () => {
    if (!file) return;
    setIsProcessing(true);
    setDownloadUrl(null);
    addLog(`Bắt đầu quét hàng loạt (Chế độ: ${scanMode})...`, 'info');

    try {
      const baseBuffer = await file.arrayBuffer();
      const bufferForPdfJs = baseBuffer.slice(0);
      const bufferForPdfLib = baseBuffer.slice(0);

      const pdfjsDoc = await pdfjsLib.getDocument({ data: bufferForPdfJs }).promise;
      const pdfLibDoc = await PDFDocument.load(bufferForPdfLib);
      pdfLibDoc.registerFontkit(fontkit);
      
      const fontUrl = '/Roboto-Bold.ttf';
      const fontResponse = await fetch(fontUrl);
      const fontBytes = await fontResponse.arrayBuffer();
      const font = await pdfLibDoc.embedFont(fontBytes);
      
      const totalPages = pdfjsDoc.numPages;
      setProgress({ current: 0, total: totalPages });

      const processedCodes = new Set();
      const pageProducts = new Map(); // trang (0-based) -> productsInfo, để xếp lại thứ tự
      const productsByCode = new Map();

      for (let i = 1; i <= totalPages; i++) {
        const pageJS = await pdfjsDoc.getPage(i);
        let targetCode = null;

        // 1. TRÍCH XUẤT TEXT DỰA TRÊN CHẾ ĐỘ CHỌN KÊNH BÁN
        try {
          const textContent = await pageJS.getTextContent();
          const fullText = textContent.items.map(item => item.str).join(' ');

          if (scanMode === 'shopee') {
            // Shopee: Mã đơn hàng (Thường 14-15 ký tự, bắt đầu bằng 6 số ngày tháng)
            const shopeeMatch = fullText.match(/Mã đơn hàng[:\s]*([A-Z0-9]{10,20})/i);
            if (shopeeMatch && shopeeMatch[1]) {
              targetCode = shopeeMatch[1].toUpperCase();
            } else {
              const fallback = fullText.match(/\b([0-9]{6}[A-Z0-9]{8,10})\b/);
              if (fallback) targetCode = fallback[1].toUpperCase();
            }
          } 
          else if (scanMode === 'tiktok') {
            // TikTok: Order ID (Thường 15-25 số)
            const tiktokMatch = fullText.match(/Order ID[:\s]*([0-9]{15,25})/i);
            if (tiktokMatch && tiktokMatch[1]) {
              targetCode = tiktokMatch[1];
            } else {
              const fallback = fullText.match(/\b([0-9]{15,25})\b/);
              if (fallback) targetCode = fallback[1];
            }
          } 
          else {
            // Mặc định: Tracking Code (Mã HVC)
            const trackingRegex = /(SPX[A-Z0-9]+|SPEVN[A-Z0-9]+|JT[0-9]+|VN[A-Z0-9]+|S[0-9A-Z]+\.[0-9A-Z\.]+|8[0-9]{9,20}|[A-Z0-9]{10,25})/g;
            let matches = fullText.match(trackingRegex);
            if (matches && matches.length > 0) {
              let uniqueMatches = [...new Set(matches)];
              const priorityPrefixes = ['SPX', 'SPEVN', 'JT', 'VN', 'S', '8'];
              uniqueMatches.sort((a, b) => {
                const aHasPrefix = priorityPrefixes.some(p => a.startsWith(p));
                const bHasPrefix = priorityPrefixes.some(p => b.startsWith(p));
                if (aHasPrefix && !bHasPrefix) return -1;
                if (!aHasPrefix && bHasPrefix) return 1;
                return b.length - a.length; 
              });
              targetCode = uniqueMatches[0].toUpperCase();
            }
          }
        } catch (e) {
          console.warn(`Lỗi đọc text trang ${i}:`, e);
        }

        // 2. FALLBACK BARCODE SCANNER (CHỈ ÁP DỤNG NẾU LÀ MÃ HVC)
        if (!targetCode && scanMode === 'default') {
          const scales = [2.0, 3.0, 1.5, 4.0];
          for (const scale of scales) {
            try {
              const viewport = pageJS.getViewport({ scale });
              const canvas = document.createElement('canvas');
              canvas.width = viewport.width; 
              canvas.height = viewport.height;
              await pageJS.render({ canvasContext: canvas.getContext('2d', { willReadFrequently: true }), viewport }).promise;
              const result = await codeReader.decodeFromCanvas(canvas);
              targetCode = result.getText();
              if (targetCode) break; 
            } catch (e) { }
          }
        }

        // 3. XỬ LÝ CHÈN PDF
        if (targetCode) {
          if (processedCodes.has(targetCode)) {
            addLog(`Trang ${i}: Bỏ qua mã [${targetCode}] do trùng lặp!`, 'warning');
            if (productsByCode.has(targetCode)) pageProducts.set(i - 1, productsByCode.get(targetCode));
            setProgress({ current: i, total: totalPages });
            continue;
          }
          processedCodes.add(targetCode);

          let productsInfo = [];
          if (csvOrders && csvOrders[targetCode]) {
            productsInfo = csvOrders[targetCode];
          } else {
            productsInfo = await fetchOrderDetails(targetCode);
          }
          productsByCode.set(targetCode, productsInfo);
          if (productsInfo.length > 0) pageProducts.set(i - 1, productsInfo);
          
          if (productsInfo.length > 0) {
            const pageLib = pdfLibDoc.getPage(i - 1);
            const padding = 6;
            let allLines = [];
            const safeBoxWidth = Number(config.boxWidth);
            const usableWidth = safeBoxWidth - (padding * 2);

            productsInfo.forEach(p => {
              const finalProductName = formatProductName(p.product_name || '');
              const rawString = config.textFormat
                .replace('{product}', finalProductName)
                .replace('{location}', p.location_code || 'Chưa có vị trí')
                .replace('{qty}', p.qty || '1');
              
              const words = rawString.split(' ');
              let currentLine = words[0] || '';
              
              for (let w = 1; w < words.length; w++) {
                const word = words[w];
                const width = font.widthOfTextAtSize(currentLine + " " + word, Number(config.fontSize));
                if (width < usableWidth) {
                  currentLine += " " + word;
                } else {
                  allLines.push(currentLine);
                  currentLine = word;
                }
              }
              if (currentLine) allLines.push(currentLine);
            });
            
            const boxHeight = (allLines.length * Number(config.lineHeight)) + (padding * 2);
            const pdfY_BottomLeft = pageLib.getHeight() - config.y - boxHeight;

            pageLib.drawRectangle({
              x: Number(config.x),
              y: pdfY_BottomLeft,
              width: safeBoxWidth,
              height: boxHeight,
              color: rgb(1, 1, 1),
            });

            let textY = pageLib.getHeight() - config.y - padding - Number(config.fontSize);
            allLines.forEach((textLine) => {
              pageLib.drawText(textLine, {
                x: Number(config.x) + padding,
                y: textY,
                size: Number(config.fontSize),
                font: font,
                color: rgb(0, 0, 0),
              });
              textY -= Number(config.lineHeight);
            });

            addLog(`Trang ${i}: [${targetCode}] - Chèn ${productsInfo.length} SP`, 'success');
          } else {
            addLog(`Trang ${i}: [${targetCode}] - Không có dữ liệu SP`, 'warning');
          }
        } else {
          addLog(`Trang ${i}: Không quét được ${scanMode === 'default' ? 'mã HVC' : 'Mã Đơn hàng/OrderID'}!`, 'error');
        }
        
        setProgress({ current: i, total: totalPages });
      }

      let outDoc = pdfLibDoc;
      if (config.sortPages && totalPages > 1) {
        // Xếp trang theo sản phẩm (gom mẫu/màu/size, đơn nhiều SP và
        // trang không có dữ liệu xuống cuối giữ thứ tự gốc).
        const indices = Array.from({ length: totalPages }, (_, idx) => idx);
        const keyOf = (idx) => {
          const products = pageProducts.get(idx);
          if (!products || products.length === 0) return [2, 1, '', '', '', 99, '', idx];
          const key = orderSortKey({ order_products: products.map((p) => ({ product_id: p.product_id ?? p.product_name, product_name: p.product_name, location_code: p.location_code })) });
          return [...key.slice(0, -1), idx];
        };
        indices.sort((a, b) => {
          const ka = keyOf(a); const kb = keyOf(b);
          for (let k = 0; k < ka.length; k += 1) {
            if (typeof ka[k] === 'string' && typeof kb[k] === 'string') {
              const c = ka[k].localeCompare(kb[k], 'vi', { numeric: true });
              if (c !== 0) return c;
            } else {
              if (ka[k] < kb[k]) return -1;
              if (ka[k] > kb[k]) return 1;
            }
          }
          return 0;
        });
        const sortedDoc = await PDFDocument.create();
        const copied = await sortedDoc.copyPages(pdfLibDoc, indices);
        copied.forEach((pg) => sortedDoc.addPage(pg));
        outDoc = sortedDoc;
        addLog('Đã sắp xếp lại thứ tự bill theo sản phẩm.', 'success');
      }
      const modifiedPdfBytes = await outDoc.save();
      const blob = new Blob([modifiedPdfBytes], { type: 'application/pdf' });
      const objectUrl = URL.createObjectURL(blob);
      setDownloadUrl(objectUrl);
      addLog(`Xử lý hoàn tất! File đã sẵn sàng.`, 'success');

      if (config.autoPrint) {
        printPDF(objectUrl);
      }

    } catch (error) {
      addLog(`Lỗi: ${error.message}`, 'error');
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="max-w-[1400px] mx-auto space-y-6 animate-fade-in pb-12 mt-8 font-sans">
      
      <div className="bg-white p-6 border border-slate-200 rounded-2xl shadow-sm flex items-center gap-4">
        <div className="p-3 bg-blue-50 text-blue-600 rounded-2xl shadow-sm border border-blue-100">
          <LayoutTemplate size={26} strokeWidth={2.5} />
        </div>
        <div>
          <h2 className="text-xl font-bold text-slate-800 uppercase tracking-wide">Chèn vị trí sản phẩm vào AWB</h2>
          <p className="text-xs text-slate-500 font-medium mt-1">Tự động lót nền trắng, quét mã và chèn vị trí hàng hóa</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        
        <div className="lg:col-span-5 flex flex-col gap-6">
          
          {/* UPLOAD KHU VỰC CHÍNH */}
          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden p-6 space-y-4">
            
            {/* 1. Upload PDF & CHỌN CHẾ ĐỘ QUÉT */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase mb-2">1. File PDF Vận Đơn (Bắt buộc)</label>
              
              {/* CỤM CHỌN KÊNH BÁN */}
              <div className="mb-4 flex flex-col gap-2 p-3 bg-slate-50 border border-slate-200 rounded-lg">
                <p className="text-xs font-bold text-slate-500 uppercase flex items-center gap-1"><ScanLine size={14}/> Đối tượng quét trên bill:</p>
                <div className="flex gap-4">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="radio" name="scanMode" value="default" checked={scanMode === 'default'} onChange={(e) => setScanMode(e.target.value)} className="w-4 h-4 text-blue-600 focus:ring-blue-500" />
                    <span className="text-sm font-medium text-slate-700">Mã HVC</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="radio" name="scanMode" value="shopee" checked={scanMode === 'shopee'} onChange={(e) => setScanMode(e.target.value)} className="w-4 h-4 text-orange-500 focus:ring-orange-500" />
                    <span className="text-sm font-medium text-slate-700">Đơn Shopee</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="radio" name="scanMode" value="tiktok" checked={scanMode === 'tiktok'} onChange={(e) => setScanMode(e.target.value)} className="w-4 h-4 text-black focus:ring-black" />
                    <span className="text-sm font-medium text-slate-700">Đơn TikTok</span>
                  </label>
                </div>
              </div>

              {!file ? (
                <div 
                  className="border-2 border-dashed border-slate-300 rounded-xl p-6 text-center hover:bg-slate-50 transition-colors cursor-pointer" 
                  onClick={() => fileInputRef.current?.click()}
                >
                  <input type="file" accept="application/pdf" className="hidden" ref={fileInputRef} onChange={handleFileChange} />
                  <UploadCloud size={28} className="text-slate-400 mx-auto mb-2" />
                  <p className="text-sm font-bold text-slate-600">Tải lên file PDF vận đơn</p>
                </div>
              ) : (
                <div className="flex justify-between items-center bg-blue-50/50 border border-blue-100 p-3 rounded-xl">
                  <div className="flex items-center gap-3">
                    <FileText size={20} className="text-blue-500" />
                    <div>
                      <p className="text-sm font-bold text-slate-800 truncate w-48">{file.name}</p>
                      <p className="text-xs text-slate-500">{(file.size / 1024 / 1024).toFixed(2)} MB</p>
                    </div>
                  </div>
                  <button onClick={removeFile} disabled={isProcessing} className="p-2 text-slate-400 hover:text-red-500">
                    <X size={20} />
                  </button>
                </div>
              )}
            </div>

            {/* 2. Upload CSV Danh sách SP chèn */}
            <div className="pt-2 border-t border-slate-100">
              <div className="flex justify-between items-center mb-2">
                <label className="block text-xs font-bold text-slate-700 uppercase">
                  2. File Sản phẩm chèn vào PDF <span className="text-slate-400 font-normal text-xs">(Tuỳ chọn)</span>
                </label>
                <button onClick={downloadSampleCSV} className="text-xs font-bold text-blue-500 hover:text-blue-700 hover:underline">
                  Tải mẫu CSV
                </button>
              </div>
              
              {!csvFile ? (
                <div 
                  className="border-2 border-dashed border-slate-300 rounded-xl p-4 text-center hover:bg-slate-50 transition-colors cursor-pointer" 
                  onClick={() => csvInputRef.current?.click()}
                >
                  <input type="file" accept=".csv" className="hidden" ref={csvInputRef} onChange={handleCsvChange} />
                  <div className="flex items-center justify-center gap-2">
                    <FileSpreadsheet size={20} className="text-slate-400" />
                    <p className="text-sm font-bold text-slate-600">Upload CSV (ID, Mã SP, SL, Mã đối chiếu)</p>
                  </div>
                </div>
              ) : (
                <div className="flex justify-between items-center bg-green-50/50 border border-green-100 p-3 rounded-xl">
                  <div className="flex items-center gap-3">
                    <FileSpreadsheet size={20} className="text-green-500" />
                    <div>
                      <p className="text-sm font-bold text-slate-800 truncate w-48">{csvFile.name}</p>
                      <p className="text-xs text-slate-500">{csvOrders ? `${Object.keys(csvOrders).length} đơn hàng` : 'Đang xử lý...'}</p>
                    </div>
                  </div>
                  <button onClick={removeCsv} disabled={isProcessing} className="p-2 text-slate-400 hover:text-red-500">
                    <X size={20} />
                  </button>
                </div>
              )}
            </div>

            {/* 3. Upload CSV Cập nhật Mã HVC vào Database */}
            <div className="pt-2 border-t border-slate-100">
              <div className="flex justify-between items-center mb-2">
                <label className="block text-xs font-bold text-slate-700 uppercase">
                  3. Cập nhật mã HVC vào Database <span className="text-slate-400 font-normal text-xs">(Tuỳ chọn)</span>
                </label>
                <button onClick={downloadTrackingSampleCSV} className="text-xs font-bold text-purple-500 hover:text-purple-700 hover:underline">
                  Tải mẫu CSV
                </button>
              </div>
              
              {!trackingCsvFile ? (
                <div 
                  className="border-2 border-dashed border-slate-300 rounded-xl p-4 text-center hover:bg-purple-50 transition-colors cursor-pointer" 
                  onClick={() => trackingCsvInputRef.current?.click()}
                >
                  <input type="file" accept=".csv" className="hidden" ref={trackingCsvInputRef} onChange={handleTrackingCsvChange} />
                  <div className="flex items-center justify-center gap-2">
                    <Database size={20} className="text-slate-400" />
                    <p className="text-sm font-bold text-slate-600">Upload CSV (ID đơn hàng, Mã HVC)</p>
                  </div>
                </div>
              ) : (
                <div className="bg-purple-50 border border-purple-200 p-3 rounded-xl space-y-3">
                  <div className="flex justify-between items-center">
                    <div className="flex items-center gap-3">
                      <Database size={20} className="text-purple-500" />
                      <div>
                        <p className="text-sm font-bold text-slate-800 truncate w-48">{trackingCsvFile.name}</p>
                        <p className="text-xs text-slate-500">Sẵn sàng cập nhật {trackingUpdates.length} dòng</p>
                      </div>
                    </div>
                    <button onClick={removeTrackingCsv} disabled={isUpdatingDB} className="p-2 text-slate-400 hover:text-red-500">
                      <X size={20} />
                    </button>
                  </div>
                  
                  <button 
                    onClick={updateTrackingCodesInDB} 
                    disabled={isUpdatingDB || trackingUpdates.length === 0}
                    className="w-full bg-purple-600 hover:bg-purple-700 disabled:bg-purple-300 text-white font-bold py-2 px-4 rounded-lg flex items-center justify-center gap-2 text-sm transition-all"
                  >
                    {isUpdatingDB ? <Loader2 size={16} className="animate-spin" /> : <Database size={16} />}
                    {isUpdatingDB ? 'Đang lưu vào DB...' : 'Lưu vào Database ngay'}
                  </button>
                </div>
              )}
            </div>

            {/* ACTION CHÍNH */}
            <div className="pt-4 border-t border-slate-100">
              <button
                onClick={processPDF}
                disabled={!file || isProcessing}
                className="w-full bg-slate-700 hover:bg-slate-800 text-white font-bold py-3 rounded-xl flex items-center justify-center gap-2 disabled:bg-slate-300 transition-all shadow-sm"
              >
                {isProcessing ? <Loader2 size={18} className="animate-spin" /> : <LayoutTemplate size={18} />}
                {isProcessing ? `Đang xử lý PDF ${progress.current}/${progress.total}` : 'Bắt đầu Xử Lý PDF'}
              </button>
              
              {/* CỤM NÚT IN VÀ TẢI SAU KHI XỬ LÝ */}
              {downloadUrl && !isProcessing && (
                <div className="flex gap-2 mt-3">
                  <button 
                    onClick={() => printPDF(downloadUrl)}
                    className="flex-1 bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 font-bold py-3 rounded-xl flex items-center justify-center gap-2 transition-all"
                  >
                    <Printer size={18} /> In PDF
                  </button>
                  <a 
                    href={downloadUrl} 
                    download={`AWB_Hoan_Thanh.pdf`} 
                    className="flex-1 bg-green-50 hover:bg-green-100 text-green-700 border border-green-200 font-bold py-3 rounded-xl flex items-center justify-center gap-2 transition-all"
                  >
                    <Download size={18} /> Tải Xuất PDF
                  </a>
                </div>
              )}
            </div>
          </div>

          {/* BOX CẤU HÌNH & HIỂN THỊ */}
          <div className="bg-gradient-to-br from-white to-slate-50 border border-slate-200 rounded-2xl shadow-sm p-6">
            <h3 className="text-sm font-bold text-slate-700 uppercase flex items-center gap-2 mb-4">
              <Settings size={18} /> Cấu hình xử lý & Hiển thị
            </h3>
            
            <div className="space-y-4">
              <div className="flex flex-col gap-2 p-3 bg-white border border-slate-200 rounded-lg">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input 
                    type="checkbox" 
                    checked={config.autoFillEmptyRows}
                    onChange={(e) => setConfig({...config, autoFillEmptyRows: e.target.checked})}
                    className="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500"
                  />
                  <span className="text-sm font-medium text-slate-700">Tự động lặp lại ID & Mã HVC cho các dòng trống phía dưới</span>
                </label>
                
                <label className="flex items-center gap-2 cursor-pointer">
                  <input 
                    type="checkbox" 
                    checked={config.optimizeName}
                    onChange={(e) => setConfig({...config, optimizeName: e.target.checked})}
                    className="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500"
                  />
                  <span className="text-sm font-medium text-slate-700">Rút gọn tên sản phẩm (Chỉ lấy mã số)</span>
                </label>
                
                <label className="flex items-center gap-2 cursor-pointer">
                  <input 
                    type="checkbox" 
                    checked={config.sortPages}
                    onChange={(e) => { setConfig({...config, sortPages: e.target.checked}); try { localStorage.setItem('wms_awb_sort_pages', e.target.checked ? '1' : '0'); } catch (err) { /* bỏ qua */ } }}
                    className="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500"
                  />
                  <span className="text-sm font-medium text-slate-700">Sắp xếp lại thứ tự bill theo sản phẩm (gom mẫu/màu/size)</span>
                </label>

                <hr className="my-1 border-slate-100" />
                
                <label className="flex items-center gap-2 cursor-pointer">
                  <input 
                    type="checkbox" 
                    checked={config.autoPrint}
                    onChange={(e) => setConfig({...config, autoPrint: e.target.checked})}
                    className="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500"
                  />
                  <span className="text-sm font-bold text-amber-600">Tự động mở cửa sổ IN sau khi hoàn tất xử lý PDF</span>
                </label>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1">
                  Định dạng hiển thị <span className="font-normal text-slate-400">({'{product}'}, {'{location}'}, {'{qty}'})</span>
                </label>
                <input 
                  type="text" 
                  value={config.textFormat} 
                  onChange={e => setConfig({...config, textFormat: e.target.value})} 
                  className="w-full px-3 py-2 border rounded-lg text-sm outline-none focus:border-blue-500 font-mono" 
                  placeholder="VD: {product} x{qty} - {location}"
                />
              </div>

              <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-500 mb-1">X (pt)</label>
                  <input type="number" value={config.x} onChange={e => setConfig({...config, x: e.target.value})} className="w-full px-3 py-2 border rounded-lg text-sm outline-none focus:border-blue-500" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 mb-1">Y từ trên (pt)</label>
                  <input type="number" value={config.y} onChange={e => setConfig({...config, y: e.target.value})} className="w-full px-3 py-2 border rounded-lg text-sm outline-none focus:border-blue-500" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 mb-1">Chiều rộng khung</label>
                  <input type="number" value={config.boxWidth} onChange={e => setConfig({...config, boxWidth: e.target.value})} className="w-full px-3 py-2 border rounded-lg text-sm outline-none focus:border-blue-500" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 mb-1">Cỡ chữ</label>
                  <input type="number" value={config.fontSize} onChange={e => setConfig({...config, fontSize: e.target.value})} className="w-full px-3 py-2 border rounded-lg text-sm outline-none focus:border-blue-500" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 mb-1">Dãn dòng</label>
                  <input type="number" value={config.lineHeight} onChange={e => setConfig({...config, lineHeight: e.target.value})} className="w-full px-3 py-2 border rounded-lg text-sm outline-none focus:border-blue-500" />
                </div>
              </div>
            </div>
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-2xl shadow-sm overflow-hidden flex flex-col h-[200px]">
            <div className="p-3 bg-slate-800 text-xs font-bold text-slate-400 uppercase tracking-wider shrink-0">Trạng thái hệ thống</div>
            <div className="p-3 overflow-y-auto flex-1 space-y-1 font-mono text-xs">
              {logs.map((log, idx) => (
                <div key={idx} className={`flex items-start gap-1.5 ${log.type === 'error' ? 'text-red-400' : log.type === 'success' ? 'text-green-400' : log.type === 'warning' ? 'text-amber-400' : 'text-blue-300'}`}>
                  <span>[{log.time.toLocaleTimeString('vi-VN')}]</span>
                  <span>{log.message}</span>
                </div>
              ))}
            </div>
          </div>

        </div>

        {/* CỘT PREVIEW */}
        <div className="lg:col-span-7">
          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm h-full overflow-hidden flex flex-col">
            <div className="p-4 bg-slate-50 border-b border-slate-200 flex justify-between items-center shrink-0">
              <h3 className="text-sm font-bold text-slate-700 uppercase flex items-center gap-2">
                <Maximize size={16} /> Bản xem trước (Preview)
              </h3>
              <span className="text-xs font-bold text-blue-500 bg-blue-50 px-3 py-1 rounded-full flex items-center gap-1">
                <MousePointerClick size={14} /> Click vào ảnh để đổi vị trí
              </span>
            </div>
            
            <div className="p-6 flex-1 bg-slate-100 overflow-y-auto flex justify-center items-start">
              {!previewImg ? (
                <div className="text-slate-400 text-sm font-bold flex flex-col items-center justify-center h-full gap-3">
                  <LayoutTemplate size={48} className="opacity-20" />
                  Vui lòng tải file PDF lên để xem trước
                </div>
              ) : (
                <div 
                  ref={previewContainerRef}
                  className="relative bg-white shadow-xl cursor-crosshair group max-w-full"
                  onClick={handlePreviewClick}
                >
                  <img src={previewImg} alt="PDF Preview" className="max-w-full h-auto block select-none pointer-events-none" />
                  
                  <div 
                    className="absolute z-10 pointer-events-none transition-all"
                    style={{
                      left: `${(config.x / pdfDim.width) * 100}%`,
                      top: `${(config.y / pdfDim.height) * 100}%`,
                      width: `${config.boxWidth * previewScale}px`, 
                      transform: 'translate(0, 0)'
                    }}
                  >
                    <div 
                      className="bg-white border border-red-500 shadow-md p-[4px] break-words" 
                      style={{
                         fontSize: `${config.fontSize * previewScale}px`, 
                         lineHeight: `${config.lineHeight * previewScale}px`
                      }}
                    >
                      {mockProducts.map((p, idx) => (
                        <div key={idx} className="font-bold text-black" style={{ wordBreak: 'break-word' }}>
                          {config.textFormat
                            .replace('{product}', formatProductName(p.product_name))
                            .replace('{location}', p.location_code)
                            .replace('{qty}', p.qty)}
                        </div>
                      ))}
                    </div>
                    <div className="absolute top-0 left-0 w-2 h-2 bg-red-500 rounded-full -translate-x-1/2 -translate-y-1/2"></div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

      </div>
    </div>
  );
}