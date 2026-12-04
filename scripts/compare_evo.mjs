import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const layers = ['direct', 'total', 'reflected']
const gates = { average: 5, min: 10, max: 10, uniformity: 0.05 }
const defaultResolution = { surfaceDivisions: 10, raysPerFixture: 4096 }
const absoluteZeroTolerance = 1e-9

function requireInput(valid, message) {
  if (!valid) throw new Error(message)
}

function digest(content) {
  return createHash('sha256').update(content).digest('hex')
}

function metrics(values) {
  const average = values.reduce((sum, value) => sum + value, 0) / values.length
  const min = Math.min(...values)
  return { average, min, max: Math.max(...values), uniformity: average > 0 ? min / average : null }
}

function differences(layer, referenceGrid, actualGrid) {
  const reference = metrics(referenceGrid)
  const actual = metrics(actualGrid)
  return Object.entries(gates).map(([metric, threshold]) => {
    const ref = reference[metric]
    const value = actual[metric]
    const delta = value === null || ref === null ? null : value - ref
    const relative = metric !== 'uniformity' && ref !== 0
    const deltaPercent = relative ? 100 * delta / Math.abs(ref) : null
    const limit = relative ? threshold : metric === 'uniformity' ? threshold : absoluteZeroTolerance
    const withinLimit = delta === null ? value === ref : Math.abs(relative ? deltaPercent : delta) <= limit
    return {
      layer, metric, reference: ref, workbench: value, delta, deltaPercent,
      limit: layer === 'reflected' ? null : limit,
      limitUnit: layer === 'reflected' ? null : relative ? '%' : metric === 'uniformity' ? 'absolute' : 'lx',
      passed: layer === 'reflected' ? null : withinLimit,
    }
  })
}

function sampleGrid({ room, range, points }, maxPoints) {
  const [minX, maxX, minY, maxY] = Array.isArray(range) ? range : []
  requireInput(range?.length === 4 && !range.some(value => !Number.isFinite(value))
    && 0 <= minX && minX < maxX && maxX <= room.length && 0 <= minY && minY < maxY && maxY <= room.width,
    'range must be [minX, maxX, minY, maxY] in metres, within the room')
  requireInput(Array.isArray(points) && points.length > 0 && points.length <= maxPoints,
    `Supply between 1 and ${maxPoints} paired workplane points`)
  const ordered = [...points].sort((a, b) => a?.y - b?.y || a?.x - b?.x)
  for (const point of ordered) {
    requireInput(point && [point.x, point.y, point.direct, point.total].every(Number.isFinite)
      && 0 < point.x && point.x < room.length && 0 < point.y && point.y < room.width
      && point.x >= minX && point.x <= maxX && point.y >= minY && point.y <= maxY
      && point.direct >= 0 && point.total >= 0, 'Each point needs in-range X/Y and nonnegative paired direct/total lux')
  }
  const xs = [...new Set(ordered.map(({ x }) => x))].sort((a, b) => a - b)
  const ys = [...new Set(ordered.map(({ y }) => y))]
  requireInput(xs.length * ys.length === ordered.length && ordered.every(({ x, y }, index) =>
    x === xs[index % xs.length] && y === ys[Math.floor(index / xs.length)]), 'Each X/Y combination must appear exactly once')
  return { ordered, sampling: { minX, maxX, minY, maxY, xs, ys } }
}

