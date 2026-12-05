// SPDX-License-Identifier: AGPL-3.0-only
// A plate with a chamfered bore, as a triangle soup: a disc about the hole,
// its top face at `top`, a chamfer 45° down to the bore, and the bore's wall
// below it. Built in rings about the hole so every vertex lies exactly on the
// surface it belongs to, and the hole's centre, radius and the face's height
// are known to the last digit.

export interface HolePlate {
  /** The hole's centre in the face, [x, y]. */
  hole?: [number, number]
  /** The bore's radius. */
  bore?: number
  chamfer?: number
  /** Height of the face. */
  top?: number
  /** How deep the wall runs below the face. */
  depth?: number
  outer?: number
  /** Points round every ring. */
  around?: number
}

type P3 = [number, number, number]

export function holePlateSoup({ hole = [6, -4], bore = 4, chamfer = 0.8, top = 10, depth = 10, outer = 25, around = 180 }: HolePlate = {}): Float32Array {
  const rings: { r: number; z: number }[] = []
  // The wall from the bottom up, the chamfer, then the face outward.
  for (let z = top - depth; z < top - chamfer - 1e-9; z += 0.5) rings.push({ r: bore, z })
  for (let k = 0; k <= 4; k++) rings.push({ r: bore + (chamfer * k) / 4, z: top - chamfer + (chamfer * k) / 4 })
  const faceRings = 60
  for (let k = 1; k <= faceRings; k++) rings.push({ r: bore + chamfer + ((outer - bore - chamfer) * k) / faceRings, z: top })
  const out: number[] = []
  const at = (ring: { r: number; z: number }, k: number): P3 => {
    const a = (2 * Math.PI * k) / around
    return [hole[0] + ring.r * Math.cos(a), hole[1] + ring.r * Math.sin(a), ring.z]
  }
  for (let j = 0; j + 1 < rings.length; j++) {
    for (let k = 0; k < around; k++) {
      const a = at(rings[j], k)
      const b = at(rings[j], (k + 1) % around)
      const c = at(rings[j + 1], (k + 1) % around)
      const d = at(rings[j + 1], k)
      out.push(...a, ...c, ...b, ...a, ...d, ...c)
    }
  }
  return Float32Array.from(out)
}
