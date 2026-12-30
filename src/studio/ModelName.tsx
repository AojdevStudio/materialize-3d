import { createContext, useContext } from 'react'
import { modelName } from '../../sidecar/src/offered'
import type { ModelChoice, NamedModel } from '../../sidecar/src/protocol'
import { sameModel } from './agents'

export const ComputerModelNames = createContext<readonly NamedModel[]>([])

export function useModelName() {
  const names = useContext(ComputerModelNames)
  return (model: ModelChoice) => names.find((item) => sameModel(item, model))?.name ?? modelName(model)
}
