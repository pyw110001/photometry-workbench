import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, ChevronRight, Copy, Download, Plus, RotateCcw, X } from 'lucide-react'
import { fileBase, initialGenerator, summarize } from '../domain/photometry'
import type { AngleRow, GeneratorDraft, Luminaire } from '../domain/photometry'
import { exportIES, exportLDT, metadataNeedsAscii } from '../domain/photometricFiles'
import { NumberField, SelectField, TextField, displayNumber } from './Fields'
import { PlaneLegend, PolarChart } from './Charts'
import { useContentTransition } from '../useContentTransition'

const curveOptions = [
  ['cosine', '余弦'], ['soft', '柔和水滴'], ['standard', '标准水滴'],
  ['sharp', '锐利水滴'], ['verySharp', '极锐利水滴'],
] as const

function saveText(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=us-ascii' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return
  } catch {
    const control = document.createElement('textarea')
    const focused = document.activeElement
    control.value = text
    control.style.position = 'fixed'
    control.style.opacity = '0'
    document.body.append(control)
    control.select()
    try {
      if (!document.execCommand('copy')) throw new Error('clipboard')
    } finally {
      control.remove()
      if (focused instanceof HTMLElement) focused.focus()
    }
  }
}

function AngleTable({ rows, dual, update, error }: {
  rows: AngleRow[]; dual: boolean; update: (rows: AngleRow[]) => void; error?: string
}) {
  const available = Array.from({ length: 179 }, (_, index) => index + 1)
    .filter(angle => !rows.some(row => Number(row.gamma) === angle))
  const record = (id: number, name: 'gamma' | 'c0' | 'c90', value: string, common: boolean) => {
    update(rows.map(row => row.id === id ? { ...row, [name]: value, ...(common && name === 'c0' ? { c90: value } : {}) } : row))
  }
  const add = () => {
    if (!available.length) return
    const angles = rows.map(row => Number(row.gamma)).filter(Number.isInteger).sort((a, b) => a - b)
    let next = available[0]
    let largest = 1
    for (let i = 1; i < angles.length; i++) {
      const gap = angles[i] - angles[i - 1]
      if (gap > largest && angles[i - 1] >= 0 && angles[i] <= 180) {
        largest = gap
        next = Math.floor((angles[i] + angles[i - 1]) / 2)
      }
    }
    const id = Math.max(...rows.map(row => row.id)) + 1
    const index = rows.findIndex(row => Number(row.gamma) > next)
    const newRow = { id, gamma: String(next), c0: '0', c90: '0' }
    const insertion = index < 0 ? rows.length - 1 : index
    update([...rows.slice(0, insertion), newRow, ...rows.slice(insertion)])
  }
  return (
    <div className="angle-editor">
      <p className="field-help">角度间线性插值，0° 和 180° 为各 C 平面的共用方向。</p>
      <div className="angle-scroller">
        <table className="angle-table">
          <thead>
            <tr><th>角度 γ (°)</th><th>C0–C180 (cd)</th>{dual && <th>C90–C270 (cd)</th>}<th><span className="sr-only">行操作</span></th></tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const endpoint = index === 0 || index === rows.length - 1
              return (
                <tr key={row.id}>
                  <td><input aria-label={'角度 ' + row.gamma} type="number" min={0} max={180} step={1} value={row.gamma} readOnly={endpoint} onChange={event => record(row.id, 'gamma', event.target.value, false)} /></td>
                  <td><input aria-label={row.gamma + '° C0–C180 光强'} type="number" min={0} step={0.01} value={row.c0} onChange={event => record(row.id, 'c0', event.target.value, endpoint)} /></td>
                  {dual && <td><input aria-label={row.gamma + '° C90–C270 光强'} type="number" min={0} step={0.01} value={endpoint ? row.c0 : row.c90} readOnly={endpoint} onChange={event => record(row.id, 'c90', event.target.value, false)} /></td>}
                  <td>{!endpoint && <button className="icon-button remove-row" type="button" aria-label={'删除 ' + row.gamma + '° 角度行'} onClick={() => update(rows.filter(item => item.id !== row.id))}><X size={15} /></button>}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {error && <p className="field-error" role="alert">{error}</p>}
      <button className="button outline compact" type="button" onClick={add} disabled={!available.length}><Plus size={17} />添加角度</button>
    </div>
  )
}

export function Generator({ draft, onUpdate, luminaire, errors, onCalculate }: {
  draft: GeneratorDraft; onUpdate: (draft: GeneratorDraft) => void
  luminaire: Luminaire | null; errors: Record<string, string>; onCalculate: (luminaire: Luminaire) => void
}) {
  const [message, setMessage] = useState('')
  const metadata = useRef<HTMLDetailsElement>(null)
  const modeBody = useRef<HTMLDivElement>(null)
  const invalidMetadata = Boolean(errors.length || errors.width || errors.diameter || errors.height || errors.date || errors.cct)
  useContentTransition(modeBody, draft.mode)
  useEffect(() => {
    if (invalidMetadata && metadata.current) metadata.current.open = true
  }, [invalidMetadata])
  const summary = useMemo(() => luminaire && summarize(luminaire), [luminaire])
  const ies = useMemo(() => luminaire ? exportIES(luminaire) : '', [luminaire])
  const ldt = useMemo(() => luminaire ? exportLDT(luminaire) : '', [luminaire])
  const set = <K extends keyof GeneratorDraft,>(field: K, value: GeneratorDraft[K]) => {
    setMessage('')
    onUpdate({ ...draft, [field]: value })
  }
  const setText = (field: keyof GeneratorDraft) => (value: string) => set(field, value)
  const dual = draft.planes === 'dual'
  const beam = summary
    ? displayNumber(summary.beam0, 1) + (summary.beam0 === null ? '' : '°')
      + (dual ? ' / ' + displayNumber(summary.beam90, 1) + (summary.beam90 === null ? '' : '°') : '')
    : '—'

  function download(format: 'ies' | 'ldt') {
    if (!luminaire) return
    const filename = fileBase(luminaire.model) + '.' + format
    saveText(filename, format === 'ies' ? ies : ldt)
    setMessage('已生成 ' + filename)
  }

  return (
    <main className="page generator-page" id="generator">
      <section className="panel generator-form" data-mode={draft.mode} aria-labelledby="generator-heading">
        <h1 id="generator-heading">灯具与配光参数</h1>
        <div className="form-block">
          <TextField label="灯具型号" value={draft.model} onChange={setText('model')} error={errors.model} />
          <TextField label="厂商" placeholder="可填写" value={draft.maker} onChange={setText('maker')} />
          {draft.mode === 'simple' && <>
            <NumberField label="LED 数量" value={draft.emitters} onChange={setText('emitters')} min={1} error={errors.emitters} />
            <NumberField label="单颗光通量" unit="lm" step={0.01} min={0.01} value={draft.ledFlux} onChange={setText('ledFlux')} error={errors.ledFlux} />
            <NumberField label="灯具效率" unit="%" step={0.1} min={0.01} max={100} value={draft.efficiency} onChange={setText('efficiency')} error={errors.efficiency} />
          </>}
          <NumberField label="功率" unit="W" step={0.1} min={0.01} value={draft.watts} onChange={setText('watts')} error={errors.watts} />
        </div>

        <div className="form-block model-block">
          <h2>配光模型</h2>
          <div className="segmented" role="group" aria-label="生成模式">
            <button type="button" aria-pressed={draft.mode === 'simple'} onClick={() => set('mode', 'simple')}>简单参数</button>
            <button type="button" aria-pressed={draft.mode === 'angles'} onClick={() => set('mode', 'angles')}>角度表</button>
          </div>
          <SelectField label="配光平面" value={draft.planes} options={[['axis', '轴对称'], ['dual', '双 C 平面']]} onChange={value => set('planes', value)} />
          <div className="generator-mode-content" ref={modeBody}>
            {draft.mode === 'simple' ? <>
              <NumberField label="C0–C180 光束角" unit="°" step={0.1} min={2} max={120} value={draft.beam0} onChange={setText('beam0')} error={errors.beam0} />
              {dual && <NumberField label="C90–C270 光束角" unit="°" step={0.1} min={2} max={120} value={draft.beam90} onChange={setText('beam90')} error={errors.beam90} />}
              <SelectField label="曲线形状" value={draft.curve} options={curveOptions} onChange={value => set('curve', value)} />
            </> : <AngleTable rows={draft.angles} dual={dual} update={value => set('angles', value)} error={errors.angles} />}
          </div>
        </div>

        <details className="generator-details" ref={metadata}>
          <summary><ChevronRight size={19} />发光面与文件信息</summary>
          <div className="form-block">
            <SelectField label="发光面形状" value={draft.shape} options={[['rectangle', '矩形'], ['circle', '圆形']]} onChange={value => set('shape', value)} />
            {draft.shape === 'rectangle' ? <>
              <NumberField label="发光面长度" unit="m" step={0.001} value={draft.length} onChange={setText('length')} error={errors.length} />
              <NumberField label="发光面宽度" unit="m" step={0.001} value={draft.width} onChange={setText('width')} error={errors.width} />
            </> : <NumberField label="发光面直径" unit="m" step={0.001} value={draft.diameter} onChange={setText('diameter')} error={errors.diameter} />}
            <NumberField label="发光面高度" unit="m" step={0.001} min={0} value={draft.height} onChange={setText('height')} error={errors.height} />
            <NumberField label="相关色温" unit="K" value={draft.cct} placeholder="可填写" onChange={setText('cct')} error={errors.cct} />
            <TextField label="文件日期" date value={draft.date} onChange={setText('date')} error={errors.date} />
            <label className="field"><span className="field-label">备注</span><textarea value={draft.notes} rows={2} maxLength={400} onChange={event => set('notes', event.target.value)} /></label>
            {luminaire && metadataNeedsAscii(luminaire) && <p className="field-help">导出文本采用 ASCII，非 ASCII 字符在文件中以问号表示。</p>}
          </div>
        </details>
        <div className="generator-form-footer">
          <button className="button text-button" type="button" onClick={() => { onUpdate(initialGenerator()); setMessage('已恢复默认参数') }}>
            <RotateCcw size={17} />重置
          </button>
        </div>
      </section>

      <section className="generator-results" aria-labelledby="polar-heading">
        <div className="polar-panel">
          <div className="polar-heading"><h2 id="polar-heading">配光曲线</h2><PlaneLegend dual={dual} /></div>
          <div className="generator-plot">
            {luminaire ? <PolarChart grid={luminaire.grid} /> : <p className="chart-empty">请检查灯具和配光参数。</p>}
          </div>
          <dl className="metric-strip">
            <div><dt>光通量</dt><dd>{displayNumber(summary?.flux, 0)}{summary && ' lm'}</dd></div>
            <div><dt>峰值光强</dt><dd>{displayNumber(summary?.peak.value, 0)}{summary && ' cd'}</dd></div>
            <div><dt>光效</dt><dd>{displayNumber(summary?.efficacy, 1)}{summary && ' lm/W'}</dd></div>
            <div><dt>半峰光束角</dt><dd>{beam}</dd></div>
          </dl>
        </div>
        <details className="panel ies-source">
          <summary><ChevronRight size={19} />IES 文本</summary>
          {luminaire
            ? <pre className="file-text" tabIndex={0} aria-label="IES 文件文本">{ies}</pre>
            : <p className="field-help">请先填写有效的灯具与配光参数。</p>}
        </details>
        <div className="panel file-actions">
          <button className="button primary" type="button" disabled={!luminaire} onClick={() => download('ies')}><Download size={20} />下载 IES</button>
          <button className="button outline" type="button" disabled={!luminaire} onClick={() => download('ldt')}><Download size={20} />下载 LDT</button>
          <button className="button text-button" type="button" disabled={!luminaire} onClick={async () => {
            try { await copyText(ies); setMessage('已复制 IES 文本') }
            catch { setMessage('剪贴板不可用，可展开 IES 文本手动复制。') }
          }}><Copy size={19} />复制 IES</button>
          <button className="button outline calculator-link" type="button" disabled={!luminaire} onClick={() => luminaire && onCalculate(luminaire)}>转入照度计算<ArrowRight size={21} /></button>
        </div>
        <div className={message ? 'action-message' : 'sr-only'} role="status">{message}</div>
      </section>
    </main>
  )
}
