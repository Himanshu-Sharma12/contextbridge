import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from './features/auth/AuthContext';
import { LoginPage } from './features/auth/LoginPage';
import { RegisterPage } from './features/auth/RegisterPage';
import { GuestOnly, RequireAuth } from './features/auth/RouteGuards';
import { ContextStudioPage } from './features/context-studio/ContextStudioPage';
import { DashboardLayout } from './features/dashboard/DashboardLayout';
import { OverviewPage } from './features/dashboard/OverviewPage';
import { PreferencesPage } from './features/dashboard/PreferencesPage';
import { DocumentsPage } from './features/documents/DocumentsPage';
import { AiHandoffPage } from './features/handoff/AiHandoffPage';
import { MemoryCenterPage } from './features/memories/MemoryCenterPage';
import { OutcomesPage } from './features/outcomes/OutcomesPage';
import { AiUsagePage } from './features/usage/AiUsagePage';
import { PersonalIntelligencePage } from './features/personal/PersonalIntelligencePage';
import { ProjectsDnaPage } from './features/projects/ProjectsDnaPage';
import { SkillsPage } from './features/skills/SkillsPage';
import { WorkflowPage } from './features/workflow/WorkflowPage';
import { WorkingStatePage } from './features/working-state/WorkingStatePage';

// Exported so tests can clear cached server state between runs.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
});

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <Routes>
            <Route element={<GuestOnly />}>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />
            </Route>

            <Route element={<RequireAuth />}>
              <Route element={<DashboardLayout />}>
                <Route path="/" element={<OverviewPage />} />
                <Route path="/personal" element={<PersonalIntelligencePage />} />
                <Route path="/projects" element={<ProjectsDnaPage />} />
                <Route path="/memories" element={<MemoryCenterPage />} />
                <Route path="/documents" element={<DocumentsPage />} />
                <Route path="/context-studio" element={<ContextStudioPage />} />
                <Route path="/skills" element={<SkillsPage />} />
                <Route path="/working-state" element={<WorkingStatePage />} />
                <Route path="/workflow" element={<WorkflowPage />} />
                <Route path="/ai-usage" element={<AiUsagePage />} />
                <Route path="/handoff" element={<AiHandoffPage />} />
                <Route path="/outcomes" element={<OutcomesPage />} />
                <Route path="/settings" element={<PreferencesPage />} />
                <Route path="/preferences" element={<PreferencesPage />} />
              </Route>
            </Route>

            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
