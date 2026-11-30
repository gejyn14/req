import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { ChevronLeft, ChevronRight, Search } from 'lucide-react'
import { useHashTarget } from '../hashTarget'
import { homeApi } from '../home/api'
import { keyLabel, keymap, type KeyAction } from '../keymap'
import { ErrorNote } from '../ui/State'
import { GUIDES, guideShot, type Guide } from './guides'
import { HELP, type HelpSection } from './sections'
import { SHORTCUTS } from './shortcuts'

const keysOf = (binding: string | string[]) => (Array.isArray(binding) ? binding : [binding]).map((b) => keyLabel(b)).join(' 또는 ')

/** A help text with each `[action]` written as that shortcut's keys. */
const withKeys = (text: string) => text.replace(/\[(\w+)\]/g, (_, a: string) => (a in keymap ? keysOf(keymap[a as KeyAction]) : a))

/** One page of 도움말: a 상황별 안내, a screen's 설명, or the shortcuts. */
type Doc =
  | { kind: 'guide'; id: string; title: string; guide: Guide }
  | { kind: 'screen'; id: string; title: string; section: HelpSection }
  | { kind: 'keys'; id: 'keys'; title: string }

const GROUPS: { title: string; docs: Doc[] }[] = [
  { title: '상황별 안내', docs: GUIDES.map((g) => ({ kind: 'guide', id: g.id, title: g.title, guide: g })) },
  { title: '화면별 설명', docs: HELP.map((s) => ({ kind: 'screen', id: s.id, title: s.title, section: s })) },
  { title: '참고', docs: [{ kind: 'keys', id: 'keys', title: '단축키' }] },
]
const DOCS = GROUPS.flatMap((g) => g.docs)

/** The page an address's `#id` opens: that page, or the screen whose part it names. None is the front page. */
function docAt(hash: string): Doc | undefined {
  const id = decodeURIComponent(hash.slice(1))
  if (!id) return undefined
  return DOCS.find((d) => d.id === id) ?? DOCS.find((d) => d.kind === 'screen' && d.section.items.some((i) => i.id === id))
}

/** A page's words, for 찾기. */
function textOf(d: Doc): string {
  if (d.kind === 'guide') return d.guide.steps.map((s) => s.text).join(' ')
  if (d.kind === 'screen') return withKeys([d.section.about, ...d.section.items.map((i) => `${i.term ?? ''} ${i.text}`)].join(' '))
  return Object.values(SHORTCUTS).map((s) => `${s.where} ${s.what}`).join(' ')
}
const TEXTS = new Map(DOCS.map((d) => [d.id, textOf(d)]))

const firstSentence = (text: string) => text.match(/^.*?\.(\s|$)/)?.[0].trim() ?? text

/**
 * /help — 도움말, laid out as a documentation site: 차례 on the left, one page at a time on the right, 찾기 over all
 * pages. `#id` names the page (or a part of a screen's page, which the small ? beside 진행 and 누락 점검 opens).
 */
