/**
 * Unified Normalized Workbook Abstraction & Local Source Adapter
 *
 * Both local file uploads (.xlsx, .xls, .csv, .json) and Google Drive / Google Sheets
 * selections normalize into the exact same `NormalizedWorkbook` contract before
 * entering the shared schema validation, formula selection, dependency resolution,
 * and Firestore import pipeline.
 */

import * as XLSX from 'xlsx';
import { SUPPORTED_V120_SCHEMA_VERSION, type V120WorkbookStructureMeta } from './v120Schema';

export const GOOGLE_SHEETS_MIME = 'application/vnd.google-apps.spreadsheet';
export const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const XLS_MIME = 'application/vnd.ms-excel';
export const CSV_MIME = 'text/csv';
export const JSON_MIME = 'application/json';

export const SUPPORTED_IMPORT_MIME_TYPES = new Set<string>([
  GOOGLE_SHEETS_MIME,
  XLSX_MIME,
  XLS_MIME,
  CSV_MIME,
  'application/csv',
  'text/plain',
  JSON_MIME,
  'application/octet-stream',
]);

export type ImportPipelinePhase =
  | 'idle'
  | 'requesting_permission'
  | 'opening_picker'
  | 'retrieving_spreadsheet'
  | 'parsing'
  | 'validating'
  | 'loading_preview'
  | 'selecting_formulas'
  | 'resolving_dependencies'
  | 'importing'
  | 'completed'
  | 'failed';

export type ImportFailureCategory =
  | 'AUTH_REQUIRED'
  | 'TOKEN_EXPIRED'
  | 'PERMISSION_DENIED'
  | 'PICKER_LOAD_ERROR'
  | 'FILE_NOT_FOUND'
  | 'UNSUPPORTED_MIME_TYPE'
  | 'INVALID_SPREADSHEET_ID'
  | 'EMPTY_SPREADSHEET'
  | 'MISSING_WORKSHEET'
  | 'API_QUOTA_EXCEEDED'
  | 'NETWORK_ERROR'
  | 'PARSE_ERROR'
  | 'VALIDATION_FAILED'
  | 'IMPORT_COMMIT_ERROR';

export class ImportPipelineError extends Error {
  readonly category: ImportFailureCategory;
  readonly recoverable: boolean;
  readonly recoveryHint: string;
  readonly httpStatus?: number;

  constructor(
    category: ImportFailureCategory,
    message: string,
    options?: {
      recoverable?: boolean;
      recoveryHint?: string;
      httpStatus?: number;
    }
  ) {
    super(message);
    this.name = 'ImportPipelineError';
    this.category = category;
    this.recoverable = options?.recoverable ?? true;
    this.recoveryHint =
      options?.recoveryHint || defaultRecoveryHintForCategory(category);
    this.httpStatus = options?.httpStatus;
  }
}

export function defaultRecoveryHintForCategory(category: ImportFailureCategory): string {
  switch (category) {
    case 'AUTH_REQUIRED':
    case 'TOKEN_EXPIRED':
      return 'Sign in with Google to grant Drive and Sheets access, then try again.';
    case 'PERMISSION_DENIED':
      return 'Verify that your Google account has read access to this file and re-authorize Google Drive / Sheets.';
    case 'PICKER_LOAD_ERROR':
      return 'Check your internet connection or popup/script blockers and retry opening Google Picker.';
    case 'FILE_NOT_FOUND':
      return 'The file may have been deleted, moved to trash, or unshared. Pick another spreadsheet.';
    case 'UNSUPPORTED_MIME_TYPE':
      return 'Select a native Google Sheets spreadsheet, Excel (.xlsx/.xls), CSV, or JSON formula file.';
    case 'INVALID_SPREADSHEET_ID':
      return 'Re-select the spreadsheet from Google Picker.';
    case 'EMPTY_SPREADSHEET':
      return 'The selected spreadsheet contains no readable rows. Populate worksheet data and retry.';
    case 'MISSING_WORKSHEET':
      return 'Ensure the spreadsheet includes all required Formulingo v1.2.0 worksheets.';
    case 'API_QUOTA_EXCEEDED':
      return 'Google API rate limit reached. Wait a moment and click Retry.';
    case 'NETWORK_ERROR':
      return 'Check your network connection and click Retry.';
    case 'PARSE_ERROR':
      return 'Confirm the file is not corrupted and uses a supported spreadsheet structure.';
    case 'VALIDATION_FAILED':
      return 'Review the validation errors shown below and fix them in the source spreadsheet.';
    case 'IMPORT_COMMIT_ERROR':
      return 'Check your admin permissions and connection, then retry committing the import.';
  }
}

