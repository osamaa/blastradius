/** Small shared React pieces used by all three surfaces. */

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { OrgGraph } from '../../../src/engine';
import type { GraphProvenance } from '../data/types';
import { SOURCE_LABEL, originLabel, plural, scoreTone, sourceCounts } from '../model/derive';
import { Icon, SourceGlyph, type IconName } from './icons';
import { prefersReducedMotion } from './theme';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Modal dialog: focus moves in, Tab stays in, Escape closes, focus returns to where it was. */
export function Dialog(props: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  eyebrow?: string;
  testId?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const { onClose } = props;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const root = ref.current;
    const first = root?.querySelector<HTMLElement>('[data-autofocus]') ?? root?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? root)?.focus();
    return () => previous?.focus?.();
  }, []);

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter((el) => el.offsetParent !== null);
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="br-blanket"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        className={`br-dialog${props.wide ? ' br-dialog--wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        data-testid={props.testId}
      >
        <div className="br-dialog__head">
          <div style={{ flex: 1, minWidth: 0 }}>
            {props.eyebrow ? <div className="br-eyebrow" style={{ marginBottom: 4 }}>{props.eyebrow}</div> : null}
            <h2 id={titleId} className="br-dialog__title">
              {props.title}
            </h2>
          </div>
          <button type="button" className="br-btn br-btn--subtle br-btn--icon" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </div>
        <div className="br-dialog__body" tabIndex={0}>{props.children}</div>
        {props.footer ? <div className="br-dialog__foot">{props.footer}</div> : null}
      </div>
    </div>
  );
}

/** One badge per data source present in the graph, with node counts. */
export function SourceBadges({ graph, compact }: { graph: OrgGraph | null; compact?: boolean }) {
  const counts = sourceCounts(graph);
  if (counts.length === 0) return null;
  return (
    <span className="br-sources" data-testid="source-badges">
      {counts.map((entry) => (
        <span
          key={entry.source}
          className={`br-source${entry.source === 'demo' ? ' br-source--demo' : ''}`}
          title={`${SOURCE_LABEL[entry.source]}: ${plural(entry.nodes, 'node')}, ${plural(entry.edges, 'edge')}`}
          data-source={entry.source}
        >
          <SourceGlyph source={entry.source} />
          {SOURCE_LABEL[entry.source]}
          {compact ? null : <span className="br-num br-subtlest">{entry.nodes}</span>}
        </span>
      ))}
    </span>
  );
}

/** The honest banner: says what the data is whenever it is not live site data. */
export function ProvenanceBanner(props: { provenance: GraphProvenance; mode: 'forge' | 'local'; actions?: ReactNode; compact?: boolean }) {
  const { provenance, mode } = props;
  let tone: 'demo' | 'warning' = 'demo';
  let icon: IconName = 'info';
  let lead: string;
  let rest: string;
  if (provenance.origin === 'fallback') {
    tone = 'warning';
    icon = 'warning';
    lead = 'Fallback demo data.';
    rest = `${provenance.notes[0] ?? 'Live data could not be loaded.'} You are looking at Quillpond, an invented company. Nothing here comes from your site.`;
  } else if (provenance.origin === 'demo-local') {
    lead = mode === 'local' ? 'Local preview with demo data.' : 'Demo data.';
    rest = `Quillpond is an invented company; every person, issue and page here is made up.${mode === 'local' ? ' Nothing is read from or written to an Atlassian site.' : ''}`;
  } else if (provenance.origin === 'demo-seeded') {
    lead = 'Demo org on this site.';
    rest = 'These are real Jira and Confluence items created by "Seed Demo Org" and tagged blastradius-demo. Quillpond is an invented company. "Reset Demo Data" removes them.';
  } else if (provenance.partial || provenance.teamworkGraph === 'unavailable' || provenance.teamworkGraph === 'empty') {
    tone = 'warning';
    icon = 'warning';
    lead = provenance.partial ? 'Partial data.' : 'Teamwork Graph returned nothing.';
    rest = provenance.notes[0] ?? 'The graph was built from Jira and Confluence only; team and contribution signals may be thinner than usual.';
  } else {
    return null;
  }
  return (
    <div className={`br-banner${tone === 'warning' ? ' br-banner--warning' : ''}`} role="status" data-testid="provenance-banner" data-origin={provenance.origin}>
      <Icon name={icon} />
      <span>
        <strong>{lead}</strong> {props.compact ? rest.split('. ')[0] + '.' : rest}
      </span>
      {props.actions ? <span className="br-banner__actions">{props.actions}</span> : null}
    </div>
  );
}

export function originBadgeText(provenance: GraphProvenance): string {
  return originLabel(provenance.origin);
}

/** A number that counts to its new value over a short moment. The value at rest is always exactly `value`. */
export function AnimatedNumber({ value, className, testId }: { value: number; className?: string; testId?: string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    from.current = value;
    if (start === value || prefersReducedMotion()) {
      setShown(value);
      return;
    }
    let raf = 0;
    const began = performance.now();
    const tick = (now: number): void => {
      const t = Math.min(1, (now - began) / 520);
      const eased = 1 - Math.pow(1 - t, 3);
      setShown(t >= 1 ? value : Math.round(start + (value - start) * eased));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return (
    <span className={`br-num${className ? ` ${className}` : ''}`} data-testid={testId} data-value={value}>
      {shown}
    </span>
  );
}

/** Ship Confidence as a ring with the number inside. The word next to it carries the verdict, not the colour. */
export function ScoreRing({ score, size = 56, label }: { score: number; size?: number; label?: string }) {
  const tone = scoreTone(score);
  const stroke = size >= 72 ? 7 : 5;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const colour = tone === 'good' ? 'var(--br-success-bold)' : tone === 'warn' ? 'var(--br-warning-bold)' : 'var(--br-danger-bold)';
  return (
    <span className="br-ring" style={{ width: size, height: size }} role="img" aria-label={label ?? `Ship Confidence ${score} out of 100`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--br-neutral)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={colour}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${(c * Math.max(0, Math.min(100, score))) / 100} ${c}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span className="br-ring__value br-num" style={{ fontSize: size * 0.36 }}>
        {score}
      </span>
    </span>
  );
}

export function Meter({ value, max = 100, tone, ghost }: { value: number; max?: number; tone?: 'good' | 'warn' | 'bad'; ghost?: number | null }) {
  const pct = (v: number): string => `${Math.max(0, Math.min(100, (v / max) * 100))}%`;
  return (
    <span className="br-meter" aria-hidden="true">
      {ghost !== null && ghost !== undefined ? <span className="br-meter__ghost" style={{ width: pct(ghost) }} /> : null}
      <span className={`br-meter__fill${tone ? ` br-fill-${tone}` : ''}`} style={{ width: pct(value) }} />
    </span>
  );
}

export function LoadingState({ label }: { label: string }) {
  return (
    <div className="br-state" role="status" aria-live="polite">
      <span className="br-spinner" />
      <span className="br-muted">{label}</span>
    </div>
  );
}

export function ErrorState(props: { title: string; detail: string; actions?: ReactNode }) {
  return (
    <div className="br-state" role="alert" data-testid="error-state">
      <span className="br-state__icon br-tone-bad">
        <Icon name="warning" size={28} />
      </span>
      <h2 className="br-state__title">{props.title}</h2>
      <p className="br-state__body">{props.detail}</p>
      {props.actions ? <div className="br-state__actions">{props.actions}</div> : null}
    </div>
  );
}
