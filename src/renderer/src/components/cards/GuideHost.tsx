// Where there is no card to hold the stage (Leve), it opens over the page.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { useStore } from '../../store'
import { Modal } from '../Modal'
import { GuideHostContext, isGuided } from './guide'
import { GuideStage } from './GuideStage'
import { CqIcon } from './ui'

export function GuideHost({ children }: { children: ReactNode }): ReactNode {
  const [stage, setStage] = useState<string | null>(null)
  const t = useStore((s) => s.forMe?.find((x) => x.id === stage && isGuided(x, s.you)))
  const close = (): void => setStage(null)
  return (
    <GuideHostContext.Provider value={{ openStage: setStage }}>
      {children}
      {t && (
        <Modal usage="board_guide" title={t.title} onClose={close} variant="form" className="cq-modal">
          <div className="cq cq-cd is-guiding">
            <header className="cq-cd-h">
              <div className="cq-cd-top">
                <span className="cq-gap" />
                <button type="button" className="cq-icon" aria-label={L('ui.cards.close')} onClick={close}><CqIcon name="x" size={20} /></button>
              </div>
              <h2 className="cq-title">{t.title}</h2>
            </header>
            <GuideStage key={t.id} t={t} onBack={close} onDone={close} />
          </div>
        </Modal>
      )}
    </GuideHostContext.Provider>
  )
}
