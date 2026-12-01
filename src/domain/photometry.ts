export interface IntensityGrid {
  gamma: number[]
  c: number[]
  candela: number[][]
}

export interface Opening {
  shape: 'rectangle' | 'circle'
  length: number
  width: number
  height: number
}

export interface Luminaire {
  grid: IntensityGrid
  model: string
  maker: string
  watts: number
  emitters: number
  opening: Opening
  date: string
  notes: string
  cct?: number
  lampLumens?: number
  origin: 'generated' | 'imported'
  filename: string
}

export interface AngleRow {
  id: number
  gamma: string
  c0: string
  c90: string
}

type Curve = 'cosine' | 'soft' | 'standard' | 'sharp' | 'verySharp'

export interface GeneratorDraft {
  mode: 'simple' | 'angles'
  planes: 'axis' | 'dual'
  curve: Curve
  model: string
  maker: string
  emitters: string
  ledFlux: string
  efficiency: string
  watts: string
  beam0: string
  beam90: string
  shape: Opening['shape']
  length: string
  width: string
  diameter: string
  height: string
  cct: string
  date: string
  notes: string
  angles: AngleRow[]
}

const radians = Math.PI / 180
const tau = Math.PI * 2

export function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

export function readNumber(value: string): number {
  return value.trim() === '' ? NaN : Number(value)
}

export function today(): string {
  const date = new Date()
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(part => String(part).padStart(2, '0')).join('-')
}

export function fileBase(name: string): string {
  const safe = name.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/, '').slice(0, 90)
  if (!safe) return 'photometry'
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(safe) ? '_' + safe : safe
}

export function initialGenerator(): GeneratorDraft {
  return {
    mode: 'simple', planes: 'dual', curve: 'cosine', model: 'DL-36', maker: '',
    emitters: '1', ledFlux: '1000', efficiency: '100', watts: '10', beam0: '36', beam90: '60',
    shape: 'rectangle', length: '0.10', width: '0.10', diameter: '0.045', height: '0',
    cct: '', date: today(), notes: '',
    angles: [
      [0, 1500, 1500], [10, 1220, 1360], [20, 620, 1120], [30, 210, 750],
      [60, 8, 34], [90, 0, 0], [180, 0, 0],
    ].map(([gamma, c0, c90], id) => ({ id, gamma: String(gamma), c0: String(c0), c90: String(c90) })),
  }
}

function upperBound(values: number[], target: number): number {
  let start = 0
  let end = values.length
  while (start < end) {
    const next = (start + end) >>> 1
    if (values[next] <= target) start = next + 1
    else end = next
  }
  return start
}

export function atAngle(grid: IntensityGrid, gamma: number, cAngle: number): number {
  const vertical = grid.gamma
  if (gamma < vertical[0] || gamma > vertical[vertical.length - 1]) return 0
  const right = Math.min(upperBound(vertical, gamma), vertical.length - 1)
  const left = Math.max(0, right - 1)
  const gammaMix = right === left ? 0 : (gamma - vertical[left]) / (vertical[right] - vertical[left])
  const planeValue = (index: number) => {
    const row = grid.candela[index]
    return row[left] + (row[right] - row[left]) * gammaMix
  }
  const horizontal = grid.c
  if (horizontal.length === 1) return planeValue(0)

  let angle = ((cAngle % 360) + 360) % 360
  if (angle < horizontal[0]) angle += 360
  const upper = upperBound(horizontal, angle)
  const before = upper - 1
  const wrap = upper === horizontal.length
  const after = wrap ? 0 : upper
  const angleAfter = horizontal[after] + (wrap ? 360 : 0)
  const mix = (angle - horizontal[before]) / (angleAfter - horizontal[before])
  const value = planeValue(before)
  return value + (planeValue(after) - value) * mix
}

export function fluxBetween(grid: IntensityGrid, from = 0, to = 180): number {
  const profiles = grid.candela.map(row => {
    let flux = 0
    for (let index = 1; index < grid.gamma.length; index++) {
      const a = grid.gamma[index - 1]
      const b = grid.gamma[index]
      const start = Math.max(from, a)
      const end = Math.min(to, b)
      if (end <= start) continue
      const y0 = row[index - 1] * Math.sin(a * radians)
      const y1 = row[index] * Math.sin(b * radians)
      const mean = y0 + (y1 - y0) * ((start + end) / 2 - a) / (b - a)
      flux += mean * (end - start) * radians
    }
    return flux
  })
  if (profiles.length === 1) return profiles[0] * tau

  return profiles.reduce((sum, value, index) => {
    const next = (index + 1) % profiles.length
    const distance = grid.c[next] - grid.c[index] + (next === 0 ? 360 : 0)
    return sum + (value + profiles[next]) * distance * radians / 2
  }, 0)
}

export function peakIntensity(grid: IntensityGrid) {
  let value = 0
  let gamma = 0
  let c = grid.c[0] ?? 0
  grid.candela.forEach((row, plane) => {
    row.forEach((candela, index) => {
      if (candela > value) {
        value = candela
        gamma = grid.gamma[index]
        c = grid.c[plane]
      }
    })
  })
  return { value, gamma, c }
}

export function beamWidth(grid: IntensityGrid, plane: number): number | null {
  const nadir = atAngle(grid, 0, plane)
  if (nadir <= 0) return null
  const angles = grid.gamma.filter(gamma => gamma > 0 && gamma < 90)
  angles.push(90)
  const firstCrossing = (c: number) => {
    let lastAngle = 0
    let lastValue = nadir
    let crossing: number | null = null
    for (const gamma of angles) {
      const value = atAngle(grid, gamma, c)
      if (value > nadir + nadir * 0.000001) return null
      if (crossing === null && value <= nadir / 2) {
        crossing = lastAngle + (lastValue - nadir / 2) / (lastValue - value) * (gamma - lastAngle)
      }
      lastAngle = gamma
      lastValue = value
    }
    return crossing
  }
  const a = firstCrossing(plane)
  const b = firstCrossing(plane + 180)
  return a === null || b === null ? null : a + b
}

