import type { RoomReflectance } from './room'

export type Vector = [number, number, number]
type Axis = 0 | 1 | 2
type Corners = [Vector, Vector, Vector, Vector]
type Bounds = [u0: number, u1: number, v0: number, v1: number]

interface Face {
  axis: Axis
  uAxis: Axis
  vAxis: Axis
  position: number
  columns: number
  rows: number
  firstPatch: number
  material: keyof RoomReflectance
}

interface Patch {
  face: Face
  bounds: Bounds
  corners: Corners
  center: Vector
  area: number
}

export interface ReflectionRoom {
  size: Vector
  extent: number
  faces: Face[]
  patches: Patch[]
  transfer: Float64Array
}

function facePoint(face: Face, u: number, v: number): Vector {
  const point: Vector = [0, 0, 0]
  point[face.axis] = face.position
  point[face.uAxis] = u
  point[face.vAxis] = v
  return point
}

function patchCorners(face: Face, [u0, u1, v0, v1]: Bounds): Corners {
  return [facePoint(face, u0, v0), facePoint(face, u1, v0), facePoint(face, u1, v1), facePoint(face, u0, v1)]
}

// The contour integral gives the cosine-weighted solid angle of a planar
// rectangle, including directions close to the edge of a receiving surface.
function projectedFraction(origin: Vector, normal: Axis, corners: Corners): number {
  let integral = 0
  let [ax, ay, az] = corners[3]
  ax -= origin[0]
  ay -= origin[1]
  az -= origin[2]
  for (const corner of corners) {
    const bx = corner[0] - origin[0]
    const by = corner[1] - origin[1]
    const bz = corner[2] - origin[2]
    const crossX = ay * bz - az * by
    const crossY = az * bx - ax * bz
    const crossZ = ax * by - ay * bx
    const length = Math.sqrt(crossX ** 2 + crossY ** 2 + crossZ ** 2)
    if (length > 0) {
      const component = normal === 0 ? crossX : normal === 1 ? crossY : crossZ
      integral += component / length * Math.atan2(length, ax * bx + ay * by + az * bz)
    }
    ax = bx
    ay = by
    az = bz
  }
  return Math.abs(integral) / (2 * Math.PI)
}

function normalizeRow(weights: Float64Array, start: number, count: number, sum: number): boolean {
  if (!(sum > 0) || !Number.isFinite(sum)) return false
  for (let index = start; index < start + count; index++) weights[index] /= sum
  return true
}

export function createReflectionRoom(dimensions: Vector, longestSideDivisions = 10): ReflectionRoom | null {
  const extent = Math.max(...dimensions)
  const size: Vector = [dimensions[0] / extent, dimensions[1] / extent, dimensions[2] / extent]
  const divisions = size.map(length => Math.max(1, Math.round(length * longestSideDivisions)))
  const faces: Face[] = []
  const patches: Patch[] = []

  for (const axis of [0, 1, 2] as const) {
    const uAxis = ((axis + 1) % 3) as Axis
    const vAxis = ((axis + 2) % 3) as Axis
    for (const upper of [false, true]) {
      const face: Face = {
        axis, uAxis, vAxis, position: upper ? size[axis] : 0,
        columns: divisions[uAxis], rows: divisions[vAxis], firstPatch: patches.length,
        material: axis === 2 ? (upper ? 'ceiling' : 'floor') : 'walls',
      }
      faces.push(face)
      const area = dimensions[uAxis] / face.columns * (dimensions[vAxis] / face.rows)
      if (!(area > 0) || !Number.isFinite(area)) return null

      for (let row = 0; row < face.rows; row++) {
        const v0 = row / face.rows * size[vAxis]
        const v1 = (row + 1) / face.rows * size[vAxis]
        for (let column = 0; column < face.columns; column++) {
          const u0 = column / face.columns * size[uAxis]
          const u1 = (column + 1) / face.columns * size[uAxis]
          const bounds: Bounds = [u0, u1, v0, v1]
          patches.push({
            face, bounds, corners: patchCorners(face, bounds), area,
            center: facePoint(face, (u0 + u1) / 2, (v0 + v1) / 2),
          })
        }
      }
    }
  }

  const count = patches.length
  const transfer = new Float64Array(count ** 2)
  for (let index = 0; index < count; index++) {
    const receiver = patches[index]
    const start = index * count
    let sum = 0
    for (let column = 0; column < count; column++) {
      const source = patches[column]
      if (source.face === receiver.face) continue
      const fraction = projectedFraction(receiver.center, receiver.face.axis, source.corners)
      transfer[start + column] = fraction
      sum += fraction
    }
    if (!normalizeRow(transfer, start, count, sum)) return null
  }
  return { size, extent, faces, patches, transfer }
}

function cornersAbove(patch: Patch, height: number): Corners | null {
  const { face } = patch
  if (face.axis === 2) return face.position > height ? patch.corners : null

  const [u0, u1, v0, v1] = patch.bounds
  const lower = face.uAxis === 2 ? u0 : v0
  const upper = face.uAxis === 2 ? u1 : v1
  if (upper <= height) return null
  if (lower >= height) return patch.corners
  return patchCorners(face, face.uAxis === 2 ? [height, u1, v0, v1] : [u0, u1, height, v1])
}

export function workplaneTransfer(room: ReflectionRoom, height: number, xs: number[], ys: number[]): Float64Array | null {
  const z = height / room.extent
  const count = room.patches.length
  const visible = room.patches.map(patch => cornersAbove(patch, z))
  const weights = new Float64Array(xs.length * ys.length * count)
  const xPositions = xs.map(x => x / room.extent)
  const yPositions = ys.map(y => y / room.extent)
  for (let y = 0; y < ys.length; y++) {
    for (let x = 0; x < xs.length; x++) {
      const point: Vector = [xPositions[x], yPositions[y], z]
      const start = (y * xs.length + x) * count
      let sum = 0
      for (let column = 0; column < count; column++) {
        const corners = visible[column]
        if (!corners) continue
        const fraction = projectedFraction(point, 2, corners)
        weights[start + column] = fraction
        sum += fraction
      }
      if (!normalizeRow(weights, start, count, sum)) return null
    }
  }
  return weights
}

export function firstSurfacePatch(room: ReflectionRoom, origin: Vector, direction: Vector): number {
  let distance = Infinity
  let side = 0
  for (let axis = 0; axis < 3; axis++) {
    const component = direction[axis]
    if (component === 0) continue
    const boundary = component > 0 ? room.size[axis] : 0
    const hitDistance = (boundary - origin[axis]) / component
    if (hitDistance < distance) {
      distance = hitDistance
      side = 2 * axis + (component > 0 ? 1 : 0)
    }
  }
  // A beam emitted through the back of a flush fixture leaves the room at its source.
  if (distance <= 0 || !Number.isFinite(distance)) return -1

  const { uAxis, vAxis, columns, rows, firstPatch } = room.faces[side]
  const u = (origin[uAxis] + direction[uAxis] * distance) / room.size[uAxis]
  const v = (origin[vAxis] + direction[vAxis] * distance) / room.size[vAxis]
  const column = Math.min(columns - 1, Math.max(0, Math.floor(u * columns)))
  const row = Math.min(rows - 1, Math.max(0, Math.floor(v * rows)))
  return firstPatch + row * columns + column
}
