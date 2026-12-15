import { ICON_SYMBOLS, iconSymbolId } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/artwork.ts'
import { createRoot } from 'react-dom/client'
import { HeroKernelPicker } from '../../src/client/components/hero-kernel-picker'
import { KernelSettings } from '../../src/client/components/kernel-settings'
import { KernelClientStore } from '../../src/client/store/kernel-store'
import '../../src/main.css'

// The host normally supplies this sprite for the modal's close button.
const closeId = iconSymbolId('close-outline', 'regular')
const closeIcon = new DOMParser().parseFromString(ICON_SYMBOLS[closeId], 'image/svg+xml').documentElement
closeIcon.id = closeId
document.querySelector('defs')!.append(closeIcon)

const store = new KernelClientStore()
store.setLocale('zh-CN')
const picker = new URLSearchParams(location.search).has('picker')
if (picker)
  await store.load()

createRoot(document.getElementById('root')!).render(picker
  ? <div className="tk-picker-example"><HeroKernelPicker store={store} sessionId="example" /></div>
  : <KernelSettings store={store} view="page" />)
