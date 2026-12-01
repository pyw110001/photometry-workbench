import { useEffect, useMemo, useRef, useState } from 'react'
import { Moon } from 'lucide-react'
import { Calculator, initialWorkspace } from './components/Calculator'
import { Generator } from './components/Generator'
import { Report } from './components/Report'
import type { Language } from './components/calculatorText'
import { createLuminaire, initialGenerator } from './domain/photometry'
import type { Luminaire } from './domain/photometry'
import { makeScheme } from './domain/room'
import { useContentTransition } from './useContentTransition'

type Page = 'generator' | 'calculator' | 'report'

const navigation: [Page, string, string][] = [
  ['generator', '生成器', 'Generator'],
  ['calculator', '照度计算', 'Illuminance'],
  ['report', '配光报告', 'Report'],
]

function route(): Page {
  const name = location.hash.slice(1)
  return name === 'calculator' || name === 'report' ? name : 'generator'
}

export function App() {
  const [page, setPage] = useState(route)
  const [draft, setDraft] = useState(initialGenerator)
  const [workspace, setWorkspace] = useState(initialWorkspace)
  const [language, setLanguage] = useState<Language>('zh')
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark')
  const [reportProfile, setReportProfile] = useState<Luminaire | null>(null)
  const stage = useRef<HTMLDivElement>(null)
  const generated = useMemo(() => createLuminaire(draft), [draft])
  const current = workspace.schemes.find(scheme => scheme.id === workspace.selectedId)
  const english = page === 'calculator' && language === 'en'

  useContentTransition(stage, page, 'page')

  useEffect(() => {
    const syncRoute = () => setPage(route())
    window.addEventListener('hashchange', syncRoute)
    return () => window.removeEventListener('hashchange', syncRoute)
  }, [])

  useEffect(() => {
    window.scrollTo(0, 0)
    document.documentElement.lang = english ? 'en' : 'zh-CN'
  }, [page, english])

  function toggleTheme() {
    const theme = dark ? 'light' : 'dark'
    document.documentElement.dataset.theme = theme
    setDark(theme === 'dark')
    try {
      localStorage.setItem('photometry-workbench.theme', theme)
    } catch {
      // The theme still works for the current page if storage is unavailable.
    }
  }

  function sendToRoom(luminaire: Luminaire) {
    const scheme = makeScheme(luminaire)
    setWorkspace(previous => ({
      ...previous, schemes: [...previous.schemes, scheme], selectedId: scheme.id,
    }))
    location.hash = 'calculator'
  }

  return (
    <>
      <header className="app-header no-print">
        <a className="wordmark" href="#generator">配光工作台</a>
        <nav aria-label={english ? 'Workbench' : '工作台'}>
          {navigation.map(([key, zh, en]) => (
            <a href={'#' + key} key={key} aria-current={page === key ? 'page' : undefined}
              onClick={() => {
                if (key === 'report' && page !== 'report') setReportProfile(page === 'calculator' ? current?.luminaire ?? null : null)
              }}
            >{english ? en : zh}</a>
          ))}
        </nav>
        <button type="button" className="theme-toggle" aria-pressed={dark} onClick={toggleTheme}>
          <Moon size={17} aria-hidden="true" />
          <span>{english ? 'Dark mode' : '深色模式'}</span>
        </button>
      </header>
      <div className="page-transition" ref={stage}>
        {page === 'generator' && <Generator draft={draft} onUpdate={setDraft} {...generated} onCalculate={sendToRoom} />}
        {page === 'calculator' && <Calculator workspace={workspace} setWorkspace={setWorkspace} language={language} setLanguage={setLanguage} dark={dark} />}
        {page === 'report' && <Report luminaire={reportProfile ?? generated.luminaire} dark={dark} />}
      </div>
    </>
  )
}
