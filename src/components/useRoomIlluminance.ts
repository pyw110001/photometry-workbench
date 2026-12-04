import { useEffect, useRef, useState } from 'react'
import { calculateGrid, scaleGrid } from '../domain/room'
import type { RoomLayout, Scheme } from '../domain/room'
import { directOnly } from '../domain/roomReflection'
import type { RoomCalculationMessage, RoomCalculationRequest, RoomIlluminance } from '../domain/roomReflection'

type Submit = (scheme: Scheme | undefined, layout: RoomLayout | undefined) => void

export function useRoomIlluminance(scheme: Scheme | undefined, layout: RoomLayout | undefined) {
  const [answer, setAnswer] = useState<{ request: RoomCalculationRequest; result: RoomIlluminance }>()
  const submit = useRef<Submit | null>(null)

  useEffect(() => {
    let worker: Worker | undefined
    let inFlight: RoomCalculationRequest | undefined
    let latest: RoomCalculationRequest | undefined
    let timer: number | undefined
    let ready = false
    let serial = 0

    const publish = (request: RoomCalculationRequest, result: RoomIlluminance) => {
      if (request === latest) setAnswer({ request, result })
    }

    const fallback = (request: RoomCalculationRequest) => {
      if (request !== latest) return
      const direct = scaleGrid(calculateGrid(request.scheme, request.layout), request.layout.lightFactor)
      publish(request, directOnly(direct, 'unavailable'))
    }

    const run = () => {
      if (inFlight || !ready || !latest) return
      ready = false
      inFlight = latest
      try {
        if (!worker) {
          const instance = new Worker(new URL('../domain/room.worker.ts', import.meta.url), { type: 'module' })
          instance.onmessage = ({ data }: MessageEvent<RoomCalculationMessage>) => {
            const request = inFlight
            if (worker !== instance || request?.id !== data.id) return
            if ('result' in data) {
              publish(request, data.result)
              if (data.result.reflectionStatus === 'pending') return
            } else fallback(request)
            inFlight = undefined
            run()
          }
          instance.onerror = event => {
            if (worker !== instance) return
            event.preventDefault()
            fail()
          }
          worker = instance
        }
        worker.postMessage(inFlight)
      } catch {
        fail()
      }
    }

    const fail = () => {
      const request = inFlight
      worker?.terminate()
      worker = undefined
      inFlight = undefined
      if (request) fallback(request)
      run()
    }

    submit.current = (nextScheme, nextLayout) => {
      window.clearTimeout(timer)
      ready = false
      latest = nextScheme && nextLayout ? { id: ++serial, scheme: nextScheme, layout: nextLayout } : undefined
      if (latest) {
        // Keep at most one running job and one pending update.
        timer = window.setTimeout(() => {
          ready = true
          run()
        }, 80)
      }
    }

    return () => {
      window.clearTimeout(timer)
      const instance = worker
      worker = undefined
      instance?.terminate()
      submit.current = null
    }
  }, [])

  useEffect(() => { submit.current?.(scheme, layout) }, [scheme, layout])
  return answer?.request.scheme === scheme && answer?.request.layout === layout ? answer?.result ?? null : null
}
