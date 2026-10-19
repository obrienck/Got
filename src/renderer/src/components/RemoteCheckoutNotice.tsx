// src/renderer/src/components/RemoteCheckoutNotice.tsx
// Inline result of checking out a remote branch, styled for both skins.

import { X } from 'lucide-react'
import { cn } from '../lib/cn'
import type { RemoteCheckout } from '../hooks/useRemoteCheckout'

interface RemoteCheckoutNoticeProps {
  remoteCheckout: RemoteCheckout
  synth: boolean
}

export default function RemoteCheckoutNotice({
  remoteCheckout,
  synth
}: RemoteCheckoutNoticeProps): React.JSX.Element | null {
  const { notice, dismissNotice, checkoutLocalMutation } = remoteCheckout
  if (!notice) return null

  const toneClass = synth
    ? notice.tone === 'error'
      ? 'border-[#ff007f]/60 bg-[#ff007f]/10 text-[#ffb1c4]'
      : notice.tone === 'warning'
        ? 'border-[#fde400]/50 bg-[#fde400]/10 text-[#fde400]'
        : 'border-[#00f0ff]/40 bg-[#00f0ff]/10 text-[#00f0ff]'
    : notice.tone === 'error'
      ? 'border-red-500/30 bg-red-500/10 text-red-300'
      : notice.tone === 'warning'
        ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
        : 'border-indigo-500/30 bg-indigo-500/10 text-indigo-200'

  return (
    <div
      role={notice.tone === 'error' ? 'alert' : 'status'}
      className={cn('mx-1 my-2 rounded border px-2 py-1.5 text-xs', toneClass)}
    >
      <div className="flex items-start gap-2">
        <span className="flex-1 break-words">{notice.message}</span>
        <button
          onClick={dismissNotice}
          className="shrink-0 opacity-60 hover:opacity-100"
          title="Dismiss"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
      {notice.localBranch && (
        <button
          onClick={() => checkoutLocalMutation.mutate(notice.localBranch as string)}
          disabled={checkoutLocalMutation.isPending}
          className="mt-1 underline underline-offset-2 hover:opacity-80 disabled:opacity-50"
        >
          Check out local &apos;{notice.localBranch}&apos; instead
        </button>
      )}
    </div>
  )
}
