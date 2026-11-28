import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useHashTarget } from '../hashTarget'
import { homeApi } from '../home/api'
import { keyLabel, keymap, type KeyAction } from '../keymap'
import { ErrorNote } from '../ui/State'
import { GUIDES, guideShot } from './guides'
import { HELP } from './sections'
import { SHORTCUTS } from './shortcuts'

const keysOf = (binding: string | string[]) => (Array.isArray(binding) ? binding : [binding]).map((b) => keyLabel(b)).join(' 또는 ')

/** A help text with each `[action]` written as that shortcut's keys. */
const withKeys = (text: string) => text.replace(/\[(\w+)\]/g, (_, a: string) => (a in keymap ? keysOf(keymap[a as KeyAction]) : a))

/** /help — 도움말: a section per screen, the shortcuts of keymap.ts, and 안내 다시 보기. */
export default function HelpPage() {
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)
  useHashTarget(true)

  const guideAgain = () => {
    homeApi.showGuide().then(() => navigate('/'), () => setError('안내를 다시 켜지 못했습니다. 잠시 뒤 다시 해 보세요.'))
  }

  return (
    <article className="page helppage">
      <header className="helphead">
        <h2>도움말</h2>
        <div className="grow" />
        <button type="button" className="btn" onClick={guideAgain}>안내 다시 보기</button>
      </header>
      {error && <ErrorNote>{error}</ErrorNote>}
      <section className="guides" aria-labelledby="guides-title">
        <h3 id="guides-title">상황별 안내</h3>
        <ul className="guidecards">
          {GUIDES.map((g) => (
            <li key={g.id}><Link to={`/help#${g.id}`}><span className="guidewho">{g.who}</span>{g.title}</Link></li>
          ))}
        </ul>
      </section>
      <nav className="helptoc" aria-label="차례">
        <ul>
          {HELP.map((s) => <li key={s.id}><Link to={`/help#${s.id}`}>{s.title}</Link></li>)}
          <li><Link to="/help#keys">단축키</Link></li>
        </ul>
      </nav>
      {GUIDES.map((g) => (
        <section key={g.id} id={g.id} className="helpsec guide" aria-labelledby={`${g.id}-title`}>
          <h3 id={`${g.id}-title`}><span className="guidewho">{g.who}</span>{g.title}</h3>
          <ol>
            {g.steps.map((st, n) => (
              <li key={n}>
                <p>{st.text}</p>
                {st.shot && (
                  <a href={guideShot(st.shot)} target="_blank" rel="noreferrer" title="크게 보기">
                    <img src={guideShot(st.shot)} alt={st.alt ?? ''} width={1440} height={900} loading="lazy" />
                  </a>
                )}
              </li>
            ))}
          </ol>
        </section>
      ))}
      {HELP.map((s) => (
        <section key={s.id} id={s.id} className="helpsec" aria-labelledby={`${s.id}-title`}>
          <h3 id={`${s.id}-title`}>{s.title}</h3>
          <p>{withKeys(s.about)}</p>
          <ul>
            {s.items.map((i, n) => (
              <li key={n} id={i.id}>{i.term && <b>{i.term}</b>}{i.term && ' '}{withKeys(i.text)}</li>
            ))}
          </ul>
        </section>
      ))}
      <section id="keys" className="helpsec" aria-labelledby="keys-title">
        <h3 id="keys-title">단축키</h3>
        <table className="tbl helpkeys" aria-label="단축키">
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
      </section>
    </article>
  )
}
