import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  HeartPulse,
  Play,
  RefreshCw,
  Shield,
  Unplug,
} from 'lucide-react';
import { toast } from 'sonner';
import type { ConnectorProvider } from '../../shared/schemas';
import { apiRequest } from '../lib/api';
import { formatDateTime } from '../lib/utils';
import { Button, Input, Skeleton, Surface } from '../components/ui/primitives';

interface ConnectorData {
  provider: ConnectorProvider;
  configured: boolean;
  status: string;
  scopes: string[];
  plainLanguageScopes: string[];
  description: string;
  callbackUrl: string;
  accountEmail?: string;
  workspaceName?: string;
  siteUrl?: string;
  lastSyncAt?: string;
  lastHealthCheckAt?: string;
  lastError?: string;
}

export function ConnectorsPage() {
  const queryClient = useQueryClient();
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const [testInputs, setTestInputs] = useState<Record<ConnectorProvider, string>>({
    gmail: '',
    notion: '',
    jira: '',
  });
  const [testOutput, setTestOutput] = useState<{
    provider: ConnectorProvider;
    payload: unknown;
  } | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['connectors'],
    queryFn: () => apiRequest<{ connectors: ConnectorData[] }>('/api/connectors'),
  });

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        setBusyProvider(null);
        toast.success(`Authorized ${event.data.provider}`);
        void queryClient.invalidateQueries({ queryKey: ['connectors'] });
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        setBusyProvider(null);
        toast.error(event.data.error || 'Authorization failed');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [queryClient]);

  const handleConnect = async (provider: ConnectorProvider) => {
    setBusyProvider(provider);
    try {
      const res = await apiRequest<{ url: string }>(`/api/connectors/${provider}/oauth/start`);
      const popup = window.open(res.url, `oauth_${provider}`, 'width=600,height=700');
      if (!popup) {
        setBusyProvider(null);
        toast.error('Popups are blocked. Allow popups to authorize OAuth.');
        return;
      }
      const timer = window.setInterval(() => {
        if (popup.closed) {
          window.clearInterval(timer);
          setBusyProvider(null);
          void queryClient.invalidateQueries({ queryKey: ['connectors'] });
        }
      }, 600);
    } catch (err) {
      setBusyProvider(null);
      toast.error(err instanceof Error ? err.message : 'Unable to start OAuth');
    }
  };

  const handleDisconnect = async (provider: ConnectorProvider) => {
    setBusyProvider(provider);
    try {
      await apiRequest(`/api/connectors/${provider}/disconnect`, { method: 'POST' });
      await queryClient.invalidateQueries({ queryKey: ['connectors'] });
      toast.success(`Disconnected ${provider} and deleted encrypted tokens`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Disconnect failed');
    } finally {
      setBusyProvider(null);
    }
  };

  const handleHealthCheck = async (provider: ConnectorProvider) => {
    try {
      const res = await apiRequest<{
        mcp: { mode: string; healthy: boolean; tools: string[] };
        connectionStatus: string;
      }>(`/api/connectors/${provider}/health`);
      await queryClient.invalidateQueries({ queryKey: ['connectors'] });
      toast.success(
        `${provider.toUpperCase()} MCP healthy (${res.mcp.mode}, ${res.mcp.tools.length} read-only tools)`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Health check failed');
    }
  };

  const handleSync = async (provider: ConnectorProvider) => {
    setBusyProvider(provider);
    try {
      const res = await apiRequest<{
        queued: boolean;
        immediateResult?: { indexed: number; skippedFresh: number };
      }>(`/api/connectors/${provider}/sync`, { method: 'POST' });
      await queryClient.invalidateQueries({ queryKey: ['connectors'] });
      toast.success(
        res.queued
          ? `Queued incremental ${provider} sync on BullMQ`
          : `Synced ${provider}: ${res.immediateResult?.indexed ?? 0} updated, ${res.immediateResult?.skippedFresh ?? 0} fresh`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Sync failed');
    } finally {
      setBusyProvider(null);
    }
  };

  const handleTestQuery = async (provider: ConnectorProvider) => {
    setBusyProvider(provider);
    try {
      const res = await apiRequest<Record<string, unknown>>(
        `/api/connectors/${provider}/test-query`,
        {
          method: 'POST',
          body: JSON.stringify({ query: testInputs[provider] }),
        },
      );
      setTestOutput({ provider, payload: res });
      toast.success(`Live ${provider} MCP query succeeded`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Test query failed');
    } finally {
      setBusyProvider(null);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
          Live MCP Connectors
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Connect real Gmail, Notion, and Jira accounts with strictly read-only scopes. Disconnecting
          revokes the token and permanently erases encrypted credentials.
        </p>
      </div>

      <div className="mt-6 space-y-5">
        {isLoading
          ? [1, 2, 3].map((n) => <Skeleton key={n} className="h-44 w-full" />)
          : (data?.connectors ?? []).map((c) => {
              const connected = c.status === 'connected';
              return (
                <Surface key={c.provider} className="p-6">
                  <div className="flex flex-col justify-between gap-4 md:flex-row md:items-start">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <h2 className="font-display text-lg font-semibold capitalize text-slate-950 dark:text-white">
                          {c.provider}
                        </h2>
                        <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                          ·{' '}
                          {connected
                            ? `Connected (${c.accountEmail || c.workspaceName || 'Authorized'})`
                            : c.status === 'reconnect_needed'
                              ? 'Reconnect needed'
                              : c.configured
                                ? 'Disconnected'
                                : 'Server OAuth credentials not configured'}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                        {c.description}
                      </p>

                      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                        <span>Scopes: {c.scopes.join(', ')}</span>
                        <span>Last sync: {formatDateTime(c.lastSyncAt)}</span>
                        <span>Last health check: {formatDateTime(c.lastHealthCheckAt)}</span>
                      </div>

                      <div className="mt-3 flex items-center gap-2 text-xs text-slate-500">
                        <Shield className="h-3.5 w-3.5 text-blue-500 shrink-0" />
                        <span className="font-mono truncate">Callback: {c.callbackUrl}</span>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(c.callbackUrl);
                            toast.success('Callback URL copied');
                          }}
                          className="inline-flex items-center gap-1 text-blue-600 hover:underline dark:text-blue-400 shrink-0 cursor-pointer"
                        >
                          <Copy className="h-3 w-3" />
                          Copy
                        </button>
                      </div>

                      {c.lastError && (
                        <p className="mt-2 text-xs text-red-600 dark:text-red-400">{c.lastError}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleHealthCheck(c.provider)}
                      >
                        <HeartPulse className="h-3.5 w-3.5" />
                        <span>Health</span>
                      </Button>

                      {connected ? (
                        <>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={busyProvider === c.provider}
                            onClick={() => handleSync(c.provider)}
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            <span>Sync</span>
                          </Button>
                          <Button
                            variant="destructive"
                            size="sm"
                            disabled={busyProvider === c.provider}
                            onClick={() => handleDisconnect(c.provider)}
                          >
                            <Unplug className="h-3.5 w-3.5" />
                            <span>Disconnect</span>
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          disabled={!c.configured || busyProvider === c.provider}
                          onClick={() => handleConnect(c.provider)}
                        >
                          <span>
                            {busyProvider === c.provider
                              ? 'Authorizing...'
                              : c.status === 'reconnect_needed'
                                ? 'Reconnect'
                                : 'Connect'}
                          </span>
                          <ExternalLink className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* Live Read-Only Test Query Bar */}
                  <div className="mt-5 flex flex-col gap-2 border-t border-slate-100 pt-4 sm:flex-row dark:border-slate-800">
                    <Input
                      aria-label={`Test query for ${c.provider}`}
                      placeholder={
                        c.provider === 'gmail'
                          ? 'Test Gmail search query (e.g. Project X)...'
                          : c.provider === 'notion'
                            ? 'Test Notion page search...'
                            : 'Test Jira search keyword...'
                      }
                      value={testInputs[c.provider]}
                      onChange={(e) =>
                        setTestInputs((prev) => ({ ...prev, [c.provider]: e.target.value }))
                      }
                    />
                    <Button
                      variant="secondary"
                      disabled={!connected || busyProvider === c.provider}
                      onClick={() => handleTestQuery(c.provider)}
                    >
                      <Play className="h-3.5 w-3.5" />
                      <span>Run Test Query</span>
                    </Button>
                  </div>
                </Surface>
              );
            })}
      </div>

      {testOutput && (
        <Surface className="mt-6 p-5">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-2 font-display text-sm font-semibold capitalize text-slate-950 dark:text-white">
              <CheckCircle2 className="h-4 w-4 text-emerald-500" />
              <span>Live {testOutput.provider} MCP Response</span>
            </h3>
            <button
              type="button"
              onClick={() => setTestOutput(null)}
              className="text-xs text-slate-500 hover:underline cursor-pointer"
            >
              Close
            </button>
          </div>
          <pre className="mt-3 max-h-80 overflow-auto rounded-lg bg-slate-100 p-3 font-mono text-xs text-slate-800 dark:bg-slate-950 dark:text-slate-200">
            {JSON.stringify(testOutput.payload, null, 2)}
          </pre>
        </Surface>
      )}
    </div>
  );
}
