// Hoạt cảnh 404 thổ dân nghịch dây điện, lặp vô hạn:
// cầm dây lên ngắm -> cho vào miệng thử -> điện giật lộ xương -> ngồi bệt nhìn.
// Vẽ SVG phẳng + CSS keyframes, không thêm thư viện.
export default function Caveman404() {
  return (
    <div className="w-full max-w-xl mx-auto select-none" aria-hidden="true">
      <style>{`
        @keyframes cm-pose-a { 0%,16% {opacity:1} 20%,92% {opacity:0} 96%,100% {opacity:1} }
        @keyframes cm-pose-b { 0%,16% {opacity:0} 20%,36% {opacity:1} 40%,100% {opacity:0} }
        @keyframes cm-shock { 0%,36% {opacity:0} 39%,48% {opacity:1} 52%,100% {opacity:0} }
        @keyframes cm-sit { 0%,48% {opacity:0; transform:translateY(-14px)} 54%,92% {opacity:1; transform:translateY(0)} 96%,100% {opacity:0} }
        @keyframes cm-shake { 0%,100% {transform:translateX(0)} 25% {transform:translateX(-3px)} 50% {transform:translateX(3px)} 75% {transform:translateX(-2px)} }
        @keyframes cm-spark { 0%,100% {opacity:.2} 50% {opacity:1} }
        .cm-a { animation: cm-pose-a 9s linear infinite; }
        .cm-b { animation: cm-pose-b 9s linear infinite; }
        .cm-shock { animation: cm-shock 9s linear infinite; }
        .cm-shock-inner { animation: cm-shake .12s linear infinite; transform-origin: 300px 190px; }
        .cm-sit { animation: cm-sit 9s linear infinite; }
        .cm-spark { animation: cm-spark .18s linear infinite; }
      `}</style>
      <svg viewBox="0 0 600 330" className="w-full h-auto">
        {/* đá và bụi cây nền */}
        <g fill="#e5e7eb">
          <ellipse cx="128" cy="300" rx="52" ry="14" />
          <path d="M100 300 L112 218 Q128 196 144 218 L156 300 Z" />
          <rect x="82" y="196" width="92" height="26" rx="13" />
          <ellipse cx="128" cy="172" rx="17" ry="24" />
          <path d="M448 300 L458 150 Q486 104 516 150 L528 300 Z" />
        </g>
        <g fill="#65a30d">
          <path d="M52 300 q6-26 30-22 q22-14 30 8 q16 2 10 14 Z" />
          <path d="M196 300 q4-16 22-13 q16-9 22 5 q12 1 8 8 Z" />
          <path d="M404 300 q4-16 22-13 q16-9 22 5 q12 1 8 8 Z" />
          <path d="M528 300 q4-14 18-11 q14-8 18 4 q10 1 7 7 Z" />
        </g>
        <line x1="40" y1="300" x2="560" y2="300" stroke="#111827" strokeWidth="3" strokeLinecap="round" />

        {/* dây điện đứt nằm đất */}
        <path d="M196 300 Q250 300 268 292" fill="none" stroke="#111827" strokeWidth="4" strokeLinecap="round" />
        <path d="M404 300 Q356 298 338 288" fill="none" stroke="#111827" strokeWidth="4" strokeLinecap="round" />

        {/* Tư thế A: cầm dây giơ lên ngắm */}
        <g className="cm-a">
          <path d="M268 292 Q300 240 322 150" fill="none" stroke="#111827" strokeWidth="4" strokeLinecap="round" />
          <path d="M338 288 Q330 220 322 150" fill="none" stroke="#111827" strokeWidth="4" strokeLinecap="round" />
          <g>
            <path d="M286 300 L292 238 L306 238 L304 300 Z" fill="#f2c49b" />
            <path d="M312 300 L316 240 L330 242 L334 300 Z" fill="#eab68c" />
            <path d="M278 242 L300 168 L340 176 L336 248 Q306 262 278 242 Z" fill="#d99a3d" />
            <circle cx="298" cy="205" r="6" fill="#b97a24" /><circle cx="322" cy="222" r="5" fill="#b97a24" /><circle cx="308" cy="188" r="4" fill="#b97a24" />
            <path d="M284 182 Q262 220 266 258" fill="none" stroke="#f2c49b" strokeWidth="15" strokeLinecap="round" />
            <path d="M332 184 Q338 140 324 112" fill="none" stroke="#f2c49b" strokeWidth="15" strokeLinecap="round" />
            <circle cx="300" cy="140" r="27" fill="#f2c49b" />
            <path d="M272 132 Q276 104 302 106 Q328 104 330 132 Q316 118 300 120 Q284 118 272 132 Z" fill="#4a2c17" />
            <path d="M274 146 Q278 182 302 184 Q326 182 329 146 Q314 160 301 158 Q288 160 274 146 Z" fill="#4a2c17" />
            <circle cx="291" cy="140" r="3" fill="#111827" /><circle cx="310" cy="140" r="3" fill="#111827" />
            <path d="M284 131 L297 135 M317 131 L304 135" stroke="#4a2c17" strokeWidth="3.5" strokeLinecap="round" />
          </g>
        </g>

        {/* Tư thế B: cho dây vào miệng thử */}
        <g className="cm-b">
          <path d="M268 292 Q258 240 282 196" fill="none" stroke="#111827" strokeWidth="4" strokeLinecap="round" />
          <path d="M338 288 Q330 230 306 198" fill="none" stroke="#111827" strokeWidth="4" strokeLinecap="round" />
          <g>
            <path d="M286 300 L292 238 L306 238 L304 300 Z" fill="#f2c49b" />
            <path d="M312 300 L316 240 L330 242 L334 300 Z" fill="#eab68c" />
            <path d="M278 242 L300 168 L340 176 L336 248 Q306 262 278 242 Z" fill="#d99a3d" />
            <circle cx="298" cy="205" r="6" fill="#b97a24" /><circle cx="322" cy="222" r="5" fill="#b97a24" />
            <path d="M284 182 Q262 196 282 196" fill="none" stroke="#f2c49b" strokeWidth="15" strokeLinecap="round" />
            <path d="M332 184 Q352 160 330 140" fill="none" stroke="#f2c49b" strokeWidth="15" strokeLinecap="round" />
            <circle cx="300" cy="140" r="27" fill="#f2c49b" />
            <path d="M272 132 Q276 104 302 106 Q328 104 330 132 Q316 118 300 120 Q284 118 272 132 Z" fill="#4a2c17" />
            <path d="M274 146 Q278 182 302 184 Q326 182 329 146 Q314 160 301 158 Q288 160 274 146 Z" fill="#4a2c17" />
            <circle cx="291" cy="140" r="3" fill="#111827" /><circle cx="310" cy="140" r="3" fill="#111827" />
            <ellipse cx="300" cy="156" rx="6" ry="4" fill="#7c2d12" />
          </g>
        </g>

        {/* Điện giật: lộ xương, tia lửa */}
        <g className="cm-shock">
          <g className="cm-shock-inner">
            <path d="M338 288 Q330 230 306 198" fill="none" stroke="#facc15" strokeWidth="3" strokeLinecap="round" />
            <g stroke="#fef9c3" strokeWidth="7" strokeLinecap="round" fill="none">
              <path d="M300 168 L252 128" /><path d="M300 168 L350 124" />
              <path d="M300 226 L258 282" /><path d="M300 226 L344 282" />
            </g>
            <path d="M282 160 Q300 150 318 160 L314 232 Q300 242 286 232 Z" fill="#fef3c7" />
            <g stroke="#a16207" strokeWidth="3">
              <path d="M288 182 H312 M287 198 H313 M288 214 H312" />
            </g>
            <circle cx="300" cy="128" r="26" fill="#fef9c3" />
            <path d="M274 120 Q278 94 302 96 Q326 94 328 120 Q314 108 300 110 Q286 108 274 120 Z" fill="#4a2c17" />
            <path d="M276 140 Q282 168 301 169 Q320 168 325 140 Q313 150 300 149 Q287 150 276 140 Z" fill="#4a2c17" />
            <circle cx="290" cy="128" r="4.5" fill="#111827" /><circle cx="311" cy="128" r="4.5" fill="#111827" />
            <ellipse cx="300" cy="144" rx="7" ry="5" fill="#111827" />
            <g className="cm-spark" stroke="#facc15" strokeWidth="3.5" strokeLinecap="round">
              <path d="M238 110 l-16 -14 M362 104 l16 -16 M232 210 l-22 4 M368 204 l22 2 M300 66 v-20" />
            </g>
          </g>
        </g>

        {/* Ngồi bệt nhìn ngơ ngác */}
        <g className="cm-sit">
          <path d="M262 300 Q300 282 340 300 L344 300 L258 300 Z" fill="#d99a3d" />
          <path d="M272 262 Q258 288 276 300" fill="none" stroke="#f2c49b" strokeWidth="15" strokeLinecap="round" />
          <path d="M330 262 Q344 288 326 300" fill="none" stroke="#f2c49b" strokeWidth="15" strokeLinecap="round" />
          <path d="M276 300 L282 240 L322 240 L328 300 Q302 288 276 300 Z" fill="#d99a3d" />
          <circle cx="296" cy="268" r="5" fill="#b97a24" /><circle cx="314" cy="282" r="4" fill="#b97a24" />
          <circle cx="301" cy="214" r="27" fill="#f2c49b" />
          <path d="M273 206 Q277 178 303 180 Q329 178 331 206 Q317 192 301 194 Q285 192 273 206 Z" fill="#4a2c17" />
          <path d="M275 220 Q279 256 303 258 Q327 256 330 220 Q315 234 302 232 Q289 234 275 220 Z" fill="#4a2c17" />
          <circle cx="292" cy="214" r="3" fill="#111827" /><circle cx="311" cy="214" r="3" fill="#111827" />
          <path d="M285 205 L298 203 M318 205 L305 203" stroke="#4a2c17" strokeWidth="3.5" strokeLinecap="round" />
          <ellipse cx="301" cy="230" rx="5" ry="3.5" fill="#7c2d12" />
        </g>
      </svg>
    </div>
  );
}
