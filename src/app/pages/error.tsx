'use client'

import Button from '@/components/ui/PrimaryButton'

/** No error/cause contents: page failures may originate from protected data or authentication. */
export default function PortalPageError({ reset }: { reset: () => void }) {
  return <section className="p-6" role="alert">
    <h1 className="text-xl font-semibold">This page is temporarily unavailable</h1>
    <p className="mt-2 mb-4">We could not verify or load this page. Please retry. If the issue continues, contact your administrator.</p>
    <Button type="button" onClick={reset}>Retry</Button>
  </section>
}
