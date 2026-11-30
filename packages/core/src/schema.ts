import { z } from 'zod';

/**
 * Esquemas zod del proyecto: validan todo lo que entra desde fuera (archivos .neon, MCP, portapapeles).
 * Se mantienen alineados con types.ts mediante las comprobaciones de tipo al final del archivo.
 */

const num = z.number().finite();
const unit = num.min(0).max(1);
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'color #rrggbb');
const id = z.string().min(1).max(64);

export const EaseSchema = z.enum(['linear', 'easeIn', 'easeOut', 'easeInOut', 'hold']);
export const AnimPropSchema = z.enum(['x', 'y', 'scale', 'rotation', 'opacity', 'volume']);
export const KeyframeSchema = z.object({ t: num.min(0), v: num, ease: EaseSchema });
export const TransformSchema = z.object({ x: num, y: num, scale: num.min(0.001).max(100), rotation: num, opacity: unit, flipX: z.boolean(), flipY: z.boolean() });
export const AdjustSchema = z.object({
  brightness: num.min(-1).max(1), contrast: num.min(-1).max(1), saturation: num.min(-1).max(1), temperature: num.min(-1).max(1),
  tint: num.min(-1).max(1), hue: num.min(-1).max(1), vignette: unit, fade: unit, sharpen: unit, highlights: num.min(-1).max(1), shadows: num.min(-1).max(1),
});
export const ChromaSchema = z.object({ enabled: z.boolean(), color: z.tuple([unit, unit, unit]), similarity: unit, smoothness: unit, spill: unit });
export const TransitionSchema = z.object({ type: z.enum(['none', 'fade', 'zoom', 'slide', 'spin', 'glitch', 'flash', 'blur']), duration: num.min(0.01).max(30) });
export const XfadeSchema = z.object({ type: z.enum(['none', 'dissolve', 'dip', 'push', 'wipe', 'zoom', 'spin', 'glitch', 'flash', 'blur']), duration: num.min(0.01).max(30) });
export const CropSchema = z.object({ l: num.min(0).max(0.95), t: num.min(0).max(0.95), r: num.min(0).max(0.95), b: num.min(0).max(0.95) });
export const MaskSchema = z.object({
  type: z.enum(['none', 'linear', 'mirror', 'circle', 'rect']), x: num.min(-2).max(2), y: num.min(-2).max(2), rotation: num,
  width: num.min(0).max(10), height: num.min(0).max(10), feather: unit, invert: z.boolean(),
});
export const SpeedCurveSchema = z.object({ preset: z.string().max(32), points: z.array(num.min(0.05).max(16)).min(2).max(32) });
export const LutRefSchema = z.object({ id, amount: unit });
export const TextStyleSchema = z.object({
  content: z.string().max(5000), font: z.string().max(120), size: num.min(1).max(2000), weight: num.min(100).max(1000), color: z.string().max(64),
  glow: num.min(0).max(3), glowColor: z.string().max(64), stroke: num.min(0).max(200), strokeColor: z.string().max(64),
  shadow: num.min(0).max(3), shadowColor: z.string().max(64), align: z.enum(['left', 'center', 'right']), box: z.boolean(), boxColor: z.string().max(64),
  tracking: num.min(-200).max(500), anim: z.enum(['none', 'fade', 'pop', 'rise', 'type', 'flicker']), animDur: num.min(0.01).max(30),
});
export const ShapeStyleSchema = z.object({
  shape: z.enum(['rect', 'ellipse', 'triangle', 'line', 'star', 'heart']), width: num.min(1).max(20000), height: num.min(1).max(20000), radius: num.min(0),
  fill: z.string().max(64), fillOn: z.boolean(), stroke: num.min(0).max(1000), strokeColor: z.string().max(64), glow: num.min(0).max(3), glowColor: z.string().max(64),
});
export const EffectStyleSchema = z.object({
  type: z.enum(['shake', 'rgb', 'glitch', 'vhs', 'pulse', 'pixel', 'mirror', 'kaleido', 'grain', 'bloom', 'strobe', 'wave', 'bulge', 'blur', 'bw', 'adjust']),
  intensity: unit, speed: num.min(0).max(10),
});

