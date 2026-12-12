/**
 * What is known about one node, from the graph and from the engine's snapshot
 * of the state on screen. Used small in the hover card and in full in the
 * inspect drawer.
 */

import type { ReactNode } from 'react';
import type { GraphNode, NodeId } from '../../../src/engine';
import { Meter, ScoreRing } from '../design/components';
import { KindGlyph, SourceGlyph } from '../design/icons';
import { KIND_LABEL, SOURCE_LABEL, formatDate, nodeTitle, percent, plural, scoreTone, verdictOf } from '../model/derive';
import { useStudioModel } from './useStudio';

const STATUS_WORD: Record<string, string> = { todo: 'To do', in_progress: 'In progress', blocked: 'Blocked', done: 'Done' };
const PRIORITY_WORD: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' };

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="br-fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function NodeHeader({ node, extra }: { node: GraphNode; extra?: ReactNode }) {
  return (
    <div className="br-nodehead">
      <span className="br-nodehead__glyph">
        <KindGlyph kind={node.kind} size={22} />
      </span>
      <div className="br-nodehead__text">
        <div className="br-nodehead__title">{nodeTitle(node)}</div>
        <div className="br-nodehead__meta">
          <span>{KIND_LABEL[node.kind].one}</span>
          {node.key && node.kind !== 'person' && node.kind !== 'team' && !node.key.startsWith('ari:') ? <span className="br-num">{node.key}</span> : null}
          <span className={`br-source${node.source === 'demo' ? ' br-source--demo' : ''}`} data-source={node.source}>
            <SourceGlyph source={node.source} />
            {SOURCE_LABEL[node.source] ?? 'Unknown source'}
          </span>
        </div>
      </div>
      {extra}
    </div>
  );
}

