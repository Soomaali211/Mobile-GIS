import {
  decodeTerrariumImageData,
  terrariumTileUrl,
  type TerrainGrid,
} from './terrainElevationEngine';
import { getStoredPmtilesTerrariumTile, listPmtilesRasterArchives } from './pmtilesRasterStorage';
import {
  getOfflineRegionTile,
  listOfflineRegionPackages,
} from './offlineRegionPackageStorage';

interface StoredTerrainTile {
  key: string;
  blob: Blob;
  size: number;
  lastAccess: number;
}

const DATABASE_NAME = 'mobile-gis-terrain-cache';
const DATABASE_VERSION = 1;
const STORE_NAME = 'tiles';
const MAX_CACHE_BYTES = 96 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 400;
const MAX_TILE_BYTES = 2 * 1024 * 1024;

let databasePromise: Promise<IDBDatabase | null> | null = null;
let cacheGeneration = 0;
const pendingTiles = new Map<string, Promise<TerrainGrid>>();
let pmtilesInfoCache: Awaited<ReturnType<typeof listPmtilesRasterArchives>> | null = null;
let pmtilesInfoCacheAt = 0;

async function readPmtilesTerrariumTile(z: number, x: number, y: number): Promise<Blob | null> {
  if (!pmtilesInfoCache || Date.now() - pmtilesInfoCacheAt > 1500) {
    pmtilesInfoCache = await listPmtilesRasterArchives();
    pmtilesInfoCacheAt = Date.now();
  }
  for (const archive of pmtilesInfoCache) {
    if (archive.elevationEncoding !== 'terrarium' || z < archive.minZoom || z > archive.maxZoom) continue;
    const [west, south, east, north] = archive.bounds;
    const tileCount = 2 ** z;
    const tileWest = (x / tileCount) * 360 - 180;
    const tileEast = ((x + 1) / tileCount) * 360 - 180;
    const tileNorth = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / tileCount))) * 180) / Math.PI;
    const tileSouth = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / tileCount))) * 180) / Math.PI;
    if (tileEast <= west || tileWest >= east || tileNorth <= south || tileSouth >= north) continue;
    const tile = await getStoredPmtilesTerrariumTile(archive.id, z, x, y);
    if (tile) return tile;
  }
  return null;
}

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve) => {
    try {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORE_NAME)) {
          const store = database.createObjectStore(STORE_NAME, { keyPath: 'key' });
          store.createIndex('lastAccess', 'lastAccess', { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return databasePromise;
}

async function readCachedBlob(key: string): Promise<Blob | null> {
  const database = await openDatabase();
  if (!database) return null;

  return new Promise((resolve) => {
    try {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(key);
      request.onsuccess = () => {
        const record = request.result as StoredTerrainTile | undefined;
        if (!record?.blob) {
          resolve(null);
          return;
        }
        record.lastAccess = Date.now();
        store.put(record);
        resolve(record.blob);
      };
      request.onerror = () => resolve(null);
      transaction.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function trimCache(database: IDBDatabase): Promise<void> {
  await new Promise<void>((resolve) => {
    try {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.getAll();
      request.onsuccess = () => {
        const records = (request.result as StoredTerrainTile[]).sort(
          (a, b) => a.lastAccess - b.lastAccess,
        );
        let totalBytes = records.reduce((sum, record) => sum + (record.size || record.blob?.size || 0), 0);
        let count = records.length;
        for (const record of records) {
          if (totalBytes <= MAX_CACHE_BYTES && count <= MAX_CACHE_ENTRIES) break;
          store.delete(record.key);
          totalBytes -= record.size || record.blob?.size || 0;
          count -= 1;
        }
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getTerrariumTileCacheStats(): Promise<{ tileCount: number; bytes: number }> {
  const database = await openDatabase();
  if (!database) return { tileCount: 0, bytes: 0 };
  return new Promise((resolve) => {
    try {
      const transaction = database.transaction(STORE_NAME, 'readonly');
      const request = transaction.objectStore(STORE_NAME).getAll();
      request.onsuccess = () => {
        const records = request.result as StoredTerrainTile[];
        resolve({
          tileCount: records.length,
          bytes: records.reduce((sum, record) => sum + (record.size || record.blob?.size || 0), 0),
        });
      };
      request.onerror = () => resolve({ tileCount: 0, bytes: 0 });
      transaction.onabort = () => resolve({ tileCount: 0, bytes: 0 });
    } catch {
      resolve({ tileCount: 0, bytes: 0 });
    }
  });
}

export async function clearTerrariumTileCache(): Promise<void> {
  // Invalidate in-flight fetches before clearing so a late response cannot
  // silently repopulate a cache the user explicitly cleared.
  cacheGeneration += 1;
  pendingTiles.clear();
  const database = await openDatabase();
  if (!database) return;
  await new Promise<void>((resolve) => {
    try {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).clear();
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function writeCachedBlob(key: string, blob: Blob): Promise<void> {
  if (blob.size <= 0 || blob.size > MAX_TILE_BYTES) return;
  const database = await openDatabase();
  if (!database) return;

  await new Promise<void>((resolve) => {
    try {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const record: StoredTerrainTile = {
        key,
        blob,
        size: blob.size,
        lastAccess: Date.now(),
      };
      transaction.objectStore(STORE_NAME).put(record);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
  await trimCache(database);
}

async function readPackagedTerrariumTile(z: number, x: number, y: number): Promise<Blob | null> {
  const packages = await listOfflineRegionPackages();
  for (const packageInfo of packages) {
    const source = packageInfo.sources.find((item) => item.id === 'dem-terrarium');
    if (!source || z < packageInfo.minZoom) continue;
    const sourceZoom = Math.min(z, packageInfo.maxZoom);
    const scale = 2 ** (z - sourceZoom);
    const sourceTile = {
      z: sourceZoom,
      x: Math.floor(x / scale),
      y: Math.floor(y / scale),
    };
    const sourceTileCount = 2 ** sourceZoom;
    const tileWest = (sourceTile.x / sourceTileCount) * 360 - 180;
    const tileEast = ((sourceTile.x + 1) / sourceTileCount) * 360 - 180;
    const tileNorth = (Math.atan(Math.sinh(Math.PI * (1 - (2 * sourceTile.y) / sourceTileCount))) * 180) / Math.PI;
    const tileSouth = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (sourceTile.y + 1)) / sourceTileCount))) * 180) / Math.PI;
    if (
      tileEast <= packageInfo.bounds.west || tileWest >= packageInfo.bounds.east ||
      tileNorth <= packageInfo.bounds.south || tileSouth >= packageInfo.bounds.north
    ) continue;
    const blob = await getOfflineRegionTile(packageInfo.id, source.id, sourceTile);
    if (blob) return blob;
  }
  return null;
}

async function fetchTileBlob(z: number, x: number, y: number, generation: number): Promise<Blob> {
  const key = `terrarium-v1/${z}/${x}/${y}`;
  const cached = await readCachedBlob(key);
  if (cached) return cached;

  const packaged = await readPackagedTerrariumTile(z, x, y);
  if (packaged) return packaged;

  const pmtiles = await readPmtilesTerrariumTile(z, x, y);
  if (pmtiles) return pmtiles;

  let response: Response;
  try {
    response = await fetch(terrariumTileUrl(z, x, y), { mode: 'cors' });
  } catch {
    throw new Error('DEM tile-kan kuma jiro kaydka offline-ka, internet-kana lama heli karo.');
  }
  if (!response.ok) {
    throw new Error(`DEM tile lama helin (HTTP ${response.status}).`);
  }

  const blob = await response.blob();
  if (!blob.type.includes('image') || blob.size > MAX_TILE_BYTES) {
    throw new Error('DEM tile-ku ma aha sawir PNG sax ah ama wuu ka weyn yahay xadka la oggol yahay.');
  }
  if (generation === cacheGeneration) await writeCachedBlob(key, blob);
  return blob;
}

async function decodeTileBlob(blob: Blob): Promise<TerrainGrid> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('Canvas lama heli karo.');
      context.drawImage(bitmap, 0, 0);
      return decodeTerrariumImageData(context.getImageData(0, 0, canvas.width, canvas.height));
    } finally {
      bitmap.close();
    }
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('DEM tile sawir ahaan looma akhrin karin.'));
      image.src = objectUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth || 256;
    canvas.height = image.naturalHeight || 256;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Canvas lama heli karo.');
    context.drawImage(image, 0, 0);
    return decodeTerrariumImageData(context.getImageData(0, 0, canvas.width, canvas.height));
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Load a Terrarium DEM tile through a bounded RAM cache and a persistent,
 * best-effort IndexedDB cache. Cached tiles remain available without network.
 */
export function loadTerrariumGrid(
  z: number,
  x: number,
  y: number,
  memoryCache: Map<string, TerrainGrid>,
): Promise<TerrainGrid> {
  if (![z, x, y].every(Number.isInteger) || z < 0 || z > 15) {
    return Promise.reject(new RangeError('Terrarium tile coordinates are outside supported zoom levels 0–15.'));
  }
  const worldTileCount = 2 ** z;
  if (x < 0 || y < 0 || x >= worldTileCount || y >= worldTileCount) {
    return Promise.reject(new RangeError('Terrarium tile coordinates are outside the world bounds.'));
  }

  const key = `${z}/${x}/${y}`;
  const inMemory = memoryCache.get(key);
  if (inMemory) {
    memoryCache.delete(key);
    memoryCache.set(key, inMemory);
    return Promise.resolve(inMemory);
  }

  const pending = pendingTiles.get(key);
  if (pending) return pending;

  const generation = cacheGeneration;
  let task: Promise<TerrainGrid>;
  task = fetchTileBlob(z, x, y, generation)
    .then(decodeTileBlob)
    .then((grid) => {
      if (generation === cacheGeneration) {
        memoryCache.set(key, grid);
        while (memoryCache.size > 12) {
          const oldestKey = memoryCache.keys().next().value;
          if (!oldestKey) break;
          memoryCache.delete(oldestKey);
        }
      }
      return grid;
    })
    .finally(() => {
      // An older request must not remove a newer request registered after clear.
      if (pendingTiles.get(key) === task) pendingTiles.delete(key);
    });

  pendingTiles.set(key, task);
  return task;
}
