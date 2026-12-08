/**
 * Google Workspace Source Adapter: Official Google Picker + Google Sheets API v4 + Drive API v3
 *
 * Responsibilities (Source Adapter ONLY):
 * 1. Load the official Google Picker widget (`apis.google.com/js/api.js`) and let the user pick
 *    native Google Sheets or Excel/CSV/JSON spreadsheets from their private Google Drive.
 * 2. For native Google Sheets (`application/vnd.google-apps.spreadsheet`), fetch metadata via
 *    `spreadsheets.get` and all worksheet values in batches via `spreadsheets.values.batchGet`
 *    (NEVER exporting to `.xlsx` or treating a Google Sheet as a downloadable binary).
 * 3. For Excel/CSV/JSON files stored in Drive, verify metadata and download binary content via
 *    Drive Files API, then normalize through `parseLocalWorkbook` (existing XLSX/CSV/JSON parser).
 * 4. Return a canonical `NormalizedWorkbook` that enters the exact same validation, formula
 *    selection, dependency resolution, and Firestore import pipeline as local uploads.
 */

import {
  CSV_MIME,
  GOOGLE_SHEETS_MIME,
  ImportPipelineError,
  JSON_MIME,
  XLS_MIME,
  XLSX_MIME,
  normalizeGoogleSheetsResponse,
  parseLocalWorkbook,
  type GoogleSheetsBatchGetValuesResponse,
  type GoogleSheetsSpreadsheetMetadata,
  type NormalizedWorkbook,
} from './normalizedWorkbook';

export interface PickedDriveFile {
  id: string;
  name: string;
  mimeType: string;
}

export type GooglePickerOutcome =
  | { action: 'picked'; file: PickedDriveFile }
  | { action: 'cancelled' };

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

interface GoogleApiWindow extends Window {
  gapi?: {
    load: (
      moduleName: string,
      options:
        | (() => void)
        | {
            callback: () => void;
            onerror?: () => void;
            timeout?: number;
            ontimeout?: () => void;
          }
    ) => void;
  };
  google?: {
    picker?: {
      Action: { PICKED: string; CANCEL: string; LOADED?: string };
      ViewId: { DOCS: string; SPREADSHEETS: string };
      Feature?: { SUPPORT_DRIVES?: string; NAV_HIDDEN?: string };
      DocsView: new (viewId?: string) => {
        setIncludeFolders: (include: boolean) => unknown;
        setSelectFolderEnabled?: (enabled: boolean) => unknown;
        setMimeTypes: (mimeTypes: string) => unknown;
        setMode?: (mode: string) => unknown;
      };
      PickerBuilder: new () => {
        addView: (view: unknown) => unknown;
        setOAuthToken: (token: string) => unknown;
        setCallback: (cb: (data: Record<string, unknown>) => void) => unknown;
        setOrigin: (origin: string) => unknown;
        setTitle?: (title: string) => unknown;
        enableFeature?: (feature: string) => unknown;
        build: () => { setVisible: (visible: boolean) => void };
      };
    };
  };
}

let pickerScriptLoadPromise: Promise<void> | null = null;

const PICKER_ALLOWED_MIMES = [
  GOOGLE_SHEETS_MIME,
  XLSX_MIME,
  XLS_MIME,
  CSV_MIME,
  JSON_MIME,
].join(',');

/**
 * Dynamically loads Google's `api.js` and the `picker` module once per session.
 */
