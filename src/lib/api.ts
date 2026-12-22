import type { SSEEvent } from '../../shared/schemas';
import { useAppStore } from '../store/useAppStore';

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function tryRefreshSession(): Promise<string | null> {
  try {
    const res = await fetch('/api/auth/refresh', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'NEXUS-MCP',
      },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      accessToken?: string;
      user?: {
        id: string;
        name: string;
        email: string;
        timezone: string;
        piiRedactionEnabled: boolean;
        onboardingCompleted: boolean;
      };
    };
    if (data.user) {
      useAppStore.getState().setAuth(data.user, data.accessToken ?? null);
    }
    return data.accessToken ?? null;
  } catch {
    return null;
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { retryAuth?: boolean } = {},
): Promise<T> {
  const { retryAuth = true, headers, ...rest } = options;
  const token = useAppStore.getState().accessToken;

  const finalHeaders: Record<string, string> = {
    'X-Requested-With': 'NEXUS-MCP',
    ...(rest.body ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(headers as Record<string, string> | undefined),
  };

  const res = await fetch(path, {
    ...rest,
    credentials: 'include',
    headers: finalHeaders,
  });

  if (res.status === 401 && retryAuth && !path.includes('/api/auth/login') && !path.includes('/api/auth/refresh')) {
    const refreshedToken = await tryRefreshSession();
    if (refreshedToken) {
      return apiRequest<T>(path, { ...options, retryAuth: false });
    }
  }

  const contentType = res.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();

  if (!res.ok) {
    const msg =
      typeof data === 'object' && data !== null && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Request failed (${res.status})`;
    throw new ApiError(msg, res.status);
  }

  return data as T;
}

export async function streamChatSSE(params: {
  sessionId?: string;
  question: string;
  timezone?: string;
  signal: AbortSignal;
  onEvent: (event: SSEEvent) => void;
}): Promise<void> {
  const token = useAppStore.getState().accessToken;
  const res = await fetch('/api/chat/stream', {
    method: 'POST',
    credentials: 'include',
    signal: params.signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      'X-Requested-With': 'NEXUS-MCP',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      sessionId: params.sessionId,
      question: params.question,
      timezone: params.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
  });

  if (!res.ok || !res.body) {
    let errMessage = `Chat stream failed (${res.status})`;
    try {
      const json = (await res.json()) as { error?: string };
      if (json.error) errMessage = json.error;
    } catch {
      // ignore
    }
    throw new ApiError(errMessage, res.status);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';

    for (const block of blocks) {
      const lines = block.split('\n');
      let dataLine = '';
      for (const line of lines) {
        if (line.startsWith('data: ')) {
          dataLine += line.slice(6);
        }
      }
      if (!dataLine.trim()) continue;
      try {
        const parsed = JSON.parse(dataLine) as SSEEvent;
        params.onEvent(parsed);
      } catch {
        // ignore malformed partial frame
      }
    }
  }
}