export interface NormalizedWorkbookSource {
  type: 'local' | 'google-drive';
  originFormat: 'xlsx' | 'xls' | 'google-sheets' | 'csv' | 'json';
  fileName: string;
  mimeType: string;
  fileId?: string;
  spreadsheetId?: string;
}

export interface NormalizedSheet {
  name: string;
  sheetId?: number;
  rows: unknown[][];
  rowCount: number;
  columnCount: number;
  merges?: string[];
}

export interface NormalizedWorkbook {
  source: NormalizedWorkbookSource;
  sheets: NormalizedSheet[];
  namedRanges?: Record<string, string>;
  /**
   * Optional raw binary buffer preserved for local/Drive .xlsx/.csv/.json files so
   * OOXML structural metadata inspection and legacy flat extraction work seamlessly.
   */
  rawBuffer?: ArrayBuffer;
  /**
   * Optional pre-inspected OOXML structure metadata (populated for .xlsx files).
   */
  ooxmlStructure?: V120WorkbookStructureMeta;
}

export interface GoogleSheetsSpreadsheetMetadata {
  spreadsheetId?: string;
  properties?: {
    title?: string;
  };
  namedRanges?: Array<{
    name?: string;
    namedRangeId?: string;
    range?: {
      sheetId?: number;
      startRowIndex?: number;
      endRowIndex?: number;
      startColumnIndex?: number;
      endColumnIndex?: number;
    };
  }>;
  sheets?: Array<{
    properties?: {
      sheetId?: number;
      title?: string;
      index?: number;
      gridProperties?: {
        rowCount?: number;
        columnCount?: number;
      };
    };
    merges?: Array<{
      sheetId?: number;
      startRowIndex?: number;
      endRowIndex?: number;
      startColumnIndex?: number;
      endColumnIndex?: number;
    }>;
  }>;
}

export interface GoogleSheetsBatchGetValuesResponse {
  spreadsheetId?: string;
  valueRanges?: Array<{
    range?: string;
    majorDimension?: string;
    values?: unknown[][];
  }>;
}

function colIndexToA1(zeroBasedCol: number): string {
  let n = zeroBasedCol + 1;
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result || 'A';
}

export function gridRangeToA1(
  range?: {
    startRowIndex?: number;
    endRowIndex?: number;
    startColumnIndex?: number;
    endColumnIndex?: number;
  },
  sheetTitle?: string
): string {
  if (!range) return '';
  const startCol = colIndexToA1(range.startColumnIndex ?? 0);
  const endCol = colIndexToA1(Math.max(range.startColumnIndex ?? 0, (range.endColumnIndex ?? 1) - 1));
  const startRow = (range.startRowIndex ?? 0) + 1;
  const endRow = Math.max(startRow, range.endRowIndex ?? startRow);
  const coord = `${startCol}${startRow}:${endCol}${endRow}`;
  if (!sheetTitle) return coord;
  const escaped = sheetTitle.includes(' ') || sheetTitle.includes("'")
    ? `'${sheetTitle.replace(/'/g, "''")}'`
    : sheetTitle;
  return `${escaped}!${coord}`;
}

