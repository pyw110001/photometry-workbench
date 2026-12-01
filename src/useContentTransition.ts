import { useRef } from 'react'
import type { RefObject } from 'react'
import gsap from 'gsap'
import { useGSAP } from '@gsap/react'

gsap.registerPlugin(useGSAP)

const motionQuery = 'screen and (prefers-reduced-motion: no-preference)'

export function useContentTransition(
  target: RefObject<HTMLElement | null>,
  selection: string,
  kind: 'page' | 'panel' = 'panel',
) {
  const previous = useRef(selection)

  useGSAP(() => {
    if (previous.current === selection) return
    previous.current = selection
    const element = target.current
    if (!element || !window.matchMedia(motionQuery).matches) return

    const page = kind === 'page'
    let played = false
    const media = gsap.matchMedia()
    media.add(motionQuery, () => {
      if (played) return
      played = true
      gsap.fromTo(element, { opacity: page ? 0.72 : 0.77, y: page ? 10 : 5 }, {
        opacity: 1,
        y: 0,
        duration: page ? 0.28 : 0.2,
        ease: 'power2.out',
        overwrite: 'auto',
        clearProps: 'opacity,transform',
      })
    })
    return () => media.revert()
  }, { scope: target, dependencies: [selection, kind], revertOnUpdate: true })
}