export const ClipSchema = z.object({
  id, trackId: id, kind: z.enum(['media', 'text', 'shape', 'effect']), assetId: id.optional(),
  start: num.min(0), in: num.min(0), duration: num.positive(), speed: num.positive().max(16), curve: SpeedCurveSchema.nullable(),
  transform: TransformSchema, blend: z.enum(['normal', 'screen', 'add', 'multiply']), volume: num.min(0).max(4), muted: z.boolean(),
  fadeIn: num.min(0), fadeOut: num.min(0), adjust: AdjustSchema, filter: z.string().max(32), filterAmount: unit, lut: LutRefSchema.nullable(),
  chroma: ChromaSchema, crop: CropSchema, mask: MaskSchema, bgFill: z.enum(['none', 'blur', 'color']), bgColor: hex,
  tIn: TransitionSchema, tOut: TransitionSchema, xfade: XfadeSchema,
  kf: z.partialRecord(AnimPropSchema, z.array(KeyframeSchema).max(1000)),
  text: TextStyleSchema.optional(), shape: ShapeStyleSchema.optional(), effect: EffectStyleSchema.optional(),
  reversedFrom: z.object({ assetId: id, in: num.min(0) }).nullable().optional(),
  label: z.string().max(200).optional(),
});

/** Parche de clip (lo que un agente puede cambiar con clip.set): parcial en dos niveles, sin id ni pista. */
export const ClipPatchSchema = z.object({
  start: num.min(0), in: num.min(0), duration: num.positive(), speed: num.positive().max(16), curve: SpeedCurveSchema.nullable(),
  transform: TransformSchema.partial(), blend: z.enum(['normal', 'screen', 'add', 'multiply']), volume: num.min(0).max(4), muted: z.boolean(),
  fadeIn: num.min(0), fadeOut: num.min(0), adjust: AdjustSchema.partial(), filter: z.string().max(32), filterAmount: unit, lut: LutRefSchema.nullable(),
  chroma: ChromaSchema.partial(), crop: CropSchema.partial(), mask: MaskSchema.partial(), bgFill: z.enum(['none', 'blur', 'color']), bgColor: hex,
  tIn: TransitionSchema.partial(), tOut: TransitionSchema.partial(), xfade: XfadeSchema.partial(),
  kf: z.partialRecord(AnimPropSchema, z.array(KeyframeSchema).max(1000)),
  text: TextStyleSchema.partial(), shape: ShapeStyleSchema.partial(), effect: EffectStyleSchema.partial(), label: z.string().max(200),
}).partial().strict();

export const TrackSchema = z.object({ id, kind: z.enum(['video', 'audio', 'text']), name: z.string().max(80), muted: z.boolean(), hidden: z.boolean(), locked: z.boolean() });

export const ProjectSchema = z.object({
  format: z.literal('neon-project'), version: z.literal(2), name: z.string().max(200),
  width: z.number().int().min(16).max(8192), height: z.number().int().min(16).max(8192), fps: z.number().int().min(1).max(240), background: hex,
  tracks: z.array(TrackSchema), clips: z.array(ClipSchema), markers: z.array(num.min(0)),
  luts: z.array(z.object({ id, name: z.string().max(200), path: z.string().max(4096).optional() })),
});

export type ClipPatch = z.infer<typeof ClipPatchSchema>;

// ——— Alineación con types.ts (falla la compilación si divergen) ———
import type { Clip, Project, Track } from './types';
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;
export type _ClipAligned = Assert<Same<z.infer<typeof ClipSchema>, Clip>>;
export type _TrackAligned = Assert<Same<z.infer<typeof TrackSchema>, Track>>;
export type _ProjectAligned = Assert<Same<z.infer<typeof ProjectSchema>, Project>>;
