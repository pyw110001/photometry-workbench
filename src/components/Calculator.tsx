import { useEffect, useMemo, useRef, useState } from 'react'
import type { Dispatch, DragEvent, SetStateAction } from 'react'
import { ChevronDown, ChevronRight, FolderOpen, Plus, Printer, RotateCcw, Upload } from 'lucide-react'
import { readPhotometryFile } from '../domain/photometricFiles'
import { readNumber } from '../domain/photometry'
import { initialRoom, makeScheme, maxWorkplaneSamples, planRoom, roomUnits } from '../domain/room'
import type { GridResult, RoomDraft, RoomIssue, RoomLayout, RoomView, Scheme } from '../domain/room'
import type { IlluminanceLayer, RoomIlluminance } from '../domain/roomReflection'
import { PlaneLegend, PolarChart, RoomChart, roomContourLevels } from './Charts'
import { NumberField, SelectField, displayNumber } from './Fields'
import { calculatorText } from './calculatorText'
import type { CalculatorLabel, Language, Translate } from './calculatorText'
import { useContentTransition } from '../useContentTransition'
import { useRoomIlluminance } from './useRoomIlluminance'

export interface Workspace {
  room: RoomDraft
  schemes: Scheme[]
  selectedId: string | null
  view: RoomView
  layer: IlluminanceLayer
  showRoom: boolean
  showLayout: boolean
  showCavity: boolean
}

export function initialWorkspace(): Workspace {
  return { room: initialRoom(), schemes: [], selectedId: null, view: 'iso', layer: 'total', showRoom: true, showLayout: false, showCavity: false }
}

const views: RoomView[] = ['plan', 'iso', 'x', 'y']
const layers: IlluminanceLayer[] = ['total', 'direct', 'reflected']
const reflectionMessages = {
  'iteration-limit': 'reflectionLimited',
  'no-steady-state': 'reflectionPerfect',
  unavailable: 'reflectionUnavailable',
} as const

function reflectionNotice(result: RoomIlluminance | null, t: Translate): string {
  const status = result?.reflectionStatus
  return status && status !== 'pending' && status !== 'ready' ? t(reflectionMessages[status]) : ''
}
const roomIssue: Record<RoomIssue, CalculatorLabel> = {
  size: 'issueSize', reflectance: 'issueReflection', target: 'issueTarget', spacing: 'issueSpacing',
  'room-fit': 'issueFit', 'light-loss': 'issueLLF', flux: 'issueFlux', 'layout-size': 'issueCount',
  'workplane-range': 'issueRange', 'workplane-grid': 'issueGrid', 'light-output': 'issueOutput', 'no-output-target': 'issueZeroOutput',
}

function schemeName(index: number): string {
  let name = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name
  return name
}

const marginFields = ['marginXStart', 'marginXEnd', 'marginYStart', 'marginYEnd'] as const

