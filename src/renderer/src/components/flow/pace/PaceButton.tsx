// The board's pace in the bar: what is on now and until when. Pressed, it is changed for a while.
import { useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { useNow } from '../../../store/flow'
import type { PaceButtonProps } from '../props'
import { Pop, useWidth } from '../ui'
import { PaceDialog } from './PaceDialog'
import { PaceQuick, PaceSign } from './PaceQuick'
import { nowWords, paceName, untilWords } from './words'

export function PaceButton({ view }: PaceButtonProps): ReactNode {
  const now = useNow()
  const [from, setFrom] = useState<Element | null>(null)
  const [setting, setSetting] = useState(false)
  // The page's width, not the window's: the sidebar takes some of it.
  const page = useRef<HTMLElement | null>(null)
  const width = useWidth(page)
  const { doing } = view.now
  const until = untilWords(view, now)
  const said = width >= 1360 && !!until
  return (
    <>
      <button ref={(el) => void (page.current = el?.closest<HTMLElement>('.fl-page') ?? el)} type="button" className={`fl-btn is-quiet fl-pace is-${doing}`} aria-haspopup="dialog" aria-expanded={!!from} title={`${paceName(doing)}. ${nowWords(view, now)}`} aria-label={`${L('ui.flow.board.pace')}: ${paceName(doing)}${until ? `, ${until}` : ''}`} onClick={(e) => setFrom(e.currentTarget)}>
        <PaceSign of={doing} />
        {width >= 1180 && <span><b>{paceName(doing)}</b>{said && <small>{until}</small>}</span>}
      </button>
      {from && <Pop from={from} label={L('ui.flow.board.pace')} onClose={() => setFrom(null)}><PaceQuick view={view} said={said} onSet={() => (setFrom(null), setSetting(true))} /></Pop>}
      {setting && <PaceDialog view={view} onClose={() => setSetting(false)} />}
    </>
  )
}
