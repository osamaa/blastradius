/**
 * Picks the data source at runtime. Standalone (dev server, tests, a file
 * opened outside an Atlassian product) gets the local one; a Forge iframe gets
 * the Forge one. `createFallbackData` is the in-app way out when live data
 * cannot be loaded inside Forge.
 */

import { isForge } from './detect';
import { LocalData } from './local';
import type { BlastRadiusData } from './types';

export async function createData(): Promise<BlastRadiusData> {
  if (isForge()) {
    try {
      const { ForgeData } = await import('./forge');
      return new ForgeData();
    } catch (error) {
      return createFallbackData(error instanceof Error ? error.message : 'the Forge bridge could not be loaded');
    }
  }
  return new LocalData();
}

/** The built-in demo org, labelled as a fallback, for when live data cannot be shown. */
export function createFallbackData(reason?: string | null): BlastRadiusData {
  return new LocalData({ origin: 'fallback', fallbackReason: reason ?? null });
}

export { isForge } from './detect';
export type * from './types';
