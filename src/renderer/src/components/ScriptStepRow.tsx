// A script's row in a reply's steps (rodar_script, src/shared/script.ts): one line for the whole script,
// what the agent said it does, with its calls and its code folded behind a click.
import { useState, type ReactNode } from 'react'
import { L } from '../../../shared/lang'
import type { StepRowView } from '../../../shared/step-view'
import { Icon } from './ui'

const calls = (n: number): string => L('ui.scriptStepRow.nCalls', { n })

export function ScriptStepRow({ view, renderRow }: { view: StepRowView; renderRow: (row: StepRowView) => ReactNode }): ReactNode {
  const step = view.step
  const [open, setOpen] = useState(false)
  const [code, setCode] = useState(false)
  const [allInput, setAllInput] = useState(false)
  const [whole, setWhole] = useState(false)
  const children = view.children ?? []
  const total = view.calls ?? children.length
  const failed = children.filter((c) => c.status === 'error').length
  const running = view.status === 'running'
  const folded = !!step.input || children.length > 0
  return (
    <li className={`step step--${view.status}${step.error || open ? ' step--why' : ''}`}>
      <span className="step__icon">{running ? <span className="spinner" /> : <Icon name={view.status === 'done' ? 'check' : 'x'} size={12} />}</span>
      {folded ? (
        <button type="button" className={`step__label step__open step__script-label${open ? ' is-open' : ''}`} aria-expanded={open} title={open ? L('ui.scriptStepRow.hideCalls') : L('ui.scriptStepRow.seeCallsAndCode')} onClick={() => setOpen(!open)}>
          {view.label}
        </button>
      ) : (
        <span className="step__label step__script-label">{view.label}</span>
      )}
      {running ? (
        <span className="step__count">
          {total > 0 ? `${calls(total)}…` : L('ui.scriptStepRow.running')}
        </span>
      ) : (
        <>
          {failed > 0 && !step.output && <span className="step__script-failed">{L('ui.scriptStepRow.nFailed', { n: failed })}</span>}
          {(step.output || total > 0) && <span className="step__count" role="status">{step.output ?? calls(total)}</span>}
        </>
      )}
      {step.error && (
        // Why it stopped, in one plain sentence: a few lines, the whole of it on a click.
        <span className={`step__error${whole ? ' is-whole' : ''}`} title={whole ? undefined : L('ui.scriptStepRow.seeAll')} onClick={() => setWhole(!whole)}>
          {step.error}
        </span>
      )}
      {open && (
        <div className="step__script-body">
          {step.input && (
            <>
              <button type="button" className="link step__script-code" aria-expanded={code} onClick={() => setCode(!code)}>
                {code ? L('ui.scriptStepRow.hideCode') : L('ui.scriptStepRow.seeCode')}
              </button>
              {code && (
                <code className={`step__input step__script-input${allInput ? ' is-whole' : ''}`} title={allInput ? undefined : L('ui.scriptStepRow.seeAll')} onClick={() => setAllInput(!allInput)}>
                  <span className="step__clamp">{step.input}</span>
                </code>
              )}
            </>
          )}
          {children.length > 0 ? (
            <ol className="steps__list step__calls">{children.map((c) => renderRow(c))}</ol>
          ) : (
            <p className="muted small">{running ? L('ui.scriptStepRow.noCallsYet') : L('ui.scriptStepRow.noCalls')}</p>
          )}
        </div>
      )}
    </li>
  )
}
