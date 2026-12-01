import { describe, expect, it } from 'vitest'
import { parseIES, parseLDT, sampleIntensity } from '@ies-tools/core'
import { atAngle, createLuminaire, fluxBetween, initialGenerator, summarize } from './photometry'
import type { GeneratorDraft } from './photometry'
import { exportIES, exportLDT, importPhotometry } from './photometricFiles'
import { calculateGrid, chooseArrangement, initialRoom, makeScheme, planRoom } from './room'

function create(overrides: Partial<GeneratorDraft> = {}) {
  const { luminaire, errors } = createLuminaire({ ...initialGenerator(), ...overrides })
  expect(errors).toEqual({})
  expect(luminaire).not.toBeNull()
  return luminaire!
}

describe('Type C photometry and interchange', () => {
  it('normalizes to the requested flux and preserves two beam widths', () => {
    const fixture = create({ emitters: '5', ledFlux: '200', efficiency: '80', watts: '8' })
    const stats = summarize(fixture)
    expect(stats.flux).toBeCloseTo(800, 8)
    expect(stats.efficacy).toBeCloseTo(100, 8)
    expect(stats.beam0).toBeCloseTo(36, 7)
    expect(stats.beam90).toBeCloseTo(60, 7)
    expect(atAngle(fixture.grid, 23, 90)).toBeCloseTo(atAngle(fixture.grid, 23, 270), 9)
    expect(atAngle(fixture.grid, 150, 90)).toBe(0)
  })

  it('interpolates 1° samples and keeps absolute candela at the entered angles', () => {
    const fixture = create({ mode: 'angles' })
    expect(fixture.grid.gamma).toHaveLength(181)
    expect(atAngle(fixture.grid, 10, 0)).toBe(1220)
    expect(atAngle(fixture.grid, 15, 0)).toBe(920)
    expect(atAngle(fixture.grid, 30, 90)).toBe(750)
    expect(atAngle(fixture.grid, 30, 270)).toBe(750)
  })

  it('rejects duplicate angles, invalid fields, and zero advanced flux', () => {
    const draft = initialGenerator()
    const duplicate = draft.angles.map((row, index) => index === 1 ? { ...row, gamma: '0' } : row)
    expect(createLuminaire({ ...draft, mode: 'angles', angles: duplicate }).errors.angles).toBeTruthy()
    expect(createLuminaire({ ...draft, ledFlux: '' }).errors.ledFlux).toBeTruthy()
    expect(createLuminaire({ ...draft, mode: 'angles', angles: draft.angles.map(row => ({ ...row, c0: '0', c90: '0' })) }).luminaire).toBeNull()
  })

  for (const planes of ['axis', 'dual'] as const) {
    it('round-trips ' + planes + ' distributions through independent IES and LDT parsing', () => {
      const fixture = create({ planes, shape: 'circle', diameter: '0.045', cct: '3000' })
      const iesText = exportIES(fixture)
      const ldtText = exportLDT(fixture)
      expect(iesText.startsWith('IESNA:LM-63-2002\r\n')).toBe(true)
      expect(Math.max(...iesText.split('\r\n').map(line => line.length))).toBeLessThanOrEqual(256)
      const parsedIES = parseIES(iesText)
      const parsedLDT = parseLDT(ldtText)
      expect(parsedIES.dimensions).toEqual({ width: -0.045, length: -0.045, height: 0 })
      expect(parsedIES.verticalAngles).toEqual(fixture.grid.gamma)
      expect(parsedIES.inputWatts).toBe(10)
      expect(parsedLDT.lampSets[0]).toMatchObject({ lampCount: -1, watts: 10, colorTemperature: '3000' })
      expect(parsedLDT.cAngles).toEqual(fixture.grid.c)
      expect(parsedLDT.gammaAngles).toEqual(fixture.grid.gamma)
      expect(parsedLDT.luminousArea).toMatchObject({ length: 45, width: 0 })

      const ies = importPhotometry(iesText, 'roundtrip.ies')
      const ldt = importPhotometry(ldtText, 'roundtrip.ldt')
      expect(ies.opening).toEqual(ldt.opening)
      expect(ies.opening.shape).toBe('circle')
      expect(ies.cct).toBe(ldt.cct)
      expect(ies.origin).toBe('generated')
      expect(ldt.origin).toBe('generated')
      expect(ies.lampLumens).toBeCloseTo(ldt.lampLumens!, 4)
      expect(summarize(ies).flux).toBeCloseTo(1000, 4)
      expect(summarize(ldt).flux).toBeCloseTo(1000, 4)
      for (const gamma of [0, 15, 36, 58, 91, 180]) {
        for (const c of [0, 23, 90, 127, 180, 270, 355]) {
          const source = atAngle(fixture.grid, gamma, c)
          expect(atAngle(ies.grid, gamma, c)).toBeCloseTo(source, 6)
          expect(atAngle(ldt.grid, gamma, c)).toBeCloseTo(source, 6)
          expect(sampleIntensity(parsedIES, gamma, c)).toBeCloseTo(source, 6)
        }
      }
    })
  }

  it('imports packed LDT direct ratios and IES CCT metadata from other exporters', () => {
    const fixture = create({ planes: 'dual', cct: '3000' })
    const ldtText = exportLDT(fixture)
    const lines = ldtText.split('\r\n')
    const firstRatio = 32 // The fixed header and one lamp set.
    lines.splice(firstRatio, 10, lines.slice(firstRatio, firstRatio + 10).join(' '))
    const packed = importPhotometry(lines.join('\n'), 'packed.ldt')
    const regular = importPhotometry(ldtText, 'regular.ldt')
    expect(packed.grid).toEqual(regular.grid)
    expect(packed.cct).toBe(3000)

    const iesText = exportIES(fixture).replace('[LAMP] LED 3000 K', '[LAMP] LED\r\n[CCT] 3000 K')
    expect(importPhotometry(iesText, 'cct.ies').cct).toBe(3000)
  })

  it('partitions uplight and downlight without losing flux at the zone boundaries', () => {
    const draft = initialGenerator()
    const fixture = create({ mode: 'angles', angles: [
      ...draft.angles.slice(0, -1),
      { id: 19, gamma: '120', c0: '10', c90: '40' },
      draft.angles.at(-1)!,
    ] })
    const summed = fluxBetween(fixture.grid, 0, 30) + fluxBetween(fixture.grid, 30, 60)
      + fluxBetween(fixture.grid, 60, 90) + fluxBetween(fixture.grid, 90, 180)
    expect(fluxBetween(fixture.grid, 90, 180)).toBeGreaterThan(0)
    expect(summed).toBeCloseTo(fluxBetween(fixture.grid), 9)
  })

  it('rejects malformed inputs instead of creating drawable photometry', () => {
    expect(() => importPhotometry('invalid', 'sample.ies')).toThrow()
    expect(() => importPhotometry('invalid', 'sample.ldt')).toThrow()
    expect(() => importPhotometry('invalid', 'sample.txt')).toThrow('unsupported-file')
  })
})

