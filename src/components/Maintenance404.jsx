import { useEffect } from 'react';
import MaintenanceRecoveryForm from './MaintenanceRecoveryForm';

// Man hinh bao tri: dung man hinh xam, chi co 404 Not Found, khong nut, khong logo, khong menu.
// Owner lỡ đăng xuất thì nhập mã khôi phục (Google Authenticator) ở dưới để vào lại trang đăng nhập.
export default function Maintenance404() {
  useEffect(() => {
    document.title = '404 Not Found';
  }, []);

  return (
    <div
      className="min-h-screen w-full flex flex-col items-center justify-center px-4"
      style={{ backgroundColor: '#808080' }}
    >
      <h1 className="text-white font-bold leading-none" style={{ fontSize: '120px' }}>
        404
      </h1>
      <p className="text-white font-medium" style={{ fontSize: '28px' }}>
        Not Found
      </p>
      <MaintenanceRecoveryForm tone="dark" />
    </div>
  );
}
