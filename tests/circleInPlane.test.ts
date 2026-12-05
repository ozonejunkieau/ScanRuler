// SPDX-License-Identifier: AGPL-3.0-only
// A circle fitted to marked points in a given plane: the case is a tapped
// hole seen only just inside its mouth. Every fit here is against synthetic
// geometry whose circle is known, in a plane that is tilted and off the
// origin, so a fit that quietly took its plane from the points, or let the
// ring of face round the hole in, would miss by far more than the tolerance.
import { describe, expect, it } from 'vitest'
import {
  FLOOR_SPACINGS,
  MIN_OFF_PLANE,
  OFF_PLANE_SIGMAS,
  fitCircleInPlane,
  offPlaneThreshold,
  type CirclePlane,
} from '../src/core/fit/circleInPlane'
import { FitError } from '../src/core/fit/errors'
import { mulberry32 } from '../src/core/fit/ransac'
import type { SigmaPreset, Vec3 } from '../src/core/types'

// A face tilted 20° about X and 15° about Y, 120 mm from the origin. Its
// normal points out of the part.
const tilt = (a: number, b: number): Vec3 => [Math.sin(b) * Math.cos(a), -Math.sin(a), Math.cos(b) * Math.cos(a)]
const NORMAL = (() => {
  const n = tilt((20 * Math.PI) / 180, (15 * Math.PI) / 180)
  const l = Math.hypot(...n)
  return [n[0] / l, n[1] / l, n[2] / l] as Vec3
})()
const ORIGIN: Vec3 = [30, -45, 120]
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a)
  return [a[0] / l, a[1] / l, a[2] / l]
}
const U = norm(cross(NORMAL, [1, 0, 0]))
const V = cross(NORMAL, U)
/** The hole's centre: in the plane, off the plane's origin. */
const HOLE: Vec3 = [ORIGIN[0] + 7 * U[0] - 3 * V[0], ORIGIN[1] + 7 * U[1] - 3 * V[1], ORIGIN[2] + 7 * U[2] - 3 * V[2]]
const R = 4 // an M8's tap-drill-ish bore, Ø 8

const plane = (sigma = 0): CirclePlane => ({ center: ORIGIN, normal: NORMAL, sigma })

/** A point at in-plane angle `a`, radius `r`, `depth` below the face
 *  (against the normal), about the hole. */
function at(a: number, r: number, depth: number, hole: Vec3 = HOLE): Vec3 {
  return [
    hole[0] + r * (Math.cos(a) * U[0] + Math.sin(a) * V[0]) - depth * NORMAL[0],
    hole[1] + r * (Math.cos(a) * U[1] + Math.sin(a) * V[1]) - depth * NORMAL[1],
    hole[2] + r * (Math.cos(a) * U[2] + Math.sin(a) * V[2]) - depth * NORMAL[2],
  ]
}

/** The points as the scan holds them — single precision, one vertex each. */
function scanOf(points: Vec3[]): { positions: Float32Array; marked: Uint32Array } {
  return { positions: Float32Array.from(points.flat()), marked: Uint32Array.from(points.map((_, i) => i)) }
}

const SPACING = 0.1
const opts = (sigma: SigmaPreset = 3, maxDepth?: number) => ({ sigma, spacing: SPACING, ...(maxDepth !== undefined ? { maxDepth } : {}) })

function fit(points: Vec3[], p = plane(), o = opts()) {
  const { positions, marked } = scanOf(points)
  return fitCircleInPlane(positions, marked, p, o)
}

const angles = (n: number, from = 0, span = 2 * Math.PI) => Array.from({ length: n }, (_, i) => from + (span * i) / n)
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const height = (p: Vec3) => (p[0] - ORIGIN[0]) * NORMAL[0] + (p[1] - ORIGIN[1]) * NORMAL[1] + (p[2] - ORIGIN[2]) * NORMAL[2]

