// SPDX-License-Identifier: AGPL-3.0-only
// End-to-end test of a circle fitted to marked points, in a plane: drives the
// real app in headless Chrome. The part is a generated plate with a chamfered
// Ø 8 hole at a known place, so the answers are known up front. A plane is
// fitted to the face, then a circle is made by marking the hole's mouth with
// the window tool — which takes the face round it too — and choosing that
// plane. Only the marked points off the plane may count: the ring of face in
// the window must not widen the circle, so Ø must come out between the bore's
// 8.0 and the chamfer's 8.5, where the face would have pulled it to 9 and
// over; and the centre must sit on the hole's axis, in the face, with the
// face's normal. Then the plane is taken away from under it: the plane row's
// deletion must take the circle with it.
//
// Prereqs: dev server running (npm run dev), Chrome installed.
//   node scripts/e2e-circle-in-plane.mjs
// Env: CHROME (chrome.exe path), APP_URL, SHOT_DIR.
import {
  canvasRect,
  check,
  click,
  drag,
  finish,
  launchApp,
  loadScan,
  previewReady,
  selectByLabel,
  shotPath,
  sleep,
} from './e2e-lib.mjs'
import { holePlateScan } from './e2e-fixtures.mjs'

const HOLE = [6, -4]
const TOP = 10
const BORE = 4
const CHAMFER = 0.25

const { browser, page, consoleErrors } = await launchApp({ width: 1600, height: 1000 })
await loadScan(page, holePlateScan({ hole: HOLE, bore: BORE, chamfer: CHAMFER, top: TOP }), {
  inputSelector: '[data-test=start-scan] input[type=file]',
})
const rect = await canvasRect(page)

// Seen from above, so a world point is a screen point the maths can find.
await page.evaluate(() => window.__scanruler.scene().viewFrom?.('top'))
await sleep(800)
const screenOf = (p) =>
  page.evaluate(
    (p, rect) => {
      const cam = window.__scanruler.scene().viewport.camera
      cam.updateMatrixWorld()
      const v = cam.position.clone().set(p[0], p[1], p[2]).project(cam)
      return [rect.x + ((v.x + 1) / 2) * rect.w, rect.y + ((1 - v.y) / 2) * rect.h]
    },
    p,
    rect,
  )
const store = () => page.evaluate(() => window.__scanruler.measure.getState())
const circles = () =>
  page.evaluate(() =>
    window.__scanruler.measure.getState().elements.filter((e) => e.kind === 'circle').map((e) => ({ name: e.name, fit: e.fit, source: { type: e.source.type, plane: e.source.plane, selection: e.source.selection?.length } })),
  )

// ---- the face: a plane fitted by one click on it ----------------------------
await click(page, '[data-test=fit-plane]')
await page.mouse.click(...(await screenOf([HOLE[0] + 12, HOLE[1] + 9, TOP])))
check(await previewReady(page), 'a click on the face previews a plane')
await click(page, '[data-test=create-element]')
await sleep(500)

// ---- the circle: the method, the marking, the plane -------------------------
await click(page, '[data-test=fit-circle]')
await page.waitForSelector('[data-test=draft-method]')
await selectByLabel(page, '[data-test=draft-method]', 'Fit to marked points, in a plane')
await page.waitForSelector('[data-test=draft-ref-0]')
check(
  (await page.$('[data-test=draft-select-mode]')) === null,
  'there is no click-to-grow choice: a circle in a plane is marked by hand',
)
check(
  (await page.$eval('[data-test=draft-status]', (e) => e.textContent)).includes('Nothing marked'),
  'it waits for a marking',
)

