// SPDX-License-Identifier: AGPL-3.0-only
// A circle fitted to marked scan points in a plane that is given, not found.
// The case it is for is a tapped hole in a face: the scanner sees only a few
// points just inside its mouth (a chamfer, the first thread crest) and the
// rest is in shadow. Three picked points make a circle but not a good one,
// and a cylinder fitted to a sliver of bore has no length to hold its axis;
// the face around the hole, though, is a plane the scan knows well. So the
// plane is an input — any plane element, or a coordinate plane — and what the
// marked points decide is where the circle sits in it and how big it is.
//
// Plain arrays in, a CircleFit out: the worker runs it on the scan's
// positions, the tests run it on synthetic points.

import type { CircleFit, FitSettings, MeshGraph, SigmaPreset, Vec3 } from '../types'
import { clippedRefit } from './clip'
import { fitCircle2d } from './circle2d'
import { FitError } from './errors'
import { orthoBasis } from './linalg'
import { minimumZone } from './minZone'

/** The plane the circle lies in. `sigma` is the plane's own scatter — a
 *  measured plane's, zero for a coordinate plane or a construction. */
export interface CirclePlane {
  center: Vec3
  normal: Vec3
  sigma: number
}

export interface CircleInPlaneOptions {
  /** The k of the k·σ outlier cut, as the element's setting has it; 0 keeps
   *  every point. */
  sigma: SigmaPreset
  /** The scan's point spacing where the marking lies, mm. */
  spacing: number
  /** Points further off the plane than this are left out, mm; absent, no
   *  limit. */
  maxDepth?: number
}

/** How many of the plane's own scatters a point must stand off it to count
 *  as being in the hole rather than on the face. A face is scanned with noise
 *  of about σ either side, so 3σ takes in all but a rounding error of it. */
export const OFF_PLANE_SIGMAS = 3

/** The floor under that, in point spacings. A coordinate plane or a
 *  construction has no σ at all, and a measured one can come out
 *  implausibly clean on a small patch; either way, a point nearer the plane
 *  than the scan's own resolution cannot be told from the face. Half a
 *  spacing, because the face's noise is never much finer than the sampling,
 *  and it grows and shrinks with the scan — a fixed distance would be wrong
 *  by a decade between a fine scan and a coarse one. */
export const FLOOR_SPACINGS = 0.5

/** Fewest points off the plane a circle is fitted to. Three fix a circle, and
 *  the clip and the form error want more than that to mean anything. */
export const MIN_OFF_PLANE = 6

/** Below this share of the marking off the plane, the marking is on the face:
 *  the points that do stand off are scatter or the face's own edge, not the
 *  hole. */
export const MIN_OFF_SHARE = 0.02

/** The points of the in-plane cloud are on a line when its narrow side is
 *  this small against its long one. */
const LINE_RATIO = 1e-3

/** A circle this many times wider than the points it was fitted through is a
 *  straight edge with noise on it. */
const MAX_RADIUS_OVER_EXTENT = 100

/** How far off the plane a point must stand to be taken for the hole. */
export function offPlaneThreshold(planeSigma: number, spacing: number): number {
  return Math.max(OFF_PLANE_SIGMAS * (Number.isFinite(planeSigma) ? planeSigma : 0), FLOOR_SPACINGS * spacing)
}

const len = (v: number): string => `${v.toFixed(3)} mm` // units-ok: built in the worker, which holds no display units

export type CircleInPlaneOutput = CircleFit & { region: Uint32Array }

/**
 * The circle through the marked points that stand off the plane, laid in it.
 *
 * Only points further from the plane than `offPlaneThreshold` count, and
 * those no deeper than `maxDepth`: marked points on the face would make a
 * ring round the hole's mouth, and a circle fitted through that is the ring,
 * not the hole. Both sides of the plane count — whether the hole's wall lies
 * on the plane's positive side depends on which way a plane element's normal
 * happened to be turned, or on how a coordinate plane sits against the part,
 * and a point's distance off the face means the same either way.
 *
 * The points are projected onto the plane and the 2D circle fitted through
 * them with the same orthogonal-distance kernel a picked circle uses, under
 * the same k·σ clipping as the other fits. The circle's centre is on the plane
 * and its normal is the plane's; sigma and formError are the radial residuals
 * of the projected points, as circleFromPoints reads them for its own.
 */
