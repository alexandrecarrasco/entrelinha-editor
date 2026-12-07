import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/** A button that opens a panel below it; closes on Escape, outside clicks, or `close()`. */
export function Popover({
  label,
  tip,
  className = "",
  align = "left",
  disabled,
  active,
  button,
  children,
}: {
  label: string;
  tip?: string;
  className?: string;
  /** Which edge of the button the panel lines up with. */
  align?: "left" | "right";
  disabled?: boolean;
  active?: boolean;
  button: ReactNode;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  return (
    <div className="popover-anchor" ref={root}>
      <button
        type="button"
        className={`tool ${className} ${active || open ? "active" : ""}`}
        aria-label={label}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-tip={open ? undefined : tip}
        disabled={disabled}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen(!open)}
      >
        {button}
      </button>
      {open && (
        <div className={`popover align-${align}`} id={id}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}
