'use client'

import { Lock } from 'lucide-react'
import { isCareOperationsClientTab } from '@/lib/constants/feature-keys'

/** Feature navigation only; the page and server actions enforce the same entitlement independently. */
export default function ClientDetailTabs({ tabs, activeTab, canUseCareOperations, onNavigate, onLocked }: {
  tabs: readonly { id: string; label: string }[]
  activeTab: string
  canUseCareOperations: boolean
  onNavigate: (id: string) => void | Promise<void>
  onLocked: () => void
}) {
  return <nav className="flex -mb-px" aria-label="Client sections">
    {tabs.map(tab => {
      const locked = isCareOperationsClientTab(tab.id) && !canUseCareOperations
      return <button key={tab.id} type="button" aria-label={tab.label + (locked ? ' (locked)' : '')}
        aria-current={activeTab === tab.id ? 'page' : undefined}
        onClick={() => { if (locked) onLocked(); else void onNavigate(tab.id) }}
        className={`px-6 py-3 text-sm font-medium border-b-2 transition-colors flex items-center gap-1.5 ${locked
          ? 'border-transparent text-gray-400 cursor-not-allowed' : activeTab === tab.id
            ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'}`}>
        {tab.label}{locked && <Lock className="w-3 h-3 shrink-0" aria-hidden="true" />}
      </button>
    })}
  </nav>
}
