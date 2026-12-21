import React, { useEffect, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { MainPanelLayout } from './Layout/MainPanelLayout';
import { BRAND } from '../brand.generated';

export interface CadExample {
  name: string;
  title: string;
  description: string;
}

export interface CadNotice {
  id: string;
  kind: 'disconnected' | 'reconnected' | 'new_connection';
  text: string;
  instanceId: string;
}

export interface CadConnectionRow {
  id: string;
  spec: string;
  cadType: string;
  cadLabel: string;
  pid: number | null;
  background: boolean;
  state: 'connected' | 'connecting' | 'disconnected';
  title: string;
  modelName: string | null;
  modelPath: string | null;
  moduleCount: number | null;
  toolCount: number;
  examples: CadExample[];
  lastError: string | null;
}

export interface CadSnapshot {
  connections: CadConnectionRow[];
  selectedId: string | null;
  notices: CadNotice[];
}

export interface ThkCadApi {
  getSnapshot: () => Promise<CadSnapshot>;
  refresh: () => Promise<CadSnapshot>;
  connect: (id: string) => Promise<CadSnapshot>;
  disconnect: (id: string) => Promise<CadSnapshot>;
  select: (id: string | null) => Promise<CadSnapshot>;
  dismissNotice: (id: string) => Promise<CadSnapshot>;
}

declare global {
  interface Window {
    thkCad?: ThkCadApi;
  }
}

function cadIconFor(cadType: string): string {
  return BRAND.cadIcons?.[cadType] || BRAND.cadIcons?.creo || BRAND.headerLogoMark;
}

function stateLabel(state: CadConnectionRow['state']): string {
  if (state === 'connected') return '连接成功';
  if (state === 'connecting') return '连接中…';
  return '已断开';
}

export const CadConnectionsView: React.FC = () => {
  const [snapshot, setSnapshot] = useState<CadSnapshot>({
    connections: [],
    selectedId: null,
    notices: [],
  });
  const [loading, setLoading] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);

  const loadSnapshot = async () => {
    if (!window.thkCad) return;
    try {
      setSnapshot(await window.thkCad.getSnapshot());
    } catch {
      // Ignore transient IPC errors
    }
  };

  const handleRefresh = async () => {
    if (!window.thkCad) return;
    setLoading(true);
    try {
      setSnapshot(await window.thkCad.refresh());
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSnapshot();
    const timer = setInterval(() => void loadSnapshot(), 1500);
    return () => clearInterval(timer);
  }, []);

  const detail = snapshot.connections.find((c) => c.id === detailId) || null;

  const handleConnect = async (id: string) => {
    if (!window.thkCad) return;
    setSnapshot(await window.thkCad.connect(id));
  };

  const handleDisconnect = async (id: string) => {
    if (!window.thkCad) return;
    setSnapshot(await window.thkCad.disconnect(id));
  };

  return (
    <MainPanelLayout>
      <div className="w-full max-w-6xl mx-auto px-8 py-8 space-y-6">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-3xl font-semibold text-text-default tracking-tight">连接</h1>
            <p className="text-sm text-text-muted mt-1.5">
              自动发现并连接 CAD AI 实例，包含后台 AI 服务
            </p>
          </div>
          <button
            onClick={handleRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg border border-border-default bg-background-primary text-sm text-text-default hover:bg-background-secondary transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
        </div>

        <div className="space-y-3">
          {snapshot.connections.length === 0 ? (
            <div className="rounded-2xl border border-border-default bg-background-secondary px-6 py-8 text-sm text-text-muted text-center">
              暂未检测到在线 CAD AI 实例，请启动 CAD 插件后点击“刷新”。
            </div>
          ) : (
            snapshot.connections.map((conn) => (
              <div
                key={conn.id}
                onClick={() => setDetailId(conn.id)}
                className="flex items-center justify-between rounded-2xl border border-border-default bg-background-primary px-6 py-5 hover:border-border-strong transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-5">
                  <img
                    src={cadIconFor(conn.cadType)}
                    alt={conn.cadLabel}
                    className="size-11 object-contain shrink-0"
                  />
                  <div>
                    <div className="text-lg font-semibold text-text-default leading-snug">
                      {conn.title}
                    </div>
                    {conn.state === 'connected' && conn.moduleCount !== null && (
                      <div className="text-sm text-text-muted mt-0.5">
                        当前启用的 AI 模块数量 {conn.moduleCount}
                      </div>
                    )}
                    {conn.background && (
                      <div className="text-xs text-text-muted mt-0.5">后台 sbx 服务</div>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2 text-sm text-text-default shrink-0">
                  <span
                    className={`size-2 rounded-full ${
                      conn.state === 'connected'
                        ? 'bg-[#34c759]'
                        : conn.state === 'connecting'
                          ? 'bg-amber-400'
                          : 'bg-gray-400'
                    }`}
                  />
                  <span>{stateLabel(conn.state)}</span>
                </div>
              </div>
            ))
          )}
        </div>

        {detail && (
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/35 p-4"
            onClick={() => setDetailId(null)}
          >
            <div
              className="w-full max-w-[680px] rounded-2xl bg-background-primary border border-border-default shadow-2xl overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-6 py-4 border-b border-border-default">
                <span className="text-xl font-semibold text-text-default">{detail.title}</span>
                <button
                  onClick={() => setDetailId(null)}
                  className="p-1 rounded-md text-text-muted hover:text-text-default hover:bg-background-secondary cursor-pointer"
                  aria-label="关闭"
                >
                  <X className="size-5" />
                </button>
              </div>

              <div className="px-8 py-8 flex flex-col items-center text-center">
                <div className="flex items-center gap-4 mb-5">
                  {BRAND.headerLogoMark && (
                    <img
                      src={BRAND.headerLogoMark}
                      alt={BRAND.productName}
                      className="size-12 object-contain"
                    />
                  )}
                  <span className="text-text-muted text-xl tracking-widest select-none">•••</span>
                  <img
                    src={cadIconFor(detail.cadType)}
                    alt={detail.cadLabel}
                    className="size-12 object-contain"
                  />
                </div>

                <h2 className="text-2xl font-semibold text-text-default">
                  {stateLabel(detail.state)} {detail.title}
                </h2>
                {detail.state === 'connected' && detail.moduleCount !== null && (
                  <p className="text-sm text-text-muted mt-2">
                    当前启用的 AI 模块数量 {detail.moduleCount}
                  </p>
                )}
                <p className="text-base text-text-secondary mt-3">
                  {BRAND.connectionSlogan || '你说我听，你写我看，和森科一起设计未来'}
                </p>

                <div className="mt-6">
                  {detail.state === 'connected' ? (
                    <button
                      onClick={() => handleDisconnect(detail.id)}
                      className="px-6 py-2.5 rounded-xl bg-[#141414] text-white text-sm font-medium hover:bg-[#2a2a2a] transition-colors cursor-pointer"
                    >
                      断开连接
                    </button>
                  ) : (
                    <button
                      onClick={() => handleConnect(detail.id)}
                      className="px-6 py-2.5 rounded-xl bg-[#141414] text-white text-sm font-medium hover:bg-[#2a2a2a] transition-colors cursor-pointer"
                    >
                      连接
                    </button>
                  )}
                </div>

                {detail.state === 'connected' && detail.examples.length > 0 && (
                  <div className="w-full text-left mt-8">
                    <div className="text-sm font-medium text-text-default mb-3">试试这样用</div>
                    <div className="space-y-2.5">
                      {detail.examples.map((ex) => (
                        <div
                          key={ex.name}
                          className="rounded-xl bg-background-secondary px-4 py-3 text-sm text-text-default leading-relaxed"
                          title={ex.name}
                        >
                          {ex.description || ex.title}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </MainPanelLayout>
  );
};

export default CadConnectionsView;