export default function HelpPage() {
  const { hash } = useLocation()
  const doc = docAt(hash)
  const [query, setQuery] = useState('')
  useHashTarget(true)
  // The front page has no #id to scroll to, so going back to it starts at the top.
  useEffect(() => {
    if (!hash) document.querySelector('main')?.scrollTo?.(0, 0)
  }, [hash])
  const done = () => setQuery('')

  return (
    <div className="page docs">
      <nav className="docsnav" aria-label="도움말 차례">
        <label className="docsfind">
          <Search aria-hidden />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="도움말 찾기" aria-label="도움말 찾기" />
        </label>
        <Link to="/help" className="docsnavlink" onClick={done} aria-current={!doc && !query ? 'page' : undefined}>처음</Link>
        {GROUPS.map((g) => (
          <div key={g.title} className="docsgroup">
            <p className="docsgrouptitle">{g.title}</p>
            <ul>
              {g.docs.map((d) => (
                <li key={d.id}>
                  <Link to={`/help#${d.id}`} className="docsnavlink" onClick={done} aria-current={doc?.id === d.id && !query ? 'page' : undefined}>
                    {d.title}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="docsbody">
        {query.trim() ? <Found query={query.trim()} onPick={done} /> : doc ? <DocPage doc={doc} hash={hash} /> : <Front />}
      </div>
    </div>
  )
}

function Front() {
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)
  const guideAgain = () => {
    homeApi.showGuide().then(() => navigate('/'), () => setError('안내를 다시 켜지 못했습니다. 잠시 뒤 다시 해 보세요.'))
  }
  return (
    <>
      <header className="docshead">
        <div>
          <h2>도움말</h2>
          <p className="docslead">요구사항 관리 시스템을 쓰는 방법입니다. 내 역할의 상황별 안내부터 보고 궁금한 화면은 화면별 설명에서 찾습니다.</p>
        </div>
        <button type="button" className="btn" onClick={guideAgain}>안내 다시 보기</button>
      </header>
      {error && <ErrorNote>{error}</ErrorNote>}
      <section className="docsfront" aria-labelledby="guides-title">
        <h3 id="guides-title">상황별 안내</h3>
        <ul className="doccards">
          {GUIDES.map((g) => (
            <li key={g.id}>
              <Link to={`/help#${g.id}`} className="doccard">
                <span className="docswho">{g.who}</span>
                <b>{g.title}</b>
                <span className="docsmeta">{g.steps.length}단계</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
      <section className="docsfront" aria-labelledby="screens-title">
        <h3 id="screens-title">화면별 설명</h3>
        <ul className="doccards">
          {HELP.map((s) => (
            <li key={s.id}>
              <Link to={`/help#${s.id}`} className="doccard">
                <b>{s.title}</b>
                <span className="docsdesc">{firstSentence(withKeys(s.about))}</span>
              </Link>
            </li>
          ))}
          <li>
            <Link to="/help#keys" className="doccard">
              <b>단축키</b>
              <span className="docsdesc">화면마다 쓰는 키를 모았습니다.</span>
            </Link>
          </li>
        </ul>
      </section>
    </>
  )
}

function DocPage({ doc, hash }: { doc: Doc; hash: string }) {
  const at = DOCS.indexOf(doc)
  const group = GROUPS.find((g) => g.docs.includes(doc))!.title
  const target = decodeURIComponent(hash.slice(1))
  return (
    <section id={doc.id} className="docpage" aria-labelledby={`${doc.id}-title`}>
      <p className="docscrumb">{group}{doc.kind === 'guide' && ` · ${doc.guide.who}`}</p>
      <h2 id={`${doc.id}-title`}>{doc.title}</h2>
      {doc.kind === 'guide' && (
        <ol className="docsteps">
          {doc.guide.steps.map((st, n) => (
            <li key={n}>
              <p>{st.text}</p>
              {st.shot && (
                <a href={guideShot(st.shot)} target="_blank" rel="noreferrer" title="크게 보기" className="docshot">
                  <img src={guideShot(st.shot)} alt={st.alt ?? ''} width={1440} height={900} loading="lazy" />
                </a>
              )}
            </li>
          ))}
        </ol>
      )}
      {doc.kind === 'screen' && (
        <>
          <p className="docslead">{withKeys(doc.section.about)}</p>
          <ul className="docsitems">
            {doc.section.items.map((i, n) => (
              <li key={n} id={i.id} className={[i.term ? 'termed' : '', i.id && i.id === target ? 'hit' : ''].join(' ').trim() || undefined}>
                {i.term && <h3>{i.term}</h3>}
                <p>{withKeys(i.text)}</p>
              </li>
            ))}
          </ul>
        </>
      )}
      {doc.kind === 'keys' && (
        <table className="tbl docskeys" aria-label="단축키">
          <thead><tr><th>어디서</th><th>하는 일</th><th>키</th></tr></thead>
          <tbody>
            {(Object.entries(keymap) as [KeyAction, string | string[]][]).map(([action, binding]) => (
              <tr key={action}>
                <td>{SHORTCUTS[action].where}</td>
                <td>{SHORTCUTS[action].what}</td>
                <td><kbd>{keysOf(binding)}</kbd></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <nav className="docspager" aria-label="이전, 다음 도움말">
        {at > 0 && <PageLink doc={DOCS[at - 1]} dir="prev" />}
        {at < DOCS.length - 1 && <PageLink doc={DOCS[at + 1]} dir="next" />}
      </nav>
    </section>
  )
}

function PageLink({ doc, dir }: { doc: Doc; dir: 'prev' | 'next' }) {
  return (
    <Link to={`/help#${doc.id}`} className={`docspage ${dir}`} rel={dir}>
      <span className="docsmeta">{dir === 'prev' ? <><ChevronLeft aria-hidden />이전</> : <>다음<ChevronRight aria-hidden /></>}</span>
      <b>{doc.title}</b>
    </Link>
  )
}

/** 찾기: every page whose title or words hold the query, each with the words around its first match. */
function Found({ query, onPick }: { query: string; onPick: () => void }) {
  const hits = useMemo(() => {
    const q = query.toLowerCase()
    return DOCS.flatMap((d) => {
      const text = TEXTS.get(d.id)!
      const at = text.toLowerCase().indexOf(q)
      if (at < 0 && !d.title.toLowerCase().includes(q)) return []
      return [{ doc: d, text, at }]
    })
  }, [query])
  return (
    <section className="docsfound" aria-labelledby="found-title">
      <h2 id="found-title">‘{query}’ 찾은 결과 {hits.length}건</h2>
      {hits.length === 0 ? (
        <p className="docslead">맞는 도움말이 없습니다. 다른 낱말로 찾아 보세요.</p>
      ) : (
        <ul>
          {hits.map(({ doc, text, at }) => (
            <li key={doc.id}>
              <Link to={`/help#${doc.id}`} onClick={onPick}>
                <b>{doc.title}</b>
                {at >= 0 && <span className="docsdesc">{around(text, at, query.length)}</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function around(text: string, at: number, len: number): ReactNode {
  const from = Math.max(0, at - 40)
  const to = Math.min(text.length, at + len + 80)
  return (
    <>
      {from > 0 && '…'}{text.slice(from, at)}<mark>{text.slice(at, at + len)}</mark>{text.slice(at + len, to)}{to < text.length && '…'}
    </>
  )
}
