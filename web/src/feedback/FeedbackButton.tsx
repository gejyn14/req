import { MessageSquarePlus } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useLocation } from 'react-router'
import { api, ApiError } from '../api/http'
import { buildId } from '../buildId'
import { Dialog, useCloseDialog } from '../ui/Dialog'
import { ErrorNote } from '../ui/State'

const MAX = 4000
const PURPOSE_MAX = 500

/** 의견 보내기 in the top bar: opens a dialog that sends the text with the current page and build. */
export function FeedbackButton({ projectId }: { projectId?: number }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button className="btn ghost sm" type="button" onClick={() => setOpen(true)}><MessageSquarePlus />의견 보내기</button>
      {open && <FeedbackDialog projectId={projectId} onClosed={() => setOpen(false)} />}
    </>
  )
}

type Phase = 'edit' | 'sending' | 'sent'

/** The dialog alone, for a menu that offers 의견 보내기 (the top bar's name menu on a small screen). */
export function FeedbackDialog({ projectId, onClosed }: { projectId?: number; onClosed: () => void }) {
  return (
    <Dialog title="의견 보내기" onClose={onClosed}>
      <FeedbackForm projectId={projectId} />
    </Dialog>
  )
}

function FeedbackForm({ projectId }: { projectId?: number }) {
  const location = useLocation()
  const close = useCloseDialog()
  const [text, setText] = useState('')
  const [purpose, setPurpose] = useState('')
  const [phase, setPhase] = useState<Phase>('edit')
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (text.trim() === '') {
      setError('내용을 입력하세요.')
      return
    }
    setError(null)
    setPhase('sending')
    try {
      await api.post('/api/feedback', {
        projectId: projectId ?? null, page: location.pathname + location.search, buildId, body: text, purpose: purpose.trim() || null,
      })
      setPhase('sent')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '의견을 보내지 못했습니다. 잠시 뒤 다시 해 보세요.')
      setPhase('edit')
    }
  }

  if (phase === 'sent') {
    return (
      <>
        <p className="notice" role="status">의견을 보냈습니다. 고맙습니다. 관리자가 확인합니다.</p>
        <div className="mactions">
          <div className="grow" />
          <SentClose onClick={close} />
        </div>
      </>
    )
  }
  return (
    <form className="dlgbody" onSubmit={(e) => void submit(e)}>
      <p className="meta">불편한 점이나 바라는 점을 적어 주세요. 지금 보고 있는 화면의 주소가 함께 전달됩니다.</p>
      <textarea className="inp" aria-label="의견" rows={7} maxLength={MAX} value={text} onChange={(e) => setText(e.target.value)} />
      <p className="meta count">{text.length.toLocaleString()} / {MAX.toLocaleString()}</p>
      <label className="wfield">
        <span className="ilabel">오늘 무엇을 하러 들어오셨나요? <span className="meta">(적지 않아도 됩니다)</span></span>
        <input className="inp" maxLength={PURPOSE_MAX} value={purpose} onChange={(e) => setPurpose(e.target.value)} />
      </label>
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="mactions">
        <div className="grow" />
        <button type="button" className="btn" onClick={close}>취소</button>
        <button type="submit" className="btn primary" disabled={phase === 'sending'}>보내기</button>
      </div>
    </form>
  )
}

/** The form's textarea had the focus and is gone: the focus moves to 닫기, in the dialog. */
function SentClose({ onClick }: { onClick: () => void }) {
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => ref.current?.focus(), [])
  return <button ref={ref} type="button" className="btn primary" onClick={onClick}>닫기</button>
}
