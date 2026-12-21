import React, { useEffect, useState } from 'react';
import { ChevronDown, Link2Off, X } from 'lucide-react';
import { BRAND } from '../brand.generated';
import type { CadSnapshot } from './CadConnectionsView';

function cadIconFor(cadType: string): string {
  return BRAND.cadIcons?.[cadType] || BRAND.cadIcons?.creo || BRAND.headerLogoMark;
}

export const CadChatBar: React.FC = () => {
  const [snapshot, setSnapshot] = useState<CadSnapshot>({
    connections: [],
    selectedId: null,
    notices: [],
  });
  const [open, setOpen] = useState(false);

  const loadSnapshot = async () => {
    if (!window.thkCad) return;
    try {
      setSnapshot(await window.thkCad.getSnapshot());
    } catch {
      // Ignore transient IPC errors
    }
  };

  useEffect(() => {
    void loadSnapshot();
    const timer = setInterval(() => void loadSnapshot(), 1500);
    return () => clearInterval(timer);
  }, []);

  if (!window.thkCad) return null;

  const foreground = snapshot.connections.filter((c) => !c.background && c.state === 'connected');
  const active = foreground.find((c) => c.id === snapshot.selectedId) || null;

  const handleSelect = async (id: string | null) => {
    if (!window.thkCad) return;
    setSnapshot(await window.thkCad.select(id));
    setOpen(false);
  };

  const handleDismiss = async (noticeId: string) => {
    if (!window.thkCad) return;
    setSnapshot(await window.thkCad.dismissNotice(noticeId));
  };

  return (
    <div className="px-6 pt-1 pb-1.5 space-y-1.5">
      <div className="flex justify-end relative">
        <button
          onClick={() => {
            void loadSnapshot();
            setOpen((v) => !v);
          }}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs text-text-default hover:bg-background-secondary transition-colors cursor-pointer"
          title={active ? `${active.cadLabel} · PID ${active.pid ?? ''}` : '无 CAD 连接'}
        >
          {active ? (
            <>
              <img
                src={cadIconFor(active.cadType)}
                alt={active.cadLabel}
                className="size-4 object-contain"
              />
              <span className="size-2 rounded-full bg-[#34c759]" />
              <span className="font-medium max-w-[180px] truncate">{active.title}</span>
            </>
          ) : (
            <>
              <Link2Off className="size-3.5 text-text-muted" />
              <span className="text-text-muted">无连接</span>
            </>
          )}
          <ChevronDown className="size-3 text-text-muted" />
        </button>

        {open && (
          <div className="absolute right-0 bottom-8 z-50 min-w-[220px] rounded-xl border border-border-default bg-background-primary shadow-lg p-1.5">
            {foreground.length === 0 ? (
              <div className="px-3 py-2 text-xs text-text-muted">无在线前台 CAD 连接</div>
            ) : (
              foreground.map((item) => (
                <button
                  key={item.id}
                  onClick={() => handleSelect(item.id)}
                  className={`flex items-center gap-2 w-full text-left px-2.5 py-2 rounded-lg text-xs cursor-pointer ${
                    item.id === snapshot.selectedId
                      ? 'bg-green-500/10 font-medium text-text-default'
                      : 'hover:bg-background-secondary text-text-default'
                  }`}
                >
                  <img
                    src={cadIconFor(item.cadType)}
                    alt={item.cadLabel}
                    className="size-4 object-contain"
                  />
                  <span className="size-2 rounded-full bg-[#34c759]" />
                  <span className="truncate">{item.title}</span>
                </button>
              ))
            )}
            <button
              onClick={() => handleSelect(null)}
              className="w-full text-left px-2.5 py-2 mt-1 border-t border-border-default text-xs text-text-muted hover:bg-background-secondary rounded-b-lg cursor-pointer"
            >
              无连接
            </button>
          </div>
        )}
      </div>

      {snapshot.notices.map((notice) => {
        const style =
          notice.kind === 'disconnected'
            ? 'border-l-[#f59e0b] bg-[#fef9e7] text-[#3d3318]'
            : notice.kind === 'reconnected'
              ? 'border-l-[#16a34a] bg-[#ecfdf3] text-[#14532d]'
              : 'border-l-[#2563eb] bg-[#eff6ff] text-[#1e3a8a]';
        return (
          <div
            key={notice.id}
            className={`flex items-center justify-between gap-3 rounded-r-lg border-l-[3px] px-3 py-2 text-xs ${style}`}
          >
            <span>{notice.text}</span>
            <button
              onClick={() => handleDismiss(notice.id)}
              className="opacity-65 hover:opacity-100 cursor-pointer shrink-0"
              aria-label="关闭提示"
            >
              <X className="size-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
