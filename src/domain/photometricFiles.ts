import { LDT_LAMP_SET_LINES, LDT_LINES, LDT_ROOM_INDICES, parsePhotometry, sampleIntensity } from '@ies-tools/core'
import { fileBase, fluxBetween } from './photometry'
import type { IntensityGrid, Luminaire, Opening } from './photometry'

const crlf = '\r\n'
const numberText = (value: number) => String(Number(value.toFixed(8)))

function ascii(text: string, limit = 78): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/[\r\n\t]+/g, ' ').replace(/[^\x20-\x7e]/g, '?').trim().slice(0, limit)
}

export function metadataNeedsAscii(luminaire: Luminaire): boolean {
  return [luminaire.model, luminaire.maker, luminaire.notes].some(value => /[^\x20-\x7e]/.test(value))
}

function wrapNumbers(values: number[]): string[] {
  const rows: string[] = []
  let current = ''
  for (const value of values) {
    const next = numberText(value)
    if (current.length + next.length >= 238) {
      rows.push(current)
      current = ''
    }
    current += (current ? ' ' : '') + next
  }
  if (current) rows.push(current)
  return rows
}

export function exportIES(luminaire: Luminaire): string {
  const { grid, opening } = luminaire
  const fullC = grid.c.length > 1
  const c = fullC ? [...grid.c, 360] : [0]
  const rows = fullC ? [...grid.candela, grid.candela[0]] : grid.candela
  const shapeSign = opening.shape === 'circle' ? -1 : 1
  return [
    'IESNA:LM-63-2002',
    '[TEST] DESIGN-SIMULATION',
    '[TESTLAB] COMPUTED PHOTOMETRY',
    '[ISSUEDATE] ' + ascii(luminaire.date),
    '[MANUFAC] ' + (ascii(luminaire.maker) || 'Unspecified'),
    '[LUMCAT] ' + ascii(luminaire.model),
    '[LUMINAIRE] ' + ascii(luminaire.model),
    '[LAMP] LED' + (luminaire.cct ? ' ' + luminaire.cct + ' K' : ''),
    ...(luminaire.notes ? ['[OTHER] ' + ascii(luminaire.notes, 220)] : []),
    'TILT=NONE',
    [
      luminaire.emitters, -1, 1, grid.gamma.length, c.length, 1, 2,
      shapeSign * opening.width, shapeSign * opening.length, opening.height,
    ].map(numberText).join(' '),
    '1 1 ' + numberText(luminaire.watts),
    ...wrapNumbers(grid.gamma),
    ...wrapNumbers(c),
    ...rows.flatMap(wrapNumbers),
    '',
  ].join(crlf)
}

export function exportLDT(luminaire: Luminaire): string {
  const { grid, opening } = luminaire
  const planes = grid.c
  const rotational = planes.length === 1
  const gamma = grid.gamma
  const flux = fluxBetween(grid)
  const downward = fluxBetween(grid, 0, 90)
  const length = Math.round(opening.length * 1000)
  const width = opening.shape === 'circle' ? 0 : Math.round(opening.width * 1000)
  const height = Math.round(opening.height * 1000)
  const deltaC = rotational ? 0 : 360 / planes.length
  const spacing = planes.every((angle, index) => angle === index * deltaC) ? deltaC : 0
  const gammaSpacing = gamma.every((angle, index) => angle === index * (gamma[1] - gamma[0])) ? gamma[1] - gamma[0] : 0
  const write = (v: number | string) => typeof v === 'number' ? numberText(v) : v
  return [
    ascii(luminaire.maker) || 'Unspecified', rotational ? 1 : 3, rotational ? 1 : 0,
    planes.length, spacing, gamma.length, gammaSpacing,
    'DESIGN-SIMULATION', ascii(luminaire.model), ascii(luminaire.model), ascii(fileBase(luminaire.model), 8),
    ascii(luminaire.date),
    length, width, height, length, width, height, height, height, height,
    downward / flux * 100, 100, 1, 0,
    1, -luminaire.emitters, 'LED', flux, luminaire.cct ?? '', '', luminaire.watts,
    ...LDT_ROOM_INDICES.map(() => 0),
    ...planes, ...gamma,
    ...grid.candela.flatMap(row => row.map(intensity => intensity * 1000 / flux)),
    '',
  ].map(write).join(crlf)
}

