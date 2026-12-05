// SPDX-License-Identifier: AGPL-3.0-only
// A circle fitted to marked points in a plane, through element.fit_marked and
// the stores behind it: a plate with a chamfered bore Ø 8, tilted and moved
// off the origin, in the in-process worker (see commandKit.ts). What the fit
// must get right is known — the bore's centre and diameter — and what the
// element must keep: its plane, its recipe, and its place in a project.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { collectProject, applyScanPart } from '../src/app/project'
import { validateManifest } from '../src/core/project/manifest'
import { rigidFromAxisAngle, rigidApply, rigidInvert } from '../src/core/deviation/rigid'
import type { PlaneFit, Vec3 } from '../src/core/types'
import { useStore } from '../src/state/store'
import { holePlateSoup } from './holePlate'
import { refused, run, startHeadless, stlBytes, undoLabels, type Headless } from './commandKit'
import { sources as projectSourcesKit } from './projectKit'

interface El {
  id: number
  name: string
  kind: string
  fit: { center: Vec3; normal: Vec3; radius: number; sigma: number; usedPoints: number; regionSize: number } | null
  assumed?: number
  source: { type: string; markedPoints?: number; plane?: number; maxDepth?: number; sigmaCutoff?: number }
}
interface Answer {
  element: El
  inPlane?: { plane: string; marked: number; offPlane: number; used: number; maxDepth?: number }
}

const HOLE: [number, number] = [6, -4]
const TOP = 10
const R = 4

// The plate turned 20° about X, 15° about Y and moved: its face is a tilted
// plane well off the origin.
const pose = (() => {
  const a = rigidFromAxisAngle([1, 0, 0], (20 * Math.PI) / 180)
  const b = rigidFromAxisAngle([0, 1, 0], (15 * Math.PI) / 180)
  const move = (p: Vec3): Vec3 => {
    const q = new Float64Array(3)
    const r = new Float64Array(3)
    rigidApply(a, p[0], p[1], p[2], q)
    rigidApply(b, q[0], q[1], q[2], r)
    return [r[0] + 40, r[1] - 25, r[2] + 60]
  }
  return move
})()
const soupTilted = (() => {
  const s = holePlateSoup({ hole: HOLE, top: TOP })
  const out = new Float32Array(s.length)
  for (let i = 0; i < s.length; i += 3) out.set(pose([s[i], s[i + 1], s[i + 2]]), i)
  return out
})()
const HOLE_AT = (depth: number): Vec3 => pose([HOLE[0], HOLE[1], TOP - depth])
const FACE_AT: Vec3 = pose([20, 10, TOP])

let headless: Headless
beforeAll(async () => {
  headless = await startHeadless()
}, 60_000)
afterAll(() => headless.stop())

const els = () => useStore.getState().elements
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const height = (p: Vec3, plane: PlaneFit) => (p[0] - plane.center[0]) * plane.normal[0] + (p[1] - plane.center[1]) * plane.normal[1] + (p[2] - plane.center[2]) * plane.normal[2]

/** Mark the bore's wall alone, 2.4 to 5.6 deep: a ball about the axis. */
async function markWall() {
  await run('scan.query', { near: { at: HOLE_AT(4), radius: 4.3 }, mark: true })
}
/** Mark the mouth: the chamfer, the wall below it and the face round it. */
async function markMouth() {
  await run('scan.query', { near: { at: HOLE_AT(2.5), radius: 6 }, mark: true })
}
async function openTilted() {
  await run('scan.open', { bytes: stlBytes(soupTilted), name: 'plate.stl', discard: true })
  return (await run<{ element: El }>('element.fit', { kind: 'plane', at: { point: FACE_AT }, name: 'Face' })).element
}
const planeFit = (id: number) => els().find((e) => e.id === id)!.fit as PlaneFit
const settle = () => new Promise((r) => setTimeout(r, 60))

