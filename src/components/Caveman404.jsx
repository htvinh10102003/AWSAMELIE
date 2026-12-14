import { CAVEMAN_GIF_DATA_URI } from './cavemanGif';

// Hoat canh 404 tho dan goc, nhung thang vao code.
export default function Caveman404() {
  return (
    <img
      src={CAVEMAN_GIF_DATA_URI}
      alt=""
      aria-hidden="true"
      className="w-full max-w-xl mx-auto select-none"
      draggable="false"
    />
  );
}
