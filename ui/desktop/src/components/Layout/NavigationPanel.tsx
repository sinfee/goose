import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import {
  Archive,
  ArchiveRestore,
  AudioLines,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Folder,
  FolderOpen,
  FolderPlus,
  GitFork,
  List,
  Mail,
  MailOpen,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { motion } from 'framer-motion';
import { toast } from 'react-toastify';
import { useNavigationContext } from './NavigationContext';
import { useConfig } from '../ConfigContext';
import { useNavigationSessions } from '../../hooks/useNavigationSessions';
import { useNavigation } from '../../hooks/useNavigation';
import {
  NAV_ITEMS,
  SETTINGS_NAV_ITEM,
  getNavItemLabel,
  type NavItem,
} from '../../hooks/useNavigationItems';
import { AppEvents } from '../../constants/events';
import { InlineEditText } from '../common/InlineEditText';
import { SessionIndicators } from '../SessionIndicators';
import {
  acpDeleteSession,
  acpExportSession,
  acpForkSession,
  acpRenameSession,
  type SessionListItem,
} from '../../acp/sessions';
import { startNewSession } from '../../sessions';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/Tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { formatMessageTimestamp } from '../../utils/timeUtils';
import { cn } from '../../utils';
import {
  getProjectLabel,
  normalizeProjectPath,
  type ProjectGroup,
} from '../../utils/projectSessions';
import {
  WORKSPACE_STORE_EVENT,
  loadWorkspacePrefs,
  updateWorkspacePrefs,
  workspacePathKey,
  type ArchiveFilterMode,
  type WorkspacePreferences,
  type WorkspaceSortMode,
  type WorkspaceViewMode,
} from '../../utils/workspaceStore';
import { defineMessages, useIntl } from '../../i18n';

type StreamState = 'idle' | 'loading' | 'streaming' | 'error';

interface SessionStatus {
  streamState: StreamState;
  hasUnreadActivity: boolean;
}

const i18n = defineMessages({
  noChats: {
    id: 'navigationPanel.noChats',
    defaultMessage: 'No recent chats',
  },
  loadingChats: {
    id: 'navigationPanel.loadingChats',
    defaultMessage: 'Loading chats…',
  },
  untitledSession: {
    id: 'navigationPanel.untitledSession',
    defaultMessage: 'Untitled session',
  },
  metaModel: {
    id: 'navigationPanel.metaModel',
    defaultMessage: 'Model',
  },
  metaDirectory: {
    id: 'navigationPanel.metaDirectory',
    defaultMessage: 'Directory',
  },
  metaStatus: {
    id: 'navigationPanel.metaStatus',
    defaultMessage: 'Status',
  },
  metaCreated: {
    id: 'navigationPanel.metaCreated',
    defaultMessage: 'Created',
  },
  metaUpdated: {
    id: 'navigationPanel.metaUpdated',
    defaultMessage: 'Updated',
  },
  statusStreaming: {
    id: 'navigationPanel.statusStreaming',
    defaultMessage: 'Streaming',
  },
  statusError: {
    id: 'navigationPanel.statusError',
    defaultMessage: 'Error',
  },
  statusUnread: {
    id: 'navigationPanel.statusUnread',
    defaultMessage: 'Unread activity',
  },
  statusIdle: {
    id: 'navigationPanel.statusIdle',
    defaultMessage: 'Idle',
  },
  returnToActiveLiveVoice: {
    id: 'liveVoice.returnToActive',
    defaultMessage: 'Return to active Live voice',
  },
});

const navItemClass = (active: boolean) =>
  cn(
    'flex flex-row items-center gap-3 outline-none no-drag w-full',
    'rounded-full px-3 py-2 text-sm font-medium transition-colors',
    active
      ? 'bg-background-tertiary text-text-primary'
      : 'text-text-primary hover:bg-background-tertiary/60'
  );

interface NavRowProps {
  item: NavItem;
  active: boolean;
  onClick: () => void;
  collapsed?: boolean;
}

const NavRow: React.FC<NavRowProps> = ({ item, active, onClick, collapsed = false }) => {
  const intl = useIntl();
  const Icon = item.icon;
  const label = getNavItemLabel(item, intl);

  if (collapsed) {
    return (
      <Tooltip delayDuration={200}>
        <TooltipTrigger asChild>
          <button
            onClick={onClick}
            title={label}
            aria-label={label}
            className={cn(
              'flex items-center justify-center outline-none no-drag w-10 h-10',
              'rounded-xl transition-colors',
              active
                ? 'bg-background-tertiary text-text-primary'
                : 'text-text-secondary hover:text-text-primary hover:bg-background-tertiary/60'
            )}
          >
            <Icon className="w-5 h-5 flex-shrink-0" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right" className="text-xs">
          {label}
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <button onClick={onClick} className={navItemClass(active)}>
      <Icon className="w-5 h-5 flex-shrink-0 text-text-secondary" />
      <span className="text-left flex-1 truncate">{label}</span>
    </button>
  );
};

const formatTimestamp = (value?: string): string | null => {
  if (!value) return null;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return null;
  return formatMessageTimestamp(parsed / 1000);
};

function downloadTextFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function safeFilename(name: string): string {
  return (name || 'session').replace(/[<>:"/\\|?*]+/g, '_').slice(0, 60);
}

const MetaRow: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="flex gap-2">
    <span className="text-text-inverse/60 flex-shrink-0">{label}</span>
    <span className="text-right ml-auto break-all">{value}</span>
  </div>
);

interface SessionTooltipContentProps {
  session: SessionListItem;
  statusLabel: string;
}

const SessionTooltipContent: React.FC<SessionTooltipContentProps> = ({ session, statusLabel }) => {
  const intl = useIntl();
  const model = session.modelId
    ? session.providerId
      ? `${session.modelId} (${session.providerId})`
      : session.modelId
    : session.providerId;
  const created = formatTimestamp(session.createdAt);
  const updated = formatTimestamp(session.lastMessageAt ?? session.updatedAt);

  return (
    <div className="flex flex-col gap-1 text-xs">
      <div className="font-medium break-words">
        {session.name || intl.formatMessage(i18n.untitledSession)}
      </div>
      <div className="flex flex-col gap-0.5">
        {model && <MetaRow label={intl.formatMessage(i18n.metaModel)} value={model} />}
        {session.workingDir && (
          <MetaRow label={intl.formatMessage(i18n.metaDirectory)} value={session.workingDir} />
        )}
        <MetaRow label={intl.formatMessage(i18n.metaStatus)} value={statusLabel} />
        {created && <MetaRow label={intl.formatMessage(i18n.metaCreated)} value={created} />}
        {updated && <MetaRow label={intl.formatMessage(i18n.metaUpdated)} value={updated} />}
      </div>
    </div>
  );
};

interface SessionRowProps {
  session: SessionListItem;
  active: boolean;
  isLiveVoiceActive: boolean;
  status: SessionStatus | undefined;
  isPinned: boolean;
  isArchived: boolean;
  isManualUnread: boolean;
  onClick: () => void;
  onRenamed: () => void;
  onTogglePin: () => void;
  onToggleArchive: () => void;
  onToggleUnread: () => void;
  onFork: () => void;
  onExport: (format: 'markdown' | 'json') => void;
  onCopyId: () => void;
  onDelete: () => void;
}

const SessionRow: React.FC<SessionRowProps> = ({
  session,
  active,
  isLiveVoiceActive,
  status,
  isPinned,
  isArchived,
  isManualUnread,
  onClick,
  onRenamed,
  onTogglePin,
  onToggleArchive,
  onToggleUnread,
  onFork,
  onExport,
  onCopyId,
  onDelete,
}) => {
  const intl = useIntl();
  const [isEditing, setIsEditing] = useState(false);
  const [renameDraft, setRenameDraft] = useState(session.name);
  const [menuOpen, setMenuOpen] = useState(false);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const isStreaming = status?.streamState === 'streaming';
  const hasError = status?.streamState === 'error';
  const hasUnread = (status?.hasUnreadActivity ?? false) || isManualUnread;

  const statusLabel = isStreaming
    ? intl.formatMessage(i18n.statusStreaming)
    : hasError
      ? intl.formatMessage(i18n.statusError)
      : hasUnread
        ? intl.formatMessage(i18n.statusUnread)
        : intl.formatMessage(i18n.statusIdle);

  const commitRename = async (newName: string) => {
    const trimmed = newName.trim();
    if (!trimmed || trimmed === session.name) {
      setIsEditing(false);
      return;
    }
    try {
      await acpRenameSession(session.id, trimmed);
      window.dispatchEvent(
        new CustomEvent(AppEvents.SESSION_RENAMED, {
          detail: { sessionId: session.id, newName: trimmed, userInitiated: true },
        })
      );
      onRenamed();
    } catch {
      toast.error('重命名会话失败');
    } finally {
      setIsEditing(false);
    }
  };

  return (
    <Tooltip
      open={tooltipOpen && !isEditing && !menuOpen}
      onOpenChange={setTooltipOpen}
      delayDuration={500}
    >
      <TooltipTrigger asChild>
        <div
          onClick={() => !isEditing && onClick()}
          className={cn(
            'group relative flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg cursor-pointer text-sm',
            'hover:bg-background-tertiary/60 transition-colors',
            active && 'bg-background-tertiary',
            isArchived && 'opacity-65'
          )}
        >
          {isEditing ? (
            <input
              autoFocus
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={() => void commitRename(renameDraft)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void commitRename(renameDraft);
                } else if (e.key === 'Escape') {
                  setRenameDraft(session.name);
                  setIsEditing(false);
                }
              }}
              onClick={(e) => e.stopPropagation()}
              className="w-full bg-background-primary border border-border-default rounded px-1.5 py-0.5 text-sm text-text-primary outline-none"
            />
          ) : (
            <>
              <InlineEditText
                value={session.name}
                onSave={commitRename}
                placeholder={intl.formatMessage(i18n.untitledSession)}
                disabled={isStreaming}
                singleClickEdit={false}
                className="truncate text-text-primary flex-1 !px-0 !py-0 hover:bg-transparent min-w-0"
                editClassName="!text-sm"
                onEditStart={() => setIsEditing(true)}
                onEditEnd={() => setIsEditing(false)}
              />
              {isLiveVoiceActive && (
                <AudioLines
                  className="w-3.5 h-3.5 flex-shrink-0 text-blue-500"
                  aria-label={intl.formatMessage(i18n.returnToActiveLiveVoice)}
                />
              )}
              {isPinned && (
                <Pin className="w-3 h-3 flex-shrink-0 text-amber-500 group-hover:hidden" />
              )}
              {isArchived && !isPinned && (
                <Archive className="w-3 h-3 flex-shrink-0 text-text-tertiary group-hover:hidden" />
              )}
              <SessionIndicators
                isStreaming={isStreaming}
                hasUnread={hasUnread}
                hasError={hasError}
              />

              <div
                onClick={(e) => e.stopPropagation()}
                className={cn(
                  'items-center gap-0.5 flex-shrink-0',
                  menuOpen ? 'flex' : 'hidden group-hover:flex'
                )}
              >
                <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                  <DropdownMenuTrigger asChild>
                    <button
                      className="p-0.5 rounded hover:bg-background-primary/80 text-text-secondary hover:text-text-primary"
                      title="更多操作"
                      aria-label="更多操作"
                    >
                      <MoreHorizontal className="w-3.5 h-3.5" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent side="right" align="start" className="w-48">
                    <DropdownMenuItem onSelect={onTogglePin}>
                      {isPinned ? <PinOff className="w-4 h-4" /> : <Pin className="w-4 h-4" />}
                      {isPinned ? '取消置顶' : '置顶会话'}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() => {
                        setRenameDraft(session.name);
                        setTimeout(() => setIsEditing(true), 0);
                      }}
                    >
                      <Pencil className="w-4 h-4" />
                      重命名
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={onToggleUnread}>
                      {hasUnread ? (
                        <MailOpen className="w-4 h-4" />
                      ) : (
                        <Mail className="w-4 h-4" />
                      )}
                      {hasUnread ? '标为已读' : '标为未读'}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={onFork}>
                      <GitFork className="w-4 h-4" />
                      分叉会话
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => onExport('markdown')}>
                      <Download className="w-4 h-4" />
                      导出为 Markdown
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => onExport('json')}>
                      <Download className="w-4 h-4" />
                      导出为 JSON
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={onCopyId}>
                      <Copy className="w-4 h-4" />
                      复制 Session ID
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={onToggleArchive}>
                      {isArchived ? (
                        <ArchiveRestore className="w-4 h-4" />
                      ) : (
                        <Archive className="w-4 h-4" />
                      )}
                      {isArchived ? '取消归档' : '归档会话'}
                    </DropdownMenuItem>
                    <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                      <Trash2 className="w-4 h-4" />
                      永久删除对话
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <button
                  onClick={onToggleArchive}
                  className="p-0.5 rounded hover:bg-background-primary/80 text-text-secondary hover:text-text-primary"
                  title={isArchived ? '取消归档' : '归档会话'}
                  aria-label={isArchived ? '取消归档' : '归档会话'}
                >
                  {isArchived ? (
                    <ArchiveRestore className="w-3.5 h-3.5" />
                  ) : (
                    <Archive className="w-3.5 h-3.5" />
                  )}
                </button>
                <button
                  onClick={onTogglePin}
                  className={cn(
                    'p-0.5 rounded hover:bg-background-primary/80',
                    isPinned
                      ? 'text-amber-500'
                      : 'text-text-secondary hover:text-text-primary'
                  )}
                  title={isPinned ? '取消置顶' : '置顶会话'}
                  aria-label={isPinned ? '取消置顶' : '置顶会话'}
                >
                  <Pin className="w-3.5 h-3.5" />
                </button>
              </div>
            </>
          )}
        </div>
      </TooltipTrigger>
      <TooltipContent side="right" align="start" className="max-w-xs text-left">
        <SessionTooltipContent session={session} statusLabel={statusLabel} />
      </TooltipContent>
    </Tooltip>
  );
};

