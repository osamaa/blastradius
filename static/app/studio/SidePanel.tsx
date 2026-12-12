/** The right-hand panel: Overview, Impact and Rescue plan, with the inspect drawer sliding over them. */

import { ImpactTab } from './ImpactTab';
import { InspectDrawer } from './InspectDrawer';
import { OverviewTab } from './OverviewTab';
import { PlanTab } from './PlanTab';
import { useStudioModel, type PanelTab } from './useStudio';

export function SidePanel({ open, onAskRebalance }: { open: boolean; onAskRebalance: () => void }) {
  const model = useStudioModel();
  const selected = model.selectedId ? model.nodes.get(model.selectedId) : undefined;
  const hit = model.result ? model.result.impacts.filter((i) => i.wave > 0).length : 0;
  const tabs: Array<{ id: PanelTab; label: string; count?: number }> = [
    { id: 'overview', label: 'Fragility' },
    { id: 'impact', label: 'Impact', ...(model.result ? { count: hit } : {}) },
    { id: 'plan', label: 'Rescue plan', ...(model.plan ? { count: model.plan.actions.length } : {}) },
  ];
  return (
    <aside className={`br-side${open ? ' is-open' : ''}`} aria-label="Details">
      <div className="br-side__tabs" role="tablist" aria-label="Panel">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`br-tab-${tab.id}`}
            aria-selected={model.tab === tab.id}
            aria-controls="br-tabpanel"
            className="br-side__tab"
            onClick={() => {
              model.setTab(tab.id);
              model.select(null);
            }}
            data-testid={`tab-${tab.id}`}
          >
            {tab.label}
            {tab.count !== undefined ? <span className="br-side__count br-num">{tab.count}</span> : null}
          </button>
        ))}
      </div>
      <div className="br-side__body" role="tabpanel" id="br-tabpanel" aria-labelledby={`br-tab-${model.tab}`} tabIndex={0}>
        {model.tab === 'overview' ? <OverviewTab /> : null}
        {model.tab === 'impact' ? <ImpactTab /> : null}
        {model.tab === 'plan' ? <PlanTab onAskRebalance={onAskRebalance} /> : null}
      </div>
      {selected ? <InspectDrawer node={selected} /> : null}
    </aside>
  );
}
