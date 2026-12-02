import { createRoomSolver, directOnly } from './roomReflection'
import type { RoomCalculationMessage, RoomCalculationRequest } from './roomReflection'

const solve = createRoomSolver()
const send = (message: RoomCalculationMessage) => self.postMessage(message)

self.addEventListener('message', (event: MessageEvent<RoomCalculationRequest>) => {
  const { id, scheme, layout } = event.data
  try {
    const result = solve(scheme, layout, direct => send({ id, result: directOnly(direct, 'pending') }))
    send({ id, result })
  } catch {
    send({ id, failed: true })
  }
})
