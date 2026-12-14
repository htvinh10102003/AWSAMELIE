import { useState } from 'react';

// Hoat canh 404 tho dan goc (Dribbble electricity) tai tu nguon ngoai,
// muot hon ban ve tay. Neu nguon ngoai loi thi an di, chu van hien.
const CAVEMAN_GIF_URL = 'https://devanswer.com/codes/files/dribbble_electricity.gif';

export default function Caveman404() {
  const [ok, setOk] = useState(true);
  if (!ok) return null;
  return (
    <img
      src={CAVEMAN_GIF_URL}
      alt=""
      aria-hidden="true"
      onError={() => setOk(false)}
      className="w-full max-w-xl mx-auto select-none"
      draggable="false"
    />
  );
}
