/** Original line icons, drawn for BlastRadius on a 16 x 16 grid. Decorative by default (aria-hidden). */

import type { ReactNode } from 'react';
import type { NodeKind } from '../../../src/engine';

const PATHS = {
  search: <><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14" /></>,
  plus: <path d="M8 3v10M3 8h10" />,
  minus: <path d="M3 8h10" />,
  close: <path d="m4 4 8 8M12 4l-8 8" />,
  check: <path d="m3.5 8.5 3 3 6-7" />,
  fit: <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />,
  reset: <><path d="M3 8a5 5 0 1 0 1.6-3.7" /><path d="M2.5 2.5v3h3" /></>,
  play: <path d="M5 3.2v9.6L13 8Z" fill="currentColor" stroke="none" />,
  pause: <path d="M4.5 3.5v9M11.5 3.5v9" strokeWidth="2.4" />,
  replay: <><path d="M13 8a5 5 0 1 1-1.6-3.7" /><path d="M13.5 2.5v3h-3" /></>,
  stepBack: <><path d="M4 3.5v9" /><path d="M12.5 3.5v9L6 8Z" fill="currentColor" stroke="none" /></>,
  stepForward: <><path d="M12 3.5v9" /><path d="M3.5 3.5v9L10 8Z" fill="currentColor" stroke="none" /></>,
  warning: <><path d="M8 2.2 14.3 13H1.7Z" /><path d="M8 6.5v3.2M8 11.4v.1" /></>,
  info: <><circle cx="8" cy="8" r="6" /><path d="M8 7.2v4M8 4.8v.1" /></>,
  bolt: <path d="M9 1.8 3.8 9H8l-1 5.2L12.2 7H8Z" />,
  sun: <><circle cx="8" cy="8" r="3" /><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1" /></>,
  moon: <path d="M13 9.6A5.6 5.6 0 0 1 6.4 3 5.6 5.6 0 1 0 13 9.6Z" />,
  trash: <><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" /></>,
  save: <><path d="M3 2.5h8l2 2v9H3Z" /><path d="M5.5 2.5v3.5h4.5V2.5M5.5 13.5V10h5v3.5" /></>,
  compare: <><path d="M5.5 2.5v11M10.5 2.5v11" /><path d="M2.5 5.5 5.5 2.5l3 3M13.5 10.5l-3 3-3-3" /></>,
  chevronRight: <path d="m6 3.5 4.5 4.5L6 12.5" />,
  chevronDown: <path d="m3.5 6 4.5 4.5L12.5 6" />,
  arrowRight: <path d="M2.5 8h11M9.5 4l4 4-4 4" />,
  external: <><path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5" /><path d="M11.5 9.5v4h-9v-9h4" /></>,
  chat: <><path d="M2.5 3h11v8H8l-3 2.5V11H2.5Z" /><path d="M5.5 6h5M5.5 8.2h3" /></>,
  clock: <><circle cx="8" cy="8" r="6" /><path d="M8 4.5V8l2.4 1.6" /></>,
  layers: <><path d="m8 2 6 3-6 3-6-3Z" /><path d="m2 8 6 3 6-3M2 11l6 3 6-3" /></>,
  eye: <><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" /><circle cx="8" cy="8" r="2" /></>,
  database: <><ellipse cx="8" cy="4" rx="5" ry="2" /><path d="M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2" /></>,
  wave: <><circle cx="8" cy="8" r="1.4" fill="currentColor" stroke="none" /><path d="M4.6 4.6a4.8 4.8 0 0 0 0 6.8M11.4 4.6a4.8 4.8 0 0 1 0 6.8" /><path d="M2.4 2.6a7.6 7.6 0 0 0 0 10.8M13.6 2.6a7.6 7.6 0 0 1 0 10.8" /></>,
  heal: <><path d="M8 13.5C4 11 2 8.6 2 6.2A3.2 3.2 0 0 1 8 4.6a3.2 3.2 0 0 1 6 1.6c0 2.4-2 4.8-6 7.3Z" /></>,
  list: <path d="M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.1M2.5 8h.1M2.5 12h.1" />,
  sliders: <><path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" /><circle cx="10" cy="4.5" r="1.5" /><circle cx="6" cy="11.5" r="1.5" /></>,
  userX: <><circle cx="6.5" cy="5.5" r="2.5" /><path d="M2 13.5c.4-2.4 2.2-3.7 4.5-3.7 1 0 2 .3 2.7.8M11 10.5l3 3M14 10.5l-3 3" /></>,
  drag: <><path d="M8 1.8v12.4M1.8 8h12.4" /><path d="m6 3.8 2-2 2 2M6 12.2l2 2 2-2M3.8 6l-2 2 2 2M12.2 6l2 2-2 2" /></>,
  more: <path d="M3.5 8h.1M8 8h.1M12.5 8h.1" strokeWidth="2.4" />,
  panel: <><path d="M2.5 3h11v10h-11Z" /><path d="M10 3v10" /></>,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16, title }: { name: IconName; size?: number; title?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      focusable="false"
    >
      {title ? <title>{title}</title> : null}
      {PATHS[name]}
    </svg>
  );
}

