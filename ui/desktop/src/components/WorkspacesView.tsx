import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  MessageSquarePlus,
  RefreshCw,
  Star,
  Trash2,
} from 'lucide-react';
import { toast } from 'react-toastify';
import { MainPanelLayout } from './Layout/MainPanelLayout';
import { acpListRecentSessions, type SessionListItem } from '../acp/sessions';
import { getProjectLabel, normalizeProjectPath } from '../utils/projectSessions';
import { formatMessageTimestamp } from '../utils/timeUtils';
import { startNewSession } from '../sessions';
import { useNavigation } from '../hooks/useNavigation';
import { useConfig } from './ConfigContext';

import {
  WORKSPACE_STORE_EVENT,
  loadWorkspacePrefs,
  updateWorkspacePrefs,
  workspacePathKey,
  type WorkspacePreferences,
} from '../utils/workspaceStore';

interface WorkspaceEntry {
  key: string;
  path: string;
  label: string;
  pinned: boolean;
  sessions: SessionListItem[];
  lastActivityMs: number;
}

export const WorkspacesView: React.FC = () => {
  const navigate = useNavigate();
  const setView = useNavigation();
  const { extensionsList } = useConfig();

  const [saved, setSaved] = useState<WorkspacePreferences>(() => loadWorkspacePrefs());
  const [recentDirs, setRecentDirs] = useState<string[]>([]);
  const [sessions, setSessions] = useState<SessionListItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [creatingForKey, setCreatingForKey] = useState<string | null>(null);

  const updateSaved = useCallback((updater: (prev: WorkspacePreferences) => WorkspacePreferences) => {
    setSaved(updateWorkspacePrefs(updater));
  }, []);

  useEffect(() => {
    const sync = () => setSaved(loadWorkspacePrefs());
    window.addEventListener(WORKSPACE_STORE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(WORKSPACE_STORE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [dirs, recentSessions] = await Promise.all([
        window.electron.listRecentDirs().catch(() => [] as string[]),
        acpListRecentSessions(100).catch(() => [] as SessionListItem[]),
      ]);
      setRecentDirs(Array.isArray(dirs) ? dirs : []);
      setSessions(Array.isArray(recentSessions) ? recentSessions : []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const workspaces = useMemo<WorkspaceEntry[]>(() => {
    const pinnedSet = new Set(saved.pinned.map(workspacePathKey));
    const hiddenSet = new Set(saved.hidden.map(workspacePathKey));
    const map = new Map<string, WorkspaceEntry>();

    const ensureEntry = (rawPath: string) => {
      const normalized = normalizeProjectPath(rawPath);
      if (!normalized) return null;
      const key = workspacePathKey(normalized);
      if (hiddenSet.has(key)) return null;
      let entry = map.get(key);
      if (!entry) {
        entry = {
          key,
          path: normalized,
          label: saved.aliases[key] || getProjectLabel(normalized),
          pinned: pinnedSet.has(key),
          sessions: [],
          lastActivityMs: 0,
        };
        map.set(key, entry);
      }
      return entry;
    };

    for (const dir of saved.added) ensureEntry(dir);
    for (const dir of saved.pinned) ensureEntry(dir);
    for (const dir of recentDirs) ensureEntry(dir);

    for (const session of sessions) {
      const entry = ensureEntry(session.workingDir);
      if (!entry) continue;
      entry.sessions.push(session);
      const t = Date.parse(session.lastMessageAt ?? session.updatedAt);
      if (!Number.isNaN(t) && t > entry.lastActivityMs) {
        entry.lastActivityMs = t;
      }
    }

    const list = Array.from(map.values());
    for (const entry of list) {
      entry.sessions.sort(
        (a, b) =>
          Date.parse(b.lastMessageAt ?? b.updatedAt) - Date.parse(a.lastMessageAt ?? a.updatedAt)
      );
    }

    list.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.lastActivityMs !== b.lastActivityMs) return b.lastActivityMs - a.lastActivityMs;
      return a.label.localeCompare(b.label, 'zh-CN');
    });

    return list;
  }, [recentDirs, saved, sessions]);

  const handleAddWorkspace = async () => {
    try {
      const result = await window.electron.directoryChooser();
      if (result.canceled || result.filePaths.length === 0) return;
      const selected = normalizeProjectPath(result.filePaths[0]);
      if (!selected) return;
      const key = workspacePathKey(selected);

      await window.electron.addRecentDir(selected).catch(() => false);
      updateSaved((prev) => ({
        ...prev,
        pinned: prev.pinned.some((p) => workspacePathKey(p) === key)
          ? prev.pinned
          : [selected, ...prev.pinned],
        added: prev.added.some((p) => workspacePathKey(p) === key)
          ? prev.added
          : [selected, ...prev.added],
        hidden: prev.hidden.filter((p) => workspacePathKey(p) !== key),
      }));
      setRecentDirs((prev) => [selected, ...prev.filter((d) => workspacePathKey(d) !== key)]);
      toast.success(`已添加工作区：${getProjectLabel(selected)}`);
    } catch {
      toast.error('选择工作区目录失败');
    }
  };

  const handleTogglePin = (entry: WorkspaceEntry) => {
    updateSaved((prev) => {
      const isPinned = prev.pinned.some((p) => workspacePathKey(p) === entry.key);
      return {
        ...prev,
        pinned: isPinned
          ? prev.pinned.filter((p) => workspacePathKey(p) !== entry.key)
          : [entry.path, ...prev.pinned],
      };
    });
  };

  const handleRemove = (entry: WorkspaceEntry) => {
    updateSaved((prev) => ({
      ...prev,
      pinned: prev.pinned.filter((p) => workspacePathKey(p) !== entry.key),
      added: prev.added.filter((p) => workspacePathKey(p) !== entry.key),
      hidden: prev.hidden.some((p) => workspacePathKey(p) === entry.key)
        ? prev.hidden
        : [...prev.hidden, entry.path],
    }));
    if (expandedKey === entry.key) setExpandedKey(null);
  };

  const handleNewChat = async (entry: WorkspaceEntry) => {
    if (creatingForKey) return;
    setCreatingForKey(entry.key);
    try {
      await window.electron.addRecentDir(entry.path).catch(() => false);
      await startNewSession(undefined, setView, entry.path);
    } catch {
      toast.error('在该工作区新建对话失败');
    } finally {
      setCreatingForKey(null);
    }
  };

  const handleOpenExplorer = async (entry: WorkspaceEntry) => {
    const ok = await window.electron.openDirectoryInExplorer(entry.path).catch(() => false);
    if (!ok) {
      toast.error('无法打开该目录，请确认路径是否存在');
    }
  };

  const handleOpenSession = (sessionId: string) => {
    navigate(`/pair?resumeSessionId=${encodeURIComponent(sessionId)}`);
  };

  return (
    <MainPanelLayout>
      <div className="w-full max-w-6xl mx-auto px-6 py-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-3xl font-semibold text-text-default tracking-tight">工作区</h1>
            <p className="text-sm text-text-muted mt-1.5">
              管理常用项目目录，一键在指定工作目录发起对话或继续历史会话
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={loadData}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg border border-border-default bg-background-primary text-sm text-text-default hover:bg-background-secondary transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
            <button
              onClick={handleAddWorkspace}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-text-primary text-background-primary text-sm font-medium hover:opacity-90 transition-opacity cursor-pointer"
            >
              <FolderPlus className="size-3.5" />
              添加工作区
            </button>
          </div>
        </div>

        <div className="space-y-3">
          {workspaces.length === 0 ? (
            <div className="rounded-2xl border border-border-default bg-background-secondary px-6 py-10 text-center space-y-3">
              <div className="text-sm text-text-muted">
                暂无工作区记录。点击右上角“添加工作区”选择项目目录，或在对话底部切换工作目录后自动汇总到这里。
              </div>
              <button
                onClick={handleAddWorkspace}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg border border-border-default bg-background-primary text-sm text-text-default hover:bg-background-tertiary transition-colors cursor-pointer"
              >
                <FolderPlus className="size-3.5" />
                选择项目目录
              </button>
            </div>
          ) : (
            workspaces.map((entry) => {
              const isExpanded = expandedKey === entry.key;
              const sessionCount = entry.sessions.length;
              const lastTime =
                entry.lastActivityMs > 0
                  ? formatMessageTimestamp(entry.lastActivityMs / 1000)
                  : null;

              return (
                <div
                  key={entry.key}
                  className="rounded-2xl border border-border-default bg-background-primary overflow-hidden"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                    <div
                      onClick={() =>
                        sessionCount > 0 && setExpandedKey(isExpanded ? null : entry.key)
                      }
                      className={`flex items-center gap-3.5 min-w-0 flex-1 ${
                        sessionCount > 0 ? 'cursor-pointer' : ''
                      }`}
                    >
                      <div className="w-10 h-10 rounded-xl bg-background-secondary flex items-center justify-center shrink-0 text-text-secondary">
                        {isExpanded ? (
                          <FolderOpen className="size-5" />
                        ) : (
                          <Folder className="size-5" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-base font-semibold text-text-default truncate">
                            {entry.label}
                          </span>
                          {entry.pinned && (
                            <Star className="size-3.5 text-amber-500 fill-amber-500 shrink-0" />
                          )}
                          <span className="text-xs text-text-muted shrink-0">
                            {sessionCount} 个会话
                            {lastTime ? ` · ${lastTime}` : ''}
                          </span>
                        </div>
                        <div
                          className="text-xs text-text-muted truncate mt-0.5"
                          title={entry.path}
                        >
                          {entry.path}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => void handleNewChat(entry)}
                        disabled={creatingForKey === entry.key}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border-default bg-background-primary text-xs font-medium text-text-default hover:bg-background-secondary transition-colors cursor-pointer disabled:opacity-50"
                        title="在此工作区新建对话"
                      >
                        <MessageSquarePlus className="size-3.5" />
                        新建对话
                      </button>
                      <button
                        onClick={() => void handleOpenExplorer(entry)}
                        className="p-1.5 rounded-lg text-text-secondary hover:text-text-default hover:bg-background-secondary transition-colors cursor-pointer"
                        title="在文件管理器中打开"
                        aria-label="在文件管理器中打开"
                      >
                        <FolderOpen className="size-4" />
                      </button>
                      <button
                        onClick={() => handleTogglePin(entry)}
                        className="p-1.5 rounded-lg text-text-secondary hover:text-amber-500 hover:bg-background-secondary transition-colors cursor-pointer"
                        title={entry.pinned ? '取消置顶' : '置顶工作区'}
                        aria-label={entry.pinned ? '取消置顶' : '置顶工作区'}
                      >
                        <Star
                          className={`size-4 ${entry.pinned ? 'text-amber-500 fill-amber-500' : ''}`}
                        />
                      </button>
                      <button
                        onClick={() => handleRemove(entry)}
                        className="p-1.5 rounded-lg text-text-secondary hover:text-red-500 hover:bg-background-secondary transition-colors cursor-pointer"
                        title="从工作区列表移除"
                        aria-label="从工作区列表移除"
                      >
                        <Trash2 className="size-4" />
                      </button>
                      {sessionCount > 0 && (
                        <button
                          onClick={() => setExpandedKey(isExpanded ? null : entry.key)}
                          className="p-1.5 rounded-lg text-text-secondary hover:text-text-default hover:bg-background-secondary transition-colors cursor-pointer"
                          title={isExpanded ? '收起会话' : '展开会话'}
                          aria-label={isExpanded ? '收起会话' : '展开会话'}
                        >
                          {isExpanded ? (
                            <ChevronDown className="size-4" />
                          ) : (
                            <ChevronRight className="size-4" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>

                  {isExpanded && entry.sessions.length > 0 && (
                    <div className="border-t border-border-secondary bg-background-secondary/40 px-5 py-2.5 space-y-1">
                      {entry.sessions.slice(0, 12).map((session) => (
                        <button
                          key={session.id}
                          onClick={() => handleOpenSession(session.id)}
                          className="w-full flex items-center justify-between gap-3 px-3 py-1.5 rounded-lg text-left text-sm text-text-default hover:bg-background-tertiary/70 transition-colors cursor-pointer"
                        >
                          <span className="truncate">
                            {session.name || '未命名会话'}
                          </span>
                          <span className="text-xs text-text-muted shrink-0">
                            {formatMessageTimestamp(
                              Date.parse(session.lastMessageAt ?? session.updatedAt) / 1000
                            )}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </MainPanelLayout>
  );
};