export function fitCircleInPlane(
  positions: Float32Array,
  marked: Uint32Array,
  plane: CirclePlane,
  opts: CircleInPlaneOptions,
): CircleInPlaneOutput {
  const nl = Math.hypot(...plane.normal)
  if (!(nl > 0)) throw new FitError('The plane has no direction.')
  const n: Vec3 = [plane.normal[0] / nl, plane.normal[1] / nl, plane.normal[2] / nl]
  const [u, v] = orthoBasis(n)
  const threshold = offPlaneThreshold(plane.sigma, opts.spacing)
  if (opts.maxDepth !== undefined && !(opts.maxDepth > threshold)) {
    throw new FitError(
      `The maximum depth ${len(opts.maxDepth)} is not past ${len(threshold)}, how far off the plane a point must stand to count — raise it, or leave it out.`,
    )
  }

  // Which marked points are in the hole: off the plane by more than the
  // threshold and, if asked, no further than the depth.
  const off: number[] = []
  for (let i = 0; i < marked.length; i++) {
    const j = marked[i] * 3
    const h =
      (positions[j] - plane.center[0]) * n[0] +
      (positions[j + 1] - plane.center[1]) * n[1] +
      (positions[j + 2] - plane.center[2]) * n[2]
    const depth = Math.abs(h)
    if (depth > threshold && (opts.maxDepth === undefined || depth <= opts.maxDepth)) off.push(marked[i])
  }
  const total = marked.length
  if (off.length < total * MIN_OFF_SHARE) {
    throw new FitError(
      `Almost none of the ${total.toLocaleString('en-US')} marked points stand off the plane — ${off.length.toLocaleString('en-US')} lie more than ${len(threshold)} from it${opts.maxDepth !== undefined ? ` and within ${len(opts.maxDepth)} of it` : ''}. The marking is on the face: mark inside the hole's mouth (the chamfer, the first thread) and leave the face around it.`,
    )
  }
  if (off.length < MIN_OFF_PLANE) {
    throw new FitError(
      `Only ${off.length} of the ${total.toLocaleString('en-US')} marked points stand more than ${len(threshold)} off the plane${opts.maxDepth !== undefined ? ` and within ${len(opts.maxDepth)} of it` : ''} — a circle needs at least ${MIN_OFF_PLANE}. Mark more of the hole's mouth.`,
    )
  }
  const region = Uint32Array.from(off)

  // In-plane coordinates of the points, about the plane's own origin.
  const pu = new Float64Array(off.length)
  const pv = new Float64Array(off.length)
  const at = (i: number): [number, number] => {
    const j = off[i] * 3
    const x = positions[j] - plane.center[0]
    const y = positions[j + 1] - plane.center[1]
    const z = positions[j + 2] - plane.center[2]
    return [x * u[0] + y * u[1] + z * u[2], x * v[0] + y * v[1] + z * v[2]]
  }
  let mu = 0
  let mv = 0
  for (let i = 0; i < off.length; i++) {
    ;[pu[i], pv[i]] = at(i)
    mu += pu[i]
    mv += pv[i]
  }
  mu /= off.length
  mv /= off.length

  // Points on a line fix no circle: the narrow side of the cloud's own axes
  // says how far from one they are.
  let suu = 0
  let suv = 0
  let svv = 0
  for (let i = 0; i < off.length; i++) {
    const a = pu[i] - mu
    const b = pv[i] - mv
    suu += a * a
    suv += a * b
    svv += b * b
  }
  const mean = (suu + svv) / 2
  const diff = Math.hypot((suu - svv) / 2, suv)
  const big = mean + diff
  const small = Math.max(mean - diff, 0)
  if (!(big > 0)) throw new FitError('The marked points coincide — they do not define a circle.')
  if (Math.sqrt(small / big) < LINE_RATIO) {
    throw new FitError(
      `The ${off.length.toLocaleString('en-US')} marked points off the plane lie on a line — they do not define a circle. Mark round more of the hole's mouth, not along one side of it.`,
    )
  }

  // The clip works on vertex numbers and positions; the circle is a model in
  // plane coordinates, so the residual projects each point as it goes.
  const clipped = clippedRefit<{ cu: number; cv: number; r: number }>(
    positions,
    region,
    opts.sigma,
    (used) => {
      const a = new Float64Array(used.length)
      const b = new Float64Array(used.length)
      for (let i = 0; i < used.length; i++) {
        const j = used[i] * 3
        const x = positions[j] - plane.center[0]
        const y = positions[j + 1] - plane.center[1]
        const z = positions[j + 2] - plane.center[2]
        a[i] = x * u[0] + y * u[1] + z * u[2]
        b[i] = x * v[0] + y * v[1] + z * v[2]
      }
      return fitCircle2d(a, b)
    },
    (c, x, y, z) => {
      const dx = x - plane.center[0]
      const dy = y - plane.center[1]
      const dz = z - plane.center[2]
      return Math.hypot(dx * u[0] + dy * u[1] + dz * u[2] - c.cu, dx * v[0] + dy * v[1] + dz * v[2] - c.cv) - c.r
    },
  )
  if (!clipped || !Number.isFinite(clipped.model.r) || !(clipped.model.r > 0)) {
    throw new FitError("Couldn't fit a circle through the marked points.")
  }
  const { cu, cv, r } = clipped.model
  const extent = Math.sqrt(big)
  if (r > MAX_RADIUS_OVER_EXTENT * extent) {
    throw new FitError(
      `The marked points off the plane lie almost on a line — the circle through them would be Ø ${len(2 * r)}. Mark round more of the hole's mouth.`,
    )
  }

  const center: Vec3 = [
    plane.center[0] + cu * u[0] + cv * v[0],
    plane.center[1] + cu * u[1] + cv * v[1],
    plane.center[2] + cu * u[2] + cv * v[2],
  ]
  const fit: CircleFit = {
    kind: 'circle',
    center,
    normal: n,
    radius: r,
    sigma: clipped.sigma,
    usedPoints: clipped.used.length,
    regionSize: region.length,
    formError: clipped.span,
    residualMin: clipped.min,
    residualMax: clipped.max,
  }
  // The element keeps no points, so its circularity as the minimum zone of
  // the projected points is taken now, as for a circle through picked ones.
  const flat = new Float64Array(clipped.used.length * 3)
  for (let i = 0; i < clipped.used.length; i++) {
    const j = clipped.used[i] * 3
    const x = positions[j] - plane.center[0]
    const y = positions[j + 1] - plane.center[1]
    const z = positions[j + 2] - plane.center[2]
    const h = x * n[0] + y * n[1] + z * n[2]
    flat[i * 3] = plane.center[0] + x - h * n[0]
    flat[i * 3 + 1] = plane.center[1] + y - h * n[1]
    flat[i * 3 + 2] = plane.center[2] + z - h * n[2]
  }
  const zone = minimumZone(flat, { kind: 'circle', center, normal: n })
  return { ...(zone ? { ...fit, zoneWidth: zone.width } : fit), region }
}

