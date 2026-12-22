import React, { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { apiRequest } from './lib/api';
import { useAppStore, type AuthUser } from './store/useAppStore';
import { ErrorBoundary, Skeleton } from './components/ui/primitives';
import { WorkspaceShell } from './components/layout/WorkspaceShell';
import { LandingPage } from './pages/LandingPage';
import {
  ForgotPasswordPage,
  LoginPage,
  RegisterPage,
  ResetPasswordPage,
} from './pages/AuthPages';
import { OnboardingPage } from './pages/OnboardingPage';
import { ChatWorkspacePage } from './pages/ChatWorkspacePage';
import { AgentGraphPage } from './pages/AgentGraphPage';
import { MemoryCenterPage } from './pages/MemoryCenterPage';
import { TraceExplorerPage } from './pages/TraceExplorerPage';
import { ConnectorsPage } from './pages/ConnectorsPage';
import { EvalsPage } from './pages/EvalsPage';
import { SettingsPage } from './pages/SettingsPage';
import { AboutPage, NotFoundPage, PrivacyPage } from './pages/AboutPrivacyPages';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, authChecked } = useAppStore();

  if (!authChecked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6 dark:bg-[#090D16]">
        <div className="w-full max-w-md space-y-3">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-24 w-full" />
        </div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  return <>{children}</>;
}

function SessionHydrator({ children }: { children: React.ReactNode }) {
  const { setAuth, setAuthChecked } = useAppStore();

  useEffect(() => {
    let active = true;
    apiRequest<{ authenticated: boolean; user: AuthUser | null; accessToken?: string }>(
      '/api/auth/session',
      { retryAuth: false },
    )
      .then((res) => {
        if (!active) return;
        if (res.authenticated && res.user) {
          setAuth(res.user, res.accessToken ?? null);
        } else {
          setAuthChecked(true);
        }
      })
      .catch(() => {
        if (active) setAuthChecked(true);
      });
    return () => {
      active = false;
    };
  }, [setAuth, setAuthChecked]);

  return <>{children}</>;
}

export default function App() {
  const theme = useAppStore((s) => s.theme);

  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <SessionHydrator>
            <Routes>
              {/* Public Routes */}
              <Route path="/" element={<LandingPage />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
              <Route path="/reset-password" element={<ResetPasswordPage />} />
              <Route path="/privacy" element={<PrivacyPage />} />
              <Route path="/about" element={<AboutPage />} />

              {/* Authenticated Workspace Shell */}
              <Route
                element={
                  <ProtectedRoute>
                    <WorkspaceShell />
                  </ProtectedRoute>
                }
              >
                <Route path="/onboarding" element={<OnboardingPage />} />
                <Route path="/app" element={<ChatWorkspacePage />} />
                <Route path="/graph" element={<AgentGraphPage />} />
                <Route path="/memory" element={<MemoryCenterPage />} />
                <Route path="/traces" element={<TraceExplorerPage />} />
                <Route path="/connectors" element={<ConnectorsPage />} />
                <Route path="/evals" element={<EvalsPage />} />
                <Route path="/settings" element={<SettingsPage />} />
              </Route>

              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </SessionHydrator>
        </BrowserRouter>
        <Toaster position="bottom-right" theme={theme} richColors />
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
