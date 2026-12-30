// The board's few movements. Each says no with reduced motion: the CSS rule for that doesn't reach these.
export const calm = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'

// Whatever `change` moves out of its place slides to the new one.
export function slide(all: HTMLElement[], change: () => void): void {
  if (calm()) return change()
  const was = all.map((n) => n.getBoundingClientRect())
  change()
  all.forEach((n, i) => {
    const r = n.getBoundingClientRect()
    const [dx, dy] = [was[i]!.left - r.left, was[i]!.top - r.top]
    if ((dx || dy) && r.bottom > 0 && r.top < innerHeight) n.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 180, easing: EASE })
  })
}

// The carried copy goes to where the card is now and gives way to it.
export function fly(ghost: HTMLElement, to: HTMLElement | null, then?: () => void): void {
  const end = (): void => {
    ghost.remove()
    if (to) to.style.opacity = ''
    then?.()
  }
  const r = to?.getBoundingClientRect()
  if (!to || !r?.width || calm()) return end()
  to.style.opacity = '0' // not visibility: the card keeps the focus
  ghost.classList.add('is-landing')
  const flight = ghost.animate([{ transform: getComputedStyle(ghost).transform }, { transform: `translate(${r.left}px, ${r.top}px)` }], { duration: 240, easing: EASE, fill: 'forwards' })
  flight.finished.then(end, end)
}

// A short check over a card that got to the end.
export function stamp(tile: HTMLElement): void {
  if (calm()) return
  const mark = document.createElement('span')
  mark.className = 'fl-stamp'
  mark.setAttribute('aria-hidden', 'true')
  mark.innerHTML = '<svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>'
  tile.append(mark)
  setTimeout(() => mark.remove(), 900)
}

// A card that came from somewhere else, by anyone's hand: it fades in where it is now, so the eye finds it.
export function arrive(tile: HTMLElement): void {
  if (!calm()) tile.animate([{ opacity: 0.2, outline: '3px solid color-mix(in srgb, var(--c) 50%, transparent)' }, { opacity: 1, offset: 0.35 }, { opacity: 1, outline: '3px solid transparent' }], { duration: 800, easing: 'ease-out' })
}
export const smooth = (): ScrollBehavior => (calm() ? 'auto' : 'smooth')
