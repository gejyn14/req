import { josa } from '../josa'
import { TextDialog } from './TextDialog'

/** The longest reason the server takes (req.flow.Transitions.REASON_MAX). */
export const REASON_MAX = 2000

export interface LeaveDoneDialogProps {
  /** The type's 작성완료. */
  done: string
  /** The status it moves to. */
  to: string
  /** Sends the status with the reason; resolves to null when sent, else why not. */
  onSubmit: (reason: string) => Promise<string | null>
  onClose: () => void
}

/**
 * Asks why a 산출물 leaves 작성완료 (req.flow.Transitions): the reason goes with the status cell and the server posts it as
 * the person's row comment. The grid's 상태 cell and the detail page's 정보 both ask it.
 */
export function LeaveDoneDialog({ done, to, onSubmit, onClose }: LeaveDoneDialogProps) {
  return (
    <TextDialog title={`${done}에서 ${to}${josa(to, '으로/로')} 바꾸기`} label="사유" submitLabel="바꾸기"
      note={`${done}에서 바꾸면 사유가 이 항목의 댓글로 남습니다.`}
      onSubmit={(text) => text.length > REASON_MAX ? Promise.resolve(`사유는 ${REASON_MAX.toLocaleString()}자까지 씁니다.`) : onSubmit(text)}
      onClose={onClose} />
  )
}

/** Whether the status edit takes an item out of its type's 작성완료, so it needs a reason. */
export function leavesDone(done: string | null | undefined, from: string | null | undefined, to: unknown): to is string {
  return !!done && from === done && typeof to === 'string' && to !== done
}
