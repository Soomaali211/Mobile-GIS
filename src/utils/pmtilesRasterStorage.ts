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
    .map((record) => record.info)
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
      transaction.onerror = () => reject(new Error('PMTiles archive lama kaydin karin. Hubi booska kaydka.'));
      transaction.onabort = () => reject(new Error('Kaydinta PMTiles waa la joojiyey.'));
    } catch {
      reject(new Error('IndexedDB ma kaydin karo PMTiles archive-kan.'));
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