function cellValToTrimmedString(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getUTCFullYear();
    const m = String(val.getUTCMonth() + 1).padStart(2, '0');
    const d = String(val.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(val).trim();
}

function inferExtension(filename: string): string {
  const parts = String(filename || '').toLowerCase().split('.');
  return parts.length > 1 ? parts[parts.length - 1] : '';
}

function normalizeToArrayBuffer(input: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (input instanceof ArrayBuffer) return input;
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  return copy.buffer;
}

/**
 * Normalizes a local File or raw ArrayBuffer/Uint8Array (.xlsx, .xls, .csv, .json)
 * into the canonical `NormalizedWorkbook` shape used by the unified import pipeline.
 */
export async function parseLocalWorkbook(
  input: File | ArrayBuffer | Uint8Array,
  explicitFileName?: string,
  explicitMimeType?: string,
  sourceOverride?: Partial<NormalizedWorkbookSource>
): Promise<NormalizedWorkbook> {
  const isFile = typeof File !== 'undefined' && input instanceof File;
  const fileName = explicitFileName || (isFile ? input.name : 'workbook.xlsx');
  const mimeType = explicitMimeType || (isFile ? input.type : '') || inferMimeFromName(fileName);
  const ext = inferExtension(fileName);

  const rawBuffer = isFile
    ? await (input as File).arrayBuffer()
    : normalizeToArrayBuffer(input as ArrayBuffer | Uint8Array);
  if (rawBuffer.byteLength === 0) {
    throw new ImportPipelineError(
      'EMPTY_SPREADSHEET',
      `File "${fileName}" is empty (0 bytes).`
    );
  }

  // Handle JSON and CSV cleanly (legacy flat format compatibility)
  if (ext === 'json' || mimeType === JSON_MIME) {
    const text = new TextDecoder('utf-8').decode(rawBuffer);
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(text);
    } catch {
      throw new ImportPipelineError(
        'PARSE_ERROR',
        `File "${fileName}" is not valid JSON.`
      );
    }
    const records = Array.isArray(parsedJson)
      ? parsedJson
      : typeof parsedJson === 'object' && parsedJson && Array.isArray((parsedJson as Record<string, unknown>).formulas)
      ? ((parsedJson as Record<string, unknown>).formulas as unknown[])
      : [];
    const rows: unknown[][] = [];
    if (records.length > 0 && typeof records[0] === 'object' && records[0] !== null) {
      const headers = Array.from(
        new Set(records.flatMap((r) => (r && typeof r === 'object' ? Object.keys(r as Record<string, unknown>) : [])))
      );
      rows.push(headers);
      for (const rec of records) {
        const obj = (rec && typeof rec === 'object' ? rec : {}) as Record<string, unknown>;
        rows.push(headers.map((h) => obj[h] ?? ''));
      }
    }
    return {
      source: {
        type: sourceOverride?.type || 'local',
        originFormat: 'json',
        fileName,
        mimeType: mimeType || JSON_MIME,
        fileId: sourceOverride?.fileId,
      },
      sheets: [
        {
          name: 'JSON',
          rows,
          rowCount: rows.length,
          columnCount: rows[0]?.length || 0,
        },
      ],
      rawBuffer,
    };
  }

  if (ext === 'csv' || mimeType === CSV_MIME || mimeType === 'application/csv') {
    const wb = XLSX.read(new Uint8Array(rawBuffer), { type: 'array', raw: false });
    const firstSheetName = wb.SheetNames[0] || 'CSV';
    const ws = wb.Sheets[firstSheetName];
    const rows = ws ? XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' }) : [];
    const columnCount = rows.reduce((max, r) => Math.max(max, Array.isArray(r) ? r.length : 0), 0);
    return {
      source: {
        type: sourceOverride?.type || 'local',
        originFormat: 'csv',
        fileName,
        mimeType: mimeType || CSV_MIME,
        fileId: sourceOverride?.fileId,
      },
      sheets: [
        {
          name: firstSheetName,
          rows,
          rowCount: rows.length,
          columnCount,
        },
      ],
      rawBuffer,
    };
  }

  // Validate Excel extension / MIME
  const isXlsx = ext === 'xlsx' || mimeType === XLSX_MIME;
  const isXls = ext === 'xls' || mimeType === XLS_MIME;
  if (!isXlsx && !isXls) {
    throw new ImportPipelineError(
      'UNSUPPORTED_MIME_TYPE',
      `Unsupported file type "${mimeType || ext || 'unknown'}" for "${fileName}". Supported formats: Google Sheets, .xlsx, .xls, .csv, and .json.`
    );
  }

  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(new Uint8Array(rawBuffer), { type: 'array', cellDates: true });
  } catch (err) {
    throw new ImportPipelineError(
      'PARSE_ERROR',
      `Failed to parse Excel workbook "${fileName}": ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const sheetNames = wb.SheetNames || [];
  if (sheetNames.length === 0) {
    throw new ImportPipelineError(
      'EMPTY_SPREADSHEET',
      `Workbook "${fileName}" does not contain any worksheets.`
    );
  }

  const sheets: NormalizedSheet[] = sheetNames.map((name, idx) => {
    const ws = wb.Sheets[name];
    const matrix = ws
      ? XLSX.utils.sheet_to_json<unknown[]>(ws, {
          header: 1,
          defval: '',
          blankrows: true,
          raw: false,
        })
      : [];
    const columnCount = matrix.reduce(
      (max, r) => Math.max(max, Array.isArray(r) ? r.length : 0),
      0
    );
    const merges = ((ws?.['!merges'] || []) as XLSX.Range[]).map((m) =>
      XLSX.utils.encode_range(m)
    );
    return {
      name,
      sheetId: idx,
      rows: matrix,
      rowCount: matrix.length,
      columnCount,
      merges,
    };
  });

  const hasAnyCellContent = sheets.some((s) =>
    s.rows.some((r) => Array.isArray(r) && r.some((cell) => cellValToTrimmedString(cell) !== ''))
  );
  if (!hasAnyCellContent) {
    throw new ImportPipelineError(
      'EMPTY_SPREADSHEET',
      `Workbook "${fileName}" has no populated cells across its ${sheets.length} worksheet(s).`
    );
  }

  const namedRanges: Record<string, string> = {};
  for (const dn of wb.Workbook?.Names || []) {
    if (dn?.Name && dn?.Ref) {
      namedRanges[dn.Name] = dn.Ref;
    }
  }

  return {
    source: {
      type: sourceOverride?.type || 'local',
      originFormat: isXls ? 'xls' : 'xlsx',
      fileName,
      mimeType: mimeType || (isXls ? XLS_MIME : XLSX_MIME),
      fileId: sourceOverride?.fileId,
    },
    sheets,
    namedRanges,
    rawBuffer,
  };
}

/**
 * Pure adapter that converts official Google Sheets API v4 responses
 * (`spreadsheets.get` + `spreadsheets.values.batchGet`) into a `NormalizedWorkbook`
 * that is structurally equivalent to an XLSX-derived `NormalizedWorkbook`.
 */
export function normalizeGoogleSheetsResponse(
  meta: GoogleSheetsSpreadsheetMetadata,
  batchValues: GoogleSheetsBatchGetValuesResponse,
  options?: {
    fileId?: string;
    fallbackFileName?: string;
  }
): NormalizedWorkbook {
  const spreadsheetId = meta.spreadsheetId || batchValues.spreadsheetId || options?.fileId || '';
  if (!spreadsheetId) {
    throw new ImportPipelineError(
      'INVALID_SPREADSHEET_ID',
      'Google Sheets response did not include a valid spreadsheetId.'
    );
  }

  const rawSheets = Array.isArray(meta.sheets) ? meta.sheets : [];
  if (rawSheets.length === 0) {
    throw new ImportPipelineError(
      'EMPTY_SPREADSHEET',
      'The selected Google Sheets document contains no worksheets.'
    );
  }

  const fileName =
    meta.properties?.title?.trim() || options?.fallbackFileName || `Google Sheet (${spreadsheetId})`;

  const orderedMetaSheets = [...rawSheets].sort(
    (a, b) => (a.properties?.index ?? 0) - (b.properties?.index ?? 0)
  );
  const sheetTitleById = new Map<number, string>();
  for (const s of orderedMetaSheets) {
    if (typeof s.properties?.sheetId === 'number' && s.properties?.title) {
      sheetTitleById.set(s.properties.sheetId, s.properties.title);
    }
  }

  // Map valueRanges by parsed sheet title (preserving exact positional fallback)
  const valuesByTitle = new Map<string, unknown[][]>();
  const valueRanges = Array.isArray(batchValues.valueRanges) ? batchValues.valueRanges : [];
  valueRanges.forEach((vr, idx) => {
    const rawRange = vr.range || '';
    const bangIdx = rawRange.indexOf('!');
    let parsedTitle = bangIdx > 0 ? rawRange.slice(0, bangIdx) : rawRange;
    if (parsedTitle.startsWith("'") && parsedTitle.endsWith("'")) {
      parsedTitle = parsedTitle.slice(1, -1).replace(/''/g, "'");
    }
    const targetTitle = parsedTitle || orderedMetaSheets[idx]?.properties?.title || '';
    if (targetTitle) {
      valuesByTitle.set(targetTitle, Array.isArray(vr.values) ? vr.values : []);
    }
  });

  const sheets: NormalizedSheet[] = orderedMetaSheets.map((s, idx) => {
    const title = s.properties?.title || `Sheet${idx + 1}`;
    const rawRows = valuesByTitle.get(title) || valueRanges[idx]?.values || [];
    const maxCols = rawRows.reduce((max, r) => Math.max(max, Array.isArray(r) ? r.length : 0), 0);
    // Preserve rectangular cell width so trailing empty cells in a row remain structurally aligned
    const rows = rawRows.map((r) => {
      const arr = Array.isArray(r) ? [...r] : [];
      while (arr.length < maxCols) arr.push('');
      return arr;
    });
    const merges = (s.merges || []).map((m) => gridRangeToA1(m));
    return {
      name: title,
      sheetId: s.properties?.sheetId,
      rows,
      rowCount: rows.length,
      columnCount: maxCols,
      merges,
    };
  });

  const hasAnyCellContent = sheets.some((s) =>
    s.rows.some((r) => r.some((cell) => cellValToTrimmedString(cell) !== ''))
  );
  if (!hasAnyCellContent) {
    throw new ImportPipelineError(
      'EMPTY_SPREADSHEET',
      `Google Sheet "${fileName}" is empty across all ${sheets.length} worksheet(s).`
    );
  }

  const namedRanges: Record<string, string> = {};
  for (const nr of meta.namedRanges || []) {
    if (!nr?.name) continue;
    const sheetTitle =
      typeof nr.range?.sheetId === 'number' ? sheetTitleById.get(nr.range.sheetId) : undefined;
    namedRanges[nr.name] = gridRangeToA1(nr.range, sheetTitle);
  }

  return {
    source: {
      type: 'google-drive',
      originFormat: 'google-sheets',
      fileName,
      mimeType: GOOGLE_SHEETS_MIME,
      fileId: options?.fileId || spreadsheetId,
      spreadsheetId,
    },
    sheets,
    namedRanges,
  };
}

export type NormalizedFormatDetection =
  | { format: 'v1.2.0_relational'; detectedVersion: string; sheetNames: string[] }
  | { format: 'unsupported_relational_version'; detectedVersion: string; sheetNames: string[] }
  | { format: 'legacy_flat'; detectedVersion: null; sheetNames: string[] };

/**
 * Shared format detector that operates on `NormalizedWorkbook` regardless of
 * whether it came from a local Excel file, a Drive Excel file, or native Google Sheets.
 */
export function detectNormalizedWorkbookFormat(
  workbook: NormalizedWorkbook
): NormalizedFormatDetection {
  if (workbook.source.originFormat === 'csv' || workbook.source.originFormat === 'json') {
    return { format: 'legacy_flat', detectedVersion: null, sheetNames: workbook.sheets.map((s) => s.name) };
  }

  const sheetNames = workbook.sheets.map((s) => s.name);
  const sheetMap = new Map(workbook.sheets.map((s) => [s.name, s]));

  const hasManifest = sheetMap.has('Manifest');
  const relationalSignatures = [
    'FormulaComponents',
    'FormulaConstraints',
    'DistractorRules',
    'ControlledValues',
    'ChapterRegistry',
    'FormulaFamilies',
  ].filter((name) => sheetMap.has(name)).length;

  if (hasManifest) {
    const manifestSheet = sheetMap.get('Manifest')!;
    const matrix = manifestSheet.rows;
    if (matrix.length >= 2 && Array.isArray(matrix[0])) {
      const headers = matrix[0].map((h) => cellValToTrimmedString(h));
      const versionColIdx = headers.indexOf('schema_version');
      if (versionColIdx >= 0) {
        const rawVersion = cellValToTrimmedString((matrix[1] as unknown[])[versionColIdx]);
        if (rawVersion === SUPPORTED_V120_SCHEMA_VERSION) {
          return { format: 'v1.2.0_relational', detectedVersion: rawVersion, sheetNames };
        }
        if (rawVersion) {
          return {
            format: 'unsupported_relational_version',
            detectedVersion: rawVersion,
            sheetNames,
          };
        }
      }
    }
    if (relationalSignatures >= 2) {
      return { format: 'v1.2.0_relational', detectedVersion: '', sheetNames };
    }
  }

  if (relationalSignatures >= 3) {
    return { format: 'v1.2.0_relational', detectedVersion: '', sheetNames };
  }

  return { format: 'legacy_flat', detectedVersion: null, sheetNames };
}

/**
 * Extracts flat tabular records from a `NormalizedWorkbook` so legacy flat spreadsheets
 * (including native Google Sheets with a flat table) work through the legacy mapper too.
 */
export function extractFlatRecordsFromNormalizedWorkbook(workbook: NormalizedWorkbook): {
  headers: string[];
  records: Array<Record<string, unknown>>;
  format: 'xlsx' | 'csv' | 'json';
} {
  const targetSheet =
    workbook.sheets.find((s) => s.name.toLowerCase() === 'formulas') ||
    workbook.sheets.find((s) => s.rows.length >= 2) ||
    workbook.sheets[0];

  const format: 'xlsx' | 'csv' | 'json' =
    workbook.source.originFormat === 'csv'
      ? 'csv'
      : workbook.source.originFormat === 'json'
      ? 'json'
      : 'xlsx';

  if (!targetSheet || targetSheet.rows.length < 2) {
    return { headers: [], records: [], format };
  }

  const headerRowIdx = targetSheet.rows.findIndex(
    (r) => Array.isArray(r) && r.some((cell) => cellValToTrimmedString(cell) !== '')
  );
  if (headerRowIdx < 0) return { headers: [], records: [], format };

  const rawHeaders = targetSheet.rows[headerRowIdx].map((h, i) => {
    const trimmed = cellValToTrimmedString(h);
    return trimmed || `Column_${i + 1}`;
  });

  const records: Array<Record<string, unknown>> = [];
  for (let i = headerRowIdx + 1; i < targetSheet.rows.length; i++) {
    const row = targetSheet.rows[i];
    if (!Array.isArray(row)) continue;
    const obj: Record<string, unknown> = {};
    let nonEmpty = false;
    rawHeaders.forEach((h, colIdx) => {
      const val = row[colIdx] ?? '';
      const str = cellValToTrimmedString(val);
      if (str !== '') nonEmpty = true;
      obj[h] = val;
    });
    if (nonEmpty) records.push(obj);
  }

  return { headers: rawHeaders, records, format };
}

function inferMimeFromName(filename: string): string {
  const ext = inferExtension(filename);
  if (ext === 'xlsx') return XLSX_MIME;
  if (ext === 'xls') return XLS_MIME;
  if (ext === 'csv') return CSV_MIME;
  if (ext === 'json') return JSON_MIME;
  return '';
}