describe('a circle fitted in a given plane', () => {
  it('finds the bore from points on its wall at several depths, in a tilted plane off the origin', () => {
    // The first thread crests: a full ring at three depths well below the face.
    const pts = [0.4, 0.8, 1.2].flatMap((d) => angles(24, d).map((a) => at(a, R, d)))
    const c = fit(pts)
    expect(dist(c.center, HOLE)).toBeLessThan(1e-3)
    expect(c.radius).toBeCloseTo(R, 3)
    // Lies in the plane, and the plane's own normal is the circle's.
    expect(Math.abs(height(c.center))).toBeLessThan(1e-4)
    expect(c.normal[0]).toBeCloseTo(NORMAL[0], 12)
    expect(c.normal[1]).toBeCloseTo(NORMAL[1], 12)
    expect(c.normal[2]).toBeCloseTo(NORMAL[2], 12)
    expect(c.sigma).toBeLessThan(1e-3)
    expect(c.usedPoints).toBe(pts.length)
  })

  it('takes the circle of a chamfer\'s points: centred on the hole, between its two radii', () => {
    // A 0.5 mm chamfer from Ø 9 at the face to the bore's Ø 8, sampled
    // below the face-noise floor.
    const pts = angles(60).map((a, i) => {
      const depth = 0.2 + 0.3 * ((i % 5) / 4)
      return at(a, R + 0.5 - (depth / 0.5) * 0.5, depth)
    })
    const c = fit(pts)
    expect(dist(c.center, HOLE)).toBeLessThan(1e-3)
    expect(c.radius).toBeGreaterThan(R)
    expect(c.radius).toBeLessThan(R + 0.5)
  })

  it('reads a partial arc with noise to the stated scatter', () => {
    // 110° of the wall, 300 points, 0.01 of noise in every direction.
    const rand = mulberry32(11)
    const jitter = () => (rand() - 0.5) * 0.02
    const pts = angles(300, 0.3, (110 * Math.PI) / 180).map((a) => {
      const depth = 0.4 + 0.8 * rand()
      const p = at(a + jitter(), R + jitter(), depth)
      return p
    })
    const c = fit(pts)
    // The fit's own scatter bounds how far a short arc can be wrong by.
    expect(c.sigma).toBeLessThan(0.01)
    expect(Math.abs(c.radius - R)).toBeLessThan(0.05)
    expect(dist(c.center, HOLE)).toBeLessThan(0.05)
  })

  it('leaves out the face: a ring of marked points on it does not pull the circle outward', () => {
    const rand = mulberry32(5)
    const face = angles(200).map((a) => at(a, R + 0.6, 0.005 * (rand() - 0.5))) // the face round the mouth, scan noise on it
    const wall = angles(40).map((a) => at(a, R, 0.5 + rand() * 0.5))
    const { positions, marked } = scanOf([...face, ...wall])
    const c = fitCircleInPlane(positions, marked, plane(0.003), opts())
    expect(c.radius).toBeCloseTo(R, 3)
    expect(dist(c.center, HOLE)).toBeLessThan(1e-3)
    // Only the wall's vertices were used, none of the face's.
    expect(Array.from(c.region).every((v) => v >= 200)).toBe(true)
    expect(c.region.length).toBe(40)
  })

  it('counts both sides of the plane', () => {
    // Wall points above the face as well as below it: a datum plane need not
    // sit on the lip of the hole, and a normal may point either way.
    const pts = [...angles(20).map((a) => at(a, R, 0.6)), ...angles(20, 0.1).map((a) => at(a, R, -0.6))]
    const c = fit(pts)
    expect(c.usedPoints).toBe(40)
    expect(c.radius).toBeCloseTo(R, 3)
    const flipped = fit(pts, { center: ORIGIN, normal: [-NORMAL[0], -NORMAL[1], -NORMAL[2]], sigma: 0 })
    expect(flipped.radius).toBeCloseTo(R, 3)
    expect(dist(flipped.center, c.center)).toBeLessThan(1e-4)
  })

  it('drops outliers with the k·σ cut, and keeps them when the setting says use all points', () => {
    const rand = mulberry32(21)
    const wall = angles(60).map((a, i) => at(a, R + (rand() - 0.5) * 0.01, 0.4 + 0.02 * (i % 20)))
    const stray = [0.2, 1.4, 2.6].map((a) => at(a, R + 1.2, 0.7))
    const clean = fit([...wall, ...stray], plane(), opts(2))
    expect(Math.abs(clean.radius - R)).toBeLessThan(0.005)
    // The three strays are cut; the wall stays.
    expect(clean.usedPoints).toBeLessThanOrEqual(60)
    expect(clean.usedPoints).toBeGreaterThan(40)
    expect(clean.regionSize).toBe(63)
    const all = fit([...wall, ...stray], plane(), opts(0))
    expect(all.usedPoints).toBe(63)
    expect(Math.abs(all.radius - R)).toBeGreaterThan(0.05)
  })

  it('leaves out what lies deeper than the maximum depth', () => {
    // The bore narrows below the thread: points at 3 deep are on another circle.
    const pts = [...angles(30).map((a) => at(a, R, 0.6)), ...angles(30, 0.05).map((a) => at(a, R - 0.8, 3))]
    expect(fit(pts, plane(), opts(0, 1.5)).radius).toBeCloseTo(R, 3)
    expect(fit(pts, plane(), opts(0, 1.5)).regionSize).toBe(30)
    expect(fit(pts, plane(), opts(0)).regionSize).toBe(60)
  })

  it('reports sigma and form error as the radial scatter of the projected points', () => {
    const rand = mulberry32(3)
    const pts = angles(120).map((a) => at(a, R + (rand() - 0.5) * 0.04, 0.4 + rand()))
    const c = fit(pts, plane(), opts(0))
    expect(c.sigma).toBeGreaterThan(0.005)
    expect(c.sigma).toBeLessThan(0.02)
    expect(c.formError).toBeCloseTo(c.residualMax! - c.residualMin!, 12)
    expect(c.formError).toBeLessThan(0.05)
    expect(c.zoneWidth).toBeGreaterThan(0)
    expect(c.zoneWidth).toBeLessThanOrEqual(c.formError! + 1e-9)
  })

  it('follows the point depth by the projection, not the plane through the points', () => {
    // All the points at one depth lie in a plane parallel to the face: a
    // circle taken from their own plane would be Ø 8 too, but a plane that is
    // a datum is the one given — the centre goes into it, not into theirs.
    const c = fit(angles(30).map((a) => at(a, R, 1.0)))
    expect(Math.abs(height(c.center))).toBeLessThan(1e-4)
    expect(dist(c.center, HOLE)).toBeLessThan(1e-3)
  })
})

