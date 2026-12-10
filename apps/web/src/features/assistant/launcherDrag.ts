import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useIsPhone } from '@/lib/useMediaQuery';

/**
 * Where the MoraBot launcher sits once someone has dragged it (12/10): how far from the
 * nearer side edge (`x`) and from the bottom (`y`), in px. Kept to the nearer side so the
 * label that opens on hover always opens towards the middle of the screen.
 */
export interface LauncherSpot {
  side: 'left' | 'right';
  x: number;
  y: number;
}

/** The size of the launcher while closed (MoraBot's head, padding and border). */
export interface Box {
  width: number;
  height: number;
}

interface Viewport {
  width: number;
  height: number;
}

/** Keeps a little space from the screen's edges. */
export const EDGE = 8;
/** On phones the bottom menu stays usable: the launcher never covers it. */
export const PHONE_BOTTOM = 72;
/** Moving less than this is still a tap (a shaky finger should still open MoraBot). */
export const DRAG_THRESHOLD = 6;

const STORAGE_KEY = 'telesales.assistant.launcher';

/** The launcher's spot from its top-left corner, kept fully on screen. */
export function spotFromCorner(
  left: number,
  top: number,
  box: Box,
  viewport: Viewport,
  minBottom: number,
): LauncherSpot {
  const maxLeft = Math.max(EDGE, viewport.width - box.width - EDGE);
  const maxTop = Math.max(EDGE, viewport.height - box.height - minBottom);
  const x0 = Math.min(Math.max(left, EDGE), maxLeft);
  const y0 = Math.min(Math.max(top, EDGE), maxTop);
  const side = x0 + box.width / 2 < viewport.width / 2 ? 'left' : 'right';
  return {
    side,
    x: Math.round(side === 'left' ? x0 : viewport.width - x0 - box.width),
    y: Math.round(viewport.height - y0 - box.height),
  };
}

/** The same spot pulled back on screen, e.g. after the window got smaller. */
export function clampSpot(
  spot: LauncherSpot,
  box: Box,
  viewport: Viewport,
  minBottom: number,
): LauncherSpot {
  const left = spot.side === 'left' ? spot.x : viewport.width - spot.x - box.width;
  const top = viewport.height - spot.y - box.height;
  return spotFromCorner(left, top, box, viewport, minBottom);
}

function isSpot(value: unknown): value is LauncherSpot {
  if (!value || typeof value !== 'object') return false;
  const spot = value as Record<string, unknown>;
  return (
    (spot.side === 'left' || spot.side === 'right') &&
    typeof spot.x === 'number' &&
    Number.isFinite(spot.x) &&
    typeof spot.y === 'number' &&
    Number.isFinite(spot.y)
  );
}

/** Per-browser convenience: the spot survives reloads; without storage it just starts in the corner. */
export function readSpot(): LauncherSpot | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    return isSpot(value) ? value : null;
  } catch {
    return null;
  }
}

function writeSpot(spot: LauncherSpot | null): void {
  try {
    if (spot) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(spot));
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Private windows can refuse storage; the launcher still moves, just not across reloads.
  }
}

interface Drag {
  pointerId: number;
  startX: number;
  startY: number;
  /** Pointer position inside the launcher's head when it was grabbed. */
  grabX: number;
  grabY: number;
  box: Box;
  moved: boolean;
}

/**
 * Lets the MoraBot launcher be dragged with a mouse or a finger. A short tap still opens
 * MoraBot; after a drag the click is swallowed so letting go does not open the panel.
 * Double-clicking is not used (it would open MoraBot); dragging it back to the corner is
 * enough, and `reset` puts it back where it started.
 */
export function useDraggableLauncher() {
  const isPhone = useIsPhone();
  const minBottom = isPhone ? PHONE_BOTTOM : EDGE;
  const [spot, setSpot] = useState<LauncherSpot | null>(readSpot);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<Drag | null>(null);
  const swallowClick = useRef(false);
  // Until first grabbed, the closed launcher (42 px head + padding + border).
  const lastBox = useRef<Box | null>({ width: 60, height: 60 });

  // Stay on screen when the window is resized or the phone layout switches on.
  useEffect(() => {
    const fit = () => {
      const box = lastBox.current;
      if (!box) return;
      setSpot((current) =>
        current
          ? clampSpot(
              current,
              box,
              { width: window.innerWidth, height: window.innerHeight },
              minBottom,
            )
          : current,
      );
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [minBottom]);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    // A drag that ended without a click must not swallow this next tap.
    swallowClick.current = false;
    const button = event.currentTarget;
    const rect = button.getBoundingClientRect();
    // Measure the closed size (the hover label may be open under a mouse): it is square.
    const size = rect.height;
    const box = { width: size, height: size };
    lastBox.current = box;
    // MoraBot's head is always at the launcher's left edge; the label opens after it.
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      grabX: Math.min(Math.max(event.clientX - rect.left, 0), size),
      grabY: event.clientY - rect.top,
      box,
      moved: false,
    };
  }, []);

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      if (!current.moved) {
        const distance = Math.hypot(event.clientX - current.startX, event.clientY - current.startY);
        if (distance < DRAG_THRESHOLD) return;
        current.moved = true;
        setDragging(true);
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Older browsers: the drag still follows while the pointer stays over the launcher.
        }
      }
      event.preventDefault();
      setSpot(
        spotFromCorner(
          event.clientX - current.grabX,
          event.clientY - current.grabY,
          current.box,
          { width: window.innerWidth, height: window.innerHeight },
          minBottom,
        ),
      );
    },
    [minBottom],
  );

  const finish = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    if (!current.moved) return;
    swallowClick.current = true;
    setDragging(false);
    setSpot((value) => {
      writeSpot(value);
      return value;
    });
  }, []);

  /** Call first in the launcher's onClick: true when that click ended a drag. */
  const endedDrag = useCallback(() => {
    if (!swallowClick.current) return false;
    swallowClick.current = false;
    return true;
  }, []);

  const reset = useCallback(() => {
    setSpot(null);
    writeSpot(null);
  }, []);

  const style: CSSProperties | undefined = spot
    ? {
        left: spot.side === 'left' ? spot.x : 'auto',
        right: spot.side === 'right' ? spot.x : 'auto',
        bottom: spot.y,
        top: 'auto',
        transformOrigin: spot.side === 'left' ? '20% 100%' : undefined,
      }
    : undefined;

  return {
    /** Inline position once moved (overrides the corner classes); undefined in the corner. */
    style,
    side: spot?.side ?? 'right',
    dragging,
    endedDrag,
    reset,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: finish,
      onPointerCancel: finish,
    },
  };
}
