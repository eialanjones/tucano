import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import type { ReactNode } from 'react'
import { App } from './App'
import { ServerBar } from './components/Servers'
import { start, useStore } from './store'
import { paintOmarchyEarly } from './omarchy'
import '@fontsource-variable/inter/opsz.css'
import '@fontsource-variable/nunito/wght.css' // the first run's headings
import '@fontsource-variable/bricolage-grotesque/opsz.css' // the Loja's cover titles
import './styles.css'
import './skins.css'
import './desktop.css'
import './docs.css'
import './leve.css'
import './epics.css'
import './attention.css'
import './leve-team.css'
import './leve-routines.css'
import './leve-team-home.css'
import './leve-team-org.css'
import './ask-context.css'
import './usage-hold.css'
import './usage-forecast.css'
import './leve-team-people.css'
import './leve-team-shared.css'
import './store.css'
import './cards.css'
import './new-card.css'
import './cards-projects.css'
import './cards-team.css'
import './cards-pace.css'
import './cards-stats.css'
import './completo.css'
import './work.css'
import './panels.css'
import './flow.css'
import './flow-board.css'
import './flow-card.css'
import './flow-rules.css'
import './flow-pace.css'
import './flow-roadmap.css'
import './flow-plan.css'
import './flow-project.css'
import './connectors.css'
import './settings.css'

paintOmarchyEarly()
void start()

// Switching the language draws everything again, in the new one.
function Root(): ReactNode {
  const language = useStore((s) => s.settings.language)
  return (
    <>
      <App key={language} />
      <ServerBar key={`bar-${language}`} />
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>
)
