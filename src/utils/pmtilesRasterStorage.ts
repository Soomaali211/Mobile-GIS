import { FileSource, PMTiles, TileType, type Header } from 'pmtiles';

const DATABASE_NAME = 'mobile-gis-pmtiles-archives';
const DATABASE_VERSION = 1;
const STORE_NAME = 'archives';
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024 * 1024;

export interface PmtilesRasterArchiveInfo {
  id: string;
  name: string;
  size: number;
  addedAt: number;
  minZoom: number;
  maxZoom: number;
  bounds: [number, number, number, number];
  tileFormat: 'png' | 'jpeg' | 'webp' | 'avif';
  attribution: string;
  description: string;
  elevationEncoding: 'terrarium' | null;
}

interface StoredPmtilesArchive {
  info: PmtilesRasterArchiveInfo;
  blob: Blob;
}

let databasePromise: Promise<IDBDatabase | null> | null = null;

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve) => {
    try {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME, { keyPath: 'info.id' });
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

function getRasterFormat(tileType: number): PmtilesRasterArchiveInfo['tileFormat'] | null {
  if (tileType === TileType.Png) return 'png';
  if (tileType === TileType.Jpeg) return 'jpeg';
  if (tileType === TileType.Webp) return 'webp';
  if (tileType === TileType.Avif) return 'avif';
  return null;
}

export function getPmtilesElevationEncoding(metadata: unknown, tileFormat: PmtilesRasterArchiveInfo['tileFormat']): 'terrarium' | null {
  if (tileFormat !== 'png' || !metadata || typeof metadata !== 'object') return null;
  const record = metadata as Record<string, unknown>;
  const declared = record.encoding ?? record.tile_encoding;
  return typeof declared === 'string' && declared.trim().toLowerCase() === 'terrarium'
    ? 'terrarium'
    : null;
}

function toArchiveInfo(
  file: File,
  header: Header,
  metadata: unknown,
): PmtilesRasterArchiveInfo {
  const metadataRecord = metadata && typeof metadata === 'object'
    ? metadata as Record<string, unknown>
    : {};
  const tileFormat = getRasterFormat(header.tileType);
  if (!tileFormat) {
    throw new Error('PMTiles-kan ma aha raster PNG/JPEG/WebP/AVIF. Vector MVT lama furayo sababtoo ah app-ku wuxuu isticmaalayaa Leaflet oo keliya.');
  }
  const attribution = typeof metadataRecord.attribution === 'string'
    ? metadataRecord.attribution.replace(/[&<>"']/g, (character) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    })[character] ?? character)
    : '';
  const description = typeof metadataRecord.description === 'string'
    ? metadataRecord.description
    : '';
  const id = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `pmtiles-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  return {
    id,
    name: file.name,
    size: file.size,
    addedAt: Date.now(),
    minZoom: header.minZoom,
    maxZoom: header.maxZoom,
    bounds: [header.minLon, header.minLat, header.maxLon, header.maxLat],
    tileFormat,
    attribution,
    description,
    elevationEncoding: getPmtilesElevationEncoding(metadata, tileFormat),
  };
}

function validateHeader(header: Header): void {
  if (header.specVersion !== 3) {
    throw new Error(`PMTiles spec version ${header.specVersion} lama taageero; waxaa loo baahan yahay v3.`);
  }
  if (!Number.isInteger(header.minZoom) || !Number.isInteger(header.maxZoom)
    || header.minZoom < 0 || header.maxZoom > 26 || header.minZoom > header.maxZoom) {
    throw new Error('PMTiles zoom range-ku sax ma aha.');
  }
  if (![header.minLon, header.minLat, header.maxLon, header.maxLat].every(Number.isFinite)
    || header.minLon < -180 || header.maxLon > 180
    || header.minLat < -90 || header.maxLat > 90
    || header.minLon > header.maxLon || header.minLat > header.maxLat) {
    throw new Error('PMTiles bounds-ku sax ma aha.');
  }
}

async function getAllStoredArchives(): Promise<StoredPmtilesArchive[]> {
  const database = await openDatabase();
  if (!database) return [];
  return new Promise((resolve) => {
    try {
      const transaction = database.transaction(STORE_NAME, 'readonly');
      const request = transaction.objectStore(STORE_NAME).getAll();
      request.onsuccess = () => resolve(request.result as StoredPmtilesArchive[]);
      request.onerror = () => resolve([]);
      transaction.onabort = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function listPmtilesRasterArchives(): Promise<PmtilesRasterArchiveInfo[]> {
  const records = await getAllStoredArchives();
  return records
    .map((record) => ({ ...record.info, elevationEncoding: record.info.elevationEncoding ?? null }))
    .sort((a, b) => b.addedAt - a.addedAt);
}

export async function importPmtilesRasterArchive(file: File): Promise<PmtilesRasterArchiveInfo> {
  if (!file.name.toLowerCase().endsWith('.pmtiles')) {
    throw new Error('Dooro fayl leh kordhinta .pmtiles.');
  }
  if (file.size < 127 || file.size > MAX_ARCHIVE_BYTES) {
    throw new Error('PMTiles file-ku waa inuu ka weyn yahay 127 bytes kana yaraan yahay 512 MB.');
  }

  const database = await openDatabase();
  if (!database) {
    throw new Error('Kaydka joogtada ah (IndexedDB) lama heli karo qalabkan.');
  }

  const currentArchives = await getAllStoredArchives();
  const totalBytes = currentArchives.reduce((sum, record) => sum + record.info.size, 0);
  if (totalBytes + file.size > MAX_TOTAL_BYTES) {
    throw new Error('Kaydka PMTiles wuxuu dhaafayaa xadka 1 GB. Ka saar archive aan loo baahnayn.');
  }

  // Storage estimates are advisory: WebView/browser implementations may omit them
  // or report approximate values, so only block when the remaining quota is known.
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const estimate = await navigator.storage.estimate();
      if (typeof estimate.quota === 'number' && typeof estimate.usage === 'number') {
        const availableBytes = Math.max(0, estimate.quota - estimate.usage);
        const requiredBytes = Math.ceil(file.size * 1.05);
        if (availableBytes < requiredBytes) {
          const availableMb = (availableBytes / (1024 * 1024)).toFixed(1);
          const requiredMb = (requiredBytes / (1024 * 1024)).toFixed(1);
          throw new Error(
            `Booska kaydka qalabka kuma filna: waxaa jira qiyaastii ${availableMb} MB, halka archive-kan iyo kaydka dheeraadka ahi u baahan yihiin ${requiredMb} MB. Ka saar faylal kale ama dooro archive ka yar.`,
          );
        }
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Booska kaydka qalabka kuma filna:')) {
        throw error;
      }
      // Continue to the IndexedDB write; the transaction remains authoritative.
    }
  }

  const sourceFile = new File([file], file.name, { type: 'application/vnd.pmtiles' });
  const archive = new PMTiles(new FileSource(sourceFile));
  const header = await archive.getHeader();
  validateHeader(header);
  const metadata = await archive.getMetadata().catch(() => ({}));
  const info = toArchiveInfo(file, header, metadata);
  const record: StoredPmtilesArchive = {
    info,
    blob: new Blob([file], { type: 'application/vnd.pmtiles' }),
  };

  await new Promise<void>((resolve, reject) => {
    try {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).add(record);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => {
        const errorName = transaction.error?.name;
        reject(new Error(
          errorName === 'QuotaExceededError'
            ? 'Booska kaydka qalabka wuu dhammaaday. Ka saar PMTiles archive hore ama faylal kale, dabadeed mar kale isku day.'
            : 'PMTiles archive lama kaydin karin. Hubi oggolaanshaha iyo booska kaydka.',
        ));
      };
      transaction.onabort = () => {
        const errorName = transaction.error?.name;
        reject(new Error(
          errorName === 'QuotaExceededError'
            ? 'Kaydinta PMTiles waa la joojiyey sababtoo ah booska kaydka kuma filna.'
            : 'Kaydinta PMTiles waa la joojiyey.',
        ));
      };
    } catch (error) {
      reject(new Error(
        error instanceof DOMException && error.name === 'QuotaExceededError'
          ? 'Booska kaydka qalabka wuu dhammaaday. Ka saar archive hore ama faylal kale.'
          : 'IndexedDB ma kaydin karo PMTiles archive-kan.',
      ));
    }
  });

  return info;
}

async function getStoredArchive(id: string): Promise<StoredPmtilesArchive | null> {
  const database = await openDatabase();
  if (!database) return null;
  return new Promise((resolve) => {
    try {
      const transaction = database.transaction(STORE_NAME, 'readonly');
      const request = transaction.objectStore(STORE_NAME).get(id);
      request.onsuccess = () => resolve((request.result as StoredPmtilesArchive | undefined) ?? null);
      request.onerror = () => resolve(null);
      transaction.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function openStoredPmtilesRasterArchive(id: string): Promise<PMTiles | null> {
  const record = await getStoredArchive(id);
  if (!record) return null;
  const file = new File([record.blob], record.info.name, { type: 'application/vnd.pmtiles' });
  return new PMTiles(new FileSource(file));
}

export async function deletePmtilesRasterArchive(id: string): Promise<void> {
  const database = await openDatabase();
  if (!database) return;
  await new Promise<void>((resolve) => {
    try {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).delete(id);
      openArchiveCache.delete(id);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getPmtilesRasterArchiveStorage(): Promise<{ count: number; bytes: number }> {
  const records = await getAllStoredArchives();
  return {
    count: records.length,
    bytes: records.reduce((sum, record) => sum + record.info.size, 0),
  };
}


const openArchiveCache = new Map<string, { archive: PMTiles; info: PmtilesRasterArchiveInfo }>();

/** Read an explicitly Terrarium-encoded PNG tile from a stored PMTiles archive. */
export async function getStoredPmtilesTerrariumTile(
  id: string,
  z: number,
  x: number,
  y: number,
): Promise<Blob | null> {
  let cached = openArchiveCache.get(id);
  if (!cached) {
    const record = await getStoredArchive(id);
    if (!record) return null;
    const archive = await openStoredPmtilesRasterArchive(id);
    if (!archive) return null;
    cached = { archive, info: record.info };
    openArchiveCache.set(id, cached);
    while (openArchiveCache.size > 4) {
      const oldest = openArchiveCache.keys().next().value;
      if (!oldest) break;
      openArchiveCache.delete(oldest);
    }
  }
  const info = cached.info;
  if (info.elevationEncoding !== 'terrarium' || z < info.minZoom || z > info.maxZoom) return null;
  const tileCount = 2 ** z;
  if (![z, x, y].every(Number.isInteger) || z < 0 || z > 26 || x < 0 || y < 0 || x >= tileCount || y >= tileCount) return null;
  try {
    const tile = await cached.archive.getZxy(z, x, y);
    if (!tile?.data) return null;
    const bytes = new Uint8Array(tile.data).buffer;
    return new Blob([bytes], { type: 'image/png' });
  } catch {
    return null;
  }
}
