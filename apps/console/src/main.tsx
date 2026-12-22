import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import './index.css'
import WorkspaceEntry from './components/workspace/WorkspaceEntry.tsx'
import AdminUnlock from './components/AdminUnlock.tsx'
import SetupGate from './components/SetupGate.tsx'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <SetupGate>
        <AdminUnlock>
          {({ authRequired }) => (
            <WorkspaceEntry authRequired={authRequired} />
          )}
        </AdminUnlock>
      </SetupGate>
    </QueryClientProvider>
  </StrictMode>,
)
