import { normalizeProjectPath } from './projectSessions';

export type WorkspaceViewMode = 'workspace' | 'flat';
export type WorkspaceSortMode = 'recent' | 'name';
export type ArchiveFilterMode = 'hide' | 'all' | 'only';

export interface WorkspacePreferences {
  pinned: string[];
  hidden: string[];
  added: string[];
  aliases: Record<string, string>;
  pinnedSessions: string[];
  archivedSessions: string[];
  unreadSessions: string[];
  viewMode: WorkspaceViewMode;
  sortMode: WorkspaceSortMode;
  archiveFilter: ArchiveFilterMode;
}

const STORAGE_KEY = 'thkai3d.workspaces.v1';
export const WORKSPACE_STORE_EVENT = 'thkai3d:workspaces-changed';

const DEFAULT_PREFS: WorkspacePreferences = {
  pinned: [],
  hidden: [],
  added: [],
  aliases: {},
  pinnedSessions: [],
  archivedSessions: [],
  unreadSessions: [],
  viewMode: 'workspace',
  sortMode: 'recent',
  archiveFilter: 'hide',
};

export function workspacePathKey(dir: string): string {
  return normalizeProjectPath(dir).toLowerCase();
}

export function loadWorkspacePrefs(): WorkspacePreferences {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<WorkspacePreferences>;
    return {
      pinned: Array.isArray(parsed.pinned) ? parsed.pinned : [],
      hidden: Array.isArray(parsed.hidden) ? parsed.hidden : [],
      added: Array.isArray(parsed.added) ? parsed.added : [],
      aliases: parsed.aliases && typeof parsed.aliases === 'object' ? parsed.aliases : {},
      pinnedSessions: Array.isArray(parsed.pinnedSessions) ? parsed.pinnedSessions : [],
      archivedSessions: Array.isArray(parsed.archivedSessions) ? parsed.archivedSessions : [],
      unreadSessions: Array.isArray(parsed.unreadSessions) ? parsed.unreadSessions : [],
      viewMode: parsed.viewMode === 'flat' ? 'flat' : 'workspace',
      sortMode: parsed.sortMode === 'name' ? 'name' : 'recent',
      archiveFilter:
        parsed.archiveFilter === 'all' || parsed.archiveFilter === 'only'
          ? parsed.archiveFilter
          : 'hide',
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveWorkspacePrefs(prefs: WorkspacePreferences): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    window.dispatchEvent(new CustomEvent(WORKSPACE_STORE_EVENT));
  } catch {
    // Ignore storage quota / privacy errors
  }
}

export function updateWorkspacePrefs(
  updater: (prev: WorkspacePreferences) => WorkspacePreferences
): WorkspacePreferences {
  const next = updater(loadWorkspacePrefs());
  saveWorkspacePrefs(next);
  return next;
}
