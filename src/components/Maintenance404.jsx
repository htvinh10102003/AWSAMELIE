import { useEffect } from 'react';
import MaintenanceRecoveryForm from './MaintenanceRecoveryForm';
import Caveman404 from './Caveman404';

// Man hinh bao tri: 404 tho dan nghich day dien (Vinh chon 14/12/2026).
// Owner lo dang xuat thi nhap ma khoi phuc o duoi de vao lai trang dang nhap.
export default function Maintenance404() {
  useEffect(() => {
    document.title = '404 Not Found';
  }, []);

  return (
    <div className="min-h-screen w-full flex flex-col items-center justify-center px-4 py-10 bg-[#f7f7f5] text-center">
      <h1 className="text-slate-900 font-medium leading-none" style={{ fontSize: '84px' }}>
        404
      </h1>
      <Caveman404 />
      <p className="text-slate-800 font-medium" style={{ fontSize: '26px' }}>
        Look like you're lost
      </p>
      <p className="text-slate-500 text-sm mt-1">
        the page you are looking for not available!
      </p>
      <MaintenanceRecoveryForm />
    </div>
  );
}
