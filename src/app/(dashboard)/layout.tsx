import { Navbar } from '@/components/layout/navbar'
import { RealtimeProvider } from '@/components/providers/realtime-provider'
import { AgentProvider } from '@/contexts/AgentContext'
import { AgentWingDrawer } from '@/components/agent/AgentWingDrawer'
import { isGuideAvailable } from '@/lib/local-guide'

export const dynamic = 'force-dynamic'

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const showLocalGuide = await isGuideAvailable()

  return (
    <RealtimeProvider>
      <AgentProvider>
        <div className="min-h-screen flex bg-slate-950 text-slate-100">
          <div className="flex-1 min-w-0 flex flex-col">
            <Navbar showLocalGuide={showLocalGuide} />
            <main className="flex-1 w-full px-4 sm:px-6 lg:px-8 py-6">
              {children}
            </main>
            <footer className="py-4 border-t border-slate-900 text-center text-xs text-slate-500">
              developed by H.M. Choi • Next.js & Supabase Portfolio Engine
            </footer>
          </div>
          <AgentWingDrawer />
        </div>
      </AgentProvider>
    </RealtimeProvider>
  )
}
