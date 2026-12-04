import { describe, expect, it } from 'vitest'
import { createLuminaire, initialGenerator } from './photometry'
import { calculateGrid, centeredSamples, initialRoom, makeScheme, planRoom } from './room'
import type { RoomDraft, Scheme } from './room'
import { createReflectionRoom, workplaneTransfer } from './roomGeometry'
import { createRoomSolver, solveDiffuseBounces } from './roomReflection'

const fixture = makeScheme(createLuminaire({
  ...initialGenerator(), planes: 'axis', beam0: '60', watts: '20', ledFlux: '2000',
}).luminaire!)
const manualRoom: RoomDraft = {
  ...initialRoom(), length: '10', width: '10', height: '10', automatic: false,
  rows: '4', columns: '4', spacingX: '2.4', spacingY: '3', grid: 40,
}
const black = { reflectCeiling: '0', reflectWalls: '0', reflectFloor: '0' }

function layout(draft: Partial<RoomDraft>, scheme: Scheme = fixture) {
  const result = planRoom({ ...manualRoom, ...draft }, scheme)
  expect(result.issue).toBeUndefined()
  return result.layout!
}

describe('room surface interreflection', () => {
  it('preserves the direct grid and adds a spatial contribution as wall reflectance increases', () => {
    const solve = createRoomSolver()
    const dark = layout(black)
    const zero = solve(fixture, dark)
    expect(zero.direct).toEqual(calculateGrid(fixture, dark))
    expect(zero.reflected?.values.every(value => value === 0)).toBe(true)
    expect(zero.total?.values).toEqual(zero.direct.values)

    let previous = zero.total!
    for (const reflectWalls of ['10', '50', '90']) {
      const result = solve(fixture, layout({ reflectWalls }))
      expect(result.reflectionStatus).toBe('ready')
      expect(result.direct).toBe(zero.direct)
      const { total, reflected } = result
      expect(total?.average).toBeGreaterThan(previous.average)
      expect(reflected!.max - reflected!.min).toBeGreaterThan(0)
      expect(total!.values.every((value, index) =>
        value >= previous.values[index] && value === result.direct.values[index] + reflected!.values[index],
      )).toBe(true)
      previous = total!
    }
  })

  it('recovers the steady-state solution for uniform surface illuminance', () => {
    const room = createReflectionRoom([3, 4, 5])!
    const count = room.patches.length
    const incident = new Float64Array(count).fill(100)
    const reflectance = new Float64Array(count).fill(0.5)
    const { outgoing, converged } = solveDiffuseBounces(room.transfer, reflectance, incident)
    expect(converged).toBe(true)
    // Each surface reflects 50 lx on the first bounce, then 25 lx, then 12.5 lx, ...
    expect(Array.from(outgoing).every(value => Math.abs(value - 100) < 0.5)).toBe(true)
    const projection = workplaneTransfer(room, 0.75, centeredSamples(0, 3, 25), centeredSamples(0, 4, 25))!
    for (const point of [0, 312, 624]) {
      let reflected = 0
      for (let patch = 0; patch < count; patch++) reflected += projection[point * count + patch] * outgoing[patch]
      expect(Math.abs(reflected - 100)).toBeLessThan(0.5)
    }
  })

  it('admits suspended uplight to the ceiling and includes the floor through further bounces', () => {
    const solve = createRoomSolver()
    const uplight = makeScheme({
      ...fixture.luminaire,
      grid: { c: [0], gamma: [0, 90, 135, 180], candela: [[0, 0, 200, 350]] },
    })
    const whiteCeiling = { ...black, reflectCeiling: '70' }
    const suspended = solve(uplight, layout({ ...whiteCeiling, mounting: 'suspended', mountingHeight: '8' }, uplight))
    expect(suspended.direct.average).toBe(0)
    expect(suspended.reflected?.average).toBeGreaterThan(0)
    const flush = solve(uplight, layout(whiteCeiling, uplight))
    expect(flush.reflected?.average).toBe(0)

    const blackFloor = solve(fixture, layout({ reflectFloor: '0' }))
    const whiteFloor = solve(fixture, layout({ reflectFloor: '70' }))
    expect(whiteFloor.reflected?.average).toBeGreaterThan(blackFloor.reflected!.average)
    const floorAlone = solve(fixture, layout({ ...black, reflectFloor: '70' }))
    expect(floorAlone.reflected?.average).toBe(0)
  })

  it('uses the Type C mounting orientation in both direct and reflected distributions', () => {
    const solve = createRoomSolver()
    const original = makeScheme(createLuminaire(initialGenerator()).luminaire!)
    const rotated = { ...original, rotation: 90 } as const
    const centralRoom = { rows: '1', columns: '1', grid: 25 } as const
    const a = solve(original, layout(centralRoom, original))
    const b = solve(rotated, layout(centralRoom, rotated))
    const x = 6
    const y = 15
    const point = y * 25 + x
    const rotatedPoint = x * 25 + (24 - y)
    expect(a.direct.values[point]).toBeCloseTo(b.direct.values[rotatedPoint], 8)
    expect(a.reflected!.values[point]).toBeCloseTo(b.reflected!.values[rotatedPoint], 8)
  })

  it('applies the light loss once and converts the equivalent working plane to foot-candles', () => {
    const solve = createRoomSolver()
    const metric = solve(fixture, layout({}))
    const dimmed = { ...fixture, lightLoss: '0.5' }
    const loss = solve(dimmed, layout({}, dimmed))
    const feet = (meters: string) => String(Number(meters) / 0.3048)
    const imperial = solve(fixture, layout({
      units: 'imperial', length: feet(manualRoom.length), width: feet(manualRoom.width), height: feet(manualRoom.height),
      workplane: feet(manualRoom.workplane), spacingX: feet(manualRoom.spacingX), spacingY: feet(manualRoom.spacingY),
    }))
    for (const component of ['direct', 'reflected', 'total'] as const) {
      expect(loss[component]?.average).toBeCloseTo(metric[component]!.average / 2, 8)
      expect(imperial[component]!.average / 0.3048 ** 2).toBeCloseTo(metric[component]!.average, 7)
    }
  })

  it('reports high-reflectance limits and keeps the direct layer available', () => {
    const solve = createRoomSolver()
    const estimate = solve(fixture, layout({ reflectCeiling: '99', reflectWalls: '99', reflectFloor: '99' }))
    expect(estimate.reflectionStatus).toBe('iteration-limit')
    expect(estimate.total?.values.every(Number.isFinite)).toBe(true)
    const perfect = solve(fixture, layout({ reflectCeiling: '100', reflectWalls: '100', reflectFloor: '100' }))
    expect(perfect.reflectionStatus).toBe('no-steady-state')
    expect(perfect.total).toBeNull()
    expect(perfect.reflected).toBeNull()
    expect(perfect.direct).toBe(estimate.direct)
  })
})
