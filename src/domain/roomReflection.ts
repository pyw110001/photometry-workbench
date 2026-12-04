import { atAngle } from './photometry'
import type { IntensityGrid } from './photometry'
import { calculateGrid, fixturePositions, roomMetreScale, scaleGrid, summarizeGrid } from './room'
import type { GridResult, RoomLayout, Scheme } from './room'
import { createReflectionRoom, firstSurfacePatch, workplaneTransfer } from './roomGeometry'
import type { ReflectionRoom, Vector } from './roomGeometry'

export type IlluminanceLayer = 'total' | 'direct' | 'reflected'
export type ReflectionStatus = 'pending' | 'ready' | 'iteration-limit' | 'no-steady-state' | 'unavailable'

export interface RoomIlluminance {
  direct: GridResult
  reflected: GridResult | null
  total: GridResult | null
  reflectionStatus: ReflectionStatus
}

export interface RoomCalculationRequest {
  id: number
  scheme: Scheme
  layout: RoomLayout
}

export type RoomCalculationMessage =
  | { id: number; result: RoomIlluminance }
  | { id: number; failed: true }

const radians = Math.PI / 180
const maximumBounces = 64

function angleEdges(measured: number[], end: number, maximumStep: number): number[] {
  const edges = [0]
  for (const angle of [...measured, end]) {
    const start = edges[edges.length - 1]
    if (angle <= start || angle > end) continue
    const segments = Math.max(1, Math.ceil((angle - start) / maximumStep))
    for (let segment = 1; segment < segments; segment++) edges.push(start + (angle - start) * segment / segments)
    edges.push(angle)
  }
  return edges
}

function emissionDirections(grid: IntensityGrid, rotation: number, count: number): Vector[] {
  const rotational = grid.c.length === 1
  const dense = grid.c.length * grid.gamma.length > 200_000
  const planes = rotational ? [0, 360] : angleEdges(grid.c, 360, dense ? Infinity : 5)
  const gamma = angleEdges(grid.gamma, 180, dense ? Infinity : 1)
  const polarCosines = gamma.map(angle => Math.cos(angle * radians))
  const sectors = planes.length - 1
  const cumulative = new Float64Array(sectors * (gamma.length - 1))
  let flux = 0

  // Integrate intensity over solid-angle cells. Retain measured knots so a
  // narrow beam is still represented in the angular distribution.
  for (let band = 0; band < gamma.length - 1; band++) {
    const middleGamma = (gamma[band] + gamma[band + 1]) / 2
    const cosineWidth = polarCosines[band] - polarCosines[band + 1]
    for (let sector = 0; sector < sectors; sector++) {
      const width = planes[sector + 1] - planes[sector]
      flux += atAngle(grid, middleGamma, planes[sector] + width / 2) * width * radians * cosineWidth
      cumulative[band * sectors + sector] = flux
    }
  }
  if (!(flux > 0) || !Number.isFinite(flux)) return []

  const directions: Vector[] = []
  let cell = 0
  for (let index = 0; index < count; index++) {
    const stratum = (index + 0.5) / count * flux
    while (cell < cumulative.length - 1 && cumulative[cell] <= stratum) cell++
    const band = Math.floor(cell / sectors)
    const sector = cell % sectors
    const polarOffset = ((index + 0.5) * 0.7548776662466927) % 1
    const azimuthOffset = ((index + 0.5) * 0.6180339887498949) % 1
    const cosine = polarCosines[band] + polarOffset * (polarCosines[band + 1] - polarCosines[band])
    const azimuth = planes[sector] + azimuthOffset * (planes[sector + 1] - planes[sector])
    const heading = (azimuth - (rotational ? 0 : rotation)) * radians
    const horizontal = Math.sqrt(Math.max(0, 1 - cosine ** 2))
    // Type C is measured from nadir. Its C angle follows the direct solver's atan2(dx, dy).
    directions.push([horizontal * Math.sin(heading), horizontal * Math.cos(heading), -cosine])
  }
  return directions
}

function surfaceIlluminance(room: ReflectionRoom, scheme: Scheme, layout: RoomLayout, raysPerFixture: number): Float64Array | null {
  const rayCount = Math.min(raysPerFixture, Math.floor(2_000_000 / layout.installed))
  const directions = emissionDirections(scheme.luminaire.grid, scheme.rotation, rayCount)
  if (directions.length === 0) return null

  const hits = new Uint32Array(room.patches.length)
  const z = layout.fixtureHeight / layout.height * room.size[2]
  for (const position of fixturePositions(layout)) {
    const origin: Vector = [
      Math.min(1, Math.max(0, position.x / layout.length)) * room.size[0],
      Math.min(1, Math.max(0, position.y / layout.width)) * room.size[1],
      z,
    ]
    for (const direction of directions) {
      const index = firstSurfacePatch(room, origin, direction)
      if (index >= 0) hits[index]++
    }
  }
  const fluxPerRay = layout.flux / directions.length
  return Float64Array.from(hits, (count, index) => count * fluxPerRay / room.patches[index].area)
}

function weightedSum(weights: Float64Array, start: number, values: Float64Array): number {
  let sum = 0
  for (let index = 0; index < values.length; index++) sum += weights[start + index] * values[index]
  return sum
}

