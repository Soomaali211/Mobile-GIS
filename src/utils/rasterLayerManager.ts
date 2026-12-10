/**
 * Shared, renderer-independent state for raster layer presentation.
 * Leaflet panes and layer instances remain owned by the map component;
 * this module only normalizes visibility, opacity, blend mode and order.
 */

export type RasterLayerKind = 'basemap-overlay' | 'pmtiles' | 'offline-region' | 'dem-derived';

export type RasterBlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'soft-light'
  | 'darken'
  | 'lighten';

export interface RasterLayerDefinition {
  id: string;
  name: string;
  kind: RasterLayerKind;
  defaultVisible?: boolean;
  defaultOpacity?: number;
  defaultBlendMode?: RasterBlendMode;
}

export interface RasterLayerPreference {
  visible: boolean;
  opacity: number;
  blendMode: RasterBlendMode;
}

export interface RasterLayerState {
  /** First ID is the topmost layer; unknown IDs are discarded during normalization. */
  order: string[];
  preferences: Record<string, RasterLayerPreference>;
}

export type RasterLayerPreferencePatch = Partial<RasterLayerPreference>;
export type SavedRasterLayerState = Partial<Omit<RasterLayerState, 'preferences'>> & {
  preferences?: Record<string, Partial<RasterLayerPreference> | undefined>;
};

const BLEND_MODES = new Set<RasterBlendMode>([
  'normal', 'multiply', 'screen', 'overlay', 'soft-light', 'darken', 'lighten',
]);

function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return 100;
  return Math.max(0, Math.min(100, value));
}

function isBlendMode(value: unknown): value is RasterBlendMode {
  return typeof value === 'string' && BLEND_MODES.has(value as RasterBlendMode);
}

function validateDefinitions(definitions: RasterLayerDefinition[]): void {
  const ids = new Set<string>();
  for (const definition of definitions) {
    if (!definition.id.trim() || !definition.name.trim()) {
      throw new TypeError('Raster layers require a non-empty ID and name.');
    }
    if (ids.has(definition.id)) {
      throw new TypeError(`Duplicate raster layer ID: ${definition.id}`);
    }
    ids.add(definition.id);
  }
}

/** Build safe defaults and merge only preferences for currently registered layers. */
export function createRasterLayerState(
  definitions: RasterLayerDefinition[],
  saved?: SavedRasterLayerState | null,
): RasterLayerState {
  validateDefinitions(definitions);
  const knownIds = new Set(definitions.map((layer) => layer.id));
  const savedPreferences = saved?.preferences ?? {};
  const preferences: Record<string, RasterLayerPreference> = {};

  for (const definition of definitions) {
    const stored = savedPreferences[definition.id];
    const defaultOpacity = clampOpacity(definition.defaultOpacity ?? 100);
    preferences[definition.id] = {
      visible: typeof stored?.visible === 'boolean'
        ? stored.visible
        : definition.defaultVisible ?? true,
      opacity: typeof stored?.opacity === 'number' && Number.isFinite(stored.opacity)
        ? clampOpacity(stored.opacity)
        : defaultOpacity,
      blendMode: isBlendMode(stored?.blendMode)
        ? stored.blendMode
        : definition.defaultBlendMode ?? 'normal',
    };
  }

  const savedOrder = Array.isArray(saved?.order) ? saved.order : [];
  const order = [
    ...savedOrder.filter((id, index) => knownIds.has(id) && savedOrder.indexOf(id) === index),
    ...definitions.map((layer) => layer.id).filter((id) => !savedOrder.includes(id)),
  ];

  return { order, preferences };
}

/** Return definitions from topmost to bottommost, retaining registration order for missing IDs. */
export function getOrderedRasterLayers<T extends RasterLayerDefinition>(
  definitions: T[],
  state: RasterLayerState,
): T[] {
  const positions = new Map(state.order.map((id, index) => [id, index]));
  return [...definitions].sort((a, b) =>
    (positions.get(a.id) ?? Number.MAX_SAFE_INTEGER)
    - (positions.get(b.id) ?? Number.MAX_SAFE_INTEGER),
  );
}

/** Move a layer visually up (towards index 0) or down (towards the bottom). */
export function moveRasterLayer(
  state: RasterLayerState,
  layerId: string,
  direction: 'up' | 'down',
): RasterLayerState {
  const from = state.order.indexOf(layerId);
  if (from < 0) return state;
  const to = direction === 'up' ? Math.max(0, from - 1) : Math.min(state.order.length - 1, from + 1);
  if (from === to) return state;
  const order = [...state.order];
  [order[from], order[to]] = [order[to], order[from]];
  return { ...state, order };
}

/** Update only a registered layer; opacity is clamped and invalid blend modes are ignored. */
export function updateRasterLayerPreference(
  state: RasterLayerState,
  layerId: string,
  patch: RasterLayerPreferencePatch,
): RasterLayerState {
  const current = state.preferences[layerId];
  if (!current) return state;
  const next: RasterLayerPreference = {
    visible: typeof patch.visible === 'boolean' ? patch.visible : current.visible,
    opacity: typeof patch.opacity === 'number' && Number.isFinite(patch.opacity)
      ? clampOpacity(patch.opacity)
      : current.opacity,
    blendMode: isBlendMode(patch.blendMode) ? patch.blendMode : current.blendMode,
  };
  if (next.visible === current.visible
    && next.opacity === current.opacity
    && next.blendMode === current.blendMode) return state;
  return {
    ...state,
    preferences: { ...state.preferences, [layerId]: next },
  };
}