export function summarize(luminaire: Luminaire) {
  const { grid, watts } = luminaire
  const flux = fluxBetween(grid)
  return {
    flux,
    down: fluxBetween(grid, 0, 90),
    peak: peakIntensity(grid),
    efficacy: watts > 0 ? flux / watts : null,
    beam0: beamWidth(grid, 0),
    beam90: grid.c.length > 1 ? beamWidth(grid, 90) : null,
  }
}

const curveShape: Record<Curve, number> = {
  cosine: 1, soft: 0.75, standard: 1.25, sharp: 2, verySharp: 3,
}

function simpleIntensity(gamma: number, beam: number, shape: number): number {
  if (gamma >= 90) return 0
  const relative = Math.log(Math.cos(gamma * radians)) / Math.log(Math.cos(beam * radians / 2))
  return 0.5 ** (relative ** shape)
}

export function createLuminaire(draft: GeneratorDraft): { luminaire: Luminaire | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {}
  const number = (field: keyof GeneratorDraft, min: number, max: number, label: string, integer = false) => {
    const value = readNumber(String(draft[field]))
    if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      errors[field] = label
    }
    return value
  }

  const model = draft.model.trim()
  if (!model) errors.model = '请输入灯具型号'
  const watts = number('watts', 0.01, 1e7, '功率应为大于 0 的数')
  const height = number('height', 0, 9.999, '发光面高度应在 0–9.999 m 之间')
  const diameter = draft.shape === 'circle' ? number('diameter', 0.001, 9.999, '直径应在 0.001–9.999 m 之间') : 0
  const length = draft.shape === 'circle' ? diameter : number('length', 0.001, 9.999, '长度应在 0.001–9.999 m 之间')
  const width = draft.shape === 'circle' ? diameter : number('width', 0.001, 9.999, '宽度应在 0.001–9.999 m 之间')
  const cct = draft.cct.trim() ? number('cct', 1, 99999, '色温应为正整数', true) : undefined
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) errors.date = '请选择日期'
  const dual = draft.planes === 'dual'
  const c = dual ? Array.from({ length: 72 }, (_, index) => index * 5) : [0]
  const gamma = Array.from({ length: 181 }, (_, index) => index)
  let candela: number[][] = []
  let emitters = 1

  if (draft.mode === 'simple') {
    emitters = number('emitters', 1, 1000000, 'LED 数量应为正整数', true)
    const ledFlux = number('ledFlux', 0.01, 1e7, '单颗光通量应大于 0')
    const efficiency = number('efficiency', 0.01, 100, '灯具效率应在 0.01%–100% 之间')
    const beam0 = number('beam0', 2, 120, '光束角应在 2°–120° 之间')
    const beam90 = dual ? number('beam90', 2, 120, '光束角应在 2°–120° 之间') : beam0
    if (!Object.keys(errors).length) {
      candela = c.map(orientation => {
        const weight = Math.sin(orientation * radians) ** 2
        const beam = 1 / Math.sqrt((1 - weight) / beam0 ** 2 + weight / beam90 ** 2)
        return gamma.map(angle => simpleIntensity(angle, beam, curveShape[draft.curve]))
      })
      const rawFlux = fluxBetween({ c, gamma, candela })
      const scale = emitters * ledFlux * efficiency / 100 / rawFlux
      candela = candela.map(row => row.map(value => value * scale))
    }
  } else {
    const keys = draft.angles.map(row => ({
      gamma: readNumber(row.gamma), c0: readNumber(row.c0), c90: readNumber(dual ? row.c90 : row.c0),
    })).sort((a, b) => a.gamma - b.gamma)
    const valid = keys.every((row, index) => Number.isInteger(row.gamma) && row.gamma >= 0 && row.gamma <= 180
      && row.gamma !== keys[index - 1]?.gamma
      && [row.c0, row.c90].every(cd => Number.isFinite(cd) && cd >= 0 && cd <= 1e9))
    if (!valid || keys[0]?.gamma !== 0 || keys.at(-1)?.gamma !== 180) {
      errors.angles = '请使用互不重复的 0°–180° 整数角度，保留两个端点，并填写非负光强。'
    } else if ([keys[0], keys.at(-1)!].some(row => row.c0 !== row.c90)) {
      errors.angles = '0° 和 180° 是各 C 平面的共用方向，光强值须一致。'
    } else {
      let segment = 1
      const sections = gamma.map(angle => {
        while (angle > keys[segment].gamma) segment++
        const a = keys[segment - 1]
        const b = keys[segment]
        const ratio = (angle - a.gamma) / (b.gamma - a.gamma)
        return [a.c0 + (b.c0 - a.c0) * ratio, a.c90 + (b.c90 - a.c90) * ratio]
      })
      candela = c.map(orientation => {
        const weight = Math.sin(orientation * radians) ** 2
        return sections.map(([a, b]) => a + (b - a) * weight)
      })
      if (fluxBetween({ gamma, c, candela }) <= 0) errors.angles = '至少一个角度区间需要有正光强。'
    }
  }

  if (Object.keys(errors).length) return { luminaire: null, errors }
  return {
    errors,
    luminaire: {
      grid: { c, gamma, candela }, model, maker: draft.maker.trim(), watts, emitters,
      opening: { shape: draft.shape, length, width, height }, cct,
      date: draft.date, notes: draft.notes.trim(), origin: 'generated', filename: fileBase(model) + '.ies',
    },
  }
}