function RoomSettings({ room, patch, current, layout, editScheme, open, t }: {
  room: RoomDraft; patch: (patch: Partial<RoomDraft>) => void; current?: Scheme; layout?: RoomLayout
  editScheme: (patch: Partial<Scheme>) => void; open: () => void; t: Translate
}) {
  const unit = roomUnits(room.units)
  const change = (key: keyof RoomDraft) => (value: string) => patch({ [key]: value })
  const automatic = room.automatic && (readNumber(room.target) > 0 || readNumber(room.quantity) > 0)
  const changeSize = (field: 'length' | 'width', spacing: 'spacingX' | 'spacingY') => (value: string) => {
    const next = readNumber(value)
    const previous = readNumber(room[field])
    if (!automatic && next > 0 && previous > 0 && readNumber(room[spacing]) > 0) {
      patch({ [field]: value, [spacing]: String(Number((readNumber(room[spacing]) * next / previous).toFixed(5))) })
    } else patch({ [field]: value })
  }
  return (
    <section className="panel room-settings" aria-labelledby="settings-heading">
      <div className="room-block">
        <h2 id="settings-heading">{t('settings')}</h2>
        <SelectField label={t('units')} value={room.units} options={[['metric', 'Meters - Lux'], ['imperial', 'Feet - FC']]} onChange={units => patch({ units })} />
        <SelectField label={t('samples')} value={String(room.grid) as '25' | '40' | 'custom'}
          options={[['25', 'Standard 25 × 25'], ['40', 'Fine 40 × 40'], ['custom', t('customSamples')]]}
          onChange={value => patch({ grid: value === 'custom' ? value : value === '25' ? 25 : 40 })} />
        {room.grid === 'custom' && <div className="two-fields">
          <NumberField label={t('sampleColumns')} value={room.sampleColumns ?? '25'} min={1} max={maxWorkplaneSamples} onChange={change('sampleColumns')} />
          <NumberField label={t('sampleRows')} value={room.sampleRows ?? '25'} min={1} max={maxWorkplaneSamples} onChange={change('sampleRows')} />
        </div>}
        <div className="field room-file">
          <span className="field-label">{t('file')}</span>
          <button className="file-control" type="button" onClick={open} title={current?.luminaire.filename ?? t('import')}>
            <span>{current?.luminaire.filename ?? t('noFile')}</span><FolderOpen size={17} />
          </button>
        </div>
        {current && <>
          <NumberField label={t('llf')} min={0.1} max={1} step={0.01} value={current.lightLoss} onChange={lightLoss => editScheme({ lightLoss })} />
          <NumberField label={t('lightOutput')} unit="%" min={0} max={100} step={0.1} value={current.outputPercent ?? '100'}
            onChange={outputPercent => editScheme({ outputPercent })} />
        </>}
      </div>
      <div className="room-block">
        <h2>{t('room')}</h2>
        <div className="two-fields">
          <NumberField label={t('length')} id="room-length" unit={unit.dimension} value={room.length} step={0.1} min={0.1} onChange={changeSize('length', 'spacingX')} />
          <NumberField label={t('width')} id="room-width" unit={unit.dimension} value={room.width} step={0.1} min={0.1} onChange={changeSize('width', 'spacingY')} />
          <NumberField label={t('height')} id="room-height" unit={unit.dimension} value={room.height} step={0.1} min={0.1} onChange={change('height')} />
          <NumberField label={t('workplane')} id="room-workplane" unit={unit.dimension} value={room.workplane} step={0.05} min={0} onChange={change('workplane')} />
        </div>
        <SelectField label={t('installation')} value={room.mounting}
          options={[['recessed', t('recessed')], ['surface', t('surface')], ['suspended', t('suspended')]]}
          onChange={mounting => {
            patch(mounting === 'suspended' && readNumber(room.mountingHeight) > readNumber(room.height)
              ? { mounting, mountingHeight: room.height } : { mounting })
          }} />
        {room.mounting === 'suspended' && <NumberField label={t('fixtureHeight')} value={room.mountingHeight} unit={unit.dimension} step={0.05} min={0.05} onChange={change('mountingHeight')} />}
        <NumberField label={t('photometricHeight')} value={room.photometricHeight ?? ''} placeholder={t('useMountingHeight')}
          unit={unit.dimension} step={0.01} min={0} onChange={change('photometricHeight')} />
        <details className="workplane-details">
          <summary><ChevronRight size={16} aria-hidden="true" />{t('workplaneMargins')}</summary>
          <p className="field-help">{t('workplaneHelp')}</p>
          <div className="two-fields">
            {marginFields.map(field => <NumberField key={field} label={t(field)} value={room[field] ?? '0'} unit={unit.dimension}
              step={0.01} min={0} onChange={change(field)} />)}
          </div>
        </details>
      </div>
      <div className="room-block">
        <h2>{t('reflectance')}</h2>
        <NumberField label={t('ceiling')} unit="%" value={room.reflectCeiling} min={0} max={100} onChange={change('reflectCeiling')} />
        <NumberField label={t('walls')} unit="%" value={room.reflectWalls} min={0} max={100} onChange={change('reflectWalls')} />
        <NumberField label={t('floor')} unit="%" value={room.reflectFloor} min={0} max={100} onChange={change('reflectFloor')} />
      </div>
      <div className="room-block">
        <h2>{t('criteria')}</h2>
        <NumberField label={t('target')} id="room-target" unit={unit.illuminance} value={room.target} step={10} min={0} onChange={change('target')} />
        <NumberField label={t('quantity')} id="room-quantity" value={room.quantity || (layout?.automatic ? String(layout.required) : '')} min={0} onChange={change('quantity')} />
      </div>
      <div className="room-block constraint-block">
        <div className="block-title"><h2>{t('constraints')}</h2>
          <label className="check-label"><input type="checkbox" checked={room.automatic} onChange={event => {
            const checked = event.target.checked
            if (checked || !layout) patch({ automatic: checked })
            else patch({
              automatic: false, rows: String(layout.rows), columns: String(layout.columns),
              spacingX: String(layout.spacingX), spacingY: String(layout.spacingY),
            })
          }} />{t('auto')}</label>
        </div>
        <div className="two-fields">
          <NumberField label={t('spacingX')} unit={unit.dimension} step={0.01} min={0.01} value={automatic && layout ? String(Number(layout.spacingX.toFixed(2))) : room.spacingX} onChange={automatic ? undefined : change('spacingX')} />
          <NumberField label={t('spacingY')} unit={unit.dimension} step={0.01} min={0.01} value={automatic && layout ? String(Number(layout.spacingY.toFixed(2))) : room.spacingY} onChange={automatic ? undefined : change('spacingY')} />
          <NumberField label={t('rows')} value={automatic && layout ? String(layout.rows) : room.rows} min={1} onChange={automatic ? undefined : change('rows')} />
          <NumberField label={t('columns')} value={automatic && layout ? String(layout.columns) : room.columns} min={1} onChange={automatic ? undefined : change('columns')} />
        </div>
      </div>
    </section>
  )
}

