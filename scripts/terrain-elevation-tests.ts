import assert from 'node:assert/strict';
import {
  computeHillshadeGrid,
  computeHornTerrainMetrics,
  decodeTerrariumImageData,
  generateTerrainContourSegments,
  decodeTerrariumPixel,
  lonLatToTerrainTilePixel,
  terrariumTileUrl,
} from '../src/utils/terrainElevationEngine';

assert.equal(decodeTerrariumPixel(128, 0, 0), 0);
assert.equal(decodeTerrariumPixel(128, 1, 128), 1.5);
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

const noData = {
  width: 3,
  height: 3,
  elevations: new Float32Array([0, 0, 0, 0, Number.NaN, 0, 0, 0, 0]),
};
const noDataMetrics = computeHornTerrainMetrics(noData, 10, 10);
assert.ok(Number.isNaN(noDataMetrics.slopeDegrees[center]));

console.log('Terrain elevation engine tests passed.');
