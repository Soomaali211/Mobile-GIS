import assert from 'node:assert/strict';
import { getPmtilesElevationEncoding } from '../src/utils/pmtilesRasterStorage';
import {
  createRasterLayerState,
  getOrderedRasterLayers,
  moveRasterLayer,
  updateRasterLayerPreference,
  type RasterLayerDefinition,
} from '../src/utils/rasterLayerManager';
import {
  computeHillshadeGrid,
  addTerrainGridNeighbourHalo,
  computeHornTerrainMetrics,
  decodeTerrariumImageData,
  generateTerrainContourSegments,
  decodeTerrariumPixel,
  lonLatToTerrainTilePixel,
  terrariumTileUrl,
} from '../src/utils/terrainElevationEngine';

assert.equal(getPmtilesElevationEncoding({ encoding: 'terrarium' }, 'png'), 'terrarium');
assert.equal(getPmtilesElevationEncoding({ tile_encoding: 'Terrarium' }, 'png'), 'terrarium');
assert.equal(getPmtilesElevationEncoding({ encoding: 'terrarium' }, 'jpeg'), null);
assert.equal(getPmtilesElevationEncoding({ format: 'png' }, 'png'), null);
assert.equal(getPmtilesElevationEncoding({ encoding: 'mapbox' }, 'png'), null);

assert.equal(decodeTerrariumPixel(128, 0, 0), 0);
assert.equal(decodeTerrariumPixel(128, 1, 128), 1.5);

const centreTile = { width: 2, height: 2, elevations: new Float32Array([1, 2, 3, 4]) };
const topTile = { width: 2, height: 2, elevations: new Float32Array([9, 10, 11, 12]) };
const leftTile = { width: 2, height: 2, elevations: new Float32Array([5, 6, 7, 8]) };
const topLeftTile = { width: 2, height: 2, elevations: new Float32Array([13, 14, 15, 16]) };
const halo = addTerrainGridNeighbourHalo(centreTile, new Map([
  ['0,-1', topTile],
  ['-1,0', leftTile],
  ['-1,-1', topLeftTile],
]));
assert.deepEqual([halo.width, halo.height], [4, 4]);
assert.equal(halo.elevations[0], 16); // north-west diagonal neighbour
assert.equal(halo.elevations[1], 11); // north neighbour's south-west pixel
assert.equal(halo.elevations[4], 6); // west neighbour's east-most pixel
assert.equal(halo.elevations[5], 1); // centre tile's north-west pixel
assert.equal(halo.elevations[10], 4); // centre tile's south-east pixel

const edgePaddedHalo = addTerrainGridNeighbourHalo(centreTile, new Map());
assert.equal(edgePaddedHalo.elevations[1], 1); // missing north neighbour duplicates north edge
assert.equal(edgePaddedHalo.elevations[4], 1); // missing west neighbour duplicates west edge
assert.equal(edgePaddedHalo.elevations[3], 2); // missing north-east neighbour duplicates corner

assert.throws(() => addTerrainGridNeighbourHalo(centreTile, new Map([
  ['1,0', { width: 3, height: 2, elevations: new Float32Array(6) }],
])), RangeError);

assert.ok(Number.isNaN(decodeTerrariumPixel(0, 0, 0, 0)));

const decoded = decodeTerrariumImageData({
  width: 2,
  height: 1,
  data: new Uint8ClampedArray([128, 0, 0, 255, 128, 1, 128, 255]),
});
assert.deepEqual(Array.from(decoded.elevations), [0, 1.5]);

