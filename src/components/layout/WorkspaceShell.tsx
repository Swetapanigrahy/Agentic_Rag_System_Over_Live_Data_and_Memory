import React, { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Command } from 'cmdk';
import {
  Activity,
  BookOpen,
  Brain,
  CheckCircle2,
  Compass,
  GitBranch,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  Plug,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest } from '../../lib/api';
import { cn } from '../../lib/utils';
import { useAppStore } from '../../store/useAppStore';
import { Button, Modal } from '../ui/primitives';

interface ConnectorSummary {
  provider: 'gmail' | 'notion' | 'jira';
  status: string;
  configured: boolean;
}

const NAV_ITEMS = [
  { to: '/app', label: 'Workspace', icon: MessageSquare },
  { to: '/graph', label: 'Agent Graph', icon: GitBranch },
  { to: '/memory', label: 'Memory Center', icon: Brain },
  { to: '/traces', label: 'Trace Explorer', icon: Activity },
  { to: '/connectors', label: 'Connectors', icon: Plug },
  { to: '/evals', label: 'Evaluations', icon: CheckCircle2 },
  { to: '/settings', label: 'Settings', icon: Settings },
  { to: '/about', label: 'Architecture', icon: BookOpen },
];

const ROUTE_TITLES: Record<string, string> = {
  '/app': 'Workspace',
  '/graph': 'Agent Graph',
  '/memory': 'Memory Center',
  '/traces': 'Trace Explorer',
  '/connectors': 'Connectors',
  '/evals': 'Evaluations',
  '/settings': 'Settings',
  '/about': 'Architecture',
  '/onboarding': 'Onboarding',
};