describe('element.fit_marked: a circle in a plane', () => {
  let face: El
  beforeAll(async () => {
    face = await openTilted()
  })

  it('fits the bore from its wall alone, in a plane element, to the known centre and diameter', async () => {
    await markWall()
    const r = await run<Answer>('element.fit_marked', { kind: 'circle', marked: true, plane: 'Face' })
    const c = r.element.fit!
    expect(r.element.kind).toBe('circle')
    expect(c.radius * 2).toBeCloseTo(2 * R, 2)
    expect(dist(c.center, HOLE_AT(0))).toBeLessThan(0.01)
    const plane = planeFit(face.id)
    // In the plane, and the plane's own normal.
    expect(Math.abs(height(c.center, plane))).toBeLessThan(1e-4)
    expect(c.normal).toEqual(plane.normal)
    // The recipe: marked, the plane's id, and the cut-off the circle was fitted with.
    expect(r.element.source).toMatchObject({ type: 'fitted', plane: face.id, sigmaCutoff: 3 })
    expect(r.element.source.markedPoints).toBeGreaterThan(50)
    expect(r.inPlane).toMatchObject({ plane: 'Face', marked: r.element.source.markedPoints })
    expect(r.inPlane!.offPlane).toBe(r.inPlane!.marked)
  })

  it('leaves the face round the mouth out: the ring on it does not pull the circle outward', async () => {
    await markMouth()
    const r = await run<Answer>('element.fit_marked', { kind: 'circle', marked: true, plane: face.id })
    const c = r.element.fit!
    // The marking holds the face's ring, which stands on the plane and is not used.
    expect(r.inPlane!.offPlane).toBeLessThan(r.inPlane!.marked)
    // The wall's rings far outnumber the chamfer's three, whose wider points
    // the 3σ cut treats as strays: the bore's radius, not the ring of face.
    expect(c.radius).toBeGreaterThanOrEqual(R - 1e-3)
    expect(c.radius).toBeLessThan(R + 0.2)
    expect(dist(c.center, HOLE_AT(0))).toBeLessThan(0.02)
    // Every point kept, the chamfer's wider ring pulls it out — a circle through all of it.
    const all = await run<Answer>('element.fit_marked', { kind: 'circle', marked: true, plane: face.id, sigma: 0 })
    expect(all.element.fit!.radius).toBeGreaterThan(R + 0.05)
    expect(all.element.fit!.radius).toBeLessThan(R + 0.8)
    expect(all.element.fit!.usedPoints).toBe(all.inPlane!.offPlane)
  })

  it('keeps Assumed Ø and Align working on it, and the depth limit as part of the recipe', async () => {
    await markMouth()
    const r = await run<Answer>('element.fit_marked', {
      kind: 'circle', marked: true, plane: 'Face', maxDepth: 5, assumed: 8, orient: { to: 'Face' }, name: 'M8',
    })
    expect(r.element.name).toBe('M8')
    expect(r.element.assumed).toBe(8)
    expect(r.element.source).toMatchObject({ plane: face.id, maxDepth: 5 })
    expect(r.inPlane).toMatchObject({ maxDepth: 5 })
    expect(r.inPlane!.offPlane).toBeLessThan(r.inPlane!.marked)
  })

  it('is one undo step', async () => {
    await markWall()
    const before = els().length
    await run('element.fit_marked', { kind: 'circle', marked: true, plane: 'Face' })
    expect(els().length).toBe(before + 1)
    expect(undoLabels().at(-1)).toBe('Agent: fit circle to a marked surface')
    await run('history.undo')
    expect(els().length).toBe(before)
  })

  it('refuses a circle with no plane, a plane on any other kind, and the wrong kind of plane', async () => {
    await markWall()
    expect((await refused('element.fit_marked', { kind: 'circle', marked: true })).message).toMatch(/fitted in a plane — give plane/)
    expect((await refused('element.fit_marked', { kind: 'plane', marked: true, plane: 'Face' })).message).toMatch(/plane and maxDepth are for a circle, not a plane/)
    const ball = els().find((e) => e.kind === 'circle')
    if (ball) expect((await refused('element.fit_marked', { kind: 'circle', marked: true, plane: ball.id })).code).toBe('invalid_input')
    expect((await refused('element.fit_marked', { kind: 'circle', marked: true, plane: 'Nowhere' })).code).toBe('not_found')
  })

  it('refuses a marking that is all face, saying to mark inside the hole’s mouth', async () => {
    const before = els().length
    await run('scan.query', { near: { at: FACE_AT, radius: 5 }, mark: true })
    const e = await refused('element.fit_marked', { kind: 'circle', marked: true, plane: 'Face' })
    expect(e.message).toMatch(/^Almost none of the [\d,]+ marked points stand off the plane — 0 lie more than 0\.\d{3} mm from it\./)
    expect(e.message).toMatch(/mark inside the hole's mouth/)
    expect(els().length).toBe(before)
  })

  it('refuses too few points off the plane, with the count and the threshold', async () => {
    // Three wall vertices and a patch of face: a handful off the plane in a lot on it is "almost none"; ten and four is "too few".
    const wall = await run<{ vertices: number[] }>('scan.query', { near: { at: HOLE_AT(4), radius: 4.3 }, fields: 'ids', limit: 4 })
    const face4 = await run<{ vertices: number[] }>('scan.query', { near: { at: FACE_AT, radius: 5 }, fields: 'ids', limit: 6 })
    const e = await refused('element.fit_marked', { kind: 'circle', vertices: [...wall.vertices, ...face4.vertices], plane: 'Face' })
    expect(e.message).toMatch(new RegExp(`^Only 4 of the ${wall.vertices.length + face4.vertices.length} marked points stand more than 0\\.\\d{3} mm off the plane — a circle needs at least 6\\.`))
  })

  it('follows its plane: fitted again, in the plane where it now stands', async () => {
    await markWall()
    const made = (await run<Answer>('element.fit_marked', { kind: 'circle', marked: true, plane: 'Face', name: 'Follower' })).element
    const plane = planeFit(face.id)
    // The plane re-fitted 0.3 higher, as a re-fit of it would leave it.
    const lifted: PlaneFit = { ...plane, center: [plane.center[0] + 0.3 * plane.normal[0], plane.center[1] + 0.3 * plane.normal[1], plane.center[2] + 0.3 * plane.normal[2]] }
    useStore.getState().resolveFit(face.id, { ...lifted, region: new Uint32Array(0) })
    await settle()
    const now = els().find((e) => e.id === made.id)!.fit as unknown as El['fit'] & object
    expect(Math.abs(height(now!.center, lifted))).toBeLessThan(1e-4)
    expect(now!.radius * 2).toBeCloseTo(2 * R, 2)
    useStore.getState().resolveFit(face.id, { ...plane, region: new Uint32Array(0) })
    await settle()
    const back = els().find((e) => e.id === made.id)!.fit as unknown as El['fit'] & object
    expect(Math.abs(height(back!.center, plane))).toBeLessThan(1e-4)
  })

  it('is fitted again on a scan swap, from its recipe', async () => {
    const made = els().find((e) => e.name === 'Follower')!
    const before = made.fit as unknown as { center: Vec3; radius: number }
    await headless.session.swap.remeasureScan(true)
    const now = els().find((e) => e.id === made.id)!.fit as unknown as { center: Vec3; radius: number }
    expect(dist(now.center, before.center)).toBeLessThan(1e-4)
    expect(now.radius).toBeCloseTo(before.radius, 5)
  })

  it('moves with the part when it is aligned, and stays in its plane', async () => {
    await markWall()
    const made = (await run<Answer>('element.fit_marked', { kind: 'circle', marked: true, plane: 'Face', name: 'Aligned' })).element
    const m = rigidFromAxisAngle([0, 0, 1], 0.3)
    expect(await headless.session.alignment.applyAlignment(m)).toBe(true)
    await settle()
    const el = els().find((e) => e.id === made.id)!.fit as unknown as El['fit'] & object
    const out = new Float64Array(3)
    const at = HOLE_AT(0)
    rigidApply(m, at[0], at[1], at[2], out)
    expect(dist(el!.center, [out[0], out[1], out[2]])).toBeLessThan(0.01)
    expect(Math.abs(height(el!.center, planeFit(face.id)))).toBeLessThan(1e-4)
    expect(el!.radius * 2).toBeCloseTo(2 * R, 2)
  })

  it('is deleted with its plane, as a construction is', async () => {
    const made = els().filter((e) => e.kind === 'circle').map((e) => e.id)
    expect(made.length).toBeGreaterThan(0)
    await run('element.remove', { element: face.id })
    expect(els().some((e) => made.includes(e.id))).toBe(false)
  })
})

describe('a circle in a coordinate plane', () => {
  it('fits in the XY plane, which has no σ, with the floor set by the scan’s spacing', async () => {
    // The face at z = 0 itself: the XY plane through the origin.
    await run('scan.open', { bytes: stlBytes(holePlateSoup({ hole: HOLE, top: 0 })), name: 'flat.stl', discard: true })
    await run('scan.query', { box: { min: [-4, -10, -6], max: [16, 2, -2] }, mark: true })
    const r = await run<Answer>('element.fit_marked', { kind: 'circle', marked: true, plane: 'XY', sigma: 2 })
    const c = r.element.fit!
    expect(c.radius).toBeCloseTo(R, 3)
    expect(dist(c.center, [HOLE[0], HOLE[1], 0])).toBeLessThan(1e-3)
    expect(c.normal).toEqual([0, 0, 1])
    expect(r.element.source).toMatchObject({ plane: -1, sigmaCutoff: 2 })
    expect(r.inPlane!.plane).toBe('XY plane')
    // A coordinate plane does not move with the part: aligned, the circle is
    // fitted again in the plane where it still is.
    const turned = rigidFromAxisAngle([1, 0, 0], 0.05)
    expect(await headless.session.alignment.applyAlignment(turned)).toBe(true)
    await settle()
    const after = els().find((e) => e.id === r.element.id)!.fit as unknown as El['fit'] & object
    expect(after!.normal).toEqual([0, 0, 1])
    expect(Math.abs(after!.center[2])).toBeLessThan(1e-4)
    await headless.session.alignment.applyAlignment(rigidInvert(turned))
    // The Z plane named the other way, and by its words.
    await run('scan.query', { box: { min: [-4, -10, -6], max: [16, 2, -2] }, mark: true })
    const again = await run<Answer>('element.fit_marked', { kind: 'circle', marked: true, plane: 'xy plane' })
    expect(again.element.source.plane).toBe(-1)
  })
})

describe('in a project', () => {
  beforeEach(async () => {
    await run('scan.open', { bytes: stlBytes(soupTilted), name: 'plate.stl', discard: true })
  })

  it('saves its plane and depth, opens again, and is fitted anew on the scan', async () => {
    await run('element.fit', { kind: 'plane', at: { point: FACE_AT }, name: 'Face' })
    await markWall()
    const made = (await run<Answer>('element.fit_marked', { kind: 'circle', marked: true, plane: 'Face', maxDepth: 6, name: 'Bore' })).element
    const { manifest } = collectProject({ ...projectSources() }, null, '0.0.0')
    const text = JSON.parse(JSON.stringify(manifest))
    expect(text.scan.elements.find((e: { name: string }) => e.name === 'Bore').source).toMatchObject({ type: 'fitted', plane: { ref: made.source.plane, maxDepth: 6 } })
    expect(() => validateManifest(text)).not.toThrow()

    // Open it on a session that has the scan but no elements.
    useStore.getState().removeElement(made.id)
    useStore.getState().removeElement(els().find((e) => e.name === 'Face')!.id)
    expect(els()).toHaveLength(0)
    applyScanPart(text.scan)
    const circle = els().find((e) => e.name === 'Bore')!
    expect(circle.source).toMatchObject({ type: 'fitted', plane: { ref: made.source.plane, maxDepth: 6 } })
    // Re-fit as the project opens does: the surface it was measured on, again.
    const failed = await headless.session.measure.runFit(circle.id, circle.kind, [], circle.source.type === 'fitted' ? circle.source.selection : undefined, false)
    expect(failed).toBeNull()
    const fit = els().find((e) => e.id === circle.id)!.fit as unknown as { radius: number; center: Vec3 }
    expect(fit.radius).toBeCloseTo(R, 2)
    expect(dist(fit.center, HOLE_AT(0))).toBeLessThan(0.01)
  })

  it('opens a project from before it as it always did, and refuses a plane on anything but a circle', () => {
    const { manifest } = collectProject({ ...projectSources() }, null, '0.0.0')
    const old = JSON.parse(JSON.stringify(manifest))
    old.scan.elements = [
      { id: 1, kind: 'plane', name: 'Plane 1', color: '#abc', source: { type: 'fitted', seeds: [3], settings: { method: 'gaussian', sigma: 3 } }, status: 'done', visible: true },
      { id: 2, kind: 'circle', name: 'Circle 1', color: '#abc', source: { type: 'picked' }, status: 'done', visible: true, fit: { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 4, sigma: 0, usedPoints: 3, regionSize: 3 } },
    ]
    expect(() => validateManifest(old)).not.toThrow()
    old.scan.elements[0].source.plane = { ref: -1 }
    expect(() => validateManifest(old)).toThrow()
    old.scan.elements[0].kind = 'circle'
    old.scan.elements[0].source.plane = { ref: 7 }
    expect(() => validateManifest(old)).not.toThrow()
    old.scan.elements[0].source.plane = { ref: -9 }
    expect(() => validateManifest(old)).toThrow()
  })
})
const projectSources = () => ({ ...(projectSourcesKit()) })
