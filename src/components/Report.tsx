import { Printer } from 'lucide-react'
import { atAngle, fluxBetween, summarize } from '../domain/photometry'
import type { Luminaire } from '../domain/photometry'
import { PlaneLegend, PolarChart } from './Charts'
import { displayNumber } from './Fields'

const zones = [[0, 30], [30, 60], [60, 90], [90, 180]]

export function Report({ luminaire, dark }: { luminaire: Luminaire | null; dark: boolean }) {
  const summary = luminaire ? summarize(luminaire) : null
  const dual = Boolean(luminaire && luminaire.grid.c.length > 1)
  const tableRows = summary && summary.flux - summary.down > summary.flux * 1e-8 ? 13 : 7
  const beam = summary && summary.beam0 !== null
    ? displayNumber(summary.beam0, 1) + '°' + (dual && summary.beam90 !== null ? ' / ' + displayNumber(summary.beam90, 1) + '°' : '')
    : '—'
  return (
    <main className="page report-page" id="report">
      <div className="tool-bar no-print">
        <h1>配光报告</h1>
        <button className="button primary" type="button" disabled={!luminaire} onClick={() => window.print()}><Printer size={20} />打印 / 保存 PDF</button>
      </div>
      {luminaire && summary ? (
        <article className="report-sheet" aria-label="配光报告正文">
          <header className="report-heading">
            <h2>{luminaire.model} 配光报告</h2>
            <p>{luminaire.origin === 'generated' ? '设计模拟' : '导入配光'} · Type C{luminaire.maker && ' · ' + luminaire.maker}{luminaire.cct && ' · ' + luminaire.cct + ' K'}{luminaire.date && ' · ' + luminaire.date}</p>
          </header>
          <dl className="report-metrics">
            <div><dt>灯具型号</dt><dd>{luminaire.model}</dd></div>
            <div><dt>光通量</dt><dd>{displayNumber(summary.flux, 0)} lm</dd></div>
            <div><dt>功率</dt><dd>{displayNumber(luminaire.watts)} W</dd></div>
            <div><dt>峰值光强</dt><dd>{displayNumber(summary.peak.value, 0)} cd</dd></div>
            <div><dt>光效</dt><dd>{displayNumber(summary.efficacy, 1)}{summary.efficacy !== null && ' lm/W'}</dd></div>
          </dl>
          <div className="report-figures">
            <section className="report-polar">
              <h3>配光曲线</h3>
              <PlaneLegend dual={dual} light={!dark} />
              <div className="report-plot">
                {dark ? <>
                  <div className="report-screen-plot"><PolarChart grid={luminaire.grid} /></div>
                  <div className="report-print-plot" aria-hidden="true"><PolarChart dark={false} grid={luminaire.grid} /></div>
                </> : <PolarChart dark={false} grid={luminaire.grid} />}
              </div>
            </section>
            <section className="report-zones">
              <h3>分区光通量</h3>
              <table className="data-table">
                <thead><tr><th>区间</th><th>光通量 (lm)</th><th>占比 (%)</th></tr></thead>
                <tbody>
                  {zones.map(([min, max]) => {
                    const flux = fluxBetween(luminaire.grid, min, max)
                    return <tr key={min}><th scope="row">{min}–{max}°</th><td>{displayNumber(flux, 1)}</td><td>{displayNumber(flux / summary.flux * 100, 1)}</td></tr>
                  })}
                </tbody>
                <tfoot><tr><th scope="row">合计</th><td>{displayNumber(summary.flux, 1)}</td><td>100</td></tr></tfoot>
              </table>
              <p className="report-beam">半峰光束角 <strong>{beam}</strong></p>
            </section>
          </div>
          <section className="report-candela">
            <h3>光强表</h3>
            <table className="data-table">
              <thead><tr><th>γ (°)</th><th>C0–C180 光强 (cd)</th>{dual && <th>C90–C270 光强 (cd)</th>}</tr></thead>
              <tbody>
                {Array.from({ length: tableRows }, (_, index) => index * 15).map(angle => (
                  <tr key={angle}><th scope="row">{angle}</th><td>{displayNumber(atAngle(luminaire.grid, angle, 0), 1)}</td>
                    {dual && <td>{displayNumber(atAngle(luminaire.grid, angle, 90), 1)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          {luminaire.notes && <p className="report-notes">{luminaire.notes}</p>}
        </article>
      ) : <section className="panel report-empty"><p>生成有效配光后即可查看报告。</p><a className="button outline" href="#generator">返回生成器</a></section>}
    </main>
  )
}