export function WorkspaceShell() {
  const {
    user,
    theme,
    toggleTheme,
    clearAuth,
    commandPaletteOpen,
    setCommandPaletteOpen,
    tourOpen,
    setTourOpen,
  } = useAppStore();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const { data: connectorsData } = useQuery({
    queryKey: ['connectors'],
    queryFn: () => apiRequest<{ connectors: ConnectorSummary[] }>('/api/connectors'),
    enabled: Boolean(user),
    staleTime: 30_000,
  });

  // Global Cmd/Ctrl+K command palette shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen(!useAppStore.getState().commandPaletteOpen);
      }
      if (e.key === 'Escape') {
        setCommandPaletteOpen(false);
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setCommandPaletteOpen]);

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // clear local state regardless
    }
    clearAuth();
    toast.success('Signed out');
    navigate('/login');
  };

  const currentTitle = ROUTE_TITLES[location.pathname] ?? 'Workspace';
  const connectors = connectorsData?.connectors ?? [];

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between">
      <div>
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <Link
            to="/app"
            className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap dark:text-white"
            onClick={() => setMobileMenuOpen(false)}
          >
            NEXUS-MCP
          </Link>
          <button
            type="button"
            className="lg:hidden rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Close navigation menu"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="space-y-1 p-3" aria-label="Primary workspace navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={() => setMobileMenuOpen(false)}
                className={({ isActive }) =>
                  cn(
                    'flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap',
                    isActive
                      ? 'bg-blue-600/10 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100',
                  )
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        {/* Real Live Connector Status Section */}
        <div className="mx-3 mt-4 border-t border-slate-200 pt-4 dark:border-slate-800">
          <div className="flex items-center justify-between px-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Live MCP Sources</span>
            <Link
              to="/connectors"
              className="text-blue-600 hover:underline dark:text-blue-400"
              onClick={() => setMobileMenuOpen(false)}
            >
              Manage
            </Link>
          </div>
          <ul className="mt-2 space-y-1.5 px-2">
            {(['gmail', 'notion', 'jira'] as const).map((provider) => {
              const info = connectors.find((c) => c.provider === provider);
              const isConnected = info?.status === 'connected';
              const needsReconnect = info?.status === 'reconnect_needed';
              return (
                <li
                  key={provider}
                  className="flex items-center justify-between text-xs text-slate-700 dark:text-slate-300"
                >
                  <span className="capitalize">{provider}</span>
                  <span className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
                    <span
                      className={cn(
                        'h-2 w-2 rounded-full',
                        isConnected
                          ? 'bg-emerald-500'
                          : needsReconnect
                            ? 'bg-amber-500'
                            : 'bg-slate-400 dark:bg-slate-600',
                      )}
                      aria-hidden="true"
                    />
                    <span>
                      {isConnected ? 'Connected' : needsReconnect ? 'Reconnect' : 'Off'}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      </div>

      <div className="border-t border-slate-200 p-3 dark:border-slate-800">
        <div className="mb-2 flex items-center justify-between px-2">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
              {user?.name}
            </p>
            <p className="truncate text-xs text-slate-500 dark:text-slate-400">{user?.email}</p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={handleLogout}
            aria-label="Sign out"
            title="Sign out"
          >
            <LogOut className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex items-center justify-between px-2 pt-1 text-xs text-slate-500 dark:text-slate-400">
          <button
            type="button"
            onClick={() => setTourOpen(true)}
            className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-200 cursor-pointer"
          >
            <Compass className="h-3.5 w-3.5" />
            <span>Tour</span>
          </button>
          <Link to="/privacy" className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-200">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>Privacy</span>
          </Link>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900 dark:bg-[#090D16] dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-slate-200 bg-white lg:block dark:border-slate-800 dark:bg-[#0D1320]">
        <div className="sticky top-0 h-screen">{sidebarContent}</div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden bg-slate-950/60"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileMenuOpen(false);
          }}
        >
          <aside className="w-64 bg-white dark:bg-[#0D1320] shadow-xl">{sidebarContent}</aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white/90 px-4 backdrop-blur-sm lg:px-6 dark:border-slate-800 dark:bg-[#090D16]/90">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              className="lg:hidden rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400 truncate">
              <span className="hidden sm:inline">NEXUS-MCP</span>
              <span className="hidden sm:inline" aria-hidden="true">/</span>
              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {currentTitle}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setCommandPaletteOpen(true)}
              className="hidden sm:inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              aria-label="Open command palette"
            >
              <Search className="h-3.5 w-3.5" />
              <span>Jump to...</span>
              <kbd className="font-mono text-[11px] text-slate-400">Ctrl+K</kbd>
            </button>

            <Button
              variant="ghost"
              size="icon"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </Button>
          </div>
        </header>

        <main className="flex-1 min-w-0">
          <Outlet />
        </main>
      </div>

      {/* Cmd/Ctrl+K Command Palette */}
      {commandPaletteOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/70 pt-24 p-4 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) setCommandPaletteOpen(false);
          }}
        >
          <Command className="w-full max-w-lg overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-[#111827]">
            <div className="flex items-center border-b border-slate-200 px-3 dark:border-slate-800">
              <Search className="mr-2 h-4 w-4 text-slate-400" />
              <Command.Input
                autoFocus
                placeholder="Navigate pages, toggle theme, or start an investigation..."
                className="h-12 w-full bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400 dark:text-slate-100"
              />
            </div>
            <Command.List className="max-h-72 overflow-y-auto p-2">
              <Command.Empty className="py-6 text-center text-sm text-slate-500">
                No matching commands.
              </Command.Empty>
              <Command.Group heading="Navigation" className="px-2 py-1 text-xs font-medium text-slate-500">
                {NAV_ITEMS.map((item) => (
                  <Command.Item
                    key={item.to}
                    value={item.label}
                    onSelect={() => {
                      navigate(item.to);
                      setCommandPaletteOpen(false);
                    }}
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-800 aria-selected:bg-blue-600/10 aria-selected:text-blue-700 dark:text-slate-200 dark:aria-selected:bg-blue-500/20 dark:aria-selected:text-blue-300"
                  >
                    <item.icon className="h-4 w-4" />
                    <span>{item.label}</span>
                  </Command.Item>
                ))}
              </Command.Group>
              <Command.Group heading="Actions" className="mt-2 px-2 py-1 text-xs font-medium text-slate-500">
                <Command.Item
                  value="Toggle Light Dark Theme"
                  onSelect={() => {
                    toggleTheme();
                    setCommandPaletteOpen(false);
                  }}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-800 aria-selected:bg-blue-600/10 dark:text-slate-200 dark:aria-selected:bg-blue-500/20"
                >
                  {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                  <span>Switch to {theme === 'dark' ? 'Light' : 'Dark'} Mode</span>
                </Command.Item>
                <Command.Item
                  value="Open Guided Onboarding"
                  onSelect={() => {
                    navigate('/onboarding');
                    setCommandPaletteOpen(false);
                  }}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-800 aria-selected:bg-blue-600/10 dark:text-slate-200 dark:aria-selected:bg-blue-500/20"
                >
                  <Plug className="h-4 w-4" />
                  <span>Open Connector Onboarding</span>
                </Command.Item>
              </Command.Group>
            </Command.List>
          </Command>
        </div>
      )}

      {/* First-Visit Quick Tour Modal */}
      <Modal
        open={tourOpen}
        onClose={() => setTourOpen(false)}
        title="Welcome to NEXUS-MCP"
        description="A 30-second guide to multi-hop live data querying and structured memory."
      >
        <ol className="space-y-3 text-sm text-slate-700 dark:text-slate-300">
          <li>
            <strong className="text-slate-900 dark:text-white">1. Connect live sources:</strong>{' '}
            Authorize read-only Gmail, Notion, and Jira OAuth connectors in Connectors. Tokens are
            encrypted with AES-256-GCM on the server.
          </li>
          <li>
            <strong className="text-slate-900 dark:text-white">2. Ask multi-hop questions:</strong>{' '}
            In Workspace, watch the LangGraph planner split questions into parallel MCP calls, grade
            evidence, stream cited answers [1][2], and inspect every snippet in the Evidence Drawer.
          </li>
          <li>
            <strong className="text-slate-900 dark:text-white">3. Inspect traces &amp; memory:</strong>{' '}
            Durable facts are deduplicated and merged automatically in Memory Center. Every run’s
            latency, tokens, cost, and tool calls are recorded in Trace Explorer.
          </li>
        </ol>
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setTourOpen(false)}>
            Dismiss
          </Button>
          <Button
            onClick={() => {
              setTourOpen(false);
              navigate('/connectors');
            }}
          >
            Go to Connectors
          </Button>
        </div>
      </Modal>
    </div>
  );
}
