import MaintenanceRecoveryForm from './MaintenanceRecoveryForm';
import Caveman404 from './Caveman404';

// Man hinh bao tri mobile: cung hoat canh 404 tho dan nhu ban may tinh.
export default function MaintenanceMobile() {
    return (
        <div className="min-h-screen w-full flex flex-col items-center justify-center bg-[#f7f7f5] px-6 py-10 font-sans text-center">
            <h1 className="text-slate-900 font-medium leading-none" style={{ fontSize: '64px' }}>
                404
            </h1>
            <Caveman404 />
            <p className="text-slate-800 font-medium text-xl">
                Look like you're lost
            </p>
            <p className="text-slate-500 text-sm mt-1">
                the page you are looking for not available!
            </p>
            <MaintenanceRecoveryForm />
        </div>
    );
}
