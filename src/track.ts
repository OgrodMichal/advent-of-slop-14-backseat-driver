// A rally stage: a centre line sampled once per metre, with the corners and jumps along it.

export type Feature =
  | { kind: 'corner'; dir: 1 | -1; sev: number; s0: number; s1: number }
  | { kind: 'jump'; s0: number; s1: number };

export interface Tree {
  x: number;
  y: number;
  r: number;
  s: number;
  tone: number;
}

export interface Track {
  x: Float32Array;
  y: Float32Array;
  h: Float32Array;
  features: Feature[];
  finish: number;
  length: number;
  trees: Tree[];
}

/** Corner radius in metres and angle in degrees for severity 1 (hairpin) to 6 (nearly flat). */
export const RADIUS = [0, 12, 18, 26, 38, 55, 85];
const ANGLE = [0, 150, 100, 75, 55, 40, 25];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function buildTrack(seed: number, count: number): Track {
  const rnd = mulberry32(seed * 7919 + 13);
  const xs: number[] = [];
  const ys: number[] = [];
  const hs: number[] = [];
  let x = 0;
  let y = 0;
  let h = 0; // 0 points up the screen; a right turn increases it
  const step = (curv: number): void => {
    xs.push(x);
    ys.push(y);
    hs.push(h);
    h += curv;
    x += Math.sin(h);
    y -= Math.cos(h);
  };
  const straight = (len: number): void => {
    for (let i = 0; i < len; i++) step(0);
  };
  const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

  const features: Feature[] = [];
  const sevBag = [1, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 6];
  straight(130);
  let lastJump = true;
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    if (!lastJump && rnd() < 0.24) {
      const s0 = xs.length;
      straight(20);
      features.push({ kind: 'jump', s0, s1: xs.length });
      lastJump = true;
    } else {
      const sev = sevBag[Math.floor(rnd() * sevBag.length)]!;
      let dir: 1 | -1 = rnd() < 0.5 ? 1 : -1;
      const angle = (ANGLE[sev]! * Math.PI) / 180;
      // Keep the stage heading roughly one way, so the road does not cross itself.
      if (Math.abs(h + dir * angle) > 2.2) dir = dir === 1 ? -1 : 1;
      const r = RADIUS[sev]!;
      const s0 = xs.length;
      const steps = Math.round(angle * r);
      for (let k = 0; k < steps; k++) step(dir / r);
      features.push({ kind: 'corner', dir, sev, s0, s1: xs.length });
      lastJump = false;
    }
    straight(Math.round(lerp(62, 42, t) + rnd() * lerp(30, 20, t)));
  }
  const finish = xs.length;
  straight(110);

  // Trees on both sides, never on the road.
  const cell = 12;
  const grid = new Map<string, number[]>();
  for (let i = 0; i < xs.length; i += 3) {
    const key = `${Math.floor(xs[i]! / cell)},${Math.floor(ys[i]! / cell)}`;
    const list = grid.get(key);
    if (list) list.push(i);
    else grid.set(key, [i]);
  }
  const nearRoad = (tx: number, ty: number, min: number): boolean => {
    const cx = Math.floor(tx / cell);
    const cy = Math.floor(ty / cell);
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        for (const i of grid.get(`${gx},${gy}`) ?? []) {
          if (Math.hypot(xs[i]! - tx, ys[i]! - ty) < min) return true;
        }
      }
    }
    return false;
  };
  const trees: Tree[] = [];
  for (let i = 0; i < xs.length; i += 4) {
    for (const side of [-1, 1]) {
      for (let k = 0; k < 1; k++) {
        const off = side * (6.5 + rnd() * 34);
        const tx = xs[i]! + Math.cos(hs[i]!) * off + (rnd() - 0.5) * 4;
        const ty = ys[i]! + Math.sin(hs[i]!) * off + (rnd() - 0.5) * 4;
        const r = 1.3 + rnd() * 1.6;
        if (nearRoad(tx, ty, 5 + r * 0.7)) continue;
        trees.push({ x: tx, y: ty, r, s: i, tone: rnd() });
      }
    }
  }

  return {
    x: Float32Array.from(xs),
    y: Float32Array.from(ys),
    h: Float32Array.from(hs),
    features,
    finish,
    length: xs.length - 1,
    trees,
  };
}

export function pointAt(track: Track, s: number): { x: number; y: number; h: number } {
  const c = Math.max(0, Math.min(track.length - 0.001, s));
  const i = Math.floor(c);
  const f = c - i;
  return {
    x: track.x[i]! + (track.x[i + 1]! - track.x[i]!) * f,
    y: track.y[i]! + (track.y[i + 1]! - track.y[i]!) * f,
    h: track.h[i]! + (track.h[i + 1]! - track.h[i]!) * f,
  };
}
