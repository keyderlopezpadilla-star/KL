/** Iconografía propia, trazo 1.5px, rejilla 16. */
const P: Record<string, string> = {
  play: 'M5 3.5v9l7-4.5z',
  pause: 'M5 3.5v9M11 3.5v9',
  prev: 'M4 3.5v9M12 3.5 6 8l6 4.5z',
  next: 'M12 3.5v9M4 3.5 10 8l-6 4.5z',
  split: 'M8 2v12M5 5 3 8l2 3M11 5l2 3-2 3',
  trash: 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5',
  copy: 'M5.5 5.5h7v7h-7zM3.5 10.5v-7h7',
  undo: 'M6 4 3 7l3 3M3 7h6.5a3.5 3.5 0 0 1 0 7H8',
  redo: 'm10 4 3 3-3 3M13 7H6.5a3.5 3.5 0 0 0 0 7H8',
  magnet: 'M4 3v5a4 4 0 0 0 8 0V3M4 6h2.5M9.5 6H12M6.5 3v3M9.5 3v3',
  plus: 'M8 3v10M3 8h10',
  eye: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  eyeOff: 'M2 2l12 12M6.5 4C7 3.8 7.5 3.5 8 3.5c4 0 6.5 4.5 6.5 4.5s-.7 1.3-2 2.5M4 5.5C2.5 6.7 1.5 8 1.5 8S4 12.5 8 12.5c.8 0 1.5-.2 2.2-.5',
  vol: 'M3 6h2.5L9 3v10l-3.5-3H3zM11.5 5.5a3.5 3.5 0 0 1 0 5',
  mute: 'M3 6h2.5L9 3v10l-3.5-3H3zM11 6l3 4M14 6l-3 4',
  lock: 'M4.5 7.5h7v6h-7zM6 7.5V5.5a2 2 0 0 1 4 0v2',
  unlock: 'M4.5 7.5h7v6h-7zM6 7.5V5.5a2 2 0 0 1 3.8-.9',
  diamond: 'M8 2.5 13.5 8 8 13.5 2.5 8z',
  text: 'M3.5 4V3h9v1M8 3v10M6 13h4',
  film: 'M2.5 3.5h11v9h-11zM5 3.5v9M11 3.5v9M2.5 6h2.5M2.5 10h2.5M11 6h2.5M11 10h2.5',
  music: 'M6 12V4l7-1.5v8M6 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM13 10.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  mic: 'M8 2.5a2 2 0 0 1 2 2V8a2 2 0 0 1-4 0V4.5a2 2 0 0 1 2-2zM4.5 7.5a3.5 3.5 0 0 0 7 0M8 11v2.5',
  sparkle: 'M8 2v3M8 11v3M2 8h3M11 8h3M4 4l1.8 1.8M10.2 10.2 12 12M12 4l-1.8 1.8M5.8 10.2 4 12',
  wand: 'M3 13 10 6M9 3v2M12 6h2M11.5 3.5 10.5 4.5M12.5 7.5l-1-1',
  export: 'M8 10V2.5M5 5.5l3-3 3 3M3 9.5v4h10v-4',
  folder: 'M2 4.5h4l1.5 1.5H14v6.5H2z',
  save: 'M3 3h8l2 2v8H3zM5.5 3v3h4V3M5 13v-4h6v4',
  close: 'M4 4l8 8M12 4l-8 8',
  min: 'M4 8.5h8',
  max: 'M4 4h8v8H4z',
  phone: 'M5 1.5h6a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zM7 12.5h2',
  rec: 'M8 12.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9z',
  stop: 'M4.5 4.5h7v7h-7z',
  camera: 'M2 5h2.5L6 3.5h4L11.5 5H14v7.5H2zM8 11a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  rotate: 'M3 8a5 5 0 1 0 1.5-3.5M3 2.5v2.5h2.5',
  expand: 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10',
  pin: 'M6 2.5h4l-.5 4 2 2v1.5h-7V8.5l2-2zM8 10v4',
  marker: 'M4 2.5h8v8L8 13.5 4 10.5z',
  scissors: 'M5 6a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM5 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6.5 5 13 12M6.5 11 13 4',
  zoomIn: 'M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM14 14l-3.5-3.5M5 7h4M7 5v4',
  zoomOut: 'M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM14 14l-3.5-3.5M5 7h4',
  fit: 'M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3M5.5 8h5',
  ripple: 'M2 8h4M10 8h4M6 5v6M10 5v6',
  reset: 'M3 8a5 5 0 1 0 1.5-3.5M3 2.5v2.5h2.5',
};

export function Icon({ n, s = 16, fill = false }: { n: keyof typeof P | string; s?: number; fill?: boolean }) {
  const filled = fill || n === 'play' || n === 'diamond' || n === 'rec' || n === 'stop';
  return (
    <svg width={s} height={s} viewBox="0 0 16 16" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={P[n] ?? ''} />
    </svg>
  );
}
