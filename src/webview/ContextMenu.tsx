import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";

export interface ContextMenuItem {
  label: string;
  onSelect?: () => void;
  disabled?: boolean;
  separatorBefore?: boolean;
  submenu?: ContextMenuItem[];
}

const contextMenuStyles = `
.crumbs-context-menu {
  position: fixed;
  z-index: 1000;
  min-width: 200px;
  padding: 6px 0;
  background: var(--vscode-menu-background, var(--vscode-editor-background));
  color: var(--vscode-menu-foreground, var(--vscode-foreground));
  border: 1px solid var(--vscode-menu-border, var(--vscode-contrastBorder, transparent));
  border-radius: 8px;
  box-shadow: 0 4px 16px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.36));
  font-family: var(--vscode-font-family, sans-serif);
  font-size: var(--vscode-font-size, 13px);
  user-select: none;
  outline: none;
}
.crumbs-context-menu-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  /* Inset from the menu edges like the native rounded highlight pill. */
  width: calc(100% - 8px);
  margin: 0 4px;
  padding: 4px 12px;
  line-height: 20px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}
/* Native menus highlight with a subtle overlay of the foreground color and
   keep the text color; a solid accent would read as a different widget.
   color-mix adapts the overlay to dark and light themes automatically. */
.crumbs-context-menu-item.active {
  background: rgba(128, 128, 128, 0.18);
  background: color-mix(in srgb, currentColor 14%, transparent);
}
/* High-contrast themes need the strong accent and outline instead. */
body.vscode-high-contrast .crumbs-context-menu-item.active {
  background: var(--vscode-menu-selectionBackground, rgba(128, 128, 128, 0.18));
  color: var(--vscode-menu-selectionForeground, inherit);
  outline: 1px solid var(--vscode-menu-selectionBorder, transparent);
  outline-offset: -1px;
}
.crumbs-context-menu-item[aria-disabled="true"] {
  opacity: 0.4;
  cursor: default;
}
.crumbs-context-menu-arrow {
  flex: none;
  opacity: 0.7;
  font-size: 15px;
  line-height: 1;
}
.crumbs-context-menu-separator {
  height: 1px;
  margin: 6px 0;
  border: 0;
  background: var(--vscode-menu-separatorBackground, var(--vscode-menu-border, rgba(128, 128, 128, 0.35)));
}
`;

/** Submenus open after this hover delay, like native menus. */
const SUBMENU_HOVER_DELAY = 250;

/**
 * A context menu that reads like VS Code's native menus. Webview content
 * cannot show native menus, so this recreates their look from the theme
 * variables and their behavior: open at the cursor, flip at viewport edges,
 * close on Escape, outside clicks, scrolling, or window blur, and navigate
 * with the arrow keys and Enter. The active item uses a subtle foreground
 * overlay like the native 2026 menus rather than a solid accent color.
 * Items may carry one level of submenu, opened on hover (after a delay),
 * click, or ArrowRight, and closed with ArrowLeft.
 */
