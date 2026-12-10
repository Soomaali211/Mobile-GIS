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

/**
 * Build a one-pixel halo around a DEM tile from its 8 neighbours.
 * Neighbour keys are "dx,dy" offsets (-1..1); missing neighbours are
 * edge-padded from the centre tile so outer world/NoData boundaries stay safe.
 */
export function addTerrainGridNeighbourHalo(
  centre: TerrainGrid,
  neighbours: ReadonlyMap<string, TerrainGrid>
): TerrainGrid {
  const { width, height, elevations } = centre;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 || elevations.length !== width * height) {
    throw new RangeError('Centre terrain grid must be at least 2x2 and match its elevation array.');
  }
  for (const grid of neighbours.values()) {
    if (grid.width !== width || grid.height !== height || grid.elevations.length !== width * height) {
      throw new RangeError('Neighbour terrain grids must have matching dimensions.');
    }
  }

  const outputWidth = width + 2;
  const outputHeight = height + 2;
  const output = new Float32Array(outputWidth * outputHeight);
  for (let y = -1; y <= height; y += 1) {
    for (let x = -1; x <= width; x += 1) {
      const dx = x < 0 ? -1 : x >= width ? 1 : 0;
      const dy = y < 0 ? -1 : y >= height ? 1 : 0;
      const neighbour = dx === 0 && dy === 0 ? centre : neighbours.get(`${dx},${dy}`);
      const source = neighbour ?? centre;
      const sourceX = neighbour
        ? (dx < 0 ? width - 1 : dx > 0 ? 0 : x)
        : (dx < 0 ? 0 : dx > 0 ? width - 1 : x);
      const sourceY = neighbour
        ? (dy < 0 ? height - 1 : dy > 0 ? 0 : y)
        : (dy < 0 ? 0 : dy > 0 ? height - 1 : y);
      output[(y + 1) * outputWidth + x + 1] = source.elevations[sourceY * width + sourceX];
    }
  }
  return { width: outputWidth, height: outputHeight, elevations: output };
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
      if (![a, b, c, d, elevations[y * width + x], f, g, h, i].every(Number.isFinite)) continue;

      const dzdx = ((c + 2 * f + i) - (a + 2 * d + g)) / (8 * cellSizeXMetres);
      const dzdy = ((g + 2 * h + i) - (a + 2 * b + c)) / (8 * cellSizeYMetres);
      const slope = Math.atan(Math.hypot(dzdx, dzdy));
      // Grid rows increase southward; convert the north/south derivative before deriving azimuth.
      const aspect = (Math.atan2(-dzdx, dzdy) * 180) / Math.PI;
      const index = y * width + x;
      slopeDegrees[index] = (slope * 180) / Math.PI;
      aspectDegrees[index] = (aspect + 360) % 360;
    }
  }

  return { width, height, slopeDegrees, aspectDegrees };
}

export interface TerrainContourPoint {
  x: number;
  y: number;
}

export interface TerrainContourSegment {
  elevationMetres: number;
  start: TerrainContourPoint;
  end: TerrainContourPoint;
}

/**
 * Generate marching-squares contour segments in grid pixel coordinates.
 * Segments can be joined into polylines by matching their endpoints in a renderer.
 * NoData cells are skipped; interval must be positive and output is capped defensively.
 */
export function generateTerrainContourSegments(
  grid: TerrainGrid,
  intervalMetres: number,
  baseElevationMetres = 0,
  maxContourLevels = 500,
  maxSegments = 1_000_000
): TerrainContourSegment[] {
  const { width, height, elevations } = grid;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 || elevations.length !== width * height) {
    throw new RangeError('Contour grid must be at least 2x2 and match its elevation array.');
  }
  if (!(intervalMetres > 0) || !Number.isFinite(intervalMetres) || !Number.isFinite(baseElevationMetres)) {
    throw new RangeError('Contour interval must be positive and contour base must be finite.');
  }

  let minimum = Infinity;
  let maximum = -Infinity;
  for (const elevation of elevations) {
    if (!Number.isFinite(elevation)) continue;
    minimum = Math.min(minimum, elevation);
    maximum = Math.max(maximum, elevation);
  }
  if (!Number.isFinite(minimum) || !Number.isFinite(maximum)) return [];

  const firstIndex = Math.ceil((minimum - baseElevationMetres) / intervalMetres);
  const lastIndex = Math.floor((maximum - baseElevationMetres) / intervalMetres);
  if (lastIndex < firstIndex) return [];
  if (lastIndex - firstIndex + 1 > maxContourLevels) {
    throw new RangeError(`Contour request exceeds the ${maxContourLevels} level safety limit.`);
  }

  const segments: TerrainContourSegment[] = [];
  const at = (x: number, y: number) => elevations[y * width + x];
  const edgePairs: Array<[number, number]> = [[0, 1], [1, 2], [2, 3], [3, 0]];

  for (let levelIndex = firstIndex; levelIndex <= lastIndex; levelIndex += 1) {
    const level = baseElevationMetres + levelIndex * intervalMetres;
    for (let y = 0; y < height - 1; y += 1) {
      for (let x = 0; x < width - 1; x += 1) {
        const values = [at(x, y), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1)];
        if (!values.every(Number.isFinite)) continue;
        const corners: TerrainContourPoint[] = [
          { x, y }, { x: x + 1, y }, { x: x + 1, y: y + 1 }, { x, y: y + 1 },
        ];
        const intersections: Array<{ edge: number; point: TerrainContourPoint }> = [];

        edgePairs.forEach(([a, b], edge) => {
          const va = values[a], vb = values[b];
          if ((va < level && vb >= level) || (vb < level && va >= level)) {
            const fraction = (level - va) / (vb - va);
            intersections.push({
              edge,
              point: {
                x: corners[a].x + (corners[b].x - corners[a].x) * fraction,
                y: corners[a].y + (corners[b].y - corners[a].y) * fraction,
              },
            });
          }
        });

        const unique = intersections.filter((item, index, all) =>
          all.findIndex((candidate) =>
            Math.abs(candidate.point.x - item.point.x) < 1e-9
            && Math.abs(candidate.point.y - item.point.y) < 1e-9
          ) === index
        );
        const pairs: Array<[number, number]> = [];
        if (unique.length === 2) pairs.push([0, 1]);
        else if (unique.length === 4) {
          const centreIsHigh = values.reduce((sum, value) => sum + value, 0) / 4 >= level;
          const topLeftIsHigh = values[0] >= level;
          // Resolve the saddle by connecting around the low diagonal when the
          // cell centre is high, or around the high diagonal when it is low.
          // The diagonal orientation matters; centre height alone is insufficient.
          if (centreIsHigh === topLeftIsHigh) pairs.push([0, 1], [2, 3]);
          else pairs.push([0, 3], [1, 2]);
        }

        for (const [a, b] of pairs) {
          if (segments.length >= maxSegments) {
            throw new RangeError(`Contour request exceeds the ${maxSegments} segment safety limit.`);
          }
          segments.push({
            elevationMetres: level,
            start: unique[a].point,
            end: unique[b].point,
          });
        }
      }
    }
  }
  return segments;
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
