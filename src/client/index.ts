import type { Context } from '@deepseek-ai/cordis'
import type { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { PLUGIN_ID } from '../shared/constants'
import { HeroKernelPicker } from './components/hero-kernel-picker'
import { KernelSettings } from './components/kernel-settings'
import { HeaderSessionKernelBadge, SidebarSessionKernelBadge } from './components/session-kernel-badge'
import { KernelClientStore } from './store/kernel-store'

export const name = PLUGIN_ID
export const inject = ['slots']

const HERO_OPTIONS_SLOT = 'conversation.hero.options'
const SIDEBAR_ROW_LEADING_SLOT = 'sidebar.session.row.leading'
const SESSION_HEADER_ACTIONS_SLOT = 'conversation.session.header.actions'

interface SlotLike {
  inject?: (slotName: string, factory: () => () => void) => () => void
  spec?: (slotName: string) => { kind?: string, scope?: string } | undefined
  register?: (options: Record<string, unknown>, component: unknown) => () => void
}

function registerSlot(
  slots: SlotLike,
  slotName: string,
  expectedScope: 'root' | 'session',
  options: Record<string, unknown>,
  component: unknown,
): () => void {
  if (typeof slots.inject !== 'function' || typeof slots.register !== 'function')
    return () => {}
  return slots.inject(slotName, () => {
    const spec = slots.spec?.(slotName)
    const keyed = slotName === 'plugins.bundle.config'
    if (spec && (spec.kind !== (keyed ? 'keyed' : 'list') || spec.scope !== expectedScope))
      return () => {}
    return slots.register!({
      name: slotName,
      ...(keyed ? { key: PLUGIN_ID } : { id: `${PLUGIN_ID}:${slotName}` }),
      registrant: PLUGIN_ID,
      ...options,
    }, component)
  })
}

export function apply(ctx: Context): void {
  ctx.effect(() => {
    const store = new KernelClientStore()
    const localeService = ctx.get('locale') as { getLocale?: () => { active?: string } } | undefined
    const initialLocale = localeService?.getLocale?.()?.active
    if (initialLocale)
      store.setLocale(initialLocale)

    const disposeLocale = typeof ctx.on === 'function'
      ? (ctx as unknown as { on: (event: string, listener: (snapshot: { active?: string }) => void) => () => void })
          .on('locale/change', (snapshot) => {
            if (snapshot?.active)
              store.setLocale(snapshot.active)
          })
      : () => {}

    const slots = (ctx as unknown as { slots: SlotRegistry }).slots as unknown as SlotLike

    const disposers: Array<() => void> = [
      disposeLocale,
      registerSlot(
        slots,
        HERO_OPTIONS_SLOT,
        'session',
        { order: 10, inject: () => ({ store }) },
        HeroKernelPicker,
      ),
      registerSlot(
        slots,
        SIDEBAR_ROW_LEADING_SLOT,
        'root',
        { order: -10 },
        SidebarSessionKernelBadge,
      ),
      registerSlot(
        slots,
        SESSION_HEADER_ACTIONS_SLOT,
        'session',
        { order: 10, inject: () => ({ store }) },
        HeaderSessionKernelBadge,
      ),
      registerSlot(slots, 'plugins.bundle.config', 'root', { inject: () => ({ store }) }, KernelSettings),
    ]

    // Initial background detection once client mounts.
    void store.load(false)

    return () => {
      for (const dispose of disposers) {
        try {
          dispose()
        }
        catch {}
      }
      store.dispose()
    }
  }, `${PLUGIN_ID}: client UI`)
}