export function NodeFacts({ node, compact }: { node: GraphNode; compact?: boolean }) {
  const model = useStudioModel();
  const { index, shownSnapshot: shown } = model;
  const name = (id: NodeId | undefined | null): string => (id ? nodeTitle(model.nodes.get(id)) : 'Nobody');
  const impact = model.view !== 'before' ? model.impactMarks?.get(node.id) : undefined;
  const heal = model.view === 'healed' ? model.healMarks?.get(node.id) : undefined;
  const removed = model.view !== 'before' && model.ghosts.has(node.id);

  const facts: ReactNode[] = [];
  const blocks: ReactNode[] = [];

  if (node.kind === 'person') {
    const teams = (index?.teamsOfPerson.get(node.id) ?? []).map((ref) => name(ref.other));
    const load = shown?.workloads.find((w) => w.personId === node.id);
    const open = (index?.assignedWork.get(node.id) ?? []).filter((id) => (model.nodes.get(id) as { status?: string } | undefined)?.status !== 'done');
    if (node.role) facts.push(<Fact key="role" label="Role">{node.role}</Fact>);
    if (teams.length) facts.push(<Fact key="team" label="Team">{teams.join(', ')}</Fact>);
    facts.push(<Fact key="work" label="Open work">{plural(open.length, 'item')}</Fact>);
    if (load && !removed) {
      facts.push(
        <Fact key="load" label="Load">
          <span className="br-num">
            {load.loadDaysPerWeek.toFixed(1)} of {load.capacityDaysPerWeek.toFixed(1)} days a week ({percent(load.utilization)})
          </span>
        </Fact>,
      );
    }
    const spof = shown?.spofs.find((s) => s.personId === node.id);
    if (spof && model.overlay) {
      blocks.push(
        <div key="spof" className="br-callout br-callout--danger">
          <div className="br-callout__title">Single point of failure for {plural(spof.holds.length, 'item')}</div>
          <ul className="br-bullets">
            {(compact ? spof.holds.slice(0, 2) : spof.holds).map((hold) => (
              <li key={hold.nodeId}>{hold.reason}</li>
            ))}
            {compact && spof.holds.length > 2 ? <li>and {spof.holds.length - 2} more</li> : null}
          </ul>
        </div>,
      );
    }
  } else if (node.kind === 'team') {
    const members = index?.membersOfTeam.get(node.id) ?? [];
    facts.push(<Fact key="members" label="Members">{members.length ? members.map((m) => name(m.other)).join(', ') : 'None found'}</Fact>);
  } else if (node.kind === 'epic' || node.kind === 'issue') {
    const assignee = index?.assignee.get(node.id)?.other;
    const owner = index?.owner.get(node.id)?.other;
    const schedule = shown?.schedule[node.id];
    const before = model.baselineSnapshot?.schedule[node.id];
    facts.push(<Fact key="status" label="Status">{STATUS_WORD[node.status ?? 'todo'] ?? 'To do'}</Fact>);
    if (node.kind === 'issue') facts.push(<Fact key="assignee" label="Assignee">{name(assignee)}</Fact>);
    else facts.push(<Fact key="owner" label="Owner">{name(owner ?? assignee)}</Fact>);
    if (!compact) facts.push(<Fact key="priority" label="Priority">{PRIORITY_WORD[node.priority ?? 'medium'] ?? 'Medium'}</Fact>);
    if (node.dueDate) facts.push(<Fact key="due" label="Due">{formatDate(node.dueDate)}</Fact>);
    if (schedule) {
      const later = before ? schedule.finishDay - before.finishDay : 0;
      facts.push(
        <Fact key="finish" label="Projected finish">
          {formatDate(schedule.finishDate)}
          {later > 0 ? <span className="br-tone-bad"> ({later} business day{later === 1 ? '' : 's'} later)</span> : null}
        </Fact>,
      );
    }
    if (!compact && node.kind === 'epic') {
      const children = index?.childrenOfEpic.get(node.id) ?? [];
      facts.push(<Fact key="children" label="Work items">{plural(children.length, 'issue')}</Fact>);
    }
  } else if (node.kind === 'doc') {
    const owner = index?.owner.get(node.id)?.other;
    facts.push(<Fact key="owner" label="Owner">{name(owner)}</Fact>);
    if (node.lastModified) facts.push(<Fact key="mod" label="Last changed">{formatDate(node.lastModified)}</Fact>);
    if (!compact) facts.push(<Fact key="rev" label="Owner review">{node.lastOwnerReview ? formatDate(node.lastOwnerReview) : 'Never'}</Fact>);
    const divergence = shown?.divergences.find((d) => d.docId === node.id);
    if (divergence && model.overlay) {
      blocks.push(
        <div key="div" className="br-callout br-callout--warning">
          <div className="br-callout__title">Silent divergence</div>
          <p>{divergence.reason}</p>
        </div>,
      );
    }
  } else if (node.kind === 'goal') {
    const outlook = shown?.goals.find((g) => g.goalId === node.id);
    if (outlook) {
      const verdict = verdictOf(outlook.confidence.score);
      blocks.push(
        <div key="score" className="br-goalcard">
          <ScoreRing score={outlook.confidence.score} size={compact ? 48 : 64} />
          <div>
            <div className={`br-goalcard__verdict br-tone-${verdict.tone}`}>{verdict.label}</div>
            <div className="br-muted">
              Target {formatDate(outlook.targetDate)} · projected {formatDate(outlook.projectedFinishDate)}
              {outlook.slipDays > 0 ? <span className="br-tone-bad"> · {outlook.slipDays}d late</span> : null}
            </div>
          </div>
        </div>,
      );
      if (!compact) {
        const parts = outlook.confidence.components;
        blocks.push(
          <ul key="parts" className="br-components">
            {(
              [
                ['Schedule', parts.schedule],
                ['Flow', parts.flow],
                ['Resilience', parts.resilience],
                ['Docs', parts.docs],
                ['Alignment', parts.alignment],
              ] as const
            ).map(([label, part]) => (
              <li key={label}>
                <div className="br-components__row">
                  <span>{label}</span>
                  <span className="br-num br-muted">
                    {Math.round(part.points)} of {Math.round(part.weight * 100)}
                  </span>
                </div>
                <Meter value={part.points} max={part.weight * 100} tone={scoreTone(part.value * 100)} />
                <div className="br-subtlest br-components__detail">{part.detail}</div>
              </li>
            ))}
          </ul>,
        );
      }
    }
  }

  // Bus factor for the units that have one.
  const bus = node.kind === 'epic' || node.kind === 'doc' ? shown?.busFactors.find((b) => b.nodeId === node.id) : undefined;
  if (bus && model.overlay && (!compact || bus.busFactor <= 1)) {
    blocks.push(
      <div key="bus" className={`br-callout${bus.busFactor <= 1 ? ' br-callout--danger' : ''}`}>
        <div className="br-callout__title">
          Bus factor {bus.busFactor}
          {bus.busFactor === 0 ? ': nobody left who knows it' : bus.busFactor === 1 ? ': one departure loses most of the knowledge' : ''}
        </div>
        {!compact && bus.holders.length > 0 ? (
          <ul className="br-holders">
            {bus.holders.slice(0, 4).map((holder) => (
              <li key={holder.personId}>
                <span className="br-truncate">{name(holder.personId)}</span>
                <Meter value={holder.share * 100} />
                <span className="br-num br-muted">{percent(holder.share)}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>,
    );
  }

  return (
    <div className={`br-nodefacts${compact ? ' br-nodefacts--compact' : ''}`}>
      {compact ? <NodeHeader node={node} /> : null}
      {removed ? <div className="br-badge br-badge--wave1">Removed in this scenario</div> : null}
      {impact && !removed ? (
        <div className="br-nodefacts__impact">
          <span className={`br-badge br-badge--wave${Math.max(1, Math.min(3, impact.wave))}`}>{impact.epicentre ? 'Epicentre' : `Wave ${impact.wave}`}</span>
          <span className="br-nodefacts__tag">{heal ? heal.tag : impact.tag}</span>
          {heal && heal.state !== 'unchanged' ? <span className="br-badge br-badge--heal">{heal.state === 'resolved' ? 'Healed' : 'Improved'}</span> : null}
        </div>
      ) : null}
      {facts.length > 0 ? <dl className="br-facts">{facts}</dl> : null}
      {blocks}
      {compact ? <div className="br-nodefacts__hint">Click to inspect{model.result ? ' and see why' : ''}</div> : null}
    </div>
  );
}
