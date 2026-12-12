import { describe, expect, it } from 'vitest';
import { buildDemoOrg } from '../../../src/data/demo-org';
import { buildSyntheticOrg } from '../../../src/data/synthetic-org';
import { emptyOrg, sparseOrg } from '../data/fixtures';
import { NODE_BOX, computeLayout } from '../graph/layout';

const demo = buildDemoOrg('2026-12-09');

describe('computeLayout', () => {
  it('gives the same coordinates for the same graph, whatever the input order', () => {
    const a = computeLayout(demo);
    const shuffled = { ...demo, nodes: [...demo.nodes].reverse(), edges: [...demo.edges].reverse() };
    const b = computeLayout(shuffled);
    expect([...b.positions.entries()].sort()).toEqual([...a.positions.entries()].sort());
    expect(JSON.stringify([...computeLayout(demo).positions])).toBe(JSON.stringify([...a.positions]));
  });

  it('places every node at a finite position', () => {
    const layout = computeLayout(demo);
    expect(layout.positions.size).toBe(demo.nodes.length);
    for (const p of layout.positions.values()) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
  });

  it('leaves no two label boxes of the demo org overlapping', () => {
    const layout = computeLayout(demo);
    const items = demo.nodes.map((n) => ({ id: n.id, box: NODE_BOX[n.kind], at: layout.positions.get(n.id)! }));
    const clashes: string[] = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]!;
        const b = items[j]!;
        const dx = Math.abs(a.at.x - b.at.x);
        const dy = b.at.y - a.at.y;
        const need = dy >= 0 ? a.box.down + b.box.up : b.box.down + a.box.up;
        // One unit of tolerance: positions are rounded to two decimals after the last pass.
        if (dx < a.box.halfWidth + b.box.halfWidth - 1 && Math.abs(dy) < need - 1) clashes.push(`${a.id} / ${b.id}`);
      }
    }
    expect(clashes).toEqual([]);
  });

  it('reads left to right: teams, people, work, goals', () => {
    const layout = computeLayout(demo);
    const meanX = (kind: string): number => {
      const xs = demo.nodes.filter((n) => n.kind === kind).map((n) => layout.positions.get(n.id)!.x);
      return xs.reduce((s, v) => s + v, 0) / xs.length;
    };
    expect(meanX('team')).toBeLessThan(meanX('person'));
    expect(meanX('person')).toBeLessThan(meanX('issue'));
    expect(meanX('issue')).toBeLessThan(meanX('epic'));
    expect(meanX('epic')).toBeLessThan(meanX('goal'));
  });

  it('copes with empty, sparse, malformed and large graphs', () => {
    expect(computeLayout(null).positions.size).toBe(0);
    expect(computeLayout(emptyOrg('2026-12-09')).positions.size).toBe(0);
    const sparse = sparseOrg('2026-12-09');
    expect(computeLayout(sparse).positions.size).toBe(sparse.nodes.length);
    const broken = { ...sparse, nodes: [...sparse.nodes, null, { id: 'x', kind: 'mystery' }], edges: [...sparse.edges, null, { id: 'e', type: 'blocks', from: 'nope', to: 'x' }] };
    expect(() => computeLayout(broken as never)).not.toThrow();
    const big = buildSyntheticOrg({ nodes: 1000 });
    const started = Date.now();
    const layout = computeLayout(big);
    expect(layout.positions.size).toBe(big.nodes.length);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