type Metric = [label: string, value: string, key?: string]

function MetricRows({ rows }: { rows: Metric[] }) {
  return <dl className="room-metrics">{rows.map(([label, value, key]) => (
    <div className="room-metric" key={label}><dt>{label}</dt><dd data-testid={key}>{value}</dd></div>
  ))}</dl>
}

const withUnit = (value: number | undefined, suffix: string, digits = 2) =>
  value === undefined ? '—' : displayNumber(value, digits) + ' ' + suffix

function illuminanceDigits(layer: IlluminanceLayer, unit: string): number {
  if (unit === 'fc') return 2
  return layer === 'direct' ? 0 : 1
}

function resultMetrics(layout: RoomLayout | undefined, result: RoomIlluminance | null, layer: IlluminanceLayer,
  unit: ReturnType<typeof roomUnits>, t: Translate): Metric[] {
  const grid = result?.[layer]
  const digits = illuminanceDigits(layer, unit.illuminance)
  return [
    [t('totalAverage'), withUnit(result?.total?.average, unit.illuminance, digits), 'total-average'],
    [t('directAverage'), withUnit(result?.direct.average, unit.illuminance, digits), 'direct-average'],
    [t('reflectedAverage'), withUnit(result?.reflected?.average, unit.illuminance, digits), 'reflected-average'],
    [t('minimum'), withUnit(grid?.min, unit.illuminance, digits), 'illuminance-min'],
    [t('maximum'), withUnit(grid?.max, unit.illuminance, digits), 'illuminance-max'],
    ['Emin/Eavg', displayNumber(grid && grid.average > 0 ? grid.min / grid.average : null), 'uniformity-avg'],
    ['Emin/Emax', displayNumber(grid && grid.max > 0 ? grid.min / grid.max : null), 'uniformity-max'],
    [t('density'), withUnit(layout?.powerDensity, unit.power), 'power-density'],
    [t('quantity'), displayNumber(layout?.installed, 0), 'installed-count'],
  ]
}

