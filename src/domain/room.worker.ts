import { calculateGrid } from './room'
import type { RoomLayout, Scheme } from './room'

type Job = { scheme: Scheme; layout: RoomLayout }

self.addEventListener('message', (event: MessageEvent<Job>) => {
  const { scheme, layout } = event.data
  const result = calculateGrid(scheme, layout)
  self.postMessage(result, { transfer: [result.values.buffer] })
})