export function loadGooglePickerApi(): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(
      new ImportPipelineError(
        'PICKER_LOAD_ERROR',
        'Google Picker is only available in a browser environment.'
      )
    );
  }

  const w = window as GoogleApiWindow;
  if (w.google?.picker?.PickerBuilder) {
    return Promise.resolve();
  }

  if (pickerScriptLoadPromise) {
    return pickerScriptLoadPromise;
  }

  pickerScriptLoadPromise = new Promise<void>((resolve, reject) => {
    const loadPickerModule = () => {
      const gapi = (window as GoogleApiWindow).gapi;
      if (!gapi?.load) {
        pickerScriptLoadPromise = null;
        reject(
          new ImportPipelineError(
            'PICKER_LOAD_ERROR',
            'Google API client failed to initialize.'
          )
        );
        return;
      }
      gapi.load('picker', {
        callback: () => {
          if ((window as GoogleApiWindow).google?.picker?.PickerBuilder) {
            resolve();
          } else {
            pickerScriptLoadPromise = null;
            reject(
              new ImportPipelineError(
                'PICKER_LOAD_ERROR',
                'Google Picker module loaded without PickerBuilder.'
              )
            );
          }
        },
        onerror: () => {
          pickerScriptLoadPromise = null;
          reject(
            new ImportPipelineError(
              'PICKER_LOAD_ERROR',
              'Failed to load the Google Picker widget module.'
            )
          );
        },
        timeout: 15000,
        ontimeout: () => {
          pickerScriptLoadPromise = null;
          reject(
            new ImportPipelineError(
              'PICKER_LOAD_ERROR',
              'Timed out while loading the Google Picker API.'
            )
          );
        },
      });
    };

    if (w.gapi?.load) {
      loadPickerModule();
      return;
    }

    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src^="https://apis.google.com/js/api.js"]'
    );
    if (existingScript) {
      existingScript.addEventListener('load', loadPickerModule, { once: true });
      existingScript.addEventListener(
        'error',
        () => {
          pickerScriptLoadPromise = null;
          reject(
            new ImportPipelineError(
              'PICKER_LOAD_ERROR',
              'Could not load https://apis.google.com/js/api.js.'
            )
          );
        },
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://apis.google.com/js/api.js';
    script.async = true;
    script.defer = true;
    script.onload = loadPickerModule;
    script.onerror = () => {
      pickerScriptLoadPromise = null;
      reject(
        new ImportPipelineError(
          'PICKER_LOAD_ERROR',
          'Could not load Google Picker script (check network or ad/tracker blockers).'
        )
      );
    };
    document.head.appendChild(script);
  });

  return pickerScriptLoadPromise;
}

/**
 * Computes the correct origin for Google Picker inside both standalone PWAs and iframe previews.
 */
export function resolvePickerOrigin(): string {
  if (typeof window === 'undefined') return '';
  const ancestorOrigins = (window.location as Location & { ancestorOrigins?: DOMStringList })
    .ancestorOrigins;
  if (ancestorOrigins && ancestorOrigins.length > 0) {
    return ancestorOrigins[ancestorOrigins.length - 1];
  }
  return window.location.origin;
}

/**
 * Opens the official Google Drive Picker scoped to Google Sheets and Excel/CSV/JSON spreadsheets.
 * Follows the Google Workspace Picker pattern (OAuth token + ancestor-aware origin, no fake key).
 */
export async function openGoogleDrivePicker(
  accessToken: string
): Promise<GooglePickerOutcome> {
  if (!accessToken || !accessToken.trim()) {
    throw new ImportPipelineError(
      'AUTH_REQUIRED',
      'A valid Google OAuth access token is required to open Google Drive Picker.'
    );
  }

  await loadGooglePickerApi();

  const pickerNs = (window as GoogleApiWindow).google?.picker;
  if (!pickerNs?.PickerBuilder) {
    throw new ImportPipelineError(
      'PICKER_LOAD_ERROR',
      'Google Picker is unavailable in this browser session.'
    );
  }

  return new Promise<GooglePickerOutcome>((resolve, reject) => {
    let settled = false;
    try {
      const origin = resolvePickerOrigin();

      const spreadsheetsView = new pickerNs.DocsView(pickerNs.ViewId.DOCS);
      spreadsheetsView.setIncludeFolders(true);
      spreadsheetsView.setMimeTypes(PICKER_ALLOWED_MIMES);
      if (spreadsheetsView.setSelectFolderEnabled) {
        spreadsheetsView.setSelectFolderEnabled(false);
      }

      const builder = new pickerNs.PickerBuilder();
      builder.addView(spreadsheetsView);
      builder.setOAuthToken(accessToken);
      builder.setOrigin(origin);
      if (builder.setTitle) {
        builder.setTitle('Select a Google Sheet or Excel Formula Workbook');
      }
      if (builder.enableFeature && pickerNs.Feature?.SUPPORT_DRIVES) {
        builder.enableFeature(pickerNs.Feature.SUPPORT_DRIVES);
      }

      builder.setCallback((data: Record<string, unknown>) => {
        const action = String(data?.action || '');
        if (action === pickerNs.Action.PICKED) {
          if (settled) return;
          settled = true;
          const docs = Array.isArray(data.docs)
            ? (data.docs as Array<Record<string, unknown>>)
            : [];
          const picked = docs[0];
          const id = String(picked?.id || '').trim();
          const name = String(picked?.name || 'Untitled Spreadsheet').trim();
          const mimeType = String(picked?.mimeType || '').trim();
          if (!id) {
            reject(
              new ImportPipelineError(
                'INVALID_SPREADSHEET_ID',
                'Google Picker returned a file without a valid file ID.'
              )
            );
            return;
          }
          resolve({ action: 'picked', file: { id, name, mimeType } });
        } else if (action === pickerNs.Action.CANCEL) {
          if (settled) return;
          settled = true;
          resolve({ action: 'cancelled' });
        }
      });

      const picker = builder.build();
      picker.setVisible(true);
    } catch (err) {
      if (!settled) {
        settled = true;
        reject(
          new ImportPipelineError(
            'PICKER_LOAD_ERROR',
            `Unable to open Google Picker: ${err instanceof Error ? err.message : String(err)}`
          )
        );
      }
    }
  });
}

