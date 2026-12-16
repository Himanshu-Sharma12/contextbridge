import { useCallback, useEffect, useRef, useState } from 'react';
import type { SearchResultDto } from '@contextbridge/shared-types';
import { useGlobalSearch } from './useGlobalSearch';

type ResultType = SearchResultDto['type'];

const TYPE_LABELS: Record<ResultType, string> = {
  memory: 'Memory',
  project: 'Project',
  document: 'Document',
};

const TYPE_ICONS: Record<ResultType, string> = {
  memory: '🧠',
  project: '📁',
  document: '📄',
};

export function GlobalSearchOverlay() {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const { data: results, isLoading } = useGlobalSearch({ q: query, limit: 10 }, open && query.length > 0);

  const items = results?.items ?? [];

  // Close on Escape, open on Cmd+K / Ctrl+K
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if ((event.metaKey || event.ctrlKey) && event.key === 'k') {
        event.preventDefault();
        setOpen(true);
        setQuery('');
        setHighlightedIndex(-1);
      }
      if (open && event.key === 'Escape') {
        setOpen(false);
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  // Focus input when opening
  useEffect(() => {
    if (open && inputRef.current) {
      inputRef.current.focus();
    }
  }, [open]);

  // Reset highlight when query changes
  useEffect(() => {
    setHighlightedIndex(-1);
  }, [query]);

  const handleInputChange = (event: React.ChangeEvent<HTMLInputElement>): void => {
    setQuery(event.target.value);
    setHighlightedIndex(-1);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Escape') {
      setOpen(false);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlightedIndex((prev) => Math.min(prev + 1, items.length - 1));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlightedIndex((prev) => Math.max(prev - 1, -1));
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const selected = items[highlightedIndex];
      if (selected) {
        window.location.href = selected.url;
      }
      setOpen(false);
    }
  };

  const handleResultClick = (url: string): void => {
    window.location.href = url;
    setOpen(false);
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm"
        onClick={() => setOpen(false)}
        aria-hidden="true"
      />

      {/* Panel */}
      <div
        className="relative mt-20 w-full max-w-2xl bg-surface border border-border rounded-xl shadow-2xl dark:bg-surface"
        role="dialog"
        aria-modal="true"
        aria-label="Global search"
      >
        <div className="px-6 py-4 border-b border-border">
          <div className="flex items-center gap-2">
            <span className="text-accent">{TYPE_ICONS.memory}</span>
            <h2 className="text-sm font-semibold text-ink tracking-tight">Global search</h2>
          </div>
          <p className="text-[12px] text-muted mt-1">
            Search memories, projects, and documents. {open ? 'Use ↑/↓ to navigate, Enter to open, Esc to close.' : ''}
          </p>
        </div>

        <div className="p-4">
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            autoFocus
            placeholder="Type to search…"
            className="w-full px-4 py-2.5 text-sm text-ink bg-canvas border border-border rounded-lg focus:ring-2 focus:ring-accent/40 outline-none dark:bg-surface"
          />
          {isLoading && (
            <p className="text-[12px] text-muted mt-2">Searching…</p>
          )}
        </div>

        {query.length > 0 && (
          <div className="border-t border-border">
            {items.length === 0 ? (
              <div className="px-6 py-4 text-center text-muted text-sm">
                No results for “{query}”
              </div>
            ) : (
              <ul className="divide-y divide-border">
                {items.map((item, idx) => (
                  <li
                    key={`${item.type}:${item.id}`}
                    onClick={() => handleResultClick(item.url)}
                    onMouseEnter={() => setHighlightedIndex(idx)}
                    className={`px-6 py-3 cursor-pointer transition-colors ${
                      highlightedIndex === idx
                        ? 'bg-accent/10'
                        : 'hover:bg-canvas/50 dark:hover:bg-surface/50'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <span className="text-sm shrink-0">{TYPE_ICONS[item.type]}</span>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className="text-xs font-semibold text-accent uppercase tracking-wider"
                          >
                            {TYPE_LABELS[item.type]}
                          </span>
                          {item.scope === 'project' && (
                            <span className="text-[10px] font-semibold text-muted uppercase tracking-tighter">
                              project
                            </span>
                          )}
                        </div>
                        <h3
                          className="text-sm font-medium text-ink truncate"
                          title={item.title}
                        >
                          {item.title}
                        </h3>
                        {item.snippet && (
                          <p className="text-[12px] text-muted mt-0.5 truncate">
                            {item.snippet}
                          </p>
                        )}
                      </div>
                      <span className="text-xs text-muted text-right shrink-0">
                        {new Date(item.updatedAt).toLocaleDateString()}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <div className="px-6 py-2 text-[11px] text-muted border-t border-border">
              {items.length} result{items.length !== 1 ? 's' : ''}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