describe('rectangular room calculation', () => {
  const fixture = create({ planes: 'axis' })
  const scheme = makeScheme(fixture)

  it('matches the 36° reference room through layout and direct grid output', () => {
    const { layout } = planRoom(initialRoom(), scheme)
    expect(layout).toMatchObject({ required: 26, columns: 7, rows: 4, installed: 28, powerDensity: 5.6 })
    expect(layout?.average).toBeCloseTo(325, 0)
    const grid = calculateGrid(scheme, layout!)
    expect(grid.values).toHaveLength(625)
    expect(grid.average).toBeCloseTo(500, 0)
    expect(grid.min).toBeCloseTo(209, 0)
    expect(grid.max).toBeCloseTo(639, 0)
    expect(grid.min / grid.average).toBeCloseTo(0.42, 2)
    expect(grid.min / grid.max).toBeCloseTo(0.33, 2)
  })

  it('matches the reference search across target sizes and room aspect ratios', () => {
    for (const aspect of [0.25, 0.8, 1, 2, 3.8, 17, 90]) {
      for (const required of [1, 2, 5, 12, 26, 39, 71]) {
        let best = { rows: 0, columns: 0, score: Infinity }
        for (let rows = 1; rows <= Math.max(8, required); rows++) {
          for (let columns = 1; columns <= Math.max(8, required); columns++) {
            if (rows * columns < required) continue
            const score = Math.abs(Math.log(columns / rows / aspect)) + Math.abs(rows * columns - required) * 0.1
            if (score < best.score) best = { rows, columns, score }
          }
        }
        expect(chooseArrangement(required, aspect, false)).toEqual({ rows: best.rows, columns: best.columns })
      }
    }
  })

  it('handles target changes, exact counts, suspended fixtures, and 40×40 samples', () => {
    const room = initialRoom()
    expect(planRoom({ ...room, target: '450' }, scheme).layout).toMatchObject({ required: 39, rows: 5, columns: 8, installed: 40 })
    const fine = { ...room, grid: 40 as const, quantity: '12', mounting: 'suspended' as const, mountingHeight: '2.6' }
    const { layout } = planRoom(fine, scheme)
    expect(layout).toMatchObject({ installed: 12, rows: 2, columns: 6, fixtureHeight: 2.6 })
    expect(calculateGrid(scheme, layout!).values.length).toBe(1600)
  })

  it('converts physical spaces to foot-candles without changing arrangement', () => {
    const metric = { ...initialRoom(), quantity: '12' }
    const feet = (s: string) => String(Number(s) / 0.3048)
    const imperial = {
      ...metric, units: 'imperial' as const, length: feet(metric.length), width: feet(metric.width),
      height: feet(metric.height), workplane: feet(metric.workplane),
    }
    const a = planRoom(metric, scheme).layout!
    const b = planRoom(imperial, scheme).layout!
    expect([a.rows, a.columns]).toEqual([b.rows, b.columns])
    expect(calculateGrid(scheme, b).average / 0.3048 ** 2).toBeCloseTo(calculateGrid(scheme, a).average, 8)
  })

  it('rejects invalid dimensions and manual spacing outside the room', () => {
    expect(planRoom({ ...initialRoom(), workplane: '3' }, scheme).issue).toBe('size')
    expect(planRoom({ ...initialRoom(), automatic: false, spacingX: '3' }, scheme).issue).toBe('room-fit')
    expect(planRoom(initialRoom(), { ...scheme, lightLoss: '0' }).issue).toBe('light-loss')
  })
})
