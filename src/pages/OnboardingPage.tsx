import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CheckCircle2, Copy, ExternalLink, Shield } from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest } from '../lib/api';
import { Button, Skeleton, Surface } from '../components/ui/primitives';

interface ConnectorItem {
  provider: 'gmail' | 'notion' | 'jira';
  configured: boolean;
  status: string;
  plainLanguageScopes: string[];
  description: string;
  callbackUrl: string;
  accountEmail?: string;
  workspaceName?: string;
}

export function OnboardingPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [connectingProvider, setConnectingProvider] = useState<string | null>(null);
  const popupRef = useRef<Window | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['connectors'],
    queryFn: () => apiRequest<{ connectors: ConnectorItem[] }>('/api/connectors'),
  });

  const { data: suggestionData } = useQuery({
    queryKey: ['onboarding-suggestion', data?.connectors?.filter((c) => c.status === 'connected').length],
    queryFn: () =>
      apiRequest<{ connectedCount: number; suggestion: string | null; message?: string }>(
        '/api/connectors/onboarding/suggestion',
      ),
    enabled: Boolean(data),
  });

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        setConnectingProvider(null);
        toast.success(`Connected ${event.data.provider}`);
        void queryClient.invalidateQueries({ queryKey: ['connectors'] });
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        setConnectingProvider(null);
        toast.error(event.data.error || 'OAuth authorization failed');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [queryClient]);

  const handleConnect = async (provider: 'gmail' | 'notion' | 'jira') => {
    setConnectingProvider(provider);
    try {
      const res = await apiRequest<{ url: string }>(`/api/connectors/${provider}/oauth/start`);
      const popup = window.open(res.url, `oauth_${provider}`, 'width=600,height=700');
      if (!popup) {
        setConnectingProvider(null);
        toast.error('Please allow popups in your browser to authorize OAuth.');
        return;
      }
      popupRef.current = popup;
      const poll = window.setInterval(() => {
        if (popup.closed) {
          window.clearInterval(poll);
          setConnectingProvider(null);
          void queryClient.invalidateQueries({ queryKey: ['connectors'] });
        }
      }, 600);
    } catch (err) {
      setConnectingProvider(null);
      toast.error(err instanceof Error ? err.message : 'Unable to start OAuth flow');
    }
  };

  const handleFinish = async (prefillQuestion?: string) => {
    try {
      await apiRequest('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({ onboardingCompleted: true }),
      });
    } catch {
      // non-blocking
    }
    navigate(
      prefillQuestion ? `/app?q=${encodeURIComponent(prefillQuestion)}` : '/app',
    );
  };

  const connectors = data?.connectors ?? [];

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:py-12">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
            Connect your live workspace
          </h1>
          <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
            Every connector requests strictly read-only scopes and encrypts OAuth tokens with
            AES-256-GCM on the server.
          </p>
        </div>
        <Button variant="secondary" onClick={() => handleFinish()}>
          <span>Continue to Workspace</span>
          <ArrowRight className="h-4 w-4" />
        </Button>
      </div>

      <div className="mt-8 space-y-4">
        {isLoading
          ? [1, 2, 3].map((n) => <Skeleton key={n} className="h-36 w-full" />)
          : connectors.map((c) => {
              const isConnected = c.status === 'connected';
              return (
                <Surface key={c.provider} className="p-6">
                  <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2.5">
                        <h2 className="font-display text-lg font-semibold capitalize text-slate-950 dark:text-white">
                          {c.provider} MCP Connector
                        </h2>
                        <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                          · {isConnected ? 'Connected' : c.configured ? 'Ready to connect' : 'OAuth credentials needed'}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                        {c.description}
                      </p>
                      <ul className="mt-3 space-y-1 text-xs text-slate-600 dark:text-slate-400">
                        {c.plainLanguageScopes.map((line) => (
                          <li key={line} className="flex items-start gap-2">
                            <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-500" />
                            <span>{line}</span>
                          </li>
                        ))}
                      </ul>
                      {!c.configured && (
                        <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-400">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono truncate">Redirect URI: {c.callbackUrl}</span>
                            <button
                              type="button"
                              onClick={() => {
                                void navigator.clipboard.writeText(c.callbackUrl);
                                toast.success('Redirect URI copied');
                              }}
                              className="inline-flex items-center gap-1 text-blue-600 hover:underline dark:text-blue-400 shrink-0 cursor-pointer"
                            >
                              <Copy className="h-3 w-3" />
                              Copy
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="shrink-0">
                      {isConnected ? (
                        <div className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 className="h-4 w-4" />
                          <span>{c.accountEmail || c.workspaceName || 'Authorized'}</span>
                        </div>
                      ) : (
                        <Button
                          onClick={() => handleConnect(c.provider)}
                          disabled={!c.configured || connectingProvider === c.provider}
                        >
                          <span>
                            {connectingProvider === c.provider
                              ? 'Authorizing...'
                              : c.configured
                                ? `Connect ${c.provider}`
                                : 'Add OAuth secrets'}
                          </span>
                          {c.configured && <ExternalLink className="h-3.5 w-3.5" />}
                        </Button>
                      )}
                    </div>
                  </div>
                </Surface>
              );
            })}
      </div>

      {/* First-Question Suggestion Generated From Real Connected Data */}
      <Surface className="mt-8 p-6">
        <h3 className="font-display text-base font-semibold text-slate-950 dark:text-white">
          Suggested First Question
        </h3>
        {suggestionData?.suggestion ? (
          <div className="mt-3 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <p className="text-sm text-slate-700 dark:text-slate-300">
              “{suggestionData.suggestion}”
            </p>
            <Button onClick={() => handleFinish(suggestionData.suggestion!)}>
              Ask in Workspace
            </Button>
          </div>
        ) : (
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            {suggestionData?.message ||
              'Connect at least one source above to generate a live workspace question, or continue directly to Workspace to test long-term memory.'}
          </p>
        )}
      </Surface>
    </div>
  );
}
