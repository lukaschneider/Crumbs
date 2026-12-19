import {
  cloneElement,
  isValidElement,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
} from "react";
import { createPortal } from "react-dom";

export const tooltipStyles = `
.crumbs-tooltip {
  position: fixed;
  z-index: 1000;
  width: max-content;
  max-width: 320px;
  padding: 4px 8px;
  background: var(--vscode-editorHoverWidget-background, var(--vscode-editor-background));
  border: 1px solid var(--vscode-editorHoverWidget-border, var(--vscode-contrastBorder, transparent));
  border-radius: 3px;
  color: var(--vscode-editorHoverWidget-foreground, var(--vscode-foreground));
  font-family: var(--vscode-font-family);
  font-size: var(--vscode-font-size, 13px);
  line-height: 1.4;
  box-shadow: 0 2px 8px var(--vscode-widget-shadow, transparent);
  pointer-events: none;
}
`;

type Side = "top" | "bottom" | "bottom-start";

function position(anchor: DOMRect, side: Side): CSSProperties {
  // Buttons live on the right edge of their containers, so tooltips anchor
  // to the button's right edge and grow leftwards, never off-screen right.
  // "bottom-start" serves buttons on the left edge of a popup instead.
  const right = window.innerWidth - anchor.right;
  switch (side) {
    case "bottom":
      return { top: anchor.bottom + 6, right };
    case "bottom-start":
      return { top: anchor.bottom + 6, left: anchor.left };
    default:
      return { bottom: window.innerHeight - anchor.top + 6, right };
  }
}

/**
 * Hover tooltip that reads like the grid's VS Code hover: same theme tokens,
 * same 500 ms delay. Rendered in a portal so overflow containers (the filter
 * history popup) cannot clip it. Wraps a single button; the child keeps its
 * own handlers and must not carry a ref of its own.
 */
export function Tooltip({
  text,
  side = "top",
  children,
}: {
  text: string;
  side?: Side;
  children: ReactElement;
}) {
  const ref = useRef<HTMLElement | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const show = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setAnchor(ref.current?.getBoundingClientRect() ?? null);
    }, 500);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setAnchor(null);
  };

  if (!isValidElement(children)) {
    return children;
  }
  const child = children as ReactElement<Record<string, unknown>>;
  const handler = (name: string, action: () => void) => (event: unknown) => {
    const original = child.props[name] as
      | ((event: unknown) => void)
      | undefined;
    original?.(event);
    action();
  };

  return (
    <>
      {cloneElement(child, {
        ref: (node: HTMLElement | null) => {
          ref.current = node;
        },
        onMouseEnter: handler("onMouseEnter", show),
        onMouseLeave: handler("onMouseLeave", hide),
        onClick: handler("onClick", hide),
      } as Record<string, unknown>)}
      {anchor
        ? createPortal(
            <div
              className="crumbs-tooltip"
              role="tooltip"
              style={position(anchor, side)}
            >
              {text}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