/** The BlastRadius mark: an epicentre and two broken shock rings. */
export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="8" fill="var(--br-wave-1)" />
      <circle cx="16" cy="16" r="3.2" fill="#fff" />
      <path d="M9.2 11.2a8.3 8.3 0 0 0 0 9.6M22.8 11.2a8.3 8.3 0 0 1 0 9.6" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M5 8a13.6 13.6 0 0 0 0 16M27 8a13.6 13.6 0 0 1 0 16" stroke="#fff" strokeOpacity="0.62" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

/** The same six shapes the canvas draws, for legends and lists. Shape first, colour second. */
export function KindGlyph({ kind, size = 14 }: { kind: NodeKind; size?: number }) {
  const colour = `var(--br-kind-${kind})`;
  const common = { fill: colour, fillOpacity: 0.16, stroke: colour, strokeWidth: 1.6, strokeLinejoin: 'round' as const };
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      {kind === 'person' ? <circle cx="8" cy="8" r="6" fill={colour} /> : null}
      {kind === 'team' ? <rect x="1" y="4" width="14" height="8" rx="4" {...common} /> : null}
      {kind === 'epic' ? <path d="M8 1.2 14.8 8 8 14.8 1.2 8Z" {...common} /> : null}
      {kind === 'issue' ? <rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2.6" {...common} /> : null}
      {kind === 'doc' ? <path d="M3 1.5h6.5L13 5v9.5H3Z" {...common} /> : null}
      {kind === 'goal' ? <path d="M8 1 14 4.5v7L8 15 2 11.5v-7Z" {...common} /> : null}
    </svg>
  );
}

/** Glyph for a data source. Each source has its own shape, so the badge reads without colour. */
export function SourceGlyph({ source }: { source: 'teamwork-graph' | 'jira' | 'confluence' | 'demo' }) {
  return (
    <svg className="br-source__glyph" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
      {source === 'teamwork-graph' ? (
        <>
          <path d="M2 2.2 8 5 2 7.8" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <circle cx="2" cy="2.2" r="1.5" fill="currentColor" />
          <circle cx="8" cy="5" r="1.5" fill="currentColor" />
          <circle cx="2" cy="7.8" r="1.5" fill="currentColor" />
        </>
      ) : null}
      {source === 'jira' ? <rect x="1.5" y="1.5" width="7" height="7" rx="1.6" fill="currentColor" /> : null}
      {source === 'confluence' ? <path d="M2 1h4l2.5 2.5V9H2Z" fill="currentColor" /> : null}
      {source === 'demo' ? <path d="M5 .8 9.2 5 5 9.2.8 5Z" fill="none" stroke="currentColor" strokeWidth="1.5" /> : null}
    </svg>
  );
}