export function solveDiffuseBounces(transfer: Float64Array, reflectance: Float64Array, incident: Float64Array) {
  const count = reflectance.length
  const outgoing = new Float64Array(count)
  let contribution = incident.map((value, index) => value * reflectance[index])
  let next = new Float64Array(count)
  let twoBounceGain = 0
  for (let index = 0; index < count; index++) {
    twoBounceGain = Math.max(twoBounceGain, reflectance[index] * weightedSum(transfer, index * count, reflectance))
  }

  for (let bounce = 0; bounce < maximumBounces; bounce++) {
    let brightest = 0
    let added = 0
    for (let index = 0; index < count; index++) {
      outgoing[index] += contribution[index]
      brightest = Math.max(brightest, outgoing[index])
      added = Math.max(added, contribution[index])
    }
    // Bound the remaining series in pairs of bounces, including rooms with
    // individual fully reflective surfaces and a lossy surface elsewhere.
    const remaining = twoBounceGain < 1 ? 2 * added / (1 - twoBounceGain) : Infinity
    if (added === 0 || remaining <= Math.max(0.01, brightest * 0.005)) return { outgoing, converged: true }
    if (bounce + 1 === maximumBounces) break
    for (let index = 0; index < count; index++) {
      next[index] = reflectance[index] * weightedSum(transfer, index * count, contribution)
    }
    const previous = contribution
    contribution = next
    next = previous
  }
  return { outgoing, converged: false }
}

export function directOnly(direct: GridResult, reflectionStatus: 'pending' | 'unavailable' | 'no-steady-state'): RoomIlluminance {
  return { direct, total: null, reflected: null, reflectionStatus }
}

export function createRoomSolver({ surfaceDivisions = 10, raysPerFixture = 4096 } = {}) {
  let geometryCache: { key: string; room: ReflectionRoom | null } | undefined
  let workplaneCache: { key: string; weights: Float64Array | null } | undefined
  let incidentCache: { key: string; values: Float64Array | null } | undefined
  let directCache: { key: string; grid: GridResult } | undefined

  return (scheme: Scheme, layout: RoomLayout, onDirect?: (grid: GridResult) => void): RoomIlluminance => {
    const unit = roomMetreScale(layout.units)
    const dimensions: Vector = [layout.length * unit, layout.width * unit, layout.height * unit]
    const geometryKey = dimensions.join('/')
    const fixtureKey = [scheme.id, scheme.rotation, layout.rows, layout.columns, layout.edgeX, layout.edgeY,
      layout.spacingX, layout.spacingY, layout.units, layout.fixtureHeight,
      layout.fixtureLocations?.flatMap(({ x, y }) => [x, y]).join(','), layout.flux].join('/')
    const { xs, ys } = layout.workplaneGrid
    const planeKey = [geometryKey, layout.workplane * unit, xs.join(','), ys.join(',')].join('/')
    const { lightFactor } = layout
    if (lightFactor === 0) {
      const dark = summarizeGrid(new Float64Array(xs.length * ys.length))
      return { direct: dark, reflected: dark, total: dark, reflectionStatus: 'ready' }
    }
    const directKey = [planeKey, fixtureKey].join('/')
    if (directCache?.key !== directKey) directCache = { key: directKey, grid: calculateGrid(scheme, layout) }
    const direct = scaleGrid(directCache.grid, lightFactor)

    const { ceiling, walls, floor } = layout.reflectance
    if (ceiling === 0 && walls === 0 && floor === 0) {
      const reflected = summarizeGrid(new Float64Array(direct.values.length))
      return { direct, reflected, total: direct, reflectionStatus: 'ready' }
    }
    if (ceiling === 1 && walls === 1 && floor === 1) return directOnly(direct, 'no-steady-state')
    onDirect?.(direct)

    if (geometryCache?.key !== geometryKey) {
      geometryCache = { key: geometryKey, room: createReflectionRoom(dimensions, surfaceDivisions) }
    }
    const room = geometryCache.room
    if (!room) return directOnly(direct, 'unavailable')

    const incidentKey = geometryKey + '/' + fixtureKey
    if (incidentCache?.key !== incidentKey) {
      incidentCache = { key: incidentKey, values: surfaceIlluminance(room, scheme, layout, raysPerFixture) }
    }
    if (workplaneCache?.key !== planeKey) {
      workplaneCache = {
        key: planeKey,
        weights: workplaneTransfer(room, layout.workplane * unit, xs.map(x => x * unit), ys.map(y => y * unit)),
      }
    }
    const { weights } = workplaneCache
    const incident = incidentCache.values
    if (!weights || !incident) return directOnly(direct, 'unavailable')

    const reflectance = Float64Array.from(room.patches, ({ face }) => layout.reflectance[face.material])
    const { outgoing, converged } = solveDiffuseBounces(room.transfer, reflectance, incident)
    const conversion = unit ** 2 * lightFactor
    const values = new Float64Array(direct.values.length)
    for (let index = 0; index < values.length; index++) {
      values[index] = weightedSum(weights, index * outgoing.length, outgoing) * conversion
    }
    const reflected = summarizeGrid(values)
    if (!Number.isFinite(reflected.average)) return directOnly(direct, 'unavailable')
    const total = summarizeGrid(direct.values.map((value, index) => value + values[index]))
    return { direct, reflected, total, reflectionStatus: converged ? 'ready' : 'iteration-limit' }
  }
}
