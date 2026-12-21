import { useEffect, useRef, useState } from 'react';
import { Link2Off } from 'lucide-react';
import { defineMessages, useIntl } from '../i18n';
import { getInitialWorkingDir } from '../utils/workingDir';
import { BRAND } from '../brand.generated';
import type { CadSnapshot } from './CadConnectionsView';

const messages = defineMessages({
  placeholder: {
    id: 'launcher.placeholder',
    defaultMessage: 'Ask goose anything...',
  },
});

export default function LauncherView() {
  const [query, setQuery] = useState('');
  const [snapshot, setSnapshot] = useState<CadSnapshot>({
    connections: [],
    selectedId: null,
    notices: [],
  });
  const inputRef = useRef<HTMLInputElement>(null);
  const intl = useIntl();

  useEffect(() => {
    const refresh = async () => {
      if (!window.thkCad) return;
      try {
        setSnapshot(await window.thkCad.getSnapshot());
      } catch {
        // Ignore transient IPC errors
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, []);

  const active =
    snapshot.connections.find(
      (c) => c.id === snapshot.selectedId && !c.background && c.state === 'connected'
    ) || null;
  const cadIcon = active
    ? BRAND.cadIcons?.[active.cadType] || BRAND.cadIcons?.creo || BRAND.headerLogoMark
    : '';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (query.trim()) {
      const initialMessage = query;
      setQuery('');
      window.electron.createChatWindow({ query: initialMessage, dir: getInitialWorkingDir() });
      setTimeout(() => {
        window.electron.closeWindow();
      }, 200);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Close on Escape
    if (e.key === 'Escape') {
      window.electron.closeWindow();
    }
  };

  return (
    <div className="h-screen w-screen flex bg-transparent overflow-hidden">
      <form
        onSubmit={handleSubmit}
        className="w-full h-full flex items-center bg-background-primary/95 backdrop-blur-lg shadow-2xl border border-border-primary px-6 gap-3"
      >
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          className="flex-1 min-w-0 h-full bg-transparent text-text-primary text-xl outline-none placeholder:text-text-secondary"
          placeholder={intl.formatMessage(messages.placeholder)}
          autoFocus
        />
        {window.thkCad && (
          <div
            className="shrink-0 inline-flex items-center gap-1.5 rounded-full border border-border-default bg-background-secondary px-2.5 py-1 text-xs text-text-secondary max-w-[180px]"
            title={active ? `${active.cadLabel} · PID ${active.pid ?? ''}` : '无 CAD 连接'}
          >
            {active ? (
              <>
                {cadIcon && <img src={cadIcon} alt={active.cadLabel} className="size-3.5 object-contain" />}
                <span className="size-1.5 rounded-full bg-[#34c759] shrink-0" />
                <span className="truncate font-medium text-text-default">{active.title}</span>
              </>
            ) : (
              <>
                <Link2Off className="size-3.5 shrink-0" />
                <span>无连接</span>
              </>
            )}
          </div>
        )}
      </form>
    </div>
  );
}
