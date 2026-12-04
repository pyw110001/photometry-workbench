import { describe, expect, it } from 'vitest'
import { importPhotometry } from './photometricFiles'
import { calculateGrid, initialRoom, makeScheme, planRoom } from './room'
import type { RoomDraft, Scheme } from './room'
import { createRoomSolver } from './roomReflection'

const measuredFixture = makeScheme(importPhotometry(`IESNA:LM-63-2002
[TEST] ROOM-ANALYTIC
TILT=NONE
1 -1 2 4 2 1 2 0.10 0.10 0
1 1 7.2
0 45 90 180
0 90
1000 800 50 0
1000 400 50 0
`, 'analytic-asymmetric.ies'))

function roomWith(draft: Partial<RoomDraft>, scheme: Scheme = measuredFixture) {
  const result = planRoom({ ...initialRoom(), automatic: false, ...draft }, scheme)
  expect(result.issue).toBeUndefined()
  return result.layout!
}

const rectangularGrid = {
  grid: 'custom', sampleColumns: '3', sampleRows: '2',
  marginXStart: '2', marginXEnd: '2', marginYStart: '0.5', marginYEnd: '0.5',
} as const

describe('workplane accuracy and comparison conditions', () => {
  it('uses imported absolute candela once and matches axial and off-axis point-source values', () => {
    const layout = roomWith({
      length: '6', width: '6', workplane: '1', rows: '1', columns: '1',
      grid: 'custom', sampleColumns: '3', sampleRows: '3',
    })
    const { values } = calculateGrid(measuredFixture, layout)
    const distanceSquared = 2 ** 2 + 2 ** 2
    expect(values[4]).toBeCloseTo(2000 / 2 ** 2, 10)
    expect(values[7]).toBeCloseTo(1600 * 2 / distanceSquared ** 1.5, 10)
    expect(values[5]).toBeCloseTo(800 * 2 / distanceSquared ** 1.5, 10)
    const rotated = calculateGrid({ ...measuredFixture, rotation: 90 }, layout)
    expect(rotated.values[4]).toBe(values[4])
    expect(rotated.values[7]).toBe(values[5])
    expect(rotated.values[5]).toBe(values[7])
  })

  it('uses the real optical separation, including at angles close to horizontal', () => {
    const layout = roomWith({
      length: '120', height: '0.8', workplane: '0.76', rows: '1', columns: '1',
      grid: 'custom', sampleColumns: '3', sampleRows: '1',
    })
    const { values } = calculateGrid(measuredFixture, layout)
    const axial = 2000 / 0.04 ** 2
    const gamma = Math.atan2(40, 0.04) * 180 / Math.PI
    const candela = 800 + (100 - 800) * (gamma - 45) / 45
    expect(values[1]).toBeCloseTo(axial, 6)
    expect(values[2]).toBeCloseTo(candela * 0.04 / (40 ** 2 + 0.04 ** 2) ** 1.5, 12)
  })

  it('supports measured photometric centres at a different height from the mounting point', () => {
    const draft = { grid: 'custom', sampleColumns: '1', sampleRows: '1', rows: '1', columns: '1' } as const
    const nominal = roomWith(draft)
    const measured = roomWith({ ...draft, photometricHeight: '2.9' })
    expect(measured.mountingHeight).toBe(3)
    expect(measured.fixtureHeight).toBe(2.9)
    expect(measured.average).toBe(nominal.average)
    expect(calculateGrid(measuredFixture, measured).values[0]).toBeCloseTo(2000 / (2.9 - 0.75) ** 2, 10)
  })

  it('shares asymmetric rectangular workplane coordinates across layers and invalidates earlier samples', () => {
    const solve = createRoomSolver()
    const wide = roomWith({ ...rectangularGrid, marginXStart: '0' })
    const wideResult = solve(measuredFixture, wide)
    const layout = roomWith(rectangularGrid)
    expect(layout.workplaneGrid).toEqual({ minX: 2, maxX: 8, minY: 0.5, maxY: 4.5, xs: [3, 5, 7], ys: [1.5, 3.5] })
    const result = solve(measuredFixture, layout)
    const single = roomWith({
      grid: 'custom', sampleColumns: '1', sampleRows: '1',
      marginXStart: '4', marginXEnd: '4', marginYStart: '2.5', marginYEnd: '0.5',
    })
    const onePoint = solve(measuredFixture, single)
    expect(result.reflectionStatus).toBe('ready')
    for (const layer of ['direct', 'reflected', 'total'] as const) {
      expect(result[layer]!.values).toHaveLength(6)
      expect(result[layer]!.values).not.toEqual(wideResult[layer]!.values)
      expect(result[layer]!.values[4]).toBe(onePoint[layer]!.values[0])
    }
    expect(result.total!.values.every((value, index) => value === result.direct.values[index] + result.reflected!.values[index])).toBe(true)
    const black = solve(measuredFixture, { ...layout, reflectance: { ceiling: 0, walls: 0, floor: 0 } })
    expect(black.direct.values).toEqual(result.direct.values)
    expect(black.total?.values).toEqual(result.direct.values)
    expect(black.reflected?.values.every(value => value === 0)).toBe(true)
  })

  it('applies the maintenance factor and dimming once to every layer and the lumen estimate', () => {
    const solve = createRoomSolver()
    const full = roomWith(rectangularGrid)
    const baseline = solve(measuredFixture, full)
    const adjusted = { ...measuredFixture, lightLoss: '0.8', outputPercent: '50' }
    const dimmed = roomWith(rectangularGrid, adjusted)
    const result = solve(adjusted, dimmed)
    for (const layer of ['direct', 'reflected', 'total'] as const) {
      result[layer]!.values.forEach((value, index) => expect(value).toBeCloseTo(baseline[layer]!.values[index] * 0.4, 9))
    }
    expect(dimmed.average).toBeCloseTo(full.average * 0.4, 9)
    expect(dimmed.powerDensity).toBe(full.powerDensity)
    expect(dimmed.installed).toBe(full.installed)
    expect(planRoom(initialRoom(), adjusted).layout!.required).toBeGreaterThan(planRoom(initialRoom(), measuredFixture).layout!.required)
  })

  it('keeps a fixed layout usable with lights off and rejects impossible automatic targets', () => {
    const inactive = { ...measuredFixture, outputPercent: '0' }
    const room = roomWith({ ...rectangularGrid, reflectCeiling: '100', reflectWalls: '100', reflectFloor: '100' }, inactive)
    const result = createRoomSolver()(inactive, room)
    expect(result.reflectionStatus).toBe('ready')
    expect(result.total).toMatchObject({ average: 0, min: 0, max: 0 })
    expect(result.total?.values).toHaveLength(6)
    expect(planRoom(initialRoom(), inactive).issue).toBe('no-output-target')
    expect(planRoom({ ...initialRoom(), quantity: '27' }, inactive).layout?.installed).toBe(27)
  })

  it('validates setbacks, point counts and dimming while accepting saved legacy settings', () => {
    const room = initialRoom()
    expect(planRoom({ ...room, marginXStart: '5', marginXEnd: '5' }, measuredFixture).issue).toBe('workplane-range')
    expect(planRoom({ ...room, marginYEnd: '-1' }, measuredFixture).issue).toBe('workplane-range')
    expect(planRoom({ ...room, grid: 'custom', sampleColumns: '2.5' }, measuredFixture).issue).toBe('workplane-grid')
    expect(planRoom({ ...room, grid: 'custom', sampleColumns: '65', sampleRows: '64' }, measuredFixture).issue).toBe('workplane-grid')
    expect(planRoom(room, { ...measuredFixture, outputPercent: '101' }).issue).toBe('light-output')
    expect(planRoom(room, { ...measuredFixture, outputPercent: undefined }).layout?.lightFactor).toBe(1)
  })
})
