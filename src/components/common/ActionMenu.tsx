/**
 * Reusable dropdown action menu component for toolbars and table headers.
 * Supports grouped sections, semantic color tones, badges, Escape key closing,
 * and automatic dismissal when clicking outside the menu container.
 */
import React, { useState, useRef, useEffect } from 'react';
import { ChevronDown } from 'lucide-react';

/** Configuration for a single clickable entry inside an ActionMenu dropdown. */
export interface ActionMenuItem {
  id: string;
  label: string;
  description?: string;
  icon?: React.ReactNode;
  badge?: string;
  section?: string;
  tone?: 'default' | 'accent' | 'success' | 'danger';
  disabled?: boolean;
  onClick: () => void;
}

/** Props controlling the ActionMenu trigger button, items list, and alignment. */
interface ActionMenuProps {
  label: string;
  icon?: React.ReactNode;
  items: ActionMenuItem[];
  variant?: 'dark' | 'outline' | 'soft';
  align?: 'left' | 'center' | 'right';
  className?: string;
}

/**
 * Renders a compact button that toggles a sectioned dropdown menu of actions,
 * automatically adjusting horizontal alignment so options are never clipped off-screen.
 */
export const ActionMenu: React.FC<ActionMenuProps> = ({
  label,
  icon,
  items,
  variant = 'outline',
  align = 'center',
  className = '',
}) => {
  // Dropdown open state, computed safe alignment, and wrapper ref used to detect outside clicks
  const [open, setOpen] = useState(false);
  const [safeAlign, setSafeAlign] = useState<'left' | 'center' | 'right'>(align);
  const containerRef = useRef<HTMLDivElement>(null);

  // Dynamically check viewport boundaries whenever the menu opens so options are never clipped
  useEffect(() => {
    if (!open || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const menuWidth = 288; // w-72
    const vw = window.innerWidth || 1280;

    if (align === 'right') {
      if (rect.right - menuWidth < 16) {
        setSafeAlign('left');
      } else {
        setSafeAlign('right');
      }
    } else if (align === 'left') {
      if (rect.left + menuWidth > vw - 16) {
        setSafeAlign('right');
      } else {
        setSafeAlign('left');
      }
    } else {
      const centerLeft = rect.left + rect.width / 2 - menuWidth / 2;
      const centerRight = rect.left + rect.width / 2 + menuWidth / 2;
      if (centerLeft < 16) {
        setSafeAlign('left');
      } else if (centerRight > vw - 16) {
        setSafeAlign('right');
      } else {
        setSafeAlign('center');
      }
    }
  }, [open, align]);

  // Attach outside-click and Escape-key listeners while the menu is open
  useEffect(() => {
    if (!open) return;
    // Close dropdown if the user clicks anywhere outside this menu container
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    // Close dropdown when pressing the Escape key
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  // Select visual styling classes for the trigger button based on variant
  const triggerStyles =
    variant === 'dark'
      ? 'bg-slate-900 hover:bg-slate-800 text-white border border-slate-900 shadow-xs'
      : variant === 'soft'
      ? 'bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200'
      : 'bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 shadow-xs';

  // Group items preserving section order
  const sections: Array<{ title?: string; entries: ActionMenuItem[] }> = [];
  items.forEach(item => {
    const last = sections[sections.length - 1];
    if (!last || last.title !== item.section) {
      sections.push({ title: item.section, entries: [item] });
    } else {
      last.entries.push(item);
    }
  });

  return (
    <div ref={containerRef} className={`relative inline-block ${className}`}>
      {/* Dropdown Trigger Button */}
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(prev => !prev)}
        className={`h-9 inline-flex items-center gap-2 px-3.5 rounded-xl text-xs font-semibold transition-all cursor-pointer select-none ${triggerStyles}`}
      >
        {icon && <span className="shrink-0 flex items-center">{icon}</span>}
        <span className="whitespace-nowrap">{label}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          } ${variant === 'dark' ? 'text-slate-300' : 'text-slate-400'}`}
        />
      </button>

      {/* Sectioned Dropdown Menu Panel */}
      {open && (
        <div
          role="menu"
          className={`absolute z-50 mt-2 w-72 max-w-[90vw] rounded-2xl bg-white border border-slate-200/90 shadow-xl ring-1 ring-slate-900/5 py-1.5 ${
            safeAlign === 'left'
              ? 'left-0'
              : safeAlign === 'center'
              ? 'left-1/2 -translate-x-1/2'
              : 'right-0'
          }`}
        >
          {sections.map((sec, secIdx) => (
            <div
              key={`${sec.title || 'group'}-${secIdx}`}
              className={secIdx > 0 ? 'mt-1 pt-1 border-t border-slate-100' : ''}
            >
              {sec.title && (
                <div className="px-3.5 pt-1.5 pb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  {sec.title}
                </div>
              )}
              {sec.entries.map(item => {
                const toneClass =
                  item.tone === 'danger'
                    ? 'text-rose-700 hover:bg-rose-50'
                    : item.tone === 'success'
                    ? 'text-emerald-800 hover:bg-emerald-50'
                    : item.tone === 'accent'
                    ? 'text-indigo-800 hover:bg-indigo-50'
                    : 'text-slate-700 hover:bg-slate-50';

                return (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    disabled={item.disabled}
                    onClick={() => {
                      setOpen(false);
                      item.onClick();
                    }}
                    className={`w-full text-left px-3.5 py-2 flex items-start justify-between gap-2.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${toneClass}`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      {item.icon && <span className="mt-0.5 shrink-0">{item.icon}</span>}
                      <div className="min-w-0">
                        <div className="text-xs font-semibold leading-snug">{item.label}</div>
                        {item.description && (
                          <div className="text-[10px] text-slate-400 leading-tight mt-0.5">
                            {item.description}
                          </div>
                        )}
                      </div>
                    </div>
                    {item.badge && (
                      <span className="shrink-0 px-1.5 py-0.5 rounded-md text-[9px] font-mono font-bold bg-slate-100 text-slate-600 border border-slate-200">
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
