import {
  createOfflineRegionPlan,
  getXyzTilesForBounds,
  type GeographicBounds,
  type OfflineRegionPlan,
  type OfflineTileSource,
  type XyzTileCoordinate,
} from './offlineRegionPackageEngine';

const DATABASE_NAME = 'mobile-gis-offline-regions';
const DATABASE_VERSION = 2;
const PACKAGE_STORE = 'packages';
const TILE_STORE = 'tiles';
const USAGE_STORE = 'usage';
export const OFFLINE_REGION_MAX_TOTAL_BYTES = 1024 * 1024 * 1024;

export function calculateOfflinePackageStorageBytes(
  currentBytes: number,
  incomingBytes: number,
  replacedBytes = 0,
): number {
  if (![currentBytes, incomingBytes, replacedBytes].every(Number.isFinite)
    || currentBytes < 0 || incomingBytes < 0 || replacedBytes < 0) {
    throw new RangeError('Qiimayaasha kaydka offline-ka waa inay noqdaan tirooyin sax ah oo aan tabanayn.');
  }
  const nextBytes = Math.max(0, currentBytes + incomingBytes - replacedBytes);
  if (nextBytes > OFFLINE_REGION_MAX_TOTAL_BYTES) {
    throw new RangeError('Kaydka offline packages-ka guud wuxuu gaaray xadka 1 GB. Ka saar package hore ama yaree aagga.');
  }
  return nextBytes;
}
export function calculateOfflinePackageTileWrite(
  currentPackageBytes: number,
  incomingBytes: number,
  replacedBytes = 0,
): number {
  if (![currentPackageBytes, incomingBytes, replacedBytes].every(Number.isFinite)
    || currentPackageBytes < 0 || incomingBytes < 0 || replacedBytes < 0) {
    throw new RangeError('Qiimayaasha tile-ka package-ku waa inay noqdaan tirooyin sax ah oo aan tabanayn.');
  }
  const nextBytes = Math.max(0, currentPackageBytes + incomingBytes - replacedBytes);
  if (nextBytes > MAX_PACKAGE_BYTES) {
    throw new RangeError('Xadka dhabta ah ee 300 MB ee package-kan waa la gaaray.');
  }
  return nextBytes;
}

const MAX_PACKAGE_BYTES = 300 * 1024 * 1024;
const MAX_TILE_BYTES = 2 * 1024 * 1024;
const DOWNLOAD_CONCURRENCY = 4;

export interface OfflineRegionPackageInfo {
  id: string;
  name: string;
  bounds: GeographicBounds;
  minZoom: number;
  maxZoom: number;
  sources: OfflineTileSource[];
  totalTiles: number;
  downloadedTiles: number;
  storedBytes: number;
  createdAt: number;
  completedAt: number | null;
  status: 'downloading' | 'paused' | 'complete';
}

interface StoredPackageTile {
  key: string;
  packageId: string;
  sourceId: string;
  z: number;
  x: number;
  y: number;
  blob: Blob;
  size: number;
}

export interface OfflineRegionDownloadProgress {
  packageId: string;
  completedTiles: number;
  totalTiles: number;
  storedBytes: number;
  currentSource: string;
}

