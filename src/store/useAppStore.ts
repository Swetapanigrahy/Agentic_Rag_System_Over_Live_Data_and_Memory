import { create } from 'zustand';
import type { AgentNodeName } from '../../shared/schemas';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  timezone: string;
  piiRedactionEnabled: boolean;
  onboardingCompleted: boolean;
  createdAt?: string;
}

export interface LiveNodeState {
  status: 'idle' | 'running' | 'completed' | 'error';
  durationMs?: number;
  tokens?: number;
  summary?: string;
}

interface AppStore {
  theme: 'dark' | 'light';
  toggleTheme: () => void;
  setTheme: (theme: 'dark' | 'light') => void;

  user: AuthUser | null;
  accessToken: string | null;
  authChecked: boolean;
  setAuth: (user: AuthUser | null, accessToken?: string | null) => void;
  setAuthChecked: (checked: boolean) => void;
  clearAuth: () => void;

  commandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;

  tourOpen: boolean;
  setTourOpen: (open: boolean) => void;

  // Live agent graph execution telemetry shared between Chat Workspace and /graph
  activeRunId: string | null;
  liveNodes: Record<AgentNodeName, LiveNodeState>;
  resetLiveNodes: (runId?: string | null) => void;
  updateLiveNode: (node: AgentNodeName, patch: Partial<LiveNodeState>) => void;
}

const DEFAULT_LIVE_NODES: Record<AgentNodeName, LiveNodeState> = {
  router: { status: 'idle' },
  memoryRetrieve: { status: 'idle' },
  queryRewrite: { status: 'idle' },
  planner: { status: 'idle' },
  toolExecutor: { status: 'idle' },
  evidenceGrader: { status: 'idle' },
  synthesizer: { status: 'idle' },
  citationVerifier: { status: 'idle' },
  memoryWrite: { status: 'idle' },
};

function getInitialTheme(): 'dark' | 'light' {
  if (typeof window === 'undefined') return 'dark';
  const stored = window.localStorage.getItem('nexus_theme');
  return stored === 'light' ? 'light' : 'dark';
}

function applyThemeToDom(theme: 'dark' | 'light') {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (theme === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
  window.localStorage.setItem('nexus_theme', theme);
}

const initialTheme = getInitialTheme();
applyThemeToDom(initialTheme);

export const useAppStore = create<AppStore>((set, get) => ({
  theme: initialTheme,
  toggleTheme: () => {
    const next = get().theme === 'dark' ? 'light' : 'dark';
    applyThemeToDom(next);
    set({ theme: next });
  },
  setTheme: (theme) => {
    applyThemeToDom(theme);
    set({ theme });
  },

  user: null,
  accessToken: null,
  authChecked: false,
  setAuth: (user, accessToken) =>
    set((state) => ({
      user,
      accessToken: accessToken !== undefined ? accessToken : state.accessToken,
      authChecked: true,
    })),
  setAuthChecked: (checked) => set({ authChecked: checked }),
  clearAuth: () => set({ user: null, accessToken: null, authChecked: true }),

  commandPaletteOpen: false,
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),

  tourOpen: false,
  setTourOpen: (open) => set({ tourOpen: open }),

  activeRunId: null,
  liveNodes: { ...DEFAULT_LIVE_NODES },
  resetLiveNodes: (runId = null) =>
    set({
      activeRunId: runId,
      liveNodes: { ...DEFAULT_LIVE_NODES },
    }),
  updateLiveNode: (node, patch) =>
    set((state) => ({
      liveNodes: {
        ...state.liveNodes,
        [node]: { ...state.liveNodes[node], ...patch },
      },
    })),
}));