export function ContextMenu({
  x,
  y,
  items,
  onClose,
  flipUp,
}: {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
  /** Open above the anchor point instead of below (footer buttons). */
  flipUp?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const hoverTimer = useRef<number | undefined>(undefined);
  const [position, setPosition] = useState({ x, y });
  const [active, setActive] = useState(-1);
  const [openSub, setOpenSub] = useState<number | null>(null);
  const [subAnchor, setSubAnchor] = useState<DOMRect | null>(null);
  const [subSize, setSubSize] = useState({ width: 0, height: 0 });
  const [subActive, setSubActive] = useState(-1);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Measure after mounting to flip the menu back inside the viewport, then
  // take the keyboard focus so arrows and Enter work without a click.
  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    const rect = element.getBoundingClientRect();
    setPosition({
      x: Math.max(0, Math.min(x, window.innerWidth - rect.width)),
      y: flipUp
        ? Math.max(0, y - rect.height)
        : Math.max(0, Math.min(y, window.innerHeight - rect.height)),
    });
    element.focus();
  }, [x, y, flipUp]);

  useEffect(() => {
    const close = (event: Event) => {
      if (
        event.type === "mousedown" &&
        ref.current?.contains(event.target as Node)
      ) {
        return;
      }
      closeRef.current();
    };
    document.addEventListener("mousedown", close, true);
    document.addEventListener("scroll", close, true);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("mousedown", close, true);
      document.removeEventListener("scroll", close, true);
      window.removeEventListener("blur", close);
      window.clearTimeout(hoverTimer.current);
    };
  }, []);

  // Measure the flyout once it renders so it can flip at the right edge.
  useLayoutEffect(() => {
    if (openSub === null || !subRef.current) {
      return;
    }
    const rect = subRef.current.getBoundingClientRect();
    setSubSize({ width: rect.width, height: rect.height });
  }, [openSub]);

  const closeSubmenu = () => {
    window.clearTimeout(hoverTimer.current);
    setOpenSub(null);
    setSubAnchor(null);
    setSubActive(-1);
  };
  const openSubmenu = (index: number) => {
    const item = items[index];
    const anchor = itemRefs.current[index]?.getBoundingClientRect();
    if (!item?.submenu || item.disabled || !anchor) {
      return;
    }
    window.clearTimeout(hoverTimer.current);
    setOpenSub(index);
    setSubAnchor(anchor);
    setSubActive(-1);
  };
  const scheduleSubmenu = (index: number) => {
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(
      () => openSubmenu(index),
      SUBMENU_HOVER_DELAY,
    );
  };

  const submenuItems = openSub === null ? [] : (items[openSub]?.submenu ?? []);
  const subEnabled = submenuItems
    .map((item, index) => (item.disabled ? -1 : index))
    .filter((index) => index >= 0);

  const enabled = items
    .map((item, index) => (item.disabled ? -1 : index))
    .filter((index) => index >= 0);
  const moveIn = (
    list: number[],
    current: number,
    direction: 1 | -1,
    set: (index: number) => void,
  ) => {
    if (list.length === 0) {
      return;
    }
    const position = list.indexOf(current);
    const next =
      position < 0
        ? direction === 1
          ? 0
          : list.length - 1
        : (position + direction + list.length) % list.length;
    set(list[next]);
  };
  const select = (index: number) => {
    const item = items[index];
    if (!item || item.disabled) {
      return;
    }
    if (item.submenu) {
      openSubmenu(index);
      return;
    }
    item.onSelect?.();
    closeRef.current();
  };
  const selectSub = (index: number) => {
    const item = submenuItems[index];
    if (!item || item.disabled) {
      return;
    }
    item.onSelect?.();
    closeRef.current();
  };

  const subStyle = (): CSSProperties => {
    if (!subAnchor) {
      return {};
    }
    let left = subAnchor.right - 4;
    if (left + subSize.width > window.innerWidth - 4) {
      left = subAnchor.left - subSize.width + 4;
    }
    const top = Math.max(
      4,
      Math.min(subAnchor.top - 6, window.innerHeight - subSize.height - 4),
    );
    return { left, top };
  };

  const renderItems = (
    list: ContextMenuItem[],
    activeIndex: number,
    onHover: (index: number) => void,
    onLeave: (index: number) => void,
    onClick: (index: number) => void,
    refs?: (index: number, node: HTMLButtonElement | null) => void,
  ) =>
    list.map((item, index) => (
      <Fragment key={item.label}>
        {item.separatorBefore ? (
          <hr className="crumbs-context-menu-separator" />
        ) : null}
        <button
          type="button"
          role="menuitem"
          // The menu container keeps the focus; arrows move the active item.
          tabIndex={-1}
          ref={refs ? (node) => refs(index, node) : undefined}
          aria-disabled={item.disabled || undefined}
          aria-haspopup={item.submenu ? "menu" : undefined}
          aria-expanded={item.submenu ? openSub === index : undefined}
          className={`crumbs-context-menu-item${index === activeIndex ? " active" : ""}`}
          onMouseEnter={() => onHover(index)}
          onMouseLeave={() => onLeave(index)}
          onClick={() => onClick(index)}
        >
          <span>{item.label}</span>
          {item.submenu ? (
            <span className="crumbs-context-menu-arrow" aria-hidden="true">
              ›
            </span>
          ) : null}
        </button>
      </Fragment>
    ));

  return (
    <div
      ref={ref}
      className="crumbs-context-menu"
      role="menu"
      tabIndex={-1}
      style={{ left: position.x, top: position.y }}
      onMouseLeave={(event) => {
        // The flyout renders inside this element, so leaving for it does not
        // fire here; anything else closes the submenu.
        if (!subRef.current?.contains(event.relatedTarget as Node)) {
          closeSubmenu();
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closeRef.current();
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          if (openSub !== null) {
            moveIn(subEnabled, subActive, 1, setSubActive);
          } else {
            moveIn(enabled, active, 1, setActive);
          }
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          if (openSub !== null) {
            moveIn(subEnabled, subActive, -1, setSubActive);
          } else {
            moveIn(enabled, active, -1, setActive);
          }
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          if (openSub === null && active >= 0) {
            openSubmenu(active);
          }
        } else if (event.key === "ArrowLeft") {
          event.preventDefault();
          if (openSub !== null) {
            closeSubmenu();
          }
        } else if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          if (openSub !== null) {
            if (subActive >= 0) {
              selectSub(subActive);
            }
          } else if (active >= 0) {
            select(active);
          }
        }
      }}
    >
      <style>{contextMenuStyles}</style>
      {renderItems(
        items,
        active,
        (index) => {
          setActive(index);
          const item = items[index];
          if (item?.submenu && !item.disabled) {
            scheduleSubmenu(index);
          } else {
            closeSubmenu();
          }
        },
        (index) => setActive((current) => (current === index ? -1 : current)),
        select,
        (index, node) => {
          itemRefs.current[index] = node;
        },
      )}
      {openSub !== null && subAnchor ? (
        <div
          ref={subRef}
          className="crumbs-context-menu"
          role="menu"
          aria-label={items[openSub]?.label}
          style={subStyle()}
          onMouseEnter={() => window.clearTimeout(hoverTimer.current)}
          onMouseLeave={(event) => {
            if (!ref.current?.contains(event.relatedTarget as Node)) {
              closeSubmenu();
            }
          }}
        >
          {renderItems(
            submenuItems,
            subActive,
            (index) => setSubActive(index),
            (index) =>
              setSubActive((current) => (current === index ? -1 : current)),
            selectSub,
          )}
        </div>
      ) : null}
    </div>
  );
}