interface WorkspaceHeaderRowProps {
  group: ProjectGroup;
  displayLabel: string;
  isCollapsed: boolean;
  isPinned: boolean;
  onToggleCollapse: () => void;
  onNewChat: () => void;
  onRename: (newLabel: string) => void;
  onOpenExplorer: () => void;
  onTogglePin: () => void;
  onArchiveAll: () => void;
  onRemoveWorkspace: () => void;
}

const WorkspaceHeaderRow: React.FC<WorkspaceHeaderRowProps> = ({
  group,
  displayLabel,
  isCollapsed,
  isPinned,
  onToggleCollapse,
  onNewChat,
  onRename,
  onOpenExplorer,
  onTogglePin,
  onArchiveAll,
  onRemoveWorkspace,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(displayLabel);

  const commit = () => {
    setEditing(false);
    const trimmed = draft.trim();
    if (trimmed !== displayLabel) {
      onRename(trimmed);
    }
  };

  return (
    <div className="group flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-background-tertiary/50 transition-colors">
      {editing ? (
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e.key === 'Escape') {
              setDraft(displayLabel);
              setEditing(false);
            }
          }}
          className="w-full bg-background-primary border border-border-default rounded px-1.5 py-0.5 text-xs text-text-primary outline-none"
        />
      ) : (
        <>
          <button
            onClick={onToggleCollapse}
            aria-expanded={!isCollapsed}
            className="flex items-center gap-1.5 min-w-0 flex-1 text-xs font-medium text-text-secondary hover:text-text-primary"
            title={group.path}
          >
            {isCollapsed ? (
              <Folder className="w-3.5 h-3.5 flex-shrink-0 text-text-tertiary" />
            ) : (
              <FolderOpen className="w-3.5 h-3.5 flex-shrink-0 text-text-tertiary" />
            )}
            <span className="truncate flex-1 text-left">{displayLabel}</span>
            {isPinned && (
              <Pin className="w-3 h-3 flex-shrink-0 text-amber-500 group-hover:hidden" />
            )}
            <span className="text-[10px] text-text-tertiary flex-shrink-0 group-hover:hidden">
              {group.sessions.length}
            </span>
          </button>

          <div
            onClick={(e) => e.stopPropagation()}
            className={cn(
              'items-center gap-0.5 flex-shrink-0',
              menuOpen ? 'flex' : 'hidden group-hover:flex'
            )}
          >
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger asChild>
                <button
                  className="p-0.5 rounded hover:bg-background-primary/80 text-text-secondary hover:text-text-primary"
                  title="工作区操作"
                  aria-label="工作区操作"
                >
                  <MoreHorizontal className="w-3.5 h-3.5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="right" align="start" className="w-44">
                <DropdownMenuItem
                  onSelect={() => {
                    setDraft(displayLabel);
                    setTimeout(() => setEditing(true), 0);
                  }}
                >
                  <Pencil className="w-4 h-4" />
                  重命名
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onTogglePin}>
                  {isPinned ? <PinOff className="w-4 h-4" /> : <Pin className="w-4 h-4" />}
                  {isPinned ? '取消置顶' : '置顶工作区'}
                </DropdownMenuItem>
                {group.path && (
                  <DropdownMenuItem onSelect={onOpenExplorer}>
                    <FolderOpen className="w-4 h-4" />
                    在文件夹显示
                  </DropdownMenuItem>
                )}
                {group.sessions.length > 0 && (
                  <DropdownMenuItem onSelect={onArchiveAll}>
                    <Archive className="w-4 h-4" />
                    归档所有会话
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={onRemoveWorkspace}>
                  <Trash2 className="w-4 h-4" />
                  删除工作区
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <button
              onClick={onNewChat}
              className="p-0.5 rounded hover:bg-background-primary/80 text-text-secondary hover:text-text-primary"
              title="在此工作区新建会话"
              aria-label="在此工作区新建会话"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" />
            </button>
          </div>
        </>
      )}
    </div>
  );
};