let databasePromise: Promise<IDBDatabase | null> | null = null;
let packageListCache: OfflineRegionPackageInfo[] | null = null;
let packageListCacheAt = 0;

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve) => {
    try {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(PACKAGE_STORE)) {
          database.createObjectStore(PACKAGE_STORE, { keyPath: 'id' });
        }
        if (!database.objectStoreNames.contains(TILE_STORE)) {
          const store = database.createObjectStore(TILE_STORE, { keyPath: 'key' });
          store.createIndex('packageId', 'packageId', { unique: false });
          store.createIndex('packageSource', ['packageId', 'sourceId'], { unique: false });
        }
        if (!database.objectStoreNames.contains(USAGE_STORE)) {
          const usageStore = database.createObjectStore(USAGE_STORE, { keyPath: 'key' });
          const upgradeTransaction = request.transaction;
          if (upgradeTransaction) {
            const tilesRequest = upgradeTransaction.objectStore(TILE_STORE).getAll();
            tilesRequest.onsuccess = () => {
              const records = tilesRequest.result as StoredPackageTile[];
              usageStore.put({
                key: 'totalBytes',
                bytes: records.reduce((sum, record) => sum + (record.size || record.blob?.size || 0), 0),
              });
            };
          }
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

function makeId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `region-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function tileKey(packageId: string, sourceId: string, tile: XyzTileCoordinate): string {
  return `${packageId}/${sourceId}/${tile.z}/${tile.x}/${tile.y}`;
}

function buildTileUrl(source: OfflineTileSource, tile: XyzTileCoordinate): string {
  return source.urlTemplate
    .replaceAll('{z}', String(tile.z))
    .replaceAll('{x}', String(tile.x))
    .replaceAll('{y}', String(tile.y));
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Soo dejinta waa la joojiyey.', 'AbortError');
}

async function writePackage(info: OfflineRegionPackageInfo): Promise<void> {
  packageListCache = null;
  const database = await openDatabase();
  if (!database) throw new Error('IndexedDB lama heli karo; package offline ah lama kaydin karo.');
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(PACKAGE_STORE, 'readwrite');
    transaction.objectStore(PACKAGE_STORE).put(info);
    transaction.oncomplete = () => { packageListCache = null; resolve(); };
    transaction.onerror = () => reject(transaction.error ?? new Error('Package metadata lama kaydin karin.'));
    transaction.onabort = () => reject(transaction.error ?? new Error('Kaydinta package-ka waa la joojiyey.'));
  });
}

async function writeTile(record: StoredPackageTile): Promise<void> {
  const database = await openDatabase();
  if (!database) throw new Error('IndexedDB lama heli karo.');
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction([TILE_STORE, USAGE_STORE, PACKAGE_STORE], 'readwrite');
    const tileStore = transaction.objectStore(TILE_STORE);
    const usageStore = transaction.objectStore(USAGE_STORE);
    const packageStore = transaction.objectStore(PACKAGE_STORE);
    const usageRequest = usageStore.get('totalBytes');
    const existingRequest = tileStore.get(record.key);
    const packageRequest = packageStore.get(record.packageId);
    let usageReady = false;
    let existingReady = false;
    let packageReady = false;
    let writeError: Error | null = null;
    const commit = () => {
      if (!usageReady || !existingReady || !packageReady || writeError) return;
      const usage = usageRequest.result as { key: string; bytes: number } | undefined;
      const existing = existingRequest.result as StoredPackageTile | undefined;
      const packageInfo = packageRequest.result as OfflineRegionPackageInfo | undefined;
      if (!packageInfo) {
        writeError = new Error('Package-ka lama helin; tile cusub lama kaydin.');
        transaction.abort();
        return;
      }
      const packageBytes = packageInfo.storedBytes ?? 0;
      const packageDelta = record.size - (existing?.size ?? 0);
      let nextPackageBytes: number;
      try {
        nextPackageBytes = calculateOfflinePackageTileWrite(
          packageBytes,
          record.size,
          existing?.size ?? 0,
        );
      } catch (error) {
        writeError = error instanceof Error ? error : new RangeError('Xadka package-ka waa la dhaafay.');
        transaction.abort();
        return;
      }
      let nextBytes: number;
      try {
        nextBytes = calculateOfflinePackageStorageBytes(
          usage?.bytes ?? 0,
          record.size,
          existing?.size ?? 0,
        );
      } catch (error) {
        writeError = error instanceof Error ? error : new Error('Xadka kaydka offline-ka waa la dhaafay.');
        transaction.abort();
        return;
      }
      usageStore.put({ key: 'totalBytes', bytes: nextBytes });
      tileStore.put(record);
      packageStore.put({
        ...packageInfo,
        storedBytes: nextPackageBytes,
        downloadedTiles: (packageInfo.downloadedTiles ?? 0) + (existing ? 0 : 1),
      });
    };
    usageRequest.onsuccess = () => { usageReady = true; commit(); };
    existingRequest.onsuccess = () => { existingReady = true; commit(); };
    packageRequest.onsuccess = () => { packageReady = true; commit(); };
    transaction.oncomplete = () => { packageListCache = null; resolve(); };
    transaction.onerror = () => reject(writeError ?? transaction.error ?? new Error('Tile lama kaydin karin.'));
    transaction.onabort = () => reject(writeError ?? transaction.error ?? new Error('Kaydinta tile-ka waa la joojiyey.'));
  });
}
async function removePackageRecords(packageId: string): Promise<void> {
  packageListCache = null;
  const database = await openDatabase();
  if (!database) return;
  await new Promise<void>((resolve) => {
    try {
      const transaction = database.transaction([PACKAGE_STORE, TILE_STORE, USAGE_STORE], 'readwrite');
      transaction.objectStore(PACKAGE_STORE).delete(packageId);
      const tileStore = transaction.objectStore(TILE_STORE);
      const index = tileStore.index('packageId');
      const request = index.openCursor(IDBKeyRange.only(packageId));
      let removedBytes = 0;
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          const record = cursor.value as StoredPackageTile;
          removedBytes += record.size || record.blob?.size || 0;
          tileStore.delete(cursor.primaryKey);
          cursor.continue();
          return;
        }
        const usageStore = transaction.objectStore(USAGE_STORE);
        const usageRequest = usageStore.get('totalBytes');
        usageRequest.onsuccess = () => {
          const usage = usageRequest.result as { key: string; bytes: number } | undefined;
          usageStore.put({
            key: 'totalBytes',
            bytes: Math.max(0, (usage?.bytes ?? 0) - removedBytes),
          });
        };
      };
      transaction.oncomplete = () => { packageListCache = null; resolve(); };
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function fetchAndStoreTile(
  packageId: string,
  source: OfflineTileSource,
  tile: XyzTileCoordinate,
  signal?: AbortSignal,
): Promise<number> {
  throwIfAborted(signal);
  let response: Response;
  try {
    response = await fetch(buildTileUrl(source, tile), {
      mode: 'cors',
      credentials: 'omit',
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Soo dejinta waa la joojiyey.', 'AbortError');
    throw new Error(`Tile lama soo dejin karin: ${source.name} z${tile.z}/${tile.x}/${tile.y}.`);
  }
  if (!response.ok) {
    throw new Error(`Tile source ${source.name} waxay soo celisay HTTP ${response.status}.`);
  }
  const blob = await response.blob();
  if (!blob.type.startsWith('image/') || blob.size <= 0 || blob.size > MAX_TILE_BYTES) {
    throw new Error(`Tile-ka ${source.name} ma aha sawir la aqbali karo ama wuxuu ka weyn yahay 2 MB.`);
  }
  throwIfAborted(signal);
  await writeTile({
    key: tileKey(packageId, source.id, tile),
    packageId,
    sourceId: source.id,
    z: tile.z,
    x: tile.x,
    y: tile.y,
    blob,
    size: blob.size,
  });
  return blob.size;
}

async function getStoredPackageTileKeys(packageId: string): Promise<{ keys: Set<string>; bytes: number }> {
  const database = await openDatabase();
  if (!database) throw new Error('IndexedDB lama heli karo.');
  return new Promise((resolve, reject) => {
    try {
      const transaction = database.transaction(TILE_STORE, 'readonly');
      const request = transaction.objectStore(TILE_STORE).index('packageId')
        .getAll(IDBKeyRange.only(packageId)) as IDBRequest<StoredPackageTile[]>;
      request.onsuccess = () => resolve({
        keys: new Set(request.result.map((record) => record.key)),
        bytes: request.result.reduce((sum, record) => sum + record.size, 0),
      });
      request.onerror = () => reject(request.error ?? new Error('Xogta package-ka lama akhrin karin.'));
    } catch (error) {
      reject(error);
    }
  });
}

async function runOfflineRegionPackageDownload(
  info: OfflineRegionPackageInfo,
  validatedPlan: OfflineRegionPlan,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: OfflineRegionDownloadProgress) => void;
  } = {},
): Promise<OfflineRegionPackageInfo> {
  const database = await openDatabase();
  if (!database) throw new Error('IndexedDB lama heli karo qalabkan.');
  const stored = await getStoredPackageTileKeys(info.id);
  const tasks = validatedPlan.sources.flatMap((source) => {
    const sourceTiles: XyzTileCoordinate[] = [];
    for (let zoom = validatedPlan.minZoom; zoom <= validatedPlan.maxZoom; zoom += 1) {
      sourceTiles.push(...getXyzTilesForBounds(validatedPlan.bounds, zoom));
    }
    return sourceTiles.map((tile) => ({ source, tile }));
  });
  const pendingTasks = tasks.filter(({ source, tile }) =>
    !stored.keys.has(tileKey(info.id, source.id, tile)),
  );
  let nextIndex = 0;
  let completedTiles = stored.keys.size;
  let storedBytes = stored.bytes;
  let firstError: unknown = null;
  await writePackage({ ...info, status: 'downloading', downloadedTiles: completedTiles, storedBytes });

  const worker = async () => {
    while (true) {
      if (firstError) return;
      try {
        throwIfAborted(options.signal);
      } catch (error) {
        firstError = error;
        return;
      }
      const index = nextIndex;
      nextIndex += 1;
      if (index >= pendingTasks.length) return;
      const task = pendingTasks[index];
      try {
        const bytes = await fetchAndStoreTile(info.id, task.source, task.tile, options.signal);
        completedTiles += 1;
        storedBytes += bytes;
        if (storedBytes > MAX_PACKAGE_BYTES) {
          throw new RangeError('Xogta dhabta ah ee package-ku waxay dhaaftay xadka 300 MB.');
        }
        options.onProgress?.({
          packageId: info.id,
          completedTiles,
          totalTiles: tasks.length,
          storedBytes,
          currentSource: task.source.name,
        });
      } catch (error) {
        firstError = error;
        return;
      }
    }
  };

  try {
    await Promise.all(Array.from(
      { length: Math.min(DOWNLOAD_CONCURRENCY, pendingTasks.length) },
      () => worker(),
    ));
    if (firstError) throw firstError;
    throwIfAborted(options.signal);
    const complete: OfflineRegionPackageInfo = {
      ...info,
      downloadedTiles: tasks.length,
      totalTiles: tasks.length,
      storedBytes,
      completedAt: Date.now(),
      status: 'complete',
    };
    await writePackage(complete);
    return complete;
  } catch (error) {
    const paused: OfflineRegionPackageInfo = {
      ...info,
      downloadedTiles: completedTiles,
      totalTiles: tasks.length,
      storedBytes,
      completedAt: null,
      status: 'paused',
    };
    await writePackage(paused).catch(() => undefined);
    throw error;
  }
}

export async function downloadOfflineRegionPackage(
  name: string,
  plan: OfflineRegionPlan,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: OfflineRegionDownloadProgress) => void;
  } = {},
): Promise<OfflineRegionPackageInfo> {
  if (!name.trim()) throw new TypeError('Package-ku waa inuu leeyahay magac.');
  const validatedPlan = createOfflineRegionPlan(
    plan.bounds,
    plan.minZoom,
    plan.maxZoom,
    plan.sources,
  );
  if (validatedPlan.totalTiles !== plan.totalTiles) {
    throw new Error('Qorshaha tiles-ka wuu is beddelay; dib u samee qiyaasta.');
  }
  if (validatedPlan.estimatedBytes > MAX_PACKAGE_BYTES) {
    throw new RangeError('Package-kan qiyaastiisu waxay ka badan tahay xadka 300 MB.');
  }
  throwIfAborted(options.signal);
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    const estimate = await navigator.storage.estimate().catch(() => null);
    if (estimate?.quota !== undefined && estimate.usage !== undefined) {
      const available = Math.max(0, estimate.quota - estimate.usage);
      if (available < validatedPlan.estimatedBytes * 1.05) {
        throw new Error('Booska kaydka qalabka kuma filna package-kan. Yaree aagga ama zoom-ka.');
      }
    }
  }
  const database = await openDatabase();
  if (!database) throw new Error('IndexedDB lama heli karo qalabkan.');
  const currentStorage = await getOfflineRegionPackageStorage();
  if (currentStorage.bytes + validatedPlan.estimatedBytes > OFFLINE_REGION_MAX_TOTAL_BYTES) {
    throw new RangeError('Qiyaasta package-kan waxay dhaafaysaa xadka kaydka offline-ka ee guud (1 GB). Ka saar package hore ama yaree aagga/zoom-ka.');
  }
  const info: OfflineRegionPackageInfo = {
    id: makeId(),
    name: name.trim(),
    bounds: validatedPlan.bounds,
    minZoom: validatedPlan.minZoom,
    maxZoom: validatedPlan.maxZoom,
    sources: validatedPlan.sources,
    totalTiles: validatedPlan.totalTiles,
    downloadedTiles: 0,
    storedBytes: 0,
    createdAt: Date.now(),
    completedAt: null,
    status: 'downloading',
  };
  await writePackage(info);
  return runOfflineRegionPackageDownload(info, validatedPlan, options);
}

export async function resumeOfflineRegionPackage(
  packageId: string,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: OfflineRegionDownloadProgress) => void;
  } = {},
): Promise<OfflineRegionPackageInfo> {
  const database = await openDatabase();
  if (!database) throw new Error('IndexedDB lama heli karo qalabkan.');
  const info = await new Promise<OfflineRegionPackageInfo | null>((resolve) => {
    const request = database.transaction(PACKAGE_STORE, 'readonly')
      .objectStore(PACKAGE_STORE).get(packageId);
    request.onsuccess = () => resolve((request.result as OfflineRegionPackageInfo | undefined) ?? null);
    request.onerror = () => resolve(null);
  });
  if (!info || info.status === 'complete') {
    throw new Error('Package-kan lama helin ama hore ayuu u dhammaaday.');
  }
  const validatedPlan = createOfflineRegionPlan(
    info.bounds,
    info.minZoom,
    info.maxZoom,
    info.sources,
  );
  if (validatedPlan.totalTiles !== info.totalTiles) {
    throw new Error('Qorshaha package-ka lama waafajin karo xogtii hore; package-kan dib u samee.');
  }
  const stored = await getStoredPackageTileKeys(packageId);
  if (stored.bytes > MAX_PACKAGE_BYTES) {
    throw new RangeError('Xogta package-kan hore ayay uga badan tahay xadka 300 MB.');
  }
  const globalStorage = await getOfflineRegionPackageStorage();
  if (globalStorage.bytes > OFFLINE_REGION_MAX_TOTAL_BYTES) {
    throw new RangeError('Kaydka guud ee offline-ka wuxuu ka badan yahay xadka 1 GB.');
  }
  return runOfflineRegionPackageDownload(info, validatedPlan, options);
}

async function readOfflineRegionPackages(): Promise<OfflineRegionPackageInfo[]> {
  const database = await openDatabase();
  if (!database) return [];
  return new Promise((resolve) => {
    try {
      const request = database.transaction(PACKAGE_STORE, 'readonly')
        .objectStore(PACKAGE_STORE).getAll();
      request.onsuccess = () => resolve(
        (request.result as OfflineRegionPackageInfo[])
          .sort((a, b) => b.createdAt - a.createdAt),
      );
      request.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function listOfflineRegionPackages(): Promise<OfflineRegionPackageInfo[]> {
  if (packageListCache && Date.now() - packageListCacheAt < 1500) {
    return [...packageListCache];
  }
  packageListCache = (await readOfflineRegionPackages())
    .filter((record) => record.status === 'complete');
  packageListCacheAt = Date.now();
  return [...packageListCache];
}

export async function listOfflineRegionPendingPackages(): Promise<OfflineRegionPackageInfo[]> {
  const pending = (await readOfflineRegionPackages())
    .filter((record) => record.status !== 'complete');
  return Promise.all(pending.map(async (record) => {
    const stored = await getStoredPackageTileKeys(record.id);
    return {
      ...record,
      downloadedTiles: stored.keys.size,
      storedBytes: stored.bytes,
    };
  }));
}

export async function getOfflineRegionTile(
  packageId: string,
  sourceId: string,
  tile: XyzTileCoordinate,
): Promise<Blob | null> {
  const database = await openDatabase();
  if (!database) return null;
  return new Promise((resolve) => {
    try {
      const request = database.transaction(TILE_STORE, 'readonly')
        .objectStore(TILE_STORE).get(tileKey(packageId, sourceId, tile));
      request.onsuccess = () => resolve((request.result as StoredPackageTile | undefined)?.blob ?? null);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function deleteOfflineRegionPackage(packageId: string): Promise<void> {
  await removePackageRecords(packageId);
}

export async function getOfflineRegionPackageStorage(): Promise<{ count: number; bytes: number; tileCount: number }> {
  const database = await openDatabase();
  if (!database) return { count: 0, bytes: 0, tileCount: 0 };
  return new Promise((resolve) => {
    try {
      const transaction = database.transaction([PACKAGE_STORE, TILE_STORE, USAGE_STORE], 'readonly');
      const packagesRequest = transaction.objectStore(PACKAGE_STORE).getAll();
      const tilesRequest = transaction.objectStore(TILE_STORE).getAll();
      const usageRequest = transaction.objectStore(USAGE_STORE).get('totalBytes');
      transaction.oncomplete = () => {
        const packages = packagesRequest.result as OfflineRegionPackageInfo[];
        const tiles = tilesRequest.result as StoredPackageTile[];
        const usage = usageRequest.result as { key: string; bytes: number } | undefined;
        resolve({
          count: packages.filter((item) => item.status === 'complete').length,
          bytes: usage?.bytes ?? tiles.reduce((sum, tile) => sum + tile.size, 0),
          tileCount: tiles.length,
        });
      };
      transaction.onerror = () => resolve({ count: 0, bytes: 0, tileCount: 0 });
      transaction.onabort = () => resolve({ count: 0, bytes: 0, tileCount: 0 });
    } catch {
      resolve({ count: 0, bytes: 0, tileCount: 0 });
    }
  });
}
