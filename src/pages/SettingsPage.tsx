import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Shield, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest } from '../lib/api';
import { formatUsd } from '../lib/utils';
import { useAppStore } from '../store/useAppStore';
import { Button, Input, Modal, Skeleton, Surface } from '../components/ui/primitives';

interface SettingsResponse {
  profile: {
    name: string;
    email: string;
    timezone: string;
    piiRedactionEnabled: boolean;
    onboardingCompleted: boolean;
  };
  aiConfig: {
    provider: string;
    modelFast: string;
    modelSmart: string;
    embeddingModel: string;
    fallbackProvider: string | null;
    langsmithEnabled: boolean;
    langsmithProject: string;
    maxTokensPerRun: number;
    maxCostPerRunUsd: number;
    dailyCostLimitUsd: number;
  };
  usage: {
    allTimeRuns: number;
    allTimeTokens: number;
    allTimeCostUsd: number;
    todayRuns: number;
    todayTokens: number;
    todayCostUsd: number;
  };
}

export function SettingsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const clearAuth = useAppStore((s) => s.clearAuth);

  const { data, isLoading } = useQuery({
    queryKey: ['settings'],
    queryFn: () => apiRequest<SettingsResponse>('/api/settings'),
  });

  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState('UTC');
  const [piiRedaction, setPiiRedaction] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (data?.profile) {
      setName(data.profile.name);
      setTimezone(data.profile.timezone);
      setPiiRedaction(data.profile.piiRedactionEnabled);
    }
  }, [data]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          name,
          timezone,
          piiRedactionEnabled: piiRedaction,
        }),
      });
      await queryClient.invalidateQueries({ queryKey: ['settings'] });
      toast.success('Settings saved');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async () => {
    try {
      const payload = await apiRequest<Record<string, unknown>>('/api/account/export');
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'nexus-mcp-account-export.json';
      a.click();
      URL.revokeObjectURL(url);
      toast.success('Account data exported');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Export failed');
    }
  };

  const handleDeleteAccount = async () => {
    if (deleteConfirm !== 'DELETE') return;
    setDeleting(true);
    try {
      await apiRequest('/api/account', { method: 'DELETE' });
      clearAuth();
      toast.success('Account and all data permanently deleted');
      navigate('/');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeleting(false);
    }
  };

  if (isLoading || !data) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 px-4 py-6 sm:px-6">
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
          Settings &amp; Usage
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Server-managed AI model routing, real computed token spend, privacy preferences, and full
          account data control.
        </p>
      </div>

      {/* Active Server-Side LLM Config (Read-Only — No API Keys in Browser) */}
      <Surface className="p-6">
        <h2 className="font-display text-base font-semibold text-slate-950 dark:text-white">
          Active AI Provider &amp; Model Routing
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          Configured via server environment variables. Provider keys remain strictly on the server.
        </p>
        <dl className="mt-4 grid gap-4 text-xs sm:grid-cols-2 md:grid-cols-3">
          <div>
            <dt className="text-slate-500">Primary Provider</dt>
            <dd className="mt-1 font-mono font-semibold uppercase text-slate-900 dark:text-slate-100">
              {data.aiConfig.provider}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Fast Model (Router / Rewrite / Grader)</dt>
            <dd className="mt-1 font-mono text-slate-900 dark:text-slate-100">
              {data.aiConfig.modelFast}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Smart Model (Planner / Synthesizer / Verifier)</dt>
            <dd className="mt-1 font-mono text-slate-900 dark:text-slate-100">
              {data.aiConfig.modelSmart}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Embedding Model</dt>
            <dd className="mt-1 font-mono text-slate-900 dark:text-slate-100">
              {data.aiConfig.embeddingModel}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Fallback Provider</dt>
            <dd className="mt-1 font-mono text-slate-900 dark:text-slate-100">
              {data.aiConfig.fallbackProvider || 'None configured'}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">LangSmith Export</dt>
            <dd className="mt-1 font-mono text-slate-900 dark:text-slate-100">
              {data.aiConfig.langsmithEnabled
                ? `Active (${data.aiConfig.langsmithProject})`
                : 'In-app Trace Explorer only'}
            </dd>
          </div>
        </dl>
      </Surface>

      {/* Real Usage & Spend vs Budget Guardrails */}
      <Surface className="p-6">
        <h2 className="font-display text-base font-semibold text-slate-950 dark:text-white">
          Usage &amp; Spend Guardrails
        </h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <div>
            <p className="text-xs text-slate-500">Today Spend / Daily Limit</p>
            <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
              {formatUsd(data.usage.todayCostUsd)} / ${data.aiConfig.dailyCostLimitUsd.toFixed(2)}
            </p>
            <p className="text-xs text-slate-500 tabular-nums">
              {data.usage.todayRuns} runs · {data.usage.todayTokens.toLocaleString()} tokens
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">All-Time Total Spend</p>
            <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
              {formatUsd(data.usage.allTimeCostUsd)}
            </p>
            <p className="text-xs text-slate-500 tabular-nums">
              {data.usage.allTimeRuns} runs · {data.usage.allTimeTokens.toLocaleString()} tokens
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Per-Run Guardrails</p>
            <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
              ${data.aiConfig.maxCostPerRunUsd.toFixed(2)} max
            </p>
            <p className="text-xs text-slate-500 tabular-nums">
              {data.aiConfig.maxTokensPerRun.toLocaleString()} max tokens/run
            </p>
          </div>
        </div>
      </Surface>

      {/* Profile & Privacy Preferences */}
      <Surface className="p-6">
        <h2 className="font-display text-base font-semibold text-slate-950 dark:text-white">
          Profile &amp; Trace Privacy
        </h2>
        <form onSubmit={handleSave} className="mt-4 space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="set-name" className="mb-1.5 block text-xs font-medium">
                Display Name
              </label>
              <Input
                id="set-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </div>
            <div>
              <label htmlFor="set-tz" className="mb-1.5 block text-xs font-medium">
                Timezone (used by Query Rewriter &amp; Planner)
              </label>
              <Input
                id="set-tz"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                required
              />
            </div>
          </div>

          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              checked={piiRedaction}
              onChange={(e) => setPiiRedaction(e.target.checked)}
              className="mt-1"
            />
            <span>
              <span className="font-medium text-slate-900 dark:text-slate-100">
                Redact PII in LangSmith traces
              </span>
              <span className="block text-xs text-slate-500">
                Scrubs email addresses, phone numbers, and tokens before exporting trace payloads.
              </span>
            </span>
          </label>

          <Button type="submit" disabled={saving}>
            {saving ? 'Saving...' : 'Save Preferences'}
          </Button>
        </form>
      </Surface>

      {/* Data Portability & Account Deletion */}
      <Surface className="p-6">
        <h2 className="flex items-center gap-2 font-display text-base font-semibold text-slate-950 dark:text-white">
          <Shield className="h-4 w-4 text-blue-500" />
          <span>Data Export &amp; Account Deletion</span>
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          Export all your sessions, traces, memories, and evaluation history as JSON, or permanently
          erase your account and all encrypted tokens.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Button variant="secondary" onClick={handleExport}>
            <Download className="h-4 w-4" />
            <span>Export All Data (JSON)</span>
          </Button>
          <Button variant="destructive" onClick={() => setDeleteOpen(true)}>
            <Trash2 className="h-4 w-4" />
            <span>Delete Account &amp; All Data</span>
          </Button>
        </div>
      </Surface>

      <Modal
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title="Permanently Delete Account"
        description="This immediately erases your user record, sessions, runs, memories, evaluation history, and all encrypted OAuth tokens."
      >
        <div className="space-y-4">
          <div>
            <label htmlFor="confirm-del" className="mb-1.5 block text-xs font-medium">
              Type DELETE to confirm
            </label>
            <Input
              id="confirm-del"
              value={deleteConfirm}
              onChange={(e) => setDeleteConfirm(e.target.value)}
              placeholder="DELETE"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDeleteOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={deleteConfirm !== 'DELETE' || deleting}
              onClick={handleDeleteAccount}
            >
              {deleting ? 'Deleting...' : 'Confirm Permanent Deletion'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
