import type { DriverContentBlock } from './types'

export function mergeDriverTextBlocks(blocks: readonly DriverContentBlock[]): DriverContentBlock[] {
  const out: DriverContentBlock[] = []
  for (const block of blocks) {
    if (block.type === 'image') {
      out.push(block)
      continue
    }
    if (block.text === '')
      continue
    const previous = out.at(-1)
    if (previous?.type === 'text')
      out[out.length - 1] = { type: 'text', text: `${previous.text}\n\n${block.text}` }
    else
      out.push(block)
  }
  return out
}

export function withSystemPromptBlocks(
  blocks: readonly DriverContentBlock[],
  systemPrompt: string | undefined,
): DriverContentBlock[] {
  if (!systemPrompt)
    return [...blocks]
  const first = blocks[0]
  if (first?.type === 'text')
    return [{ type: 'text', text: `${systemPrompt}\n\n${first.text}` }, ...blocks.slice(1)]
  return [{ type: 'text', text: systemPrompt }, ...blocks]
}