/** The mean length of the mesh edges at the marked vertices, mm: the scan's
 *  point spacing where the marking lies, which is where the face's noise has
 *  to be told from the hole. */
export function markedSpacing(g: MeshGraph, marked: Uint32Array): number {
  let sum = 0
  let count = 0
  for (let i = 0; i < marked.length; i++) {
    const a = marked[i]
    for (let k = g.adjOffsets[a]; k < g.adjOffsets[a + 1]; k++) {
      const b = g.adjList[k]
      sum += Math.hypot(
        g.positions[3 * a] - g.positions[3 * b],
        g.positions[3 * a + 1] - g.positions[3 * b + 1],
        g.positions[3 * a + 2] - g.positions[3 * b + 2],
      )
      count++
    }
  }
  return count > 0 ? sum / count : 0
}

/** The worker's entry: a circle on the vertices marked, in the plane. */
export function fitCircleOnMarked(
  g: MeshGraph,
  marked: Uint32Array,
  plane: CirclePlane,
  settings: FitSettings,
  maxDepth?: number,
): CircleInPlaneOutput {
  return fitCircleInPlane(g.positions, marked, plane, {
    sigma: settings.sigma,
    spacing: markedSpacing(g, marked),
    ...(maxDepth !== undefined ? { maxDepth } : {}),
  })
}
