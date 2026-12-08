import { ExternalLink, MapPinned, Route, TrainFront } from 'lucide-react';
import type { MouseEvent } from 'react';
import { cn } from '@/components/ui/cn';
import { openInSideWindow } from '@/components/ui/sideWindow';

/** 「近鉄 大和八木駅 徒歩8分」 → 「大和八木」: the station name 乗換案内 understands. */
export function stationName(text: string | null | undefined): string | null {
  const value = (text ?? '').normalize('NFKC').trim();
  if (!value) return null;
  const match = value.match(/([^\s、,（(／/]+?)駅/);
  const name = (match?.[1] ?? value.split(/[\s、,（(]/)[0] ?? '').trim();
  // 「JR大阪駅」: the line in front is not part of the station's name.
  return name.replace(/^(JR|地下鉄|市営地下鉄)/, '') || null;
}

/**
 * Yahoo!マップ with the address in the keyword box (12/8): the place on the map. The format is
 * Yahoo!地図's published one, https://map.yahoo.co.jp/search?q={検索クエリ} (2022-02-18).
 */
export function yahooMapSearchUrl(address: string): string {
  return `https://map.yahoo.co.jp/search?q=${encodeURIComponent(address)}`;
}

/** Yahoo!マップ route search with the place as the goal and the start left empty. */
export function yahooMapRouteUrl(address: string): string {
  return `https://map.yahoo.co.jp/route/train?from=&to=${encodeURIComponent(address)}`;
}

/** Yahoo!乗換案内 with the place as the destination and the start left empty. */
export function yahooTransitUrl(destination: string): string {
  return `https://transit.yahoo.co.jp/?from=&to=${encodeURIComponent(destination)}`;
}

/**
 * Three buttons next to an address: the place on Yahoo!マップ (12/8), the route there on
 * Yahoo!マップ and Yahoo!乗換案内 (request 11/27), with the place as the destination and the
 * starting point left for the person to fill in.
 */
export function MapLinks({
  address,
  station,
  className,
  compact = false,
}: {
  address: string | null | undefined;
  /** 最寄駅: 乗換案内 goes to the station; without one, to the address. */
  station?: string | null;
  className?: string;
  /** Icons only (in tables). */
  compact?: boolean;
}) {
  const place = (address ?? '').trim();
  if (!place) return null;
  const destination = stationName(station) ?? place;
  const link =
    'inline-flex shrink-0 items-center gap-1 border border-line bg-surface text-xs font-bold text-link transition-colors hover:border-main-line hover:bg-main-soft';
  // In the window beside the app (12/8); inside a clickable row, do not pick the row.
  const openBesideApp = (event: MouseEvent<HTMLAnchorElement>) => {
    event.stopPropagation();
    openInSideWindow(event);
  };
  const buttons = [
    {
      // 地図 (12/8): Yahoo!マップ with the address in the keyword box, showing the place.
      label: '地図',
      href: yahooMapSearchUrl(place),
      title: 'Yahoo!マップで住所を検索して地図に表示',
      iconLabel: 'Yahoo!マップで地図を表示',
      icon: MapPinned,
    },
    {
      label: 'ルート',
      href: yahooMapRouteUrl(place),
      title: 'Yahoo!マップでルートを調べる（出発地は空欄）',
      iconLabel: 'Yahoo!マップでルート',
      icon: Route,
    },
    {
      label: '乗換案内',
      href: yahooTransitUrl(destination),
      title: `乗換案内で「${destination}」までを調べる（出発地は空欄）`,
      iconLabel: '乗換案内',
      icon: TrainFront,
    },
  ];
  return (
    // In tables the icons always stay side by side at full size, however long the address.
    <span className={cn('inline-flex gap-1.5', compact ? 'shrink-0' : 'flex-wrap', className)}>
      {buttons.map(({ label, href, title, iconLabel, icon: Icon }) => (
        <a
          key={label}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={openBesideApp}
          title={title}
          aria-label={compact ? iconLabel : undefined}
          className={cn(link, compact ? 'size-7 justify-center' : 'h-7 px-2')}
        >
          <Icon aria-hidden="true" className="size-3.5" />
          {!compact && (
            <>
              {label}
              <ExternalLink aria-hidden="true" className="size-3 opacity-60" />
            </>
          )}
        </a>
      ))}
    </span>
  );
}

/** An address with the map buttons under it. */
export function AddressWithMaps({
  address,
  station,
}: {
  address: string | null | undefined;
  station?: string | null;
}) {
  if (!address) return null;
  return (
    <span className="flex flex-col gap-1.5">
      <span>{address}</span>
      <MapLinks address={address} station={station} />
    </span>
  );
}