await click(page, '[data-test=mark-window]')
// A window 5.5 mm either side of the hole: the chamfer, and the face past it.
const [x0, y0] = await screenOf([HOLE[0] - 5.5, HOLE[1] + 5.5, TOP])
const [x1, y1] = await screenOf([HOLE[0] + 5.5, HOLE[1] - 5.5, TOP])
await drag(page, [x0, y0], [x1, y1], { steps: 12, settle: 500 })
const marked = await page.$eval('[data-test=paint-count]', (e) => parseInt(e.textContent.replace(/[^\d]/g, ''), 10))
console.log('marked points:', marked)
check(marked > 200, `the window marks the mouth and the face round it (${marked} points)`)
check(
  (await page.$eval('[data-test=draft-status]', (e) => e.textContent)).includes('Choose the plane'),
  'with no plane chosen it asks for one rather than fitting',
)

await selectByLabel(page, '[data-test=draft-ref-0]', 'Plane 1')
check(await previewReady(page, { tries: 80 }), 'choosing the plane previews the circle')
const preview = await page.$eval('[data-test=draft-status]', (e) => e.textContent.replace(/\s+/g, ' ').trim())
console.log('preview:', preview)
await page.screenshot({ path: shotPath('circle-in-plane-preview.png') })

await click(page, '[data-test=create-element]')
await sleep(600)
const made = await circles()
check(made.length === 1, 'one circle is made — one hole, one circle')
const c = made[0].fit
const planeId = (await store()).elements.find((e) => e.kind === 'plane').id
check(made[0].source.type === 'fitted' && made[0].source.plane?.ref === planeId && made[0].source.selection > 200, 'it keeps its marking and its plane as its recipe')
const diameter = c.radius * 2
console.log('circle Ø', diameter, 'centre', c.center, 'normal', c.normal, 'σ', c.sigma, 'used', c.usedPoints, 'of', c.regionSize)
check(
  diameter >= 2 * BORE - 0.01 && diameter <= 2 * (BORE + CHAMFER) + 0.01,
  `Ø ${diameter.toFixed(3)} lies between the bore's ${2 * BORE} and the chamfer's ${2 * (BORE + CHAMFER)} — the face ring did not widen it`,
)
// The camera looks down at an angle on a hole off its axis, so the window
// takes some of the wall on one side with the chamfer: a partial arc, and the
// centre is as good as the fit's own scatter says.
const off = Math.hypot(c.center[0] - HOLE[0], c.center[1] - HOLE[1])
check(off < c.sigma, `the centre is on the hole's axis within the fit's σ (${off.toFixed(4)} off, σ ${c.sigma.toFixed(4)})`)
check(Math.abs(c.center[2] - TOP) < 0.005, `the centre is in the face, z ${c.center[2].toFixed(4)}`)
check(Math.abs(Math.abs(c.normal[2]) - 1) < 1e-4, "its normal is the face's")
check(c.usedPoints < marked, `fewer points were used than were marked (${c.usedPoints} of ${marked})`)

// ---- it follows its plane, and goes with it ---------------------------------
await page.evaluate((id) => {
  const s = window.__scanruler.measure.getState()
  const plane = s.elements.find((e) => e.id === id)
  const n = plane.fit.normal
  s.resolveFit(id, { ...plane.fit, center: plane.fit.center.map((v, i) => v + 0.1 * n[i]), region: new Uint32Array(0) })
}, planeId)
await sleep(1200)
const lifted = (await circles())[0].fit
const planeFit = (await store()).elements.find((e) => e.id === planeId).fit
const h = (lifted.center[0] - planeFit.center[0]) * planeFit.normal[0] + (lifted.center[1] - planeFit.center[1]) * planeFit.normal[1] + (lifted.center[2] - planeFit.center[2]) * planeFit.normal[2]
check(Math.abs(h) < 1e-3, `the plane re-fitted 0.1 higher, the circle is fitted again in it (off it by ${h.toExponential(1)})`)

await page.evaluate((id) => window.__scanruler.measure.getState().removeElement(id), planeId)
await sleep(300)
check((await circles()).length === 0, 'deleting the plane deletes the circle built on it')

await page.screenshot({ path: shotPath('circle-in-plane-done.png') })
await finish(browser, consoleErrors)