async function compare(config, configPath, vite, refine) {
  const { name, reference, daylight, photometry, room, fixtures, reflectance } = config
  requireInput(typeof name === 'string' && name.trim() && typeof reference === 'string' && reference.trim()
    && typeof photometry === 'string' && daylight === false, 'Provide the case name, reference, photometry and daylight=false')
  requireInput(room && [room.length, room.width, room.height, room.workplane].every(Number.isFinite), 'Supply the room dimensions and workplane height in metres')
  requireInput(reflectance && [reflectance.ceiling, reflectance.walls, reflectance.floor].every(Number.isFinite), 'Supply the ceiling, wall and floor reflectance percentages')
  requireInput(fixtures && [fixtures.height, fixtures.rotation, fixtures.maintenanceFactor, fixtures.outputPercent].every(Number.isFinite),
    'Supply the common optical-centre height, rotation, maintenance factor and output percentage')
  requireInput(Array.isArray(fixtures.positions) && fixtures.positions.length > 0 && fixtures.positions.every(position =>
    Array.isArray(position) && position.length === 2 && position.every(Number.isFinite)
      && position[0] >= 0 && position[0] <= room.length && position[1] >= 0 && position[1] <= room.width),
    'Supply each fixture optical centre as [x, y] in metres within the room')

  const { initialRoom, makeScheme, maxWorkplaneSamples, planRoom } = await vite.ssrLoadModule('/src/domain/room.ts')
  const { readPhotometryFile } = await vite.ssrLoadModule('/src/domain/photometricFiles.ts')
  const { createRoomSolver } = await vite.ssrLoadModule('/src/domain/roomReflection.ts')
  const { ordered, sampling } = sampleGrid(config, maxWorkplaneSamples)
  const filePath = resolve(dirname(configPath), photometry)
  const content = await readFile(filePath)
  const luminaire = await readPhotometryFile(new File([content], basename(filePath)))
  const scheme = {
    ...makeScheme(luminaire), lightLoss: String(fixtures.maintenanceFactor),
    outputPercent: String(fixtures.outputPercent), rotation: fixtures.rotation,
  }
  const nominalCount = fixtures.positions.length
  const draft = {
    ...initialRoom(), automatic: false, rows: '1', columns: String(nominalCount),
    spacingX: String(room.length / nominalCount), spacingY: String(room.width),
    length: String(room.length), width: String(room.width), height: String(room.height), workplane: String(room.workplane),
    mounting: 'suspended', mountingHeight: String(fixtures.height),
    reflectCeiling: String(reflectance.ceiling), reflectWalls: String(reflectance.walls), reflectFloor: String(reflectance.floor),
    grid: 'custom', sampleColumns: String(sampling.xs.length), sampleRows: String(sampling.ys.length),
  }
  const planned = planRoom(draft, scheme)
  requireInput(planned.layout, `Invalid calculation conditions (${planned.issue})`)
  // Use surveyed coordinates for the comparison instead of the UI's regular layout and centre sampling.
  const layout = { ...planned.layout, workplaneGrid: sampling, fixtureLocations: fixtures.positions.map(([x, y]) => ({ x, y })) }
  const solve = createRoomSolver(defaultResolution)
  const black = solve(scheme, { ...layout, reflectance: { ceiling: 0, walls: 0, floor: 0 } })
  const model = solve(scheme, layout)
  requireInput(model.total && model.reflected, `Total illuminance is unavailable (${model.reflectionStatus})`)
  const actual = { direct: black.direct.values, total: model.total.values, reflected: model.reflected.values }
  const referenceValues = {
    direct: ordered.map(point => point.direct), total: ordered.map(point => point.total),
    reflected: ordered.map(point => point.total - point.direct),
  }
  const table = layers.flatMap(layer => differences(layer, referenceValues[layer], actual[layer]))

  const refinement = refine ? [
    { ...defaultResolution, surfaceDivisions: 14 }, { ...defaultResolution, surfaceDivisions: 18 },
    { ...defaultResolution, raysPerFixture: 8192 }, { ...defaultResolution, raysPerFixture: 16384 },
  ].map(options => {
    const refined = createRoomSolver(options)(scheme, layout)
    const values = refined.reflected?.values
    return {
      ...options, raysPerFixtureUsed: Math.min(options.raysPerFixture, Math.floor(2_000_000 / nominalCount)),
      reflectionStatus: refined.reflectionStatus,
      reflected: values ? metrics(values) : null,
      averageDifferenceFromDefault: values ? values.reduce((sum, value, index) => sum + value - actual.reflected[index], 0) / values.length : null,
      maximumPointDifferenceFromDefault: values ? Math.max(...values.map((value, index) => Math.abs(value - actual.reflected[index]))) : null,
    }
  }) : []

  return {
    name, reference, pass: model.reflectionStatus === 'ready' && table.every(row => row.passed !== false),
    input: { room, range: config.range, fixtures, reflectance, daylight, columns: sampling.xs.length, rows: sampling.ys.length },
    photometry: { filename: luminaire.filename, sha256: digest(content), integratedLumens: layout.flux, peakCandela: layout.peakCandela },
    defaultResolution, reflectionStatus: model.reflectionStatus, refinement, metrics: table,
    points: ordered.map(({ x, y }, index) => ({
      x, y, values: Object.fromEntries(layers.map(layer => [layer, {
        reference: referenceValues[layer][index], workbench: actual[layer][index], delta: actual[layer][index] - referenceValues[layer][index],
      }])),
    })),
  }
}

async function main() {
  const [input, output, option, ...extra] = process.argv.slice(2)
  requireInput(input && output && (!option || option === '--refine') && !extra.length,
    'Usage: node scripts/compare_evo.mjs <case.json> <new-report.json> [--refine]')
  const inputPath = resolve(input)
  const manifest = await readFile(inputPath)
  const config = JSON.parse(manifest.toString('utf8').replace(/^\uFEFF/, ''))
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom',
  })
  try {
    const report = await compare(config, inputPath, vite, option === '--refine')
    await writeFile(output, JSON.stringify({ ...report, caseSha256: digest(manifest) }, null, 2) + '\n', { flag: 'wx' })
    console.table(report.metrics)
    if (!report.pass) process.exitCode = 2
  } finally {
    await vite.close()
  }
}

main().catch(error => {
  process.stderr.write(String(error.message ?? error) + '\n')
  process.exitCode = 1
})
