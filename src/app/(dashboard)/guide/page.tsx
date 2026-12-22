import { notFound } from 'next/navigation'
import { loadGuidePayload } from '@/lib/local-guide'
import { CioGuideClient } from './_components/CioGuideClient'

export const dynamic = 'force-dynamic'

export default async function LocalCioGuidePage() {
  const payload = await loadGuidePayload()
  if (!payload) {
    notFound()
  }

  return <CioGuideClient payload={payload} />
}
