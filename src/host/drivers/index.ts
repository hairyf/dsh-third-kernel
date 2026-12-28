import type { KernelId } from '../../shared/types'
import type { KernelDriver } from './types'
import { agyDriver } from './agy'
import { claudeDriver } from './claude'
import { codexDriver } from './codex'

export { mergeDriverTextBlocks, withSystemPromptBlocks } from './content'
export type { ApprovalPolicy, DriverContentBlock, DriverContextWindowQuery, DriverEvent, DriverImage, DriverMcpConfig, DriverOpenOptions, DriverQuestionAnswer, DriverQuestionItem, DriverQuestionOption, DriverToolKind, DriverTurnRequest, KernelDriver, KernelDriverSession, PermissionMode, PermissionOption } from './types'

export const DRIVERS: Readonly<Record<KernelId, KernelDriver>> = {
  codex: codexDriver,
  claude: claudeDriver,
  agy: agyDriver,
}

export function driverFor(kernelId: KernelId): KernelDriver {
  return DRIVERS[kernelId]
}