describe('how far off the plane a point must stand', () => {
  it('is three of the plane\'s own scatters, with a floor that follows the scan\'s spacing', () => {
    expect(OFF_PLANE_SIGMAS).toBe(3)
    expect(offPlaneThreshold(0.05, 0.1)).toBeCloseTo(0.15, 12)
    // A coordinate plane or a construction has no σ: the floor stands alone.
    expect(offPlaneThreshold(0, 0.1)).toBeCloseTo(FLOOR_SPACINGS * 0.1, 12)
    expect(offPlaneThreshold(0, 0.4)).toBeCloseTo(FLOOR_SPACINGS * 0.4, 12)
    // A fine scan and a coarse one differ in the floor, not in a fixed distance.
    expect(offPlaneThreshold(0, 0.4) / offPlaneThreshold(0, 0.1)).toBeCloseTo(4, 12)
    expect(offPlaneThreshold(NaN, 0.2)).toBeCloseTo(FLOOR_SPACINGS * 0.2, 12)
  })

  it('takes the plane\'s σ into account: a rough face needs the hole deeper', () => {
    const pts = angles(30).map((a) => at(a, R, 0.2))
    expect(fit(pts, plane(0)).usedPoints).toBe(30)
    // 3 × 0.1 = 0.3 is past the points' 0.2: they are the face, to this plane.
    expect(() => fit(pts, plane(0.1))).toThrow(/Almost none/)
  })
})

describe('refusals', () => {
  const message = (f: () => unknown): string => {
    try {
      f()
    } catch (e) {
      expect(e).toBeInstanceOf(FitError)
      return (e as Error).message
    }
    throw new Error('was expected to be refused')
  }

  it('refuses a marking that is all face, saying to mark inside the mouth', () => {
    const rand = mulberry32(9)
    const face = angles(100).map((a) => at(a, R + 1 + 3 * rand(), 0.002 * (rand() - 0.5)))
    const m = message(() => fit(face))
    expect(m).toBe(
      "Almost none of the 100 marked points stand off the plane — 0 lie more than 0.050 mm from it. The marking is on the face: mark inside the hole's mouth (the chamfer, the first thread) and leave the face around it.",
    )
  })

  it('refuses a marking with a few points off the plane among many on it', () => {
    const face = angles(300).map((a) => at(a, R + 1, 0))
    const some = [0, 1, 2, 3].map((i) => at(i, R, 0.5))
    expect(message(() => fit([...face, ...some]))).toMatch(/^Almost none of the 304 marked points stand off the plane — 4 lie more than 0\.050 mm/)
  })

  it('refuses too few points off the plane, with the count and the threshold', () => {
    const pts = [...angles(5).map((a) => at(a, R, 0.5)), ...angles(5).map((a) => at(a, R + 1, 0))]
    expect(message(() => fit(pts))).toBe(
      `Only 5 of the 10 marked points stand more than 0.050 mm off the plane — a circle needs at least ${MIN_OFF_PLANE}. Mark more of the hole's mouth.`,
    )
    // With a depth limit it says so.
    const deep = [...angles(10).map((a) => at(a, R, 0.5)), ...angles(10).map((a) => at(a, R, 5))]
    expect(fit(deep, plane(), opts(3, 1)).usedPoints).toBe(10)
    expect(message(() => fit([...angles(5).map((a) => at(a, R, 0.5)), ...angles(5).map((a) => at(a, R, 5))], plane(), opts(3, 1)))).toContain('and within 1.000 mm of it')
  })

  it('refuses points on a line', () => {
    const line = Array.from({ length: 12 }, (_, i) => at(0.4, R + 0.3 * i, 0.5 + 0.1 * i)) // a straight run down the wall, projecting onto a radial line
    expect(message(() => fit(line))).toMatch(/lie on a line — they do not define a circle/)
  })

  it('refuses a maximum depth that is not past the threshold', () => {
    const pts = angles(20).map((a) => at(a, R, 0.5))
    expect(message(() => fit(pts, plane(), opts(3, 0.04)))).toBe(
      'The maximum depth 0.040 mm is not past 0.050 mm, how far off the plane a point must stand to count — raise it, or leave it out.',
    )
  })

  it('refuses a plane with no direction', () => {
    expect(message(() => fit([at(0, R, 1)], { center: ORIGIN, normal: [0, 0, 0], sigma: 0 }))).toBe('The plane has no direction.')
  })
})