export const Navigation: React.FC<{
  activeLiveVoiceSessionId: string | null;
}> = ({ activeLiveVoiceSessionId }) => {
  const intl = useIntl();
  const setView = useNavigation();
  const { isNavExpanded } = useNavigationContext();
  const location = useLocation();
  const { extensionsList } = useConfig();

  const appsExtensionEnabled = !!extensionsList.find((ext) => ext.name === 'apps')?.enabled;

  const visibleItems = useMemo<NavItem[]>(() => {
    return NAV_ITEMS.filter((item) => {
      if (item.path === '/apps') return appsExtensionEnabled;
      return true;
    });
  }, [appsExtensionEnabled]);

  const isActive = useCallback((path: string) => location.pathname === path, [location.pathname]);

  const {
    recentSessions,
    isLoadingSessions,
    activeSessionId,
    fetchSessions,
    handleNavClick,
    handleSessionClick,
  } = useNavigationSessions();

  const [prefs, setPrefs] = useState<WorkspacePreferences>(() => loadWorkspacePrefs());
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sessionStatuses, setSessionStatuses] = useState<Map<string, SessionStatus>>(new Map());
  const [isChatsExpanded, setIsChatsExpanded] = useState(true);
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(new Set());
  const navFocusRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const sync = () => setPrefs(loadWorkspacePrefs());
    window.addEventListener(WORKSPACE_STORE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(WORKSPACE_STORE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  useEffect(() => {
    const handleStatusUpdate = (event: Event) => {
      const { sessionId, streamState } = (event as CustomEvent).detail;
      setSessionStatuses((prev) => {
        const existing = prev.get(sessionId);
        const shouldMarkUnread = existing?.streamState === 'streaming' && streamState === 'idle';
        const next = new Map(prev);
        next.set(sessionId, {
          streamState,
          hasUnreadActivity: existing?.hasUnreadActivity || shouldMarkUnread,
        });
        return next;
      });
    };

    window.addEventListener(AppEvents.SESSION_STATUS_UPDATE, handleStatusUpdate);
    return () => window.removeEventListener(AppEvents.SESSION_STATUS_UPDATE, handleStatusUpdate);
  }, []);

  const clearUnread = useCallback((sessionId: string) => {
    setSessionStatuses((prev) => {
      const status = prev.get(sessionId);
      if (status?.hasUnreadActivity) {
        const next = new Map(prev);
        next.set(sessionId, { ...status, hasUnreadActivity: false });
        return next;
      }
      return prev;
    });
    updateWorkspacePrefs((prev) =>
      prev.unreadSessions.includes(sessionId)
        ? { ...prev, unreadSessions: prev.unreadSessions.filter((id) => id !== sessionId) }
        : prev
    );
  }, []);

  useEffect(() => {
    if (isNavExpanded) {
      fetchSessions();
      requestAnimationFrame(() => navFocusRef.current?.focus());
    }
  }, [isNavExpanded, fetchSessions]);

  const toggleProjectCollapsed = useCallback((pathKeyStr: string) => {
    setCollapsedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(pathKeyStr)) next.delete(pathKeyStr);
      else next.add(pathKeyStr);
      return next;
    });
  }, []);

  const pinnedSessionSet = useMemo(() => new Set(prefs.pinnedSessions), [prefs.pinnedSessions]);
  const archivedSessionSet = useMemo(() => new Set(prefs.archivedSessions), [prefs.archivedSessions]);
  const unreadSessionSet = useMemo(() => new Set(prefs.unreadSessions), [prefs.unreadSessions]);
  const pinnedWsSet = useMemo(() => new Set(prefs.pinned.map(workspacePathKey)), [prefs.pinned]);
  const hiddenWsSet = useMemo(() => new Set(prefs.hidden.map(workspacePathKey)), [prefs.hidden]);

  const isSessionArchived = useCallback(
    (s: SessionListItem) => Boolean(s.archivedAt) || archivedSessionSet.has(s.id),
    [archivedSessionSet]
  );

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = recentSessions.filter((s) => {
      const archived = isSessionArchived(s);
      if (prefs.archiveFilter === 'hide' && archived) return false;
      if (prefs.archiveFilter === 'only' && !archived) return false;
      if (q && !(s.name || '').toLowerCase().includes(q)) return false;
      return true;
    });

    list.sort((a, b) => {
      const ap = pinnedSessionSet.has(a.id);
      const bp = pinnedSessionSet.has(b.id);
      if (ap !== bp) return ap ? -1 : 1;
      if (prefs.sortMode === 'name') {
        return (a.name || '').localeCompare(b.name || '', 'zh-CN');
      }
      return (
        Date.parse(b.lastMessageAt ?? b.updatedAt) - Date.parse(a.lastMessageAt ?? a.updatedAt)
      );
    });
    return list;
  }, [isSessionArchived, pinnedSessionSet, prefs.archiveFilter, prefs.sortMode, recentSessions, searchQuery]);

  const workspaceGroups = useMemo<ProjectGroup[]>(() => {
    const map = new Map<string, ProjectGroup>();
    const ensureGroup = (rawPath: string) => {
      const normalized = normalizeProjectPath(rawPath);
      const key = workspacePathKey(normalized);
      if (key && hiddenWsSet.has(key)) return null;
      let group = map.get(key);
      if (!group) {
        group = {
          path: normalized,
          label: getProjectLabel(normalized),
          sessions: [],
          lastActivityAt: '',
        };
        map.set(key, group);
      }
      return group;
    };

    if (!searchQuery.trim() && prefs.archiveFilter === 'hide') {
      for (const dir of prefs.added) ensureGroup(dir);
      for (const dir of prefs.pinned) ensureGroup(dir);
    }

    for (const s of filteredSessions) {
      const g = ensureGroup(s.workingDir);
      if (!g) continue;
      g.sessions.push(s);
      const ts = s.lastMessageAt ?? s.updatedAt;
      if (!g.lastActivityAt || Date.parse(ts) > Date.parse(g.lastActivityAt)) {
        g.lastActivityAt = ts;
      }
    }

    const list = Array.from(map.values());
    list.sort((a, b) => {
      const ap = pinnedWsSet.has(workspacePathKey(a.path));
      const bp = pinnedWsSet.has(workspacePathKey(b.path));
      if (ap !== bp) return ap ? -1 : 1;
      if (prefs.sortMode === 'name') {
        const al = prefs.aliases[workspacePathKey(a.path)] || a.label;
        const bl = prefs.aliases[workspacePathKey(b.path)] || b.label;
        return al.localeCompare(bl, 'zh-CN');
      }
      const at = a.lastActivityAt ? Date.parse(a.lastActivityAt) : 0;
      const bt = b.lastActivityAt ? Date.parse(b.lastActivityAt) : 0;
      return bt - at;
    });
    return list;
  }, [filteredSessions, hiddenWsSet, pinnedWsSet, prefs.added, prefs.aliases, prefs.archiveFilter, prefs.pinned, prefs.sortMode, searchQuery]);

  const handleAddWorkspace = async () => {
    try {
      const result = await window.electron.directoryChooser();
      if (result.canceled || result.filePaths.length === 0) return;
      const selected = normalizeProjectPath(result.filePaths[0]);
      if (!selected) return;
      const key = workspacePathKey(selected);
      await window.electron.addRecentDir(selected).catch(() => false);
      updateWorkspacePrefs((prev) => ({
        ...prev,
        pinned: prev.pinned.some((p) => workspacePathKey(p) === key)
          ? prev.pinned
          : [selected, ...prev.pinned],
        added: prev.added.some((p) => workspacePathKey(p) === key)
          ? prev.added
          : [selected, ...prev.added],
        hidden: prev.hidden.filter((p) => workspacePathKey(p) !== key),
      }));
      toast.success(`已添加工作区：${getProjectLabel(selected)}`);
    } catch {
      toast.error('选择工作区目录失败');
    }
  };

  const handleNewChatInWorkspace = async (dir: string) => {
    try {
      if (dir) await window.electron.addRecentDir(dir).catch(() => false);
      await startNewSession(undefined, setView, dir);
    } catch {
      toast.error('新建会话失败');
    }
  };

  const setViewMode = (viewMode: WorkspaceViewMode) =>
    updateWorkspacePrefs((prev) => ({ ...prev, viewMode }));
  const setSortMode = (sortMode: WorkspaceSortMode) =>
    updateWorkspacePrefs((prev) => ({ ...prev, sortMode }));
  const setArchiveFilter = (archiveFilter: ArchiveFilterMode) =>
    updateWorkspacePrefs((prev) => ({ ...prev, archiveFilter }));

  const togglePinSession = (sessionId: string) =>
    updateWorkspacePrefs((prev) => ({
      ...prev,
      pinnedSessions: prev.pinnedSessions.includes(sessionId)
        ? prev.pinnedSessions.filter((id) => id !== sessionId)
        : [sessionId, ...prev.pinnedSessions],
    }));

  const toggleArchiveSession = (sessionId: string) =>
    updateWorkspacePrefs((prev) => ({
      ...prev,
      archivedSessions: prev.archivedSessions.includes(sessionId)
        ? prev.archivedSessions.filter((id) => id !== sessionId)
        : [...prev.archivedSessions, sessionId],
    }));

  const toggleUnreadSession = (sessionId: string) =>
    updateWorkspacePrefs((prev) => ({
      ...prev,
      unreadSessions: prev.unreadSessions.includes(sessionId)
        ? prev.unreadSessions.filter((id) => id !== sessionId)
        : [...prev.unreadSessions, sessionId],
    }));

  const handleForkSession = async (sessionId: string) => {
    try {
      const forkedId = await acpForkSession(sessionId);
      toast.success('已分叉新会话');
      fetchSessions();
      handleSessionClick(forkedId);
    } catch {
      toast.error('分叉会话失败');
    }
  };

  const handleExportSession = async (session: SessionListItem, format: 'markdown' | 'json') => {
    try {
      const data = await acpExportSession(session.id, format);
      const ext = format === 'markdown' ? 'md' : 'json';
      const mime = format === 'markdown' ? 'text/markdown;charset=utf-8' : 'application/json;charset=utf-8';
      downloadTextFile(`${safeFilename(session.name)}.${ext}`, data, mime);
      toast.success(`已导出为 ${format === 'markdown' ? 'Markdown' : 'JSON'}`);
    } catch {
      toast.error('导出对话失败');
    }
  };

  const handleCopySessionId = async (sessionId: string) => {
    try {
      await navigator.clipboard.writeText(sessionId);
      toast.success('已复制 Session ID');
    } catch {
      toast.error('复制失败');
    }
  };

  const handleDeleteSession = async (session: SessionListItem) => {
    const ok = window.confirm(`确定永久删除会话「${session.name || '未命名会话'}」吗？此操作不可撤销。`);
    if (!ok) return;
    try {
      await acpDeleteSession(session.id);
      window.dispatchEvent(
        new CustomEvent(AppEvents.SESSION_DELETED, { detail: { sessionId: session.id } })
      );
      toast.success('已删除会话');
      fetchSessions();
    } catch {
      toast.error('删除会话失败');
    }
  };

  const renderSessionRow = (session: SessionListItem) => (
    <SessionRow
      key={session.id}
      session={session}
      active={session.id === activeSessionId}
      isLiveVoiceActive={session.id === activeLiveVoiceSessionId}
      status={sessionStatuses.get(session.id)}
      isPinned={pinnedSessionSet.has(session.id)}
      isArchived={isSessionArchived(session)}
      isManualUnread={unreadSessionSet.has(session.id)}
      onClick={() => {
        clearUnread(session.id);
        handleSessionClick(session.id);
      }}
      onRenamed={fetchSessions}
      onTogglePin={() => togglePinSession(session.id)}
      onToggleArchive={() => toggleArchiveSession(session.id)}
      onToggleUnread={() => toggleUnreadSession(session.id)}
      onFork={() => void handleForkSession(session.id)}
      onExport={(fmt) => void handleExportSession(session, fmt)}
      onCopyId={() => void handleCopySessionId(session.id)}
      onDelete={() => void handleDeleteSession(session)}
    />
  );

  if (!isNavExpanded) {
    return (
      <motion.div
        ref={navFocusRef}
        tabIndex={-1}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.15 }}
        className="bg-background-primary outline-none flex flex-col items-center h-full"
      >
        <div className="h-[48px] flex-shrink-0 no-drag" />

        <div className="px-1.5 flex flex-col items-center gap-1 flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
          {visibleItems.map((item) => (
            <NavRow
              key={item.id}
              item={item}
              active={isActive(item.path)}
              onClick={() => handleNavClick(item.path)}
              collapsed
            />
          ))}
        </div>

        <div className="px-1.5 pt-2 pb-2 w-full flex justify-center border-t border-border-secondary">
          <NavRow
            item={SETTINGS_NAV_ITEM}
            active={isActive(SETTINGS_NAV_ITEM.path)}
            onClick={() => handleNavClick(SETTINGS_NAV_ITEM.path)}
            collapsed
          />
        </div>
      </motion.div>
    );
  }

  return (
    <motion.div
      ref={navFocusRef}
      tabIndex={-1}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.15 }}
      className="bg-background-primary outline-none flex flex-col h-full"
    >
      <div className="h-[48px] no-drag" />

      <div className="px-2 flex flex-col gap-0.5">
        {visibleItems.map((item) => (
          <NavRow
            key={item.id}
            item={item}
            active={isActive(item.path)}
            onClick={() => handleNavClick(item.path)}
          />
        ))}
      </div>

      <div className="flex-1 min-h-0 flex flex-col mt-3">
        <div className="flex items-center justify-between px-3 py-1">
          <button
            onClick={() => setIsChatsExpanded((v) => !v)}
            className="flex items-center gap-1 text-xs font-semibold text-text-secondary hover:text-text-primary transition-colors"
          >
            {isChatsExpanded ? (
              <ChevronDown className="w-3 h-3" />
            ) : (
              <ChevronRight className="w-3 h-3" />
            )}
            <span>工作区</span>
          </button>

          <div className="flex items-center gap-0.5 no-drag">
            <button
              onClick={() => {
                setSearchOpen((v) => {
                  if (v) setSearchQuery('');
                  return !v;
                });
              }}
              className={cn(
                'p-1 rounded-md transition-colors',
                searchOpen
                  ? 'bg-background-tertiary text-text-primary'
                  : 'text-text-tertiary hover:text-text-primary hover:bg-background-tertiary/60'
              )}
              title="搜索会话名称"
              aria-label="搜索会话名称"
            >
              <Search className="w-3.5 h-3.5" />
            </button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className="p-1 rounded-md text-text-tertiary hover:text-text-primary hover:bg-background-tertiary/60 transition-colors"
                  title="显示与筛选"
                  aria-label="显示与筛选"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="bottom" align="start" className="w-52">
                <DropdownMenuLabel className="text-[11px] font-medium text-text-tertiary">
                  分组方式
                </DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => setViewMode('workspace')}>
                  <Folder className="w-4 h-4" />
                  <span className="flex-1">按工作区</span>
                  {prefs.viewMode === 'workspace' && <Check className="w-4 h-4" />}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setViewMode('flat')}>
                  <List className="w-4 h-4" />
                  <span className="flex-1">单列表</span>
                  {prefs.viewMode === 'flat' && <Check className="w-4 h-4" />}
                </DropdownMenuItem>

                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-[11px] font-medium text-text-tertiary">
                  排序方式
                </DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => setSortMode('recent')}>
                  <span className="flex-1 pl-1">最近更新</span>
                  {prefs.sortMode === 'recent' && <Check className="w-4 h-4" />}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setSortMode('name')}>
                  <span className="flex-1 pl-1">按名称</span>
                  {prefs.sortMode === 'name' && <Check className="w-4 h-4" />}
                </DropdownMenuItem>

                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-[11px] font-medium text-text-tertiary">
                  筛选会话
                </DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => setArchiveFilter('hide')}>
                  <span className="flex-1 pl-1">隐藏已归档</span>
                  {prefs.archiveFilter === 'hide' && <Check className="w-4 h-4" />}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setArchiveFilter('all')}>
                  <span className="flex-1 pl-1">全部对话（显示已归档）</span>
                  {prefs.archiveFilter === 'all' && <Check className="w-4 h-4" />}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setArchiveFilter('only')}>
                  <span className="flex-1 pl-1">仅显示已归档</span>
                  {prefs.archiveFilter === 'only' && <Check className="w-4 h-4" />}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <button
              onClick={() => void handleAddWorkspace()}
              className="p-1 rounded-md text-text-tertiary hover:text-text-primary hover:bg-background-tertiary/60 transition-colors"
              title="添加工作区"
              aria-label="添加工作区"
            >
              <FolderPlus className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {isChatsExpanded && searchOpen && (
          <div className="px-2.5 pb-1.5">
            <div className="flex items-center gap-1.5 rounded-full border border-border-default bg-background-primary px-2.5 py-1">
              <Search className="w-3.5 h-3.5 text-text-tertiary flex-shrink-0" />
              <input
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索会话名称"
                className="w-full bg-transparent text-xs text-text-primary placeholder:text-text-tertiary outline-none"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="text-text-tertiary hover:text-text-primary"
                  aria-label="清除搜索"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        {isChatsExpanded && (
          <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-2 mt-0.5">
            {isLoadingSessions && recentSessions.length === 0 ? (
              <div className="px-3 py-2 text-xs text-text-secondary">
                {intl.formatMessage(i18n.loadingChats)}
              </div>
            ) : prefs.viewMode === 'flat' ? (
              filteredSessions.length === 0 ? (
                <div className="px-3 py-2 text-xs text-text-secondary">
                  {searchQuery.trim()
                    ? '没有匹配的会话'
                    : prefs.archiveFilter === 'only'
                      ? '暂无已归档会话'
                      : intl.formatMessage(i18n.noChats)}
                </div>
              ) : (
                <div className="flex flex-col gap-0.5">{filteredSessions.map(renderSessionRow)}</div>
              )
            ) : workspaceGroups.length === 0 ? (
              <div className="px-3 py-2 text-xs text-text-secondary">
                {searchQuery.trim()
                  ? '没有匹配的会话'
                  : prefs.archiveFilter === 'only'
                    ? '暂无已归档会话'
                    : intl.formatMessage(i18n.noChats)}
              </div>
            ) : (
              workspaceGroups.map((group) => {
                const key = workspacePathKey(group.path) || '__unknown__';
                const isCollapsed = collapsedProjects.has(key);
                const isPinned = pinnedWsSet.has(key);
                const displayLabel = prefs.aliases[key] || group.label;

                return (
                  <div key={key} className="mb-1">
                    <WorkspaceHeaderRow
                      group={group}
                      displayLabel={displayLabel}
                      isCollapsed={isCollapsed}
                      isPinned={isPinned}
                      onToggleCollapse={() => toggleProjectCollapsed(key)}
                      onNewChat={() => void handleNewChatInWorkspace(group.path)}
                      onRename={(newLabel) =>
                        updateWorkspacePrefs((prev) => {
                          const aliases = { ...prev.aliases };
                          if (newLabel) aliases[key] = newLabel;
                          else delete aliases[key];
                          return { ...prev, aliases };
                        })
                      }
                      onOpenExplorer={() => {
                        if (group.path) {
                          void window.electron.openDirectoryInExplorer(group.path);
                        }
                      }}
                      onTogglePin={() =>
                        updateWorkspacePrefs((prev) => ({
                          ...prev,
                          pinned: prev.pinned.some((p) => workspacePathKey(p) === key)
                            ? prev.pinned.filter((p) => workspacePathKey(p) !== key)
                            : group.path
                              ? [group.path, ...prev.pinned]
                              : prev.pinned,
                        }))
                      }
                      onArchiveAll={() => {
                        const ids = group.sessions.map((s) => s.id);
                        if (ids.length === 0) return;
                        updateWorkspacePrefs((prev) => ({
                          ...prev,
                          archivedSessions: Array.from(new Set([...prev.archivedSessions, ...ids])),
                        }));
                        toast.success(`已归档 ${ids.length} 个会话`);
                      }}
                      onRemoveWorkspace={() =>
                        updateWorkspacePrefs((prev) => ({
                          ...prev,
                          pinned: prev.pinned.filter((p) => workspacePathKey(p) !== key),
                          added: prev.added.filter((p) => workspacePathKey(p) !== key),
                          hidden:
                            group.path && !prev.hidden.some((p) => workspacePathKey(p) === key)
                              ? [...prev.hidden, group.path]
                              : prev.hidden,
                        }))
                      }
                    />
                    {!isCollapsed && group.sessions.length > 0 && (
                      <div className="pl-3 flex flex-col gap-0.5 mt-0.5">
                        {group.sessions.map(renderSessionRow)}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      <div className="px-2 pt-2 pb-2 border-t border-border-secondary">
        <NavRow
          item={SETTINGS_NAV_ITEM}
          active={isActive(SETTINGS_NAV_ITEM.path)}
          onClick={() => handleNavClick(SETTINGS_NAV_ITEM.path)}
        />
      </div>
    </motion.div>
  );
};
