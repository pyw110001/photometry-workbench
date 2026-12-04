import { useEffect, useRef } from 'react'
import { extractContours } from '@ies-tools/core'
import { atAngle, clamp, peakIntensity, readNumber } from '../domain/photometry'
import type { IntensityGrid } from '../domain/photometry'
import { fixturePositions, roomUnits } from '../domain/room'
import type { GridResult, RoomLayout, RoomView, Scheme } from '../domain/room'
import { displayNumber } from './Fields'

type Point = [number, number]
type Point3 = [number, number, number]
type Painter = (ctx: CanvasRenderingContext2D, width: number, height: number) => void
type Projection = (x: number, y: number, z: number) => Point

const cyan = '#5ee5f6'
const amber = '#ffb75d'
const chartFont = '"Segoe UI", "Microsoft YaHei UI", sans-serif'
const toRadians = Math.PI / 180

function Canvas({ label, paint }: { label: string; paint: Painter }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const draw = () => {
      const { width, height } = canvas.getBoundingClientRect()
      if (!width || !height) return
      const scale = Math.max(1.5, Math.min(3, window.devicePixelRatio || 1))
      canvas.width = Math.round(width * scale)
      canvas.height = Math.round(height * scale)
      ctx.setTransform(scale, 0, 0, scale, 0, 0)
      paint(ctx, width, height)
    }
    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    window.addEventListener('beforeprint', draw)
    return () => {
      observer.disconnect()
      window.removeEventListener('beforeprint', draw)
    }
  }, [paint])
  return <canvas className="chart-canvas" role="img" aria-label={label} ref={ref} />
}

function line(ctx: CanvasRenderingContext2D, a: Point, b: Point) {
  ctx.beginPath()
  ctx.moveTo(...a)
  ctx.lineTo(...b)
  ctx.stroke()
}

function polygon(ctx: CanvasRenderingContext2D, points: Point[], fill = false) {
  ctx.beginPath()
  ctx.moveTo(...points[0])
  for (const point of points.slice(1)) ctx.lineTo(...point)
  ctx.closePath()
  if (fill) ctx.fill()
  else ctx.stroke()
}

function graphStep(value: number, intervals = [1, 2, 5, 10]): number {
  if (!(value > 0)) return 1
  const power = 10 ** Math.floor(Math.log10(value))
  const base = value / power
  return (intervals.find(step => step >= base) ?? 10) * power
}

function drawPolar(ctx: CanvasRenderingContext2D, w: number, h: number, grid: IntensityGrid, dark: boolean) {
  const center: Point = [w / 2, h / 2]
  const radius = Math.max(25, Math.min(246, w / 2 - 43, h / 2 - 32))
  const peak = peakIntensity(grid).value
  const step = graphStep(peak / 5, [1, 2, 2.5, 3, 4, 5, 10])
  const rings = Math.max(1, Math.ceil(peak / step))
  const limit = rings * step
  const color = dark ? '#e3edf8' : '#26394b'
  const gridColor = dark ? 'rgba(189, 212, 234, .53)' : 'rgba(58, 81, 110, .45)'
  const point = (degree: number, r: number): Point => [
    center[0] + r * Math.sin(degree * toRadians),
    center[1] + r * Math.cos(degree * toRadians),
  ]
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'center'
  ctx.lineWidth = 0.8
  ctx.strokeStyle = gridColor
  ctx.fillStyle = color
  ctx.font = (w >= 540 ? '16px ' : '12px ') + chartFont
  for (let degree = -165; degree <= 180; degree += 15) {
    line(ctx, center, point(degree, radius))
    if (degree % 30 === 0) {
      const [x, y] = point(degree, radius + (w >= 540 ? 22 : 16))
      ctx.fillText(Math.abs(degree) + '°', x, y)
    }
  }
  for (let ring = 1; ring <= rings; ring++) {
    ctx.beginPath()
    ctx.arc(...center, radius * ring / rings, 0, Math.PI * 2)
    ctx.stroke()
  }
  const drawPlane = (plane: number, stroke: string, dashed: boolean) => {
    ctx.strokeStyle = stroke
    ctx.lineWidth = w >= 540 ? 3.1 : 2
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.setLineDash(dashed ? [6, 4] : [])
    ctx.beginPath()
    for (let degree = -180; degree <= 180; degree++) {
      const intensity = atAngle(grid, Math.abs(degree), degree < 0 ? plane + 180 : plane)
      const p = point(degree, intensity * radius / limit)
      if (degree === -180) ctx.moveTo(...p)
      else ctx.lineTo(...p)
    }
    ctx.stroke()
    ctx.setLineDash([])
  }
  if (grid.c.length > 1) drawPlane(90, dark ? amber : '#b36200', !dark)
  drawPlane(0, dark ? cyan : '#007f9f', false)
  ctx.font = (w >= 540 ? '14px ' : '10px ') + chartFont
  for (let ring = 1; ring <= rings; ring++) {
    const y = point(0, radius * ring / rings)[1]
    const text = displayNumber(step * ring)
    if (dark) {
      ctx.fillStyle = '#11243c'
      const labelWidth = ctx.measureText(text).width
      ctx.fillRect(center[0] - labelWidth / 2 - 2, y - 7, labelWidth + 4, 14)
    }
    ctx.fillStyle = color
    ctx.fillText(text, center[0], y)
  }
}

