import { atAngle, clamp, readNumber, summarize } from './photometry'
import type { Luminaire, Opening } from './photometry'

export type RoomView = 'plan' | 'iso' | 'x' | 'y'

export interface RoomDraft {
  units: 'metric' | 'imperial'
  grid: 25 | 40
  length: string
  width: string
  height: string
  workplane: string
  mounting: 'recessed' | 'surface' | 'suspended'
  mountingHeight: string
  reflectCeiling: string
  reflectWalls: string
  reflectFloor: string
  target: string
  quantity: string
  automatic: boolean
  rows: string
  columns: string
  spacingX: string
  spacingY: string
}

export interface Scheme {
  id: string
  luminaire: Luminaire
  lightLoss: string
  rotation: 0 | 90 | 180 | 270
  symbol: Opening['shape']
  symbolLength: string
  symbolWidth: string
}

export interface RoomReflectance {
  ceiling: number
  walls: number
  floor: number
}

export interface RoomLayout {
  units: RoomDraft['units']
  grid: RoomDraft['grid']
  length: number
  width: number
  height: number
  workplane: number
  fixtureHeight: number
  mountingDistance: number
  rows: number
  columns: number
  spacingX: number
  spacingY: number
  edgeX: number
  edgeY: number
  required: number
  installed: number
  average: number
  powerDensity: number
  rcr: number
  ccr: number
  fcr: number
  cu: number
  lightLoss: number
  reflectance: RoomReflectance
  flux: number
  downRatio: number
  peakCandela: number
  automatic: boolean
}

export type RoomIssue = 'size' | 'reflectance' | 'target' | 'spacing' | 'room-fit' | 'light-loss' | 'flux' | 'layout-size'

export interface GridResult {
  values: Float64Array
  average: number
  min: number
  max: number
}

const metresPerFoot = 0.3048
const luxPerFootCandle = 1 / metresPerFoot ** 2
const radToDeg = 180 / Math.PI
const maxFixtureSamples = 8_000_000

export function initialRoom(): RoomDraft {
  return {
    units: 'metric', grid: 25, length: '10', width: '5', height: '3', workplane: '0.75',
    mounting: 'recessed', mountingHeight: '3', reflectCeiling: '70', reflectWalls: '50',
    reflectFloor: '20', target: '300', quantity: '', automatic: true,
    rows: '4', columns: '7', spacingX: '1.43', spacingY: '1.25',
  }
}

export function makeScheme(luminaire: Luminaire): Scheme {
  return {
    id: crypto.randomUUID(), luminaire, lightLoss: '1', rotation: 0,
    symbol: luminaire.opening.shape,
    symbolLength: String(luminaire.opening.length || 0.1),
    symbolWidth: String(luminaire.opening.width || 0.1),
  }
}

export function roomUnits(units: RoomDraft['units']) {
  return units === 'metric'
    ? { dimension: 'm', illuminance: 'lx', power: 'W/m²' }
    : { dimension: 'ft', illuminance: 'fc', power: 'W/ft²' }
}

export function roomMetreScale(units: RoomDraft['units']) {
  return units === 'metric' ? 1 : metresPerFoot
}

function positive(value: number): boolean {
  return Number.isFinite(value) && value > 0
}

function cavity(height: number, length: number, width: number): number {
  return 5 * height * (length + width) / (length * width)
}

export function chooseArrangement(required: number, aspect: number, fixedCount: boolean) {
  const max = Math.max(8, required)
  let best = { rows: 1, columns: required, score: Infinity }
  for (let rows = 1; rows <= max; rows++) {
    const minimum = Math.ceil(required / rows)
    // Within the allowed range, the score falls until either the ideal aspect
    // or the point where the extra-fixture penalty overtakes the aspect gain.
    const ideal = clamp(Math.min(rows * aspect, 10 / rows), minimum, max)
    const options = fixedCount
      ? [required / rows]
      : [minimum, Math.floor(ideal), Math.ceil(ideal)].sort((a, b) => a - b)
    for (const columns of options) {
      if (!Number.isInteger(columns) || columns < minimum || columns > max) continue
      const score = Math.abs(Math.log(columns / rows / aspect)) + Math.abs(rows * columns - required) * 0.1
      if (score < best.score) best = { rows, columns, score }
    }
  }
  return { rows: best.rows, columns: best.columns }
}

