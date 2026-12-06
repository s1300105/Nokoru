/**
 * 地図の上の位置。作ったときに一度だけ決めて保存し、あとから動かさない（位置は保つ）。
 * 山もノードも、ひまわりの種の並び（黄金角の螺旋）で外へ足していく。
 */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const MOUNTAIN_SPACING = 520;
const NODE_SPACING = 64;

/** index 番目（0 から）の山の中心 */
export function mountainCenter(index: number): { x: number; y: number } {
  return spiral(index, MOUNTAIN_SPACING);
}

/** 山の中で k 番目（0 から）のノードの位置 */
export function nodePosition(center: { x: number; y: number }, k: number): { x: number; y: number } {
  const p = spiral(k, NODE_SPACING);
  return { x: Math.round(center.x + p.x), y: Math.round(center.y + p.y) };
}

function spiral(i: number, spacing: number): { x: number; y: number } {
  if (i === 0) return { x: 0, y: 0 };
  const r = spacing * Math.sqrt(i + 0.5);
  const a = i * GOLDEN_ANGLE;
  return { x: Math.round(r * Math.cos(a)), y: Math.round(r * Math.sin(a)) };
}