export function PolarChart({ grid, dark = true, label = 'Type C 配光极坐标图' }: { grid: IntensityGrid; dark?: boolean; label?: string }) {
  return <Canvas label={label} paint={(ctx, width, height) => drawPolar(ctx, width, height, grid, dark)} />
}

export function PlaneLegend({ dual, light = false }: { dual: boolean; light?: boolean }) {
  return (
    <div className={'plane-legend' + (light ? ' plane-legend-light' : '')} aria-label="C planes">
      <span><i />C0–C180</span>
      {dual && <span><i className="plane-c90" />C90–C270</span>}
    </div>
  )
}

const heatColors = [[46, 111, 217], [71, 199, 231], [90, 212, 134], [187, 224, 110], [251, 215, 83]]

function heatColor(value: number, min: number, max: number): string {
  const t = max > min ? clamp((value - min) / (max - min), 0, 1) * (heatColors.length - 1) : 0
  const base = Math.min(Math.floor(t), heatColors.length - 2)
  const rgb = heatColors[base].map((channel, index) => Math.round(channel + (heatColors[base + 1][index] - channel) * (t - base)))
  return 'rgb(' + rgb.join(',') + ')'
}

export function roomContourLevels(grid: GridResult, samples: RoomLayout['workplaneGrid']): number[] {
  if (!(grid.max > grid.min) || samples.xs.length < 2 || samples.ys.length < 2) return []
  const step = graphStep((grid.max - grid.min) / 4)
  return Array.from({ length: 5 }, (_, index) => (Math.floor(grid.min / step) + 1 + index) * step)
    .filter(level => level > grid.min && level < grid.max)
}

const roomPalettes = {
  light: {
    dimensionLine: '#536c84',
    dimensionText: '#233f57',
    pendingGrid: '#e1eaf3',
    planOutline: '#314b66',
    floor: '#dce8f2',
    wall: 'rgba(184, 206, 228, .22)',
    frame: '#48657e',
    section: '#e7edf4',
    sectionOutline: '#304862',
    workplane: '#36a2ad',
  },
  dark: {
    dimensionLine: '#91acc6',
    dimensionText: '#ccdaea',
    pendingGrid: '#243750',
    planOutline: '#9bb4cc',
    floor: '#2b3f56',
    wall: 'rgba(124, 157, 191, .22)',
    frame: '#8da9c5',
    section: '#20334a',
    sectionOutline: '#9bb4cc',
    workplane: '#70d7e2',
  },
}
type RoomPalette = typeof roomPalettes.light

function dimension(ctx: CanvasRenderingContext2D, palette: RoomPalette, start: Point, end: Point, text: string, fontSize: number) {
  const heading = Math.atan2(end[1] - start[1], end[0] - start[0])
  const step: Point = [Math.cos(heading), Math.sin(heading)]
  const normal: Point = [step[1], -step[0]]
  ctx.save()
  ctx.strokeStyle = palette.dimensionLine
  ctx.fillStyle = palette.dimensionText
  ctx.lineWidth = 0.9
  line(ctx, start, end)
  for (const [p, sign] of [[start, 1], [end, -1]] as const) {
    polygon(ctx, [
      p, [p[0] + sign * step[0] * 7 + normal[0] * 2.6, p[1] + sign * step[1] * 7 + normal[1] * 2.6],
      [p[0] + sign * step[0] * 7 - normal[0] * 2.6, p[1] + sign * step[1] * 7 - normal[1] * 2.6],
    ], true)
    line(ctx, [p[0] - normal[0] * 7, p[1] - normal[1] * 7], [p[0] + normal[0] * 5, p[1] + normal[1] * 5])
  }
  ctx.font = '500 ' + fontSize + 'px ' + chartFont
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const textAngle = heading > Math.PI / 2 ? heading - Math.PI : heading < -Math.PI / 2 ? heading + Math.PI : heading
  ctx.translate((start[0] + end[0]) / 2 + normal[0] * 12, (start[1] + end[1]) / 2 + normal[1] * 12)
  ctx.rotate(textAngle)
  ctx.fillText(text, 0, 0)
  ctx.restore()
}

