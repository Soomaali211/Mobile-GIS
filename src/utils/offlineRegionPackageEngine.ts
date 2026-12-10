/**
 * Bounded XYZ tile planning for offline map region packages.
 * This module is renderer- and storage-independent so the planner can be tested in Node.
 */

export interface GeographicBounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

export interface XyzTileCoordinate {
  z: number;
  x: number;
  y: number;
}

export interface OfflineTileSource {
  id: string;
  name: string;
  urlTemplate: string;
  attribution: string;
  estimatedTileBytes?: number;
}

export interface OfflineRegionPlan {
  bounds: GeographicBounds;
  minZoom: number;
  maxZoom: number;
  sources: OfflineTileSource[];
  tilesPerSource: number;
  totalTiles: number;
  estimatedBytes: number;
}

export const OFFLINE_REGION_MAX_ZOOM = 18;
export const OFFLINE_REGION_MAX_TILES = 10_000;
export const OFFLINE_REGION_DEFAULT_TILE_BYTES = 25 * 1024;
const MAX_MERCATOR_LATITUDE = 85.0511287798066;

function clampLatitude(latitude: number): number {
  return Math.max(-MAX_MERCATOR_LATITUDE, Math.min(MAX_MERCATOR_LATITUDE, latitude));
}

function longitudeToTileX(longitude: number, zoom: number): number {
  const count = 2 ** zoom;
  return Math.max(0, Math.min(count - 1, Math.floor(((longitude + 180) / 360) * count)));
}

function latitudeToTileY(latitude: number, zoom: number): number {
  const count = 2 ** zoom;
  const radians = (clampLatitude(latitude) * Math.PI) / 180;
  const value = (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2;
  return Math.max(0, Math.min(count - 1, Math.floor(value * count)));
}

export function validateOfflineRegionBounds(bounds: GeographicBounds): void {
  const values = [bounds.west, bounds.south, bounds.east, bounds.north];
  if (!values.every(Number.isFinite)
    || bounds.west < -180 || bounds.east > 180
    || bounds.south < -90 || bounds.north > 90
    || bounds.west >= bounds.east || bounds.south >= bounds.north) {
    throw new RangeError('Aagga offline-ku waa inuu noqdaa xuduud juqraafi sax ah oo aan ka gudbin anti-meridian-ka.');
  }
  if (clampLatitude(bounds.north) <= clampLatitude(bounds.south)) {
    throw new RangeError('Aagga la doortay kama muuqdo Web Mercator.');
  }
}

export function validateOfflineTileSource(source: OfflineTileSource): void {
  if (!source.id.trim() || !source.name.trim() || !source.attribution.trim()) {
    throw new TypeError('Tile source-ku waa inuu leeyahay aqoonsi, magac iyo attribution.');
  }
  if (!['{z}', '{x}', '{y}'].every((token) => source.urlTemplate.includes(token))) {
    throw new TypeError('Tile URL template-ku waa inuu ka koobnaadaa {z}, {x} iyo {y}.');
  }
  let parsed: URL;
  try {
    parsed = new URL(source.urlTemplate.replace('{z}', '0').replace('{x}', '0').replace('{y}', '0'));
  } catch {
    throw new TypeError('Tile URL template-ku sax ma aha.');
  }
  if (parsed.protocol !== 'https:') {
    throw new TypeError('Offline tile sources waa inay isticmaalaan HTTPS.');
  }
  if (source.estimatedTileBytes !== undefined
    && (!Number.isFinite(source.estimatedTileBytes) || source.estimatedTileBytes <= 0 || source.estimatedTileBytes > 2 * 1024 * 1024)) {
    throw new RangeError('Qiyaasta tile kasta waa inay u dhexaysaa 1 byte iyo 2 MB.');
  }
}

export function getXyzTilesForBounds(bounds: GeographicBounds, zoom: number): XyzTileCoordinate[] {
  validateOfflineRegionBounds(bounds);
  if (!Number.isInteger(zoom) || zoom < 0 || zoom > OFFLINE_REGION_MAX_ZOOM) {
    throw new RangeError(`Zoom-ku waa inuu u dhexeeyaa 0 iyo ${OFFLINE_REGION_MAX_ZOOM}.`);
  }

  const minX = longitudeToTileX(bounds.west, zoom);
  const maxX = longitudeToTileX(bounds.east - Number.EPSILON, zoom);
  const minY = latitudeToTileY(bounds.north, zoom);
  const maxY = latitudeToTileY(bounds.south, zoom);
  const tileCount = (maxX - minX + 1) * (maxY - minY + 1);
  if (tileCount > OFFLINE_REGION_MAX_TILES) {
    throw new RangeError('Aaggan zoom-kan wuxuu ka badan yahay xadka 10,000 tiles.');
  }

  const tiles: XyzTileCoordinate[] = [];
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) tiles.push({ z: zoom, x, y });
  }
  return tiles;
}

export function createOfflineRegionPlan(
  bounds: GeographicBounds,
  minZoom: number,
  maxZoom: number,
  sources: OfflineTileSource[],
  maxTiles = OFFLINE_REGION_MAX_TILES,
): OfflineRegionPlan {
  validateOfflineRegionBounds(bounds);
  if (!Number.isInteger(minZoom) || !Number.isInteger(maxZoom)
    || minZoom < 0 || maxZoom > OFFLINE_REGION_MAX_ZOOM || minZoom > maxZoom) {
    throw new RangeError(`Zoom range-ku waa inuu noqdaa 0–${OFFLINE_REGION_MAX_ZOOM}, minZoom-na kama weynaan karo maxZoom.`);
  }
  if (!Array.isArray(sources) || sources.length === 0) {
    throw new TypeError('Dooro ugu yaraan hal tile source.');
  }
  if (!Number.isInteger(maxTiles) || maxTiles < 1 || maxTiles > OFFLINE_REGION_MAX_TILES) {
    throw new RangeError(`Xadka tiles-ku waa inuu u dhexeeyaa 1 iyo ${OFFLINE_REGION_MAX_TILES}.`);
  }
  const sourceIds = new Set<string>();
  for (const source of sources) {
    validateOfflineTileSource(source);
    if (sourceIds.has(source.id)) throw new TypeError('Tile source isku aqoonsi ah laba jeer lama dooran karo.');
    sourceIds.add(source.id);
  }

  let tilesPerSource = 0;
  let estimatedBytesPerSource = 0;
  for (let zoom = minZoom; zoom <= maxZoom; zoom += 1) {
    const tiles = getXyzTilesForBounds(bounds, zoom);
    tilesPerSource += tiles.length;
    const defaultBytes = OFFLINE_REGION_DEFAULT_TILE_BYTES;
    estimatedBytesPerSource += tiles.length * (sources[0].estimatedTileBytes ?? defaultBytes);
  }
  const totalTiles = tilesPerSource * sources.length;
  if (totalTiles > maxTiles) {
    throw new RangeError(`Qorshuhu wuxuu u baahan yahay ${totalTiles.toLocaleString('en-US')} tiles; xadka la oggol yahay waa ${maxTiles.toLocaleString('en-US')}. Yaree aagga, zoom-ka ama tirada layers-ka.`);
  }
  const estimatedBytes = sources.reduce((sum, source) => {
    const bytes = source.estimatedTileBytes ?? OFFLINE_REGION_DEFAULT_TILE_BYTES;
    return sum + tilesPerSource * bytes;
  }, 0);

  return { bounds, minZoom, maxZoom, sources, tilesPerSource, totalTiles, estimatedBytes };
}

export function formatOfflineBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
