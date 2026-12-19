import { Fragment, useEffect, useRef, useState } from "react";

export interface ContextMenuItem {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  separatorBefore?: boolean;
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
  display: block;
  /* Inset from the menu edges like the native rounded highlight pill. */
  width: calc(100% - 8px);
  margin: 0 4px;
  padding: 4px 20px 4px 12px;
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
.crumbs-context-menu-separator {
  height: 1px;
  margin: 6px 0;
  border: 0;
  background: var(--vscode-menu-separatorBackground, var(--vscode-menu-border, rgba(128, 128, 128, 0.35)));
}
`;

/**
 * A context menu that reads like VS Code's native menus. Webview content
 * cannot show native menus, so this recreates their look from the theme
 * variables and their behavior: open at the cursor, flip at viewport edges,
 * close on Escape, outside clicks, scrolling, or window blur, and navigate
 * with the arrow keys and Enter. The active item uses a subtle foreground
 * overlay like the native 2026 menus rather than a solid accent color.
 */
export function ContextMenu({
  x,
  y,
  items,
  onClose,
}: {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ x, y });
  const [active, setActive] = useState(-1);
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
      y: Math.max(0, Math.min(y, window.innerHeight - rect.height)),
    });
    element.focus();
  }, [x, y]);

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
    };
  }, []);

  const enabled = items
    .map((item, index) => (item.disabled ? -1 : index))
    .filter((index) => index >= 0);
  const move = (direction: 1 | -1) => {
    if (enabled.length === 0) {
      return;
    }
    const current = enabled.indexOf(active);
    const next =
      current < 0
        ? direction === 1
          ? 0
          : enabled.length - 1
        : (current + direction + enabled.length) % enabled.length;
    setActive(enabled[next]);
  };
  const select = (index: number) => {
    const item = items[index];
    if (!item || item.disabled) {
      return;
    }
    item.onSelect();
    closeRef.current();
  };

  return (
    <div
      ref={ref}
      className="crumbs-context-menu"
      role="menu"
      tabIndex={-1}
      style={{ left: position.x, top: position.y }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closeRef.current();
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          move(1);
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          move(-1);
        } else if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          if (active >= 0) {
            select(active);
          }
        }
      }}
    >
      <style>{contextMenuStyles}</style>
      {items.map((item, index) => (
        <Fragment key={item.label}>
          {item.separatorBefore ? (
            <hr className="crumbs-context-menu-separator" />
          ) : null}
          <button
            type="button"
            role="menuitem"
            // The menu container keeps the focus; arrows move the active item.
            tabIndex={-1}
            aria-disabled={item.disabled || undefined}
            className={`crumbs-context-menu-item${index === active ? " active" : ""}`}
            onMouseEnter={() => setActive(index)}
            onMouseLeave={() =>
              setActive((current) => (current === index ? -1 : current))
            }
            onClick={() => select(index)}
          >
            {item.label}
          </button>
        </Fragment>
      ))}
    </div>
  );
}