function plotGrid(ctx: CanvasRenderingContext2D, layout: RoomLayout, grid: GridResult | null, project: Projection, z: number, pendingColor: string) {
  const { minX, maxX, minY, maxY, xs, ys } = layout.workplaneGrid
  if (!grid) {
    ctx.fillStyle = pendingColor
    polygon(ctx, [project(minX, minY, z), project(maxX, minY, z), project(maxX, maxY, z), project(minX, maxY, z)], true)
    return
  }
  const xEdges = [minX, ...xs.slice(1).map((x, index) => (x + xs[index]) / 2), maxX]
  const yEdges = [minY, ...ys.slice(1).map((y, index) => (y + ys[index]) / 2), maxY]
  ctx.save()
  ctx.lineWidth = 0.5
  ctx.strokeStyle = 'rgba(255, 255, 255, .29)'
  ys.forEach((_, row) => xs.forEach((_, column) => {
    const cell = [
      project(xEdges[column], yEdges[row], z), project(xEdges[column + 1], yEdges[row], z),
      project(xEdges[column + 1], yEdges[row + 1], z), project(xEdges[column], yEdges[row + 1], z),
    ]
    ctx.fillStyle = heatColor(grid.values[row * xs.length + column], grid.min, grid.max)
    polygon(ctx, cell, true)
    ctx.stroke()
  }))
  const levels = roomContourLevels(grid, layout.workplaneGrid)
  if (levels.length) {
    const values = ys.map((_, row) => Array.from(grid.values.subarray(row * xs.length, (row + 1) * xs.length)))
    const contours = extractContours({ xs, zs: ys, values }, levels)
    ctx.strokeStyle = 'rgba(250, 255, 255, .88)'
    ctx.lineWidth = 0.95
    for (const contour of contours) {
      ctx.beginPath()
      for (const [a, b] of contour.segments) {
        ctx.moveTo(...project(a[0], a[1], z))
        ctx.lineTo(...project(b[0], b[1], z))
      }
      ctx.stroke()
    }
  }
  ctx.restore()
}

function fixtureMarker(ctx: CanvasRenderingContext2D, x: number, y: number, scheme: Scheme, scale: number, light = false) {
  const glyphWidth = clamp((readNumber(scheme.symbolLength) || 0.1) * scale, scale > 50 ? 19 : 9, 34)
  const glyphHeight = clamp((readNumber(scheme.symbolWidth) || 0.1) * scale, 6, 24)
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(scheme.rotation * toRadians)
  ctx.fillStyle = light ? '#e5f3ff' : '#18374e'
  ctx.strokeStyle = light ? '#1870c1' : '#f5fbff'
  ctx.lineWidth = 1
  ctx.beginPath()
  if (scheme.symbol === 'circle') ctx.arc(0, 0, glyphWidth / 2, 0, 2 * Math.PI)
  else ctx.roundRect(-glyphWidth / 2, -glyphHeight / 2, glyphWidth, glyphHeight, 1.5)
  ctx.fill()
  ctx.stroke()
  ctx.restore()
}

export interface RoomDrawingOptions {
  view: RoomView
  showRoom: boolean
  showLayout: boolean
}

type RoomPaintOptions = RoomDrawingOptions & { palette: RoomPalette }

