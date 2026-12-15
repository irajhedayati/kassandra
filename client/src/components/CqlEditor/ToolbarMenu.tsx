/**
 * The "⋯" menu that holds the CQL editor toolbar's items when it is too
 * narrow to show them inline. Buttons become menu items; switches become
 * checkbox items (a check when on, blank when off); selectors become
 * submenus whose options are radio items.
 *
 * The menu and its submenus are rendered in a portal with fixed positioning,
 * above everything (the main pane clips its overflow, and the sidebar sits
 * next to it). A submenu opens to the left of the menu (it sits at the right
 * edge), or to the right when there is no room on the left; both are kept
 * inside the window. Scrolling or resizing the window closes the menu, which
 * would otherwise drift from its button.
 *
 * Keyboard: Up/Down move between items, Right/Enter/Space open a submenu,
 * Left or Esc close it, Esc closes the menu and returns focus to the button.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

export type ToolbarMenuItem =
  | {
      kind: 'action';
      label: string;
      onSelect: () => void;
      disabled?: boolean;
      title?: string;
      className?: string;
    }
  | {
      kind: 'toggle';
      label: string;
      checked: boolean;
      onChange: (checked: boolean) => void;
      title?: string;
      className?: string;
    }
  | {
      kind: 'choice';
      label: string;
      value: string;
      options: { value: string; label: string }[];
      onChange: (value: string) => void;
      className?: string;
    };

const ITEM_CLASS =
  'flex w-full items-center justify-between gap-4 whitespace-nowrap px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-100 focus:bg-slate-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50';

// Above the sidebar and dialogs' overlays, like OptionDropdown's lists.
const MENU_CLASS = 'z-[70] min-w-44 rounded border border-slate-200 bg-white py-1 shadow-lg';

/** Space kept between a menu and the window edge, in px. */
const EDGE = 8;

/** The focusable items of the menu `el` (not of its submenus). */
function itemsOf(el: Element | null): HTMLElement[] {
  if (!el) return [];
  return Array.from(el.querySelectorAll<HTMLElement>('[role^="menuitem"]')).filter(
    (item) =>
      item.closest('[role="menu"]') === el &&
      !item.hasAttribute('disabled') &&
      // Skip the items hidden at this width (jsdom has no layout: keep them all).
      (typeof item.checkVisibility !== 'function' || item.checkVisibility()),
  );
}

