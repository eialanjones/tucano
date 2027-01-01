// A part of the plan's page that stays closed until asked for.
import { useId, useState, type ReactNode } from 'react'
import { Icon } from '../../ui'

export function Fold({ title, note, children }: { title: string; note?: string; children: ReactNode }): ReactNode {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <section className="fl-pl-fold">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span>
          <b>{title}</b>
          {note && <small>{note}</small>}
        </span>
        <span className={`fl-fold ${open ? 'is-open' : ''}`}><Icon name="chevron" size={15} /></span>
      </button>
      {open && <div id={id}>{children}</div>}
    </section>
  )
}