assert.deepEqual(lonLatToTerrainTilePixel(0, 0, 0), {
  z: 0, x: 0, y: 0, pixelX: 128, pixelY: 128,
});
assert.deepEqual(lonLatToTerrainTilePixel(0, 0, 1), {
  z: 1, x: 1, y: 1, pixelX: 0, pixelY: 0,
});
assert.equal(terrariumTileUrl(3, 4, 2), 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/3/4/2.png');
assert.throws(() => terrariumTileUrl(2, 4, 0), RangeError);

const flat = {
  width: 3,
  height: 3,
  elevations: new Float32Array(9).fill(120),
};
const flatMetrics = computeHornTerrainMetrics(flat, 30, 30);
const center = 4;
assert.ok(Math.abs(flatMetrics.slopeDegrees[center]) < 1e-6);
const flatShade = computeHillshadeGrid(flatMetrics);
assert.ok(flatShade[center] >= 179 && flatShade[center] <= 181);

const eastRising = {
  width: 3,
  height: 3,
  elevations: new Float32Array([
    0, 10, 20,
    0, 10, 20,
    0, 10, 20,
  ]),
};
const slopeMetrics = computeHornTerrainMetrics(eastRising, 10, 10);
assert.ok(slopeMetrics.slopeDegrees[center] > 0);
assert.ok(Math.abs(slopeMetrics.aspectDegrees[center] - 270) < 0.01);

const northRising = {
  width: 3,
  height: 3,
  elevations: new Float32Array([
    20, 20, 20,
    10, 10, 10,
    0, 0, 0,
  ]),
};
const northMetrics = computeHornTerrainMetrics(northRising, 10, 10);
assert.ok(Math.abs(northMetrics.aspectDegrees[center] - 180) < 0.01);

const contours = generateTerrainContourSegments(eastRising, 10, 5);
assert.ok(contours.length > 0);
assert.ok(contours.every((segment) => segment.elevationMetres === 5 || segment.elevationMetres === 15));
assert.ok(contours.every((segment) =>
  Number.isFinite(segment.start.x) && Number.isFinite(segment.start.y)
  && Number.isFinite(segment.end.x) && Number.isFinite(segment.end.y)
));
assert.throws(() => generateTerrainContourSegments(eastRising, 0), RangeError);
assert.throws(() => generateTerrainContourSegments(eastRising, 1, 0, 1), RangeError);

const saddlePairs = (values: number[]) => generateTerrainContourSegments({
  width: 2,
  height: 2,
  elevations: new Float32Array(values),
}, 10, 5).map((segment) => [
  `${segment.start.x.toFixed(2)},${segment.start.y.toFixed(2)}`,
  `${segment.end.x.toFixed(2)},${segment.end.y.toFixed(2)}`,
].sort().join('|')).sort();
const saddleA = [
  '0.00,0.58|0.42,1.00',
  '0.58,0.00|1.00,0.42',
].sort();
const saddleB = [
  '0.00,0.42|0.42,0.00',
  '0.58,1.00|1.00,0.58',
].sort();
const saddleC = [
  '0.00,0.38|0.38,0.00',
  '0.63,1.00|1.00,0.63',
].sort();
const saddleD = [
  '0.00,0.63|0.38,1.00',
  '0.63,0.00|1.00,0.38',
].sort();
// Both diagonal orientations, with the interpolated cell centre above and below the contour.
assert.deepEqual(saddlePairs([12, 0, 0, 12]), saddleA);
assert.deepEqual(saddlePairs([0, 12, 12, 0]), saddleB);
assert.deepEqual(saddlePairs([8, 0, 0, 8]), saddleC);
assert.deepEqual(saddlePairs([0, 8, 8, 0]), saddleD);


const noData = {
  width: 3,
  height: 3,
  elevations: new Float32Array([0, 0, 0, 0, Number.NaN, 0, 0, 0, 0]),
};
const noDataMetrics = computeHornTerrainMetrics(noData, 10, 10);
assert.ok(Number.isNaN(noDataMetrics.slopeDegrees[center]));


const rasterDefinitions: RasterLayerDefinition[] = [
  { id: 'topographic', name: 'Topographic', kind: 'basemap-overlay', defaultOpacity: 55, defaultBlendMode: 'multiply' },
  { id: 'hillshade', name: 'Hillshade', kind: 'basemap-overlay', defaultOpacity: 70, defaultVisible: false },
  { id: 'archive-a', name: 'Offline archive', kind: 'pmtiles' },
];
const rasterDefaults = createRasterLayerState(rasterDefinitions);
assert.deepEqual(rasterDefaults.order, ['topographic', 'hillshade', 'archive-a']);
assert.equal(rasterDefaults.preferences.topographic.opacity, 55);
assert.equal(rasterDefaults.preferences.topographic.blendMode, 'multiply');
assert.equal(rasterDefaults.preferences.hillshade.visible, false);

const restoredRasterState = createRasterLayerState(rasterDefinitions, {
  order: ['archive-a', 'unknown', 'topographic', 'archive-a'],
  preferences: {
    topographic: { visible: false, opacity: 130, blendMode: 'screen' },
    hillshade: { visible: true, opacity: -20, blendMode: 'not-a-mode' as never },
    removedLayer: { visible: true, opacity: 20, blendMode: 'normal' },
  },
});
assert.deepEqual(restoredRasterState.order, ['archive-a', 'topographic', 'hillshade']);
assert.equal(restoredRasterState.preferences.topographic.visible, false);
assert.equal(restoredRasterState.preferences.topographic.opacity, 100);
assert.equal(restoredRasterState.preferences.topographic.blendMode, 'screen');
assert.equal(restoredRasterState.preferences.hillshade.opacity, 0);
assert.equal(restoredRasterState.preferences.hillshade.blendMode, 'normal');
assert.equal(restoredRasterState.preferences.removedLayer, undefined);

const movedRasterState = moveRasterLayer(restoredRasterState, 'hillshade', 'up');
assert.deepEqual(movedRasterState.order, ['archive-a', 'hillshade', 'topographic']);
assert.deepEqual(moveRasterLayer(movedRasterState, 'archive-a', 'up').order, movedRasterState.order);
assert.equal(moveRasterLayer(movedRasterState, 'missing', 'down'), movedRasterState);

const styledRasterState = updateRasterLayerPreference(movedRasterState, 'topographic', {
  visible: true,
  opacity: 35,
  blendMode: 'soft-light',
});
assert.deepEqual(styledRasterState.preferences.topographic, {
  visible: true,
  opacity: 35,
  blendMode: 'soft-light',
});
assert.equal(updateRasterLayerPreference(styledRasterState, 'topographic', { opacity: Number.NaN }), styledRasterState);
assert.equal(updateRasterLayerPreference(styledRasterState, 'missing', { visible: false }), styledRasterState);
assert.deepEqual(
  getOrderedRasterLayers(rasterDefinitions, movedRasterState).map((layer) => layer.id),
  ['archive-a', 'hillshade', 'topographic'],
);
assert.throws(() => createRasterLayerState([
  { id: 'duplicate', name: 'A', kind: 'pmtiles' },
  { id: 'duplicate', name: 'B', kind: 'offline-region' },
]), TypeError);

console.log('Terrain elevation engine tests passed.');