export function ToolbarMenu({ items, label = 'More actions', className = '' }: {
  items: ToolbarMenuItem[];
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [submenu, setSubmenu] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<CSSProperties | null>(null);
  const [subPos, setSubPos] = useState<CSSProperties | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);

  const close = (refocus = false) => {
    setOpen(false);
    setSubmenu(null);
    setMenuPos(null);
    if (refocus) triggerRef.current?.focus();
  };

  // Under the button, right-aligned with it; above it when there is no room below.
  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const height = menuRef.current?.offsetHeight ?? 0;
    const width = menuRef.current?.offsetWidth ?? 0;
    const below = rect.bottom + 4;
    const top = below + height <= window.innerHeight - EDGE || rect.top - 4 - height < EDGE ? below : rect.top - 4 - height;
    const left = Math.max(EDGE, Math.min(rect.right - width, window.innerWidth - width - EDGE));
    setMenuPos({ position: 'fixed', top, left });
  }, [open]);

  // Beside its item: to the left if it fits, else to the right, inside the window either way.
  useLayoutEffect(() => {
    if (!submenu) {
      setSubPos(null);
      return;
    }
    const item = menuRef.current?.querySelector<HTMLElement>(`[data-submenu="${CSS.escape(submenu)}"]`);
    const rect = item?.getBoundingClientRect();
    if (!rect) return;
    const width = submenuRef.current?.offsetWidth ?? 0;
    const height = submenuRef.current?.offsetHeight ?? 0;
    const leftSide = rect.left - 2 - width;
    const left =
      leftSide >= EDGE ? leftSide : Math.max(EDGE, Math.min(rect.right + 2, window.innerWidth - width - EDGE));
    const top = Math.max(EDGE, Math.min(rect.top - 4, window.innerHeight - height - EDGE));
    setSubPos({ position: 'fixed', top, left });
  }, [submenu, menuPos]);

  useEffect(() => {
    if (!open) return;
    itemsOf(menuRef.current)[0]?.focus();
    const inside = (t: EventTarget | null) =>
      [rootRef, menuRef, submenuRef].some((r) => r.current?.contains(t as Node));
    const onMouseDown = (e: MouseEvent) => {
      if (!inside(e.target)) close();
    };
    const onScroll = (e: Event) => {
      if (!inside(e.target)) close();
    };
    const onResize = () => close();
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  // Focus the selected option (else the first) when a submenu opens.
  useEffect(() => {
    if (!submenu) return;
    const options = itemsOf(submenuRef.current);
    (options.find((o) => o.getAttribute('aria-checked') === 'true') ?? options[0])?.focus();
  }, [submenu]);

  const closeSubmenu = () => {
    const parent = submenu;
    setSubmenu(null);
    itemsOf(menuRef.current).find((i) => i.dataset.submenu === parent)?.focus();
  };

  // Keys reach this handler from the portal too (React events follow the component tree).
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const active = document.activeElement as HTMLElement | null;
    const menu = active?.closest('[role="menu"]') ?? null;
    const inSubmenu = menu !== null && menu === submenuRef.current;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (inSubmenu) closeSubmenu();
      else close(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const list = itemsOf(menu);
      if (list.length === 0) return;
      const at = active ? list.indexOf(active) : -1;
      const next = e.key === 'ArrowDown' ? (at + 1) % list.length : (at - 1 + list.length) % list.length;
      list[next]?.focus();
    } else if (e.key === 'ArrowLeft' && inSubmenu) {
      e.preventDefault();
      closeSubmenu();
    } else if (e.key === 'ArrowRight' && active?.dataset.submenu) {
      e.preventDefault();
      setSubmenu(active.dataset.submenu);
    } else if (e.key === 'Tab') {
      close();
    }
  };

  const current = items.find((i) => i.kind === 'choice' && i.label === submenu);
  const openSub = current?.kind === 'choice' ? current : null;
  // Hidden (but laid out, so it can be measured) until it has its position.
  const hiddenUntil = (pos: CSSProperties | null): CSSProperties =>
    pos ?? { position: 'fixed', top: 0, left: 0, visibility: 'hidden' };

  return (
    <div ref={rootRef} className={`relative ${className}`} onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
        className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm leading-5 text-slate-700 hover:bg-slate-50"
      >
        ⋯
      </button>
      {open &&
        createPortal(
          <>
            <div ref={menuRef} role="menu" aria-label={label} style={hiddenUntil(menuPos)} className={MENU_CLASS}>
              {items.map((item) =>
                item.kind === 'toggle' ? (
                  <button
                    key={item.label}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={item.checked}
                    title={item.title}
                    onMouseEnter={() => setSubmenu(null)}
                    onClick={() => {
                      close(true);
                      item.onChange(!item.checked);
                    }}
                    className={`${ITEM_CLASS} ${item.className ?? ''}`}
                  >
                    <span>
                      <span aria-hidden="true" className="inline-block w-4 text-blue-600">
                        {item.checked ? '✓' : ''}
                      </span>
                      {item.label}
                    </span>
                  </button>
                ) : item.kind === 'action' ? (
                  <button
                    key={item.label}
                    type="button"
                    role="menuitem"
                    disabled={item.disabled}
                    title={item.title}
                    onMouseEnter={() => setSubmenu(null)}
                    onClick={() => {
                      close();
                      item.onSelect();
                    }}
                    className={`${ITEM_CLASS} ${item.className ?? ''}`}
                  >
                    {item.label}
                  </button>
                ) : (
                  <button
                    key={item.label}
                    type="button"
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={submenu === item.label}
                    data-submenu={item.label}
                    onMouseEnter={() => setSubmenu(item.label)}
                    // Hovering already opened it: a click must not toggle it shut again.
                    onClick={() => setSubmenu(item.label)}
                    className={`${ITEM_CLASS} ${item.className ?? ''}`}
                  >
                    <span>{item.label}</span>
                    <span className="text-xs text-slate-500">
                      {item.options.find((o) => o.value === item.value)?.label}
                      <span aria-hidden="true" className="ml-1.5 text-slate-400">▸</span>
                    </span>
                  </button>
                ),
              )}
            </div>
            {openSub && (
              <div
                ref={submenuRef}
                role="menu"
                aria-label={openSub.label}
                style={hiddenUntil(subPos)}
                className={`max-h-80 overflow-y-auto ${MENU_CLASS}`}
              >
                {openSub.options.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={option.value === openSub.value}
                    onClick={() => {
                      openSub.onChange(option.value);
                      close(true);
                    }}
                    className={ITEM_CLASS}
                  >
                    <span>
                      <span aria-hidden="true" className="inline-block w-4 text-blue-600">
                        {option.value === openSub.value ? '✓' : ''}
                      </span>
                      {option.label}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </>,
          document.body,
        )}
    </div>
  );
}
