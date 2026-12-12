/**
 * Colours for the canvas. A canvas cannot use CSS variables, so the tokens are
 * resolved through a probe element (which also turns Atlassian's `--ds-*`
 * values, whatever notation they use, into plain rgb numbers) and re-read when
 * the theme changes.
 */

import type { NodeKind } from '../../../src/engine';

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface CanvasTheme {
  dark: boolean;
  font: string;
  canvas: Rgba;
  grid: Rgba;
  edge: Rgba;
  edgeStrong: Rgba;
  nodeFill: Rgba;
  labelHalo: Rgba;
  text: Rgba;
  textSubtle: Rgba;
  textSubtlest: Rgba;
  focus: Rgba;
  danger: Rgba;
  dangerSubtle: Rgba;
  warning: Rgba;
  warningBold: Rgba;
  warningSubtle: Rgba;
  success: Rgba;
  heal: Rgba;
  healInk: Rgba;
  /** Index 0 = epicentre, 1..3 = waves. */
  wave: [Rgba, Rgba, Rgba, Rgba];
  waveInk: [Rgba, Rgba, Rgba, Rgba];
  kind: Record<NodeKind, Rgba>;
}

export function css(c: Rgba, alpha = 1): string {
  return `rgba(${c.r},${c.g},${c.b},${Math.round(c.a * alpha * 1000) / 1000})`;
}

/** `top` at `amount` over `base`, as an opaque colour. */
export function mix(base: Rgba, top: Rgba, amount: number): Rgba {
  const t = Math.max(0, Math.min(1, amount));
  return {
    r: Math.round(base.r + (top.r - base.r) * t),
    g: Math.round(base.g + (top.g - base.g) * t),
    b: Math.round(base.b + (top.b - base.b) * t),
    a: 1,
  };
}

/** Black or white, whichever reads better on `c`. */
export function inkOn(c: Rgba): string {
  const lin = (v: number): number => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const luminance = 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  return luminance > 0.36 ? '#15171a' : '#ffffff';
}

function parse(value: string): Rgba | null {
  const numbers = value.match(/-?\d*\.?\d+(?:e-?\d+)?%?/g);
  if (!numbers || numbers.length < 3) return null;
  if (value.startsWith('color(')) {
    // color(srgb r g b / a) with components in 0..1
    const [r, g, b, a] = numbers.map((n) => parseFloat(n));
    return { r: Math.round((r ?? 0) * 255), g: Math.round((g ?? 0) * 255), b: Math.round((b ?? 0) * 255), a: a ?? 1 };
  }
  const [r, g, b, a] = numbers.map((n) => parseFloat(n));
  return { r: r ?? 0, g: g ?? 0, b: b ?? 0, a: a ?? 1 };
}

export function readCanvasTheme(): CanvasTheme {
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;width:0;height:0;visibility:hidden;pointer-events:none';
  document.body.appendChild(probe);
  const read = (token: string, fallback: Rgba): Rgba => {
    probe.style.color = '';
    probe.style.color = `var(${token})`;
    return parse(getComputedStyle(probe).color) ?? fallback;
  };
  const black: Rgba = { r: 20, g: 24, b: 32, a: 1 };
  const white: Rgba = { r: 255, g: 255, b: 255, a: 1 };
  const font = getComputedStyle(document.body).fontFamily || 'sans-serif';
  const theme: CanvasTheme = {
    dark: document.documentElement.getAttribute('data-color-mode') === 'dark',
    font,
    canvas: read('--br-canvas', white),
    grid: read('--br-canvas-grid', black),
    edge: read('--br-edge', black),
    edgeStrong: read('--br-edge-strong', black),
    nodeFill: read('--br-node-fill', white),
    labelHalo: read('--br-label-halo', white),
    text: read('--br-text', black),
    textSubtle: read('--br-text-subtle', black),
    textSubtlest: read('--br-text-subtlest', black),
    focus: read('--br-focus', black),
    danger: read('--br-danger-bold', black),
    dangerSubtle: read('--br-danger-subtle', white),
    warning: read('--br-warning', black),
    warningBold: read('--br-warning-bold', black),
    warningSubtle: read('--br-warning-subtle', white),
    success: read('--br-success-bold', black),
    heal: read('--br-heal', black),
    healInk: read('--br-heal-ink', black),
    wave: [read('--br-wave-0', black), read('--br-wave-1', black), read('--br-wave-2', black), read('--br-wave-3', black)],
    waveInk: [read('--br-wave-1-ink', black), read('--br-wave-1-ink', black), read('--br-wave-2-ink', black), read('--br-wave-3-ink', black)],
    kind: {
      person: read('--br-kind-person', black),
      team: read('--br-kind-team', black),
      epic: read('--br-kind-epic', black),
      issue: read('--br-kind-issue', black),
      doc: read('--br-kind-doc', black),
      goal: read('--br-kind-goal', black),
    },
  };
  probe.remove();
  return theme;
}
