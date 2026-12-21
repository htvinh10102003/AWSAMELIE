import { useEffect, useRef, useState } from 'react';
import { Check, Copy, FolderOpen, Video } from 'lucide-react';
import { buildComplaintDriveCopyText, getComplaintDriveLinks } from '../lib/complaintDriveLinks';

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    if (!document.execCommand('copy')) throw new Error('copy failed');
  } finally {
    textarea.remove();
  }
}

const styles = {
  folder: 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100',
  packing: 'bg-blue-50 text-blue-600 border-blue-100 hover:bg-blue-100',
  return: 'bg-rose-50 text-rose-600 border-rose-100 hover:bg-rose-100',
};

export default function ComplaintDriveLinks({ item, compact = false, showCopyAll = true }) {
  const [copied, setCopied] = useState('');
  const [copyError, setCopyError] = useState('');
  const timerRef = useRef(null);
  const links = getComplaintDriveLinks(item || {});
  const copyAllText = buildComplaintDriveCopyText(item || {});

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const handleCopy = async (key, text) => {
    if (!text) return;
    try {
      await copyText(text);
      setCopied(key);
      setCopyError('');
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(''), 2500);
    } catch {
      setCopied('');
      setCopyError('Không copy được, hãy mở link rồi copy trên thanh địa chỉ.');
    }
  };

  return (
    <div className="w-full space-y-2">
      {links.map((link) => {
        const Icon = link.key === 'folder' ? FolderOpen : Video;
        return (
          <div key={link.key} className="flex gap-2">
            {link.url ? (
              <a
                href={link.url}
                target="_blank"
                rel="noreferrer"
                title={link.copyLabel}
                className={`flex-1 min-w-0 flex items-center justify-center gap-1.5 border font-bold transition-colors ${compact ? 'px-3 py-3 rounded-xl text-sm' : 'px-3 py-2 rounded-lg text-xs'} ${styles[link.key]}`}
              >
                <Icon size={compact ? 17 : 14} className="shrink-0" />
                <span className="truncate">{link.label}</span>
              </a>
            ) : (
              <span className={`flex-1 min-w-0 flex items-center justify-center gap-1.5 bg-slate-50 text-slate-400 border border-slate-100 font-bold cursor-not-allowed ${compact ? 'px-3 py-3 rounded-xl text-sm' : 'px-3 py-2 rounded-lg text-xs'}`}>
                <Icon size={compact ? 17 : 14} className="shrink-0" />
                <span className="truncate">{link.key === 'folder' ? 'Chưa có thư mục' : `Chưa có ${link.label.toLowerCase()}`}</span>
              </span>
            )}
            <button
              type="button"
              disabled={!link.url}
              onClick={() => handleCopy(link.key, link.url)}
              title={`Copy link ${link.label.toLowerCase()}`}
              aria-label={`Copy link ${link.label.toLowerCase()}`}
              className={`shrink-0 flex items-center justify-center border border-slate-200 bg-white text-slate-600 font-bold transition-colors hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed ${compact ? 'w-12 rounded-xl' : 'w-9 rounded-lg'}`}
            >
              {copied === link.key ? <Check size={compact ? 18 : 15} className="text-emerald-600" /> : <Copy size={compact ? 18 : 15} />}
            </button>
          </div>
        );
      })}
      {showCopyAll && copyAllText && (
        <button
          type="button"
          onClick={() => handleCopy('all', copyAllText)}
          className={`w-full flex items-center justify-center gap-2 bg-slate-800 hover:bg-slate-900 text-white font-bold transition-colors ${compact ? 'py-3 rounded-xl text-sm' : 'py-2 rounded-lg text-xs'}`}
        >
          {copied === 'all' ? <Check size={compact ? 17 : 14} /> : <Copy size={compact ? 17 : 14} />}
          {copied === 'all' ? 'Đã copy tất cả link' : 'Copy tất cả link'}
        </button>
      )}
      {copyError && <div className="text-xs font-medium text-red-600">{copyError}</div>}
    </div>
  );
}
