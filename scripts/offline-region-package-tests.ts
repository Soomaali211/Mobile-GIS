import assert from 'node:assert/strict';
import {
  calculateOfflinePackageStorageBytes,
  calculateOfflinePackageTileWrite,
  OFFLINE_REGION_MAX_TOTAL_BYTES,
} from '../src/utils/offlineRegionPackageStorage';
import {
  createOfflineRegionPlan,
  formatOfflineBytes,
  getXyzTilesForBounds,
  OFFLINE_REGION_MAX_TILES,
  validateOfflineTileSource,
} from '../src/utils/offlineRegionPackageEngine';

const source = {
  id: 'open-topo',
  name: 'OpenTopoMap',
  urlTemplate: 'https://tile.opentopomap.org/{z}/{x}/{y}.png',
  attribution: '© OpenStreetMap contributors, SRTM | OpenTopoMap',
  estimatedTileBytes: 30_000,
};

assert.deepEqual(getXyzTilesForBounds({
  west: -180, south: -85, east: 0, north: 85,
}, 1), [
  { z: 1, x: 0, y: 0 },
  { z: 1, x: 1, y: 0 },
  { z: 1, x: 0, y: 1 },
  { z: 1, x: 1, y: 1 },
]);

const smallBounds = { west: 44, south: 9, east: 44.01, north: 9.01 };
const tiles = getXyzTilesForBounds(smallBounds, 12);
assert.ok(tiles.length > 0);
assert.ok(tiles.every((tile) => tile.z === 12 && tile.x >= 0 && tile.y >= 0));

const plan = createOfflineRegionPlan(smallBounds, 12, 13, [source]);
assert.equal(plan.totalTiles, plan.tilesPerSource);
assert.equal(plan.estimatedBytes, plan.totalTiles * source.estimatedTileBytes);
assert.equal(plan.sources.length, 1);

const multiLayerPlan = createOfflineRegionPlan(smallBounds, 12, 12, [
  source,
  { ...source, id: 'hillshade', name: 'Hillshade', estimatedTileBytes: 12_000 },
]);
assert.equal(multiLayerPlan.totalTiles, multiLayerPlan.tilesPerSource * 2);
assert.equal(
  multiLayerPlan.estimatedBytes,
  multiLayerPlan.tilesPerSource * (30_000 + 12_000),
);

assert.throws(() => getXyzTilesForBounds({ ...smallBounds, west: 45, east: 44 }, 12), RangeError);
assert.throws(() => getXyzTilesForBounds(smallBounds, 19), RangeError);
assert.throws(() => createOfflineRegionPlan(smallBounds, 14, 12, [source]), RangeError);
assert.throws(() => createOfflineRegionPlan(smallBounds, 12, 12, []), TypeError);
assert.throws(() => validateOfflineTileSource({
  ...source,
  urlTemplate: 'http://tile.example/{z}/{x}/{y}.png',
}), TypeError);
assert.throws(() => validateOfflineTileSource({
  ...source,
  urlTemplate: 'https://tile.example/{z}/{x}.png',
}), TypeError);
assert.throws(() => createOfflineRegionPlan(
  { west: -180, south: -80, east: 180, north: 80 },
  0,
  18,
  [source],
), RangeError);
assert.equal(calculateOfflinePackageTileWrite(100, 50), 150);
assert.equal(calculateOfflinePackageTileWrite(100, 50, 25), 125);
assert.equal(calculateOfflinePackageTileWrite(100, 0, 150), 0);
assert.equal(calculateOfflinePackageTileWrite(300 * 1024 * 1024 - 1024, 1024), 300 * 1024 * 1024);
assert.throws(() => calculateOfflinePackageTileWrite(300 * 1024 * 1024, 1), RangeError);
assert.throws(() => calculateOfflinePackageTileWrite(-1, 1), RangeError);
assert.equal(OFFLINE_REGION_MAX_TILES, 10_000);
assert.equal(OFFLINE_REGION_MAX_TOTAL_BYTES, 1024 * 1024 * 1024);
assert.equal(calculateOfflinePackageStorageBytes(900, 100, 0), 1000);
assert.equal(calculateOfflinePackageStorageBytes(1000, 200, 100), 1100);
assert.equal(calculateOfflinePackageStorageBytes(100, 0, 200), 0);
assert.equal(calculateOfflinePackageStorageBytes(
  OFFLINE_REGION_MAX_TOTAL_BYTES - 1024,
  1024,
), OFFLINE_REGION_MAX_TOTAL_BYTES);
assert.throws(() => calculateOfflinePackageStorageBytes(
  OFFLINE_REGION_MAX_TOTAL_BYTES,
  1,
), RangeError);
assert.throws(() => calculateOfflinePackageStorageBytes(-1, 1), RangeError);
assert.equal(formatOfflineBytes(1024 * 1024), '1.0 MB');

console.log('Offline region package planner tests passed.');