function spacingMetrics(layout: RoomLayout | undefined, unit: ReturnType<typeof roomUnits>, t: Translate): Metric[] {
  return [
    [t('calculated'), withUnit(layout?.average, unit.illuminance, 0), 'lumen-average'],
    [t('spacing'), layout ? displayNumber(layout.spacingX) + ' × ' + withUnit(layout.spacingY, unit.dimension) : '—', 'fixture-spacing'],
    [t('layout'), layout ? layout.columns + ' × ' + layout.rows : '—', 'arrangement'],
    [t('edgeX'), withUnit(layout?.edgeX, unit.dimension), 'outside-x'],
    [t('edgeY'), withUnit(layout?.edgeY, unit.dimension), 'outside-y'],
  ]
}

function workplaneConditions(layout: RoomLayout | undefined, t: Translate): Metric[] {
  const grid = layout?.workplaneGrid
  const unit = layout ? roomUnits(layout.units).dimension : ''
  const range = (start: number, end: number) => displayNumber(start, 6) + '–' + withUnit(end, unit, 6)
  return [
    [t('calculationRangeX'), grid ? range(grid.minX, grid.maxX) : '—', 'calculation-x'],
    [t('calculationRangeY'), grid ? range(grid.minY, grid.maxY) : '—', 'calculation-y'],
    [t('samples'), grid ? `${grid.xs.length} × ${grid.ys.length}` : '—', 'calculation-grid'],
  ]
}

function ResultPanel({ workspace, patch, result, layout, label, t }: {
  workspace: Workspace; patch: (value: Partial<Workspace>) => void; result: RoomIlluminance | null; layout?: RoomLayout; label: string; t: Translate
}) {
  const unit = roomUnits(workspace.room.units)
  return (
    <aside className="panel room-results" aria-labelledby="calculation-heading">
      <div className="room-block">
        <h2 id="calculation-heading">{t('result')}{label && ' · ' + label}</h2>
        <MetricRows rows={resultMetrics(layout, result, workspace.layer, unit, t)} />
      </div>
      <div className="room-block">
        <h2>{t('layoutEstimate')}</h2>
        <MetricRows rows={spacingMetrics(layout, unit, t)} />
      </div>
      <div className="room-block calculation-conditions">
        <h2>{t('calculationConditions')}</h2>
        <MetricRows rows={workplaneConditions(layout, t)} />
      </div>
      <div className="room-block dimension-controls">
        <label className="check-label"><input type="checkbox" checked={workspace.showRoom} onChange={event => patch({ showRoom: event.target.checked })} />{t('room')}</label>
        <label className="check-label"><input type="checkbox" checked={workspace.showLayout} onChange={event => patch({ showLayout: event.target.checked })} />{t('layoutDims')}</label>
      </div>
      <details className="cavity-details" open={workspace.showCavity} onToggle={event => {
        const open = event.currentTarget.open
        if (open !== workspace.showCavity) patch({ showCavity: open })
      }}>
        <summary><ChevronRight size={17} />{t('cavity')}</summary>
        <MetricRows rows={[
          [t('cu'), displayNumber(layout?.cu)],
          [t('down'), withUnit(layout ? layout.downRatio * 100 : undefined, '%', 0)],
          [t('up'), withUnit(layout ? (1 - layout.downRatio) * 100 : undefined, '%', 0)],
          [t('integrated'), withUnit(layout?.flux, 'lm', 0)],
          [t('floorCavity'), displayNumber(layout?.fcr)],
          [t('roomCavity'), displayNumber(layout?.rcr)],
          [t('ceilingCavity'), displayNumber(layout?.ccr)],
          [t('peak'), withUnit(layout?.peakCandela, 'cd', 0)],
        ]} />
      </details>
    </aside>
  )
}