async function classifyGoogleHttpError(
  res: Response,
  serviceName: 'Google Sheets' | 'Google Drive',
  resourceLabel: string
): Promise<ImportPipelineError> {
  let apiReason = '';
  let apiMessage = '';
  try {
    const body = await res.json();
    apiMessage = String(body?.error?.message || '').trim();
    apiReason = String(body?.error?.errors?.[0]?.reason || body?.error?.status || '').trim();
  } catch {
    // Response may not be JSON
  }

  const detail = apiMessage ? `: ${apiMessage}` : '';

  if (res.status === 401) {
    return new ImportPipelineError(
      'TOKEN_EXPIRED',
      `${serviceName} authentication expired (HTTP 401)${detail}.`,
      { httpStatus: 401 }
    );
  }
  if (res.status === 403) {
    const isQuota = /rateLimitExceeded|userRateLimitExceeded|quotaExceeded/i.test(
      `${apiReason} ${apiMessage}`
    );
    if (isQuota) {
      return new ImportPipelineError(
        'API_QUOTA_EXCEEDED',
        `${serviceName} API quota exceeded (HTTP 403)${detail}.`,
        { httpStatus: 403 }
      );
    }
    return new ImportPipelineError(
      'PERMISSION_DENIED',
      `${serviceName} denied access to "${resourceLabel}" (HTTP 403)${detail}.`,
      { httpStatus: 403 }
    );
  }
  if (res.status === 404) {
    return new ImportPipelineError(
      'FILE_NOT_FOUND',
      `${serviceName} could not find "${resourceLabel}" (HTTP 404). It may have been deleted or moved.`,
      { httpStatus: 404 }
    );
  }
  if (res.status === 429) {
    return new ImportPipelineError(
      'API_QUOTA_EXCEEDED',
      `${serviceName} rate limit exceeded (HTTP 429)${detail}.`,
      { httpStatus: 429 }
    );
  }
  if (res.status === 400) {
    const isInvalidId = /Unable to parse range|Requested entity|not supported for this document/i.test(
      apiMessage
    );
    return new ImportPipelineError(
      isInvalidId ? 'INVALID_SPREADSHEET_ID' : 'PARSE_ERROR',
      `${serviceName} rejected the request for "${resourceLabel}" (HTTP 400)${detail}.`,
      { httpStatus: 400 }
    );
  }
  return new ImportPipelineError(
    'NETWORK_ERROR',
    `${serviceName} API request failed with HTTP ${res.status}${detail}.`,
    { httpStatus: res.status }
  );
}

