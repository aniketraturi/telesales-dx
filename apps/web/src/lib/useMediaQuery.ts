import { useSyncExternalStore } from 'react';

/** Below 768 px: the phone layout, where the bottom menu shows (Tailwind's `max-md:`). */
export const PHONE_QUERY = '(max-width: 767.98px)';

/** Whether a media query matches now, kept up to date (false where matchMedia is missing). */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = typeof window.matchMedia === 'function' ? window.matchMedia(query) : null;
      list?.addEventListener?.('change', onChange);
      return () => list?.removeEventListener?.('change', onChange);
    },
    () => (typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false),
    () => false,
  );
}

/** The phone layout (12/9): for what CSS alone can't switch, such as which views are offered. */
export function useIsPhone(): boolean {
  return useMediaQuery(PHONE_QUERY);
}
