import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { leafletRasterLayer } from 'pmtiles';
import { deletePmtilesRasterArchive, getPmtilesRasterArchiveStorage, importPmtilesRasterArchive, listPmtilesRasterArchives, openStoredPmtilesRasterArchive, type PmtilesRasterArchiveInfo } from '../utils/pmtilesRasterStorage';
import { addTerrainGridNeighbourHalo, computeHillshadeGrid, computeHornTerrainMetrics, generateTerrainContourSegments, lonLatToTerrainTilePixel, type TerrainGrid } from '../utils/terrainElevationEngine';
import { clearTerrariumTileCache, getTerrariumTileCacheStats, loadTerrariumGrid } from '../utils/terrainTileStorage';
import { createRasterLayerState, getOrderedRasterLayers, moveRasterLayer } from '../utils/rasterLayerManager';
import {
  createOfflineRegionPlan,
  formatOfflineBytes,
  type OfflineRegionPlan,
  type OfflineTileSource,
} from '../utils/offlineRegionPackageEngine';
import {
  deleteOfflineRegionPackage,
  getOfflineRegionTile,
  downloadOfflineRegionPackage,
  getOfflineRegionPackageStorage,
  listOfflineRegionPackages,
  listOfflineRegionPendingPackages,
  resumeOfflineRegionPackage,
  OFFLINE_REGION_MAX_TOTAL_BYTES,
  type OfflineRegionDownloadProgress,
  type OfflineRegionPackageInfo,
} from '../utils/offlineRegionPackageStorage';
import {
  ArrowDown,
  ArrowUp,
  Check,
  CircleDot,
  Crosshair,
  FileText,
  FolderOpen,
  Globe,
  Layers,
  Lasso,
  Loader2,
  LocateFixed,
  MapPin,
  Maximize2,
  Minus,
  Mountain,
  MousePointerClick,
  Palette,
  Pentagon,
  Plus,
  Printer,
  RotateCcw,
  Route,
  Satellite,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import { AssetQualityTier, SavedInheritanceCase } from '../types/inheritance';
import {
  FairLandAllocationResult,
  GeneratedBlock,
  GeneratedPlot,
  LandAllocationMode,
  LandSubdivisionState,
  NashqadWorkflowSummary,
  Point2D,
  SubdivisionComputationResult,
} from '../types/landSubdivision';
import {
  HtmlGeoJsonSlot,
  LAND_ALLOCATION_MODE_METADATA,
  TIER_METADATA,
  createAuditEntry,
  formatPlotQtyCompact,
  getDistinctHeirColor,
  getEffectivePlotTier,
} from '../utils/landSubdivisionEngine';
import {
  MapSelectionTarget,
  MapSpatialSelectionResult,
  applyManualTierByBlock,
  applyManualTierByPlot,
  applyManualTierToSelectedFeatures,
  buildDemSamplerForSubdivision,
  computeAutomaticDemAndRoadTiers,
  resolveNearestCityConnectingRoad,
  selectMapFeaturesByFreehandUtm,
  selectMapFeaturesByPolygonUtm,
  selectMapFeaturesByRadiusUtm,
} from '../utils/demAndRoadTierEngine';
import { useOnlineStatus } from '../utils/usePWAInstall';
import {
  FarmCartographicReport,
  HEERARKA_MAP_COLORS,
  LAYOUT11_PALETTE,
  Layout11CategoryKey,
  PlotCartographicProfile,
  computeFarmCartographicReport,
} from '../utils/pdfCartographyEngine';
import { CartographicPdfDocMode } from './FarmCartographicPdfModal';
import { NashqadFabAndModals, NashqadSummaryCard } from './NashqadFabAndModals';
import {
  LayerDrawRequest,
  MapMeasurementManager,
  OfficialCreateRequest,
  SavedMeasurement,
} from './MapMeasurementManager';
import { SpecialRoadsManagerModal } from './SpecialRoadsManagerModal';
import { ProjectManagementModal } from './ProjectManagementModal';
import {
  SampleBlockAxisAlignOptions,
  alignAllBlocksToSampleBlock,
  buildManualDrawnExtraOverlayLayer,
  inspectSampleBlockMetricsFromGeoJson,
  runSameeNashqadWorkflow,
} from '../utils/nashqadWorkflowEngine';
import { SampleBlockAxisControlCard } from './SampleBlockAxisControlCard';
import { computeUnifiedFarmMetrics } from '../utils/unifiedMetrics';
import {
  FarmPlotLocateResult,
  FusedGpsState,
  GpsDatumOffsetMeters,
  GpsFixSample,
  LocatableFarmPlot,
  applyDatumOffsetToLatLng,
  computeDatumOffsetMetersBetweenPoints,
  fuseGpsSample,
  locatePointOnFarm,
} from '../utils/precisionGpsEngine';
import {
  startNativePrecisionGpsWatch,
  stopNativePrecisionGpsWatch,
} from '../utils/androidApkBridge';
import {
  OfficialBoundaryClipContext,
  clipPolygonRingToBoundaryUtm,
  clipPolylineToBoundaryUtm,
  findSafeClippedLabelPointUtm,
  isLonLatWithinExpandedBoundaryBox,
  isPointInBoundaryContextUtm,
  resolveOfficialBoundaryContext,
} from '../utils/boundaryDisplayClipper';
import { isCaseVisibleOnMap } from '../utils/caseManagementEngine';
import {
  CoVisibleProjectOverlay,
  computeCoVisibleProjectOverlays,
  getVisibleOnMapCases,
} from '../utils/multiProjectMapEngine';

export type BasemapMode =
  | 'google_satellite'
  | 'satellite'
  | 'osm'
  | 'topographic'
  | 'paper_pdf'
  | 'offline_vector';
type HillshadeBlendMode = 'normal' | 'multiply' | 'screen' | 'overlay' | 'soft-light' | 'darken' | 'lighten';
type RasterOverlayKey = 'topographic' | 'hillshade';
const DEFAULT_RASTER_OVERLAY_ORDER: RasterOverlayKey[] = ['topographic', 'hillshade'];

const OFFLINE_REGION_TILE_SOURCES: OfflineTileSource[] = [
  { id: 'dem-terrarium', name: 'DEM (Terrarium)', urlTemplate: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png', attribution: 'AWS Terrain Tiles (Terrarium); source terms apply.', estimatedTileBytes: 28_000 },
  { id: 'opentopomap', name: 'Topographic (OpenTopoMap)', urlTemplate: 'https://tile.opentopomap.org/{z}/{x}/{y}.png', attribution: 'Map data: © OpenStreetMap contributors, SRTM | Map style: © OpenTopoMap (CC-BY-SA).', estimatedTileBytes: 35_000 },
  { id: 'esri-hillshade', name: 'Hillshade (Esri)', urlTemplate: 'https://services.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}', attribution: 'Sources: Esri and the GIS User Community.', estimatedTileBytes: 24_000 },
  { id: 'esri-imagery', name: 'Satellite imagery (Esri)', urlTemplate: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', attribution: 'Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community.', estimatedTileBytes: 55_000 },
];
export type MapCartographicStyle = 'nashqad' | 'layout11' | 'heerarka' | 'inheritance';
export type MapQuickPlotFilter =
  | 'all'
  | 'buuxa'
  | 'partial_qayb'
  | 'doox'
  | 'kale_named'
  | 'available'
  | 'assigned';

type RightRailPanelId = 'selection' | 'layers' | 'tiers' | 'legends' | null;
type MapVectorLayerKey =
  | 'plots'
  | 'blocks'
  | 'roads'
  | 'cityRoad'
  | 'specialAreas'
  | 'extraLayers'
  | 'boundary';
const DEFAULT_MAP_LAYER_ORDER: MapVectorLayerKey[] = [
  'plots',
  'blocks',
  'roads',
  'cityRoad',
  'specialAreas',
  'extraLayers',
  'boundary',
];
type TierDeterminationMode = 'automatic' | 'manual';
type ActiveMapPointerTool =
  | 'inspect'
  | 'map_select_polygon'
  | 'map_select_freehand'
  | 'map_select_radius'
  | 'select_plot'
  | 'select_block'
  | 'pick_road_anchor';

interface InteractiveGisMapDashboardProps {
  activeCaseId?: string;
  activeCaseIds?: string[];
  activeCase?: SavedInheritanceCase | null;
  currentHasMap: boolean;
  subdivisionState: LandSubdivisionState;
  subdivisionResult: SubdivisionComputationResult | null;
  fairAllocation: FairLandAllocationResult | null;
  savedCases: SavedInheritanceCase[];
  selectedTargetScope: string;
  onSelectTargetScope: (scope: string) => void;
  onSelectSavedCase: (sc: SavedInheritanceCase) => void;
  onToggleProjectMapVisibility?: (projectId: string, nextVisible?: boolean) => void;
  onToggleProjectActive?: (projectId: string) => void;
  onCreateProject?: (params: {
    caseName: string;
    description?: string;
  }) => { ok: true; caseRecord: SavedInheritanceCase } | { ok: false; errorSomali: string };
  onLoadSampleFarmForActiveCase?: () => void;
  onUploadGeoJsonFile?: (file: File) => void;
  onUploadGeoJsonFiles?: (files: File[]) => void;
  onUploadHtmlGeoJsonSlot?: (file: File, slot: HtmlGeoJsonSlot) => void;
  onSelectBoundaryIndex?: (idx: number) => void;
  onSelectSampleIndex?: (idx: number) => void;
  onUpdateSubdivisionState?: React.Dispatch<React.SetStateAction<LandSubdivisionState>>;
  onOpenCartographicPdfModal?: (mode: CartographicPdfDocMode) => void;
  onOpenPrintLayout?: () => void;
  onVisiblePlotsChange?: (
    visibleCount: number,
    totalCount: number,
    visibleIds: Set<string>
  ) => void;
  hasExternalOverlayOpen?: boolean;
  canUndo?: boolean;
  onUndo?: () => void;
  onNotify: (title: string, message: string) => void;
}

const HEIR_MAP_PALETTE = [
  '#22C55E', // Emerald
  '#3B82F6', // Blue
  '#A855F7', // Purple
  '#F59E0B', // Amber
  '#14B8A6', // Teal
  '#EC4899', // Pink
  '#6366F1', // Indigo
  '#84CC16', // Lime
];

const SOMALI_MAP_LOCATIONS: { label: string; lat: number; lng: number; zoom: number }[] = [
  { label: 'Hargeysa', lat: 9.56, lng: 44.065, zoom: 14 },
  { label: 'Gabiley (Beeraha)', lat: 9.696, lng: 43.624, zoom: 14 },
  { label: 'Muqdisho', lat: 2.0469, lng: 45.3182, zoom: 13 },
  { label: 'Afgooye (Beeraha)', lat: 2.1381, lng: 45.1219, zoom: 14 },
  { label: 'Jowhar (Shabeelle)', lat: 2.7808, lng: 45.5005, zoom: 14 },
  { label: 'Boorama', lat: 9.9361, lng: 43.1828, zoom: 14 },
  { label: 'Burco', lat: 9.5221, lng: 45.5336, zoom: 14 },
  { label: 'Garoowe', lat: 8.402, lng: 48.4828, zoom: 14 },
  { label: 'Baydhabo', lat: 3.1138, lng: 43.6498, zoom: 14 },
  { label: 'Kismaayo', lat: -0.3582, lng: 42.5454, zoom: 14 },
];

interface EnrichedMapPlot {
  plot: GeneratedPlot;
  id: string;
  shortLabel: string;
  blockId: string;
  blockDisplayName: string;
  areaSqM: number;
  pctGudaha: number;
  isFullBuuxa: boolean;
  isPartialQayb: boolean;
  isDoox: boolean;
  namedCategory: Layout11CategoryKey | null;
  blockHeer: 1 | 2 | 3;
  effectiveQualityTier: AssetQualityTier;
  effectiveTierNumber: 1 | 2 | 3;
  isExcluded: boolean;
  specialName: string;
  isAssigned: boolean;
  isValidHalf: boolean;
  ownerDisplay: string;
  statusText: string;
  geometryTypeLabel: string;
  inheritanceFillColor: string;
  heirLegendKeys: string[];
  pdfLegendKey: string;
  tierLegendKey: string;
  cartoProfile?: PlotCartographicProfile;
  latLngRing: [number, number][];
  centerLatLng: [number, number];
}

function toLatLngRing(
  utmRing: Point2D[],
  inv: (pt: Point2D) => Point2D
): [number, number][] {
  const pts: [number, number][] = [];
  for (const pt of utmRing) {
    const [lon, lat] = inv(pt);
    if (
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      Math.abs(lat) <= 90 &&
      Math.abs(lon) <= 180
    ) {
      pts.push([lat, lon]);
    }
  }
  return pts;
}

function ensureLeafletHatchPattern(map: L.Map): void {
  const pane = map.getPanes().overlayPane;
  if (!pane) return;
  const svg = pane.querySelector('svg');
  if (!svg) return;
  if (svg.querySelector('#leaflet-qgis-layout11-hatch')) return;

  const ns = 'http://www.w3.org/2000/svg';
  let defs = svg.querySelector('defs');
  if (!defs) {
    defs = document.createElementNS(ns, 'defs');
    svg.insertBefore(defs, svg.firstChild);
  }
  const pattern = document.createElementNS(ns, 'pattern');
  pattern.setAttribute('id', 'leaflet-qgis-layout11-hatch');
  pattern.setAttribute('width', '6');
  pattern.setAttribute('height', '6');
  pattern.setAttribute('patternTransform', 'rotate(45)');
  pattern.setAttribute('patternUnits', 'userSpaceOnUse');

  const line = document.createElementNS(ns, 'line');
  line.setAttribute('x1', '0');
  line.setAttribute('y1', '0');
  line.setAttribute('x2', '0');
  line.setAttribute('y2', '6');
  line.setAttribute('stroke', '#111827');
  line.setAttribute('stroke-width', '1.35');

  pattern.appendChild(line);
  defs.appendChild(pattern);
}

/**
 * Safe DOM element builders using `.textContent` (never `innerHTML`) for Leaflet tooltips & divIcons.
 */
function makeSafeTooltipEl(text: string): HTMLElement {
  const el = document.createElement('div');
  el.textContent = text;
  return el;
}

function makeSafeMultiLineTooltipEl(lines: string[]): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'space-y-0.5 leading-snug';
  lines.forEach((line, idx) => {
    const row = document.createElement('div');
    if (idx === 0) {
      row.className = 'font-extrabold text-[11.5px]';
    } else {
      row.className = 'text-[10.5px] opacity-90 tabular-nums';
    }
    row.textContent = line;
    wrap.appendChild(row);
  });
  return wrap;
}

function makeSafeBlockBadgeEl(
  lines: string[],
  variant: 'heerarka' | 'dark' | 'purple' | 'cad_complete' | 'cad_partial'
): HTMLElement {
  const el = document.createElement('div');
  if (variant === 'heerarka') {
    el.className =
      '-translate-x-1/2 -translate-y-1/2 bg-white/90 text-slate-900 text-[9px] leading-tight font-extrabold px-1 py-0.5 rounded shadow-xs text-center whitespace-nowrap pointer-events-none';
  } else if (variant === 'cad_complete') {
    el.className =
      '-translate-x-1/2 -translate-y-1/2 text-[#1E3A8A] text-[9.5px] leading-tight font-extrabold px-0.5 text-center whitespace-nowrap pointer-events-none [text-shadow:0_0_3px_rgba(255,255,255,0.95),0_0_2px_rgba(255,255,255,0.95)]';
  } else if (variant === 'cad_partial') {
    el.className =
      '-translate-x-1/2 -translate-y-1/2 text-[#991B1B] text-[9px] leading-tight font-extrabold px-0.5 text-center whitespace-nowrap pointer-events-none [text-shadow:0_0_3px_rgba(255,255,255,0.95),0_0_2px_rgba(255,255,255,0.95)]';
  } else if (variant === 'purple') {
    el.className =
      '-translate-x-1/2 -translate-y-1/2 bg-violet-950/90 border border-violet-400 text-violet-100 text-[10px] font-extrabold px-1.5 py-0.5 rounded-md whitespace-nowrap pointer-events-none shadow-md';
  } else {
    el.className =
      '-translate-x-1/2 -translate-y-1/2 bg-[#0B1220]/85 border border-sky-400/60 text-slate-200 text-[9.5px] font-extrabold px-1.5 py-0.5 rounded whitespace-nowrap pointer-events-none';
  }
  lines.forEach((line, idx) => {
    if (idx > 0) {
      el.appendChild(document.createElement('br'));
    }
    el.appendChild(document.createTextNode(line));
  });
  return el;
}

function makeSafePlotBadgeEl(text: string, isPaper: boolean, ownerShort?: string): HTMLElement {
  const el = document.createElement('div');
  el.className = isPaper
    ? '-translate-x-1/2 -translate-y-1/2 text-[8.5px] leading-tight font-bold text-slate-900 bg-white/88 px-1 py-0.5 rounded pointer-events-none whitespace-nowrap tabular-nums text-center shadow-xs'
    : '-translate-x-1/2 -translate-y-1/2 text-[8.5px] leading-tight font-bold text-[#f8fafc] bg-[#060d18]/82 border border-white/15 px-1 py-0.5 rounded pointer-events-none whitespace-nowrap tabular-nums text-center shadow-xs';
  if (ownerShort) {
    const idLine = document.createElement('div');
    idLine.textContent = text;
    const ownerLine = document.createElement('div');
    ownerLine.className = isPaper ? 'text-[7.5px] font-extrabold text-emerald-800' : 'text-[7.5px] font-extrabold text-[#34d399]';
    ownerLine.textContent = ownerShort;
    el.appendChild(idLine);
    el.appendChild(ownerLine);
  } else {
    el.textContent = text;
  }
  return el;
}

export const InteractiveGisMapDashboard: React.FC<InteractiveGisMapDashboardProps> = ({
  activeCaseId,
  activeCaseIds,
  activeCase = null,
  currentHasMap,
  subdivisionState,
  subdivisionResult,
  fairAllocation,
  savedCases,
  onSelectTargetScope,
  onSelectSavedCase,
  onToggleProjectMapVisibility,
  onToggleProjectActive,
  onCreateProject,
  onUpdateSubdivisionState,
  onOpenCartographicPdfModal,
  onOpenPrintLayout,
  onVisiblePlotsChange,
  hasExternalOverlayOpen = false,
  canUndo = false,
  onUndo,
  onNotify,
}) => {
  const isOnline = useOnlineStatus();

  const googleApiKey = ((import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) || '').trim();

  const [basemapMode, setBasemapModeState] = useState<BasemapMode>(() => {
    if (subdivisionResult?.isPrebuiltGeometry && !subdivisionState.nashqadSummary) {
      return 'paper_pdf';
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return 'offline_vector';
    }
    try {
      const saved = localStorage.getItem('beeraha_basemap_mode') as BasemapMode | null;
      if (
        saved &&
        ['google_satellite', 'satellite', 'osm', 'topographic', 'paper_pdf', 'offline_vector'].includes(saved)
      ) {
        return saved;
      }
    } catch {
      // Ignore localStorage read errors
    }
    return 'google_satellite';
  });

  const setBasemapMode = useCallback((mode: BasemapMode) => {
    setBasemapModeState(mode);
    try {
      localStorage.setItem('beeraha_basemap_mode', mode);
    } catch {
      // Ignore localStorage write errors
    }
  }, []);

  const [cartoStyle, setCartoStyle] = useState<MapCartographicStyle>(() =>
    (fairAllocation?.heirAllocations.length || 0) > 0
      ? 'inheritance'
      : subdivisionState.nashqadSummary
      ? 'nashqad'
      : subdivisionResult?.isPrebuiltGeometry
      ? 'layout11'
      : 'heerarka'
  );

  const [savedMeasurements, setSavedMeasurements] = useState<SavedMeasurement[]>(() => {
    try {
      const stored = localStorage.getItem('beeraha_saved_measurements');
      if (stored) return JSON.parse(stored);
    } catch {}
    return [];
  });

  const handleSaveMeasurement = useCallback((m: SavedMeasurement) => {
    setSavedMeasurements((prev) => {
      const next = [m, ...prev];
      try {
        localStorage.setItem('beeraha_saved_measurements', JSON.stringify(next));
      } catch {}
      return next;
    });
    onNotify('Cabbirka Waa La Keydiyey', `Waxaa la keydiyey ${m.title} (${m.areaSqM ? `${m.areaSqM} m²` : m.distanceM ? `${m.distanceM} m` : 'Point'})`);
  }, [onNotify]);
  const userSelectedCartoStyleRef = useRef<boolean>(false);
  const selectCartoStyleManually = useCallback((nextStyle: MapCartographicStyle) => {
    userSelectedCartoStyleRef.current = true;
    setCartoStyle(nextStyle);
  }, []);

  const [showHybridLabels, setShowHybridLabelsState] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('beeraha_show_hybrid_labels');
      if (saved !== null) {
        return saved === 'true';
      }
    } catch {
      // Ignore
    }
    return true;
  });

  const setShowHybridLabels = useCallback((show: boolean) => {
    setShowHybridLabelsState(show);
    try {
      localStorage.setItem('beeraha_show_hybrid_labels', String(show));
    } catch {
      // Ignore
    }
  }, []);
  const [topographicOverlayEnabled, setTopographicOverlayEnabled] = useState<boolean>(() => {
    try { return localStorage.getItem('gis_topographic_overlay') === 'true'; } catch { return false; }
  });
  const [topographicOverlayOpacity, setTopographicOverlayOpacity] = useState<number>(() => {
    try { const raw = localStorage.getItem('gis_topographic_opacity'); const v = raw === null ? 55 : Number(raw); return Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 55; } catch { return 55; }
  });
  const updateTopographicOverlay = useCallback((enabled: boolean) => {
    setTopographicOverlayEnabled(enabled);
    try { localStorage.setItem('gis_topographic_overlay', String(enabled)); } catch {}
  }, []);
  const updateTopographicOpacity = useCallback((value: number) => {
    const safe = Math.max(0, Math.min(100, value));
    setTopographicOverlayOpacity(safe);
    try { localStorage.setItem('gis_topographic_opacity', String(safe)); } catch {}
  }, []);
  const [hillshadeEnabled, setHillshadeEnabled] = useState<boolean>(() => {
    try { return localStorage.getItem('gis_hillshade_enabled') === 'true'; } catch { return false; }
  });
  const [hillshadeOpacity, setHillshadeOpacity] = useState<number>(() => {
    try {
      const stored = localStorage.getItem('gis_hillshade_opacity');
      if (stored === null) return 55;
      const value = Number(stored);
      return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 55;
    } catch { return 55; }
  });
  const updateHillshadeEnabled = useCallback((enabled: boolean) => {
    setHillshadeEnabled(enabled);
    try { localStorage.setItem('gis_hillshade_enabled', String(enabled)); } catch {}
  }, []);
  const updateHillshadeOpacity = useCallback((value: number) => {
    const safeValue = Math.max(0, Math.min(100, value));
    setHillshadeOpacity(safeValue);
    try { localStorage.setItem('gis_hillshade_opacity', String(safeValue)); } catch {}
  }, []);
  const [rasterOverlayOrder, setRasterOverlayOrder] = useState<RasterOverlayKey[]>(() => {
    try {
      const saved = localStorage.getItem('gis_raster_overlay_order');
      if (!saved) return DEFAULT_RASTER_OVERLAY_ORDER;
      const parsed = JSON.parse(saved) as unknown;
      if (!Array.isArray(parsed)) return DEFAULT_RASTER_OVERLAY_ORDER;
      const valid = parsed.filter((key): key is RasterOverlayKey => key === 'topographic' || key === 'hillshade');
      return [...new Set(valid), ...DEFAULT_RASTER_OVERLAY_ORDER.filter((key) => !valid.includes(key))];
    } catch { return DEFAULT_RASTER_OVERLAY_ORDER; }
  });
  const moveRasterOverlay = useCallback((key: RasterOverlayKey, delta: -1 | 1) => {
    setRasterOverlayOrder((previous) => {
      const currentIndex = previous.indexOf(key);
      const nextIndex = currentIndex + delta;
      if (currentIndex < 0 || nextIndex < 0 || nextIndex >= previous.length) return previous;
      const next = [...previous];
      const [item] = next.splice(currentIndex, 1);
      next.splice(nextIndex, 0, item);
      return next;
    });
  }, []);
  useEffect(() => {
    try { localStorage.setItem('gis_raster_overlay_order', JSON.stringify(rasterOverlayOrder)); } catch {}
  }, [rasterOverlayOrder]);
  const [hillshadeBlendMode, setHillshadeBlendMode] = useState<HillshadeBlendMode>(() => {
    try {
      const saved = localStorage.getItem('gis_hillshade_blend') as HillshadeBlendMode | null;
      return saved && ['normal', 'multiply', 'screen', 'overlay', 'soft-light', 'darken', 'lighten'].includes(saved) ? saved : 'multiply';
    } catch { return 'multiply'; }
  });
  const [basemapBrightness, setBasemapBrightness] = useState<number>(() => {
    try { const raw = localStorage.getItem('gis_basemap_brightness'); const v = raw === null ? 100 : Number(raw); return Number.isFinite(v) ? Math.max(0, Math.min(200, v)) : 100; } catch { return 100; }
  });
  const [basemapContrast, setBasemapContrast] = useState<number>(() => {
    try { const raw = localStorage.getItem('gis_basemap_contrast'); const v = raw === null ? 100 : Number(raw); return Number.isFinite(v) ? Math.max(0, Math.min(200, v)) : 100; } catch { return 100; }
  });
  const [basemapSaturation, setBasemapSaturation] = useState<number>(() => {
    try { const raw = localStorage.getItem('gis_basemap_saturation'); const v = raw === null ? 100 : Number(raw); return Number.isFinite(v) ? Math.max(0, Math.min(200, v)) : 100; } catch { return 100; }
  });
  const updateBasemapFilter = useCallback((kind: 'brightness' | 'contrast' | 'saturation', value: number) => {
    const safe = Math.max(0, Math.min(200, value));
    if (kind === 'brightness') setBasemapBrightness(safe);
    else if (kind === 'contrast') setBasemapContrast(safe);
    else setBasemapSaturation(safe);
    try { localStorage.setItem(`gis_basemap_${kind}`, String(safe)); } catch {}
  }, []);
  const updateHillshadeBlendMode = useCallback((mode: HillshadeBlendMode) => {
    setHillshadeBlendMode(mode);
    try { localStorage.setItem('gis_hillshade_blend', mode); } catch {}
  }, []);
  const applyMapAppearancePreset = useCallback((preset: 'natural' | 'satellite_terrain' | 'relief') => {
    const values = preset === 'natural'
      ? { brightness: 100, contrast: 100, saturation: 100, topo: false, topoOpacity: 55, hillshade: false, hillshadeOpacity: 55, blend: 'multiply' as HillshadeBlendMode }
      : preset === 'satellite_terrain'
      ? { brightness: 105, contrast: 110, saturation: 90, topo: true, topoOpacity: 35, hillshade: true, hillshadeOpacity: 45, blend: 'multiply' as HillshadeBlendMode }
      : { brightness: 95, contrast: 115, saturation: 75, topo: true, topoOpacity: 55, hillshade: true, hillshadeOpacity: 65, blend: 'multiply' as HillshadeBlendMode };
    updateBasemapFilter('brightness', values.brightness);
    updateBasemapFilter('contrast', values.contrast);
    updateBasemapFilter('saturation', values.saturation);
    updateTopographicOverlay(values.topo);
    updateTopographicOpacity(values.topoOpacity);
    updateHillshadeEnabled(values.hillshade);
    updateHillshadeOpacity(values.hillshadeOpacity);
    updateHillshadeBlendMode(values.blend);
  }, [updateBasemapFilter, updateTopographicOverlay, updateTopographicOpacity, updateHillshadeEnabled, updateHillshadeOpacity, updateHillshadeBlendMode]);
  useEffect(() => {
    const pane = leafletMapRef.current?.getPane('terrainPane');
    if (pane) pane.style.mixBlendMode = hillshadeBlendMode;
  }, [hillshadeBlendMode]);
  useEffect(() => {
    const map = leafletMapRef.current;
    if (!map) return;
    const topographicPane = map.getPane('topographicPane');
    const terrainPane = map.getPane('terrainPane');
    const orderIndex = (key: RasterOverlayKey) => rasterOverlayOrder.indexOf(key);
    if (topographicPane) topographicPane.style.zIndex = String(220 + orderIndex('topographic') * 10);
    if (terrainPane) terrainPane.style.zIndex = String(220 + orderIndex('hillshade') * 10);
  }, [rasterOverlayOrder]);
  useEffect(() => {
    const pane = leafletMapRef.current?.getPane('basemapPane');
    if (pane) pane.style.filter = `brightness(${basemapBrightness}%) contrast(${basemapContrast}%) saturate(${basemapSaturation}%)`;
  }, [basemapBrightness, basemapContrast, basemapSaturation]);
  const [tileOfflineFallbackNotice, setTileOfflineFallbackNotice] = useState<boolean>(false);
  const [isLoadingTiles, setIsLoadingTiles] = useState<boolean>(false);
  const [currentZoom, setCurrentZoom] = useState<number>(17);
  const [pmtilesArchives, setPmtilesArchives] = useState<PmtilesRasterArchiveInfo[]>([]);
  const [pmtilesVisibility, setPmtilesVisibility] = useState<Record<string, boolean>>({});
  const [pmtilesOpacity, setPmtilesOpacity] = useState<Record<string, number>>({});
  const [pmtilesImportStatus, setPmtilesImportStatus] = useState<string | null>(null);
  const [pmtilesStorageStats, setPmtilesStorageStats] = useState<{ count: number; bytes: number }>({ count: 0, bytes: 0 });
  const [pmtilesImporting, setPmtilesImporting] = useState(false);
  const [pmtilesArchivesLoaded, setPmtilesArchivesLoaded] = useState(false);
  const pmtilesFileInputRef = useRef<HTMLInputElement>(null);
  const pmtilesLayersRef = useRef<Map<string, L.Layer>>(new Map());

  const [demIdentifyEnabled, setDemIdentifyEnabled] = useState<boolean>(() => {
    try { return localStorage.getItem('gis_dem_identify_enabled') === 'true'; } catch { return false; }
  });
  const [demIdentifyResult, setDemIdentifyResult] = useState<
    | { status: 'loading'; lat: number; lng: number }
    | { status: 'ready'; lat: number; lng: number; elevation: number; zoom: number }
    | { status: 'nodata' | 'error'; lat: number; lng: number; message: string }
    | null
  >(null);
  const demTileCacheRef = useRef<Map<string, TerrainGrid>>(new Map());
  const [demCacheProgress, setDemCacheProgress] = useState<{ status: 'running' | 'done' | 'error'; completed: number; total: number; message?: string } | null>(null);
  const [demCacheStats, setDemCacheStats] = useState<{ tileCount: number; bytes: number }>({ tileCount: 0, bytes: 0 });
  const [demCacheClearing, setDemCacheClearing] = useState(false);
  const [offlineRegionName, setOfflineRegionName] = useState('Aagga cusub');
  const [offlineRegionMinZoom, setOfflineRegionMinZoom] = useState(10);
  const [offlineRegionMaxZoom, setOfflineRegionMaxZoom] = useState(13);
  const [offlineRegionSourceIds, setOfflineRegionSourceIds] = useState<string[]>(['dem-terrarium', 'opentopomap']);
  const [offlineRegionPlan, setOfflineRegionPlan] = useState<OfflineRegionPlan | null>(null);
  const [offlineRegionPackages, setOfflineRegionPackages] = useState<OfflineRegionPackageInfo[]>([]);
  const [offlineRegionPendingPackages, setOfflineRegionPendingPackages] = useState<OfflineRegionPackageInfo[]>([]);
  const [offlineRegionVisibility, setOfflineRegionVisibility] = useState<Record<string, boolean>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('gis_offline_region_visibility') || '{}') as Record<string, unknown>;
      return Object.fromEntries(Object.entries(saved).filter(([, value]) => typeof value === 'boolean'));
    } catch {
      return {};
    }
  });
  const [offlineRegionOpacity, setOfflineRegionOpacity] = useState<Record<string, number>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('gis_offline_region_opacity') || '{}') as Record<string, unknown>;
      return Object.fromEntries(Object.entries(saved).filter(([, value]) =>
        typeof value === 'number' && Number.isFinite(value),
      ).map(([id, value]) => [id, Math.min(100, Math.max(0, value as number))]));
    } catch {
      return {};
    }
  });
  const [offlineRegionOrder, setOfflineRegionOrder] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('gis_offline_region_order') || '[]');
      return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : [];
    } catch {
      return [];
    }
  });
  const offlineRegionLayersRef = useRef<Map<string, L.Layer>>(new Map());
  const [offlineRegionStorage, setOfflineRegionStorage] = useState({ count: 0, bytes: 0, tileCount: 0 });
  const [offlineRegionProgress, setOfflineRegionProgress] = useState<OfflineRegionDownloadProgress | null>(null);
  const [offlineRegionStatus, setOfflineRegionStatus] = useState<string | null>(null);
  const [offlineRegionBusy, setOfflineRegionBusy] = useState(false);
  const offlineRegionAbortRef = useRef<AbortController | null>(null);
  const [demHillshadeVisible, setDemHillshadeVisible] = useState(false);
  const [demContoursVisible, setDemContoursVisible] = useState(false);
  const [demSlopeVisible, setDemSlopeVisible] = useState(false);
  const [demAspectVisible, setDemAspectVisible] = useState(false);
  const [demContourInterval, setDemContourInterval] = useState(20);
  const demRenderRequestRef = useRef(0);

  const demIdentifyRequestRef = useRef(0);
  const refreshDemCacheStats = useCallback(async () => {
    setDemCacheStats(await getTerrariumTileCacheStats());
  }, []);

  useEffect(() => {
    void refreshDemCacheStats();
  }, [refreshDemCacheStats]);

  const clearDemCache = useCallback(async () => {
    setDemCacheClearing(true);
    try {
      await clearTerrariumTileCache();
      demTileCacheRef.current.clear();
      setDemCacheStats({ tileCount: 0, bytes: 0 });
      setDemCacheProgress(null);
    } finally {
      setDemCacheClearing(false);
    }
  }, []);

  const cacheVisibleDemArea = useCallback(async () => {
    const map = leafletMapRef.current;
    if (!map) return;
    const zoom = Math.min(15, Math.max(0, Math.floor(map.getZoom())));
    const worldTileCount = 2 ** zoom;
    const bounds = map.getBounds();
    const northWest = map.project(bounds.getNorthWest(), zoom);
    const southEast = map.project(bounds.getSouthEast(), zoom);
    const minX = Math.max(0, Math.floor(Math.min(northWest.x, southEast.x) / 256));
    const maxX = Math.min(worldTileCount - 1, Math.floor(Math.max(northWest.x, southEast.x) / 256));
    const minY = Math.max(0, Math.floor(Math.min(northWest.y, southEast.y) / 256));
    const maxY = Math.min(worldTileCount - 1, Math.floor(Math.max(northWest.y, southEast.y) / 256));
    const tiles: Array<{ x: number; y: number }> = [];
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) tiles.push({ x, y });
    }
    if (!tiles.length || tiles.length > 48) {
      setDemCacheProgress({
        status: 'error',
        completed: 0,
        total: tiles.length,
        message: 'Aagga muuqda wuxuu ka kooban yahay tiles ka badan 48. Zoom ku soo dhawoow kadib isku day.',
      });
      return;
    }

    setDemCacheProgress({ status: 'running', completed: 0, total: tiles.length });
    let completed = 0;
    try {
      for (const tile of tiles) {
        await loadTerrariumGrid(zoom, tile.x, tile.y, demTileCacheRef.current);
        completed += 1;
        setDemCacheProgress({ status: 'running', completed, total: tiles.length });
      }
      setDemCacheProgress({
        status: 'done',
        completed,
        total: tiles.length,
        message: 'DEM tiles-ka waa la soo dejiyey. Offline waxay u shaqaynayaan marka kaydka IndexedDB uu taageero oo uu aqbalo xogta; tirada kaydsan hoos ayaa lagu muujiyey.',
      });
      await refreshDemCacheStats();
    } catch (error) {
      setDemCacheProgress({
        status: 'error',
        completed,
        total: tiles.length,
        message: error instanceof Error ? error.message : 'DEM tiles lama kaydin karin.',
      });
    }
  }, [refreshDemCacheStats]);

  const refreshOfflineRegionPackages = useCallback(async () => {
    const [packages, pendingPackages, storage] = await Promise.all([
      listOfflineRegionPackages(),
      listOfflineRegionPendingPackages(),
      getOfflineRegionPackageStorage(),
    ]);
    setOfflineRegionPackages(packages);
    setOfflineRegionPendingPackages(pendingPackages);
    setOfflineRegionOrder((previous) => [
      ...previous.filter((id) => packages.some((item) => item.id === id)),
      ...packages.map((item) => item.id).filter((id) => !previous.includes(id)),
    ]);
    setOfflineRegionVisibility((previous) => Object.fromEntries(
      packages.map((item) => [item.id, previous[item.id] ?? true]),
    ));
    setOfflineRegionStorage(storage);
  }, []);

  const moveOfflineRegionPackage = useCallback((packageId: string, direction: -1 | 1) => {
    setOfflineRegionOrder((previous) => {
      const definitions = offlineRegionPackages.map((item) => ({
        id: item.id,
        name: item.name,
        kind: 'offline-region' as const,
      }));
      const normalized = getOrderedRasterLayers(definitions, {
        order: previous,
        preferences: {},
      }).map((item) => item.id);
      return moveRasterLayer(
        { order: normalized, preferences: {} },
        packageId,
        direction < 0 ? 'up' : 'down',
      ).order;
    });
  }, [offlineRegionPackages]);

  useEffect(() => { void refreshOfflineRegionPackages(); }, [refreshOfflineRegionPackages]);

  useEffect(() => {
    try {
      localStorage.setItem('gis_offline_region_opacity', JSON.stringify(offlineRegionOpacity));
    } catch {
      // Ignore storage errors; current session opacity still works.
    }
  }, [offlineRegionOpacity]);

  useEffect(() => {
    try {
      localStorage.setItem('gis_offline_region_visibility', JSON.stringify(offlineRegionVisibility));
    } catch {
      // Ignore storage errors; current session visibility still works.
    }
  }, [offlineRegionVisibility]);

  useEffect(() => {
    try {
      localStorage.setItem('gis_offline_region_order', JSON.stringify(offlineRegionOrder));
    } catch {
      // Ignore storage errors; current session ordering still works.
    }
  }, [offlineRegionOrder]);

  const prepareOfflineRegionPlan = useCallback(() => {
    const map = leafletMapRef.current;
    if (!map) { setOfflineRegionStatus('Khariidaddu wali diyaar ma aha.'); return; }
    const bounds = map.getBounds();
    const selectedSources = OFFLINE_REGION_TILE_SOURCES.filter((source) => offlineRegionSourceIds.includes(source.id));
    try {
      const plan = createOfflineRegionPlan({
        west: bounds.getWest(), south: bounds.getSouth(), east: bounds.getEast(), north: bounds.getNorth(),
      }, offlineRegionMinZoom, offlineRegionMaxZoom, selectedSources);
      setOfflineRegionPlan(plan);
      setOfflineRegionStatus(null);
    } catch (error) {
      setOfflineRegionPlan(null);
      setOfflineRegionStatus(error instanceof Error ? error.message : 'Qorshaha offline lama xisaabin karin.');
    }
  }, [offlineRegionSourceIds, offlineRegionMinZoom, offlineRegionMaxZoom]);

  const startOfflineRegionDownload = useCallback(async () => {
    if (!offlineRegionPlan || offlineRegionBusy) return;
    const controller = new AbortController();
    offlineRegionAbortRef.current = controller;
    setOfflineRegionBusy(true);
    setOfflineRegionProgress({ packageId: '', completedTiles: 0, totalTiles: offlineRegionPlan.totalTiles, storedBytes: 0, currentSource: '' });
    setOfflineRegionStatus('Soo dejinta package-ka ayaa bilaabatay…');
    try {
      const completed = await downloadOfflineRegionPackage(offlineRegionName, offlineRegionPlan, {
        signal: controller.signal,
        onProgress: (progress) => setOfflineRegionProgress(progress),
      });
      setOfflineRegionStatus(`Package-ka “${completed.name}” waa la kaydiyey.`);
      setOfflineRegionPlan(null);
      await refreshOfflineRegionPackages();
    } catch (error) {
      setOfflineRegionStatus(error instanceof Error ? error.message : 'Package-ka lama soo dejin karin.');
      await refreshOfflineRegionPackages();
    } finally {
      offlineRegionAbortRef.current = null;
      setOfflineRegionBusy(false);
    }
  }, [offlineRegionPlan, offlineRegionBusy, offlineRegionName, refreshOfflineRegionPackages]);

  const cancelOfflineRegionDownload = useCallback(() => { offlineRegionAbortRef.current?.abort(); }, []);

  const resumeOfflineRegionDownload = useCallback(async (packageInfo: OfflineRegionPackageInfo) => {
    if (offlineRegionBusy) return;
    const controller = new AbortController();
    offlineRegionAbortRef.current = controller;
    setOfflineRegionBusy(true);
    setOfflineRegionProgress({
      packageId: packageInfo.id,
      completedTiles: packageInfo.downloadedTiles,
      totalTiles: packageInfo.totalTiles,
      storedBytes: packageInfo.storedBytes,
      currentSource: '',
    });
    setOfflineRegionStatus(`Soo dejinta “${packageInfo.name}” ayaa laga sii wadayaa…`);
    try {
      const completed = await resumeOfflineRegionPackage(packageInfo.id, {
        signal: controller.signal,
        onProgress: (progress) => setOfflineRegionProgress(progress),
      });
      setOfflineRegionStatus(`Package-ka “${completed.name}” waa la dhammeystiray.`);
      await refreshOfflineRegionPackages();
    } catch (error) {
      setOfflineRegionStatus(error instanceof Error ? error.message : 'Package-ka dib loogama sii wadi karin.');
      await refreshOfflineRegionPackages();
    } finally {
      offlineRegionAbortRef.current = null;
      setOfflineRegionBusy(false);
    }
  }, [offlineRegionBusy, refreshOfflineRegionPackages]);

  const removeOfflineRegionPackage = useCallback(async (packageInfo: OfflineRegionPackageInfo) => {
    await deleteOfflineRegionPackage(packageInfo.id);
    setOfflineRegionStatus(`Package-ka “${packageInfo.name}” waa laga saaray.`);
    await refreshOfflineRegionPackages();
  }, [refreshOfflineRegionPackages]);

  useEffect(() => {
    if (!pmtilesArchivesLoaded) return;
    try {
      localStorage.setItem('gis_pmtiles_archive_order', JSON.stringify(pmtilesArchives.map((archive) => archive.id)));
    } catch {}
  }, [pmtilesArchives, pmtilesArchivesLoaded]);

  const refreshPmtilesStorageStats = useCallback(async () => {
    setPmtilesStorageStats(await getPmtilesRasterArchiveStorage());
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.all([listPmtilesRasterArchives(), getPmtilesRasterArchiveStorage()]).then(([archives, stats]) => {
      if (!active) return;
      let orderedArchives = archives;
      try {
        const savedOrder = JSON.parse(localStorage.getItem('gis_pmtiles_archive_order') || '[]') as string[];
        if (Array.isArray(savedOrder)) {
          const positions = new Map<string, number>(savedOrder.map((id, index) => [id, index] as const));
          orderedArchives = [...archives].sort((a, b) =>
            (positions.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (positions.get(b.id) ?? Number.MAX_SAFE_INTEGER)
          );
        }
      } catch {}
      setPmtilesArchives(orderedArchives);
      setPmtilesStorageStats(stats);
      setPmtilesVisibility(Object.fromEntries(orderedArchives.map((archive) => [archive.id, true])));
      setPmtilesOpacity(Object.fromEntries(orderedArchives.map((archive) => [archive.id, 85])));
      setPmtilesArchivesLoaded(true);
    });
    return () => { active = false; };
  }, []);

  const handlePmtilesImport = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setPmtilesImporting(true);
    setPmtilesImportStatus('PMTiles archive waa la hubinayaa…');
    try {
      const archive = await importPmtilesRasterArchive(file);
      setPmtilesArchives((previous) => {
        const next = [archive, ...previous.filter((item) => item.id !== archive.id)];
          return next;
      });
      setPmtilesVisibility((previous) => ({ ...previous, [archive.id]: true }));
      setPmtilesOpacity((previous) => ({ ...previous, [archive.id]: 85 }));
      setPmtilesImportStatus(`Waa la import gareeyey: ${archive.name}`);
      await refreshPmtilesStorageStats();
    } catch (error) {
      setPmtilesImportStatus(error instanceof Error ? error.message : 'PMTiles lama import-gareyn karin.');
    } finally {
      setPmtilesImporting(false);
      event.target.value = '';
    }
  }, [refreshPmtilesStorageStats]);

  const movePmtilesArchive = useCallback((archiveId: string, delta: -1 | 1) => {
    setPmtilesArchives((previous) => {
      const definitions = previous.map((archive) => ({
        id: archive.id,
        name: archive.name,
        kind: 'pmtiles' as const,
        defaultVisible: true,
        defaultOpacity: 85,
      }));
      const state = createRasterLayerState(definitions, {
        order: previous.map((archive) => archive.id),
        preferences: Object.fromEntries(previous.map((archive) => [archive.id, {
          visible: pmtilesVisibility[archive.id] !== false,
          opacity: pmtilesOpacity[archive.id] ?? 85,
        }])),
      });
      const moved = moveRasterLayer(state, archiveId, delta < 0 ? 'up' : 'down');
      return getOrderedRasterLayers(definitions, moved).map((definition) =>
        previous.find((archive) => archive.id === definition.id)!,
      );
    });
  }, [pmtilesVisibility, pmtilesOpacity]);

  const removePmtilesArchive = useCallback(async (archive: PmtilesRasterArchiveInfo) => {
    await deletePmtilesRasterArchive(archive.id);
    setPmtilesArchives((previous) => {
      const next = previous.filter((item) => item.id !== archive.id);
      return next;
    });
    setPmtilesVisibility((previous) => {
      const next = { ...previous };
      delete next[archive.id];
      return next;
    });
    setPmtilesOpacity((previous) => {
      const next = { ...previous };
      delete next[archive.id];
      return next;
    });
    await refreshPmtilesStorageStats();
  }, [refreshPmtilesStorageStats]);

  const updateDemIdentifyEnabled = useCallback((enabled: boolean) => {
    setDemIdentifyEnabled(enabled);
    setDemIdentifyResult(null);
    try { localStorage.setItem('gis_dem_identify_enabled', String(enabled)); } catch {}
  }, []);

  const unifiedMetrics = useMemo(
    () => computeUnifiedFarmMetrics(subdivisionState, subdivisionResult, currentHasMap),
    [subdivisionState, subdivisionResult, currentHasMap]
  );

  // Individual Right-Side Controls Below Zoom Buttons + Unified Modals
  const [openRightPanel, setOpenRightPanel] = useState<RightRailPanelId>(null);
  const [isNashqadReportOpen, setIsNashqadReportOpen] = useState<boolean>(false);
  const [officialCreateRequest, setOfficialCreateRequest] =
    useState<OfficialCreateRequest | null>(null);
  const [layerDrawRequest, setLayerDrawRequest] =
    useState<LayerDrawRequest | null>(null);
  const [isSpecialRoadsOpen, setIsSpecialRoadsOpen] = useState<boolean>(false);
  const [isProjectManagementOpen, setIsProjectManagementOpen] = useState<boolean>(false);

  // Land Quality Tier Determination state: 1. Automatic Generator vs 2. Manual
  const [tierMode, setTierMode] = useState<TierDeterminationMode>('automatic');
  const [isComputingAutoTiers, setIsComputingAutoTiers] = useState<boolean>(false);
  const [targetManualTier, setTargetManualTier] = useState<AssetQualityTier>('tier_1_prime');
  const [activeMapTool, setActiveMapTool] = useState<ActiveMapPointerTool>('inspect');
  const [hasUserEditedTiersInSession, setHasUserEditedTiersInSession] =
    useState<boolean>(false);

  // Map Selection Tools state (Polygon, Freehand, Radius for Plots & Blocks + Selected Count + Clear Selection)
  const [selectionTarget, setSelectionTarget] = useState<MapSelectionTarget>('plots');
  const [selectedPlotIds, setSelectedPlotIds] = useState<Set<string>>(() => new Set());
  const [selectedBlockIds, setSelectedBlockIds] = useState<Set<string>>(() => new Set());
  const [selectedFeaturesAreaSqM, setSelectedFeaturesAreaSqM] = useState<number>(0);
  const [defaultRadiusM, setDefaultRadiusM] = useState<string>('50');
  const totalSelectedFeaturesCount = selectedPlotIds.size + selectedBlockIds.size;

  // Polygon, Freehand & Radius live drawing state (screen points + LatLngs)
  const [lassoScreenPts, setLassoScreenPts] = useState<[number, number][]>([]);
  const lassoLatLngsRef = useRef<[number, number][]>([]);
  const isDrawingLassoRef = useRef<boolean>(false);

  const [polyScreenPts, setPolyScreenPts] = useState<[number, number][]>([]);
  const [polyCursorPt, setPolyCursorPt] = useState<[number, number] | null>(null);
  const polyLatLngsRef = useRef<[number, number][]>([]);
  const polyPointerDownPtRef = useRef<[number, number] | null>(null);

  const [radiusPreview, setRadiusPreview] = useState<{
    centerPx: [number, number];
    cursorPx: [number, number];
    ringScreenPts: [number, number][];
    radiusM: number;
  } | null>(null);
  const radiusCenterLatLngRef = useRef<[number, number] | null>(null);
  const isDrawingRadiusRef = useRef<boolean>(false);

  // Layer visibility toggles ("Lakabyada") + Active Layer target for Zoom Active Layer
  const [layersVisible, setLayersVisible] = useState({
    plots: true,
    blocks: true,
    roads: true,
    cityRoad: true,
    specialAreas: true,
    extraLayers: true,
    boundary: true,
  });
  const [hiddenExtraLayerIds, setHiddenExtraLayerIds] = useState<Record<string, boolean>>({});
  const [activeZoomLayer, setActiveZoomLayer] = useState<string>('all_visible');
  const [showBlockLabels, setShowBlockLabels] = useState<boolean>(true);
  const [showPlotLabels, setShowPlotLabels] = useState<boolean>(true);
  const [plotOpacityScale, setPlotOpacityScale] = useState<number>(1);
  const [layerOrder, setLayerOrder] = useState<MapVectorLayerKey[]>(DEFAULT_MAP_LAYER_ORDER);
  const moveLayerInOrder = useCallback((key: MapVectorLayerKey, delta: -1 | 1) => {
    setLayerOrder((prev) => {
      const idx = prev.indexOf(key);
      if (idx < 0) return prev;
      const nextIdx = idx + delta;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  }, []);

  // Real-time High-Accuracy GNSS Fusion state & watch refs
  const [isLocatingGps, setIsLocatingGps] = useState<boolean>(false);
  const [showGpsCalibrationPanel, setShowGpsCalibrationPanel] = useState<boolean>(false);
  const [gpsDatumOffset, setGpsDatumOffset] = useState<GpsDatumOffsetMeters>(() => {
    try {
      const saved = localStorage.getItem('beerta_gps_datum_offset_v1');
      if (saved) {
        const parsed = JSON.parse(saved) as GpsDatumOffsetMeters;
        if (Number.isFinite(parsed?.eastM) && Number.isFinite(parsed?.northM)) {
          return parsed;
        }
      }
    } catch {
      // Ignore storage error
    }
    return { eastM: 0, northM: 0 };
  });
  const [userGpsInfo, setUserGpsInfo] = useState<{
    lat: number;
    lng: number;
    rawLat: number;
    rawLng: number;
    accuracyM: number;
    confidencePct: number;
    qualityLabelSomali: string;
    sampleCountUsed: number;
    headingDeg: number | null;
    provider: 'native_gnss' | 'browser_gps' | 'network_fallback';
    placeLabel: string;
    farmRelationLabel: string;
    farmLocate: FarmPlotLocateResult | null;
  } | null>(null);
  const gpsWatchIdRef = useRef<number | null>(null);
  const gpsWatchTimerRef = useRef<number | null>(null);
  const gpsReverseAbortRef = useRef<AbortController | null>(null);
  const gpsHistoryRef = useRef<GpsFixSample[]>([]);
  const fusedGpsRef = useRef<FusedGpsState | null>(null);
  const gpsDatumOffsetRef = useRef<GpsDatumOffsetMeters>(gpsDatumOffset);
  gpsDatumOffsetRef.current = gpsDatumOffset;
  const gpsReverseGeoDoneRef = useRef<boolean>(false);
  const gpsHasFlownInitialRef = useRef<boolean>(false);
  const gpsLastPlaceLabelRef = useRef<string>('Goobtaada Saxda ah (GPS)');

  // Unified Legends Checkboxes state (no duplicate legend boxes!)
  const [hiddenHeirKeys, setHiddenHeirKeys] = useState<Record<string, boolean>>({});
  const [hiddenPdfLegendKeys, setHiddenPdfLegendKeys] = useState<Record<string, boolean>>({});
  const [hiddenTierLegendKeys, setHiddenTierLegendKeys] = useState<Record<string, boolean>>({});
  const [hiddenNashqadLegendKeys, setHiddenNashqadLegendKeys] = useState<
    Record<string, boolean>
  >({});

  // Dynamic metric scale bar width in pixels for live Leaflet zoom
  const [scaleBarInfo, setScaleBarInfo] = useState<{ stepPx: number; useKm: boolean }>({
    stepPx: 64,
    useKm: true,
  });

  // Search & Filter
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [showHalfPlots, setShowHalfPlots] = useState<boolean>(true);
  const [quickPlotFilter, setQuickPlotFilter] = useState<MapQuickPlotFilter>('all');

  // Selected plot & bottom sheet
  const [selectedPlotId, setSelectedPlotId] = useState<string | null>(null);
  const [isPlotSheetOpen, setIsPlotSheetOpen] = useState<boolean>(false);

  const mapWrapperRef = useRef<HTMLDivElement | null>(null);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const leafletMapRef = useRef<L.Map | null>(null);
  const tileLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const gisOverlayGroupRef = useRef<L.LayerGroup | null>(null);
  const userLocationMarkerRef = useRef<L.LayerGroup | null>(null);
  const lastFittedSignatureRef = useRef<string>('');
  const lastAutoStyledSourceRef = useRef<string>('');
  const activeCaseIdRef = useRef<string | undefined>(activeCaseId);
  activeCaseIdRef.current = activeCaseId;
  const hasRestoredSavedCameraRef = useRef<boolean>(false);

  // Official Farm Boundary clip context (null until a valid Boundary is created or imported)
  const boundaryClipCtx = useMemo<OfficialBoundaryClipContext | null>(
    () => resolveOfficialBoundaryContext(subdivisionState, subdivisionResult),
    [
      subdivisionState.boundaryItems,
      subdivisionState.selectedBoundaryIndex,
      subdivisionState.prebuiltSubdivision,
      subdivisionResult,
    ]
  );

  // Storage-managed per-design & multi-design visibility state for Khariidad
  const isActiveCaseVisibleOnMap = useMemo(() => {
    const resolvedActive =
      activeCase || savedCases.find((c) => c.id === activeCaseId) || null;
    return resolvedActive ? isCaseVisibleOnMap(resolvedActive, activeCaseId) : true;
  }, [activeCase, activeCaseId, savedCases]);

  const coVisibleOverlays = useMemo<CoVisibleProjectOverlay[]>(
    () => computeCoVisibleProjectOverlays({ savedCases, activeCaseId }),
    [savedCases, activeCaseId]
  );

  const visibleOnMapCasesCount = useMemo(
    () => getVisibleOnMapCases(savedCases, activeCaseId).length,
    [savedCases, activeCaseId]
  );

  const visibleCasesSig = useMemo(
    () =>
      savedCases
        .filter((c) => isCaseVisibleOnMap(c, activeCaseId))
        .map((c) => c.id)
        .sort()
        .join('|'),
    [savedCases, activeCaseId]
  );

  // Keep latest manual interaction tool in a ref so Leaflet polygon click listeners never go stale
  const interactionStateRef = useRef({
    activeMapTool,
    targetManualTier,
    subdivisionResult,
    onUpdateSubdivisionState,
    onSelectSavedCase,
  });
  interactionStateRef.current = {
    activeMapTool,
    targetManualTier,
    subdivisionResult,
    onUpdateSubdivisionState,
    onSelectSavedCase,
  };

  const activeSampleAlignment = useMemo(
    () =>
      subdivisionResult?.sampleBlockAlignment ||
      subdivisionState.prebuiltSubdivision?.sampleBlockAlignment ||
      subdivisionState.nashqadSummary?.sampleBlockAlignment ||
      null,
    [
      subdivisionResult?.sampleBlockAlignment,
      subdivisionState.prebuiltSubdivision?.sampleBlockAlignment,
      subdivisionState.nashqadSummary?.sampleBlockAlignment,
    ]
  );

  const currentMismatchSig = activeSampleAlignment
    ? `${activeSampleAlignment.sampleFileName || 'sample'}::L${activeSampleAlignment.appliedLengthM}@${activeSampleAlignment.appliedLengthBearingDeg}::W${activeSampleAlignment.appliedWidthM}@${activeSampleAlignment.appliedWidthBearingDeg}`
    : '';
  const [dismissedMismatchSig, setDismissedMismatchSig] = useState<string>('');
  const [keepAlignmentBannerPinned, setKeepAlignmentBannerPinned] = useState<boolean>(false);

  // Reset manual banner pin when sample block file changes
  useEffect(() => {
    setKeepAlignmentBannerPinned(false);
  }, [activeSampleAlignment?.sampleFileName]);

  // When a prebuilt GeoJSON is newly uploaded, select appropriate cartography style
  useEffect(() => {
    const srcName = subdivisionState.prebuiltSubdivision?.sourceFileName || '';
    const nashqadTs = subdivisionState.nashqadSummary?.createdAt || '';
    const sig = `${srcName}::${nashqadTs}`;
    if (
      subdivisionResult?.isPrebuiltGeometry &&
      srcName &&
      lastAutoStyledSourceRef.current !== sig
    ) {
      lastAutoStyledSourceRef.current = sig;
      userSelectedCartoStyleRef.current = false;
      if ((fairAllocation?.heirAllocations.length || 0) > 0) {
        setCartoStyle('inheritance');
        if (basemapMode === 'paper_pdf') {
          setBasemapMode(isOnline ? 'google_satellite' : 'offline_vector');
        }
      } else if (subdivisionState.nashqadSummary) {
        setCartoStyle('nashqad');
        if (basemapMode === 'paper_pdf') {
          setBasemapMode(isOnline ? 'google_satellite' : 'offline_vector');
        }
      } else {
        setCartoStyle('layout11');
        setBasemapMode('paper_pdf');
      }
      setQuickPlotFilter('all');
      setHiddenHeirKeys({});
      setHiddenPdfLegendKeys({});
      setHiddenTierLegendKeys({});
      setHiddenNashqadLegendKeys({});
      setHasUserEditedTiersInSession(false);
      setSelectedPlotIds(new Set());
      setSelectedBlockIds(new Set());
      setSelectedFeaturesAreaSqM(0);
    }
  }, [
    subdivisionResult?.isPrebuiltGeometry,
    subdivisionState.prebuiltSubdivision?.sourceFileName,
    subdivisionState.nashqadSummary,
    fairAllocation?.heirAllocations.length,
    basemapMode,
    isOnline,
  ]);

  // Smart auto-switch to Ownership view (`inheritance`) when heirs become allocated, unless user chose another view manually
  useEffect(() => {
    if (
      !userSelectedCartoStyleRef.current &&
      (fairAllocation?.heirAllocations.length || 0) > 0 &&
      cartoStyle !== 'inheritance'
    ) {
      setCartoStyle('inheritance');
    }
  }, [fairAllocation?.heirAllocations.length, cartoStyle]);

  useEffect(() => {
    if (!isOnline) {
      setTileOfflineFallbackNotice(true);
    } else {
      setTileOfflineFallbackNotice(false);
    }
  }, [isOnline]);

  // Determine whether `Heerarka` style renders dynamic DEM/Manual tiers (`Heer 1` Prime Emerald, `Heer 2` Blue, `Heer 3` Amber)
  // vs untouched static 523-plot PDF inspection colors
  const useDynamicQualityTiers = Boolean(
    !subdivisionResult?.isPrebuiltGeometry ||
      subdivisionState.autoTierSummary ||
      hasUserEditedTiersInSession ||
      Object.keys(subdivisionState.plotTierOverrides || {}).length > 0
  );

  // Compute exact cartographic report (Layout 11 + Heerarka 1..3 + Dooxyada)
  const cartoReport: FarmCartographicReport | null = useMemo(() => {
    if (!currentHasMap || !subdivisionResult) return null;
    const wadiItemsForEngine =
      subdivisionState.prebuiltSubdivision?.wadiLinesLonLat &&
      subdivisionState.prebuiltSubdivision.wadiLinesLonLat.length > 0
        ? subdivisionState.prebuiltSubdivision.wadiLinesLonLat.map((w) => ({
            name: w.name,
            type: 'Line' as const,
            coords: w.coords,
          }))
        : subdivisionState.wadiItems || [];
    return computeFarmCartographicReport(
      subdivisionResult,
      wadiItemsForEngine,
      subdivisionState.prebuiltSubdivision
    );
  }, [
    currentHasMap,
    subdivisionResult,
    subdivisionState.prebuiltSubdivision,
    subdivisionState.wadiItems,
  ]);

  // Build guaranteed unique heir color lookup (0 collisions across all heirs)
  const heirColorByKey = useMemo(() => {
    const map: Record<string, string> = {};
    (fairAllocation?.heirAllocations || []).forEach((h, idx) => {
      map[h.heirKey] = h.colorHex || getDistinctHeirColor(idx);
    });
    return map;
  }, [fairAllocation]);

  // Enrich ALL evaluated plots
  const enrichedPlots: EnrichedMapPlot[] = useMemo(() => {
    if (!currentHasMap || !subdivisionResult) return [];

    const combined: GeneratedPlot[] = [];
    const seenIds = new Set<string>();

    if (
      subdivisionResult.allEvaluatedPlots &&
      subdivisionResult.allEvaluatedPlots.length > 0
    ) {
      for (const p of subdivisionResult.allEvaluatedPlots) {
        const rel = p.halfPlotValidation?.boundaryRelation;
        if (!subdivisionResult.isPrebuiltGeometry && rel === 'full_outside') {
          continue;
        }
        if (
          !subdivisionResult.isPrebuiltGeometry &&
          !p.full &&
          p.halfPlotValidation?.validationStatus &&
          p.halfPlotValidation.validationStatus !== 'half_plot_valid'
        ) {
          continue;
        }
        if (!seenIds.has(p.id)) {
          seenIds.add(p.id);
          combined.push(p);
        }
      }
    } else {
      for (const p of subdivisionResult.plots || []) {
        if (!seenIds.has(p.id)) {
          seenIds.add(p.id);
          combined.push(p);
        }
      }
      for (const hp of subdivisionResult.validHalfPlots || []) {
        if (!seenIds.has(hp.id)) {
          seenIds.add(hp.id);
          combined.push(hp);
        }
      }
    }

    return combined
      .map((p, index): EnrichedMapPlot | null => {
        const pMeta = subdivisionState.plotMetadata[p.id];
        const bMeta = subdivisionState.blockMetadata[p.block];
        const assign = fairAllocation?.plotAssignments[p.id];
        const cartoProfile = cartoReport?.plotProfilesById[p.id];

        const hpVal = p.halfPlotValidation || subdivisionResult.plotValidations?.[p.id];
        const isValidHalf = hpVal?.validationStatus === 'half_plot_valid' && !p.full;

        const utmPoly =
          !subdivisionResult.isPrebuiltGeometry &&
          isValidHalf &&
          hpVal?.inscribedHalfPlotRectUtm &&
          hpVal.inscribedHalfPlotRectUtm.length >= 3
            ? hpVal.inscribedHalfPlotRectUtm
            : p.rect;

        const latLngRing = toLatLngRing(utmPoly, subdivisionResult.inv);
        if (latLngRing.length < 3) return null;

        const [cLon, cLat] = subdivisionResult.inv(p.centerUtm);
        const centerLatLng: [number, number] = [cLat, cLon];

        const explicitNoocaRaw = p.preservedProps?.nooca;
        const explicitNooca =
          typeof explicitNoocaRaw === 'string' ? explicitNoocaRaw.toLowerCase() : '';

        const areaSqM = explicitNooca
          ? Math.round((p.calculatedAreaSqM ?? 0) * 10) / 10
          : cartoProfile
          ? cartoProfile.areaSqM
          : isValidHalf
          ? hpVal?.expectedRule.targetAreaSqM || 216
          : Math.round(
              (p.calculatedAreaSqM ??
                subdivisionResult.params.pw * subdivisionResult.params.pd) * 10
            ) / 10;

        const isFullBuuxa = explicitNooca
          ? explicitNooca === 'dhammaystiran'
          : cartoProfile
          ? cartoProfile.isFullBuuxa
          : p.full;
        const isPartialQayb = explicitNooca
          ? explicitNooca === 'half'
          : cartoProfile
          ? cartoProfile.isPartialQayb
          : !p.full;
        const isDoox =
          pMeta?.wadiStatus === 'cuts_through' || Boolean(cartoProfile?.isDoox);
        const namedCategory = cartoProfile?.namedCategory || null;
        const blockHeer: 1 | 2 | 3 = cartoProfile?.blockHeer || 1;

        const effectiveQualityTier = getEffectivePlotTier(
          p,
          subdivisionState.blockTiers,
          subdivisionState.plotTierOverrides
        );
        const effectiveTierNumber: 1 | 2 | 3 =
          effectiveQualityTier === 'tier_1_prime'
            ? 1
            : effectiveQualityTier === 'tier_2_standard'
            ? 2
            : 3;

        const displayHeerNumber: 1 | 2 | 3 = useDynamicQualityTiers
          ? effectiveTierNumber
          : blockHeer;

        const pctGudaha = cartoProfile ? cartoProfile.pctGudaha : p.full ? 100 : 50;

        const isExcluded = Boolean(
          pMeta?.isExcludedFromDivision ||
            bMeta?.isExcludedFromDivision ||
            assign?.isExcluded ||
            namedCategory === 'Danguud'
        );
        const specialName =
          namedCategory ||
          pMeta?.excludedSpecialName ||
          bMeta?.excludedSpecialName ||
          assign?.excludedSpecialName ||
          pMeta?.parcelNumberOrName ||
          '';

        let ownerDisplay = namedCategory || (isDoox ? 'Plot Doox' : 'Aan calaamad lahayn');
        let isAssigned = false;
        let inheritanceFillColor = '#64748B';
        let heirLegendKeys: string[] = ['__unassigned__'];

        if (
          assign &&
          (assign.assignmentType === 'sole_heir' || assign.assignmentType === 'manual_override')
        ) {
          ownerDisplay = assign.ownerPersonName || assign.ownerRoleSomali || 'La Qoondayey';
          isAssigned = true;
          inheritanceFillColor =
            (assign.ownerHeirKey && heirColorByKey[assign.ownerHeirKey]) ||
            assign.ownerColorHex ||
            '#16A34A';
          heirLegendKeys = assign.ownerHeirKey ? [assign.ownerHeirKey] : ['__unassigned__'];
        } else if (
          assign &&
          assign.assignmentType === 'shared_fractional' &&
          assign.coOwners?.length
        ) {
          ownerDisplay = `Wadaag: ${assign.coOwners.map((c) => c.personName).join(' & ')}`;
          isAssigned = true;
          inheritanceFillColor = '#F59E0B';
          heirLegendKeys = ['__shared__'];
        } else if (isExcluded) {
          inheritanceFillColor =
            pMeta?.excludedColorHex || bMeta?.excludedColorHex || '#F43F5E';
          heirLegendKeys = ['__excluded__'];
        } else if (assign?.unassignedReason === 'withheld_jajab') {
          ownerDisplay = 'Jajabka Laga Reebay (Tiro Siman)';
          inheritanceFillColor = '#64748B';
          heirLegendKeys = ['__withheld_jajab__'];
        } else if (isValidHalf || isPartialQayb) {
          ownerDisplay = 'Half-Plot Laga Reebay';
          inheritanceFillColor = '#94A3B8';
          heirLegendKeys = ['__withheld_half__'];
        } else {
          inheritanceFillColor = '#475569';
          heirLegendKeys = ['__unassigned__'];
        }

        const pdfLegendKey = namedCategory
          ? namedCategory
          : isDoox
          ? 'Doox'
          : isPartialQayb
          ? 'partial_40'
          : 'unlabelled';

        const tierLegendKey = useDynamicQualityTiers
          ? effectiveQualityTier
          : isDoox
          ? 'pdf_doox'
          : isPartialQayb
          ? 'pdf_partial'
          : `pdf_heer_${blockHeer}`;

        const preservedCabbirka =
          typeof p.preservedProps?.cabbirka === 'string' && p.preservedProps.cabbirka.trim() !== ''
            ? p.preservedProps.cabbirka.trim()
            : '';
        const preservedBooska =
          typeof p.preservedProps?.booska_block === 'number' ? p.preservedProps.booska_block : null;

        const statusText =
          isAssigned && cartoStyle === 'inheritance'
            ? `La Siiyey (${ownerDisplay})${isValidHalf || isPartialQayb ? ' · Half-Plot (0.5)' : ''}`
            : cartoStyle === 'inheritance' && assign?.unassignedReason === 'withheld_jajab'
            ? 'Jajabka Laga Reebay (Tiro Siman)'
            : cartoStyle === 'inheritance' && (isValidHalf || isPartialQayb)
            ? 'Half-Plot Laga Reebay'
            : cartoStyle === 'nashqad' || explicitNooca
            ? isPartialQayb
              ? `Nooca: half${preservedBooska ? ` (#${preservedBooska})` : ''}${preservedCabbirka ? ` · ${preservedCabbirka}` : ''}`
              : `Nooca: dhammaystiran${preservedCabbirka ? ` · ${preservedCabbirka}` : ''}`
            : namedCategory
            ? `${namedCategory}${isPartialQayb ? " · Qayb go'an" : ' · Buuxa'}`
            : isDoox && !useDynamicQualityTiers
            ? 'Plot Doox (doox=1)'
            : isPartialQayb && !useDynamicQualityTiers
            ? `Qayb xuduudku jarayo (${pctGudaha.toFixed(0)}%)`
            : `Heer ${displayHeerNumber}${isDoox ? ' · Doox/Jeexjeex' : ''}`;

        const blockDisplayName = bMeta?.blockName || bMeta?.excludedSpecialName || p.block;
        const shortNum = String(index + 1).padStart(3, '0');
        const shortLabel = p.id.includes('-P') ? p.id : `Plot #${shortNum}`;

        const geometryTypeLabel = isPartialQayb
          ? `Half plot${preservedBooska ? ` #${preservedBooska}` : ''} (${preservedCabbirka ? `${preservedCabbirka} · ` : ''}${areaSqM} m² · Heer ${displayHeerNumber})`
          : `Dhammaystiran (${preservedCabbirka ? `${preservedCabbirka} · ` : ''}${Math.round(areaSqM)} m² · Heer ${displayHeerNumber})`;

        return {
          plot: p,
          id: p.id,
          shortLabel,
          blockId: p.block,
          blockDisplayName,
          areaSqM,
          pctGudaha,
          isFullBuuxa,
          isPartialQayb,
          isDoox,
          namedCategory,
          blockHeer: displayHeerNumber,
          effectiveQualityTier,
          effectiveTierNumber,
          isExcluded,
          specialName,
          isAssigned,
          isValidHalf,
          ownerDisplay,
          statusText,
          geometryTypeLabel,
          inheritanceFillColor,
          heirLegendKeys,
          pdfLegendKey,
          tierLegendKey,
          cartoProfile,
          latLngRing,
          centerLatLng,
        };
      })
      .filter((item): item is EnrichedMapPlot => item !== null);
  }, [
    currentHasMap,
    subdivisionResult,
    subdivisionState.plotMetadata,
    subdivisionState.blockMetadata,
    subdivisionState.blockTiers,
    subdivisionState.plotTierOverrides,
    useDynamicQualityTiers,
    cartoStyle,
    fairAllocation,
    heirColorByKey,
    cartoReport,
  ]);

  // Unified Legend Rows depending on active `cartoStyle` (ONE single Legends group — zero duplicate legend boxes!)
  const liveL11LegendRows = useMemo(() => {
    if (!cartoReport) return [];
    const c = cartoReport.layout11LegendCounts;
    const allRows = [
      { key: 'unlabelled', label: `Plots Caadi ah`, fill: '#FFFFFF', hatch: false, count: cartoReport.totalPlots },
      { key: 'Xaq', label: 'Xaq', fill: LAYOUT11_PALETTE.Xaq.fillHex, hatch: false, count: c.Xaq },
      { key: 'partial_40', label: "Qayb Go'an", fill: LAYOUT11_PALETTE.partial_40.fillHex, hatch: true, count: c.partial_40 },
      { key: 'Doox', label: 'Doox', fill: LAYOUT11_PALETTE.Doox.fillHex, hatch: false, count: c.Doox },
      { key: 'Danguud', label: 'Danguud', fill: LAYOUT11_PALETTE.Danguud.fillHex, hatch: false, count: c.Danguud },
      { key: 'Xamse Mubaarig', label: 'Xamse Mubaarig', fill: LAYOUT11_PALETTE['Xamse Mubaarig'].fillHex, hatch: false, count: c['Xamse Mubaarig'] },
      { key: 'Shafool', label: 'Shafool', fill: LAYOUT11_PALETTE.Shafool.fillHex, hatch: false, count: c.Shafool },
      { key: 'Tacab', label: 'Tacab', fill: LAYOUT11_PALETTE.Tacab.fillHex, hatch: false, count: c.Tacab },
      { key: 'CWAHAAB', label: 'CWAHAAB', fill: LAYOUT11_PALETTE.CWAHAAB.fillHex, hatch: false, count: c.CWAHAAB },
      { key: 'Milgo', label: 'Milgo', fill: LAYOUT11_PALETTE.Milgo.fillHex, hatch: false, count: c.Milgo },
      { key: 'Ina Muuse', label: 'Ina Muuse', fill: LAYOUT11_PALETTE['Ina Muuse'].fillHex, hatch: false, count: c['Ina Muuse'] },
      { key: 'Culimo', label: 'Culimo', fill: LAYOUT11_PALETTE.Culimo.fillHex, hatch: false, count: c.Culimo },
    ];
    const hasKale = cartoReport.buuxaKaleCount + cartoReport.qaybKaleCount > 0;
    return hasKale
      ? allRows
      : allRows.filter(
          (r) => r.key === 'unlabelled' || r.key === 'partial_40' || r.count > 0
        );
  }, [cartoReport]);

  const heirLegendItems = useMemo(() => {
    const countsByKey: Record<string, number> = {};
    for (const p of enrichedPlots) {
      for (const k of p.heirLegendKeys) {
        countsByKey[k] = (countsByKey[k] || 0) + 1;
      }
    }

    const items: {
      key: string;
      label: string;
      color: string;
      count: number;
      hatch?: boolean;
    }[] = [];

    (fairAllocation?.heirAllocations || []).forEach((h, idx) => {
      const hasSharedPart = Math.abs(h.effectiveTotalPlotsReceived - h.totalWholePlotsAssigned) > 0.01;
      const baseName = h.personName || h.roleTitleSomali;
      items.push({
        key: h.heirKey,
        label: hasSharedPart
          ? `${baseName} (${formatPlotQtyCompact(h.effectiveTotalPlotsReceived)})`
          : baseName,
        color: heirColorByKey[h.heirKey] || getDistinctHeirColor(idx),
        count: countsByKey[h.heirKey] || 0,
      });
    });

    if ((countsByKey['__shared__'] || 0) > 0) {
      items.push({
        key: '__shared__',
        label: 'Plots Wadaag ah',
        color: '#F59E0B',
        hatch: true,
        count: countsByKey['__shared__'] || 0,
      });
    }

    if ((countsByKey['__excluded__'] || 0) > 0) {
      items.push({
        key: '__excluded__',
        label: 'Laga Reebay (Danguud)',
        color: '#F43F5E',
        count: countsByKey['__excluded__'] || 0,
      });
    }

    if ((countsByKey['__withheld_jajab__'] || 0) > 0) {
      items.push({
        key: '__withheld_jajab__',
        label: 'Jajabka Laga Reebay',
        color: '#64748B',
        count: countsByKey['__withheld_jajab__'] || 0,
      });
    }

    if ((countsByKey['__withheld_half__'] || 0) > 0) {
      items.push({
        key: '__withheld_half__',
        label: 'Half-Plots Laga Reebay',
        color: '#94A3B8',
        count: countsByKey['__withheld_half__'] || 0,
      });
    }

    if ((countsByKey['__unassigned__'] || 0) > 0) {
      items.push({
        key: '__unassigned__',
        label:
          (fairAllocation?.heirAllocations.length || 0) > 0
            ? 'Plots Aan La Qaybin'
            : 'Plots-ka Beerta',
        color: '#475569',
        count: countsByKey['__unassigned__'] || 0,
      });
    }

    const halfCount =
      !subdivisionResult?.isPrebuiltGeometry && subdivisionResult?.htmlHalvesCounted
        ? subdivisionResult.htmlHalvesCounted.length
        : 0;
    if (halfCount > 0 && (countsByKey['__withheld_half__'] || 0) === 0) {
      items.push({
        key: '__half_plots__',
        label: 'Half-Plots Laga Reebay (½)',
        color: '#94A3B8',
        count: halfCount,
      });
    }

    return items;
  }, [enrichedPlots, fairAllocation, heirColorByKey, subdivisionResult]);

  const tierLegendItems = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const p of enrichedPlots) {
      counts[p.tierLegendKey] = (counts[p.tierLegendKey] || 0) + 1;
    }

    if (useDynamicQualityTiers) {
      return [
        {
          key: 'tier_1_prime',
          label: 'Heerka 1aad (Dhul Siman / Fiican)',
          color: TIER_METADATA.tier_1_prime.fillHex,
          count: counts.tier_1_prime || 0,
          hatch: false,
        },
        {
          key: 'tier_2_standard',
          label: 'Heerka 2aad (Dhexdhexaad)',
          color: TIER_METADATA.tier_2_standard.fillHex,
          count: counts.tier_2_standard || 0,
          hatch: false,
        },
        {
          key: 'tier_3_basic',
          label: 'Heerka 3aad (Jeexjeex / Foorar)',
          color: TIER_METADATA.tier_3_basic.fillHex,
          count: counts.tier_3_basic || 0,
          hatch: false,
        },
      ];
    }

    return [
      {
        key: 'pdf_heer_3',
        label: 'Heer 3 (ugu dhow dooxa)',
        color: HEERARKA_MAP_COLORS.heer3Fill,
        count: counts.pdf_heer_3 || 0,
        hatch: false,
      },
      {
        key: 'pdf_heer_2',
        label: 'Heer 2 (dhexdhexaad)',
        color: HEERARKA_MAP_COLORS.heer2Fill,
        count: counts.pdf_heer_2 || 0,
        hatch: false,
      },
      {
        key: 'pdf_heer_1',
        label: 'Heer 1 (ka fog dooxa)',
        color: HEERARKA_MAP_COLORS.heer1Fill,
        count: counts.pdf_heer_1 || 0,
        hatch: false,
      },
      {
        key: 'pdf_partial',
        label: "Qayb xuduudka go'an",
        color: HEERARKA_MAP_COLORS.partialPlotFill,
        count: counts.pdf_partial || 0,
        hatch: false,
      },
      {
        key: 'pdf_doox',
        label: 'Plot Doox',
        color: HEERARKA_MAP_COLORS.dooxPlotFill,
        count: counts.pdf_doox || 0,
        hatch: false,
      },
    ];
  }, [enrichedPlots, useDynamicQualityTiers]);

  const nashqadLegendItems = useMemo(() => {
    let fullCnt = 0;
    let halfCnt = 0;
    for (const p of enrichedPlots) {
      if (p.isPartialQayb) halfCnt += 1;
      else fullCnt += 1;
    }
    return [
      {
        key: 'dhammaystiran',
        label: 'Plots dhammaystiran',
        color: '#FFFFFF',
        count: fullCnt,
        hatch: false,
      },
      {
        key: 'half',
        label: 'Half plots',
        color: '#CCFBF1',
        count: halfCnt,
        hatch: false,
      },
    ];
  }, [enrichedPlots]);

  // Filter plots by searchQuery, quickPlotFilter, AND active Legends checkboxes
  const visiblePlots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    return enrichedPlots.filter((p) => {
      if (!showHalfPlots && p.isPartialQayb) return false;
      if (cartoStyle === 'nashqad') {
        const nk = p.isPartialQayb ? 'half' : 'dhammaystiran';
        if (hiddenNashqadLegendKeys[nk]) return false;
      } else if (cartoStyle === 'layout11') {
        if (hiddenPdfLegendKeys[p.pdfLegendKey]) return false;
      } else if (cartoStyle === 'heerarka') {
        if (hiddenTierLegendKeys[p.tierLegendKey]) return false;
      } else {
        const anyChecked = p.heirLegendKeys.some((k) => !hiddenHeirKeys[k]);
        if (!anyChecked) return false;
      }

      if (quickPlotFilter === 'buuxa' && !p.isFullBuuxa) return false;
      if (quickPlotFilter === 'partial_qayb' && !p.isPartialQayb) return false;
      if (quickPlotFilter === 'doox' && !p.isDoox) return false;
      if (quickPlotFilter === 'kale_named' && !p.namedCategory) return false;
      if (quickPlotFilter === 'available' && (p.isExcluded || p.isAssigned)) return false;
      if (quickPlotFilter === 'assigned' && !p.isAssigned) return false;

      if (!q) return true;
      return (
        p.id.toLowerCase().includes(q) ||
        p.shortLabel.toLowerCase().includes(q) ||
        p.blockId.toLowerCase().includes(q) ||
        p.blockDisplayName.toLowerCase().includes(q) ||
        p.ownerDisplay.toLowerCase().includes(q) ||
        p.specialName.toLowerCase().includes(q) ||
        (p.namedCategory || '').toLowerCase().includes(q) ||
        `heer ${p.blockHeer}`.includes(q)
      );
    });
  }, [
    enrichedPlots,
    quickPlotFilter,
    searchQuery,
    cartoStyle,
    hiddenNashqadLegendKeys,
    hiddenPdfLegendKeys,
    hiddenTierLegendKeys,
    hiddenHeirKeys,
    showHalfPlots,
  ]);

  const matchingCases = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return savedCases
      .filter(
        (c) =>
          c.caseName.toLowerCase().includes(q) ||
          c.referenceNumber.toLowerCase().includes(q) ||
          (c.deceasedName || '').toLowerCase().includes(q)
      )
      .slice(0, 3);
  }, [savedCases, searchQuery]);

  useEffect(() => {
    if (!onVisiblePlotsChange) return;
    onVisiblePlotsChange(
      visiblePlots.length,
      enrichedPlots.length,
      new Set(visiblePlots.map((p) => p.id))
    );
  }, [visiblePlots, enrichedPlots.length, onVisiblePlotsChange]);

  const activeSelectedPlot = useMemo(() => {
    if (!selectedPlotId) return null;
    return enrichedPlots.find((p) => p.id === selectedPlotId) || null;
  }, [enrichedPlots, selectedPlotId]);

  useEffect(() => {
    if (enrichedPlots.length === 0) {
      setSelectedPlotId(null);
      setIsPlotSheetOpen(false);
    }
  }, [enrichedPlots.length]);

  // Run 1. Automatic Generator (DEM elevation + Nearest City-Connecting Road + Flatness vs Gullying)
  const runAutomaticTierGenerator = useCallback(
    async (overrideRoadAnchorLonLat?: Point2D | null) => {
      if (!subdivisionResult || !onUpdateSubdivisionState) return;
      setIsComputingAutoTiers(true);
      try {
        const demSampler = await buildDemSamplerForSubdivision(subdivisionResult);
        const effectiveAnchor =
          overrideRoadAnchorLonLat !== undefined
            ? overrideRoadAnchorLonLat
            : subdivisionState.cityRoadAnchorLonLat;
        const cityRoad = await resolveNearestCityConnectingRoad(
          subdivisionResult,
          subdivisionState.roadItems,
          effectiveAnchor
        );

        const computed = computeAutomaticDemAndRoadTiers({
          subdivision: subdivisionResult,
          demSampler,
          cityRoad,
          wadiItems: subdivisionState.wadiItems,
          existingPlotMetadata: subdivisionState.plotMetadata,
          existingBlockMetadata: subdivisionState.blockMetadata,
        });

        setHasUserEditedTiersInSession(true);
        setCartoStyle('heerarka');
        setHiddenTierLegendKeys({});

        onUpdateSubdivisionState((prev) => ({
          ...prev,
          ...(overrideRoadAnchorLonLat !== undefined
            ? { cityRoadAnchorLonLat: overrideRoadAnchorLonLat }
            : {}),
          blockTiers: computed.blockTiers,
          plotTierOverrides: computed.plotTierOverrides,
          plotMetadata: computed.updatedPlotMetadata,
          blockMetadata: computed.updatedBlockMetadata,
          autoTierSummary: computed.summary,
          approvalStatus:
            prev.approvalStatus === 'approved' ? 'under_review' : prev.approvalStatus,
          auditHistory: [
            createAuditEntry(
              'tier_change',
              `Automatic DEM & Waddo: H1=${computed.summary.tier1PlotsCount}, H2=${computed.summary.tier2PlotsCount}, H3=${computed.summary.tier3PlotsCount} (${computed.summary.demSourceLabel} · ${computed.summary.roadSourceLabel}).`
            ),
            ...(prev.auditHistory || []).slice(0, 49),
          ],
        }));

        onNotify(
          'Heerarka Dhulka (Automatic DEM + Waddo)',
          `Heer 1 (Siman): ${computed.summary.tier1PlotsCount} · Heer 2: ${computed.summary.tier2PlotsCount} · Heer 3 (Jeexjeex): ${computed.summary.tier3PlotsCount} plot.`
        );
      } catch {
        onNotify(
          'Khalad Xisaabinta DEM',
          'Xisaabinta otomaatigga ah ma dhammaystirmin — hubi xogta beerta.'
        );
      } finally {
        setIsComputingAutoTiers(false);
      }
    },
    [
      subdivisionResult,
      onUpdateSubdivisionState,
      subdivisionState.cityRoadAnchorLonLat,
      subdivisionState.roadItems,
      subdivisionState.wadiItems,
      subdivisionState.plotMetadata,
      subdivisionState.blockMetadata,
      onNotify,
    ]
  );

  // Helper to load persisted camera or compute optimal initial view
  const getInitialCamera = useCallback((): {
    center: [number, number];
    zoom: number;
    isSaved: boolean;
  } => {
    try {
      if (activeCaseId) {
        const caseCamStr = localStorage.getItem(`beeraha_map_camera_${activeCaseId}`);
        if (caseCamStr) {
          const parsed = JSON.parse(caseCamStr);
          if (
            Number.isFinite(parsed.lat) &&
            Number.isFinite(parsed.lng) &&
            Number.isFinite(parsed.zoom)
          ) {
            return {
              center: [parsed.lat, parsed.lng],
              zoom: parsed.zoom,
              isSaved: true,
            };
          }
        }
      }
      const globalCamStr = localStorage.getItem('beeraha_last_map_view');
      if (globalCamStr) {
        const parsed = JSON.parse(globalCamStr);
        if (
          Number.isFinite(parsed.lat) &&
          Number.isFinite(parsed.lng) &&
          Number.isFinite(parsed.zoom)
        ) {
          return {
            center: [parsed.lat, parsed.lng],
            zoom: parsed.zoom,
            isSaved: true,
          };
        }
      }
    } catch {
      // ignore
    }

    if (
      subdivisionResult &&
      subdivisionResult.bring &&
      subdivisionResult.bring.length >= 3 &&
      subdivisionResult.inv
    ) {
      try {
        const ring = toLatLngRing(subdivisionResult.bring, subdivisionResult.inv);
        if (ring.length >= 3) {
          let sumLat = 0;
          let sumLng = 0;
          for (const [lat, lng] of ring) {
            sumLat += lat;
            sumLng += lng;
          }
          return {
            center: [sumLat / ring.length, sumLng / ring.length] as [number, number],
            zoom: 17,
            isSaved: false,
          };
        }
      } catch {
        // ignore
      }
    }

    return { center: [9.621, 44.0585] as [number, number], zoom: 17, isSaved: false };
  }, [activeCaseId, subdivisionResult]);

  // Handle switching activeCaseId while map is mounted
  const previousCaseIdRef = useRef<string | undefined>(activeCaseId);
  useEffect(() => {
    if (previousCaseIdRef.current === activeCaseId) return;
    const oldCase = previousCaseIdRef.current;
    previousCaseIdRef.current = activeCaseId;
    if (!oldCase) return;

    setSelectedPlotId(null);
    setIsPlotSheetOpen(false);
    setSelectedPlotIds(new Set());
    setSelectedBlockIds(new Set());
    setSelectedFeaturesAreaSqM(0);
    setHiddenExtraLayerIds({});
    setHiddenHeirKeys({});
    setHiddenPdfLegendKeys({});
    setHiddenTierLegendKeys({});
    setHiddenNashqadLegendKeys({});
    setActiveZoomLayer('all_visible');
    hasRestoredSavedCameraRef.current = false;
    lastFittedSignatureRef.current = '';

    const map = leafletMapRef.current;
    if (!map) return;

    try {
      if (activeCaseId) {
        const savedCam = localStorage.getItem(`beeraha_map_camera_${activeCaseId}`);
        if (savedCam) {
          const parsed = JSON.parse(savedCam);
          if (
            Number.isFinite(parsed.lat) &&
            Number.isFinite(parsed.lng) &&
            Number.isFinite(parsed.zoom)
          ) {
            hasRestoredSavedCameraRef.current = true;
            map.setView([parsed.lat, parsed.lng], parsed.zoom, { animate: true });
            return;
          }
        }
      }
    } catch {
      // ignore
    }
  }, [activeCaseId]);

  // Initialize Leaflet Map Instance once
  useEffect(() => {
    if (!mapContainerRef.current || leafletMapRef.current) return;

    const initCam = getInitialCamera();
    if (initCam.isSaved) {
      hasRestoredSavedCameraRef.current = true;
    }

    // PMTiles' Leaflet adapter reads Leaflet from the browser global.
    (window as unknown as { L?: typeof L }).L = L;

    const map = L.map(mapContainerRef.current, {
      center: initCam.center,
      zoom: initCam.zoom,
      minZoom: 4,
      maxZoom: 22,
      zoomControl: false,
      attributionControl: true,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
    });

    const basemapPane = map.createPane('basemapPane');
    basemapPane.style.zIndex = '200';
    basemapPane.style.filter = `brightness(${basemapBrightness}%) contrast(${basemapContrast}%) saturate(${basemapSaturation}%)`;
    const labelPane = map.createPane('labelPane');
    labelPane.style.zIndex = '210';
    const topographicPane = map.createPane('topographicPane');
    topographicPane.style.zIndex = '220';
    topographicPane.style.mixBlendMode = 'multiply';
    const terrainPane = map.createPane('terrainPane');
    terrainPane.style.zIndex = '250';
    terrainPane.style.mixBlendMode = 'multiply';
    const demTerrainPane = map.createPane('demTerrainPane');
    demTerrainPane.style.zIndex = '270';
    const tileGroup = L.layerGroup().addTo(map);
    const overlayGroup = L.layerGroup().addTo(map);
    const gpsGroup = L.layerGroup().addTo(map);

    leafletMapRef.current = map;
    tileLayerGroupRef.current = tileGroup;
    gisOverlayGroupRef.current = overlayGroup;
    userLocationMarkerRef.current = gpsGroup;

    const updateScaleBar = () => {
      try {
        const size = map.getSize();
        if (size.x <= 0) return;
        const p1 = map.containerPointToLatLng([size.x / 2, size.y / 2]);
        const p2 = map.containerPointToLatLng([size.x / 2 + 100, size.y / 2]);
        const dist100Px = map.distance(p1, p2);
        if (dist100Px > 0) {
          const pxPerMeter = 100 / dist100Px;
          if (pxPerMeter * 100 >= 28 && pxPerMeter * 200 <= 260) {
            setScaleBarInfo({ stepPx: Math.round(pxPerMeter * 100), useKm: true });
          } else {
            setScaleBarInfo({
              stepPx: Math.max(28, Math.min(130, Math.round(pxPerMeter * 50))),
              useKm: false,
            });
          }
        }
      } catch {
        // Ignore transient map state before layout
      }
    };

    const handleZoomEnd = () => {
      try {
        setCurrentZoom(map.getZoom());
      } catch {
        // Ignore transient zoom read
      }
    };

    const persistCameraOnMoveOrZoom = () => {
      try {
        const c = map.getCenter();
        const z = map.getZoom();
        if (Number.isFinite(c.lat) && Number.isFinite(c.lng) && Number.isFinite(z)) {
          const payload = { lat: c.lat, lng: c.lng, zoom: z, time: Date.now() };
          localStorage.setItem('beeraha_last_map_view', JSON.stringify(payload));
          if (activeCaseIdRef.current) {
            localStorage.setItem(
              `beeraha_map_camera_${activeCaseIdRef.current}`,
              JSON.stringify(payload)
            );
          }
        }
      } catch {
        // ignore
      }
    };

    map.on('zoomend moveend resize', updateScaleBar);
    map.on('zoomend', handleZoomEnd);
    map.on('moveend zoomend', persistCameraOnMoveOrZoom);

    // Responsive container observer ensuring Leaflet center and coordinates never drift when UI panels flex
    let resizeObserver: ResizeObserver | null = null;
    if (mapContainerRef.current && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (leafletMapRef.current) {
          leafletMapRef.current.invalidateSize({ pan: false });
          updateScaleBar();
        }
      });
      resizeObserver.observe(mapContainerRef.current);
    }

    const resizeTimer = window.setTimeout(() => {
      map.invalidateSize();
      updateScaleBar();
      handleZoomEnd();
    }, 120);

    return () => {
      window.clearTimeout(resizeTimer);
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
      map.off('zoomend moveend resize', updateScaleBar);
      map.off('zoomend', handleZoomEnd);
      map.off('moveend zoomend', persistCameraOnMoveOrZoom);
      map.remove();
      leafletMapRef.current = null;
      tileLayerGroupRef.current = null;
      gisOverlayGroupRef.current = null;
      userLocationMarkerRef.current = null;
    };
  }, [getInitialCamera]);


  // Restore and synchronize locally imported raster PMTiles on the Leaflet map.
  useEffect(() => {
    const map = leafletMapRef.current;
    if (!map) return;
    let active = true;
    const pmtilesRasterDefinitions = pmtilesArchives.map((archive) => ({
      id: archive.id,
      name: archive.name,
      kind: 'pmtiles' as const,
      defaultVisible: true,
      defaultOpacity: 85,
    }));
    const pmtilesRasterState = createRasterLayerState(pmtilesRasterDefinitions, {
      order: pmtilesArchives.map((archive) => archive.id),
      preferences: Object.fromEntries(pmtilesArchives.map((archive) => [archive.id, {
        visible: pmtilesVisibility[archive.id] !== false,
        opacity: pmtilesOpacity[archive.id] ?? 85,
      }])),
    });
    const orderedPmtilesArchives = getOrderedRasterLayers(pmtilesRasterDefinitions, pmtilesRasterState);
    const desiredIds = new Set(orderedPmtilesArchives.map((archive) => archive.id));

    for (const [id, layer] of pmtilesLayersRef.current.entries()) {
      if (!desiredIds.has(id)) {
        if (map.hasLayer(layer)) map.removeLayer(layer);
        pmtilesLayersRef.current.delete(id);
      }
    }

    const syncLayers = async () => {
      for (const [archiveIndex, archiveInfo] of orderedPmtilesArchives.entries()) {
        const presentation = pmtilesRasterState.preferences[archiveInfo.id];
        const paneName = `pmtilesRasterPane-${archiveInfo.id}`;
        const pane = map.getPane(paneName) ?? map.createPane(paneName);
        pane.style.zIndex = String(269 - Math.min(archiveIndex, 18));
        let layer = pmtilesLayersRef.current.get(archiveInfo.id);
        if (!layer) {
          const archive = await openStoredPmtilesRasterArchive(archiveInfo.id);
          if (!active || !archive) continue;
          const raster = leafletRasterLayer(archive, {
            pane: paneName,
            minZoom: archiveInfo.minZoom,
            maxNativeZoom: archiveInfo.maxZoom,
            maxZoom: 22,
            bounds: L.latLngBounds(
              [archiveInfo.bounds[1], archiveInfo.bounds[0]],
              [archiveInfo.bounds[3], archiveInfo.bounds[2]],
            ),
            attribution: archiveInfo.attribution,
          }) as L.Layer;
          layer = raster;
          pmtilesLayersRef.current.set(archiveInfo.id, layer);
        }
        if (!active) return;
        const gridLayer = layer as L.GridLayer;
        gridLayer.setOpacity(presentation.opacity / 100);
        if (presentation.visible) {
          if (!map.hasLayer(layer)) map.addLayer(layer);
        } else if (map.hasLayer(layer)) {
          map.removeLayer(layer);
        }
      }
    };

    void syncLayers().catch((error) => {
      if (active) setPmtilesImportStatus(error instanceof Error ? error.message : 'PMTiles raster layer lama soo bandhigi karin.');
    });
    return () => { active = false; };
  }, [pmtilesArchives, pmtilesVisibility, pmtilesOpacity, activeCaseId]);

  // Display completed imagery packages as native Leaflet GridLayers.
  // DEM packages are consumed by terrainTileStorage instead of being drawn as raw RGB.
  useEffect(() => {
    const map = leafletMapRef.current;
    if (!map) return;
    const wantedLayerKeys = new Set<string>();

    const packageRasterDefinitions = offlineRegionPackages.map((item) => ({
      ...item,
      kind: 'offline-region' as const,
    }));
    const packageRasterState = createRasterLayerState(packageRasterDefinitions, {
      order: offlineRegionOrder,
      preferences: Object.fromEntries(offlineRegionPackages.map((item) => [
        item.id,
        {
          visible: offlineRegionVisibility[item.id] !== false,
          opacity: offlineRegionOpacity[item.id] ?? 100,
        },
      ])),
    });
    const orderedPackages = getOrderedRasterLayers(packageRasterDefinitions, packageRasterState);
    orderedPackages.forEach((packageInfo, packageOrder) => {
      const presentation = packageRasterState.preferences[packageInfo.id];
      packageInfo.sources.forEach((source, sourceIndex) => {
        if (source.id === 'dem-terrarium') return;
        const layerKey = `${packageInfo.id}/${source.id}`;
        wantedLayerKeys.add(layerKey);
        const paneName = `offline-region-${packageInfo.id}-${source.id}`;
        const pane = map.getPane(paneName) ?? map.createPane(paneName);
        pane.style.zIndex = String(280 + (orderedPackages.length - packageOrder) * 12 + Math.min(sourceIndex, 10));

        let layer = offlineRegionLayersRef.current.get(layerKey);
        if (!layer) {
          const gridLayer = L.gridLayer({
            pane: paneName,
            tileSize: 256,
            minZoom: packageInfo.minZoom,
            maxZoom: 22,
            bounds: L.latLngBounds(
              [packageInfo.bounds.south, packageInfo.bounds.west],
              [packageInfo.bounds.north, packageInfo.bounds.east],
            ),
            attribution: source.attribution,
          });
          const customLayer = gridLayer as L.GridLayer & {
            createTile: (
              coords: L.Coords,
              done: (error?: Error | null, tile?: HTMLElement) => void,
            ) => HTMLElement;
          };
          customLayer.createTile = (coords, done) => {
            const image = document.createElement('img');
            image.alt = '';
            image.setAttribute('role', 'presentation');
            image.decoding = 'async';
            const sourceZoom = Math.min(coords.z, packageInfo.maxZoom);
            const scale = 2 ** (coords.z - sourceZoom);
            const sourceTile = {
              z: sourceZoom,
              x: Math.floor(coords.x / scale),
              y: Math.floor(coords.y / scale),
            };
            void getOfflineRegionTile(packageInfo.id, source.id, sourceTile)
              .then((blob) => {
                if (!blob) {
                  done(null, image);
                  return;
                }
                const objectUrl = URL.createObjectURL(blob);
                image.onload = () => {
                  URL.revokeObjectURL(objectUrl);
                  if (coords.z <= packageInfo.maxZoom) {
                    done(null, image);
                    return;
                  }
                  const scale = 2 ** (coords.z - packageInfo.maxZoom);
                  const localX = coords.x - sourceTile.x * scale;
                  const localY = coords.y - sourceTile.y * scale;
                  const sourceWidth = image.naturalWidth / scale;
                  const sourceHeight = image.naturalHeight / scale;
                  const canvas = document.createElement('canvas');
                  canvas.width = 256;
                  canvas.height = 256;
                  const context = canvas.getContext('2d');
                  if (!context || sourceWidth <= 0 || sourceHeight <= 0) {
                    done(new Error('Offline tile-ka zoom sare looma goyn karin.'), image);
                    return;
                  }
                  context.drawImage(
                    image,
                    localX * sourceWidth,
                    localY * sourceHeight,
                    sourceWidth,
                    sourceHeight,
                    0,
                    0,
                    256,
                    256,
                  );
                  done(null, canvas);
                };
                image.onerror = () => {
                  URL.revokeObjectURL(objectUrl);
                  done(new Error('Offline tile sawir ahaan looma akhrin karin.'), image);
                };
                image.src = objectUrl;
              })
              .catch((error) => done(error instanceof Error ? error : new Error('Offline tile lama akhrin karin.'), image));
            return image;
          };
          layer = customLayer;
          offlineRegionLayersRef.current.set(layerKey, layer);
        }

        (layer as L.GridLayer).setOpacity(presentation.opacity / 100);

        if (presentation.visible) {
          if (!map.hasLayer(layer)) map.addLayer(layer);
        } else if (map.hasLayer(layer)) {
          map.removeLayer(layer);
        }
      });
    });

    for (const [layerKey, layer] of offlineRegionLayersRef.current.entries()) {
      if (!wantedLayerKeys.has(layerKey)) {
        if (map.hasLayer(layer)) map.removeLayer(layer);
        offlineRegionLayersRef.current.delete(layerKey);
      }
    }
  }, [offlineRegionPackages, offlineRegionVisibility, offlineRegionOpacity, offlineRegionOrder, activeCaseId]);

  // Render DEM-derived hillshade and contour overlays for the tile beneath the map centre.
  useEffect(() => {
    const map = leafletMapRef.current;
    if (!map) return;
    const overlays = L.layerGroup().addTo(map);
    let active = true;
    let scheduled: ReturnType<typeof setTimeout> | null = null;

    const loadGrid = (z: number, x: number, y: number): Promise<TerrainGrid> =>
      loadTerrariumGrid(z, x, y, demTileCacheRef.current);

    const render = async () => {
      const requestId = ++demRenderRequestRef.current;
      overlays.clearLayers();
      if (!demHillshadeVisible && !demContoursVisible && !demSlopeVisible && !demAspectVisible) return;

      const zoom = Math.min(15, Math.max(0, Math.floor(map.getZoom())));
      const worldTileCount = 2 ** zoom;
      const viewBounds = map.getBounds();
      const northWest = map.project(viewBounds.getNorthWest(), zoom);
      const southEast = map.project(viewBounds.getSouthEast(), zoom);
      const minTileX = Math.max(0, Math.floor(Math.min(northWest.x, southEast.x) / 256));
      const maxTileX = Math.min(worldTileCount - 1, Math.floor(Math.max(northWest.x, southEast.x) / 256));
      const minTileY = Math.max(0, Math.floor(Math.min(northWest.y, southEast.y) / 256));
      const maxTileY = Math.min(worldTileCount - 1, Math.floor(Math.max(northWest.y, southEast.y) / 256));
      const centrePoint = map.project(map.getCenter(), zoom);
      const centreTileX = Math.floor(centrePoint.x / 256);
      const centreTileY = Math.floor(centrePoint.y / 256);
      const visibleTiles: Array<{ x: number; y: number }> = [];

      for (let y = minTileY; y <= maxTileY; y += 1) {
        for (let x = minTileX; x <= maxTileX; x += 1) visibleTiles.push({ x, y });
      }
      // Bound work on small phones; prioritize tiles nearest the viewport centre.
      visibleTiles.sort((a, b) =>
        Math.hypot(a.x - centreTileX, a.y - centreTileY) - Math.hypot(b.x - centreTileX, b.y - centreTileY)
      );
      const tilesToRender = visibleTiles.slice(0, 12);

      await Promise.all(tilesToRender.map(async ({ x, y }) => {
        try {
          const centreGrid = await loadGrid(zoom, x, y);
          if (!active || requestId !== demRenderRequestRef.current) return;

          // Load the 8 adjacent tiles as a one-pixel halo. Shared requests are
          // deduplicated by the DEM loader, so adjacent visible tiles reuse them.
          const neighbourOffsets: Array<[number, number]> = [];
          for (let dy = -1; dy <= 1; dy += 1) {
            for (let dx = -1; dx <= 1; dx += 1) {
              if (dx === 0 && dy === 0) continue;
              const nx = x + dx;
              const ny = y + dy;
              if (nx >= 0 && ny >= 0 && nx < worldTileCount && ny < worldTileCount) {
                neighbourOffsets.push([dx, dy]);
              }
            }
          }
          const neighbourResults = await Promise.all(neighbourOffsets.map(async ([dx, dy]) => {
            try {
              const grid = await loadGrid(zoom, x + dx, y + dy);
              return [`${dx},${dy}`, grid] as const;
            } catch {
              return null;
            }
          }));
          if (!active || requestId !== demRenderRequestRef.current) return;
          const neighbourGrids = new Map<string, TerrainGrid>(
            neighbourResults.filter((entry): entry is readonly [string, TerrainGrid] => entry !== null)
          );
          const grid = addTerrainGridNeighbourHalo(centreGrid, neighbourGrids);
          const nw = map.unproject(L.point(x * 256, y * 256), zoom);
          const se = map.unproject(L.point((x + 1) * 256, (y + 1) * 256), zoom);
          const bounds = L.latLngBounds(nw, se);
          const tileCentre = map.unproject(L.point((x + 0.5) * 256, (y + 0.5) * 256), zoom);
          const metresPerPixel = 40075016.686 * Math.cos(tileCentre.lat * Math.PI / 180) / (256 * worldTileCount);
          const metrics = computeHornTerrainMetrics(grid, metresPerPixel, metresPerPixel);
          const outputSize = centreGrid.width;
          const sourceWidth = grid.width;

          if (demHillshadeVisible) {
            const shade = computeHillshadeGrid(metrics, 315, 45);
            const canvas = document.createElement('canvas');
            canvas.width = outputSize;
            canvas.height = outputSize;
            const context = canvas.getContext('2d');
            if (context) {
              const imageData = context.createImageData(outputSize, outputSize);
              for (let row = 0; row < outputSize; row += 1) {
                for (let column = 0; column < outputSize; column += 1) {
                  const sourceIndex = (row + 1) * sourceWidth + column + 1;
                  const targetIndex = row * outputSize + column;
                  const value = shade[sourceIndex];
                  imageData.data[targetIndex * 4] = value;
                  imageData.data[targetIndex * 4 + 1] = value;
                  imageData.data[targetIndex * 4 + 2] = value;
                  imageData.data[targetIndex * 4 + 3] = Number.isFinite(metrics.slopeDegrees[sourceIndex]) ? 150 : 0;
                }
              }
              context.putImageData(imageData, 0, 0);
              overlays.addLayer(L.imageOverlay(canvas.toDataURL('image/png'), bounds, { opacity: 0.8, interactive: false, pane: 'demTerrainPane' }));
            }
          }

          if (demSlopeVisible || demAspectVisible) {
            const canvas = document.createElement('canvas');
            canvas.width = outputSize;
            canvas.height = outputSize;
            const context = canvas.getContext('2d');
            if (context) {
              const imageData = context.createImageData(outputSize, outputSize);
              const hslToRgb = (h: number, saturation: number, lightness: number): [number, number, number] => {
                const c = (1 - Math.abs(2 * lightness - 1)) * saturation;
                const hp = h / 60;
                const x = c * (1 - Math.abs((hp % 2) - 1));
                const m = lightness - c / 2;
                const rgb = hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
                return [(rgb[0] + m) * 255, (rgb[1] + m) * 255, (rgb[2] + m) * 255];
              };
              for (let row = 0; row < outputSize; row += 1) {
                for (let column = 0; column < outputSize; column += 1) {
                  const sourceIndex = (row + 1) * sourceWidth + column + 1;
                  const targetOffset = (row * outputSize + column) * 4;
                  const slope = metrics.slopeDegrees[sourceIndex];
                  const aspect = metrics.aspectDegrees[sourceIndex];
                  if (demSlopeVisible && Number.isFinite(slope)) {
                    const t = Math.max(0, Math.min(1, slope / 60));
                    imageData.data[targetOffset] = Math.round(255 * Math.max(0, Math.min(1, (t - 0.45) * 2)));
                    imageData.data[targetOffset + 1] = Math.round(255 * Math.max(0, Math.min(1, 1 - Math.abs(t - 0.35) * 2)));
                    imageData.data[targetOffset + 2] = Math.round(255 * Math.max(0, 1 - t * 2.5));
                    imageData.data[targetOffset + 3] = 190;
                  } else if (demAspectVisible && Number.isFinite(aspect)) {
                    const [red, green, blue] = hslToRgb(aspect, 0.78, 0.52);
                    imageData.data[targetOffset] = red;
                    imageData.data[targetOffset + 1] = green;
                    imageData.data[targetOffset + 2] = blue;
                    imageData.data[targetOffset + 3] = 190;
                  } else {
                    imageData.data[targetOffset + 3] = 0;
                  }
                }
              }
              context.putImageData(imageData, 0, 0);
              overlays.addLayer(L.imageOverlay(canvas.toDataURL('image/png'), bounds, {
                opacity: 0.72,
                interactive: false,
                pane: 'demTerrainPane',
              }));
            }
          }

          if (demContoursVisible) {
            const segments = generateTerrainContourSegments(grid, demContourInterval, 0, 250, 2500);
            const paths = segments
              .filter((segment) => {
                const midpointX = (segment.start.x + segment.end.x) / 2;
                const midpointY = (segment.start.y + segment.end.y) / 2;
                return midpointX >= 1 && midpointX <= outputSize + 1
                  && midpointY >= 1 && midpointY <= outputSize + 1;
              })
              .map((segment) => [
                map.unproject(L.point(x * 256 + segment.start.x - 1, y * 256 + segment.start.y - 1), zoom),
                map.unproject(L.point(x * 256 + segment.end.x - 1, y * 256 + segment.end.y - 1), zoom),
              ] as L.LatLng[]);
            if (paths.length) {
              overlays.addLayer(L.polyline(paths, {
                color: '#f4d35e',
                weight: 1,
                opacity: 0.85,
                interactive: false,
                pane: 'demTerrainPane',
              }));
            }
          }
        } catch (error) {
          if (active && requestId === demRenderRequestRef.current) {
            console.warn(`DEM terrain tile ${zoom}/${x}/${y} unavailable:`, error);
          }
        }
      }));
    };

    const scheduleRender = () => {
      if (scheduled) clearTimeout(scheduled);
      scheduled = setTimeout(() => { void render(); }, 180);
    };
    if (demHillshadeVisible || demContoursVisible || demSlopeVisible || demAspectVisible) void render();
    map.on('moveend zoomend', scheduleRender);
    return () => {
      active = false;
      demRenderRequestRef.current += 1;
      if (scheduled) clearTimeout(scheduled);
      map.off('moveend zoomend', scheduleRender);
      map.removeLayer(overlays);
    };
  }, [demHillshadeVisible, demContoursVisible, demSlopeVisible, demAspectVisible, demContourInterval]);

  // Synchronize Basemap Tile Layers (Google Satellite | Esri Satellite | OpenStreetMap | Paper PDF | Offline Vector)
  // Optional DEM identify tool: fetch one Terrarium tile on demand and keep a small RAM cache.
  useEffect(() => {
    const map = leafletMapRef.current;
    if (!map || !demIdentifyEnabled) return;
    let active = true;

    const loadTerrainGrid = (z: number, x: number, y: number): Promise<TerrainGrid> =>
      loadTerrariumGrid(z, x, y, demTileCacheRef.current);

    const handleIdentify = async (event: L.LeafletMouseEvent) => {
      const requestId = ++demIdentifyRequestRef.current;
      const lat = event.latlng.lat;
      const lng = event.latlng.lng;
      setDemIdentifyResult({ status: 'loading', lat, lng });
      try {
        // AWS Terrarium tiles are currently used up to z15; higher map zooms reuse z15.
        const zoom = Math.min(15, Math.max(0, Math.floor(map.getZoom())));
        const tile = lonLatToTerrainTilePixel(lng, lat, zoom);
        const grid = await loadTerrainGrid(tile.z, tile.x, tile.y);
        if (!active || requestId !== demIdentifyRequestRef.current) return;
        const elevation = grid.elevations[tile.pixelY * grid.width + tile.pixelX];
        if (!Number.isFinite(elevation)) {
          setDemIdentifyResult({ status: 'nodata', lat, lng, message: 'Goobtan DEM-keedu waa NoData.' });
        } else {
          setDemIdentifyResult({ status: 'ready', lat, lng, elevation, zoom });
        }
      } catch (error) {
        if (!active || requestId !== demIdentifyRequestRef.current) return;
        setDemIdentifyResult({
          status: 'error',
          lat,
          lng,
          message: error instanceof Error ? error.message : 'DEM lama akhrin karin.',
        });
      }
    };

    map.on('click', handleIdentify);
    return () => {
      active = false;
      map.off('click', handleIdentify);
    };
  }, [demIdentifyEnabled]);

  useEffect(() => {
    const map = leafletMapRef.current;
    const tileGroup = tileLayerGroupRef.current;
    if (!map || !tileGroup) return;

    tileGroup.clearLayers();

    if (
      basemapMode === 'offline_vector' ||
      basemapMode === 'paper_pdf'
    ) {
      setIsLoadingTiles(false);
      return;
    }

    const handleTileError = (e: L.TileErrorEvent) => {
      if (e.tile) {
        e.tile.style.opacity = '0';
      }
      setIsLoadingTiles(false);
      if (!navigator.onLine) {
        setTileOfflineFallbackNotice(true);
      }
    };

    if (basemapMode === 'osm') {
      const osmLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        pane: 'basemapPane',
        maxNativeZoom: 19,
        maxZoom: 22,
        crossOrigin: true,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      });
      osmLayer.on('loading', () => setIsLoadingTiles(true));
      osmLayer.on('load', () => setIsLoadingTiles(false));
      osmLayer.on('tileerror', handleTileError);
      tileGroup.addLayer(osmLayer);
    } else if (basemapMode === 'topographic') {
      const topoLayer = L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
        pane: 'basemapPane',
        subdomains: ['a', 'b', 'c'],
        maxNativeZoom: 17,
        maxZoom: 20,
        crossOrigin: true,
        attribution: '&copy; <a href="https://opentopomap.org">OpenTopoMap</a> &mdash; map data &copy; OpenStreetMap contributors',
      });
      topoLayer.on('loading', () => setIsLoadingTiles(true));
      topoLayer.on('load', () => setIsLoadingTiles(false));
      topoLayer.on('tileerror', handleTileError);
      tileGroup.addLayer(topoLayer);
    } else if (basemapMode === 'google_satellite') {
      const googleSatUrl = showHybridLabels
        ? 'https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}'
        : 'https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}';
      const googleSatLayer = L.tileLayer(googleSatUrl, {
        pane: 'basemapPane',
        subdomains: ['0', '1', '2', '3'],
        maxNativeZoom: 20,
        maxZoom: 22,
        crossOrigin: true,
        attribution: '&copy; Google Maps',
      });
      googleSatLayer.on('loading', () => setIsLoadingTiles(true));
      googleSatLayer.on('load', () => setIsLoadingTiles(false));
      googleSatLayer.on('tileerror', handleTileError);
      tileGroup.addLayer(googleSatLayer);
    } else if (basemapMode === 'satellite') {
      const satLayer = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        {
          pane: 'basemapPane',
          maxNativeZoom: 19,
          maxZoom: 22,
          crossOrigin: true,
          attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics',
        }
      );
      satLayer.on('loading', () => setIsLoadingTiles(true));
      satLayer.on('load', () => setIsLoadingTiles(false));
      satLayer.on('tileerror', handleTileError);
      tileGroup.addLayer(satLayer);

      if (showHybridLabels) {
        const labelsLayer = L.tileLayer(
          'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
          {
            pane: 'labelPane',
            maxNativeZoom: 19,
            maxZoom: 22,
            opacity: 0.9,
            crossOrigin: true,
          }
        );
        labelsLayer.on('tileerror', handleTileError);
        tileGroup.addLayer(labelsLayer);
      }
    }

    // Optional topographic raster overlay can be combined with satellite or any other basemap.
    if (topographicOverlayEnabled && basemapMode !== 'topographic') {
      const topographicOverlay = L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
        pane: 'topographicPane',
        subdomains: ['a', 'b', 'c'],
        maxNativeZoom: 17,
        maxZoom: 20,
        opacity: topographicOverlayOpacity / 100,
        crossOrigin: true,
        attribution: '&copy; <a href="https://opentopomap.org">OpenTopoMap</a> &mdash; map data &copy; OpenStreetMap contributors',
      });
      topographicOverlay.on('tileerror', handleTileError);
      tileGroup.addLayer(topographicOverlay);
    }

    // Optional global hillshade overlay. It is kept in a dedicated pane so it
    // composites above the selected basemap and below editable GIS features.
    if (hillshadeEnabled) {
      const hillshadeLayer = L.tileLayer(
        'https://services.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}',
        {
          pane: 'terrainPane',
          maxNativeZoom: 13,
          maxZoom: 18,
          opacity: hillshadeOpacity / 100,
          crossOrigin: true,
          attribution: 'Hillshade &copy; Esri',
        }
      );
      hillshadeLayer.on('tileerror', handleTileError);
      tileGroup.addLayer(hillshadeLayer);
    }
  }, [basemapMode, showHybridLabels, topographicOverlayEnabled, topographicOverlayOpacity, hillshadeEnabled, hillshadeOpacity]);

  // Render GIS Vector Layers (Plots, Blocks, Wadis/Dooxyada, City Road Connection, Special Areas, Boundary)
  // Clipped cleanly to the official Farm Boundary display extent without mutating original GIS geometries.
  useEffect(() => {
    const map = leafletMapRef.current;
    const overlayGroup = gisOverlayGroupRef.current;
    if (!map || !overlayGroup) return;

    overlayGroup.clearLayers();
    const allBoundsLatLngs: [number, number][] = [];
    const isPaper = basemapMode === 'paper_pdf';

    if (isActiveCaseVisibleOnMap && (!currentHasMap || !subdivisionResult)) {
      // Render standalone partial layers (extra overlays, wadis, roads, special areas, sample blocks) when no boundary subdivision exists yet
      const toValidLatLngs = (coords: Point2D[]): [number, number][] =>
        coords
          .filter(
            ([lon, lat]) =>
              Number.isFinite(lat) &&
              Number.isFinite(lon) &&
              Math.abs(lat) <= 90 &&
              Math.abs(lon) <= 180
          )
          .map(([lon, lat]) => [lat, lon]);

      if (layersVisible.blocks && subdivisionState.sampleCandidates.length > 0) {
        subdivisionState.sampleCandidates.forEach((sc) => {
          const ll = toValidLatLngs(sc.ring);
          if (ll.length >= 3) {
            ll.forEach((p) => allBoundsLatLngs.push(p));
            L.polygon(ll, {
              color: '#D97706',
              weight: 2.2,
              dashArray: '6 4',
              fillColor: '#D97706',
              fillOpacity: 0.14,
            })
              .bindTooltip(makeSafeTooltipEl(sc.label), { className: 'gis-plot-tooltip' })
              .addTo(overlayGroup);
          }
        });
      }

      if (layersVisible.roads && (subdivisionState.wadiItems?.length || 0) > 0) {
        (subdivisionState.wadiItems || []).forEach((wi) => {
          const ll = toValidLatLngs(wi.coords);
          if (ll.length >= 2) {
            ll.forEach((p) => allBoundsLatLngs.push(p));
            if (wi.type === 'Polygon' && ll.length >= 3) {
              L.polygon(ll, {
                color: '#3CE7F7',
                weight: 2.2,
                fillColor: '#3CE7F7',
                fillOpacity: 0.2,
              })
                .bindTooltip(makeSafeTooltipEl(wi.name), { className: 'gis-plot-tooltip' })
                .addTo(overlayGroup);
            } else {
              L.polyline(ll, { color: '#3CE7F7', weight: 2.6 })
                .bindTooltip(makeSafeTooltipEl(wi.name), { className: 'gis-plot-tooltip' })
                .addTo(overlayGroup);
            }
          }
        });
      }

      if (layersVisible.cityRoad && (subdivisionState.roadItems?.length || 0) > 0) {
        (subdivisionState.roadItems || []).forEach((ri) => {
          const ll = toValidLatLngs(ri.coords);
          if (ll.length >= 2) {
            ll.forEach((p) => allBoundsLatLngs.push(p));
            L.polyline(ll, { color: '#F59E0B', weight: 3.2 })
              .bindTooltip(makeSafeTooltipEl(ri.name), { className: 'gis-plot-tooltip' })
              .addTo(overlayGroup);
          }
        });
      }

      if (layersVisible.specialAreas && (subdivisionState.specialAreaItems?.length || 0) > 0) {
        (subdivisionState.specialAreaItems || []).forEach((sa) => {
          const ll = toValidLatLngs(sa.coords);
          if (ll.length >= 3) {
            ll.forEach((p) => allBoundsLatLngs.push(p));
            L.polygon(ll, {
              color: '#7C3AED',
              weight: 2.2,
              fillColor: '#7C3AED',
              fillOpacity: 0.16,
            })
              .bindTooltip(makeSafeTooltipEl(sa.name), { className: 'gis-plot-tooltip' })
              .addTo(overlayGroup);
          }
        });
      }

      if (layersVisible.extraLayers && (subdivisionState.extraOverlayLayers?.length || 0) > 0) {
        (subdivisionState.extraOverlayLayers || []).forEach((exLayer) => {
          if (hiddenExtraLayerIds[exLayer.id]) return;
          exLayer.polygonsLonLat.forEach((polyItem) => {
            const ll = toValidLatLngs(polyItem.ring);
            if (ll.length >= 3) {
              ll.forEach((p) => allBoundsLatLngs.push(p));
              L.polygon(ll, {
                color: exLayer.colorHex,
                weight: 2,
                fillColor: exLayer.colorHex,
                fillOpacity: 0.18,
              })
                .bindTooltip(makeSafeTooltipEl(polyItem.label || exLayer.name), {
                  className: 'gis-plot-tooltip',
                })
                .addTo(overlayGroup);
            }
          });
          exLayer.linesLonLat.forEach((lineItem) => {
            const ll = toValidLatLngs(lineItem.coords);
            if (ll.length >= 2) {
              ll.forEach((p) => allBoundsLatLngs.push(p));
              L.polyline(ll, { color: exLayer.colorHex, weight: 2.6 })
                .bindTooltip(makeSafeTooltipEl(lineItem.label || exLayer.name), {
                  className: 'gis-plot-tooltip',
                })
                .addTo(overlayGroup);
            }
          });
          exLayer.pointsLonLat.forEach((ptItem) => {
            const [lon, lat] = ptItem.coord;
            if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
              allBoundsLatLngs.push([lat, lon]);
              L.circleMarker([lat, lon], {
                radius: 5.5,
                color: '#FFFFFF',
                weight: 1.8,
                fillColor: exLayer.colorHex,
                fillOpacity: 0.95,
              })
                .bindTooltip(makeSafeTooltipEl(ptItem.label || exLayer.name), {
                  className: 'gis-plot-tooltip',
                })
                .addTo(overlayGroup);
            }
          });
        });
      }
    }

    if (isActiveCaseVisibleOnMap && currentHasMap && subdivisionResult) {
    const placedBadgePts: L.Point[] = [];

    const canPlaceBadgeAt = (lat: number, lon: number, minDistPx: number): boolean => {
      try {
        const pt = map.latLngToContainerPoint([lat, lon]);
        for (let i = 0; i < placedBadgePts.length; i++) {
          if (pt.distanceTo(placedBadgePts[i]) < minDistPx) {
            return false;
          }
        }
        placedBadgePts.push(pt);
        return true;
      } catch {
        return true;
      }
    };

    const clipUtmPolyToRings = (
      ringUtm: Point2D[]
    ): { clippedUtm: Point2D[][]; clippedLatLngs: [number, number][][] } => {
      if (!ringUtm || ringUtm.length < 3) {
        return { clippedUtm: [], clippedLatLngs: [] };
      }
      if (!boundaryClipCtx) {
        const ll = toLatLngRing(ringUtm, subdivisionResult.inv);
        return ll.length >= 3
          ? { clippedUtm: [ringUtm], clippedLatLngs: [ll] }
          : { clippedUtm: [], clippedLatLngs: [] };
      }
      const clippedUtm = clipPolygonRingToBoundaryUtm(ringUtm, boundaryClipCtx);
      const clippedLatLngs = clippedUtm
        .map((r) => toLatLngRing(r, subdivisionResult.inv))
        .filter((ll) => ll.length >= 3);
      return { clippedUtm, clippedLatLngs };
    };

    const clipUtmLineToSegments = (lineUtm: Point2D[]): [number, number][][] => {
      if (!lineUtm || lineUtm.length < 2) return [];
      if (!boundaryClipCtx) {
        const ll = toLatLngRing(lineUtm, subdivisionResult.inv);
        return ll.length >= 2 ? [ll] : [];
      }
      return clipPolylineToBoundaryUtm(lineUtm, boundaryClipCtx)
        .map((seg) => toLatLngRing(seg, subdivisionResult.inv))
        .filter((ll) => ll.length >= 2);
    };

    const clipLonLatPolyToLatLngs = (lonLatRing: Point2D[]): [number, number][][] => {
      const validLonLat = lonLatRing.filter(
        (pt) =>
          Number.isFinite(pt[0]) &&
          Number.isFinite(pt[1]) &&
          Math.abs(pt[1]) <= 90 &&
          Math.abs(pt[0]) <= 180
      );
      if (validLonLat.length < 3) return [];
      if (!boundaryClipCtx) {
        return [validLonLat.map(([lon, lat]) => [lat, lon] as [number, number])];
      }
      if (!isLonLatWithinExpandedBoundaryBox(validLonLat, boundaryClipCtx)) {
        return [];
      }
      try {
        const utmRing = validLonLat.map((pt) => subdivisionResult.fwd(pt));
        return clipUtmPolyToRings(utmRing).clippedLatLngs;
      } catch {
        return [];
      }
    };

    const clipLonLatLineToLatLngs = (lonLatCoords: Point2D[]): [number, number][][] => {
      const validLonLat = lonLatCoords.filter(
        (pt) =>
          Number.isFinite(pt[0]) &&
          Number.isFinite(pt[1]) &&
          Math.abs(pt[1]) <= 90 &&
          Math.abs(pt[0]) <= 180
      );
      if (validLonLat.length < 2) return [];
      if (!boundaryClipCtx) {
        return [validLonLat.map(([lon, lat]) => [lat, lon] as [number, number])];
      }
      if (!isLonLatWithinExpandedBoundaryBox(validLonLat, boundaryClipCtx)) {
        return [];
      }
      try {
        const utmLine = validLonLat.map((pt) => subdivisionResult.fwd(pt));
        return clipUtmLineToSegments(utmLine);
      } catch {
        return [];
      }
    };

    const isLonLatPointVisible = (lon: number, lat: number): boolean => {
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return false;
      if (!boundaryClipCtx) return true;
      if (!isLonLatWithinExpandedBoundaryBox([[lon, lat]], boundaryClipCtx)) return false;
      try {
        const ptUtm = subdivisionResult.fwd([lon, lat]);
        return isPointInBoundaryContextUtm(ptUtm, boundaryClipCtx);
      } catch {
        return false;
      }
    };

    const isCadGroundMode = isPaper || basemapMode === 'offline_vector';
    const hasExplicitBoundaryLayerBase =
      !subdivisionState.prebuiltSubdivision ||
      Boolean(
        subdivisionState.prebuiltSubdivision.boundaryRingLonLat &&
          subdivisionState.prebuiltSubdivision.boundaryRingLonLat.length >= 3
      );

    // 0. BASE FARM GROUND FILL (clean cool gray inside boundary when in Paper/Offline CAD canvas — never obscures satellite imagery)
    if (hasExplicitBoundaryLayerBase && layersVisible.boundary && isCadGroundMode) {
      const groundRings =
        boundaryClipCtx && boundaryClipCtx.ringsLatLng.length > 0
          ? boundaryClipCtx.ringsLatLng
          : subdivisionResult.bring && subdivisionResult.bring.length >= 3
          ? [toLatLngRing(subdivisionResult.bring, subdivisionResult.inv)]
          : [];
      groundRings.forEach((bRingLl) => {
        if (bRingLl.length >= 3) {
          L.polygon(bRingLl, {
            stroke: false,
            fill: true,
            fillColor: '#E2E8F0',
            fillOpacity: isPaper ? 0.92 : 0.22,
            interactive: false,
          }).addTo(overlayGroup);
        }
      });
    }

    // 1–7. Render Active Project GIS Layers according to user-controlled `layerOrder`
    const renderPlotsLayer = () => {
      if (!layersVisible.plots) return;
      visiblePlots.forEach((item) => {
        const { clippedUtm, clippedLatLngs } = clipUtmPolyToRings(item.plot.rect);
        if (clippedLatLngs.length === 0) return;

        clippedLatLngs.forEach((ringLl) =>
          ringLl.forEach((pt) => allBoundsLatLngs.push(pt))
        );

        const isMultiSelectedPlot = selectedPlotIds.has(item.id);
        const isSelected = item.id === selectedPlotId || isMultiSelectedPlot;

        let fillColor = item.inheritanceFillColor;
        let strokeColor = isPaper ? '#111827' : '#F8FAFC';
        let strokeWeight = 0.9;
        let fillOpacity = isPaper ? 0.98 : basemapMode === 'offline_vector' ? 0.82 : 0.78;
        let showDiagonalHatch = false;

        if (cartoStyle === 'nashqad') {
          fillColor = item.isPartialQayb
            ? item.isValidHalf
              ? '#CCFBF1'
              : '#FECACA'
            : '#FFFFFF';
          strokeColor = item.isPartialQayb
            ? item.isValidHalf
              ? '#0F766E'
              : '#DC2626'
            : '#475569';
          strokeWeight = 0.9;
          fillOpacity = isPaper ? 0.96 : 0.86;
        } else if (cartoStyle === 'layout11' && item.cartoProfile) {
          fillColor = item.cartoProfile.layout11FillHex;
          strokeColor = '#111827';
          strokeWeight = 0.85;
          showDiagonalHatch = item.cartoProfile.layout11ShowHatch;
          if (!isPaper && fillColor === '#FFFFFF') {
            fillOpacity = (basemapMode === 'satellite' || basemapMode === 'google_satellite') ? 0.82 : 0.9;
          }
        } else if (cartoStyle === 'heerarka') {
          if (useDynamicQualityTiers) {
            const tm = TIER_METADATA[item.effectiveQualityTier];
            fillColor = tm.fillHex;
            strokeColor = isPaper ? '#0F172A' : '#0B1220';
            strokeWeight = 0.85;
            fillOpacity = isPaper ? 0.88 : 0.78;
          } else if (item.cartoProfile) {
            fillColor = item.cartoProfile.heerarkaFillHex;
            strokeColor = item.cartoProfile.heerarkaStrokeHex;
            strokeWeight = 0.75;
            fillOpacity = isPaper ? 0.96 : 0.82;
          }
        } else {
          // Inheritance Ownership view (`Milkiyadda`) — rich high-contrast fill so heir ownership is unmistakable on Dashboard
          fillOpacity = isPaper ? 0.88 : basemapMode === 'offline_vector' ? 0.82 : 0.76;
          strokeColor = isPaper ? '#0F172A' : '#F8FAFC';
          strokeWeight = item.isAssigned || item.isExcluded ? 1.15 : 0.8;
        }

        if (isMultiSelectedPlot) {
          fillColor = '#FACC15';
          fillOpacity = isPaper ? 0.92 : 0.86;
          strokeColor = isPaper ? '#B45309' : '#FEF08A';
          strokeWeight = 2.8;
        } else if (isSelected) {
          strokeColor = '#059669';
          strokeWeight = 2.8;
        }

        const polyGeom =
          clippedLatLngs.length === 1 ? clippedLatLngs[0] : clippedLatLngs;

        const poly = L.polygon(polyGeom, {
          color: strokeColor,
          weight: strokeWeight,
          opacity: 1,
          fillColor,
          fillOpacity: Math.max(0.08, Math.min(1, fillOpacity * plotOpacityScale)),
        });

        poly.bindTooltip(
          makeSafeTooltipEl(`${item.id} · ${item.areaSqM} m² · ${item.statusText}`),
          {
            direction: 'top',
            className: 'gis-plot-tooltip',
            sticky: true,
          }
        );

        poly.on('click', () => {
          const {
            activeMapTool: tool,
            targetManualTier: tier,
            subdivisionResult: subRes,
            onUpdateSubdivisionState: updateFn,
          } = interactionStateRef.current;

          if (tool === 'select_plot' && updateFn) {
            setHasUserEditedTiersInSession(true);
            setCartoStyle('heerarka');
            updateFn((prev) => applyManualTierByPlot(prev, item.id, tier));
            return;
          }
          if (tool === 'select_block' && updateFn) {
            setHasUserEditedTiersInSession(true);
            setCartoStyle('heerarka');
            updateFn((prev) => applyManualTierByBlock(prev, item.blockId, subRes, tier));
            return;
          }

          setSelectedPlotId(item.id);
          setIsPlotSheetOpen(true);
        });

        poly.addTo(overlayGroup);

        if (showDiagonalHatch) {
          L.polygon(polyGeom, {
            stroke: true,
            color: strokeColor,
            weight: strokeWeight,
            fill: true,
            fillColor: 'url(#leaflet-qgis-layout11-hatch)',
            fillOpacity: 1,
            interactive: false,
          }).addTo(overlayGroup);
        }

        // E5: Zoom Level-of-Detail — show Plot ID inside boundary only
        const minLabelZoom = cartoStyle === 'inheritance' ? 16.8 : 17.5;
        if (showPlotLabels && currentZoom >= minLabelZoom) {
          const labelUtm = boundaryClipCtx
            ? findSafeClippedLabelPointUtm(
                clippedUtm,
                item.plot.centerUtm,
                boundaryClipCtx
              )
            : item.plot.centerUtm;
          if (labelUtm) {
            const [pLon, pLat] = subdivisionResult.inv(labelUtm);
            const showOwnerInBadge =
              cartoStyle === 'inheritance' && (item.isAssigned || item.isExcluded) && currentZoom >= 17.2;
            const badgeSpacingPx = showOwnerInBadge ? 44 : 28;
            if (
              Number.isFinite(pLat) &&
              Number.isFinite(pLon) &&
              canPlaceBadgeAt(pLat, pLon, badgeSpacingPx)
            ) {
              const pTag = item.id.includes('-P')
                ? `P${item.id.split('-P')[1]}`
                : `P${String(item.plot.no || '').padStart(2, '0')}`;
              const rawOwner = item.isExcluded
                ? item.specialName || 'Reeban'
                : item.ownerDisplay;
              const ownerShort = showOwnerInBadge
                ? rawOwner.split(' ').slice(0, 2).join(' ').slice(0, 14)
                : undefined;
              const plotIcon = L.divIcon({
                className: 'gis-block-label-icon',
                html: makeSafePlotBadgeEl(pTag, isPaper, ownerShort),
                iconSize: [0, 0],
              });
              L.marker([pLat, pLon], { icon: plotIcon, interactive: false }).addTo(overlayGroup);
            }
          }
        }
      });

      ensureLeafletHatchPattern(map);

      // 1B-0. HTML UNCOUNTED / REMAINDER HALF-PLOTS (`Half Plot Kale` — coral pink inside boundary)
      if (
        !subdivisionResult.isPrebuiltGeometry &&
        !hiddenHeirKeys['__half_plots__'] &&
        subdivisionResult.htmlHalves &&
        subdivisionResult.htmlHalves.length > 0
      ) {
        subdivisionResult.htmlHalves.forEach((h) => {
          if (h.counted || h.status === 'outside') return;
          const { clippedLatLngs } = clipUtmPolyToRings(h.rect);
          if (clippedLatLngs.length === 0) return;
          const hPoly = L.polygon(
            clippedLatLngs.length === 1 ? clippedLatLngs[0] : clippedLatLngs,
            {
              color: '#DC2626',
              weight: 0.95,
              opacity: 0.95,
              fillColor: '#FECACA',
              fillOpacity: isPaper ? 0.92 : 0.78,
              interactive: false,
            }
          );
          hPoly.addTo(overlayGroup);
        });
      }

      // 1B. HTML COUNTED HALF-PLOTS (`HALF_FULL` — 18×12m / 9×24m = 216 m²)
      if (
        !subdivisionResult.isPrebuiltGeometry &&
        !hiddenHeirKeys['__half_plots__'] &&
        subdivisionResult.htmlHalvesCounted &&
        subdivisionResult.htmlHalvesCounted.length > 0
      ) {
        subdivisionResult.htmlHalvesCounted.forEach((h) => {
          const { clippedLatLngs } = clipUtmPolyToRings(h.rect);
          if (clippedLatLngs.length === 0) return;
          const isHalfSelected = selectedPlotIds.has(h.plotId);
          const hPoly = L.polygon(
            clippedLatLngs.length === 1 ? clippedLatLngs[0] : clippedLatLngs,
            {
              color: isHalfSelected ? (isPaper ? '#B45309' : '#FEF08A') : '#0F766E',
              weight: isHalfSelected ? 2.8 : 1.25,
              opacity: 1,
              fillColor: isHalfSelected ? '#FACC15' : '#CCFBF1',
              fillOpacity: isPaper ? 0.95 : 0.88,
            }
          );
          hPoly.bindTooltip(
            makeSafeTooltipEl(
              `${h.id} · Half Plot · ${h.hl}×${h.hw} m (${h.area.toFixed(1)} m²)${
                h.specialAreaName ? ` · Aag: ${h.specialAreaName}` : ''
              }`
            ),
            {
              direction: 'top',
              className: 'gis-plot-tooltip',
              sticky: true,
            }
          );
          hPoly.on('click', () => {
            const {
              activeMapTool: tool,
              targetManualTier: tier,
              subdivisionResult: subRes,
              onUpdateSubdivisionState: updateFn,
            } = interactionStateRef.current;

            if (tool === 'select_plot' && updateFn) {
              setHasUserEditedTiersInSession(true);
              setCartoStyle('heerarka');
              updateFn((prev) => applyManualTierByPlot(prev, h.plotId, tier));
              return;
            }
            if (tool === 'select_block' && updateFn) {
              const blkId = h.plotId.split('-P')[0];
              setHasUserEditedTiersInSession(true);
              setCartoStyle('heerarka');
              updateFn((prev) => applyManualTierByBlock(prev, blkId, subRes, tier));
              return;
            }
            setSelectedPlotId(h.plotId);
            setIsPlotSheetOpen(true);
          });
          hPoly.addTo(overlayGroup);
        });
      }
      ensureLeafletHatchPattern(map);
    };

    // 2. BLOCKS LAYER (also always render selected blocks with gold highlight)
    const renderBlocksLayer = () => {
      if (
        !layersVisible.blocks ||
        (cartoStyle === 'layout11' && layersVisible.plots && selectedBlockIds.size === 0)
      ) {
        return;
      }
      const validHalvesByBlk = new Map<string, number>();
      (subdivisionResult.htmlHalvesCounted || []).forEach((hp) => {
        if (hp.block) {
          validHalvesByBlk.set(hp.block, (validHalvesByBlk.get(hp.block) || 0) + 1);
        }
      });

      subdivisionResult.blocks.forEach((b: GeneratedBlock) => {
        if ((b.preservedProps as Record<string, unknown> | undefined)?.syntheticBlock) {
          return;
        }
        const isBlockSelected = selectedBlockIds.has(b.id);
        if (cartoStyle === 'layout11' && layersVisible.plots && !isBlockSelected) {
          return;
        }
        const { clippedUtm, clippedLatLngs } = clipUtmPolyToRings(b.rect);
        if (clippedLatLngs.length === 0) return;

        clippedLatLngs.forEach((ringLl) =>
          ringLl.forEach((pt) => allBoundsLatLngs.push(pt))
        );

        const isHeerarka = cartoStyle === 'heerarka';
        const isCadStyle = cartoStyle === 'nashqad';
        const blkTier = subdivisionState.blockTiers[b.id] || 'tier_1_prime';
        const blkFill = isBlockSelected
          ? '#FACC15'
          : isCadStyle
          ? 'transparent'
          : useDynamicQualityTiers
          ? TIER_METADATA[blkTier].fillHex
          : '#3B82F6';

        const blkStrokeColor = isBlockSelected
          ? isPaper
            ? '#B45309'
            : '#FACC15'
          : isCadStyle
          ? b.isSample
            ? '#D97706'
            : !b.complete
            ? '#B91C1C'
            : '#1D4ED8'
          : isHeerarka
          ? useDynamicQualityTiers
            ? '#0F172A'
            : HEERARKA_MAP_COLORS.blockStroke
          : '#38BDF8';

        const bPoly = L.polygon(
          clippedLatLngs.length === 1 ? clippedLatLngs[0] : clippedLatLngs,
          {
            color: blkStrokeColor,
            weight: isBlockSelected
              ? 3.4
              : isCadStyle
              ? b.isSample
                ? 2.3
                : 1.75
              : isHeerarka
              ? 1.55
              : 2.0,
            dashArray: isCadStyle && !b.complete && !b.isSample && !isBlockSelected ? '6 4' : undefined,
            opacity: 1,
            fillColor: blkFill,
            fillOpacity: isBlockSelected ? 0.3 : isCadStyle ? 0 : layersVisible.plots ? 0 : 0.45,
            interactive: !layersVisible.plots || activeMapTool === 'select_block',
          }
        );

        if (!layersVisible.plots || activeMapTool === 'select_block') {
          bPoly.on('click', () => {
            const {
              activeMapTool: tool,
              targetManualTier: tier,
              subdivisionResult: subRes,
              onUpdateSubdivisionState: updateFn,
            } = interactionStateRef.current;
            if (tool === 'select_block' && updateFn) {
              setHasUserEditedTiersInSession(true);
              setCartoStyle('heerarka');
              updateFn((prev) => applyManualTierByBlock(prev, b.id, subRes, tier));
            }
          });
        }
        bPoly.addTo(overlayGroup);

        // E5: Zoom Level-of-Detail + Collision Avoidance for Block Badges strictly inside boundary
        if (showBlockLabels && currentZoom >= 15) {
          const labelUtm = boundaryClipCtx
            ? findSafeClippedLabelPointUtm(clippedUtm, b.centerUtm, boundaryClipCtx)
            : b.centerUtm;
          if (labelUtm) {
            const [bLon, bLat] = subdivisionResult.inv(labelUtm);
            if (
              Number.isFinite(bLat) &&
              Number.isFinite(bLon) &&
              canPlaceBadgeAt(bLat, bLon, 38)
            ) {
              const m = /^((?:C|R)\d+)[-_]((?:R|C)\d+)$/i.exec(b.id.trim());
              const halfCnt = validHalvesByBlk.get(b.id) ?? b.validHalfPlotsInBlock ?? 0;
              const cadPartialLines = !b.complete
                ? [
                    b.id,
                    `${b.nf} ${b.nf === 1 ? 'plot' : 'plots'}${
                      halfCnt > 0 ? ` + ${halfCnt} half` : ''
                    }`,
                  ]
                : [b.id];
              const badgeEl = isCadStyle
                ? makeSafeBlockBadgeEl(
                    cadPartialLines,
                    b.complete ? 'cad_complete' : 'cad_partial'
                  )
                : isHeerarka
                ? m
                  ? makeSafeBlockBadgeEl([m[1].toUpperCase(), m[2].toUpperCase()], 'heerarka')
                  : makeSafeBlockBadgeEl([b.id], 'heerarka')
                : makeSafeBlockBadgeEl([b.id], 'dark');

              const blockLabel = L.divIcon({
                className: 'gis-block-label-icon',
                html: badgeEl,
                iconSize: [0, 0],
              });
              L.marker([bLat, bLon], { icon: blockLabel, interactive: false }).addTo(overlayGroup);
            }
          }
        }
      });

      // Uploaded Sample Block Reference Outline (`Block Tusaale`) clipped inside Farm Boundary
      if (
        activeSampleAlignment?.sampleRingLonLat &&
        activeSampleAlignment.sampleRingLonLat.length >= 3
      ) {
        const clippedSampleRings = clipLonLatPolyToLatLngs(
          activeSampleAlignment.sampleRingLonLat
        );
        if (clippedSampleRings.length > 0) {
          L.polygon(
            clippedSampleRings.length === 1 ? clippedSampleRings[0] : clippedSampleRings,
            {
              color: activeSampleAlignment.hasMismatch ? '#D97706' : '#D97706',
              weight: activeSampleAlignment.hasMismatch ? 2.6 : 2.1,
              opacity: 0.95,
              dashArray: '6 4',
              fillColor: '#D97706',
              fillOpacity: 0.06,
              interactive: false,
            }
          ).addTo(overlayGroup);
        }
      }
    };

    // 3. DOOXYADA & INTERNAL SUBDIVISION ROADS LAYER (Real GIS Road Polygons + Custom Special Roads)
    const renderRoadsLayer = () => {
      if (!layersVisible.roads) return;
      if (subdivisionResult.roads && subdivisionResult.roads.length > 0) {
        subdivisionResult.roads.forEach((rd) => {
          if (!rd.ringUtm || rd.ringUtm.length < 3) return;
          const { clippedLatLngs } = clipUtmPolyToRings(rd.ringUtm);
          if (clippedLatLngs.length === 0) return;
          const poly = L.polygon(
            clippedLatLngs.length === 1 ? clippedLatLngs[0] : clippedLatLngs,
            {
              color: rd.isSpecial ? '#F59E0B' : '#CBD5E1',
              weight: rd.isSpecial ? 1.35 : 0.7,
              opacity: rd.isSpecial ? 0.92 : 0.7,
              fillColor: rd.isSpecial ? '#FED7AA' : '#E2E8F0',
              fillOpacity: rd.isSpecial ? (isPaper ? 0.92 : 0.65) : isPaper ? 0.85 : 0.28,
              interactive: rd.isSpecial,
            }
          );
          if (rd.isSpecial) {
            const gapLabel =
              rd.direction === 'between_columns'
                ? `Kolonnada C${rd.firstIndex}–C${rd.secondIndex}`
                : `Safafka R${rd.firstIndex}–R${rd.secondIndex}`;
            poly.bindTooltip(
              makeSafeMultiLineTooltipEl([
                `${rd.name} (Waddo Gaar ah)`,
                `${gapLabel} · Ballac: ${rd.widthM} m · ${Math.round(rd.areaSqM).toLocaleString()} m²`,
              ]),
              { className: 'gis-plot-tooltip', sticky: true }
            );
          }
          poly.addTo(overlayGroup);
        });
      } else if (!subdivisionResult.isPrebuiltGeometry && cartoStyle === 'inheritance') {
        const { u, v, params } = subdivisionResult;
        const rV = params.rV || 0;
        const rU = params.rU || 0;
        subdivisionResult.blocks.forEach((b: GeneratedBlock) => {
          if (!b.rect || b.rect.length < 4) return;
          const [c0, c1, , c3] = b.rect;
          if (rV > 0) {
            const roadH: Point2D[] = [
              c3,
              [c3[0] + u[0] * params.L, c3[1] + u[1] * params.L],
              [
                c3[0] + u[0] * params.L + v[0] * rV,
                c3[1] + u[1] * params.L + v[1] * rV,
              ],
              [c3[0] + v[0] * rV, c3[1] + v[1] * rV],
            ];
            const { clippedLatLngs } = clipUtmPolyToRings(roadH);
            if (clippedLatLngs.length > 0) {
              L.polygon(clippedLatLngs.length === 1 ? clippedLatLngs[0] : clippedLatLngs, {
                color: '#F97316',
                weight: 1,
                opacity: 0.7,
                fillColor: '#F97316',
                fillOpacity: 0.24,
                interactive: false,
              }).addTo(overlayGroup);
            }
          }
          if (rU > 0) {
            const roadV: Point2D[] = [
              c1,
              [c1[0] + u[0] * rU, c1[1] + u[1] * rU],
              [
                c1[0] + u[0] * rU + v[0] * params.W,
                c1[1] + u[1] * rU + v[1] * params.W,
              ],
              [
                c0[0] + u[0] * params.L + v[0] * params.W,
                c0[1] + u[1] * params.L + v[1] * params.W,
              ],
            ];
            const { clippedLatLngs } = clipUtmPolyToRings(roadV);
            if (clippedLatLngs.length > 0) {
              L.polygon(clippedLatLngs.length === 1 ? clippedLatLngs[0] : clippedLatLngs, {
                color: '#F97316',
                weight: 1,
                opacity: 0.7,
                fillColor: '#F97316',
                fillOpacity: 0.24,
                interactive: false,
              }).addTo(overlayGroup);
            }
          }
        });
      }

      if (cartoReport && cartoReport.projectedWadiLinesUtm.length > 0) {
        cartoReport.projectedWadiLinesUtm.forEach((lineUtm) => {
          const clippedSegments = clipUtmLineToSegments(lineUtm);
          clippedSegments.forEach((lineLatLngs) => {
            L.polyline(lineLatLngs, {
              color:
                cartoStyle === 'heerarka'
                  ? HEERARKA_MAP_COLORS.dooxaLine
                  : '#3CE7F7',
              weight: cartoStyle === 'heerarka' ? 3 : 2.6,
              opacity: 1,
              interactive: false,
            }).addTo(overlayGroup);
          });
        });
      }
    };

    // 3B. CITY-CONNECTING ROAD & NEAREST LINK OVERLAY (`Waddada Magaalada`) — clipped strictly to Farm Boundary
    const renderCityRoadLayer = () => {
      if (!layersVisible.cityRoad) return;
      // Uploaded custom road GeoJSON
      if (subdivisionState.roadItems && subdivisionState.roadItems.length > 0) {
        subdivisionState.roadItems.forEach((ri) => {
          const clippedSegs = clipLonLatLineToLatLngs(ri.coords);
          clippedSegs.forEach((pts) => {
            L.polyline(pts, {
              color: '#F59E0B',
              weight: 3.5,
              opacity: 0.95,
            })
              .bindTooltip(makeSafeTooltipEl(`Waddada Magaalada: ${ri.name}`), {
                className: 'gis-plot-tooltip',
                sticky: true,
              })
              .addTo(overlayGroup);
          });
        });
      }

      // Detected OSM highway polyline from Automatic Generator
      const detectedLine = subdivisionState.autoTierSummary?.detectedRoadLineLonLat;
      if (detectedLine && detectedLine.length >= 2) {
        const clippedSegs = clipLonLatLineToLatLngs(detectedLine);
        clippedSegs.forEach((pts) => {
          L.polyline(pts, {
            color: '#F59E0B',
            weight: 3.4,
            opacity: 0.9,
          })
            .bindTooltip(
              makeSafeTooltipEl(
                subdivisionState.autoTierSummary?.roadSourceLabel || 'Waddada Magaalada'
              ),
              { className: 'gis-plot-tooltip', sticky: true }
            )
            .addTo(overlayGroup);
        });
      }

      // Shortest connection line from Farm to City Road
      const fPt = subdivisionState.autoTierSummary?.nearestFarmPointLonLat;
      const rPt = subdivisionState.autoTierSummary?.nearestRoadPointLonLat;
      const rDist = subdivisionState.autoTierSummary?.nearestRoadDistanceM;
      if (fPt && rPt && rDist !== null && rDist !== undefined) {
        const clippedLinkSegs = clipLonLatLineToLatLngs([fPt, rPt]);
        clippedLinkSegs.forEach((pts) => {
          L.polyline(pts, {
            color: '#10B981',
            weight: 2.2,
            dashArray: '6 5',
            opacity: 0.95,
          })
            .bindTooltip(
              makeSafeTooltipEl(`Masaafada ugu dhow waddada magaalada: ${rDist} m`),
              {
                className: 'gis-plot-tooltip',
                sticky: true,
              }
            )
            .addTo(overlayGroup);
        });
      }

      // User-pinned City Road Anchor
      if (subdivisionState.cityRoadAnchorLonLat) {
        const [aLon, aLat] = subdivisionState.cityRoadAnchorLonLat;
        if (isLonLatPointVisible(aLon, aLat)) {
          L.circleMarker([aLat, aLon], {
            radius: 7,
            color: '#FFFFFF',
            weight: 2,
            fillColor: '#F59E0B',
            fillOpacity: 1,
          })
            .bindTooltip(makeSafeTooltipEl('Barta Waddada Magaalada (La Calaamadeeyey)'), {
              className: 'gis-plot-tooltip',
            })
            .addTo(overlayGroup);
        }
      }
    };

    // 3C. SPECIAL AREAS LAYER (`Aag gaar ah`)
    const renderSpecialAreasLayer = () => {
      if (
        !layersVisible.specialAreas ||
        !subdivisionResult.specialAreas ||
        subdivisionResult.specialAreas.length === 0
      ) {
        return;
      }
      subdivisionResult.specialAreas.forEach((sa) => {
        const { clippedUtm, clippedLatLngs } = clipUtmPolyToRings(sa.ringUtm);
        if (clippedLatLngs.length === 0) return;

        clippedLatLngs.forEach((ringLl) =>
          ringLl.forEach((pt) => allBoundsLatLngs.push(pt))
        );

        const saPoly = L.polygon(
          clippedLatLngs.length === 1 ? clippedLatLngs[0] : clippedLatLngs,
          {
            color: '#7C3AED',
            weight: 2.4,
            opacity: 0.95,
            fillColor: '#7C3AED',
            fillOpacity: 0.16,
          }
        );
        saPoly.bindTooltip(
          makeSafeTooltipEl(
            `Aag: ${sa.name} · ${sa.nP} plots + ${sa.nH} half (${Math.round(sa.aP + sa.aH)} m²)`
          ),
          {
            direction: 'top',
            className: 'gis-plot-tooltip',
            sticky: true,
          }
        );
        saPoly.addTo(overlayGroup);

        const preferredUtm: Point2D = [
          sa.ringUtm.reduce((s, q) => s + q[0], 0) / sa.ringUtm.length,
          sa.ringUtm.reduce((s, q) => s + q[1], 0) / sa.ringUtm.length,
        ];
        const safeLabelUtm = boundaryClipCtx
          ? findSafeClippedLabelPointUtm(clippedUtm, preferredUtm, boundaryClipCtx)
          : preferredUtm;
        if (safeLabelUtm) {
          const [sLon, sLat] = subdivisionResult.inv(safeLabelUtm);
          if (Number.isFinite(sLat) && Number.isFinite(sLon)) {
            const saBadge = makeSafeBlockBadgeEl([`${sa.name} (${sa.nP}P + ${sa.nH}½)`], 'purple');
            const saLabel = L.divIcon({
              className: 'gis-block-label-icon',
              html: saBadge,
              iconSize: [0, 0],
            });
            L.marker([sLat, sLon], { icon: saLabel, interactive: false }).addTo(overlayGroup);
          }
        }
      });
    };

    // 3D. EXTRA IMPORTED GEOJSON OVERLAY LAYERS (clipped strictly to Farm Boundary)
    const renderExtraLayersLayer = () => {
      if (
        !layersVisible.extraLayers ||
        !subdivisionState.extraOverlayLayers ||
        subdivisionState.extraOverlayLayers.length === 0
      ) {
        return;
      }
      subdivisionState.extraOverlayLayers.forEach((exLayer) => {
        if (hiddenExtraLayerIds[exLayer.id]) return;
        const skipClip = Boolean(exLayer.skipBoundaryClip);

        exLayer.polygonsLonLat.forEach((polyItem) => {
          const ringsLatLng: [number, number][][] = skipClip
            ? [
                polyItem.ring
                  .filter(
                    (pt) =>
                      Number.isFinite(pt[0]) &&
                      Number.isFinite(pt[1]) &&
                      Math.abs(pt[1]) <= 90 &&
                      Math.abs(pt[0]) <= 180
                  )
                  .map(([lon, lat]) => [lat, lon] as [number, number]),
              ].filter((r) => r.length >= 3)
            : clipLonLatPolyToLatLngs(polyItem.ring);
          if (ringsLatLng.length === 0) return;
          ringsLatLng.forEach((ringLl) =>
            ringLl.forEach((ll) => allBoundsLatLngs.push(ll))
          );

          L.polygon(ringsLatLng.length === 1 ? ringsLatLng[0] : ringsLatLng, {
            color: exLayer.colorHex,
            weight: 2,
            opacity: 0.9,
            fillColor: exLayer.colorHex,
            fillOpacity: 0.18,
          })
            .bindTooltip(
              makeSafeTooltipEl(
                polyItem.label ? `${exLayer.name} · ${polyItem.label}` : exLayer.name
              ),
              {
                direction: 'top',
                className: 'gis-plot-tooltip',
                sticky: true,
              }
            )
            .addTo(overlayGroup);
        });

        exLayer.linesLonLat.forEach((lineItem) => {
          const lineSegs: [number, number][][] = skipClip
            ? [
                lineItem.coords
                  .filter(
                    (pt) =>
                      Number.isFinite(pt[0]) &&
                      Number.isFinite(pt[1]) &&
                      Math.abs(pt[1]) <= 90 &&
                      Math.abs(pt[0]) <= 180
                  )
                  .map(([lon, lat]) => [lat, lon] as [number, number]),
              ].filter((s) => s.length >= 2)
            : clipLonLatLineToLatLngs(lineItem.coords);
          lineSegs.forEach((latLngs) => {
            latLngs.forEach((ll) => allBoundsLatLngs.push(ll));
            L.polyline(latLngs, {
              color: exLayer.colorHex,
              weight: 2.6,
              opacity: 0.92,
            })
              .bindTooltip(
                makeSafeTooltipEl(
                  lineItem.label ? `${exLayer.name} · ${lineItem.label}` : exLayer.name
                ),
                {
                  className: 'gis-plot-tooltip',
                  sticky: true,
                }
              )
              .addTo(overlayGroup);
          });
        });

        exLayer.pointsLonLat.forEach((ptItem) => {
          const [lon, lat] = ptItem.coord;
          if (!skipClip && !isLonLatPointVisible(lon, lat)) return;
          if (
            !Number.isFinite(lat) ||
            !Number.isFinite(lon) ||
            Math.abs(lat) > 90 ||
            Math.abs(lon) > 180
          ) {
            return;
          }
          allBoundsLatLngs.push([lat, lon]);

          L.circleMarker([lat, lon], {
            radius: 5.5,
            color: '#FFFFFF',
            weight: 1.8,
            fillColor: exLayer.colorHex,
            fillOpacity: 0.95,
          })
            .bindTooltip(
              makeSafeTooltipEl(
                ptItem.label ? `${exLayer.name} · ${ptItem.label}` : exLayer.name
              ),
              {
                direction: 'top',
                className: 'gis-plot-tooltip',
              }
            )
            .addTo(overlayGroup);
        });
      });
    };

    // 4. FARM BOUNDARY LAYER (`01_xuduudka_beerta`) — renders Polygon & MultiPolygon boundaries cleanly
    const renderBoundaryLayer = () => {
      const hasExplicitBoundaryLayer =
      !subdivisionState.prebuiltSubdivision ||
      Boolean(
        subdivisionState.prebuiltSubdivision.boundaryRingLonLat &&
          subdivisionState.prebuiltSubdivision.boundaryRingLonLat.length >= 3
      );
    if (boundaryClipCtx && boundaryClipCtx.ringsLatLng.length > 0) {
      boundaryClipCtx.ringsLatLng.forEach((ringLl) =>
        ringLl.forEach((pt) => allBoundsLatLngs.push(pt))
      );

      if (hasExplicitBoundaryLayer && layersVisible.boundary) {
        boundaryClipCtx.ringsLatLng.forEach((boundaryLatLngs) => {
          if (boundaryLatLngs.length >= 3) {
            L.polygon(boundaryLatLngs, {
              color:
                cartoStyle === 'nashqad'
                  ? '#B91C1C'
                  : cartoStyle === 'layout11'
                  ? '#E31A1C'
                  : cartoStyle === 'heerarka'
                  ? HEERARKA_MAP_COLORS.boundaryLine
                  : '#F8FAFC',
              weight: cartoStyle === 'nashqad' ? 2.3 : 2.6,
              dashArray: cartoStyle === 'nashqad' ? '7 5' : undefined,
              opacity: 1,
              fill: false,
              interactive: false,
            }).addTo(overlayGroup);
          }
        });
      }
    } else if (subdivisionResult.bring && subdivisionResult.bring.length >= 3) {
      const boundaryLatLngs = toLatLngRing(subdivisionResult.bring, subdivisionResult.inv);
      boundaryLatLngs.forEach((pt) => allBoundsLatLngs.push(pt));

      if (hasExplicitBoundaryLayer && layersVisible.boundary && boundaryLatLngs.length >= 3) {
        L.polygon(boundaryLatLngs, {
          color:
            cartoStyle === 'nashqad'
              ? '#B91C1C'
              : cartoStyle === 'layout11'
              ? '#E31A1C'
              : cartoStyle === 'heerarka'
              ? HEERARKA_MAP_COLORS.boundaryLine
              : '#F8FAFC',
          weight: cartoStyle === 'nashqad' ? 2.3 : 2.6,
          dashArray: cartoStyle === 'nashqad' ? '7 5' : undefined,
          opacity: 1,
          fill: false,
          interactive: false,
        }).addTo(overlayGroup);
      }
    }
    };

    const layerRenderDispatch: Record<MapVectorLayerKey, () => void> = {
      plots: renderPlotsLayer,
      blocks: renderBlocksLayer,
      roads: renderRoadsLayer,
      cityRoad: renderCityRoadLayer,
      specialAreas: renderSpecialAreasLayer,
      extraLayers: renderExtraLayersLayer,
      boundary: renderBoundaryLayer,
    };
    layerOrder.forEach((key) => {
      layerRenderDispatch[key]?.();
    });
    }

    // 5. CO-VISIBLE SECONDARY PROJECTS SELECTED IN STORAGE (`Kayd`)
    if (coVisibleOverlays.length > 0) {
      const openCoVisiblePopup = (
        latLng: L.LatLng,
        ov: CoVisibleProjectOverlay,
        featureTitle: string,
        subText: string
      ) => {
        const box = document.createElement('div');
        box.className = 'text-xs space-y-1.5 min-w-[170px]';
        const badge = document.createElement('div');
        badge.className = 'text-[10px] font-extrabold uppercase tracking-wide';
        badge.style.color = ov.accentColor;
        badge.textContent = `${ov.caseName} (${ov.referenceNumber})`;
        const title = document.createElement('div');
        title.className = 'font-bold text-slate-900';
        title.textContent = featureTitle;
        const sub = document.createElement('div');
        sub.className = 'text-[11px] text-slate-600';
        sub.textContent = subText;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className =
          'w-full mt-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-bold cursor-pointer';
        btn.textContent = 'Fur si aad wax uga beddesho';
        btn.onclick = () => {
          map.closePopup();
          interactionStateRef.current.onSelectSavedCase?.(ov.caseRecord);
        };
        box.appendChild(badge);
        box.appendChild(title);
        box.appendChild(sub);
        box.appendChild(btn);
        L.popup().setLatLng(latLng).setContent(box).openOn(map);
      };

      coVisibleOverlays.forEach((ov) => {
        ov.boundsLatLngs.forEach((ll) => allBoundsLatLngs.push(ll));

        const isCadGround = isPaper || basemapMode === 'offline_vector';
        if (isCadGround && layersVisible.boundary && ov.boundaryRingsLatLng.length > 0) {
          ov.boundaryRingsLatLng.forEach((ringLl) => {
            if (ringLl.length >= 3) {
              L.polygon(ringLl, {
                stroke: false,
                fill: true,
                fillColor: '#E2E8F0',
                fillOpacity: isPaper ? 0.72 : 0.16,
                interactive: false,
              }).addTo(overlayGroup);
            }
          });
        }

        if (layersVisible.plots) {
          ov.plots.forEach((p) => {
            const geom = p.latLngPolygons.length === 1 ? p.latLngPolygons[0] : p.latLngPolygons;
            const fill = p.isValidHalf ? '#CCFBF1' : '#FFFFFF';
            const poly = L.polygon(geom, {
              color: isPaper ? '#1E293B' : '#475569',
              weight: 1.0,
              opacity: 0.9,
              fillColor: fill,
              fillOpacity: p.isValidHalf ? 0.75 : 0.95,
            });
            poly.bindTooltip(
              makeSafeTooltipEl(
                `${ov.caseName} · ${p.id}${p.areaSqM ? ` · ${p.areaSqM} m²` : ''}`
              ),
              { direction: 'top', className: 'gis-plot-tooltip', sticky: true }
            );
            poly.on('click', (ev) => {
              openCoVisiblePopup(
                ev.latlng,
                ov,
                `Plot ${p.id}`,
                p.areaSqM ? `Bedka: ${p.areaSqM.toLocaleString()} m²` : 'Nashqad wada muuqata'
              );
            });
            poly.addTo(overlayGroup);
          });

          if (showHalfPlots) {
            ov.remainderHalfPlots.forEach((h) => {
              const geom = h.latLngPolygons.length === 1 ? h.latLngPolygons[0] : h.latLngPolygons;
              L.polygon(geom, {
                color: '#DC2626',
                weight: 0.9,
                fillColor: '#FECACA',
                fillOpacity: 0.65,
                interactive: false,
              }).addTo(overlayGroup);
            });
            ov.countedHalfPlots.forEach((h) => {
              const geom = h.latLngPolygons.length === 1 ? h.latLngPolygons[0] : h.latLngPolygons;
              L.polygon(geom, {
                color: '#0F766E',
                weight: 1.15,
                fillColor: '#CCFBF1',
                fillOpacity: 0.8,
              })
                .bindTooltip(makeSafeTooltipEl(`${ov.caseName} · ${h.label}`), {
                  className: 'gis-plot-tooltip',
                  sticky: true,
                })
                .addTo(overlayGroup);
            });
          }
        }

        if (layersVisible.blocks) {
          ov.blocks.forEach((b) => {
            const geom = b.latLngPolygons.length === 1 ? b.latLngPolygons[0] : b.latLngPolygons;
            L.polygon(geom, {
              color: ov.accentColor,
              weight: 1.7,
              dashArray: b.isComplete === false ? '5 4' : undefined,
              opacity: 0.92,
              fill: !layersVisible.plots,
              fillColor: ov.accentColor,
              fillOpacity: layersVisible.plots ? 0 : 0.25,
              interactive: !layersVisible.plots,
            }).addTo(overlayGroup);
          });
          ov.sampleBlocks.forEach((sb) => {
            const geom = sb.latLngPolygons.length === 1 ? sb.latLngPolygons[0] : sb.latLngPolygons;
            L.polygon(geom, {
              color: ov.accentColor,
              weight: 2,
              dashArray: '6 4',
              fillColor: ov.accentColor,
              fillOpacity: 0.14,
            })
              .bindTooltip(makeSafeTooltipEl(`${ov.caseName} · ${sb.label}`), {
                className: 'gis-plot-tooltip',
              })
              .addTo(overlayGroup);
          });
        }

        if (layersVisible.roads) {
          ov.internalRoads.forEach((rd) => {
            const geom = rd.latLngPolygons.length === 1 ? rd.latLngPolygons[0] : rd.latLngPolygons;
            L.polygon(geom, {
              color: rd.isSpecial ? ov.accentColor : '#94A3B8',
              weight: rd.isSpecial ? 1.3 : 0.7,
              fillColor: rd.isSpecial ? '#FED7AA' : '#E2E8F0',
              fillOpacity: 0.28,
              interactive: false,
            }).addTo(overlayGroup);
          });
          ov.wadiPolygons.forEach((wp) => {
            const geom = wp.latLngPolygons.length === 1 ? wp.latLngPolygons[0] : wp.latLngPolygons;
            L.polygon(geom, {
              color: '#3CE7F7',
              weight: 2,
              fillColor: '#3CE7F7',
              fillOpacity: 0.2,
            })
              .bindTooltip(makeSafeTooltipEl(`${ov.caseName} · ${wp.label}`), {
                className: 'gis-plot-tooltip',
              })
              .addTo(overlayGroup);
          });
          ov.wadiLines.forEach((wl) => {
            wl.latLngLines.forEach((seg) => {
              L.polyline(seg, { color: '#3CE7F7', weight: 2.4, opacity: 0.9 }).addTo(overlayGroup);
            });
          });
        }

        if (layersVisible.cityRoad) {
          ov.cityRoadLines.forEach((cr) => {
            cr.latLngLines.forEach((seg) => {
              L.polyline(seg, { color: '#F59E0B', weight: 3, opacity: 0.85 })
                .bindTooltip(makeSafeTooltipEl(`${ov.caseName} · ${cr.label}`), {
                  className: 'gis-plot-tooltip',
                })
                .addTo(overlayGroup);
            });
          });
        }

        if (layersVisible.specialAreas) {
          ov.specialAreas.forEach((sa) => {
            const geom = sa.latLngPolygons.length === 1 ? sa.latLngPolygons[0] : sa.latLngPolygons;
            L.polygon(geom, {
              color: '#7C3AED',
              weight: 2,
              fillColor: '#7C3AED',
              fillOpacity: 0.16,
            })
              .bindTooltip(makeSafeTooltipEl(`${ov.caseName} · Aag: ${sa.label}`), {
                className: 'gis-plot-tooltip',
              })
              .addTo(overlayGroup);
          });
        }

        if (layersVisible.extraLayers) {
          ov.extraLayers.forEach((ex) => {
            ex.polygons.forEach((pItem) => {
              const geom =
                pItem.latLngPolygons.length === 1 ? pItem.latLngPolygons[0] : pItem.latLngPolygons;
              L.polygon(geom, {
                color: ex.colorHex,
                weight: 1.8,
                fillColor: ex.colorHex,
                fillOpacity: 0.18,
              })
                .bindTooltip(makeSafeTooltipEl(`${ov.caseName} · ${pItem.label}`), {
                  className: 'gis-plot-tooltip',
                })
                .addTo(overlayGroup);
            });
            ex.lines.forEach((lItem) => {
              lItem.latLngLines.forEach((seg) => {
                L.polyline(seg, { color: ex.colorHex, weight: 2.3 })
                  .bindTooltip(makeSafeTooltipEl(`${ov.caseName} · ${lItem.label}`), {
                    className: 'gis-plot-tooltip',
                  })
                  .addTo(overlayGroup);
              });
            });
            ex.points.forEach((ptItem) => {
              L.circleMarker(ptItem.latLng, {
                radius: 5,
                color: '#FFFFFF',
                weight: 1.6,
                fillColor: ex.colorHex,
                fillOpacity: 0.95,
              })
                .bindTooltip(makeSafeTooltipEl(`${ov.caseName} · ${ptItem.label}`), {
                  className: 'gis-plot-tooltip',
                })
                .addTo(overlayGroup);
            });
          });
        }

        if (layersVisible.boundary && ov.boundaryRingsLatLng.length > 0) {
          ov.boundaryRingsLatLng.forEach((ringLl) => {
            if (ringLl.length >= 3) {
              const bPoly = L.polygon(ringLl, {
                color: ov.accentColor,
                weight: 2.6,
                dashArray: '8 4',
                opacity: 0.95,
                fill: false,
              });
              bPoly.bindTooltip(
                makeSafeTooltipEl(`${ov.caseName} (${ov.referenceNumber})`),
                { className: 'gis-plot-tooltip', sticky: true }
              );
              bPoly.addTo(overlayGroup);
            }
          });
        }

        if (ov.centerLatLng) {
          const tagEl = document.createElement('div');
          tagEl.className =
            '-translate-x-1/2 -translate-y-1/2 px-2 py-0.5 rounded-lg bg-[#060d18]/90 text-[10px] font-extrabold text-[#f8fafc] whitespace-nowrap shadow-lg cursor-pointer';
          tagEl.style.border = `1.5px solid ${ov.accentColor}`;
          tagEl.textContent = ov.caseName;
          const badgeIcon = L.divIcon({
            className: 'gis-block-label-icon',
            html: tagEl,
            iconSize: [0, 0],
          });
          const badgeMarker = L.marker(ov.centerLatLng, { icon: badgeIcon });
          badgeMarker.on('click', (ev) => {
            openCoVisiblePopup(
              ev.latlng,
              ov,
              ov.caseName,
              `${ov.blocks.length} Blocks · ${ov.plots.length} Plots`
            );
          });
          badgeMarker.addTo(overlayGroup);
        }
      });
    }

    // Fit map bounds automatically across all visible projects
    const fitSignature = `${visibleCasesSig}::${activeCaseIdRef.current || ''}::${
      isActiveCaseVisibleOnMap ? subdivisionState.boundaryFileName : 'hidden'
    }::${isActiveCaseVisibleOnMap ? subdivisionState.prebuiltSubdivision?.sourceFileName || '' : ''}::${
      subdivisionState.selectedBoundaryIndex
    }::${subdivisionState.selectedSampleIndex}::${
      subdivisionState.specialAreaFileName || ''
    }::${isActiveCaseVisibleOnMap ? enrichedPlots.length : 0}::${
      isActiveCaseVisibleOnMap ? subdivisionState.extraOverlayLayers?.length || 0 : 0
    }::${coVisibleOverlays.length}`;

    if (allBoundsLatLngs.length >= 1) {
      if (hasRestoredSavedCameraRef.current && lastFittedSignatureRef.current === '') {
        // Preserves user's exact pan/zoom view when returning to the app without overriding it
        lastFittedSignatureRef.current = fitSignature;
      } else if (lastFittedSignatureRef.current !== fitSignature) {
        lastFittedSignatureRef.current = fitSignature;
        if (allBoundsLatLngs.length === 1) {
          map.flyTo(allBoundsLatLngs[0], 17, { duration: 0.4 });
        } else {
          const bounds = L.latLngBounds(allBoundsLatLngs);
          if (bounds.isValid()) {
            map.fitBounds(bounds, { padding: [36, 36], maxZoom: 18 });
          }
        }
      }
    }
  }, [
    currentHasMap,
    isActiveCaseVisibleOnMap,
    coVisibleOverlays,
    visibleCasesSig,
    subdivisionResult,
    boundaryClipCtx,
    subdivisionState.boundaryFileName,
    subdivisionState.prebuiltSubdivision?.sourceFileName,
    subdivisionState.selectedBoundaryIndex,
    subdivisionState.selectedSampleIndex,
    subdivisionState.specialAreaFileName,
    subdivisionState.blockTiers,
    subdivisionState.roadItems,
    subdivisionState.cityRoadAnchorLonLat,
    subdivisionState.autoTierSummary,
    subdivisionState.extraOverlayLayers,
    subdivisionState.wadiItems,
    subdivisionState.specialAreaItems,
    subdivisionState.sampleCandidates,
    layersVisible,
    hiddenExtraLayerIds,
    visiblePlots,
    enrichedPlots.length,
    selectedPlotId,
    selectedPlotIds,
    selectedBlockIds,
    basemapMode,
    cartoStyle,
    useDynamicQualityTiers,
    activeMapTool,
    cartoReport,
    hiddenHeirKeys,
    currentZoom,
    activeSampleAlignment,
    showBlockLabels,
    showPlotLabels,
    showHalfPlots,
    plotOpacityScale,
    layerOrder,
  ]);

  const clearGpsWatchers = useCallback(() => {
    stopNativePrecisionGpsWatch();
    if (
      gpsWatchIdRef.current !== null &&
      typeof navigator !== 'undefined' &&
      'geolocation' in navigator
    ) {
      navigator.geolocation.clearWatch(gpsWatchIdRef.current);
      gpsWatchIdRef.current = null;
    }
    if (gpsWatchTimerRef.current !== null) {
      window.clearTimeout(gpsWatchTimerRef.current);
      gpsWatchTimerRef.current = null;
    }
    if (gpsReverseAbortRef.current) {
      gpsReverseAbortRef.current.abort();
      gpsReverseAbortRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearGpsWatchers();
    };
  }, [clearGpsWatchers]);

  const computeLayerBoundsLatLngs = useCallback(
    (
      targetKey: string
    ): { pts: [number, number][]; labelSomali: string } => {
      const pushLonLatRing = (ringLonLat: Point2D[], out: [number, number][]) => {
        for (const [lon, lat] of ringLonLat) {
          if (
            Number.isFinite(lat) &&
            Number.isFinite(lon) &&
            Math.abs(lat) <= 90 &&
            Math.abs(lon) <= 180
          ) {
            out.push([lat, lon]);
          }
        }
      };

      if (targetKey.startsWith('extra:')) {
        const exId = targetKey.slice(6);
        const ex = (subdivisionState.extraOverlayLayers || []).find((l) => l.id === exId);
        const pts: [number, number][] = [];
        if (ex) {
          ex.polygonsLonLat.forEach((r) => pushLonLatRing(r.ring, pts));
          ex.linesLonLat.forEach((ln) => pushLonLatRing(ln.coords, pts));
          ex.pointsLonLat.forEach((ptItem) => pushLonLatRing([ptItem.coord], pts));
          return { pts, labelSomali: ex.name };
        }
      }

      if (!subdivisionResult || !currentHasMap) {
        return { pts: [], labelSomali: 'Lakabka Firfircoon' };
      }

      if (targetKey === 'selected_features') {
        const pts: [number, number][] = [];
        if (selectedPlotIds.size > 0) {
          enrichedPlots.forEach((p) => {
            if (selectedPlotIds.has(p.id)) {
              p.latLngRing.forEach((ll) => pts.push(ll));
            }
          });
        }
        if (selectedBlockIds.size > 0) {
          subdivisionResult.blocks.forEach((b) => {
            if (selectedBlockIds.has(b.id)) {
              toLatLngRing(b.rect, subdivisionResult.inv).forEach((ll) => pts.push(ll));
            }
          });
        }
        return { pts, labelSomali: `Xulashada (${totalSelectedFeaturesCount})` };
      }

      if (targetKey === 'boundary') {
        return {
          pts: toLatLngRing(subdivisionResult.bring, subdivisionResult.inv),
          labelSomali: 'Xuduudka Beerta',
        };
      }

      if (targetKey === 'plots') {
        const pts: [number, number][] = [];
        const sourcePlots = visiblePlots.length > 0 ? visiblePlots : enrichedPlots;
        sourcePlots.forEach((p) => p.latLngRing.forEach((ll) => pts.push(ll)));
        return { pts, labelSomali: `Plots (${sourcePlots.length})` };
      }

      if (targetKey === 'blocks') {
        const pts: [number, number][] = [];
        subdivisionResult.blocks.forEach((b) => {
          if (b.preservedProps && b.preservedProps.syntheticBlock === true) return;
          toLatLngRing(b.rect, subdivisionResult.inv).forEach((ll) => pts.push(ll));
        });
        return { pts, labelSomali: 'Blocks' };
      }

      if (targetKey === 'roads') {
        const pts: [number, number][] = [];
        (subdivisionState.roadItems || []).forEach((rd) =>
          pushLonLatRing(rd.coords, pts)
        );
        if (pts.length === 0) {
          subdivisionResult.blocks.forEach((b) => {
            toLatLngRing(b.rect, subdivisionResult.inv).forEach((ll) => pts.push(ll));
          });
        }
        return { pts, labelSomali: 'Dooxyada & Jidadka Gudaha' };
      }

      if (targetKey === 'cityRoad') {
        const pts: [number, number][] = [];
        if (subdivisionState.autoTierSummary?.detectedRoadLineLonLat) {
          pushLonLatRing(subdivisionState.autoTierSummary.detectedRoadLineLonLat, pts);
        }
        if (subdivisionState.autoTierSummary?.nearestRoadPointLonLat) {
          pushLonLatRing([subdivisionState.autoTierSummary.nearestRoadPointLonLat], pts);
        }
        if (subdivisionState.autoTierSummary?.nearestFarmPointLonLat) {
          pushLonLatRing([subdivisionState.autoTierSummary.nearestFarmPointLonLat], pts);
        }
        if (subdivisionState.cityRoadAnchorLonLat) {
          pushLonLatRing([subdivisionState.cityRoadAnchorLonLat], pts);
        }
        return { pts, labelSomali: 'Waddada Magaalada' };
      }

      if (targetKey === 'specialAreas') {
        const pts: [number, number][] = [];
        (subdivisionResult.specialAreas || []).forEach((sa) => {
          toLatLngRing(sa.ring, subdivisionResult.inv).forEach((ll) => pts.push(ll));
        });
        return { pts, labelSomali: 'Aagagga Gaarka ah' };
      }

      if (targetKey.startsWith('extra:')) {
        const exId = targetKey.slice(6);
        const ex = (subdivisionState.extraOverlayLayers || []).find((l) => l.id === exId);
        const pts: [number, number][] = [];
        if (ex) {
          ex.polygonsLonLat.forEach((r) => pushLonLatRing(r.ring, pts));
          ex.linesLonLat.forEach((ln) => pushLonLatRing(ln.coords, pts));
          ex.pointsLonLat.forEach((ptItem) => pushLonLatRing([ptItem.coord], pts));
          return { pts, labelSomali: ex.name };
        }
      }

      // Default: 'all_visible' -> exact extent of all currently active/checked layers across all visible designs
      const pts: [number, number][] = [];
      if (isActiveCaseVisibleOnMap) {
        if (layersVisible.plots && visiblePlots.length > 0) {
          visiblePlots.forEach((p) => p.latLngRing.forEach((ll) => pts.push(ll)));
        }
        if (layersVisible.blocks) {
          subdivisionResult.blocks.forEach((b) => {
            if (b.preservedProps && b.preservedProps.syntheticBlock === true) return;
            toLatLngRing(b.rect, subdivisionResult.inv).forEach((ll) => pts.push(ll));
          });
        }
        if (layersVisible.roads) {
          (subdivisionState.roadItems || []).forEach((rd) =>
            pushLonLatRing(rd.coords, pts)
          );
        }
        if (layersVisible.cityRoad) {
          if (subdivisionState.autoTierSummary?.detectedRoadLineLonLat) {
            pushLonLatRing(subdivisionState.autoTierSummary.detectedRoadLineLonLat, pts);
          }
          if (subdivisionState.cityRoadAnchorLonLat) {
            pushLonLatRing([subdivisionState.cityRoadAnchorLonLat], pts);
          }
        }
        if (layersVisible.specialAreas) {
          (subdivisionResult.specialAreas || []).forEach((sa) => {
            toLatLngRing(sa.ring, subdivisionResult.inv).forEach((ll) => pts.push(ll));
          });
        }
        if (layersVisible.extraLayers && subdivisionState.extraOverlayLayers) {
          subdivisionState.extraOverlayLayers.forEach((ex) => {
            if (hiddenExtraLayerIds[ex.id]) return;
            ex.polygonsLonLat.forEach((r) => pushLonLatRing(r.ring, pts));
            ex.linesLonLat.forEach((ln) => pushLonLatRing(ln.coords, pts));
            ex.pointsLonLat.forEach((ptItem) => pushLonLatRing([ptItem.coord], pts));
          });
        }
        if (layersVisible.boundary || pts.length === 0) {
          toLatLngRing(subdivisionResult.bring, subdivisionResult.inv).forEach((ll) =>
            pts.push(ll)
          );
        }
      }
      coVisibleOverlays.forEach((ov) => {
        ov.boundsLatLngs.forEach((ll) => pts.push(ll));
      });

      return { pts, labelSomali: 'Lakabyada Firfircoon' };
    },
    [
      coVisibleOverlays,
      currentHasMap,
      enrichedPlots,
      hiddenExtraLayerIds,
      isActiveCaseVisibleOnMap,
      layersVisible,
      selectedBlockIds,
      selectedPlotIds,
      subdivisionResult,
      subdivisionState.autoTierSummary,
      subdivisionState.cityRoadAnchorLonLat,
      subdivisionState.extraOverlayLayers,
      subdivisionState.roadItems,
      selectedPlotIds.size,
      selectedBlockIds.size,
      visiblePlots,
    ]
  );

  const zoomToTargetLayerKey = useCallback(
    (targetKey: string) => {
      const map = leafletMapRef.current;
      if (!map) return;

      // Ensure targeted layer is visible when explicitly zooming to it
      if (targetKey === 'boundary' && !layersVisible.boundary) {
        setLayersVisible((p) => ({ ...p, boundary: true }));
      } else if (targetKey === 'plots' && !layersVisible.plots) {
        setLayersVisible((p) => ({ ...p, plots: true }));
      } else if (targetKey === 'blocks' && !layersVisible.blocks) {
        setLayersVisible((p) => ({ ...p, blocks: true }));
      } else if (targetKey === 'roads' && !layersVisible.roads) {
        setLayersVisible((p) => ({ ...p, roads: true }));
      } else if (targetKey === 'cityRoad' && !layersVisible.cityRoad) {
        setLayersVisible((p) => ({ ...p, cityRoad: true }));
      } else if (targetKey === 'specialAreas' && !layersVisible.specialAreas) {
        setLayersVisible((p) => ({ ...p, specialAreas: true }));
      } else if (targetKey.startsWith('extra:')) {
        const exId = targetKey.slice(6);
        if (!layersVisible.extraLayers) {
          setLayersVisible((p) => ({ ...p, extraLayers: true }));
        }
        if (hiddenExtraLayerIds[exId]) {
          setHiddenExtraLayerIds((p) => ({ ...p, [exId]: false }));
        }
      }

      if (!currentHasMap || !subdivisionResult || !isActiveCaseVisibleOnMap) {
        const standalonePts: [number, number][] = [];
        const addLonLatPts = (coords: Point2D[]) => {
          coords.forEach(([lon, lat]) => {
            if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
              standalonePts.push([lat, lon]);
            }
          });
        };
        if (isActiveCaseVisibleOnMap) {
          if (targetKey.startsWith('extra:')) {
            const ex = (subdivisionState.extraOverlayLayers || []).find(
              (l) => l.id === targetKey.slice(6)
            );
            if (ex) {
              ex.polygonsLonLat.forEach((p) => addLonLatPts(p.ring));
              ex.linesLonLat.forEach((l) => addLonLatPts(l.coords));
              ex.pointsLonLat.forEach((pt) => addLonLatPts([pt.coord]));
            }
          } else if (targetKey === 'roads') {
            (subdivisionState.wadiItems || []).forEach((w) => addLonLatPts(w.coords));
          } else if (targetKey === 'cityRoad') {
            (subdivisionState.roadItems || []).forEach((r) => addLonLatPts(r.coords));
          } else if (targetKey === 'specialAreas') {
            (subdivisionState.specialAreaItems || []).forEach((s) => addLonLatPts(s.coords));
          } else if (targetKey === 'blocks') {
            subdivisionState.sampleCandidates.forEach((s) => addLonLatPts(s.ring));
          }
        }
        coVisibleOverlays.forEach((ov) => {
          ov.boundsLatLngs.forEach((ll) => standalonePts.push(ll));
        });
        if (standalonePts.length === 1) {
          map.flyTo(standalonePts[0], 18, { duration: 0.55 });
        } else if (standalonePts.length >= 2) {
          const b = L.latLngBounds(standalonePts);
          if (b.isValid()) {
            map.flyToBounds(b, { padding: [36, 36], maxZoom: 19, duration: 0.55 });
          }
        } else if (userGpsInfo) {
          map.flyTo([userGpsInfo.lat, userGpsInfo.lng], 18, { duration: 0.6 });
        }
        return;
      }

      let { pts } = computeLayerBoundsLatLngs(targetKey);
      if (pts.length === 0) {
        pts = computeLayerBoundsLatLngs('all_visible').pts;
      }
      if (pts.length === 1) {
        map.flyTo(pts[0], 18, { duration: 0.55 });
        return;
      }
      if (pts.length >= 2) {
        const bounds = L.latLngBounds(pts);
        if (bounds.isValid()) {
          map.flyToBounds(bounds, { padding: [36, 36], maxZoom: 19, duration: 0.55 });
        }
      }
    },
    [
      computeLayerBoundsLatLngs,
      currentHasMap,
      hiddenExtraLayerIds,
      layersVisible,
      subdivisionResult,
      userGpsInfo,
    ]
  );

  const handleZoomToActiveLayer = useCallback(() => {
    const effectiveKey =
      activeZoomLayer === 'selected_features' &&
      selectedPlotIds.size + selectedBlockIds.size === 0
        ? 'all_visible'
        : activeZoomLayer;
    zoomToTargetLayerKey(effectiveKey);
  }, [activeZoomLayer, selectedBlockIds.size, selectedPlotIds.size, zoomToTargetLayerKey]);

  const activeLayerDisplayLabel = useMemo(() => {
    if (!currentHasMap || !subdivisionResult) return 'Lakabka Firfircoon';
    return computeLayerBoundsLatLngs(activeZoomLayer).labelSomali;
  }, [activeZoomLayer, computeLayerBoundsLatLngs, currentHasMap, subdivisionResult]);

  const locatablePlotsForGps: LocatableFarmPlot[] = useMemo(() => {
    return enrichedPlots.map((p) => ({
      id: p.id,
      blockId: p.blockDisplayName,
      ownerDisplay: p.isExcluded ? p.specialName || 'Danguud / Reeban' : p.ownerDisplay,
      isExcluded: p.isExcluded,
      latLngRing: p.latLngRing,
      centerLatLng: p.centerLatLng,
    }));
  }, [enrichedPlots]);

  const farmBoundaryLatLngRing: [number, number][] = useMemo(() => {
    if (!currentHasMap || !subdivisionResult) return [];
    return toLatLngRing(subdivisionResult.bring, subdivisionResult.inv);
  }, [currentHasMap, subdivisionResult]);

  const locatableRef = useRef({
    plots: locatablePlotsForGps,
    boundary: farmBoundaryLatLngRing,
  });
  locatableRef.current = {
    plots: locatablePlotsForGps,
    boundary: farmBoundaryLatLngRing,
  };

  const renderPrecisionGpsLayer = useCallback(
    (
      fused: {
        lat: number;
        lng: number;
        accuracyM: number;
        confidencePct: number;
        headingDeg: number | null;
      },
      placeText: string,
      farmRelText: string,
      shouldOpenTooltip: boolean
    ) => {
      const gpsGroup = userLocationMarkerRef.current;
      if (!gpsGroup) return;
      gpsGroup.clearLayers();

      // 1. Metric GNSS Accuracy Ring
      L.circle([fused.lat, fused.lng], {
        radius: Math.max(3, fused.accuracyM),
        color: '#38BDF8',
        weight: 1.8,
        opacity: 0.85,
        fillColor: '#38BDF8',
        fillOpacity: 0.14,
        interactive: false,
      }).addTo(gpsGroup);

      // 2. Soft Pulsing Halo
      L.circleMarker([fused.lat, fused.lng], {
        radius: 13,
        color: '#0EA5E9',
        weight: 1.5,
        fillColor: '#0EA5E9',
        fillOpacity: 0.25,
        interactive: false,
      }).addTo(gpsGroup);

      // 3. Heading Direction Vector Arrow when moving or bearing available
      if (fused.headingDeg !== null && Number.isFinite(fused.headingDeg)) {
        const rad = (fused.headingDeg * Math.PI) / 180;
        const cosLat = Math.max(0.15, Math.cos((fused.lat * Math.PI) / 180));
        const arrowM = Math.max(8, Math.min(22, fused.accuracyM * 1.4));
        const tipLat = fused.lat + (Math.cos(rad) * arrowM) / 6378137 * (180 / Math.PI);
        const tipLng = fused.lng + (Math.sin(rad) * arrowM) / (6378137 * cosLat) * (180 / Math.PI);
        L.polyline(
          [
            [fused.lat, fused.lng],
            [tipLat, tipLng],
          ],
          {
            color: '#0284C7',
            weight: 3,
            opacity: 0.95,
            interactive: false,
          }
        ).addTo(gpsGroup);
      }

      // 4. Center Exact Pinpoint
      const tooltipLines = [
        `${placeText} · ${fused.confidencePct}% Hubaal (±${fused.accuracyM} m)`,
        `Lat ${fused.lat.toFixed(6)}°, Lng ${fused.lng.toFixed(6)}°`,
      ];
      if (farmRelText) {
        tooltipLines.push(farmRelText);
      }

      const centerDot = L.circleMarker([fused.lat, fused.lng], {
        radius: 7.5,
        color: '#FFFFFF',
        weight: 2.8,
        fillColor: fused.confidencePct >= 90 ? '#10B981' : '#0284C7',
        fillOpacity: 1,
      })
        .bindTooltip(makeSafeMultiLineTooltipEl(tooltipLines), {
          direction: 'top',
          offset: [0, -8],
          className: 'gis-plot-tooltip',
        })
        .addTo(gpsGroup);

      if (shouldOpenTooltip) {
        centerDot.openTooltip();
      }
    },
    []
  );

  const updateDatumOffsetAndRefreshGps = useCallback(
    (nextOffset: GpsDatumOffsetMeters) => {
      gpsDatumOffsetRef.current = nextOffset;
      setGpsDatumOffset(nextOffset);
      try {
        localStorage.setItem('beerta_gps_datum_offset_v1', JSON.stringify(nextOffset));
      } catch {
        // Ignore storage error
      }
      const curFused = fusedGpsRef.current;
      if (curFused) {
        const shifted = applyDatumOffsetToLatLng(curFused.rawLat, curFused.rawLng, nextOffset);
        const updatedFused: FusedGpsState = {
          ...curFused,
          lat: shifted.lat,
          lng: shifted.lng,
        };
        fusedGpsRef.current = updatedFused;
        const farmLocate = locatePointOnFarm(
          shifted.lat,
          shifted.lng,
          locatableRef.current.plots,
          locatableRef.current.boundary
        );
        const farmRel = farmLocate.summarySomali;
        setUserGpsInfo((prev) =>
          prev
            ? {
                ...prev,
                lat: shifted.lat,
                lng: shifted.lng,
                farmRelationLabel: farmRel,
                farmLocate,
              }
            : prev
        );
        renderPrecisionGpsLayer(
          updatedFused,
          gpsLastPlaceLabelRef.current,
          farmRel,
          false
        );
      }
    },
    [renderPrecisionGpsLayer]
  );

  const handleClearUserGps = useCallback(() => {
    clearGpsWatchers();
    gpsHistoryRef.current = [];
    fusedGpsRef.current = null;
    gpsHasFlownInitialRef.current = false;
    gpsReverseGeoDoneRef.current = false;
    setIsLocatingGps(false);
    setShowGpsCalibrationPanel(false);
    setUserGpsInfo(null);
    userLocationMarkerRef.current?.clearLayers();
  }, [clearGpsWatchers]);

  const handleLocateMeGps = () => {
    const map = leafletMapRef.current;
    const gpsGroup = userLocationMarkerRef.current;
    if (!map || !gpsGroup) return;

    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      onNotify('GPS Lama Helin', 'Qalabkaagu ama browser-kaagu ma taageerayo GPS location.');
      return;
    }

    // If precision GPS is already locked, tapping the button recenters right onto user location cleanly
    if (userGpsInfo && gpsWatchIdRef.current !== null) {
      map.flyTo([userGpsInfo.lat, userGpsInfo.lng], Math.max(currentZoom, 18), { duration: 0.65 });
      return;
    }

    clearGpsWatchers();
    gpsHistoryRef.current = [];
    fusedGpsRef.current = null;
    gpsHasFlownInitialRef.current = false;
    gpsReverseGeoDoneRef.current = false;
    gpsLastPlaceLabelRef.current = 'Goobtaada Saxda ah (GPS)';
    setIsLocatingGps(true);

    // Switch out of blank white Paper PDF mode so real streets/satellite imagery of user's exact location appear
    if (basemapMode === 'paper_pdf') {
      setBasemapMode(isOnline ? 'google_satellite' : 'offline_vector');
      setShowHybridLabels(true);
    }

    const reverseGeocodeExactPlace = async (
      lat: number,
      lng: number,
      accuracyM: number,
      confidencePct: number,
      farmRelText: string
    ) => {
      if (!isOnline || gpsReverseGeoDoneRef.current) return;
      gpsReverseGeoDoneRef.current = true;
      const controller = new AbortController();
      gpsReverseAbortRef.current = controller;
      const timer = window.setTimeout(() => controller.abort(), 6500);
      try {
        const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
          lat.toFixed(6)
        )}&lon=${encodeURIComponent(lng.toFixed(6))}&zoom=18&accept-language=so,en`;
        const resp = await fetch(url, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        if (!resp.ok) return;
        const data = (await resp.json()) as {
          name?: string;
          display_name?: string;
          address?: Record<string, string | undefined>;
        };
        const addr = data?.address || {};
        const primaryParts = [
          data?.name ||
            addr.road ||
            addr.pedestrian ||
            addr.Residential ||
            addr.Path ||
            '',
          addr.neighbourhood ||
            addr.suburb ||
            addr.quarter ||
            addr.city_district ||
            addr.hamlet ||
            '',
          addr.city ||
            addr.town ||
            addr.village ||
            addr.municipality ||
            addr.county ||
            addr.state ||
            '',
        ]
          .map((s) => (s || '').trim())
          .filter(Boolean);

        const deduped: string[] = [];
        for (const p of primaryParts) {
          if (!deduped.some((existing) => existing.toLowerCase() === p.toLowerCase())) {
            deduped.push(p);
          }
        }

        const resolvedLabel =
          deduped.length > 0
            ? deduped.join(', ')
            : data?.display_name
            ? data.display_name.split(',').slice(0, 3).join(',').trim()
            : '';

        if (resolvedLabel) {
          gpsLastPlaceLabelRef.current = resolvedLabel;
          setUserGpsInfo((prev) =>
            prev ? { ...prev, placeLabel: resolvedLabel } : prev
          );
          renderPrecisionGpsLayer(
            {
              lat,
              lng,
              accuracyM,
              confidencePct,
              headingDeg: fusedGpsRef.current?.headingDeg ?? null,
            },
            resolvedLabel,
            farmRelText,
            false
          );
        }
      } catch {
        // Ignore network/abort errors; GNSS coordinates & farm containment remain live
      } finally {
        window.clearTimeout(timer);
      }
    };

    const ingestRawGpsSample = (sample: GpsFixSample) => {
      const { nextHistory, fused } = fuseGpsSample(
        gpsHistoryRef.current,
        sample,
        fusedGpsRef.current,
        gpsDatumOffsetRef.current
      );
      if (fused.isRejectedOutlier) {
        return;
      }

      gpsHistoryRef.current = nextHistory;
      fusedGpsRef.current = fused;

      const farmLocate = locatePointOnFarm(
        fused.lat,
        fused.lng,
        locatableRef.current.plots,
        locatableRef.current.boundary
      );
      const farmRel = farmLocate.summarySomali;

      setIsLocatingGps(false);
      setUserGpsInfo({
        lat: fused.lat,
        lng: fused.lng,
        rawLat: fused.rawLat,
        rawLng: fused.rawLng,
        accuracyM: fused.accuracyM,
        confidencePct: fused.confidencePct,
        qualityLabelSomali: fused.qualityLabelSomali,
        sampleCountUsed: fused.sampleCountUsed,
        headingDeg: fused.headingDeg,
        provider: fused.provider,
        placeLabel: gpsLastPlaceLabelRef.current,
        farmRelationLabel: farmRel,
        farmLocate,
      });

      const isInitial = !gpsHasFlownInitialRef.current;
      renderPrecisionGpsLayer(
        fused,
        gpsLastPlaceLabelRef.current,
        farmRel,
        isInitial
      );

      if (isInitial) {
        gpsHasFlownInitialRef.current = true;
        const targetZoom = fused.accuracyM <= 35 ? 18 : fused.accuracyM <= 160 ? 17 : 16;
        map.flyTo([fused.lat, fused.lng], targetZoom, { duration: 0.85 });

        onNotify(
          `GPS Sax ah (${fused.confidencePct}% · ±${fused.accuracyM} m)`,
          `${farmRel || gpsLastPlaceLabelRef.current} — Lat ${fused.lat.toFixed(6)}°, Lng ${fused.lng.toFixed(6)}°`
        );
        void reverseGeocodeExactPlace(
          fused.lat,
          fused.lng,
          fused.accuracyM,
          fused.confidencePct,
          farmRel
        );
      }
    };

    const handleGpsError = (err: GeolocationPositionError, usedHighAccuracy: boolean) => {
      if (usedHighAccuracy && (err.code === 2 || err.code === 3)) {
        navigator.geolocation.getCurrentPosition(
          (posFallback) => {
            ingestRawGpsSample({
              lat: posFallback.coords.latitude,
              lng: posFallback.coords.longitude,
              accuracyM: posFallback.coords.accuracy || 45,
              altitudeM: posFallback.coords.altitude,
              speedMps: posFallback.coords.speed,
              headingDeg: posFallback.coords.heading,
              timestampMs: posFallback.timestamp || Date.now(),
              provider: 'network_fallback',
            });
          },
          (err2) => {
            if (!fusedGpsRef.current) {
              setIsLocatingGps(false);
              onNotify(
                err2.code === 1 ? 'GPS Lama Ogolaan' : 'Calaamadda GPS Waa Daciif',
                err2.code === 1
                  ? 'Fadlan browser-ka u oggolow Location/GPS si uu u muujiyo goobta saxda ah ee aad joogto.'
                  : 'Goobta GPS hadda lama xaqiijin karin. Hubi in Location-ka qalabkaagu shidan yahay.'
              );
            }
          },
          { enableHighAccuracy: false, maximumAge: 0, timeout: 12000 }
        );
        return;
      }

      if (!fusedGpsRef.current) {
        setIsLocatingGps(false);
        onNotify(
          err.code === 1 ? 'GPS Lama Ogolaan' : 'Calaamadda GPS Waa Daciif',
          err.code === 1
            ? 'Fadlan browser-ka u oggolow Location/GPS si uu u muujiyo goobta saxda ah ee aad joogto.'
            : 'Goobta GPS hadda lama xaqiijin karin. Hubi in Location-ka qalabkaagu shidan yahay.'
        );
      }
    };

    // 1. Start Native Android GNSS Hardware LocationManager Stream (when running inside APK)
    startNativePrecisionGpsWatch((nativeSample) => {
      ingestRawGpsSample(nativeSample);
    });

    // 2. Start Continuous Web High-Accuracy GPS Watch + Immediate Single Kick-Off
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        ingestRawGpsSample({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracyM: pos.coords.accuracy || 15,
          altitudeM: pos.coords.altitude,
          speedMps: pos.coords.speed,
          headingDeg: pos.coords.heading,
          timestampMs: pos.timestamp || Date.now(),
          provider: 'browser_gps',
        });
      },
      (err) => handleGpsError(err, true),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 12000 }
    );

    gpsWatchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        ingestRawGpsSample({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracyM: pos.coords.accuracy || 15,
          altitudeM: pos.coords.altitude,
          speedMps: pos.coords.speed,
          headingDeg: pos.coords.heading,
          timestampMs: pos.timestamp || Date.now(),
          provider: 'browser_gps',
        });
      },
      () => {
        // Keep streaming silently if a single watch tick drops indoors
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
    );
  };

  const handleFocusPlotFromSearch = (p: EnrichedMapPlot) => {
    setSelectedPlotId(p.id);
    setIsPlotSheetOpen(true);
    setSearchQuery('');
    const map = leafletMapRef.current;
    if (map && p.latLngRing.length >= 3) {
      const bounds = L.latLngBounds(p.latLngRing);
      if (bounds.isValid()) {
        map.flyToBounds(bounds, { padding: [60, 60], maxZoom: 19, duration: 0.5 });
      }
    }
  };

  const handleApplyNashqadFromFab = useCallback(
    (nextState: LandSubdivisionState, _summary?: NashqadWorkflowSummary) => {
      if (onUpdateSubdivisionState) {
        onUpdateSubdivisionState(nextState);
      }
      setCartoStyle('nashqad');
      setQuickPlotFilter('all');
      setHiddenNashqadLegendKeys({});
      setHiddenExtraLayerIds({});
      setActiveZoomLayer('all_visible');
      setLayersVisible({
        plots: true,
        blocks: true,
        roads: true,
        cityRoad: true,
        specialAreas: true,
        extraLayers: true,
        boundary: true,
      });
    },
    [onUpdateSubdivisionState]
  );

  const handleAlignToSampleBlock = useCallback(
    (options?: SampleBlockAxisAlignOptions) => {
      const mode = options?.mode || 'both';
      const res = alignAllBlocksToSampleBlock(subdivisionState, {
        ...options,
        mode,
        exactDimensions: options?.exactDimensions ?? true,
        swapAxes: options?.swapAxes ?? false,
      });
      if (!res.ok) {
        onNotify('Waafajinta Block Tusaale', res.errorSomali);
        return;
      }
      setDismissedMismatchSig('');
      if (mode === 'manual_bearing' || mode === 'length_only' || mode === 'width_only') {
        setKeepAlignmentBannerPinned(true);
      } else {
        setKeepAlignmentBannerPinned(false);
      }
      if (res.nextState.prebuiltSubdivision) {
        handleApplyNashqadFromFab(res.nextState, res.summary);
      } else if (onUpdateSubdivisionState) {
        onUpdateSubdivisionState(res.nextState);
      }
      // Skip modal/toast spam during live manual bearing degree nudging so blocks tilt smoothly in real time
      if (mode === 'manual_bearing') {
        return;
      }
      const align = res.summary.sampleBlockAlignment;
      const axisLabel =
        mode === 'length_only'
          ? 'Dhererka'
          : mode === 'width_only'
          ? 'Ballaca'
          : 'Dhererka & Ballaca';
      onNotify(
        `${axisLabel} waa la fadhiisiyay`,
        align
          ? `Dhammaan blocks-ka (${res.summary.blocksCount}) waxaa la waafajiyay (${axisLabel}): Dherer ${align.appliedLengthM}m (${align.appliedLengthBearingDeg}°) × Ballac ${align.appliedWidthM}m (${align.appliedWidthBearingDeg}°).`
          : `Dhammaan blocks-ka (${res.summary.blocksCount}) waxaa lagu waafajiyay Block Tusaale.`
      );
    },
    [subdivisionState, handleApplyNashqadFromFab, onUpdateSubdivisionState, onNotify]
  );

  const handleStartOfficialCreate = useCallback(
    (target: 'boundary' | 'sample_block', mode: 'manual' | 'gps') => {
      setOpenRightPanel(null);
      setIsPlotSheetOpen(false);
      setIsNashqadReportOpen(false);
      setIsSpecialRoadsOpen(false);
      setLayerDrawRequest(null);
      setOfficialCreateRequest({
        target,
        mode,
        nonce: Date.now() + Math.floor(Math.random() * 1000),
      });
    },
    []
  );

  const handleStartLayerDraw = useCallback(
    (params: { geometryType: 'point' | 'line' | 'polygon'; layerName: string; colorHex: string }) => {
      setOpenRightPanel(null);
      setIsPlotSheetOpen(false);
      setIsNashqadReportOpen(false);
      setIsSpecialRoadsOpen(false);
      setOfficialCreateRequest(null);
      setLayerDrawRequest({
        ...params,
        nonce: Date.now() + Math.floor(Math.random() * 1000),
      });
    },
    []
  );

  const handleCompleteLayerDraw = useCallback(
    (payload: {
      geometryType: 'point' | 'line' | 'polygon';
      layerName: string;
      colorHex: string;
      latLngs: [number, number][];
    }) => {
      setLayerDrawRequest(null);
      if (!onUpdateSubdivisionState) return;
      const res = buildManualDrawnExtraOverlayLayer({
        geometryType: payload.geometryType,
        latLngs: payload.latLngs,
        layerName: payload.layerName,
        colorHex: payload.colorHex,
        previousState: subdivisionState,
      });
      if (!res.ok) {
        onNotify('Manual Drawing', res.errorSomali);
        return;
      }
      onUpdateSubdivisionState(res.nextState);
      setLayersVisible((prev) => ({ ...prev, extraLayers: true }));
      onNotify(
        'Manual Drawing — Waa La Keydiyey',
        `Lakabka "${res.createdLayer.name}" (${res.createdLayer.geometryKind}, ${res.createdLayer.featureCount} feature) waxaa lagu daray mashruuca hadda furan.`
      );
    },
    [onUpdateSubdivisionState, subdivisionState, onNotify]
  );

  const handleCompleteOfficialCreate = useCallback(
    (payload: {
      target: 'boundary' | 'sample_block';
      mode: 'manual' | 'gps';
      latLngs: [number, number][];
      areaSqM: number;
      perimeterM: number;
    }) => {
      setOfficialCreateRequest(null);
      if (payload.latLngs.length < 3 || !onUpdateSubdivisionState) return;

      const rawLonLat: Point2D[] = payload.latLngs.map(([lat, lng]) => [lng, lat]);
      const closedLonLat: Point2D[] =
        Math.hypot(
          rawLonLat[0][0] - rawLonLat[rawLonLat.length - 1][0],
          rawLonLat[0][1] - rawLonLat[rawLonLat.length - 1][1]
        ) < 1e-8
          ? rawLonLat
          : [...rawLonLat, rawLonLat[0]];

      const toFeatureCollectionJson = (name: string, ring: Point2D[]) =>
        JSON.stringify({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: { name },
              geometry: {
                type: 'Polygon',
                coordinates: [ring],
              },
            },
          ],
        });

      const modeLabel = payload.mode === 'gps' ? 'GPS Survey' : 'Manual Drawing';

      if (payload.target === 'boundary') {
        const boundaryText = toFeatureCollectionJson('Xuduudka_Beerta', closedLonLat);
        const existingSample =
          subdivisionState.selectedSampleIndex >= 0
            ? subdivisionState.sampleCandidates[subdivisionState.selectedSampleIndex]
            : null;

        if (existingSample && existingSample.ring.length >= 3) {
          const sampleRingClosed =
            Math.hypot(
              existingSample.ring[0][0] - existingSample.ring[existingSample.ring.length - 1][0],
              existingSample.ring[0][1] - existingSample.ring[existingSample.ring.length - 1][1]
            ) < 1e-8
              ? existingSample.ring
              : [...existingSample.ring, existingSample.ring[0]];
          const sampleText = toFeatureCollectionJson(
            existingSample.label || 'Block_Tusaale',
            sampleRingClosed
          );
          const res = runSameeNashqadWorkflow({
            boundaryFileName: `Xuduudka_Beerta_${payload.mode}.geojson`,
            boundaryFileText: boundaryText,
            sampleBlockMode: 'file',
            sampleBlockFileName: existingSample.label || 'Block_Tusaale.geojson',
            sampleBlockFileText: sampleText,
            matchExactSampleBlock: true,
            previousState: subdivisionState,
          });
          if (res.ok) {
            handleApplyNashqadFromFab(res.nextState, res.summary);
            onNotify(
              'Xuduudka & Nashqadda Waa La Sameeyey',
              `Xuduudka rasmiga ah (${modeLabel}, ${Math.round(payload.areaSqM).toLocaleString()} m²) waa la keydiyey, ${res.summary.blocksCount} Blocks & ${res.summary.fullPlotsCount} Plots ayaana laga soo saaray.`
            );
          } else {
            onNotify('Xuduudka Beerta Waa La Keydiyey', res.errorSomali);
          }
        } else {
          onUpdateSubdivisionState((prev) => ({
            ...prev,
            boundaryItems: [
              { name: 'Xuduudka Beerta', type: 'Polygon', coords: closedLonLat },
            ],
            selectedBoundaryIndex: 0,
            boundaryFileName: `Xuduudka Beerta (${modeLabel})`,
            prebuiltSubdivision: null,
            approvalStatus: 'draft_proposal',
            auditHistory: [
              createAuditEntry(
                'metadata_update',
                `Xuduudka Beerta rasmiga ah waxaa lagu sameeyey ${modeLabel} (${Math.round(payload.areaSqM)} m²).`
              ),
              ...(prev.auditHistory || []).slice(0, 49),
            ],
          }));
          setLayersVisible((prev) => ({ ...prev, boundary: true }));
          onNotify(
            'Xuduudka Beerta Waa La Keydiyey',
            `Xuduudka rasmiga ah (${modeLabel} · ${Math.round(payload.areaSqM).toLocaleString()} m²) waa la sameeyey. Hadda samee ama soo geli Block Tusaale si nashqadda loo dhiso.`
          );
        }
      } else {
        const sampleText = toFeatureCollectionJson('Block_Tusaale', closedLonLat);
        const metrics = inspectSampleBlockMetricsFromGeoJson(
          sampleText,
          'Block_Tusaale.geojson'
        );
        const existingBoundary =
          subdivisionState.boundaryItems[subdivisionState.selectedBoundaryIndex] || null;

        if (existingBoundary && existingBoundary.coords.length >= 3) {
          const bRingClosed =
            Math.hypot(
              existingBoundary.coords[0][0] -
                existingBoundary.coords[existingBoundary.coords.length - 1][0],
              existingBoundary.coords[0][1] -
                existingBoundary.coords[existingBoundary.coords.length - 1][1]
            ) < 1e-8
              ? existingBoundary.coords
              : [...existingBoundary.coords, existingBoundary.coords[0]];
          const boundaryText = toFeatureCollectionJson(
            existingBoundary.name || 'Xuduudka_Beerta',
            bRingClosed
          );
          const res = runSameeNashqadWorkflow({
            boundaryFileName: existingBoundary.name || 'Xuduudka_Beerta.geojson',
            boundaryFileText: boundaryText,
            sampleBlockMode: 'file',
            sampleBlockFileName: `Block_Tusaale_${payload.mode}.geojson`,
            sampleBlockFileText: sampleText,
            matchExactSampleBlock: true,
            previousState: subdivisionState,
          });
          if (res.ok) {
            handleApplyNashqadFromFab(res.nextState, res.summary);
            onNotify(
              'Block Tusaale & Nashqadda Waa La Sameeyey',
              `Block Tusaale (${modeLabel}, ${metrics ? `${metrics.lengthM}×${metrics.widthM}m` : `${Math.round(payload.areaSqM)} m²`}) waa la keydiyey; ${res.summary.blocksCount} Blocks & ${res.summary.fullPlotsCount} Plots ayaa la dhisay.`
            );
          } else {
            onNotify('Khalad Dhismaha Block Tusaale', res.errorSomali);
          }
        } else {
          onUpdateSubdivisionState((prev) => ({
            ...prev,
            sampleCandidates: [
              { label: `Block Tusaale (${modeLabel})`, ring: closedLonLat },
            ],
            selectedSampleIndex: 0,
            sampleCustom: true,
            prebuiltSubdivision: null,
            params: {
              ...prev.params,
              L: metrics?.lengthM || prev.params.L,
              W: metrics?.widthM || prev.params.W,
            },
            approvalStatus: 'draft_proposal',
            auditHistory: [
              createAuditEntry(
                'metadata_update',
                `Block Tusaale rasmiga ah waxaa lagu sameeyey ${modeLabel} (${metrics ? `${metrics.lengthM}×${metrics.widthM}m` : `${Math.round(payload.areaSqM)} m²`}).`
              ),
              ...(prev.auditHistory || []).slice(0, 49),
            ],
          }));
          setLayersVisible((prev) => ({ ...prev, blocks: true }));
          onNotify(
            'Block Tusaale Waa La Keydiyey',
            `Block Tusaale (${modeLabel}${metrics ? ` · ${metrics.lengthM}m × ${metrics.widthM}m` : ''}) waa la keydiyey. Hadda samee ama soo geli Xuduudka Beerta.`
          );
        }
      }

      const map = leafletMapRef.current;
      if (map && payload.latLngs.length >= 3) {
        const b = L.latLngBounds(payload.latLngs);
        if (b.isValid()) {
          map.flyToBounds(b, { padding: [48, 48], maxZoom: 18, duration: 0.45 });
        }
      }
    },
    [subdivisionState, handleApplyNashqadFromFab, onUpdateSubdivisionState, onNotify]
  );

  const toggleLayer = (key: keyof typeof layersVisible) => {
    setLayersVisible((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const resetActiveDrawingShapes = useCallback(() => {
    isDrawingLassoRef.current = false;
    lassoLatLngsRef.current = [];
    setLassoScreenPts([]);

    polyLatLngsRef.current = [];
    polyPointerDownPtRef.current = null;
    setPolyScreenPts([]);
    setPolyCursorPt(null);

    isDrawingRadiusRef.current = false;
    radiusCenterLatLngRef.current = null;
    setRadiusPreview(null);
  }, []);

  const handleClearSelection = useCallback(() => {
    resetActiveDrawingShapes();
    setSelectedPlotIds(new Set());
    setSelectedBlockIds(new Set());
    setSelectedFeaturesAreaSqM(0);
    setSelectedPlotId(null);
    setIsPlotSheetOpen(false);
  }, [resetActiveDrawingShapes]);

  // Keep in-progress polygon vertices aligned if user clicks +/- zoom while drawing
  useEffect(() => {
    const map = leafletMapRef.current;
    if (!map) return;
    const syncPolyVertices = () => {
      if (polyLatLngsRef.current.length === 0) return;
      const nextPts: [number, number][] = polyLatLngsRef.current.map(([lat, lng]) => {
        const pt = map.latLngToContainerPoint([lat, lng]);
        return [pt.x, pt.y];
      });
      setPolyScreenPts(nextPts);
    };
    map.on('zoom move', syncPolyVertices);
    return () => {
      map.off('zoom move', syncPolyVertices);
    };
  }, []);

  const applySpatialSelectionResult = useCallback(
    (res: MapSpatialSelectionResult, additive: boolean, toolLabel: string) => {
      if (selectionTarget === 'blocks') {
        setLayersVisible((prev) => (prev.blocks ? prev : { ...prev, blocks: true }));
      } else {
        setLayersVisible((prev) => (prev.plots ? prev : { ...prev, plots: true }));
      }

      if (additive) {
        setSelectedPlotIds((prev) => {
          const next = new Set(prev);
          res.selectedPlotIds.forEach((id) => next.add(id));
          return next;
        });
        setSelectedBlockIds((prev) => {
          const next = new Set(prev);
          res.selectedBlockIds.forEach((id) => next.add(id));
          return next;
        });
        setSelectedFeaturesAreaSqM((prev) => +(prev + res.totalAreaSqM).toFixed(1));
      } else {
        setSelectedPlotIds(new Set(res.selectedPlotIds));
        setSelectedBlockIds(new Set(res.selectedBlockIds));
        setSelectedFeaturesAreaSqM(res.totalAreaSqM);
      }

      const targetWord = selectionTarget === 'blocks' ? 'blocks' : 'plots';
      if (res.selectedFeaturesCount > 0) {
        onNotify(
          `Map Selection (${toolLabel})`,
          `${res.selectedFeaturesCount} ${targetWord} ayaa la doortay (${Math.round(
            res.totalAreaSqM
          ).toLocaleString()} m²).`
        );
      } else {
        onNotify(
          `Waxba Laguma Qaban (${toolLabel})`,
          `Aagga aad sawirtay kuma jiraan wax ${targetWord} ah.`
        );
      }
    },
    [onNotify, selectionTarget]
  );

  const finishPolygonSelection = useCallback(
    (additive = false) => {
      const ptsLatLng = polyLatLngsRef.current;
      polyLatLngsRef.current = [];
      polyPointerDownPtRef.current = null;
      setPolyScreenPts([]);
      setPolyCursorPt(null);

      if (ptsLatLng.length < 3 || !subdivisionResult) return;
      const ringUtm: Point2D[] = ptsLatLng.map(([lat, lng]) =>
        subdivisionResult.fwd([lng, lat])
      );
      const res = selectMapFeaturesByPolygonUtm(
        subdivisionResult,
        ringUtm,
        selectionTarget
      );
      applySpatialSelectionResult(res, additive, 'Polygon');
    },
    [applySpatialSelectionResult, selectionTarget, subdivisionResult]
  );

  // Keyboard shortcuts while drawing on map: Escape cancels active shape, Enter finishes polygon
  useEffect(() => {
    if (
      activeMapTool !== 'map_select_polygon' &&
      activeMapTool !== 'map_select_freehand' &&
      activeMapTool !== 'map_select_radius'
    ) {
      return;
    }
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        resetActiveDrawingShapes();
        setActiveMapTool('inspect');
      } else if (
        ev.key === 'Enter' &&
        activeMapTool === 'map_select_polygon' &&
        polyLatLngsRef.current.length >= 3
      ) {
        ev.preventDefault();
        finishPolygonSelection(ev.shiftKey);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeMapTool, finishPolygonSelection, resetActiveDrawingShapes]);

  const computeUtmCircleScreenRing = useCallback(
    (centerLatLng: [number, number], radiusM: number): [number, number][] => {
      const map = leafletMapRef.current;
      if (!map || !subdivisionResult || radiusM <= 0) return [];
      const centerUtm = subdivisionResult.fwd([centerLatLng[1], centerLatLng[0]]);
      const steps = 64;
      const pts: [number, number][] = [];
      for (let i = 0; i < steps; i++) {
        const theta = (2 * Math.PI * i) / steps;
        const ux = centerUtm[0] + radiusM * Math.cos(theta);
        const uy = centerUtm[1] + radiusM * Math.sin(theta);
        const [lon, lat] = subdivisionResult.inv([ux, uy]);
        const cp = map.latLngToContainerPoint([lat, lon]);
        pts.push([cp.x, cp.y]);
      }
      return pts;
    },
    [subdivisionResult]
  );

  // Map Selection Tools (Polygon, Freehand, Radius) & Road Anchor Pin Overlay Handlers
  const handleOverlayPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const map = leafletMapRef.current;
    const wrap = mapWrapperRef.current;
    if (!map || !wrap) return;

    const rect = wrap.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const ll = map.containerPointToLatLng([px, py]);

    if (activeMapTool === 'pick_road_anchor') {
      const anchorLonLat: Point2D = [ll.lng, ll.lat];
      setActiveMapTool('inspect');
      void runAutomaticTierGenerator(anchorLonLat);
      return;
    }

    if (activeMapTool === 'map_select_polygon') {
      polyPointerDownPtRef.current = [px, py];
      return;
    }

    if (activeMapTool === 'map_select_freehand') {
      e.currentTarget.setPointerCapture(e.pointerId);
      isDrawingLassoRef.current = true;
      lassoLatLngsRef.current = [[ll.lat, ll.lng]];
      setLassoScreenPts([[px, py]]);
      return;
    }

    if (activeMapTool === 'map_select_radius') {
      e.currentTarget.setPointerCapture(e.pointerId);
      isDrawingRadiusRef.current = true;
      radiusCenterLatLngRef.current = [ll.lat, ll.lng];
      setRadiusPreview({
        centerPx: [px, py],
        cursorPx: [px, py],
        ringScreenPts: [],
        radiusM: 0,
      });
    }
  };

  const handleOverlayPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const map = leafletMapRef.current;
    const wrap = mapWrapperRef.current;
    if (!map || !wrap) return;

    const rect = wrap.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    if (activeMapTool === 'map_select_polygon') {
      if (polyLatLngsRef.current.length > 0) {
        setPolyCursorPt([px, py]);
      }
      return;
    }

    if (isDrawingLassoRef.current && activeMapTool === 'map_select_freehand') {
      setLassoScreenPts((prev) => {
        if (prev.length > 0) {
          const last = prev[prev.length - 1];
          if (Math.hypot(px - last[0], py - last[1]) < 4) return prev;
        }
        const ll = map.containerPointToLatLng([px, py]);
        lassoLatLngsRef.current.push([ll.lat, ll.lng]);
        return [...prev, [px, py]];
      });
      return;
    }

    if (
      isDrawingRadiusRef.current &&
      activeMapTool === 'map_select_radius' &&
      radiusCenterLatLngRef.current &&
      subdivisionResult
    ) {
      const centerLatLng = radiusCenterLatLngRef.current;
      const curLl = map.containerPointToLatLng([px, py]);
      const cUtm = subdivisionResult.fwd([centerLatLng[1], centerLatLng[0]]);
      const eUtm = subdivisionResult.fwd([curLl.lng, curLl.lat]);
      const radiusM = Math.hypot(eUtm[0] - cUtm[0], eUtm[1] - cUtm[1]);
      const cPx = map.latLngToContainerPoint(centerLatLng);
      const ringScreenPts = computeUtmCircleScreenRing(centerLatLng, radiusM);
      setRadiusPreview({
        centerPx: [cPx.x, cPx.y],
        cursorPx: [px, py],
        ringScreenPts,
        radiusM,
      });
    }
  };

  const handleOverlayPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const map = leafletMapRef.current;
    const wrap = mapWrapperRef.current;
    if (!map || !wrap) return;

    const rect = wrap.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    if (activeMapTool === 'map_select_polygon') {
      const downPt = polyPointerDownPtRef.current;
      polyPointerDownPtRef.current = null;
      if (!downPt || Math.hypot(px - downPt[0], py - downPt[1]) > 10) return;

      // Check if clicking near the first vertex to close & execute polygon selection
      if (polyScreenPts.length >= 3) {
        const first = polyScreenPts[0];
        if (Math.hypot(px - first[0], py - first[1]) <= 18) {
          finishPolygonSelection(e.shiftKey);
          return;
        }
      }

      const ll = map.containerPointToLatLng([px, py]);
      polyLatLngsRef.current = [...polyLatLngsRef.current, [ll.lat, ll.lng]];
      setPolyScreenPts((prev) => [...prev, [px, py]]);
      setPolyCursorPt([px, py]);
      return;
    }

    if (isDrawingLassoRef.current && activeMapTool === 'map_select_freehand') {
      isDrawingLassoRef.current = false;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer already released
      }

      const ptsLatLng = lassoLatLngsRef.current;
      lassoLatLngsRef.current = [];
      setLassoScreenPts([]);

      if (ptsLatLng.length < 3 || !subdivisionResult) return;

      const ringUtm: Point2D[] = ptsLatLng.map(([lat, lng]) =>
        subdivisionResult.fwd([lng, lat])
      );
      const res = selectMapFeaturesByFreehandUtm(
        subdivisionResult,
        ringUtm,
        selectionTarget
      );
      applySpatialSelectionResult(res, e.shiftKey, 'Freehand');
      return;
    }

    if (isDrawingRadiusRef.current && activeMapTool === 'map_select_radius') {
      isDrawingRadiusRef.current = false;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer already released
      }

      const centerLatLng = radiusCenterLatLngRef.current;
      const prevPreview = radiusPreview;
      radiusCenterLatLngRef.current = null;
      setRadiusPreview(null);

      if (!centerLatLng || !subdivisionResult) return;

      const dragPx = prevPreview
        ? Math.hypot(
            px - prevPreview.centerPx[0],
            py - prevPreview.centerPx[1]
          )
        : 0;
      const fallbackR = Math.max(1, parseFloat(defaultRadiusM) || 50);
      const effectiveRadiusM =
        dragPx >= 6 && prevPreview && prevPreview.radiusM > 0.5
          ? prevPreview.radiusM
          : fallbackR;

      const centerUtm = subdivisionResult.fwd([centerLatLng[1], centerLatLng[0]]);
      const res = selectMapFeaturesByRadiusUtm(
        subdivisionResult,
        centerUtm,
        effectiveRadiusM,
        selectionTarget
      );
      applySpatialSelectionResult(
        res,
        e.shiftKey,
        `Radius ${Math.round(effectiveRadiusM)}m`
      );
    }
  };

  const handleOverlayDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (activeMapTool === 'map_select_polygon' && polyLatLngsRef.current.length >= 3) {
      e.preventDefault();
      e.stopPropagation();
      finishPolygonSelection(e.shiftKey);
    }
  };

  const isPaperMode = basemapMode === 'paper_pdf';

  // Compute active legend items & hidden map for the unified Legends tab
  const activeLegendConfig = useMemo(() => {
    if (cartoStyle === 'nashqad') {
      return {
        title: 'Plots Dhammaystiran & Half',
        items: nashqadLegendItems,
        hiddenMap: hiddenNashqadLegendKeys,
        setHiddenMap: setHiddenNashqadLegendKeys,
      };
    }
    if (cartoStyle === 'layout11') {
      return {
        title: 'Sumadaha PDF (Khariidadda)',
        items: liveL11LegendRows.map((r) => ({
          key: r.key,
          label: r.label,
          color: r.fill,
          count: r.count,
          hatch: r.hatch,
        })),
        hiddenMap: hiddenPdfLegendKeys,
        setHiddenMap: setHiddenPdfLegendKeys,
      };
    }
    if (cartoStyle === 'heerarka') {
      return {
        title: 'Heerarka Dhulka (1–3)',
        items: tierLegendItems,
        hiddenMap: hiddenTierLegendKeys,
        setHiddenMap: setHiddenTierLegendKeys,
      };
    }
    return {
      title: 'Dhaxlayaasha & Qaybinta',
      items: heirLegendItems,
      hiddenMap: hiddenHeirKeys,
      setHiddenMap: setHiddenHeirKeys,
    };
  }, [
    cartoStyle,
    nashqadLegendItems,
    liveL11LegendRows,
    tierLegendItems,
    heirLegendItems,
    hiddenNashqadLegendKeys,
    hiddenPdfLegendKeys,
    hiddenTierLegendKeys,
    hiddenHeirKeys,
  ]);

  const autoSummary = subdivisionState.autoTierSummary;

  return (
    <div className="relative flex w-full min-w-0 max-w-full flex-col text-[#e8eef7]">
      {/* FULL-BLEED MOBILE-FIRST INTERACTIVE MAP CANVAS */}
      <div
        ref={mapWrapperRef}
        className={`relative w-full min-w-0 max-w-full h-[calc(100dvh-116px)] min-h-[460px] lg:h-[calc(100dvh-124px)] rounded-none sm:rounded-2xl overflow-hidden shadow-2xl transition-colors ${
          isPaperMode
            ? 'border-y sm:border-2 border-[#111827] bg-white'
            : 'border-y sm:border border-[#223250] bg-[#060d18]'
        }`}
      >
        {/* TOP CONTROLS: PRINT LAYOUT + VIEW SWITCHER (Import, Milkiyad & Half Plots top buttons removed per UI spec) */}
        <div className="pointer-events-auto absolute top-2.5 left-2.5 z-25 flex max-w-[calc(100%-4.5rem)] flex-wrap items-center gap-2">
          {/* Quick Jump to Print Layout Designer */}
          {onOpenPrintLayout && (
            <button
              type="button"
              onClick={onOpenPrintLayout}
              title="Fur Print Layout si aad u daabacdo khariidadda"
              className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#0a1220]/90 backdrop-blur-md border border-[#223250] hover:border-[#22c55e] text-[#e8eef7] hover:text-[#22c55e] text-xs font-bold shadow-lg transition-colors cursor-pointer shrink-0"
            >
              <Printer className="w-3.5 h-3.5 text-[#22c55e] shrink-0" />
              <span>Print Layout</span>
            </button>
          )}

          {/* Dashboard Plan / Tiers Switcher */}
          {currentHasMap && (
            <div className="inline-flex items-center rounded-xl bg-[#0a1220]/92 backdrop-blur-md border border-[#223250] p-0.5 shadow-lg text-[11px] font-extrabold shrink-0">
              <button
                type="button"
                onClick={() => selectCartoStyleManually('heerarka')}
                className={`px-2 py-1 rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                  cartoStyle === 'heerarka'
                    ? 'bg-[#22c55e] text-[#060d18]'
                    : 'text-[#cbd5e1] hover:text-white'
                }`}
              >
                Heerarka
              </button>
              <button
                type="button"
                onClick={() => selectCartoStyleManually('nashqad')}
                className={`px-2 py-1 rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                  cartoStyle === 'nashqad'
                    ? 'bg-[#22c55e] text-[#060d18]'
                    : 'text-[#cbd5e1] hover:text-white'
                }`}
              >
                Nashqad
              </button>
              {subdivisionResult?.isPrebuiltGeometry && (
                <button
                  type="button"
                  onClick={() => selectCartoStyleManually('layout11')}
                  className={`hidden sm:inline-block px-2 py-1 rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                    cartoStyle === 'layout11'
                      ? 'bg-[#22c55e] text-[#060d18]'
                      : 'text-[#cbd5e1] hover:text-white'
                  }`}
                >
                  PDF
                </button>
              )}
            </div>
          )}

          {visibleOnMapCasesCount > 1 && (
            <div
              data-testid="map-multi-project-indicator"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0a1220]/90 backdrop-blur-md border border-[#22c55e]/55 px-2.5 py-1 text-[11px] font-extrabold text-[#22c55e] shadow-lg"
            >
              <Layers className="w-3.5 h-3.5 shrink-0" />
              <span>{visibleOnMapCasesCount} Nashqadood oo Wada Muuqda</span>
            </div>
          )}

          {!isActiveCaseVisibleOnMap && activeCase && (
            <div
              data-testid="map-active-hidden-notice"
              className="inline-flex items-center gap-2 rounded-xl bg-[#0a1220]/92 backdrop-blur-md border border-amber-400/55 px-2.5 py-1 text-[11px] font-bold text-amber-200 shadow-lg"
            >
              <span>"{activeCase.caseName}" waa laga qariyey Kayd</span>
              {onToggleProjectMapVisibility && (
                <button
                  type="button"
                  onClick={() => onToggleProjectMapVisibility(activeCase.id, true)}
                  className="rounded-lg bg-[#22c55e] text-[#060d18] px-2 py-0.5 text-[10.5px] font-black cursor-pointer"
                >
                  Muuji
                </button>
              )}
            </div>
          )}

          {totalSelectedFeaturesCount > 0 && (
            <div className="inline-flex items-center gap-1.5 rounded-xl bg-[#0a1220]/90 backdrop-blur-md border border-amber-400/50 px-2.5 py-1 text-amber-300 font-bold shadow-lg text-[11px]">
              <span>
                La xushay: <strong className="text-[#facc15]">{totalSelectedFeaturesCount}</strong>
              </span>
              <button
                type="button"
                onClick={handleClearSelection}
                className="inline-flex items-center gap-1 rounded bg-rose-500/20 hover:bg-rose-500/35 border border-rose-400/40 px-1.5 py-0.5 text-[10.5px] font-extrabold text-rose-200 cursor-pointer transition-colors"
              >
                <Trash2 className="w-3 h-3" />
                <span>Nadiifi</span>
              </button>
            </div>
          )}

            {activeMapTool !== 'inspect' && (
              <div className="inline-flex items-center gap-2 rounded-xl bg-[#0a1220]/90 backdrop-blur-md border border-[#22c55e]/50 px-2.5 py-1 text-[#22c55e] font-semibold shadow-lg">
                <span>
                  {activeMapTool === 'map_select_polygon'
                    ? `Geesoole (${polyScreenPts.length} gees)`
                    : activeMapTool === 'map_select_freehand'
                    ? 'Gacan-ku-sawir: wareeji aagga'
                    : activeMapTool === 'map_select_radius'
                    ? `Wareeg (${defaultRadiusM}m)`
                    : activeMapTool === 'select_plot'
                    ? `Xulo Plot (${TIER_METADATA[targetManualTier].code})`
                    : activeMapTool === 'select_block'
                    ? `Xulo Block (${TIER_METADATA[targetManualTier].code})`
                    : 'Taabo barta waddada'}
                </span>
                {activeMapTool === 'map_select_polygon' && polyScreenPts.length >= 3 && (
                  <button
                    type="button"
                    onClick={() => finishPolygonSelection(false)}
                    className="rounded-md bg-[#facc15] text-[#060d18] px-2 py-0.5 text-[10.5px] font-extrabold hover:bg-amber-300 cursor-pointer"
                  >
                    Dhammaystir ({polyScreenPts.length})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    resetActiveDrawingShapes();
                    setActiveMapTool('inspect');
                  }}
                  className="underline text-[#e8eef7] hover:text-[#22c55e] cursor-pointer"
                >
                  Jooji
                </button>
              </div>
            )}
          </div>
        {/* Leaflet Container (crisp paper layout in paper mode; dark grid isolated to offline_vector; full unmasked basemap canvas) */}
        <div
          ref={mapContainerRef}
          className={`${
            isPaperMode
              ? 'paper-pdf-leaflet-map'
              : basemapMode === 'offline_vector'
              ? 'offline-vector-leaflet-map'
              : 'gis-leaflet-map'
          } relative w-full min-w-0 max-w-full h-full z-[1]`}
        />

        {/* E3: Subtle Basemap Tile Loading Indicator */}
        {isLoadingTiles && basemapMode !== 'paper_pdf' && basemapMode !== 'offline_vector' && (
          <div className="pointer-events-none absolute top-12 left-2.5 z-20 inline-flex items-center gap-1.5 rounded-xl bg-[#0a1220]/90 border border-[#223250] px-2.5 py-1 text-[11px] font-semibold text-[#e8eef7] shadow-md">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#22c55e]" />
            <span>Sawirka khariidadda waa la soo rarayaa...</span>
          </div>
        )}

        {/* DEDICATED TRANSPARENT POINTER CANVAS FOR MAP SELECTION TOOLS (POLYGON, FREEHAND, RADIUS) & ROAD ANCHOR */}
        {(activeMapTool === 'map_select_polygon' ||
          activeMapTool === 'map_select_freehand' ||
          activeMapTool === 'map_select_radius' ||
          activeMapTool === 'pick_road_anchor') && (
          <div
            onPointerDown={handleOverlayPointerDown}
            onPointerMove={handleOverlayPointerMove}
            onPointerUp={handleOverlayPointerUp}
            onPointerCancel={handleOverlayPointerUp}
            onDoubleClick={handleOverlayDoubleClick}
            className="absolute inset-0 z-10 cursor-crosshair touch-none select-none"
          >
            <svg className="w-full h-full pointer-events-none">
              {/* 1. Freehand Selection Preview */}
              {activeMapTool === 'map_select_freehand' && lassoScreenPts.length >= 2 && (
                <polygon
                  points={lassoScreenPts.map((pt) => `${pt[0]},${pt[1]}`).join(' ')}
                  fill="#FACC15"
                  fillOpacity={0.25}
                  stroke="#FACC15"
                  strokeWidth={2.5}
                  strokeDasharray="6 4"
                />
              )}

              {/* 2. Polygon Selection Preview (Vertices + Rubber-band Closing Preview) */}
              {activeMapTool === 'map_select_polygon' && polyScreenPts.length >= 1 && (
                <g>
                  <polygon
                    points={(polyCursorPt
                      ? [...polyScreenPts, polyCursorPt]
                      : polyScreenPts
                    )
                      .map((pt) => `${pt[0]},${pt[1]}`)
                      .join(' ')}
                    fill="#FACC15"
                    fillOpacity={0.22}
                    stroke="#FACC15"
                    strokeWidth={2.4}
                    strokeDasharray="6 4"
                  />
                  {polyScreenPts.map((pt, idx) => (
                    <circle
                      key={idx}
                      cx={pt[0]}
                      cy={pt[1]}
                      r={idx === 0 && polyScreenPts.length >= 3 ? 6 : 4}
                      fill={idx === 0 && polyScreenPts.length >= 3 ? '#22C55E' : '#FACC15'}
                      stroke="#0B1220"
                      strokeWidth={1.8}
                    />
                  ))}
                </g>
              )}

              {/* 3. Radius Selection Preview (True UTM Ground Circle + Radius Line) */}
              {activeMapTool === 'map_select_radius' && radiusPreview && (
                <g>
                  {radiusPreview.ringScreenPts.length >= 3 && (
                    <polygon
                      points={radiusPreview.ringScreenPts
                        .map((pt) => `${pt[0]},${pt[1]}`)
                        .join(' ')}
                      fill="#FACC15"
                      fillOpacity={0.22}
                      stroke="#FACC15"
                      strokeWidth={2.5}
                      strokeDasharray="6 4"
                    />
                  )}
                  <line
                    x1={radiusPreview.centerPx[0]}
                    y1={radiusPreview.centerPx[1]}
                    x2={radiusPreview.cursorPx[0]}
                    y2={radiusPreview.cursorPx[1]}
                    stroke="#FACC15"
                    strokeWidth={2}
                  />
                  <circle
                    cx={radiusPreview.centerPx[0]}
                    cy={radiusPreview.centerPx[1]}
                    r={4.5}
                    fill="#FACC15"
                    stroke="#0B1220"
                    strokeWidth={1.8}
                  />
                </g>
              )}
            </svg>

            {/* Live Metric Radius Badge */}
            {activeMapTool === 'map_select_radius' &&
              radiusPreview &&
              radiusPreview.radiusM > 0.5 && (
                <div
                  style={{
                    left: `${Math.min(
                      Math.max(radiusPreview.cursorPx[0] + 12, 12),
                      (mapWrapperRef.current?.clientWidth || 320) - 110
                    )}px`,
                    top: `${Math.max(radiusPreview.cursorPx[1] - 32, 12)}px`,
                  }}
                  className="absolute pointer-events-none rounded-lg bg-[#0B1220]/95 border border-[#FACC15] px-2 py-0.5 text-[11px] font-extrabold text-[#FACC15] shadow-lg"
                >
                  {Math.round(radiusPreview.radiusM).toLocaleString()} m
                </div>
              )}
          </div>
        )}

        {/* OFFLINE CACHED TILE NOTICE (only when offline & tiles fail) */}
        {!isOnline &&
          basemapMode !== 'offline_vector' &&
          basemapMode !== 'paper_pdf' &&
          tileOfflineFallbackNotice && (
            <div className="absolute top-3 left-3 z-20 max-w-[240px] rounded-xl bg-[#0B1220]/92 border border-amber-500/40 px-3 py-2 text-[11px] text-amber-200 shadow-lg flex items-center justify-between gap-2">
              <span>Khad ma jiro: Khariidadda Offline waa diyaar</span>
              <button
                type="button"
                onClick={() => setBasemapMode('offline_vector')}
                className="font-bold text-[#22C55E] underline shrink-0 cursor-pointer"
              >
                Fur
              </button>
            </div>
          )}


        {/* RIGHT-SIDE FLOATING ICON-ONLY GIS TOOLBAR (+, −, Fit, GPS | Lakabyo, Muuqaalka & Sumadaha, Waddooyin Gaar ah) */}
        <div
          data-testid="right-vertical-toolbar"
          className="absolute right-2 top-2 z-30 flex max-h-[calc(100%-1rem)] max-w-[calc(100%-1rem)] flex-col items-end gap-1 overflow-y-auto overflow-x-hidden overscroll-contain pr-0.5"
        >
          {/* Zoom In (+) */}
          <button
            type="button"
            onClick={() => leafletMapRef.current?.zoomIn()}
            aria-label="Soo dhowee (+)"
            title="Soo dhowee (+)"
            className={`w-9 h-9 sm:w-10 sm:h-10 rounded-xl border flex items-center justify-center shadow-md active:scale-95 transition-all cursor-pointer ${
              isPaperMode
                ? 'bg-white/95 border-slate-300 text-slate-900 hover:bg-slate-100'
                : 'bg-[#0a1220]/92 hover:bg-[#111b2e] border-[#223250] text-[#e8eef7]'
            }`}
          >
            <Plus className="w-4 h-4" />
          </button>

          {/* Zoom Out (−) */}
          <button
            type="button"
            onClick={() => leafletMapRef.current?.zoomOut()}
            aria-label="Fogee (−)"
            title="Fogee (−)"
            className={`w-9 h-9 sm:w-10 sm:h-10 rounded-xl border flex items-center justify-center shadow-md active:scale-95 transition-all cursor-pointer ${
              isPaperMode
                ? 'bg-white/95 border-slate-300 text-slate-900 hover:bg-slate-100'
                : 'bg-[#0a1220]/92 hover:bg-[#111b2e] border-[#223250] text-[#e8eef7]'
            }`}
          >
            <Minus className="w-4 h-4" />
          </button>

          {/* Fit Map / Zoom Active Layer */}
          {(currentHasMap || coVisibleOverlays.length > 0 || userGpsInfo !== null) && (
            <button
              type="button"
              onClick={handleZoomToActiveLayer}
              aria-label={`Ku cabbir khariidadda (${activeLayerDisplayLabel})`}
              title={`Ku cabbir khariidadda: ${activeLayerDisplayLabel}`}
              className={`w-9 h-9 sm:w-10 sm:h-10 rounded-xl border flex items-center justify-center shadow-md active:scale-95 transition-all cursor-pointer ${
                isPaperMode
                  ? 'bg-white/95 border-slate-300 text-emerald-700 hover:bg-slate-100'
                  : 'bg-[#0a1220]/92 hover:bg-[#111b2e] border-[#223250] text-[#22c55e] hover:border-[#22c55e]'
              }`}
            >
              <Maximize2 className="w-4 h-4" />
            </button>
          )}

          {/* GPS Current Location */}
          <button
            type="button"
            onClick={handleLocateMeGps}
            aria-label="Goobtaada saxda ah ee GPS"
            title="Goobtaada saxda ah ee GPS"
            className={`w-9 h-9 sm:w-10 sm:h-10 rounded-xl border flex items-center justify-center shadow-md active:scale-95 transition-all cursor-pointer ${
              isLocatingGps || userGpsInfo
                ? 'bg-sky-500 border-sky-400 text-[#04111D]'
                : isPaperMode
                ? 'bg-white/95 border-slate-300 text-sky-600 hover:bg-slate-100'
                : 'bg-[#0a1220]/92 hover:bg-[#111b2e] border-[#223250] text-[#38bdf8] hover:border-[#38bdf8]'
            }`}
          >
            {isLocatingGps ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <LocateFixed className="w-4 h-4" />
            )}
          </button>

          {/* Divider separating Zoom/Nav icons and Active Project GIS Tool icons */}
          <div
            className={`w-8 h-px my-0.5 ${
              isPaperMode ? 'bg-slate-300' : 'bg-[#223250]'
            }`}
          />

          {/* 1. LAYERS MANAGER (Active Project Visibility, Order, Display & Labels) */}
          <button
            type="button"
            data-testid="toolbar-layers-btn"
            onClick={() =>
              setOpenRightPanel((prev) => (prev === 'layers' ? null : 'layers'))
            }
            aria-expanded={openRightPanel === 'layers'}
            aria-label="Lakabyada Khariidadda (Layers Manager)"
            title="Lakabyada Khariidadda (Layers Manager)"
            className={`w-9 h-9 sm:w-10 sm:h-10 rounded-xl border shadow-md flex items-center justify-center active:scale-95 transition-all cursor-pointer ${
              openRightPanel === 'layers'
                ? 'bg-[#22c55e] border-[#22c55e] text-[#060d18]'
                : isPaperMode
                ? 'bg-white/95 border-slate-300 text-slate-900 hover:border-emerald-600'
                : 'bg-[#0a1220]/92 hover:bg-[#111b2e] border-[#223250] text-[#e8eef7] hover:border-[#22c55e]'
            }`}
          >
            <Layers className="w-4 h-4 shrink-0" />
          </button>

          {/* 2. GENERAL LEGEND & STYLES */}
          <button
            type="button"
            data-testid="toolbar-legends-btn"
            onClick={() =>
              setOpenRightPanel((prev) => (prev === 'legends' ? null : 'legends'))
            }
            aria-expanded={openRightPanel === 'legends'}
            aria-label="Muuqaalka & Sumadaha Khariidadda (Legend & Styles)"
            title="Muuqaalka & Sumadaha Khariidadda (Legend & Styles)"
            className={`w-9 h-9 sm:w-10 sm:h-10 rounded-xl border shadow-md flex items-center justify-center active:scale-95 transition-all cursor-pointer ${
              openRightPanel === 'legends'
                ? 'bg-[#22c55e] border-[#22c55e] text-[#060d18]'
                : isPaperMode
                ? 'bg-white/95 border-slate-300 text-slate-900 hover:border-emerald-600'
                : 'bg-[#0a1220]/92 hover:bg-[#111b2e] border-[#223250] text-[#e8eef7] hover:border-[#22c55e]'
            }`}
          >
            <Palette className="w-4 h-4 shrink-0" />
          </button>

          {/* 3. SPECIAL ROADS MANAGER */}
          {currentHasMap && (
            <button
              type="button"
              data-testid="toolbar-special-roads-btn"
              onClick={() => {
                setOpenRightPanel(null);
                setIsSpecialRoadsOpen(true);
              }}
              aria-label="Waddooyin Gaar ah (Special Roads)"
              title="Waddooyin Gaar ah (Special Roads)"
              className={`relative w-9 h-9 sm:w-10 sm:h-10 rounded-xl border shadow-md flex items-center justify-center active:scale-95 transition-all cursor-pointer ${
                isSpecialRoadsOpen
                  ? 'bg-amber-500 border-amber-400 text-[#060d18]'
                  : isPaperMode
                  ? 'bg-white/95 border-slate-300 text-amber-700 hover:border-amber-600'
                  : 'bg-[#0a1220]/92 hover:bg-[#111b2e] border-[#223250] text-amber-400 hover:border-amber-400'
              }`}
            >
              <Route className="w-4 h-4 shrink-0" />
              {(subdivisionState.specialRoads || subdivisionState.params?.specialRoads || []).length >
                0 && (
                <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-[#060d18] text-[9.5px] font-black flex items-center justify-center shadow">
                  {
                    (subdivisionState.specialRoads || subdivisionState.params?.specialRoads || [])
                      .length
                  }
                </span>
              )}
            </button>
          )}

          {/* COMPACT VIEWPORT-SAFE FLOATING POPOVER WINDOW (Never clips or obscures map/app layout) */}
          {openRightPanel !== null && (
            <>
              <div
                onClick={() => setOpenRightPanel(null)}
                className="fixed inset-0 z-[85] bg-black/25 lg:bg-transparent"
                aria-hidden="true"
              />
              <div
                className={`fixed right-2.5 top-[106px] lg:right-14 lg:top-[132px] z-[90] w-[min(296px,calc(100vw-1.25rem))] max-h-[calc(100dvh-11.25rem)] lg:max-h-[calc(100dvh-9.5rem)] flex flex-col overflow-hidden rounded-2xl border shadow-2xl ${
                  isPaperMode
                    ? 'bg-white/98 border-slate-300 text-slate-900'
                    : 'bg-[#0a1220]/97 backdrop-blur-md border-[#223250] text-[#e8eef7]'
                }`}
              >
                {/* Sticky Compact Panel Header */}
                <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-current/10 shrink-0">
                  <div className="inline-flex items-center gap-1.5 text-xs font-extrabold truncate">
                    {openRightPanel === 'layers' && (
                      <>
                        <Layers className="w-3.5 h-3.5 text-[#22c55e] shrink-0" />
                        <span className="truncate">Lakabyada Khariidadda</span>
                      </>
                    )}
                    {openRightPanel === 'legends' && (
                      <>
                        <Palette className="w-3.5 h-3.5 text-[#22c55e] shrink-0" />
                        <span className="truncate">Muuqaalka &amp; Sumadaha</span>
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setOpenRightPanel(null)}
                    aria-label="Xidh daaqadda"
                    className="h-7 w-7 rounded-lg flex items-center justify-center opacity-80 hover:opacity-100 hover:bg-current/10 cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Scrollable Compact Panel Body */}
                <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-2.5 space-y-2.5">
                {/* ==================== PANEL 0: QALABKA XULASHADA (COMPACT ICON TOOLS) ==================== */}
                {openRightPanel === 'selection' && (
                  <div className="space-y-2.5 text-xs">
                    {/* Target Layer Selector: Plots vs Blocks */}
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setSelectionTarget('plots')}
                        className={`min-h-[34px] rounded-xl border px-2 py-1 text-[11px] font-extrabold transition-colors cursor-pointer ${
                          selectionTarget === 'plots'
                            ? 'bg-[#facc15] border-[#facc15] text-[#060d18]'
                            : isPaperMode
                            ? 'bg-slate-100 border-slate-300 text-slate-700 hover:bg-slate-200'
                            : 'bg-[#111b2e] border-[#223250] text-[#a9b8d0] hover:text-[#e8eef7]'
                        }`}
                      >
                        Plots
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectionTarget('blocks')}
                        className={`min-h-[34px] rounded-xl border px-2 py-1 text-[11px] font-extrabold transition-colors cursor-pointer ${
                          selectionTarget === 'blocks'
                            ? 'bg-[#facc15] border-[#facc15] text-[#060d18]'
                            : isPaperMode
                            ? 'bg-slate-100 border-slate-300 text-slate-700 hover:bg-slate-200'
                            : 'bg-[#111b2e] border-[#223250] text-[#a9b8d0] hover:text-[#e8eef7]'
                        }`}
                      >
                        Blocks
                      </button>
                    </div>

                    {/* 3 Icon-Only Selection Tools: Geesoole | Gacan-ku-sawir | Wareeg */}
                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        title="Geesoole (Polygon)"
                        aria-label="Geesoole (Polygon)"
                        onClick={() => {
                          resetActiveDrawingShapes();
                          setActiveMapTool((prev) =>
                            prev === 'map_select_polygon'
                              ? 'inspect'
                              : 'map_select_polygon'
                          );
                          setOpenRightPanel(null);
                        }}
                        className={`h-11 rounded-xl border flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
                          activeMapTool === 'map_select_polygon'
                            ? 'bg-[#facc15] border-[#facc15] text-[#060d18]'
                            : isPaperMode
                            ? 'bg-white border-slate-300 text-slate-800 hover:border-amber-500'
                            : 'bg-[#111b2e] border-[#223250] text-[#e8eef7] hover:border-[#facc15]'
                        }`}
                      >
                        <Pentagon className="w-4 h-4 shrink-0" />
                        <span className="text-[9.5px] font-bold">Geesoole</span>
                      </button>

                      <button
                        type="button"
                        title="Gacan-ku-sawir (Lasso)"
                        aria-label="Gacan-ku-sawir (Lasso)"
                        onClick={() => {
                          resetActiveDrawingShapes();
                          setActiveMapTool((prev) =>
                            prev === 'map_select_freehand'
                              ? 'inspect'
                              : 'map_select_freehand'
                          );
                          setOpenRightPanel(null);
                        }}
                        className={`h-11 rounded-xl border flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
                          activeMapTool === 'map_select_freehand'
                            ? 'bg-[#facc15] border-[#facc15] text-[#060d18]'
                            : isPaperMode
                            ? 'bg-white border-slate-300 text-slate-800 hover:border-amber-500'
                            : 'bg-[#111b2e] border-[#223250] text-[#e8eef7] hover:border-[#facc15]'
                        }`}
                      >
                        <Lasso className="w-4 h-4 shrink-0" />
                        <span className="text-[9.5px] font-bold">Sawir</span>
                      </button>

                      <button
                        type="button"
                        title="Wareeg (Radius)"
                        aria-label="Wareeg (Radius)"
                        onClick={() => {
                          resetActiveDrawingShapes();
                          setActiveMapTool((prev) =>
                            prev === 'map_select_radius'
                              ? 'inspect'
                              : 'map_select_radius'
                          );
                          setOpenRightPanel(null);
                        }}
                        className={`h-11 rounded-xl border flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
                          activeMapTool === 'map_select_radius'
                            ? 'bg-[#facc15] border-[#facc15] text-[#060d18]'
                            : isPaperMode
                            ? 'bg-white border-slate-300 text-slate-800 hover:border-amber-500'
                            : 'bg-[#111b2e] border-[#223250] text-[#e8eef7] hover:border-[#facc15]'
                        }`}
                      >
                        <CircleDot className="w-4 h-4 shrink-0" />
                        <span className="text-[9.5px] font-bold">Wareeg</span>
                      </button>
                    </div>

                    {/* Compact Radius Input */}
                    <div className="flex items-center justify-between gap-2 px-1">
                      <span className="text-[11px] opacity-80">Wareegga (mitir):</span>
                      <div className="inline-flex items-center gap-1">
                        <input
                          type="number"
                          min={5}
                          max={5000}
                          step={5}
                          value={defaultRadiusM}
                          onChange={(ev) => setDefaultRadiusM(ev.target.value)}
                          aria-label="Wareegga mitir"
                          className={`w-16 min-h-[30px] rounded-lg border px-2 py-0.5 text-xs font-bold text-right tabular-nums ${
                            isPaperMode
                              ? 'bg-slate-50 border-slate-300 text-slate-900'
                              : 'bg-[#060d18] border-[#223250] text-[#e8eef7]'
                          }`}
                        />
                        <span className="text-[11px] font-bold opacity-80">m</span>
                      </div>
                    </div>

                    {/* Selected Features Count Summary + Nadiifi Xulashada */}
                    <div
                      className={`rounded-xl border p-2.5 space-y-1.5 ${
                        isPaperMode
                          ? 'bg-slate-50 border-slate-200'
                          : 'bg-[#060d18] border-[#223250]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold opacity-85">
                          La xushay:
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-[#facc15]/20 border border-[#facc15]/50 text-[#facc15] font-black text-[11px] tabular-nums">
                          {totalSelectedFeaturesCount}
                        </span>
                      </div>

                      {totalSelectedFeaturesCount > 0 && (
                        <div className="flex items-center justify-between text-[10.5px] opacity-80 tabular-nums">
                          <span>
                            {selectedPlotIds.size > 0
                              ? `Plots: ${selectedPlotIds.size}`
                              : ''}
                            {selectedPlotIds.size > 0 && selectedBlockIds.size > 0
                              ? ' · '
                              : ''}
                            {selectedBlockIds.size > 0
                              ? `Blocks: ${selectedBlockIds.size}`
                              : ''}
                          </span>
                          {selectedFeaturesAreaSqM > 0 && (
                            <span className="font-bold">
                              {Math.round(selectedFeaturesAreaSqM).toLocaleString()} m²
                            </span>
                          )}
                        </div>
                      )}

                      <button
                        type="button"
                        disabled={
                          totalSelectedFeaturesCount === 0 &&
                          activeMapTool !== 'map_select_polygon' &&
                          activeMapTool !== 'map_select_freehand' &&
                          activeMapTool !== 'map_select_radius'
                        }
                        onClick={() => {
                          handleClearSelection();
                          if (
                            activeMapTool === 'map_select_polygon' ||
                            activeMapTool === 'map_select_freehand' ||
                            activeMapTool === 'map_select_radius'
                          ) {
                            setActiveMapTool('inspect');
                          }
                        }}
                        className={`w-full min-h-[34px] rounded-xl border px-2.5 py-1 font-extrabold text-[11px] inline-flex items-center justify-center gap-1.5 transition-colors ${
                          totalSelectedFeaturesCount > 0 ||
                          activeMapTool === 'map_select_polygon' ||
                          activeMapTool === 'map_select_freehand' ||
                          activeMapTool === 'map_select_radius'
                            ? 'bg-rose-500/20 hover:bg-rose-500/30 border-rose-400/50 text-rose-300 cursor-pointer'
                            : 'opacity-40 border-current/15 cursor-not-allowed'
                        }`}
                      >
                        <Trash2 className="w-3.5 h-3.5 shrink-0" />
                        <span>Nadiifi Xulashada</span>
                      </button>
                    </div>
                  </div>
                )}

              {/* ==================== PANEL 1: NOOCYADA KHARIIRADA (BASEMAPS) ==================== */}
              {openRightPanel === 'layers' && (
                <div className="space-y-3 text-xs">
                  {/* Basemap Switcher with Google Satellite */}
                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-bold opacity-75">
                      Nooca Khariidadda:
                    </span>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setBasemapMode('google_satellite')}
                        className={`col-span-2 min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-extrabold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                          basemapMode === 'google_satellite'
                            ? 'bg-[#22C55E] text-[#05130B]'
                            : isPaperMode
                            ? 'bg-slate-100 text-slate-800 hover:bg-slate-200'
                            : 'bg-[#0F1B2D] border border-[#243449] text-[#F8FAFC] hover:border-[#22C55E]'
                        }`}
                      >
                        <Satellite className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">Google Satellite (Asalka)</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setBasemapMode('satellite')}
                        className={`min-h-[32px] px-2 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                          basemapMode === 'satellite'
                            ? 'bg-[#22C55E] text-[#05130B]'
                            : isPaperMode
                            ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                            : 'bg-[#0F1B2D] border border-[#243449] text-[#94A3B8] hover:text-[#F8FAFC]'
                        }`}
                      >
                        <Satellite className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">Esri Satellite</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setBasemapMode('osm')}
                        className={`min-h-[32px] px-2 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                          basemapMode === 'osm'
                            ? 'bg-[#22C55E] text-[#05130B]'
                            : isPaperMode
                            ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                            : 'bg-[#0F1B2D] border border-[#243449] text-[#94A3B8] hover:text-[#F8FAFC]'
                        }`}
                      >
                        <Globe className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">Waddooyin</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setBasemapMode('topographic')}
                        className={`min-h-[32px] px-2 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                          basemapMode === 'topographic'
                            ? 'bg-[#22C55E] text-[#05130B]'
                            : isPaperMode
                            ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                            : 'bg-[#0F1B2D] border border-[#243449] text-[#94A3B8] hover:text-[#F8FAFC]'
                        }`}
                      >
                        <Mountain className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">Topographic</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setBasemapMode('paper_pdf')}
                        className={`min-h-[32px] px-2 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                          basemapMode === 'paper_pdf'
                            ? 'bg-[#111827] text-white'
                            : isPaperMode
                            ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                            : 'bg-[#0F1B2D] border border-[#243449] text-[#94A3B8] hover:text-[#F8FAFC]'
                        }`}
                      >
                        <FileText className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">Warqad</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setBasemapMode('offline_vector')}
                        className={`min-h-[32px] px-2 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                          basemapMode === 'offline_vector'
                            ? 'bg-[#22C55E] text-[#05130B]'
                            : isPaperMode
                            ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                            : 'bg-[#0F1B2D] border border-[#243449] text-[#94A3B8] hover:text-[#F8FAFC]'
                        }`}
                      >
                        <WifiOff className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">Bilaa Khad</span>
                      </button>
                    </div>

                    {(basemapMode === 'google_satellite' || basemapMode === 'satellite') && (
                      <label className="pt-1.5 flex items-center justify-between gap-2 text-[11px] font-semibold cursor-pointer select-none">
                        <span>Magacyada Goobaha (Hybrid)</span>
                        <input
                          type="checkbox"
                          checked={showHybridLabels}
                          onChange={(e) => setShowHybridLabels(e.target.checked)}
                          className="w-3.5 h-3.5 rounded accent-[#22C55E] cursor-pointer shrink-0"
                        />
                      </label>
                    )}

                    <div className="mt-2 rounded-xl border border-current/10 p-2 space-y-2">
                      <div className="font-semibold text-[10px]">Qaababka Muuqaalka (Presets)</div>
                      <div className="grid grid-cols-3 gap-1">
                        <button type="button" onClick={() => applyMapAppearancePreset('natural')} className="rounded-md border border-current/15 px-1.5 py-1.5 text-[9px] font-semibold">Natural</button>
                        <button type="button" onClick={() => applyMapAppearancePreset('satellite_terrain')} className="rounded-md border border-current/15 px-1.5 py-1.5 text-[9px] font-semibold">Satellite + Terrain</button>
                        <button type="button" onClick={() => applyMapAppearancePreset('relief')} className="rounded-md border border-current/15 px-1.5 py-1.5 text-[9px] font-semibold">Relief</button>
                      </div>
                      <div className="font-semibold text-[10px]">Muuqaalka Basemap-ka</div>
                      {([['brightness', 'Iftiinka', basemapBrightness], ['contrast', 'Kala-duwanaanshaha', basemapContrast], ['saturation', 'Dheregsanaanta midabka', basemapSaturation]] as const).map(([kind, label, value]) => (
                        <label key={kind} className="block space-y-0.5">
                          <span className="flex justify-between text-[10px]"><span>{label}</span><span className="tabular-nums">{value}%</span></span>
                          <input type="range" min="0" max="200" step="5" value={value} onChange={(e) => updateBasemapFilter(kind, Number(e.target.value))} className="w-full accent-[#22C55E]" />
                        </label>
                      ))}
                      <button type="button" onClick={() => { updateBasemapFilter('brightness', 100); updateBasemapFilter('contrast', 100); updateBasemapFilter('saturation', 100); }} className="text-[10px] underline opacity-75">Dib ugu celi 100%</button>
                    </div>

                    <div className="mt-2 rounded-xl border border-current/10 p-2 space-y-2">
                      <label className="flex items-center justify-between gap-2 cursor-pointer font-semibold">
                        <span className="inline-flex items-center gap-1.5"><Mountain className="w-3.5 h-3.5" /> Topographic overlay</span>
                        <input type="checkbox" checked={topographicOverlayEnabled} onChange={(e) => updateTopographicOverlay(e.target.checked)} className="w-3.5 h-3.5 accent-[#22C55E]" />
                      </label>
                      <div className={`space-y-1 ${topographicOverlayEnabled ? '' : 'opacity-40'}`}>
                        <div className="flex items-center justify-between text-[10px]"><span>Hufnaanta Topographic</span><span className="tabular-nums">{topographicOverlayOpacity}%</span></div>
                        <input type="range" min="0" max="100" step="5" value={topographicOverlayOpacity} disabled={!topographicOverlayEnabled} onChange={(e) => updateTopographicOpacity(Number(e.target.value))} className="w-full accent-[#22C55E]" />
                      </div>
                    </div>

                    <div className="mt-2 rounded-xl border border-current/10 p-2 space-y-2">
                      <label className="flex items-center justify-between gap-2 cursor-pointer font-semibold">
                        <span className="inline-flex items-center gap-1.5"><Mountain className="w-3.5 h-3.5" /> Hillshade (Esri)</span>
                        <input type="checkbox" checked={hillshadeEnabled} onChange={(e) => updateHillshadeEnabled(e.target.checked)} className="w-3.5 h-3.5 accent-[#22C55E]" />
                      </label>
                      <div className={`space-y-1 ${hillshadeEnabled ? '' : 'opacity-40'}`}>
                        <label className="block text-[10px]">Habka Isku-darka (Blend)</label>
                        <select value={hillshadeBlendMode} disabled={!hillshadeEnabled} onChange={(e) => updateHillshadeBlendMode(e.target.value as HillshadeBlendMode)} className={`w-full rounded-md border px-2 py-1 text-[10px] ${isPaperMode ? 'bg-white border-slate-300 text-slate-900' : 'bg-[#0F1B2D] border-[#243449] text-[#F8FAFC]'}`}>
                          <option value="multiply">Multiply — muuqaalka terrain</option>
                          <option value="normal">Normal</option>
                          <option value="overlay">Overlay</option>
                          <option value="soft-light">Soft Light</option>
                          <option value="screen">Screen</option>
                          <option value="darken">Darken</option>
                          <option value="lighten">Lighten</option>
                        </select>
                        <div className="flex items-center justify-between text-[10px]"><span>Hufnaanta Hillshade</span><span className="tabular-nums">{hillshadeOpacity}%</span></div>
                        <input type="range" min="0" max="100" step="5" value={hillshadeOpacity} disabled={!hillshadeEnabled} onChange={(e) => updateHillshadeOpacity(Number(e.target.value))} className="w-full accent-[#22C55E]" />
                      </div>
                      <p className="text-[9px] opacity-65 leading-snug">Hillshade waa muuqaalka hadhka buuraha; ma aha DEM elevation raw. Xogta waxaa bixiya Esri.</p>

                      <div className="mt-2 border-t border-current/10 pt-2 space-y-2">
                        <div className="text-[10px] font-bold opacity-75">Offline raster archives (PMTiles)</div>
                        <input
                          ref={pmtilesFileInputRef}
                          type="file"
                          accept=".pmtiles,application/vnd.pmtiles"
                          className="hidden"
                          onChange={handlePmtilesImport}
                        />
                        <button
                          type="button"
                          onClick={() => pmtilesFileInputRef.current?.click()}
                          disabled={pmtilesImporting || !pmtilesArchivesLoaded}
                          className="w-full rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-2 text-[10px] font-semibold text-left disabled:opacity-50"
                        >
                          {!pmtilesArchivesLoaded ? 'Kaydka PMTiles waa la akhrinayaa…' : pmtilesImporting ? 'PMTiles waa la import-gareynayaa…' : 'Import garee PMTiles raster file'}
                        </button>
                        {pmtilesImportStatus && <p className="text-[9px] opacity-75">{pmtilesImportStatus}</p>}
                        <p className="text-[9px] opacity-60">Waxay taageertaa raster PNG/JPEG/WebP/AVIF oo keliya. Vector MVT looma furayo si aan MapLibre labaad loogu darin.</p>
                        <p className="text-[9px] opacity-60">Kaydka PMTiles: {pmtilesStorageStats.count} archive · {(pmtilesStorageStats.bytes / (1024 * 1024)).toFixed(1)} MB / 1 GB.</p>
                        {pmtilesArchives.map((archive, archiveIndex) => (
                          <div key={archive.id} className="rounded-lg border border-current/10 p-2 space-y-1.5">
                            <div className="flex items-start gap-2">
                              <input
                                type="checkbox"
                                checked={pmtilesVisibility[archive.id] !== false}
                                onChange={(e) => setPmtilesVisibility((previous) => ({ ...previous, [archive.id]: e.target.checked }))}
                                className="mt-0.5 h-3.5 w-3.5 accent-[#22C55E]"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-[10px] font-semibold">{archive.name}</div>
                                <div className="text-[9px] opacity-60">{(archive.size / (1024 * 1024)).toFixed(1)} MB · z{archive.minZoom}–{archive.maxZoom} · {archive.tileFormat.toUpperCase()}</div>
                              </div>
                              <span className="inline-flex items-center gap-0.5">
                                <button type="button" aria-label="Kor u qaad raster archive" disabled={archiveIndex === 0} onClick={() => movePmtilesArchive(archive.id, -1)} className="rounded p-1 disabled:opacity-25"><ArrowUp className="h-3 w-3" /></button>
                                <button type="button" aria-label="Hoos u dhig raster archive" disabled={archiveIndex === pmtilesArchives.length - 1} onClick={() => movePmtilesArchive(archive.id, 1)} className="rounded p-1 disabled:opacity-25"><ArrowDown className="h-3 w-3" /></button>
                                <button type="button" onClick={() => void removePmtilesArchive(archive)} className="rounded px-1.5 py-1 text-[9px] text-rose-500">Ka saar</button>
                              </span>
                            </div>
                            <div className="flex items-center justify-between text-[9px]">
                              <span>Opacity</span><span className="tabular-nums">{pmtilesOpacity[archive.id] ?? 85}%</span>
                            </div>
                            <input
                              type="range"
                              min="0"
                              max="100"
                              step="5"
                              value={pmtilesOpacity[archive.id] ?? 85}
                              onChange={(e) => setPmtilesOpacity((previous) => ({ ...previous, [archive.id]: Number(e.target.value) }))}
                              className="w-full accent-[#22C55E]"
                            />
                            {!archive.attribution && <p className="text-[9px] text-amber-500">Archive-ku ma sido attribution; hubi shatiga iyo isha xogta ka hor isticmaalka.</p>}
                          </div>
                        ))}
                        <div className="text-[9px] opacity-50">PMTiles: raster archives waxaa lagu kaydiyaa qalabka (IndexedDB); xadka hal archive waa 512 MB.</div>
                      </div>

                      <div className="mt-2 border-t border-current/10 pt-2 space-y-2">
                        <div className="text-[10px] font-bold opacity-75">Offline Region Packages</div>
                        <p className="text-[9px] opacity-65">Kaydi aagga khariidadda hadda muuqda, zoom-yada iyo layers-ka aad doorato.</p>
                        <label className="block space-y-1 text-[10px]"><span>Magaca package-ka</span>
                          <input value={offlineRegionName} onChange={(e) => setOfflineRegionName(e.target.value)} disabled={offlineRegionBusy} className={`w-full rounded-md border px-2 py-1.5 ${isPaperMode ? 'bg-white border-slate-300 text-slate-900' : 'bg-[#0F1B2D] border-[#243449] text-white'}`} />
                        </label>
                        <div className="grid grid-cols-2 gap-2">
                          <label className="space-y-1 text-[10px]"><span>Zoom min</span>
                            <select value={offlineRegionMinZoom} disabled={offlineRegionBusy} onChange={(e) => { setOfflineRegionMinZoom(Number(e.target.value)); setOfflineRegionPlan(null); }} className="w-full rounded-md border border-current/20 bg-transparent px-2 py-1.5">
                              {Array.from({ length: 19 }, (_, index) => <option key={index} value={index}>{index}</option>)}
                            </select>
                          </label>
                          <label className="space-y-1 text-[10px]"><span>Zoom max</span>
                            <select value={offlineRegionMaxZoom} disabled={offlineRegionBusy} onChange={(e) => { setOfflineRegionMaxZoom(Number(e.target.value)); setOfflineRegionPlan(null); }} className="w-full rounded-md border border-current/20 bg-transparent px-2 py-1.5">
                              {Array.from({ length: 19 }, (_, index) => <option key={index} value={index}>{index}</option>)}
                            </select>
                          </label>
                        </div>
                        <div className="space-y-1.5">
                          {OFFLINE_REGION_TILE_SOURCES.map((source) => (
                            <label key={source.id} className="flex items-center gap-2 text-[10px] cursor-pointer">
                              <input type="checkbox" checked={offlineRegionSourceIds.includes(source.id)} disabled={offlineRegionBusy} onChange={(e) => {
                                setOfflineRegionSourceIds((previous) => e.target.checked ? [...previous, source.id] : previous.filter((id) => id !== source.id));
                                setOfflineRegionPlan(null);
                              }} className="h-3.5 w-3.5 accent-[#22C55E]" />
                              <span>{source.name}</span>
                            </label>
                          ))}
                        </div>
                        <button type="button" onClick={prepareOfflineRegionPlan} disabled={offlineRegionBusy} className="w-full rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-2 text-[10px] font-semibold text-left disabled:opacity-50">Qiyaas tiles-ka iyo booska kaydka</button>
                        {offlineRegionPlan && (
                          <div className="rounded-lg border border-current/15 p-2 text-[9px] space-y-1">
                            <div className="flex justify-between"><span>Tirada tiles-ka</span><strong className="tabular-nums">{offlineRegionPlan.totalTiles.toLocaleString()}</strong></div>
                            <div className="flex justify-between"><span>Qiyaasta kaydka</span><strong>{formatOfflineBytes(offlineRegionPlan.estimatedBytes)}</strong></div>
                            <div className="flex justify-between"><span>Zoom</span><strong>{offlineRegionPlan.minZoom}–{offlineRegionPlan.maxZoom}</strong></div>
                            <p className="opacity-65">Qiyaastu waa ku dhowaad; cabbirka dhabta ahi wuu kala duwanaan karaa.</p>
                            <button type="button" onClick={() => void startOfflineRegionDownload()} disabled={offlineRegionBusy || !offlineRegionName.trim()} className="w-full rounded-md bg-emerald-500 px-2 py-2 font-bold text-[#052e16] disabled:opacity-50">Bilow soo dejinta offline</button>
                          </div>
                        )}
                        {offlineRegionBusy && (
                          <div className="rounded-lg border border-emerald-500/30 p-2 space-y-2 text-[9px]">
                            <div className="flex justify-between"><span>{offlineRegionProgress?.currentSource || 'Soo dejin…'}</span><strong>{offlineRegionProgress?.completedTiles ?? 0}/{offlineRegionProgress?.totalTiles ?? 0}</strong></div>
                            <div className="h-1.5 overflow-hidden rounded-full bg-current/10"><div className="h-full bg-emerald-500" style={{ width: `${Math.min(100, ((offlineRegionProgress?.completedTiles ?? 0) / Math.max(1, offlineRegionProgress?.totalTiles ?? 1)) * 100)}%` }} /></div>
                            <button type="button" onClick={cancelOfflineRegionDownload} className="w-full rounded-md border border-rose-500/40 px-2 py-1.5 text-rose-500">Jooji soo dejinta</button>
                          </div>
                        )}
                        {offlineRegionStatus && <p className="text-[9px] opacity-75">{offlineRegionStatus}</p>}
                        <p className="text-[9px] opacity-60">Kaydka: {offlineRegionStorage.count} package · {formatOfflineBytes(offlineRegionStorage.bytes)} / {formatOfflineBytes(OFFLINE_REGION_MAX_TOTAL_BYTES)} guud · {offlineRegionStorage.tileCount.toLocaleString()} tiles. Xadka package kasta: 300 MB / 10,000 tiles.</p>
                        {offlineRegionPendingPackages.map((item) => (
                          <div key={item.id} className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 p-2 text-[9px]">
                            <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{item.name}</span><span className="block opacity-60">{item.downloadedTiles.toLocaleString()}/{item.totalTiles.toLocaleString()} tiles · {formatOfflineBytes(item.storedBytes)} · {item.status === 'downloading' ? 'Soo dejin hakad gashay' : 'La hakiyey'}</span></span>
                            <button type="button" disabled={offlineRegionBusy} onClick={() => void resumeOfflineRegionDownload(item)} className="shrink-0 rounded bg-emerald-600/15 px-2 py-1 text-emerald-600 disabled:opacity-40">Sii wad</button>
                            <button type="button" onClick={() => void removeOfflineRegionPackage(item)} className="shrink-0 rounded px-1.5 py-1 text-rose-500">Ka saar</button>
                          </div>
                        ))}
                        {offlineRegionPackages.map((item) => (
                          <div key={item.id} className="rounded-lg border border-current/10 p-2 text-[9px] space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <label className="flex min-w-0 items-center gap-2">
                                <input type="checkbox" checked={offlineRegionVisibility[item.id] !== false} onChange={(e) => setOfflineRegionVisibility((previous) => ({ ...previous, [item.id]: e.target.checked }))} className="h-3.5 w-3.5 accent-[#22C55E]" />
                                <span className="min-w-0"><span className="block truncate font-semibold">{item.name}</span><span className="block opacity-60">{formatOfflineBytes(item.storedBytes)} · {item.downloadedTiles.toLocaleString()} tiles · z{item.minZoom}–{item.maxZoom}</span></span>
                              </label>
                              <div className="flex shrink-0 items-center gap-1">
                                <button type="button" onClick={() => moveOfflineRegionPackage(item.id, -1)} disabled={offlineRegionOrder.indexOf(item.id) <= 0} className="rounded p-1 disabled:opacity-25" aria-label={`Kor u qaad ${item.name}`}><ArrowUp size={12} /></button>
                                <button type="button" onClick={() => moveOfflineRegionPackage(item.id, 1)} disabled={offlineRegionOrder.indexOf(item.id) === offlineRegionPackages.length - 1} className="rounded p-1 disabled:opacity-25" aria-label={`Hoos u dhig ${item.name}`}><ArrowDown size={12} /></button>
                                <button type="button" onClick={() => void removeOfflineRegionPackage(item)} className="rounded px-1.5 py-1 text-rose-500">Ka saar</button>
                              </div>
                            </div>
                            <label className="flex items-center gap-2 text-[9px] opacity-80">
                              <span className="w-16 shrink-0">Opacity</span>
                              <input
                                type="range"
                                min="0"
                                max="100"
                                step="5"
                                value={offlineRegionOpacity[item.id] ?? 100}
                                onChange={(e) => setOfflineRegionOpacity((previous) => ({ ...previous, [item.id]: Number(e.target.value) }))}
                                disabled={offlineRegionVisibility[item.id] === false}
                                className="min-w-0 flex-1 accent-[#22C55E] disabled:opacity-40"
                                aria-label={`Opacity ${item.name}`}
                              />
                              <span className="w-8 text-right tabular-nums">{offlineRegionOpacity[item.id] ?? 100}%</span>
                            </label>
                          </div>
                        ))}
                        <p className="text-[9px] opacity-55">IndexedDB ayuu ku kaydsan yahay. Ka hor isticmaalka offline, hubi shuruudaha adeegga tile source kasta; qaar waxay xaddidaan bulk downloads.</p>
                      </div>

                      <div className="mt-2 border-t border-current/10 pt-2 space-y-2">
                        <div className="text-[10px] font-bold opacity-75">DEM terrain layers</div>
                        <label className="flex items-center justify-between gap-2 text-[10px] cursor-pointer">
                          <span>DEM-derived Hillshade</span>
                          <input type="checkbox" checked={demHillshadeVisible} onChange={(e) => setDemHillshadeVisible(e.target.checked)} className="w-3.5 h-3.5 accent-[#22C55E]" />
                        </label>
                        <label className="flex items-center justify-between gap-2 text-[10px] cursor-pointer">
                          <span>Slope (jiirada)</span>
                          <input type="checkbox" checked={demSlopeVisible} onChange={(e) => { setDemSlopeVisible(e.target.checked); if (e.target.checked) setDemAspectVisible(false); }} className="w-3.5 h-3.5 accent-[#22C55E]" />
                        </label>
                        <label className="flex items-center justify-between gap-2 text-[10px] cursor-pointer">
                          <span>Aspect (jihada jiirada)</span>
                          <input type="checkbox" checked={demAspectVisible} onChange={(e) => { setDemAspectVisible(e.target.checked); if (e.target.checked) setDemSlopeVisible(false); }} className="w-3.5 h-3.5 accent-[#22C55E]" />
                        </label>
                        <label className="flex items-center justify-between gap-2 text-[10px] cursor-pointer">
                          <span>DEM Contours</span>
                          <input type="checkbox" checked={demContoursVisible} onChange={(e) => setDemContoursVisible(e.target.checked)} className="w-3.5 h-3.5 accent-[#22C55E]" />
                        </label>
                        {demContoursVisible && (
                          <label className="flex items-center justify-between gap-2 text-[10px]">
                            <span>Contour interval (m)</span>
                            <select value={demContourInterval} onChange={(e) => setDemContourInterval(Number(e.target.value))} className="rounded bg-black/10 px-2 py-1">
                              <option value={5}>5 m</option><option value={10}>10 m</option><option value={20}>20 m</option><option value={50}>50 m</option><option value={100}>100 m</option>
                            </select>
                          </label>
                        )}
                        <p className="text-[9px] opacity-65">Lakabyadani waxay daboolayaan DEM tiles-ka muuqda (ugu badnaan 12 tile mar kasta); dhaqaaji ama zoom garee map-ka si loo cusboonaysiiyo.</p>
                      </div>
                      <div className="mt-2 border-t border-current/10 pt-2 space-y-2">
                        <button
                          type="button"
                          onClick={() => void cacheVisibleDemArea()}
                          disabled={demCacheProgress?.status === 'running'}
                          className="w-full rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-2 text-[10px] font-semibold text-left disabled:opacity-50"
                        >
                          {demCacheProgress?.status === 'running'
                            ? `DEM offline cache: ${demCacheProgress.completed}/${demCacheProgress.total}`
                            : 'Kaydi DEM area-da muuqda (offline)'}
                        </button>
                        {demCacheProgress && (
                          <p className={`text-[9px] ${demCacheProgress.status === 'error' ? 'text-amber-500' : 'opacity-70'}`}>
                            {demCacheProgress.status === 'running'
                              ? `Kaydin socota: ${demCacheProgress.completed}/${demCacheProgress.total} tiles`
                              : demCacheProgress.message}
                          </p>
                        )}
                        <p className="text-[9px] opacity-60">Waxay kaydisaa DEM tiles-ka aagga hadda muuqda oo keliya. Kaydka IndexedDB wuxuu leeyahay xad 96 MB / 400 tiles; browser-ku wuxuu xadidi karaa kaydinta.</p>
                        <p className="text-[9px] opacity-55">DEM source: AWS Terrain Tiles (Terrarium); source-specific attribution/terms apply.</p>
                        <div className="flex items-center justify-between gap-2 text-[9px] opacity-75">
                          <span>DEM cache: {demCacheStats.tileCount} tiles · {(demCacheStats.bytes / (1024 * 1024)).toFixed(1)} MB / 96 MB</span>
                          <button type="button" onClick={() => void clearDemCache()} disabled={demCacheClearing || demCacheStats.tileCount === 0} className="underline disabled:opacity-30">
                            {demCacheClearing ? 'Nadiifin…' : 'Nadiifi'}
                          </button>
                        </div>
                        <label className="flex items-center justify-between gap-2 cursor-pointer font-semibold">
                          <span>DEM — Akhri joogga meesha la taabto</span>
                          <input type="checkbox" checked={demIdentifyEnabled} onChange={(e) => updateDemIdentifyEnabled(e.target.checked)} className="w-3.5 h-3.5 accent-[#22C55E]" />
                        </label>
                        <p className="text-[10px] opacity-70">Taabo khariidadda si aad u hesho qiyaasta joogga (mitir). Xogta Terrarium waxaa la soo dejinayaa marka loo baahdo.</p>
                        {demIdentifyResult && (
                          <div className="rounded-lg bg-black/10 p-2 text-[10px] space-y-1">
                            {demIdentifyResult.status === 'loading' && <span>DEM waa la akhrinayaa…</span>}
                            {demIdentifyResult.status === 'ready' && <>
                              <div className="font-bold text-emerald-500">Joogga: {demIdentifyResult.elevation.toFixed(1)} m</div>
                              <div className="tabular-nums opacity-75">{demIdentifyResult.lat.toFixed(6)}, {demIdentifyResult.lng.toFixed(6)} · DEM z{demIdentifyResult.zoom}</div>
                            </>}
                            {(demIdentifyResult.status === 'nodata' || demIdentifyResult.status === 'error') && <span className="text-amber-500">{demIdentifyResult.message}</span>}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="mt-2 rounded-xl border border-current/10 p-2 space-y-1.5">
                      <div className="text-[10px] font-bold opacity-75">Kala hormarinta lakabyada raster-ka</div>
                      {rasterOverlayOrder.map((key, index) => {
                        const label = key === 'topographic' ? 'Topographic' : 'Hillshade';
                        const enabled = key === 'topographic' ? topographicOverlayEnabled : hillshadeEnabled;
                        return (
                          <div key={key} className="flex items-center justify-between gap-2 text-[10px]">
                            <span className={enabled ? 'font-semibold' : 'opacity-45'}>{index + 1}. {label}</span>
                            <span className="inline-flex items-center gap-1">
                              <button type="button" aria-label={`Kor u qaad ${label}`} disabled={index === 0} onClick={() => moveRasterOverlay(key, -1)} className="rounded border border-current/15 p-1 disabled:opacity-25"><ArrowUp className="w-3 h-3" /></button>
                              <button type="button" aria-label={`Hoos u dhig ${label}`} disabled={index === rasterOverlayOrder.length - 1} onClick={() => moveRasterOverlay(key, 1)} className="rounded border border-current/15 p-1 disabled:opacity-25"><ArrowDown className="w-3 h-3" /></button>
                            </span>
                          </div>
                        );
                      })}
                      <p className="text-[9px] opacity-60">Kala hormarintu waxay beddeshaa lakabka kore iyo kan hoose marka labaduba muuqdaan.</p>
                    </div>

                    {basemapMode === 'google_satellite' && (
                      <p className="text-[10px] opacity-70 leading-snug">
                        Khariidadda Google Satellite waxay toos ugu xidhan tahay sawirrada dayax-gacmeedka Google Maps.
                      </p>
                    )}
                  </div>

                  {/* Quick Jump to Region / City */}
                  <div className="pt-2 border-t border-current/10">
                    <label className="block text-[10.5px] font-semibold opacity-75 mb-1">
                      U Bood Gobol / Deegaan:
                    </label>
                    <select
                      defaultValue=""
                      onChange={(e) => {
                        const idx = Number(e.target.value);
                        const loc = SOMALI_MAP_LOCATIONS[idx];
                        if (loc) {
                          if (basemapMode === 'paper_pdf') setBasemapMode('google_satellite');
                          leafletMapRef.current?.flyTo([loc.lat, loc.lng], loc.zoom, {
                            duration: 0.7,
                          });
                        }
                      }}
                      className={`w-full min-h-[36px] rounded-lg border px-2 text-[11px] font-medium ${
                        isPaperMode
                          ? 'bg-white border-slate-300 text-slate-900'
                          : 'bg-[#0F1B2D] border-[#243449] text-[#F8FAFC]'
                      }`}
                    >
                      <option value="" disabled>
                        Dooro magaalo ama gobol...
                      </option>
                      {SOMALI_MAP_LOCATIONS.map((loc, idx) => (
                        <option key={loc.label} value={idx}>
                          {loc.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}


              {/* ==================== PANEL 3: SUMADAHA (LEGENDS) ==================== */}
              {openRightPanel === 'legends' && (
                <div className="space-y-2.5 text-xs">
                  {/* Accessible Map Color Style Switcher inside Right-Rail Legends Panel */}
                  <div className="pb-2 border-b border-current/10 space-y-1.5">
                    <span className="block text-[10.5px] font-bold opacity-80">
                      Muuqaalka Khariidadda:
                    </span>
                    <div className="flex flex-wrap gap-1 text-[10.5px] font-bold">
                      {[
                        { id: 'inheritance' as const, label: 'Milkiyadda' },
                        { id: 'nashqad' as const, label: 'Nashqad' },
                      ].map((st) => (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() => selectCartoStyleManually(st.id)}
                          className={`px-2 py-1 rounded-lg border transition-colors cursor-pointer ${
                            cartoStyle === st.id
                              ? 'bg-[#22C55E] text-[#05130B] border-[#22C55E] font-extrabold'
                              : isPaperMode
                              ? 'bg-slate-50 border-slate-300 text-slate-800 hover:border-emerald-600'
                              : 'bg-[#0F1B2D] border-[#243449] text-[#F8FAFC] hover:border-[#22C55E]/60'
                          }`}
                        >
                          {st.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Live 3-Mode Inheritance Allocation Selector when viewing Dhaxalka */}
                  {cartoStyle === 'inheritance' && onUpdateSubdivisionState && (
                    <div className="pb-2 border-b border-current/10 space-y-1.5">
                      <span className="block text-[10.5px] font-bold opacity-80">
                        Habka Qaybinta Dhaxalka:
                      </span>
                      <div className="grid grid-cols-1 gap-1">
                        {(
                          [
                            'exact_shared',
                            'whole_balanced',
                            'clean_equal_no_half_no_fraction',
                          ] as LandAllocationMode[]
                        ).map((modeKey) => {
                          const active = subdivisionState.allocationMode === modeKey;
                          const meta = LAND_ALLOCATION_MODE_METADATA[modeKey];
                          return (
                            <button
                              key={modeKey}
                              type="button"
                              onClick={() =>
                                onUpdateSubdivisionState((prev) => ({
                                  ...prev,
                                  allocationMode: modeKey,
                                  approvalStatus:
                                    prev.approvalStatus === 'approved'
                                      ? 'under_review'
                                      : prev.approvalStatus,
                                }))
                              }
                              className={`w-full text-left rounded-lg border px-2 py-1.5 text-[11px] font-bold flex items-center justify-between gap-1.5 transition-colors cursor-pointer ${
                                active
                                  ? 'bg-[#22C55E] text-[#05130B] border-[#22C55E]'
                                  : isPaperMode
                                  ? 'bg-slate-50 border-slate-300 text-slate-800 hover:border-emerald-600'
                                  : 'bg-[#0F1B2D] border-[#243449] text-[#F8FAFC] hover:border-[#22C55E]/60'
                              }`}
                            >
                              <span className="truncate">{meta.shortSomali}</span>
                              {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                            </button>
                          );
                        })}
                      </div>

                      <div className="pt-1.5 flex items-center justify-between gap-2">
                        <span className="text-[10.5px] font-extrabold opacity-85">
                          Half-Plots (0.5):
                        </span>
                        <div className="inline-flex rounded-lg border border-current/20 p-0.5 text-[10.5px] font-bold">
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateSubdivisionState((prev) => ({
                                ...prev,
                                includeValidHalfPlotsInAllocation: true,
                                approvalStatus:
                                  prev.approvalStatus === 'approved'
                                    ? 'under_review'
                                    : prev.approvalStatus,
                              }))
                            }
                            className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                              subdivisionState.includeValidHalfPlotsInAllocation
                                ? 'bg-[#22C55E] text-[#05130B]'
                                : 'opacity-75 hover:opacity-100'
                            }`}
                          >
                            Ku Dar
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateSubdivisionState((prev) => ({
                                ...prev,
                                includeValidHalfPlotsInAllocation: false,
                                approvalStatus:
                                  prev.approvalStatus === 'approved'
                                    ? 'under_review'
                                    : prev.approvalStatus,
                              }))
                            }
                            className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                              !subdivisionState.includeValidHalfPlotsInAllocation
                                ? isPaperMode
                                  ? 'bg-slate-800 text-white'
                                  : 'bg-[#1E293B] text-white'
                                : 'opacity-75 hover:opacity-100'
                            }`}
                          >
                            Ka Reeb
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2">
                    <span className="font-extrabold truncate">{activeLegendConfig.title}</span>
                    <span className="text-[10.5px] opacity-75 tabular-nums shrink-0">
                      {
                        activeLegendConfig.items.filter(
                          (it) => !activeLegendConfig.hiddenMap[it.key]
                        ).length
                      }
                      /{activeLegendConfig.items.length}
                    </span>
                  </div>

                  {activeLegendConfig.items.length === 0 ? (
                    <p className="text-[11px] opacity-70 py-1">
                      Riix badhanka &ldquo;+&rdquo; ee hoose dhexda si aad nashqad u samayso ama u soo geliso.
                    </p>
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-2 pb-1 border-b border-current/10 text-[10.5px]">
                        <button
                          type="button"
                          onClick={() => activeLegendConfig.setHiddenMap({})}
                          className="font-bold text-[#16A34A] hover:underline cursor-pointer"
                        >
                          Dooro Dhammaan
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const next: Record<string, boolean> = {};
                            activeLegendConfig.items.forEach((it) => {
                              next[it.key] = true;
                            });
                            activeLegendConfig.setHiddenMap(next);
                          }}
                          className="font-semibold opacity-75 hover:opacity-100 hover:underline cursor-pointer"
                        >
                          Ka Saar
                        </button>
                      </div>

                      <div className="max-h-[210px] overflow-y-auto pr-0.5 space-y-1">
                        {activeLegendConfig.items.map((it) => {
                          const isChecked = !activeLegendConfig.hiddenMap[it.key];
                          const isHeirKey = cartoStyle === 'inheritance' && !it.key.startsWith('__');
                          return (
                            <div
                              key={it.key}
                              className="w-full flex items-center justify-between gap-1.5 font-semibold rounded-md px-1 py-0.5 select-none hover:bg-current/5"
                            >
                              <label className="inline-flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={() => {
                                    activeLegendConfig.setHiddenMap((prev) => ({
                                      ...prev,
                                      [it.key]: !prev[it.key],
                                    }));
                                    if (!layersVisible.plots) {
                                      setLayersVisible((prev) => ({
                                        ...prev,
                                        plots: true,
                                      }));
                                    }
                                  }}
                                  className="w-3.5 h-3.5 rounded accent-[#16A34A] cursor-pointer shrink-0"
                                />
                                <span
                                  style={{
                                    backgroundColor: it.color,
                                    backgroundImage: it.hatch
                                      ? 'repeating-linear-gradient(-45deg, #111827 0px, #111827 1.1px, transparent 1.1px, transparent 4.2px)'
                                      : undefined,
                                  }}
                                  className="w-3.5 h-2.5 rounded-xs border border-slate-700/60 shrink-0"
                                />
                                <span
                                  className={`truncate ${
                                    isChecked ? '' : 'opacity-45 line-through'
                                  }`}
                                  title={it.label}
                                >
                                  {it.label}
                                </span>
                              </label>
                              <div className="inline-flex items-center gap-1 shrink-0">
                                {isHeirKey && it.count > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const matchingPts: [number, number][] = [];
                                      enrichedPlots
                                        .filter((p) => p.heirLegendKeys.includes(it.key))
                                        .forEach((p) => p.latLngRing.forEach((pt) => matchingPts.push(pt)));
                                      if (matchingPts.length >= 2 && leafletMapRef.current) {
                                        const b = L.latLngBounds(matchingPts);
                                        if (b.isValid()) {
                                          leafletMapRef.current.flyToBounds(b, {
                                            padding: [42, 42],
                                            maxZoom: 18,
                                            duration: 0.6,
                                          });
                                        }
                                      }
                                    }}
                                    title={`U duul plots-ka ${it.label}`}
                                    className="p-0.5 rounded opacity-75 hover:opacity-100 hover:text-[#22C55E] cursor-pointer"
                                  >
                                    <Crosshair className="w-3 h-3" />
                                  </button>
                                )}
                                <span className="text-[10.5px] opacity-75 tabular-nums">
                                  {it.count}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              )}
                </div>
              </div>
            </>
          )}
        </div>

        {/* BOTTOM-LEFT: LIVE PRECISION GPS HUD + NORTH ARROW + METRIC SCALE BAR + COMPACT SELECTED PLOT PREVIEW */}
        <div className="absolute bottom-3 left-3 z-20 flex flex-col items-start gap-2 pointer-events-none">
          {userGpsInfo && (
            <div className="pointer-events-auto w-[min(290px,calc(100vw-4.5rem))] rounded-xl border border-sky-400/55 bg-[#0B1220]/95 backdrop-blur-md p-2.5 text-[#F8FAFC] shadow-2xl space-y-1.5 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      userGpsInfo.confidencePct >= 90
                        ? 'bg-[#10B981] animate-pulse'
                        : 'bg-sky-400 animate-pulse'
                    }`}
                  />
                  <span
                    className={`font-extrabold truncate ${
                      userGpsInfo.confidencePct >= 90 ? 'text-[#10B981]' : 'text-sky-300'
                    }`}
                  >
                    {userGpsInfo.confidencePct}% Hubaal · ±{userGpsInfo.accuracyM}m
                  </span>
                  <span className="text-[10px] text-[#94A3B8] shrink-0">
                    ({userGpsInfo.provider === 'native_gnss' ? 'GNSS' : 'GPS'} · {userGpsInfo.sampleCountUsed}×)
                  </span>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowGpsCalibrationPanel((v) => !v)}
                    title="Fadhiisi / Hagaaji Datum-ka GPS"
                    className={`p-1 rounded-lg border text-[10px] font-bold cursor-pointer ${
                      showGpsCalibrationPanel ||
                      Math.abs(gpsDatumOffset.eastM) >= 0.2 ||
                      Math.abs(gpsDatumOffset.northM) >= 0.2
                        ? 'border-amber-400/60 bg-amber-500/15 text-amber-200'
                        : 'border-[#243449] bg-[#0F1B2D] text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    <Crosshair className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={handleClearUserGps}
                    aria-label="Xidh GPS HUD"
                    className="p-1 rounded-lg border border-[#243449] bg-[#0F1B2D] text-[#94A3B8] hover:text-white cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              </div>

              <div className="rounded-lg bg-[#0F1B2D] border border-[#243449] px-2 py-1.5 space-y-0.5">
                <div className="font-extrabold text-[#F8FAFC] truncate">
                  {userGpsInfo.farmLocate?.matchedPlotId
                    ? `Plot ${userGpsInfo.farmLocate.matchedPlotId} (${userGpsInfo.farmLocate.matchedBlockId})`
                    : userGpsInfo.farmRelationLabel || userGpsInfo.placeLabel}
                </div>
                {userGpsInfo.farmLocate?.matchedPlotId && (
                  <div className="text-[10.5px] font-bold text-[#10B981] truncate">
                    Mulkiilaha: {userGpsInfo.farmLocate.matchedOwnerLabel}
                  </div>
                )}
                <div className="text-[10px] font-mono text-[#94A3B8] tabular-nums truncate">
                  {userGpsInfo.lat.toFixed(6)}°, {userGpsInfo.lng.toFixed(6)}° · {userGpsInfo.placeLabel}
                </div>
              </div>

              {showGpsCalibrationPanel && (
                <div className="rounded-lg bg-[#07101E] border border-amber-500/40 p-2 space-y-1.5 text-[10.5px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-amber-200">
                      Fadhiisi Meesha (Datum Offset)
                    </span>
                    <span className="font-mono text-[#94A3B8] tabular-nums">
                      E:{gpsDatumOffset.eastM > 0 ? `+${gpsDatumOffset.eastM}` : gpsDatumOffset.eastM}m · N:{gpsDatumOffset.northM > 0 ? `+${gpsDatumOffset.northM}` : gpsDatumOffset.northM}m
                    </span>
                  </div>
                  <div className="grid grid-cols-5 gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        updateDatumOffsetAndRefreshGps({
                          ...gpsDatumOffset,
                          northM: +(gpsDatumOffset.northM + 1).toFixed(1),
                        })
                      }
                      className="min-h-[28px] rounded bg-[#0F1B2D] border border-[#243449] font-bold hover:border-amber-400 cursor-pointer"
                    >
                      +1m N
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateDatumOffsetAndRefreshGps({
                          ...gpsDatumOffset,
                          northM: +(gpsDatumOffset.northM - 1).toFixed(1),
                        })
                      }
                      className="min-h-[28px] rounded bg-[#0F1B2D] border border-[#243449] font-bold hover:border-amber-400 cursor-pointer"
                    >
                      -1m S
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateDatumOffsetAndRefreshGps({
                          ...gpsDatumOffset,
                          eastM: +(gpsDatumOffset.eastM + 1).toFixed(1),
                        })
                      }
                      className="min-h-[28px] rounded bg-[#0F1B2D] border border-[#243449] font-bold hover:border-amber-400 cursor-pointer"
                    >
                      +1m E
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateDatumOffsetAndRefreshGps({
                          ...gpsDatumOffset,
                          eastM: +(gpsDatumOffset.eastM - 1).toFixed(1),
                        })
                      }
                      className="min-h-[28px] rounded bg-[#0F1B2D] border border-[#243449] font-bold hover:border-amber-400 cursor-pointer"
                    >
                      -1m W
                    </button>
                    <button
                      type="button"
                      onClick={() => updateDatumOffsetAndRefreshGps({ eastM: 0, northM: 0 })}
                      className="min-h-[28px] rounded bg-rose-950/40 border border-rose-500/40 font-bold text-rose-200 flex items-center justify-center cursor-pointer"
                      title="Eber ka dhig Datum Offset"
                    >
                      <RotateCcw className="w-3 h-3" />
                    </button>
                  </div>
                  {activeSelectedPlot && (
                    <button
                      type="button"
                      onClick={() => {
                        const nextOff = computeDatumOffsetMetersBetweenPoints(
                          userGpsInfo.rawLat,
                          userGpsInfo.rawLng,
                          activeSelectedPlot.centerLatLng[0],
                          activeSelectedPlot.centerLatLng[1]
                        );
                        updateDatumOffsetAndRefreshGps(nextOff);
                        onNotify(
                          'GPS Waa La Fadhiisiyey',
                          `Goobtaada waxaa lagu cabbiray bartamaha ${activeSelectedPlot.id} (E:${nextOff.eastM}m, N:${nextOff.northM}m).`
                        );
                      }}
                      className="w-full min-h-[30px] rounded bg-amber-500 text-[#030712] font-extrabold cursor-pointer"
                    >
                      Ku Fadhiisi {activeSelectedPlot.id}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {currentHasMap && activeSelectedPlot && !isPlotSheetOpen && (
            <button
              type="button"
              onClick={() => setIsPlotSheetOpen(true)}
              className={`pointer-events-auto w-[225px] sm:w-[250px] rounded-xl border p-2.5 text-left shadow-xl transition-all cursor-pointer ${
                isPaperMode
                  ? 'bg-white/96 border-slate-300 text-slate-900 hover:border-emerald-600'
                  : 'bg-[#0B1220]/94 hover:bg-[#0F1B2D] border-[#243449] text-[#F8FAFC]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold truncate">{activeSelectedPlot.id}</span>
                <span className="text-[10.5px] font-bold text-emerald-500 shrink-0">
                  Heer {activeSelectedPlot.blockHeer}
                </span>
              </div>
              <div className="mt-1 space-y-0.5 text-[10.5px] opacity-85 tabular-nums">
                <div className="flex items-center justify-between gap-2">
                  <span>Block / Bedka:</span>
                  <strong>
                    {activeSelectedPlot.blockDisplayName} · {activeSelectedPlot.areaSqM} m²
                  </strong>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span>Qaybta:</span>
                  <strong className="truncate max-w-[140px]">
                    {activeSelectedPlot.statusText}
                  </strong>
                </div>
              </div>
            </button>
          )}

          <div className="flex items-end gap-2">
            {/* Compact North Arrow */}
            <div
              className={`flex flex-col items-center justify-center rounded-md px-1.5 py-1 ${
                isPaperMode
                  ? 'bg-white/92 text-[#111827]'
                  : 'bg-[#0B1220]/88 border border-[#243449] text-[#F8FAFC]'
              }`}
            >
              <svg width="18" height="30" viewBox="0 0 28 48" aria-label="Waqooyi (North)">
                <polygon
                  points="14,1 3,33 14,26"
                  fill={isPaperMode ? '#111827' : '#F8FAFC'}
                  stroke={isPaperMode ? '#111827' : '#F8FAFC'}
                  strokeWidth="1"
                />
                <polygon
                  points="14,1 25,33 14,26"
                  fill={isPaperMode ? '#FFFFFF' : '#0B1220'}
                  stroke={isPaperMode ? '#111827' : '#F8FAFC'}
                  strokeWidth="1"
                />
                <text
                  x="14"
                  y="45"
                  textAnchor="middle"
                  fontSize="12.5"
                  fontWeight="800"
                  fill={isPaperMode ? '#111827' : '#F8FAFC'}
                >
                  N
                </text>
              </svg>
            </div>

            {/* QGIS Alternating Scale Bar */}
            <div
              className={`rounded-md px-2.5 py-1.5 text-[10.5px] font-semibold tabular-nums ${
                isPaperMode
                  ? 'bg-white/95 text-[#111827]'
                  : 'bg-[#0B1220]/88 text-[#F8FAFC] border border-[#243449]'
              }`}
            >
              <div
                className="flex items-center justify-between mb-0.5"
                style={{ width: `${scaleBarInfo.stepPx * 2}px` }}
              >
                <span>0</span>
                <span>{scaleBarInfo.useKm ? '0.1' : '50'}</span>
                <span>{scaleBarInfo.useKm ? '0.2 km' : '100 m'}</span>
              </div>
              <div className="flex items-center">
                <div
                  style={{ width: `${scaleBarInfo.stepPx}px` }}
                  className="h-1.5 bg-[#111827] border border-[#111827]"
                />
                <div
                  style={{ width: `${scaleBarInfo.stepPx}px` }}
                  className="h-1.5 bg-white border border-[#111827]"
                />
              </div>
            </div>
          </div>
        </div>

        {/* COMPACT VIEWPORT-SAFE PLOT DETAILS CARD (Never obscures navigation or clips off-screen) */}
        {currentHasMap && activeSelectedPlot && isPlotSheetOpen && (
          <div className="fixed inset-x-2.5 bottom-[74px] sm:inset-x-auto sm:left-4 sm:w-[335px] lg:absolute lg:left-3 lg:bottom-3 z-[88] max-h-[calc(100dvh-11rem)] lg:max-h-[calc(100%-1.5rem)] flex flex-col overflow-hidden rounded-2xl bg-[#0B1220]/98 backdrop-blur-md border border-[#243449] shadow-2xl text-[#F8FAFC]">
            <div className="px-3.5 py-2.5 border-b border-[#243449] flex items-center justify-between gap-2 shrink-0">
              <div className="min-w-0">
                <h3 className="text-sm font-extrabold tracking-tight flex items-center gap-1.5 truncate">
                  <MapPin className="w-3.5 h-3.5 text-[#22C55E] shrink-0" />
                  <span className="truncate">{activeSelectedPlot.id}</span>
                </h3>
                <span className="text-[11px] font-bold text-[#22C55E] block truncate">
                  {activeSelectedPlot.statusText}
                </span>
              </div>

              <button
                type="button"
                onClick={() => setIsPlotSheetOpen(false)}
                aria-label="Xir faahfaahinta plot-ka"
                className="h-8 w-8 rounded-lg flex items-center justify-center text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-[#0F1B2D] cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 space-y-2.5">
              <div className="rounded-xl bg-[#0F1B2D] border border-[#243449] divide-y divide-[#243449]/70 text-[11px]">
                <div className="px-3 py-1.5 flex items-center justify-between gap-2">
                  <span className="text-[#94A3B8]">Block &amp; Heerka</span>
                  <span className="font-bold">
                    {activeSelectedPlot.blockDisplayName} · Heer {activeSelectedPlot.blockHeer}
                  </span>
                </div>
                <div className="px-3 py-1.5 flex items-center justify-between gap-2">
                  <span className="text-[#94A3B8]">Bedka (Area)</span>
                  <span className="tabular-nums font-bold">
                    {activeSelectedPlot.areaSqM.toLocaleString()} m²
                  </span>
                </div>
                <div className="px-3 py-1.5 flex items-center justify-between gap-2">
                  <span className="text-[#94A3B8]">Mulkiilaha</span>
                  <span className="font-bold truncate max-w-[180px]">
                    {activeSelectedPlot.ownerDisplay}
                  </span>
                </div>
                <div className="px-3 py-1.5 flex items-center justify-between gap-2">
                  <span className="text-[#94A3B8]">Xuduudka</span>
                  <span className="tabular-nums truncate max-w-[185px]">
                    {activeSelectedPlot.geometryTypeLabel}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onSelectTargetScope(`plot:${activeSelectedPlot.id}`);
                    setIsPlotSheetOpen(false);
                  }}
                  className="min-h-[38px] rounded-xl bg-[#0F1B2D] hover:bg-[#16263D] border border-[#243449] text-[11px] font-bold transition-colors cursor-pointer"
                >
                  Xidh
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onSelectTargetScope(`plot:${activeSelectedPlot.id}`);
                    setIsPlotSheetOpen(false);
                    onOpenPrintLayout?.();
                  }}
                  className="min-h-[38px] rounded-xl bg-[#22C55E] hover:bg-[#16A34A] text-[#05130B] text-[11px] font-extrabold flex items-center justify-center gap-1 transition-colors cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5 stroke-[2.4]" />
                  <span>Print Layout</span>
                </button>
              </div>
            </div>
          </div>
        )}

      </div>

      {/* ON-DEMAND NASHQAD SUMMARY MODAL (compact & dvh-bounded) */}
      {isNashqadReportOpen && subdivisionState.nashqadSummary && (
        <div
          className="fixed inset-0 z-[1100] bg-black/70 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-4"
          onClick={() => setIsNashqadReportOpen(false)}
        >
          <div onClick={(e) => e.stopPropagation()} className="w-full max-w-[360px] flex justify-center">
            <NashqadSummaryCard
              summary={subdivisionState.nashqadSummary}
              subdivisionState={subdivisionState}
              onAlignToSampleBlock={handleAlignToSampleBlock}
              onNotify={onNotify}
              onClose={() => setIsNashqadReportOpen(false)}
            />
          </div>
        </div>
      )}

      {/* SOLE DATA ENTRY POINT: UNIFIED IMPORT MENU ("Samee Nashqad" / "Soo Geli Nashqad" / "Import Layer" / "Manual Drawing") */}
      <NashqadFabAndModals
        subdivisionState={subdivisionState}
        externalMenuNonce={0}
        onApplyNashqadState={handleApplyNashqadFromFab}
        onStartOfficialCreate={handleStartOfficialCreate}
        onStartLayerDraw={handleStartLayerDraw}
        onNotify={onNotify}
        hidden={Boolean(
          openRightPanel !== null ||
            isPlotSheetOpen ||
            isNashqadReportOpen ||
            isSpecialRoadsOpen ||
            isProjectManagementOpen ||
            officialCreateRequest !== null ||
            layerDrawRequest !== null ||
            hasExternalOverlayOpen
        )}
      />

      {/* SINGLE PROJECT MANAGEMENT TRIGGER REPLACING OLD MEASURE BUTTON */}
      {!(
        openRightPanel !== null ||
        isPlotSheetOpen ||
        isNashqadReportOpen ||
        isSpecialRoadsOpen ||
        officialCreateRequest !== null ||
        layerDrawRequest !== null ||
        hasExternalOverlayOpen
      ) && (
        <div className="absolute right-3 bottom-20 sm:bottom-24 z-30 flex flex-col items-end pointer-events-auto">
          <button
            type="button"
            data-testid="project-management-btn"
            onClick={() => setIsProjectManagementOpen(true)}
            aria-label="Project Management"
            title="Project Management — Projects & Layers"
            className="h-11 px-3.5 rounded-2xl bg-[#0B1220]/95 hover:bg-[#111C2E] border border-emerald-500/50 text-[#F8FAFC] shadow-2xl flex items-center gap-2 transition-transform active:scale-95 cursor-pointer"
          >
            <FolderOpen className="w-4 h-4 text-[#22C55E] stroke-[2.3] shrink-0" />
            <span className="text-xs font-extrabold whitespace-nowrap">
              Project Management
            </span>
          </button>
        </div>
      )}

      <ProjectManagementModal
        isOpen={isProjectManagementOpen}
        onClose={() => setIsProjectManagementOpen(false)}
        savedCases={savedCases}
        activeCaseId={activeCaseId}
        activeCase={activeCase || savedCases.find((c) => c.id === activeCaseId) || null}
        onSelectProject={onSelectSavedCase}
        onCreateProject={onCreateProject}
        subdivisionState={subdivisionState}
        subdivisionResult={subdivisionResult}
        layersVisible={layersVisible}
        onToggleMainLayer={(key) => toggleLayer(key)}
        showHalfPlots={showHalfPlots}
        onToggleHalfPlots={() => setShowHalfPlots((prev) => !prev)}
        hiddenExtraLayerIds={hiddenExtraLayerIds}
        onToggleExtraLayer={(exId) =>
          setHiddenExtraLayerIds((prev) => ({ ...prev, [exId]: !prev[exId] }))
        }
        onEnsureExtraLayersMasterVisible={() =>
          setLayersVisible((prev) => ({ ...prev, extraLayers: true }))
        }
        onZoomToLayer={zoomToTargetLayerKey}
        onUpdateSubdivisionState={onUpdateSubdivisionState}
        activeCaseIds={activeCaseIds}
        onToggleProjectActive={onToggleProjectActive}
        onToggleProjectMapVisibility={onToggleProjectMapVisibility}
        onNotify={onNotify}
      />

      <MapMeasurementManager
        mapInstance={leafletMapRef.current}
        isPaperMode={isPaperMode}
        onNotify={onNotify}
        onSaveMeasurement={handleSaveMeasurement}
        officialCreateRequest={officialCreateRequest}
        onCompleteOfficialCreate={handleCompleteOfficialCreate}
        onCancelOfficialCreate={() => setOfficialCreateRequest(null)}
        layerDrawRequest={layerDrawRequest}
        onCompleteLayerDraw={handleCompleteLayerDraw}
        onCancelLayerDraw={() => setLayerDrawRequest(null)}
        hideFloatingMeasureButton={true}
      />

      {isSpecialRoadsOpen && onUpdateSubdivisionState && (
        <SpecialRoadsManagerModal
          isOpen={isSpecialRoadsOpen}
          onClose={() => setIsSpecialRoadsOpen(false)}
          subdivisionState={subdivisionState}
          subdivisionResult={subdivisionResult}
          onUpdateSubdivisionState={onUpdateSubdivisionState}
          canUndo={canUndo}
          onUndo={onUndo}
          onNotify={onNotify}
          activeSampleAlignment={activeSampleAlignment}
          onAlignToSampleBlock={handleAlignToSampleBlock}
          onOpenManualDraw={() => {
            setIsSpecialRoadsOpen(false);
            handleStartOfficialCreate('sample_block', 'manual');
          }}
          onOpenGpsTracking={() => {
            setIsSpecialRoadsOpen(false);
            handleStartOfficialCreate('sample_block', 'gps');
          }}
        />
      )}
    </div>
  );
};