function escapeSheetTitleForA1(title: string): string {
  const escaped = title.replace(/'/g, "''");
  return `'${escaped}'`;
}

/**
 * Retrieves a native Google Sheets spreadsheet via the official Google Sheets API v4:
 * 1. `spreadsheets.get` for spreadsheet title, worksheet names/IDs/dimensions, namedRanges, and merges.
 * 2. `spreadsheets.values.batchGet` to retrieve all worksheet data in batched calls (no per-cell requests).
 * 3. Normalizes into `NormalizedWorkbook` without ever exporting to `.xlsx`.
 */
export async function fetchGoogleSheetsAsNormalizedWorkbook(
  spreadsheetId: string,
  accessToken: string,
  fallbackFileName?: string,
  fetchImpl: FetchLike = fetch
): Promise<NormalizedWorkbook> {
  const cleanId = String(spreadsheetId || '').trim();
  if (!cleanId || /[\s/\\?#]/.test(cleanId)) {
    throw new ImportPipelineError(
      'INVALID_SPREADSHEET_ID',
      `Invalid Google Sheets spreadsheet ID "${spreadsheetId}".`
    );
  }
  if (!accessToken || !accessToken.trim()) {
    throw new ImportPipelineError(
      'AUTH_REQUIRED',
      'Google OAuth access token is missing. Please sign in with Google.'
    );
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
  };

  // Step 1: spreadsheets.get (metadata + worksheet list + namedRanges + merges)
  const metaFields = encodeURIComponent(
    'spreadsheetId,properties.title,namedRanges,sheets(properties(sheetId,title,index,gridProperties),merges)'
  );
  let metaRes: Response;
  try {
    metaRes = await fetchImpl(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cleanId)}?includeGridData=false&fields=${metaFields}`,
      { headers }
    );
  } catch (err) {
    throw new ImportPipelineError(
      'NETWORK_ERROR',
      `Network error contacting Google Sheets API: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!metaRes.ok) {
    throw await classifyGoogleHttpError(
      metaRes,
      'Google Sheets',
      fallbackFileName || cleanId
    );
  }

  const meta = (await metaRes.json()) as GoogleSheetsSpreadsheetMetadata;
  const rawSheets = Array.isArray(meta.sheets) ? meta.sheets : [];
  if (rawSheets.length === 0) {
    throw new ImportPipelineError(
      'EMPTY_SPREADSHEET',
      `Google Sheet "${meta.properties?.title || fallbackFileName || cleanId}" has no worksheets.`
    );
  }

  const orderedSheets = [...rawSheets].sort(
    (a, b) => (a.properties?.index ?? 0) - (b.properties?.index ?? 0)
  );
  const sheetTitles = orderedSheets
    .map((s) => s.properties?.title)
    .filter((t): t is string => Boolean(t && t.trim()));

  if (sheetTitles.length === 0) {
    throw new ImportPipelineError(
      'EMPTY_SPREADSHEET',
      'Google Sheet contains no readable worksheet titles.'
    );
  }

  // Step 2: spreadsheets.values.batchGet (retrieve all worksheets in chunks of up to 20 sheets)
  const allValueRanges: NonNullable<GoogleSheetsBatchGetValuesResponse['valueRanges']> = [];
  const CHUNK_SIZE = 20;
  for (let i = 0; i < sheetTitles.length; i += CHUNK_SIZE) {
    const chunk = sheetTitles.slice(i, i + CHUNK_SIZE);
    const params = new URLSearchParams();
    chunk.forEach((title) => params.append('ranges', escapeSheetTitleForA1(title)));
    params.set('majorDimension', 'ROWS');
    params.set('valueRenderOption', 'UNFORMATTED_VALUE');
    params.set('dateTimeRenderOption', 'FORMATTED_STRING');

    let valuesRes: Response;
    try {
      valuesRes = await fetchImpl(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cleanId)}/values:batchGet?${params.toString()}`,
        { headers }
      );
    } catch (err) {
      throw new ImportPipelineError(
        'NETWORK_ERROR',
        `Network error retrieving worksheet values from Google Sheets: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    if (!valuesRes.ok) {
      throw await classifyGoogleHttpError(
        valuesRes,
        'Google Sheets',
        meta.properties?.title || fallbackFileName || cleanId
      );
    }

    const batchJson = (await valuesRes.json()) as GoogleSheetsBatchGetValuesResponse;
    if (Array.isArray(batchJson.valueRanges)) {
      allValueRanges.push(...batchJson.valueRanges);
    }
  }

  return normalizeGoogleSheetsResponse(
    meta,
    {
      spreadsheetId: meta.spreadsheetId || cleanId,
      valueRanges: allValueRanges,
    },
    {
      fileId: cleanId,
      fallbackFileName,
    }
  );
}

/**
 * Unified Google Drive Source Adapter:
 * - Native Google Sheets -> Google Sheets API v4 (`spreadsheets.get` + `values.batchGet`)
 * - Drive Excel / CSV / JSON -> Drive API v3 metadata check + binary download -> `parseLocalWorkbook`
 * - Rejects unsupported MIME types, deleted/trashed files, and missing tokens with actionable errors.
 */
export async function parseGoogleDriveWorkbook(
  fileId: string,
  mimeType: string,
  accessToken: string,
  options?: {
    fileName?: string;
    fetchImpl?: FetchLike;
  }
): Promise<NormalizedWorkbook> {
  const cleanFileId = String(fileId || '').trim();
  if (!cleanFileId) {
    throw new ImportPipelineError(
      'INVALID_SPREADSHEET_ID',
      'Missing Google Drive file ID.'
    );
  }
  if (!accessToken || !accessToken.trim()) {
    throw new ImportPipelineError(
      'AUTH_REQUIRED',
      'Google OAuth access token is required to read files from Google Drive.'
    );
  }

  const fetchImpl = options?.fetchImpl || fetch;
  let resolvedMime = String(mimeType || '').trim();
  let resolvedName = String(options?.fileName || '').trim();

  // If MIME type or name is absent, query Drive file metadata first (also catches trashed/deleted files)
  if (!resolvedMime || !resolvedName) {
    let metaRes: Response;
    try {
      metaRes = await fetchImpl(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cleanFileId)}?fields=id,name,mimeType,trashed&supportsAllDrives=true`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
        }
      );
    } catch (err) {
      throw new ImportPipelineError(
        'NETWORK_ERROR',
        `Network error reading Drive file metadata: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (!metaRes.ok) {
      throw await classifyGoogleHttpError(
        metaRes,
        'Google Drive',
        resolvedName || cleanFileId
      );
    }
    const metaJson = (await metaRes.json()) as {
      id?: string;
      name?: string;
      mimeType?: string;
      trashed?: boolean;
    };
    if (metaJson.trashed) {
      throw new ImportPipelineError(
        'FILE_NOT_FOUND',
        `Drive file "${metaJson.name || resolvedName || cleanFileId}" is in Trash.`
      );
    }
    resolvedMime = resolvedMime || String(metaJson.mimeType || '').trim();
    resolvedName = resolvedName || String(metaJson.name || 'Drive Spreadsheet').trim();
  }

  // 1. Native Google Sheets document -> Sheets API directly (NO export to .xlsx!)
  if (resolvedMime === GOOGLE_SHEETS_MIME) {
    return fetchGoogleSheetsAsNormalizedWorkbook(
      cleanFileId,
      accessToken,
      resolvedName,
      fetchImpl
    );
  }

  // 2. Supported downloadable spreadsheet/data formats stored in Drive
  const lowerName = resolvedName.toLowerCase();
  const isSupportedBinary =
    resolvedMime === XLSX_MIME ||
    resolvedMime === XLS_MIME ||
    resolvedMime === CSV_MIME ||
    resolvedMime === 'application/csv' ||
    resolvedMime === JSON_MIME ||
    lowerName.endsWith('.xlsx') ||
    lowerName.endsWith('.xls') ||
    lowerName.endsWith('.csv') ||
    lowerName.endsWith('.json');

  if (!isSupportedBinary) {
    throw new ImportPipelineError(
      'UNSUPPORTED_MIME_TYPE',
      `Unsupported Google Drive file type "${resolvedMime || 'unknown'}" for "${resolvedName || cleanFileId}". Please select a Google Sheet, Excel (.xlsx/.xls), CSV, or JSON file.`
    );
  }

  // Verify Drive file is not trashed & download binary bytes via Drive API v3
  let downloadRes: Response;
  try {
    downloadRes = await fetchImpl(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cleanFileId)}?alt=media&supportsAllDrives=true`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
  } catch (err) {
    throw new ImportPipelineError(
      'NETWORK_ERROR',
      `Network error downloading "${resolvedName || cleanFileId}" from Google Drive: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!downloadRes.ok) {
    throw await classifyGoogleHttpError(
      downloadRes,
      'Google Drive',
      resolvedName || cleanFileId
    );
  }

  const arrayBuffer = await downloadRes.arrayBuffer();
  if (arrayBuffer.byteLength === 0) {
    throw new ImportPipelineError(
      'EMPTY_SPREADSHEET',
      `Downloaded Drive file "${resolvedName || cleanFileId}" is empty.`
    );
  }

  // Reuse the EXACT same local XLSX / CSV / JSON parser with source attribution set to google-drive
  return parseLocalWorkbook(
    arrayBuffer,
    resolvedName || 'drive_workbook.xlsx',
    resolvedMime,
    {
      type: 'google-drive',
      fileId: cleanFileId,
    }
  );
}