function drawPlan(ctx: CanvasRenderingContext2D, w: number, h: number, layout: RoomLayout, scheme: Scheme, grid: GridResult | null, options: RoomPaintOptions) {
  const { length, width } = layout
  const { palette, showRoom, showLayout } = options
  const left = w >= 500 ? 66 : 38
  const right = w >= 500 ? 28 : 22
  const bias = clamp((h - 330) * 0.23, 0, 38)
  const scale = Math.min((w - left - right) / length, (h - 2 * bias - 76) / width)
  const x = left + (w - left - right - length * scale) / 2
  const y = (h + width * scale) / 2 + bias
  const project: Projection = (px, py) => [x + px * scale, y - py * scale]
  const z = layout.workplane
  plotGrid(ctx, layout, grid, project, z, palette.pendingGrid)
  ctx.strokeStyle = palette.planOutline
  ctx.lineWidth = 2.25
  polygon(ctx, [project(0, 0, z), project(length, 0, z), project(length, width, z), project(0, width, z)])
  for (const position of fixturePositions(layout)) fixtureMarker(ctx, ...project(position.x, position.y, z), scheme, scale)
  const suffix = ' ' + roomUnits(layout.units).dimension
  const size = w > 500 ? 16 : 11
  const top = y - width * scale
  if (showRoom) {
    dimension(ctx, palette, [x, top - 19], [x + length * scale, top - 19], displayNumber(length) + suffix, size)
    dimension(ctx, palette, [x - 19, y], [x - 19, top], displayNumber(width) + suffix, size)
  }
  if (showLayout) {
    const [firstX, firstY] = project(layout.edgeX, layout.edgeY, z)
    if (layout.columns > 1) dimension(ctx, palette, [firstX, y + 28], [firstX + layout.spacingX * scale, y + 28], displayNumber(layout.spacingX) + suffix, size - 1)
    if (layout.rows > 1) dimension(ctx, palette, [x + length * scale + 21, firstY - layout.spacingY * scale], [x + length * scale + 21, firstY], displayNumber(layout.spacingY) + suffix, size - 1)
  }
}

function drawIsometric(ctx: CanvasRenderingContext2D, w: number, h: number, layout: RoomLayout, scheme: Scheme, grid: GridResult | null, options: RoomPaintOptions) {
  const { length, width, height, workplane, fixtureHeight } = layout
  const { palette, showRoom, showLayout } = options
  const corners: Point3[] = [[0, 0, 0], [length, 0, 0], [length, width, 0], [0, width, 0]]
  const vertices = [...corners, ...corners.map(([x, y]): Point3 => [x, y, height])]
  const raw: Projection = (x, y, z) => [0.94 * x - 0.76 * y, 0.2 * x + 0.40 * y - 0.86 * z]
  const projected = vertices.map(vertex => raw(...vertex))
  const minX = Math.min(...projected.map(p => p[0]))
  const maxX = Math.max(...projected.map(p => p[0]))
  const minY = Math.min(...projected.map(p => p[1]))
  const maxY = Math.max(...projected.map(p => p[1]))
  const margin = w > 500 ? 62 : 36
  const scale = Math.min((w - 2 * margin) / (maxX - minX), (h - 88) / (maxY - minY))
  const project: Projection = (x, y, z) => {
    const point = raw(x, y, z)
    return [w / 2 + (point[0] - (maxX + minX) / 2) * scale, h / 2 + (point[1] - (maxY + minY) / 2) * scale]
  }
  const floor = corners.map(point => project(...point))
  const ceiling = corners.map(([x, y]) => project(x, y, height))
  ctx.fillStyle = palette.floor
  polygon(ctx, floor, true)
  ctx.fillStyle = palette.wall
  polygon(ctx, [floor[0], floor[1], ceiling[1], ceiling[0]], true)
  polygon(ctx, [floor[0], floor[3], ceiling[3], ceiling[0]], true)
  plotGrid(ctx, layout, grid, project, workplane, palette.pendingGrid)
  ctx.strokeStyle = palette.frame
  ctx.lineWidth = 1
  polygon(ctx, floor)
  polygon(ctx, ceiling)
  floor.forEach((p, index) => line(ctx, p, ceiling[index]))
  for (const position of fixturePositions(layout)) {
    const lamp = project(position.x, position.y, fixtureHeight)
    if (fixtureHeight < height) line(ctx, lamp, project(position.x, position.y, height))
    fixtureMarker(ctx, ...lamp, scheme, scale, true)
  }
  const suffix = ' ' + roomUnits(layout.units).dimension
  const size = w > 500 ? 14 : 11
  if (showRoom) {
    dimension(ctx, palette, [floor[3][0], floor[3][1] + 23], [floor[2][0], floor[2][1] + 23], displayNumber(length) + suffix, size)
    dimension(ctx, palette, [floor[2][0] + 18, floor[2][1] + 12], [floor[1][0] + 18, floor[1][1] + 12], displayNumber(width) + suffix, size)
    dimension(ctx, palette, [floor[3][0] - 16, floor[3][1]], [ceiling[3][0] - 16, ceiling[3][1]], displayNumber(height) + suffix, size)
    if (workplane > 0) {
      const plane = project(0, width, workplane)
      dimension(ctx, palette, [floor[3][0] + 23, floor[3][1]], [plane[0] + 23, plane[1]], displayNumber(workplane) + suffix, size - 1)
    }
  }
  if (showLayout && layout.columns > 1) {
    const a = project(layout.edgeX, layout.edgeY, fixtureHeight)
    const b = project(layout.edgeX + layout.spacingX, layout.edgeY, fixtureHeight)
    dimension(ctx, palette, [a[0], a[1] - 12], [b[0], b[1] - 12], displayNumber(layout.spacingX) + suffix, size)
  }
  if (showLayout && layout.rows > 1) {
    const a = project(layout.edgeX, layout.edgeY + layout.spacingY, fixtureHeight)
    const b = project(layout.edgeX, layout.edgeY, fixtureHeight)
    dimension(ctx, palette, [a[0] - 14, a[1] - 13], [b[0] - 14, b[1] - 13], displayNumber(layout.spacingY) + suffix, size)
  }
}

