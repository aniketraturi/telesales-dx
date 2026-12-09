import type { ReactNode } from 'react';
import { cn } from '@/components/ui/cn';

/**
 * A person's name in the team calendar, pressed to show only that person (12/9).
 * Without onJump (one person shown, booking screens) it is the plain name.
 */
export function PersonJump({
  name,
  onJump,
  className,
  children,
}: {
  name: string;
  onJump?: () => void;
  className?: string;
  children: ReactNode;
}) {
  if (!onJump) return <div className={cn('min-w-0', className)}>{children}</div>;
  return (
    <button
      type="button"
      onClick={onJump}
      aria-label={`${name}の予定だけを表示`}
      title={`${name}の予定だけを表示`}
      className={cn(
        'block w-full min-w-0 cursor-pointer text-left hover:underline focus-visible:underline',
        className,
      )}
    >
      {children}
    </button>
  );
}
