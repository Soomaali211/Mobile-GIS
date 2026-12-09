/**
 * Lightweight, renderer-independent elevation utilities for Terrarium PNG tiles.
 * Elevation values are metres; NaN represents transparent/NoData pixels.
 */

export interface TerrainGrid {
  width: number;
  height: number;
  elevations: Float32Array;
}

export interface TerrainTilePixel {
  z: number;
  x: number;
  y: number;
  pixelX: number;
  pixelY: number;
}

export interface TerrainMetricsGrid {
  width: number;
  height: number;
  slopeDegrees: Float32Array;
  aspectDegrees: Float32Array;
}

const WEB_MERCATOR_MAX_LAT = 85.0511287798066;
const DEFAULT_TILE_SIZE = 256;

/** Decode one Terrarium RGB pixel into elevation metres. */
export function decodeTerrariumPixel(red: number, green: number, blue: number, alpha = 255): number {
  if (alpha === 0) return Number.NaN;
  return red * 256 + green + blue / 256 - 32768;
}

/** Decode RGBA pixel data from a Terrarium PNG into a Float32 elevation grid. */
export function decodeTerrariumImageData(
  imageData: Pick<ImageData, 'width' | 'height' | 'data'>
): TerrainGrid {
  const { width, height, data } = imageData;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError('Terrain image dimensions must be positive integers.');
  }
  if (data.length !== width * height * 4) {
    throw new RangeError('Terrain image data length does not match its dimensions.');
  }
  const elevations = new Float32Array(width * height);
  for (let pixel = 0, rgba = 0; pixel < elevations.length; pixel += 1, rgba += 4) {
    elevations[pixel] = decodeTerrariumPixel(data[rgba], data[rgba + 1], data[rgba + 2], data[rgba + 3]);
  }
  return { width, height, elevations };
}

/** Convert WGS84 longitude/latitude to the XYZ tile and pixel within that tile. */
export function lonLatToTerrainTilePixel(
  longitude: number,
  latitude: number,
  zoom: number,
  tileSize = DEFAULT_TILE_SIZE
): TerrainTilePixel {
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) {
    throw new TypeError('Longitude and latitude must be finite numbers.');
  }
  if (!Number.isInteger(zoom) || zoom < 0 || zoom > 22) {
    throw new RangeError('Terrain tile zoom must be an integer from 0 to 22.');
  }
  if (!Number.isInteger(tileSize) || tileSize <= 0) {
    throw new RangeError('Tile size must be a positive integer.');
  }

  const lon = Math.max(-180, Math.min(180 - Number.EPSILON, longitude));
  const lat = Math.max(-WEB_MERCATOR_MAX_LAT, Math.min(WEB_MERCATOR_MAX_LAT, latitude));
  const scale = 2 ** zoom;
  const x = ((lon + 180) / 360) * scale;
  const latRad = (lat * Math.PI) / 180;
  const y = ((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2) * scale;
  const tileX = Math.max(0, Math.min(scale - 1, Math.floor(x)));
  const tileY = Math.max(0, Math.min(scale - 1, Math.floor(y)));
  const pixelX = Math.max(0, Math.min(tileSize - 1, Math.floor((x - tileX) * tileSize)));
  const pixelY = Math.max(0, Math.min(tileSize - 1, Math.floor((y - tileY) * tileSize)));

  return { z: zoom, x: tileX, y: tileY, pixelX, pixelY };
}

/** AWS Terrain Tiles / Terrarium URL template. */
export function terrariumTileUrl(z: number, x: number, y: number): string {
  if (![z, x, y].every(Number.isInteger) || z < 0 || z > 22 || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) {
    throw new RangeError('Invalid XYZ terrain tile coordinates.');
  }
  return `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
}

/**
 * Calculate slope and downslope aspect using the Horn 3x3 finite-difference method.
 * cellSizeX and cellSizeY are ground distances in metres between neighbouring pixels.
 * The outer one-pixel border and cells containing NoData are returned as NaN.
 */
export function computeHornTerrainMetrics(
  grid: TerrainGrid,
  cellSizeXMetres: number,
  cellSizeYMetres: number
): TerrainMetricsGrid {
  const { width, height, elevations } = grid;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 3 || height < 3 || elevations.length !== width * height) {
    throw new RangeError('Terrain grid must be at least 3x3 and match its elevation array.');
  }
  if (!(cellSizeXMetres > 0) || !(cellSizeYMetres > 0) || !Number.isFinite(cellSizeXMetres) || !Number.isFinite(cellSizeYMetres)) {
    throw new RangeError('Terrain cell sizes must be finite positive metre values.');
  }

  const slopeDegrees = new Float32Array(width * height).fill(Number.NaN);
  const aspectDegrees = new Float32Array(width * height).fill(Number.NaN);
  const at = (x: number, y: number) => elevations[y * width + x];

  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const a = at(x - 1, y - 1), b = at(x, y - 1), c = at(x + 1, y - 1);
      const d = at(x - 1, y),     f = at(x + 1, y);
      const g = at(x - 1, y + 1), h = at(x, y + 1), i = at(x + 1, y + 1);
      if (![a, b, c, d, f, g, h, i].every(Number.isFinite)) continue;

      const dzdx = ((c + 2 * f + i) - (a + 2 * d + g)) / (8 * cellSizeXMetres);
      const dzdy = ((g + 2 * h + i) - (a + 2 * b + c)) / (8 * cellSizeYMetres);
      const slope = Math.atan(Math.hypot(dzdx, dzdy));
      const aspect = (Math.atan2(-dzdx, -dzdy) * 180) / Math.PI;
      const index = y * width + x;
      slopeDegrees[index] = (slope * 180) / Math.PI;
      aspectDegrees[index] = (aspect + 360) % 360;
    }
  }

  return { width, height, slopeDegrees, aspectDegrees };
}

/** Render a grayscale hillshade grid from Horn slope/aspect metrics. */
export function computeHillshadeGrid(
  metrics: TerrainMetricsGrid,
  sunAzimuthDegrees = 315,
  sunAltitudeDegrees = 45
): Uint8Array {
  if (!Number.isFinite(sunAzimuthDegrees) || !Number.isFinite(sunAltitudeDegrees) || sunAltitudeDegrees < 0 || sunAltitudeDegrees > 90) {
    throw new RangeError('Sun azimuth must be finite and sun altitude must be between 0 and 90 degrees.');
  }
  const azimuth = ((sunAzimuthDegrees % 360) * Math.PI) / 180;
  const altitude = (sunAltitudeDegrees * Math.PI) / 180;
  const output = new Uint8Array(metrics.width * metrics.height);
  output.fill(0);

  for (let index = 0; index < output.length; index += 1) {
    const slopeValue = metrics.slopeDegrees[index];
    const aspectValue = metrics.aspectDegrees[index];
    if (!Number.isFinite(slopeValue) || !Number.isFinite(aspectValue)) continue;
    const slope = (slopeValue * Math.PI) / 180;
    const aspect = (aspectValue * Math.PI) / 180;
    const illumination = Math.sin(altitude) * Math.cos(slope)
      + Math.cos(altitude) * Math.sin(slope) * Math.cos(azimuth - aspect);
    output[index] = Math.round(255 * Math.max(0, Math.min(1, illumination)));
  }
  return output;
}
