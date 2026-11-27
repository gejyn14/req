import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useLocation } from 'react-router'
import { api, ApiError } from '../api/http'
import { buildId } from '../buildId'

const MAX = 4000

/** 의견 보내기 in the top bar: opens a dialog that sends the text with the current page and build. */
export function FeedbackButton({ projectId }: { projectId?: number }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button className="btn ghost sm" type="button" onClick={() => setOpen(true)}>의견 보내기</button>
      {open && <FeedbackDialog projectId={projectId} onClosed={() => setOpen(false)} />}
    </>
  )
}

type Phase = 'edit' | 'sending' | 'sent'

/** A native modal: the browser keeps focus inside, closes it on Esc and returns focus to the button. */
function FeedbackDialog({ projectId, onClosed }: { projectId?: number; onClosed: () => void }) {
  const location = useLocation()
  const ref = useRef<HTMLDialogElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState('')
  const [phase, setPhase] = useState<Phase>('edit')
  const [error, setError] = useState<string | null>(null)

  // React's autoFocus runs before the dialog opens, when nothing inside it can take focus yet.
  useEffect(() => {
    ref.current?.showModal()
    box.current?.focus()
  }, [])

  const close = () => ref.current?.close()

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (text.trim() === '') {
      setError('내용을 입력하세요.')
      return
    }
    setError(null)
    setPhase('sending')
    try {
      await api.post('/api/feedback', { projectId: projectId ?? null, page: location.pathname + location.search, buildId, body: text })
      setPhase('sent')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '의견을 보내지 못했습니다. 잠시 뒤 다시 해 보세요.')
      setPhase('edit')
    }
  }

  return (
    <dialog ref={ref} className="feedbackdialog" aria-labelledby="feedback-title" onClose={onClosed}>
      <h1 id="feedback-title">의견 보내기</h1>
      {phase === 'sent' ? (
        <>
          <p className="notice" role="status">의견을 보냈습니다. 고맙습니다. 관리자가 확인합니다.</p>
          <div className="mactions">
            <div className="grow" />
            <button type="button" className="btn primary" autoFocus onClick={close}>닫기</button>
          </div>
        </>
      ) : (
        <form onSubmit={(e) => void submit(e)}>
          <p className="meta">불편한 점이나 바라는 점을 적어 주세요. 지금 보고 있는 화면의 주소가 함께 전달됩니다.</p>
          <textarea ref={box} className="inp" aria-label="의견" rows={7} maxLength={MAX} value={text}
            onChange={(e) => setText(e.target.value)} />
          <p className="meta count">{text.length.toLocaleString()} / {MAX.toLocaleString()}</p>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="mactions">
            <div className="grow" />
            <button type="button" className="btn" onClick={close}>취소</button>
            <button type="submit" className="btn primary" disabled={phase === 'sending'}>보내기</button>
          </div>
        </form>
      )}
    </dialog>
  )
}