function HeatLegend({ grid, layout, layer, t }: { grid: GridResult; layout: RoomLayout; layer: IlluminanceLayer; t: Translate }) {
  const contours = roomContourLevels(grid, layout.workplaneGrid)
  const innerTicks = contours.filter(level => {
    const ratio = (level - grid.min) / (grid.max - grid.min)
    return ratio > 0.12 && ratio < 0.88
  })
  const ticks = grid.min === grid.max ? [grid.min] : [grid.min, ...innerTicks, grid.max]
  const suffix = roomUnits(layout.units).illuminance
  const digits = illuminanceDigits(layer, suffix)
  return (
    <figcaption className="room-legend">
      <div className="heat-key">
        <span>{t(layer)} ({suffix})</span>
        <div className="heat-scale">
          <div className="heat-ramp" />
          <div className="heat-ticks">{ticks.map((tick, index) => (
            <span key={index} style={{ left: tick === grid.min ? '0%' : (tick - grid.min) / (grid.max - grid.min) * 100 + '%' }}>{displayNumber(tick, digits)}</span>
          ))}</div>
        </div>
      </div>
      <div className="drawing-key">
        <span><i />{t('luminaire')} ({layout.installed}, {layout.columns} × {layout.rows})</span>
        {contours.length > 0 && <span><i className="contour-swatch" />{t('contour')} · {contours.map(value => displayNumber(value, digits)).join(' / ')} {suffix}</span>}
      </div>
    </figcaption>
  )
}

function FixturePanel({ workspace, scheme, plans, choose, onEdit, onAdd, t }: {
  workspace: Workspace; scheme?: Scheme; plans: ReturnType<typeof planRoom>[]
  choose: (id: string) => void; onEdit: (patch: Partial<Scheme>) => void; onAdd: () => void; t: Translate
}) {
  const unit = roomUnits(workspace.room.units)
  const index = workspace.schemes.findIndex(item => item.id === scheme?.id)
  const layout = plans[index]?.layout
  return (
    <section className="panel fixture-panel" aria-labelledby="fixtures-heading">
      <div className="fixture-bar">
        <h2 id="fixtures-heading">{t('products')}</h2>
        <div className="scheme-switcher" role="group" aria-label={t('products')}>
          {workspace.schemes.map((item, i) => <button className="button compact" type="button" key={item.id} aria-pressed={item.id === scheme?.id} onClick={() => choose(item.id)} title={item.luminaire.model}>{schemeName(i)}</button>)}
          <button className="button text-button compact" type="button" onClick={onAdd}><Plus size={18} />{t('add')}</button>
        </div>
        {scheme && <div className="active-fixture"><span>{t('active')}</span><strong>{scheme.luminaire.model}</strong></div>}
      </div>
      {scheme && <div className="fixture-detail">
        <div className="fixture-fields">
          <div className="fixture-name"><span>{t('model')}</span><strong>{scheme.luminaire.model}</strong></div>
          <NumberField label={t('emitters')} value={String(scheme.luminaire.emitters)} />
          <NumberField label={t('lampLumens')} unit="lm" value={String(Math.round(scheme.luminaire.lampLumens ?? (layout?.flux ?? 0) / scheme.luminaire.emitters))} />
          <NumberField label={t('watts')} unit="W" value={String(scheme.luminaire.watts)} />
          <NumberField label={t('suspension')} unit={unit.dimension} value={layout ? String(Number((layout.height - layout.mountingHeight).toFixed(2))) : ''} />
          <SelectField label={t('rotation')} value={String(scheme.rotation) as '0' | '90' | '180' | '270'} options={[['0', '0°'], ['90', '90°'], ['180', '180°'], ['270', '270°']]}
            onChange={rotation => onEdit({ rotation: Number(rotation) })} />
          <SelectField label={t('symbol')} value={scheme.symbol} options={[['rectangle', t('rectangular')], ['circle', t('circular')]]} onChange={symbol => onEdit({ symbol })} />
          <NumberField label={t('symbolLength')} unit={unit.dimension} min={0} step={0.01} value={scheme.symbolLength} onChange={symbolLength => onEdit({ symbolLength })} />
          {scheme.symbol === 'rectangle' && <NumberField label={t('symbolWidth')} unit={unit.dimension} min={0} step={0.01} value={scheme.symbolWidth} onChange={symbolWidth => onEdit({ symbolWidth })} />}
        </div>
        <div className="polar-panel fixture-polar">
          <div className="polar-heading"><h3>{t('polar')}</h3><PlaneLegend dual={scheme.luminaire.grid.c.length > 1} /></div>
          <div className="fixture-plot"><PolarChart grid={scheme.luminaire.grid} label={t('polar')} /></div>
        </div>
        {workspace.schemes.length > 1 && <section className="scheme-comparison" aria-labelledby="comparison-heading">
          <h3 id="comparison-heading">{t('comparison')}</h3>
          <table className="data-table">
            <thead><tr><th>{t('luminaire')}</th><th>{t('calculated')} ({unit.illuminance})</th><th>{t('density')} ({unit.power})</th><th>{t('quantity')}</th></tr></thead>
            <tbody>
              {workspace.schemes.map((item, i) => {
                const values = plans[i].layout
                return <tr key={item.id} className={item.id === scheme.id ? 'current-scheme' : ''}>
                  <th scope="row" title={item.luminaire.model}>{schemeName(i)}</th><td>{displayNumber(values?.average, 0)}</td>
                  <td>{displayNumber(values?.powerDensity)}</td><td>{displayNumber(values?.installed, 0)}</td>
                </tr>
              })}
            </tbody>
          </table>
        </section>}
      </div>}
    </section>
  )
}