export function planRoom(draft: RoomDraft, scheme: Scheme): { layout?: RoomLayout; issue?: RoomIssue } {
  const [length, width, height, workplane] = [draft.length, draft.width, draft.height, draft.workplane].map(readNumber)
  const fixtureHeight = draft.mounting === 'suspended' ? readNumber(draft.mountingHeight) : height
  if (![length, width, height, fixtureHeight].every(positive) || !Number.isFinite(length * width)
    || !Number.isFinite(workplane) || workplane < 0 || fixtureHeight <= workplane || fixtureHeight > height) {
    return { issue: 'size' }
  }
  const reflection = [draft.reflectCeiling, draft.reflectWalls, draft.reflectFloor].map(readNumber)
  if (reflection.some(value => !Number.isFinite(value) || value < 0 || value > 100)) return { issue: 'reflectance' }
  const [ceiling, wall, floor] = reflection.map(value => value / 100)
  const target = draft.target.trim() ? readNumber(draft.target) : 0
  const count = draft.quantity.trim() ? readNumber(draft.quantity) : 0
  if (draft.automatic && (!Number.isFinite(target) || target < 0 || !Number.isInteger(count) || count < 0)) {
    return { issue: 'target' }
  }
  const lightLoss = readNumber(scheme.lightLoss)
  if (!Number.isFinite(lightLoss) || lightLoss < 0.1 || lightLoss > 1) return { issue: 'light-loss' }
  const summary = summarize(scheme.luminaire)
  const flux = summary.flux
  if (!positive(flux)) return { issue: 'flux' }
  const downRatio = clamp(summary.down / flux, 0, 1)
  const mountingDistance = Math.max(0.1, fixtureHeight - workplane)
  const rcr = cavity(mountingDistance, length, width)
  const reflectanceFactor = clamp(0.55 + ceiling * 0.18 + wall * 0.22 + floor * 0.05, 0.45, 0.95)
  const concentration = summary.peak.gamma <= 45 ? 1.05 : 0.92
  const cu = clamp(downRatio * reflectanceFactor * concentration / (1 + 0.13 * rcr), 0.2, 0.95)
  const area = length * width
  const automatic = draft.automatic && (count > 0 || target > 0)
  let [rows, columns, spacingX, spacingY] = [draft.rows, draft.columns, draft.spacingX, draft.spacingY].map(readNumber)
  const required = automatic ? count || Math.max(1, Math.ceil(target * area / (flux * cu * lightLoss))) : rows * columns
  const maximum = Math.floor(maxFixtureSamples / (draft.grid ** 2))
  if (required > maximum) return { issue: 'layout-size' }
  if (automatic) {
    ({ rows, columns } = chooseArrangement(required, length / width, count > 0))
    spacingX = length / columns
    spacingY = width / rows
  }
  if (![rows, columns].every(value => Number.isInteger(value) && positive(value))
    || ![spacingX, spacingY].every(positive)) return { issue: 'spacing' }
  const installed = rows * columns
  if (installed > maximum) return { issue: 'layout-size' }
  const edgeX = (length - (columns - 1) * spacingX) / 2
  const edgeY = (width - (rows - 1) * spacingY) / 2
  if (edgeX < 0 || edgeY < 0) return { issue: 'room-fit' }

  return {
    layout: {
      units: draft.units, grid: draft.grid, length, width, height, workplane, fixtureHeight,
      mountingDistance, rows, columns, spacingX, spacingY, edgeX, edgeY, required, installed,
      average: installed * flux * cu * lightLoss / area,
      powerDensity: installed * scheme.luminaire.watts / area,
      rcr, ccr: cavity(height - fixtureHeight, length, width), fcr: cavity(workplane, length, width),
      cu, lightLoss, reflectance: { ceiling, walls: wall, floor }, flux, downRatio,
      peakCandela: summary.peak.value, automatic,
    },
  }
}

export function fixturePositions(layout: RoomLayout) {
  return Array.from({ length: layout.installed }, (_, index) => ({
    x: layout.edgeX + index % layout.columns * layout.spacingX,
    y: layout.edgeY + Math.floor(index / layout.columns) * layout.spacingY,
  }))
}

export function calculateGrid(scheme: Scheme, layout: RoomLayout): GridResult {
  const metric = layout.units === 'metric'
  const unit = roomMetreScale(layout.units)
  const dz = Math.max(0.05, layout.mountingDistance * unit)
  const positions = fixturePositions(layout).map(({ x, y }) => ({ x: x * unit, y: y * unit }))
  const values = new Float64Array(layout.grid ** 2)
  for (let y = 0; y < layout.grid; y++) {
    const pointY = (y + 0.5) / layout.grid * layout.width * unit
    for (let x = 0; x < layout.grid; x++) {
      const pointX = (x + 0.5) / layout.grid * layout.length * unit
      let illuminance = 0
      for (const light of positions) {
        const dx = pointX - light.x
        const dy = pointY - light.y
        const horizontalSquared = dx * dx + dy * dy
        const gamma = Math.atan2(Math.sqrt(horizontalSquared), dz) * radToDeg
        if (gamma >= 89.9) continue
        const c = Math.atan2(dx, dy) * radToDeg + scheme.rotation
        const distanceSquared = horizontalSquared + dz * dz
        illuminance += atAngle(scheme.luminaire.grid, gamma, c) * dz / Math.pow(distanceSquared, 1.5)
      }
      if (!metric) illuminance /= luxPerFootCandle
      values[y * layout.grid + x] = illuminance
    }
  }
  return summarizeGrid(values)
}

export function summarizeGrid(values: Float64Array): GridResult {
  let min = Infinity
  let max = 0
  let total = 0
  for (const illuminance of values) {
    min = Math.min(min, illuminance)
    max = Math.max(max, illuminance)
    total += illuminance
  }
  return { values, average: total / values.length, min, max }
}

export function scaleGrid(grid: GridResult, factor: number): GridResult {
  return factor === 1 ? grid : summarizeGrid(grid.values.map(value => value * factor))
}
