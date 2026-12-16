import { notFound } from 'next/navigation'
import { loadLocalGuidePayload } from '@/lib/local-guide'
import { CioGuideClient } from './_components/CioGuideClient'

export const dynamic = 'force-dynamic'

export default function LocalCioGuidePage() {
  const payload = loadLocalGuidePayload()
  if (!payload) {
    notFound()
  }

  return <CioGuideClient payload={payload} />
}
