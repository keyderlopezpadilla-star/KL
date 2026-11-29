/** Presets de color tipo VN, expresados como parámetros del shader (se mezclan con filterAmount). */
export interface Grade {
  brightness: number; contrast: number; saturation: number; temperature: number; tint: number; hue: number;
  vignette: number; fade: number;
  shadows: [number, number, number]; highlights: [number, number, number];
}

const Z: Grade = { brightness: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, hue: 0, vignette: 0, fade: 0, shadows: [0, 0, 0], highlights: [0, 0, 0] };
const g = (p: Partial<Grade>): Grade => ({ ...Z, ...p });

export const FILTERS: { id: string; name: string; grade: Grade; swatch: string }[] = [
  { id: 'none', name: 'Original', grade: Z, swatch: '#777' },
  { id: 'neon', name: 'Neon', grade: g({ contrast: 0.18, saturation: 0.45, tint: 0.12, shadows: [0.05, 0, 0.12], highlights: [0, 0.06, 0.08], vignette: 0.25 }), swatch: '#00f0ff' },
  { id: 'cyber', name: 'Cyber', grade: g({ contrast: 0.22, saturation: 0.2, temperature: -0.35, shadows: [0.1, 0, 0.18], highlights: [0, 0.08, 0.06] }), swatch: '#ff2bd6' },
  { id: 'teal', name: 'Teal & Orange', grade: g({ contrast: 0.15, saturation: 0.15, shadows: [-0.04, 0.05, 0.08], highlights: [0.08, 0.03, -0.05] }), swatch: '#ff8a3d' },
  { id: 'noir', name: 'Noir', grade: g({ contrast: 0.35, saturation: -1, vignette: 0.45 }), swatch: '#222' },
  { id: 'film', name: 'Film', grade: g({ contrast: -0.06, saturation: -0.12, temperature: 0.12, fade: 0.12, shadows: [0.02, 0.01, 0.04] }), swatch: '#c9a36a' },
  { id: 'moody', name: 'Moody', grade: g({ brightness: -0.06, contrast: 0.12, saturation: -0.3, temperature: -0.12, vignette: 0.35 }), swatch: '#36505c' },
  { id: 'vivid', name: 'Vivid', grade: g({ contrast: 0.12, saturation: 0.5, brightness: 0.02 }), swatch: '#6dff6a' },
  { id: 'warm', name: 'Golden', grade: g({ temperature: 0.35, saturation: 0.08, highlights: [0.06, 0.03, -0.03] }), swatch: '#ffc247' },
  { id: 'cold', name: 'Arctic', grade: g({ temperature: -0.4, saturation: -0.08, brightness: 0.03 }), swatch: '#7fd4ff' },
  { id: 'vhs', name: 'VHS', grade: g({ contrast: -0.1, saturation: -0.25, fade: 0.18, hue: 0.03, tint: -0.08 }), swatch: '#8a7ea8' },
];

export const filterById = (id: string) => FILTERS.find((f) => f.id === id)?.grade ?? Z;