function CalculatorPrint({ layout, grid, result, layer, scheme, label, room, t }: {
  layout: RoomLayout; grid: GridResult; result: RoomIlluminance; layer: IlluminanceLayer
  scheme: Scheme; label: string; room: RoomDraft; t: Translate
}) {
  const unit = roomUnits(layout.units)
  const notice = reflectionNotice(result, t)
  return (
    <article className="calculator-print-sheet">
      <h1>{t('title')}</h1>
      <p>{label} · {scheme.luminaire.model}{scheme.luminaire.maker && ' · ' + scheme.luminaire.maker}</p>
      <div className="print-geometry">
        <p>{t('room')} {displayNumber(layout.length)} × {displayNumber(layout.width)} × {withUnit(layout.height, unit.dimension)}
          {' · '}{t('workplane')} {withUnit(layout.workplane, unit.dimension, 6)}</p>
        <p>{workplaneConditions(layout, t).map(([name, value]) => name + ' ' + value).join(' · ')}</p>
        <p>{t('llf')} {displayNumber(layout.lightLoss, 6)}{' · '}{t('lightOutput')} {withUnit(layout.outputPercent, '%', 6)}</p>
        <p>{t('installation')} {t(room.mounting)} · {t('fixtureHeight')} {withUnit(layout.mountingHeight, unit.dimension, 6)}
          {' · '}{t('photometricHeight')} {withUnit(layout.fixtureHeight, unit.dimension, 6)}</p>
        <p>{t('reflectance')} · {t('ceiling')} {room.reflectCeiling}% · {t('walls')} {room.reflectWalls}% · {t('floor')} {room.reflectFloor}%</p>
        <p>{t('layer')} · <strong>{t(layer)}</strong>{notice && ' · ' + notice}</p>
      </div>
      <div className="print-room-drawing"><RoomChart layout={layout} scheme={scheme} grid={grid}
        label={t('plotting') + ' · ' + t(layer)} options={{ view: 'plan', showRoom: true, showLayout: true }} /></div>
      <HeatLegend layout={layout} grid={grid} layer={layer} t={t} />
      <div className="print-room-results">
        <section><h2>{t('result')}</h2><MetricRows rows={resultMetrics(layout, result, layer, unit, t).map(([name, value]) => [name, value])} /></section>
        <section><h2>{t('layoutEstimate')}</h2><MetricRows rows={spacingMetrics(layout, unit, t).map(([name, value]) => [name, value])} /></section>
      </div>
      <section className="print-fixture">
        <h2>{t('active')}</h2>
        <dl className="print-fixture-metrics">
          <div><dt>{t('emitters')}</dt><dd>{scheme.luminaire.emitters}</dd></div>
          <div><dt>{t('watts')}</dt><dd>{withUnit(scheme.luminaire.watts, 'W')}</dd></div>
          <div><dt>{t('cu')}</dt><dd>{displayNumber(layout.cu)}</dd></div>
          <div><dt>{t('down')}</dt><dd>{withUnit(layout.downRatio * 100, '%', 0)}</dd></div>
          <div><dt>{t('integrated')}</dt><dd>{withUnit(layout.flux, 'lm', 0)}</dd></div>
        </dl>
      </section>
      <p className="field-help">{t('preliminary')}</p>
    </article>
  )
}

