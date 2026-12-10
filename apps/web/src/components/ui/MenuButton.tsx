import { type ReactNode, useCallback, useRef } from 'react';
import { cn } from './cn';
import { PopoverPanel, usePopover } from './Popover';

/**
 * A button that opens a short menu under it (phones, 12/9: several buttons that did not fit
 * on one line become one). `children` gets `close`, for items that should close the menu.
 */
export function MenuButton({
  label,
  icon,
  primary = false,
  width = 248,
  className,
  children,
}: {
  label: string;
  icon?: ReactNode;
  primary?: boolean;
  width?: number;
  className?: string;
  children: (close: () => void) => ReactNode;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const onClose = useCallback(() => undefined, []);
  const popover = usePopover(anchor, panel, { width, height: 360, onClose });
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-expanded={popover.open}
        aria-haspopup="dialog"
        onClick={() => (popover.open ? popover.hide() : popover.show())}
        className={cn(
          'inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-2 px-3.5 text-sm font-bold whitespace-nowrap transition-colors',
          primary
            ? 'bg-main text-white hover:bg-main-hover'
            : 'border border-line-strong bg-surface text-ink hover:border-main-line hover:bg-main-soft',
          popover.open && !primary && 'border-main-line bg-main-soft',
          className,
        )}
      >
        {icon}
        {label}
      </button>
      <PopoverPanel
        state={popover}
        panelRef={panel}
        width={width}
        label={label}
        className="border border-line py-1"
      >
        {children(popover.hide)}
      </PopoverPanel>
    </>
  );
}

/** Add to a menu line that can be turned off (shown greyed, as a disabled button). */
export const menuItemDisabled =
  'disabled:cursor-default disabled:text-ink-disabled disabled:hover:bg-transparent';

/** One line of a MenuButton's menu: a large touch target (44 px). */
export const menuItemClass =
  'flex min-h-11 w-full cursor-pointer items-center gap-2.5 px-4 text-left text-sm text-ink hover:bg-column';
