// Mũ Noel vẽ bằng SVG (không cần file ảnh): đội lên avatar / logo.
// Chóp nón đỏ nghiêng sang phải, cục bông trắng ở đầu chóp, viền trắng ở chân mũ.
export default function ChristmasHat({ className = '' }) {
  return (
    <svg viewBox="0 0 64 48" className={className} aria-hidden="true">
      <path d="M4 40 C14 18 34 6 56 12 C44 20 40 30 38 40 Z" fill="#C1272D" />
      <circle cx="57" cy="11" r="6.5" fill="#ffffff" />
      <rect x="2" y="36" width="42" height="10" rx="5" fill="#ffffff" />
    </svg>
  );
}
