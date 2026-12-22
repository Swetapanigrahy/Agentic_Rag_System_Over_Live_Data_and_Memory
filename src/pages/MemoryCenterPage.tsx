import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Brain, Edit3, History, Pin, Search, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { MemoryType } from '../../shared/schemas';
import { apiRequest } from '../lib/api';
import { cn, formatDateTime } from '../lib/utils';
import { Button, EmptyState, Input, Modal, Skeleton, Surface, Textarea } from '../components/ui/primitives';

interface MemoryRecord {
  id: string;
  type: MemoryType;
  content: string;
  entities: string[];
  importance: number;
  pinned: boolean;
  decay: number;
  history: Array<{ previousContent: string; replacedAt: string; reason: string }>;
  sourceSessionId?: string;
  createdAt: string;
  lastUsedAt: string;
}

interface SessionOption {
  id: string;
  title: string;
}

interface MemoryDiffChange {
  id: string;
  type: MemoryType;
  content: string;
  changeType: 'created' | 'merged';
  previousContent?: string;
  importance: number;
  updatedAt: string;
}

export function MemoryCenterPage() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<'all' | MemoryType>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Array<MemoryRecord & { score?: number }> | null>(null);
  const [searching, setSearching] = useState(false);

  const [editing, setEditing] = useState<MemoryRecord | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editImportance, setEditImportance] = useState(0.7);
  const [historyTarget, setHistoryTarget] = useState<MemoryRecord | null>(null);
  const [diffSessionId, setDiffSessionId] = useState<string>('');

  const { data, isLoading } = useQuery({
    queryKey: ['memories', tab],
    queryFn: () =>
      apiRequest<{ memories: MemoryRecord[] }>(
        tab === 'all' ? '/api/memories' : `/api/memories?type=${tab}`,
      ),
  });

  const { data: sessionsData } = useQuery({
    queryKey: ['sessions'],
    queryFn: () => apiRequest<{ sessions: SessionOption[] }>('/api/sessions'),
  });

  const { data: diffData } = useQuery({
    queryKey: ['memory-diff', diffSessionId],
    queryFn: () =>
      apiRequest<{ changes: MemoryDiffChange[] }>(`/api/memories/diff/${diffSessionId}`),
    enabled: Boolean(diffSessionId),
  });

  const handleSemanticSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) {
      setSearchResults(null);
      return;
    }
    setSearching(true);
    try {
      const res = await apiRequest<{ results: Array<MemoryRecord & { score: number }> }>(
        '/api/memories/search',
        {
          method: 'POST',
          body: JSON.stringify({
            query: searchQuery,
            ...(tab !== 'all' ? { type: tab } : {}),
          }),
        },
      );
      setSearchResults(res.results);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Semantic search failed');
    } finally {
      setSearching(false);
    }
  };

  const handleTogglePin = async (mem: MemoryRecord) => {
    try {
      await apiRequest(`/api/memories/${mem.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ pinned: !mem.pinned }),
      });
      await queryClient.invalidateQueries({ queryKey: ['memories'] });
      toast.success(mem.pinned ? 'Unpinned memory' : 'Pinned memory (immune to decay)');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Update failed');
    }
  };

  const handleSaveEdit = async () => {
    if (!editing) return;
    try {
      await apiRequest(`/api/memories/${editing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ content: editContent, importance: editImportance }),
      });
      await queryClient.invalidateQueries({ queryKey: ['memories'] });
      setEditing(null);
      toast.success('Memory updated (prior version saved to history)');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiRequest(`/api/memories/${id}`, { method: 'DELETE' });
      await queryClient.invalidateQueries({ queryKey: ['memories'] });
      setSearchResults((prev) => (prev ? prev.filter((m) => m.id !== id) : null));
      toast.success('Memory deleted');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const displayed = searchResults ?? data?.memories ?? [];

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
            Memory Center
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Typed long-term semantic, episodic, and entity memories deduplicated via embeddings with
            conflict history and time-decay.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-900">
          {(['all', 'semantic', 'episodic', 'entity'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => {
                setTab(t);
                setSearchResults(null);
              }}
              className={cn(
                'rounded-md px-3 py-1.5 text-xs font-medium capitalize transition-colors cursor-pointer whitespace-nowrap',
                tab === t
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400',
              )}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      {/* Semantic Search + Session Diff Selector */}
      <div className="mt-6 grid gap-4 md:grid-cols-12">
        <form onSubmit={handleSemanticSearch} className="flex gap-2 md:col-span-8">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
            <Input
              className="pl-9"
              placeholder="Semantic search across long-term memories..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                if (!e.target.value.trim()) setSearchResults(null);
              }}
            />
          </div>
          <Button type="submit" disabled={searching}>
            {searching ? 'Searching...' : 'Search'}
          </Button>
          {searchResults && (
            <Button
              variant="secondary"
              onClick={() => {
                setSearchQuery('');
                setSearchResults(null);
              }}
            >
              Clear
            </Button>
          )}
        </form>

        <div className="md:col-span-4">
          <label htmlFor="memory-diff-session" className="sr-only">
            Inspect session memory diff
          </label>
          <select
            id="memory-diff-session"
            value={diffSessionId}
            onChange={(e) => setDiffSessionId(e.target.value)}
            className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          >
            <option value="">Memory diff by session...</option>
            {(sessionsData?.sessions ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                Session: {s.title.slice(0, 44)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Per-Session Memory Diff Panel */}
      {diffSessionId && (
        <Surface className="mt-4 p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Session Memory Diff
            </h2>
            <button
              type="button"
              onClick={() => setDiffSessionId('')}
              className="text-xs text-blue-600 hover:underline dark:text-blue-400 cursor-pointer"
            >
              Hide diff
            </button>
          </div>
          {(diffData?.changes?.length ?? 0) === 0 ? (
            <p className="mt-2 text-xs text-slate-500">
              No durable memories were created or modified in this session.
            </p>
          ) : (
            <div className="mt-3 space-y-2">
              {diffData!.changes.map((c) => (
                <div
                  key={c.id}
                  className="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800"
                >
                  <div className="font-mono text-[11px] text-slate-500">
                    {c.changeType === 'merged' ? 'UPDATED / MERGED' : 'CREATED'} · {c.type}
                  </div>
                  {c.previousContent && (
                    <p className="mt-1 text-red-600 line-through dark:text-red-400">
                      - {c.previousContent}
                    </p>
                  )}
                  <p className="mt-1 text-emerald-700 dark:text-emerald-400">+ {c.content}</p>
                </div>
              ))}
            </div>
          )}
        </Surface>
      )}

      {/* Memories List */}
      <div className="mt-6 space-y-3">
        {isLoading ? (
          [1, 2, 3].map((n) => <Skeleton key={n} className="h-24 w-full" />)
        ) : displayed.length === 0 ? (
          <EmptyState
            icon={<Brain className="h-8 w-8" />}
            title="No long-term memories yet"
            description="Durable decisions, preferences, and project facts discovered in Workspace are automatically extracted, deduplicated, and stored here."
          />
        ) : (
          displayed.map((mem) => (
            <Surface key={mem.id} className="p-4 sm:p-5">
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="capitalize font-semibold text-blue-600 dark:text-blue-400">
                      {mem.type}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>Created {formatDateTime(mem.createdAt)}</span>
                    <span aria-hidden="true">·</span>
                    <span>Last used {formatDateTime(mem.lastUsedAt)}</span>
                    {mem.pinned && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-medium text-amber-600 dark:text-amber-400">Pinned</span>
                      </>
                    )}
                    {'score' in mem && typeof mem.score === 'number' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-emerald-600 dark:text-emerald-400">
                          Match {(mem.score * 100).toFixed(0)}%
                        </span>
                      </>
                    )}
                  </div>

                  <p className="mt-2 text-sm leading-relaxed text-slate-900 dark:text-slate-100">
                    {mem.content}
                  </p>

                  {mem.entities.length > 0 && (
                    <p className="mt-2 font-mono text-xs text-slate-500 dark:text-slate-400">
                      Entities: {mem.entities.join(' · ')}
                    </p>
                  )}

                  {/* Importance & Decay Bars */}
                  <div className="mt-3 flex flex-wrap items-center gap-6 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="text-slate-500">Importance</span>
                      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                        <div
                          className="h-full bg-blue-600 dark:bg-blue-500"
                          style={{ width: `${Math.round(mem.importance * 100)}%` }}
                        />
                      </div>
                      <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {Math.round(mem.importance * 100)}%
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-slate-500">Retention</span>
                      <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {Math.round((mem.decay ?? 1) * 100)}%
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {mem.history && mem.history.length > 0 && (
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => setHistoryTarget(mem)}
                      aria-label={`View history for memory ${mem.id}`}
                      title={`History (${mem.history.length} previous versions)`}
                    >
                      <History className="h-4 w-4" />
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => handleTogglePin(mem)}
                    aria-label={mem.pinned ? 'Unpin memory' : 'Pin memory'}
                    className={mem.pinned ? 'text-amber-500' : ''}
                  >
                    <Pin className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => {
                      setEditing(mem);
                      setEditContent(mem.content);
                      setEditImportance(mem.importance);
                    }}
                    aria-label={`Edit memory ${mem.id}`}
                  >
                    <Edit3 className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => handleDelete(mem.id)}
                    aria-label={`Delete memory ${mem.id}`}
                    className="hover:text-red-500"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </Surface>
          ))
        )}
      </div>

      {/* Edit Memory Modal */}
      <Modal
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title="Edit Memory"
        description="Edits re-compute embeddings and preserve the previous statement in conflict history."
      >
        <div className="space-y-4">
          <div>
            <label htmlFor="edit-mem-content" className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">
              Memory Content
            </label>
            <Textarea
              id="edit-mem-content"
              rows={4}
              value={editContent}
              onChange={(e) => setEditContent(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="edit-mem-imp" className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">
              Importance ({Math.round(editImportance * 100)}%)
            </label>
            <input
              id="edit-mem-imp"
              type="range"
              min="0.1"
              max="1"
              step="0.05"
              value={editImportance}
              onChange={(e) => setEditImportance(Number(e.target.value))}
              className="w-full"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button onClick={handleSaveEdit}>Save Changes</Button>
          </div>
        </div>
      </Modal>

      {/* Conflict / Revision History Modal */}
      <Modal
        open={Boolean(historyTarget)}
        onClose={() => setHistoryTarget(null)}
        title="Memory Revision History"
        description="Previous facts superseded by newer updates."
      >
        <div className="space-y-3">
          {(historyTarget?.history ?? []).map((h, i) => (
            <div key={i} className="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800">
              <div className="font-mono text-[11px] text-slate-500">
                Replaced {formatDateTime(h.replacedAt)} · {h.reason}
              </div>
              <p className="mt-1 text-slate-700 dark:text-slate-300">{h.previousContent}</p>
            </div>
          ))}
        </div>
      </Modal>
    </div>
  );
}