function drawElevation(ctx: CanvasRenderingContext2D, w: number, h: number, layout: RoomLayout, scheme: Scheme, options: RoomPaintOptions) {
  const { view, palette, showRoom, showLayout } = options
  const alongX = view === 'x'
  const side = alongX ? layout.length : layout.width
  const spacing = alongX ? layout.spacingX : layout.spacingY
  const margin = w > 500 ? 62 : 43
  const scale = Math.min((w - 2 * margin) / side, (h - 104) / layout.height)
  const x = (w - side * scale) / 2
  const bottom = (h + layout.height * scale) / 2
  const z = (height: number) => bottom - height * scale
  const right = x + side * scale
  ctx.fillStyle = palette.section
  ctx.fillRect(x, z(layout.height), side * scale, layout.height * scale)
  ctx.strokeStyle = palette.sectionOutline
  ctx.lineWidth = 2
  ctx.strokeRect(x, z(layout.height), side * scale, layout.height * scale)
  ctx.strokeStyle = palette.workplane
  ctx.lineWidth = 1.2
  ctx.setLineDash([6, 5])
  const { minX, maxX, minY, maxY } = layout.workplaneGrid
  const planeStart = x + (alongX ? minX : minY) * scale
  const planeEnd = x + (alongX ? maxX : maxY) * scale
  line(ctx, [planeStart, z(layout.workplane)], [planeEnd, z(layout.workplane)])
  ctx.setLineDash([])
  const count = alongX ? layout.columns : layout.rows
  const edge = alongX ? layout.edgeX : layout.edgeY
  for (let i = 0; i < count; i++) {
    const pos = x + (edge + i * spacing) * scale
    if (layout.fixtureHeight < layout.height) {
      ctx.strokeStyle = palette.dimensionLine
      line(ctx, [pos, z(layout.height)], [pos, z(layout.fixtureHeight)])
    }
    fixtureMarker(ctx, pos, z(layout.fixtureHeight), scheme, scale)
  }
  const units = ' ' + roomUnits(layout.units).dimension
  const size = w > 500 ? 16 : 11
  if (showRoom) {
    dimension(ctx, palette, [x, bottom + 25], [right, bottom + 25], displayNumber(side) + units, size)
    dimension(ctx, palette, [x - 17, bottom], [x - 17, z(layout.height)], displayNumber(layout.height) + units, size)
    if (layout.workplane > 0) dimension(ctx, palette, [right + 19, z(layout.workplane)], [right + 19, bottom], displayNumber(layout.workplane) + units, size)
  }
  if (showLayout && count > 1) {
    dimension(ctx, palette, [x + edge * scale, z(layout.height) - 19], [x + (edge + spacing) * scale, z(layout.height) - 19], displayNumber(spacing) + units, size)
  }
}

export function RoomChart({ layout, scheme, grid, options, label, dark = false }: {
  layout: RoomLayout; scheme: Scheme; grid: GridResult | null; options: RoomDrawingOptions; label: string; dark?: boolean
}) {
  const paintOptions = { ...options, palette: dark ? roomPalettes.dark : roomPalettes.light }
  return <Canvas label={label} paint={(ctx, width, height) => {
    if (options.view === 'plan') drawPlan(ctx, width, height, layout, scheme, grid, paintOptions)
    else if (options.view === 'iso') drawIsometric(ctx, width, height, layout, scheme, grid, paintOptions)
    else drawElevation(ctx, width, height, layout, scheme, paintOptions)
  }} />
}