export function Calculator({ workspace, setWorkspace, language, setLanguage, dark }: {
  workspace: Workspace; setWorkspace: Dispatch<SetStateAction<Workspace>>
  language: Language; setLanguage: (language: Language) => void; dark: boolean
}) {
  const t: Translate = key => calculatorText[key][language === 'zh' ? 0 : 1]
  const input = useRef<HTMLInputElement>(null)
  const requestVersion = useRef(0)
  const dragDepth = useRef(0)
  const roomPlot = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState('')
  const [errors, setErrors] = useState<string[]>([])
  const [dragging, setDragging] = useState(false)
  const [reading, setReading] = useState(false)
  const patch = (updates: Partial<Workspace>) => setWorkspace(previous => ({ ...previous, ...updates }))
  const plans = useMemo(
    () => workspace.schemes.map(scheme => planRoom(workspace.room, scheme)),
    [workspace.room, workspace.schemes],
  )
  const selected = workspace.schemes.findIndex(scheme => scheme.id === workspace.selectedId)
  const scheme = workspace.schemes[selected]
  const { layout, issue } = plans[selected] ?? {}
  const result = useRoomIlluminance(scheme, layout)
  const grid = result?.[workspace.layer] ?? null
  const pending = !result || (workspace.layer !== 'direct' && result.reflectionStatus === 'pending')
  const notice = reflectionNotice(result, t)
  useContentTransition(roomPlot, workspace.view + ':' + workspace.layer + ':' + workspace.selectedId)
  const open = () => input.current?.click()
  const label = scheme ? schemeName(selected) : ''
  useEffect(() => () => { requestVersion.current++ }, [])

  async function importFiles(files: FileList | File[]) {
    if (!files.length) return
    const version = ++requestVersion.current
    const entries = Array.from(files)
    setReading(true)
    setErrors([])
    setStatus('')
    const imported = await Promise.allSettled(entries.map(readPhotometryFile))
    if (requestVersion.current !== version) return
    const additions: Scheme[] = []
    const problems: string[] = []
    imported.forEach((result, index) => {
      if (result.status === 'fulfilled') additions.push(makeScheme(result.value))
      else {
        const code = result.reason instanceof Error ? result.reason.message : ''
        const message = code === 'unsupported-file' ? 'formatError' : code === 'unsupported-coordinates' ? 'typeError' : code === 'zero-flux' ? 'zeroError' : 'fileError'
        problems.push(t(message) + ' · ' + entries[index].name)
      }
    })
    if (additions.length) {
      setWorkspace(previous => ({
        ...previous, schemes: [...previous.schemes, ...additions],
        selectedId: additions.at(-1)!.id,
      }))
      setStatus(additions.map(item => item.luminaire.filename).join(', '))
    }
    setErrors(problems)
    setReading(false)
  }

  function updateScheme(updates: Partial<Scheme>) {
    if (!scheme) return
    setWorkspace(previous => ({
      ...previous, schemes: previous.schemes.map(item => item.id === scheme.id ? { ...item, ...updates } : item),
    }))
  }

  function enterDrag(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    dragDepth.current++
    setDragging(true)
  }

  return (
    <main className="page calculator-page" id="calculator" lang={language === 'zh' ? 'zh-CN' : 'en'}
      onDragEnter={enterDrag}
      onDragOver={event => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
        }
      }}
      onDragLeave={() => { if (--dragDepth.current <= 0) { dragDepth.current = 0; setDragging(false) } }}
      onDrop={event => {
        if (!event.dataTransfer.files.length) return
        event.preventDefault()
        dragDepth.current = 0
        setDragging(false)
        void importFiles(event.dataTransfer.files)
      }}>
      <div className="calculator-screen">
        <div className="tool-bar">
          <h1>{t('title')}</h1>
          <div className="tool-actions">
            <input ref={input} type="file" accept=".ies,.ldt" multiple className="sr-only" tabIndex={-1} aria-label={t('import')}
              onChange={event => {
                if (event.currentTarget.files) void importFiles(event.currentTarget.files)
                event.currentTarget.value = ''
              }} />
            <button className="button outline" type="button" onClick={open} disabled={reading}><Upload size={18} />{t('import')}</button>
            <button className="button outline" type="button" onClick={() => {
              requestVersion.current++
              setWorkspace(initialWorkspace())
              setStatus(t('resetDone'))
              setErrors([])
              setReading(false)
            }}><RotateCcw size={18} />{t('reset')}</button>
            <button className="button outline" type="button" disabled={!layout || !grid} onClick={() => window.print()}><Printer size={18} />{t('print')}</button>
            <label className="select-control language-select"><span className="sr-only">{t('language')}</span>
              <select aria-label={t('language')} value={language} onChange={event => setLanguage(event.target.value === 'en' ? 'en' : 'zh')}><option value="zh">中文</option><option value="en">English</option></select>
              <ChevronDown size={17} aria-hidden="true" />
            </label>
          </div>
        </div>
        {(status || reading) && <p className={reading ? 'action-message' : 'sr-only'} role="status">{reading ? t('reading') : status}</p>}
        {errors.length > 0 && <div className="room-alert" role="alert">{errors.map(problem => <p key={problem}>{problem}</p>)}</div>}
        <div className="room-workspace">
          <RoomSettings room={workspace.room} patch={value => setWorkspace(previous => ({ ...previous, room: { ...previous.room, ...value } }))}
            current={scheme} layout={layout} editScheme={updateScheme} open={open} t={t} />
          <section className="panel room-figure" aria-labelledby="room-drawing-heading">
            <div className="room-figure-header">
              <h2 id="room-drawing-heading">{t('plotting')}</h2>
              <div className="segmented room-view-switcher" role="group" aria-label={t('plotting')}>
                {views.map(view => <button type="button" key={view} aria-pressed={workspace.view === view}
                  onClick={() => patch({ view })}>{t(view)}</button>)}
              </div>
              <div className="segmented room-layer-switcher" role="group" aria-label={t('layer')}>
                {layers.map(layer => <button type="button" key={layer} aria-pressed={workspace.layer === layer}
                  onClick={() => patch({ layer })}>{t(layer)}</button>)}
              </div>
              {notice && <p className="room-reflection-note" role="status">{notice}</p>}
            </div>
            {layout && scheme ? <>
              <div className="room-plot" ref={roomPlot} data-view={workspace.view} data-layer={workspace.layer} aria-busy={pending}>
                <RoomChart layout={layout} scheme={scheme} grid={grid} dark={dark} label={t(workspace.view) + ' · ' + t(workspace.layer)}
                  options={{ view: workspace.view, showRoom: workspace.showRoom, showLayout: workspace.showLayout }} />
                {pending && <span className="computing" role="status">{t(result ? 'reflecting' : 'computing')}</span>}
              </div>
              {grid && (workspace.view === 'plan' || workspace.view === 'iso') && <HeatLegend grid={grid} layout={layout} layer={workspace.layer} t={t} />}
            </> : <div className="room-canvas-empty">
              <FolderOpen size={33} strokeWidth={1.4} aria-hidden="true" />
              <p role={issue ? 'alert' : undefined}>{issue ? t(roomIssue[issue]) : t('empty')}</p>
              {!scheme && <button className="button primary" type="button" onClick={open}><Upload size={17} />{t('import')}</button>}
            </div>}
          </section>
          <ResultPanel workspace={workspace} patch={patch} result={result} layout={layout} label={label} t={t} />
        </div>
        <FixturePanel workspace={workspace} scheme={scheme} plans={plans} choose={selectedId => patch({ selectedId })} onEdit={updateScheme} onAdd={open} t={t} />
      </div>
      {layout && grid && result && scheme && <CalculatorPrint layout={layout} grid={grid} result={result} layer={workspace.layer}
        scheme={scheme} label={label} room={workspace.room} t={t} />}
      {dragging && <div className="file-drop-overlay"><Upload size={36} />{t('drop')}</div>}
    </main>
  )
}