function expandPackedLDTRatios(text: string): string {
  const lines = text.split(/\r\n?|\n/)
  const lampSetCount = Number(lines[LDT_LINES.length - 1])
  if (!Number.isInteger(lampSetCount) || lampSetCount < 1) return text
  const firstRatio = LDT_LINES.length + LDT_LAMP_SET_LINES.length * lampSetCount
  const packed = lines[firstRatio]?.trim().split(/\s+/)
  if (packed?.length !== LDT_ROOM_INDICES.length) return text

  // Some exporters store the ten direct ratios on one line.
  lines.splice(firstRatio, 1, ...packed)
  return lines.join(crlf)
}

function completePlanes(measured: number[], rotational: boolean): number[] {
  if (rotational || measured.length === 1) return [0]
  const first = measured[0]
  const last = measured.at(-1)
  let c = measured
  if (first === 0 && last === 90) {
    c = measured.flatMap(angle => [angle, 180 - angle, 180 + angle, 360 - angle])
  } else if (first === 0 && last === 180) {
    c = measured.flatMap(angle => [angle, 360 - angle])
  } else if (first === 90 && last === 270) {
    c = measured.flatMap(angle => [angle, 180 - angle])
  }
  return [...new Set(c.map(angle => ((angle % 360) + 360) % 360))].sort((a, b) => a - b)
}

export function importPhotometry(text: string, filename: string): Luminaire {
  const format = /\.ldt$/i.test(filename) ? 'ldt' : /\.ies$/i.test(filename) ? 'ies' : null
  if (!format) throw new Error('unsupported-file')
  const document = format === 'ldt'
    ? parsePhotometry(expandPackedLDTRatios(text), 'ldt', { lampSetIndex: 0 })
    : parsePhotometry(text, 'ies')
  const profile = document.profile
  if (profile.photometricType !== 1) throw new Error('unsupported-coordinates')

  const ldt = 'format' in document.source ? document.source : null
  const c = completePlanes(profile.horizontalAngles, ldt?.symmetry === 1)
  const gamma = profile.verticalAngles
  const grid = { c, gamma, candela: c.map(plane => gamma.map(angle => sampleIntensity(profile, angle, plane))) }
  const flux = fluxBetween(grid)
  if (!(flux > 0)) throw new Error('zero-flux')
  const dimensions = document.geometry.luminousOpening
  const circular = ldt
    ? ldt.luminousArea.length > 0 && ldt.luminousArea.width === 0
    : profile.dimensions.length < 0 && profile.dimensions.width < 0
  const opening: Opening = {
    shape: circular ? 'circle' : 'rectangle',
    length: Math.abs(dimensions.length || profile.dimensions.length),
    width: Math.abs(circular ? dimensions.length : dimensions.width || profile.dimensions.width),
    height: Math.abs(dimensions.height),
  }
  const lamp = document.lampSets[document.selectedLampSetIndex ?? 0]
  const lampCount = Math.max(1, Math.abs(lamp?.lampCount ?? profile.lampCount))
  const fromSimulation = (ldt?.reportNumber ?? profile.metadata.TEST) === 'DESIGN-SIMULATION'
  const maker = ldt?.identification || profile.metadata.MANUFAC || ''
  const temperature = lamp?.colorTemperature || profile.metadata.CCT || profile.metadata.LAMP?.match(/\b(\d+)\s*K\b/i)?.[1]
  return {
    grid, opening,
    filename, model: ldt?.luminaireName || profile.metadata.LUMCAT || profile.metadata.LUMINAIRE || filename.replace(/\.(ies|ldt)$/i, ''),
    maker: fromSimulation && maker === 'Unspecified' ? '' : maker,
    date: ldt?.dateUser || profile.metadata.ISSUEDATE || '',
    notes: profile.metadata.OTHER || '',
    watts: Math.max(0, profile.inputWatts),
    emitters: lampCount,
    lampLumens: (lamp && lamp.lampCount > 0 && lamp.totalLumens ? lamp.totalLumens : flux) / lampCount,
    cct: temperature ? parseInt(temperature, 10) || undefined : undefined,
    origin: fromSimulation ? 'generated' : 'imported',
  }
}

export async function readPhotometryFile(file: File): Promise<Luminaire> {
  const data = await file.arrayBuffer()
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch {
    text = new TextDecoder('windows-1252').decode(data)
  }
  return importPhotometry(text, file.name)
}
