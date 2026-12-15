import { FishLogo } from '@deepseek-ai/dsh-client-ui-primitives/src/client/FishLogo.tsx'
import { ICON_SYMBOLS, iconSymbolId } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/artwork.ts'
import { IconBranchOutlineRegular, IconChevronDownOutlineRegular, IconFolderOpenOutlineRegular, IconPlusOutlineRegular, IconSendOutlineRegular, IconShieldOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import { createRoot } from 'react-dom/client'
import { HeroKernelPicker } from '../../src/client/components/hero-kernel-picker'
import { KernelSettings } from '../../src/client/components/kernel-settings'
import { KernelClientStore } from '../../src/client/store/kernel-store'
import '../../src/main.css'

// Supply the theme sprite for the screenshot-only composer and the login dialog.
for (const glyph of ['close-outline', 'folder-open-outline', 'chevron-down-outline', 'branch-outline', 'plus-outline', 'shield-outline', 'send-outline'] as const) {
  const id = iconSymbolId(glyph, 'regular')
  const icon = new DOMParser().parseFromString(ICON_SYMBOLS[id], 'image/svg+xml').documentElement
  icon.id = id
  document.querySelector('defs')!.append(icon)
}

const store = new KernelClientStore()
store.setLocale('zh-CN')
const picker = new URLSearchParams(location.search).has('picker')
if (picker)
  await store.load()

const newSession = (
  <div className="tk-picker-example">
    <div className="flex items-center justify-center gap-2.5 text-[26px] leading-8 font-medium">
      <FishLogo size={34} />
      探索未至之境
      <span className="mt-0.5 self-start rounded-full bg-blue-50 px-2 text-xs leading-5 text-blue-800">预览版</span>
    </div>
    <div className="mt-7 mb-2 flex items-center gap-4 text-[13px]">
      <span className="inline-flex items-center gap-1.5">
        <IconFolderOpenOutlineRegular />
        dsh-third-kernel
        <IconChevronDownOutlineRegular />
      </span>
      <span className="ml-auto inline-flex items-center gap-1.5">
        <IconBranchOutlineRegular />
        main
      </span>
      <HeroKernelPicker store={store} sessionId="example" />
    </div>
    <div className="tk-composer-example">
      <textarea readOnly placeholder="描述你想要构建的内容，/ 调用指令，@ 文件或对话" className="w-full resize-none p-1.5 text-sm placeholder:text-gray-400" />
      <div className="flex items-center gap-3 text-[13px]">
        <span className="flex size-8 items-center justify-center rounded-full bg-gray-100"><IconPlusOutlineRegular /></span>
        <span className="inline-flex items-center gap-1">
          <IconShieldOutlineRegular />
          完全权限
          <IconChevronDownOutlineRegular />
        </span>
        <span className="ml-auto inline-flex items-center gap-1">
          DeepSeek Flash
          <IconChevronDownOutlineRegular />
        </span>
        <span className="flex size-8 items-center justify-center rounded-full bg-blue-300 text-white"><IconSendOutlineRegular /></span>
      </div>
    </div>
  </div>
)

createRoot(document.getElementById('root')!).render(picker ? newSession : <KernelSettings store={store} view="page" />)
