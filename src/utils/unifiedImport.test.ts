import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';

import type { FormulaRecord } from '../types/formula';
import { createDefaultMasteryRecord } from './fsrsEngine';
import {
  fetchGoogleSheetsAsNormalizedWorkbook,
  openGoogleDrivePicker,
  parseGoogleDriveWorkbook,
  type FetchLike,
} from './googleWorkspaceImporter';
import {
  GOOGLE_SHEETS_MIME,
  ImportPipelineError,
  XLSX_MIME,
  detectNormalizedWorkbookFormat,
  normalizeGoogleSheetsResponse,
  parseLocalWorkbook,
  type GoogleSheetsBatchGetValuesResponse,
  type GoogleSheetsSpreadsheetMetadata,
  type NormalizedWorkbook,
} from './normalizedWorkbook';
import {
  buildSelectableFormulaList,
  filterSelectableFormulas,
  importNormalizedWorkbook,
  resolveV120SelectionDependencies,
} from './v120SelectionEngine';
import {
  diffAndProjectV120Workbook,
  parseAndValidateNormalizedV120Workbook,
} from './v120WorkbookImporter';

const MASTER_XLSX_PATH = path.resolve(
  process.cwd(),
  'docs/schema/Formulingo_Master_Template_v1.2.0_FINAL.xlsx'
);

function loadMasterTemplateBuffer(): ArrayBuffer {
  const buf = fs.readFileSync(MASTER_XLSX_PATH);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

/**
 * Clones the authentic OOXML `.xlsx` zip (preserving all 14 Excel `tbl_*` tables,
 * 19 Defined Names, and 46 Data Validations) and upgrades `sample_only` markers to
 * production-ready (`validation_status='passed'`, `verification_status='verified'`).
 * Never touches production Firestore.
 */
async function buildProductionReadyXlsxClone(): Promise<{
  buffer: ArrayBuffer;
  wb: XLSX.WorkBook;
}> {
  const raw = fs.readFileSync(MASTER_XLSX_PATH);
  const zip = await JSZip.loadAsync(raw);
  const workbookXml = await zip.file('xl/workbook.xml')!.async('string');
  const relsXml = await zip.file('xl/_rels/workbook.xml.rels')!.async('string');

  const relMap: Record<string, string> = {};
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"[^>]*\/>/g)) {
    relMap[m[1]] = m[2].replace(/^\/+/, '');
  }
  const sheetPathByName: Record<string, string> = {};
  for (const m of workbookXml.matchAll(/<sheet\b[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"[^>]*\/>/g)) {
    const target = relMap[m[2]];
    sheetPathByName[m[1]] = target.startsWith('xl/') ? target : `xl/${target}`;
  }

  const edits: Array<{ sheetName: string; cellRef: string; value: string }> = [
    { sheetName: 'Manifest', cellRef: 'C2', value: '1.0.0' },
    { sheetName: 'Manifest', cellRef: 'E2', value: 'Quadratic Equations (Production)' },
    { sheetName: 'Manifest', cellRef: 'H2', value: 'passed' },
    { sheetName: 'Formulas', cellRef: 'S2', value: 'verified' },
    { sheetName: 'Formulas', cellRef: 'S3', value: 'verified' },
    { sheetName: 'Formulas', cellRef: 'S4', value: 'verified' },
    { sheetName: 'FormulaRelationships', cellRef: 'H2', value: 'verified' },
    { sheetName: 'FormulaRelationships', cellRef: 'H3', value: 'verified' },
    { sheetName: 'ConceptRelationships', cellRef: 'H2', value: 'verified' },
    { sheetName: 'ConceptRelationships', cellRef: 'H3', value: 'verified' },
    { sheetName: 'DistractorRules', cellRef: 'I2', value: 'verified' },
    { sheetName: 'DistractorRules', cellRef: 'I3', value: 'verified' },
    { sheetName: 'DistractorRules', cellRef: 'I4', value: 'verified' },
  ];

  const bySheet = new Map<string, Array<{ cellRef: string; value: string }>>();
  for (const e of edits) {
    const list = bySheet.get(e.sheetName) || [];
    list.push({ cellRef: e.cellRef, value: e.value });
    bySheet.set(e.sheetName, list);
  }

  for (const [sheetName, sheetEdits] of bySheet.entries()) {
    const sheetPath = sheetPathByName[sheetName];
    let xml = await zip.file(sheetPath)!.async('string');
    for (const { cellRef, value } of sheetEdits) {
      const replacement = `<c r="${cellRef}" t="inlineStr"><is><t>${value}</t></is></c>`;
      const cellRegex = new RegExp(
        `<c\\b[^>]*r="${cellRef}"[^>]*>(?:[\\s\\S]*?<\\/c>)|<c\\b[^>]*r="${cellRef}"[^>]*\\/>`
      );
      xml = xml.replace(cellRegex, replacement);
    }
    zip.file(sheetPath, xml);
  }

  const outBytes = await zip.generateAsync({ type: 'uint8array' });
  const copy = new Uint8Array(outBytes.byteLength);
  copy.set(outBytes);
  const buffer: ArrayBuffer = copy.buffer;
  const wb = XLSX.read(outBytes, { type: 'array', cellDates: false });
  return { buffer, wb };
}

/**
 * Converts any XLSX.WorkBook into exact Google Sheets API v4 `spreadsheets.get` +
 * `spreadsheets.values.batchGet` payloads so tests exercise the real Google Sheets adapter!
 */
function workbookToGoogleSheetsApiPayloads(
  wb: XLSX.WorkBook,
  spreadsheetId: string,
  title: string,
  options?: {
    omitSheets?: string[];
    corruptHeadersOn?: string;
    addMergeOn?: string;
  }
): {
  metadata: GoogleSheetsSpreadsheetMetadata;
  batchValues: GoogleSheetsBatchGetValuesResponse;
} {
  const omitSet = new Set(options?.omitSheets || []);
  const sheetsMeta: NonNullable<GoogleSheetsSpreadsheetMetadata['sheets']> = [];
  const valueRanges: NonNullable<GoogleSheetsBatchGetValuesResponse['valueRanges']> = [];

  wb.SheetNames.forEach((name, idx) => {
    if (omitSet.has(name)) return;
    const ws = wb.Sheets[name];
    const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      defval: '',
      raw: false,
    });
    const mutRows = rows.map((r) => [...r]);
    if (options?.corruptHeadersOn === name && mutRows.length > 0) {
      mutRows[0] = ['wrong_header_1', 'wrong_header_2'];
    }

    const merges: Array<{
      startRowIndex: number;
      endRowIndex: number;
      startColumnIndex: number;
      endColumnIndex: number;
    }> = [];
    if (options?.addMergeOn === name) {
      merges.push({
        startRowIndex: 1,
        endRowIndex: 3,
        startColumnIndex: 0,
        endColumnIndex: 2,
      });
    }

    sheetsMeta.push({
      properties: {
        sheetId: idx + 1,
        title: name,
        index: idx,
        gridProperties: {
          rowCount: Math.max(mutRows.length, 1),
          columnCount: Math.max(mutRows[0]?.length || 1, 1),
        },
      },
      merges: merges.length > 0 ? merges : undefined,
    });

    valueRanges.push({
      range: `'${name.replace(/'/g, "''")}'!A1:ZZ${Math.max(mutRows.length, 1)}`,
      majorDimension: 'ROWS',
      values: mutRows as Array<Array<string | number | boolean | null>>,
    });
  });

  return {
    metadata: {
      spreadsheetId,
      properties: { title },
      sheets: sheetsMeta,
      namedRanges: [],
    },
    batchValues: {
      spreadsheetId,
      valueRanges,
    },
  };
}

function makeMockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeMockSheetsFetch(
  metadata: GoogleSheetsSpreadsheetMetadata,
  batchValues: GoogleSheetsBatchGetValuesResponse
): FetchLike {
  return async (url: string, init?: RequestInit) => {
    const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization;
    assert.ok(authHeader?.startsWith('Bearer '), 'Expected Bearer token on Google API request');

    if (url.includes('/values:batchGet')) {
      return makeMockJsonResponse(batchValues, 200);
    }
    if (url.includes('sheets.googleapis.com/v4/spreadsheets/')) {
      return makeMockJsonResponse(metadata, 200);
    }
    return new Response('Not Found', { status: 404 });
  };
}

// =========================================================================
// 1. ALL 10 SOURCE ADAPTER TESTS
// =========================================================================
describe('Unified Import Source Adapters (Local + Google Drive + Google Sheets)', () => {
  it('1. Valid local .xlsx file normalizes and parses through the v1.2.0 relational validator', async () => {
    const buf = loadMasterTemplateBuffer();
    const normalized = await parseLocalWorkbook(
      buf,
      'Formulingo_Master_Template_v1.2.0_FINAL.xlsx',
      XLSX_MIME
    );

    assert.equal(normalized.source.type, 'local');
    assert.equal(normalized.source.originFormat, 'xlsx');
    assert.equal(normalized.sheets.length, 15);
    assert.equal(detectNormalizedWorkbookFormat(normalized).format, 'v1.2.0_relational');

    const parsed = await parseAndValidateNormalizedV120Workbook(normalized);
    assert.equal(parsed.dataset.Formulas.length, 3);
    assert.equal(parsed.validation.blockingErrors.length, 0);
    // Master template intentionally carries sample_only markers -> BLOCKED (SAMPLE)
    assert.equal(parsed.validation.status, 'BLOCKED (SAMPLE)');
  });

  it('2. Valid native Google Sheets document fetches via Sheets API v4 (NOT .xlsx export) and validates cleanly', async () => {
    const { wb } = await buildProductionReadyXlsxClone();
    const { metadata, batchValues } = workbookToGoogleSheetsApiPayloads(
      wb,
      'sheet_prod_123',
      'JEE_Logarithms_v1.2.0_GoogleSheet'
    );
    const requestedUrls: string[] = [];
    const mockFetch: FetchLike = async (url, init) => {
      requestedUrls.push(url);
      return makeMockSheetsFetch(metadata, batchValues)(url, init);
    };

    const normalized = await parseGoogleDriveWorkbook(
      'sheet_prod_123',
      GOOGLE_SHEETS_MIME,
      'ya29.mock-valid-token',
      { fileName: 'JEE_Logarithms_v1.2.0_GoogleSheet', fetchImpl: mockFetch }
    );

    assert.equal(normalized.source.type, 'google-drive');
    assert.equal(normalized.source.originFormat, 'google-sheets');
    assert.equal(normalized.source.fileId, 'sheet_prod_123');
    assert.equal(normalized.sheets.length, 15);
    // Verify Sheets API v4 endpoints were called and NO Drive export endpoint was touched
    assert.ok(
      requestedUrls.some((u) => u.includes('sheets.googleapis.com/v4/spreadsheets/sheet_prod_123?')),
      'Expected spreadsheets.get call'
    );
    assert.ok(
      requestedUrls.some((u) => u.includes('/values:batchGet')),
      'Expected spreadsheets.values.batchGet call'
    );
    assert.ok(
      !requestedUrls.some((u) => u.includes('/export')),
      'Must NOT export Google Sheets to .xlsx'
    );

    const parsed = await parseAndValidateNormalizedV120Workbook(normalized);
    assert.equal(parsed.validation.status, 'PASS');
    assert.equal(parsed.validation.canPublishToProduction, true);
    assert.equal(parsed.dataset.Formulas.length, 3);
  });

  it('3. Excel (.xlsx) workbook stored in Google Drive downloads binary via Drive API v3 and normalizes identically', async () => {
    const { buffer } = await buildProductionReadyXlsxClone();
    const mockFetch: FetchLike = async (url) => {
      if (url.includes('drive/v3/files/drive_xlsx_456?alt=media')) {
        return new Response(buffer, {
          status: 200,
          headers: { 'Content-Type': XLSX_MIME },
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    const normalized = await parseGoogleDriveWorkbook(
      'drive_xlsx_456',
      XLSX_MIME,
      'ya29.mock-valid-token',
      { fileName: 'Logarithms_Drive.xlsx', fetchImpl: mockFetch }
    );

    assert.equal(normalized.source.type, 'google-drive');
    assert.equal(normalized.source.originFormat, 'xlsx');
    assert.equal(normalized.source.fileId, 'drive_xlsx_456');
    assert.equal(normalized.sheets.length, 15);

    const parsed = await parseAndValidateNormalizedV120Workbook(normalized);
    assert.equal(parsed.validation.status, 'PASS');
    assert.equal(parsed.dataset.Formulas.length, 3);
  });

  it('4. Invalid Google Sheets document (corrupt headers & merged dataset cells) reports deterministic blocking errors', async () => {
    const { wb } = await buildProductionReadyXlsxClone();
    const { metadata, batchValues } = workbookToGoogleSheetsApiPayloads(
      wb,
      'sheet_bad_headers',
      'Corrupt_GoogleSheet',
      { corruptHeadersOn: 'Formulas', addMergeOn: 'Topics' }
    );

    const normalized = normalizeGoogleSheetsResponse(metadata, batchValues);
    const parsed = await parseAndValidateNormalizedV120Workbook(normalized);

    assert.equal(parsed.validation.status, 'FAIL');
    assert.equal(parsed.validation.canPublishToProduction, false);
    assert.ok(
      parsed.validation.blockingErrors.some((e) => e.code === 'INVALID_HEADERS' && e.sheet === 'Formulas'),
      'Expected INVALID_HEADERS blocking error on Formulas sheet'
    );
    assert.ok(
      parsed.validation.blockingErrors.some((e) => e.code === 'MERGED_CELLS_IN_DATASET' && e.sheet === 'Topics'),
      'Expected MERGED_CELLS_IN_DATASET blocking error on Topics sheet'
    );
  });

  it('5. Unsupported MIME type (e.g. Google Doc) throws structured UNSUPPORTED_MIME_TYPE error', async () => {
    await assert.rejects(
      () =>
        parseGoogleDriveWorkbook(
          'doc_999',
          'application/vnd.google-apps.document',
          'ya29.mock-valid-token',
          { fileName: 'Notes.gdoc' }
        ),
      (err: unknown) =>
        err instanceof ImportPipelineError && err.category === 'UNSUPPORTED_MIME_TYPE'
    );
  });

  it('6. Missing required v1.2.0 worksheet (FormulaComponents omitted) surfaces MISSING_WORKSHEET blocking error', async () => {
    const { wb } = await buildProductionReadyXlsxClone();
    const { metadata, batchValues } = workbookToGoogleSheetsApiPayloads(
      wb,
      'sheet_missing_ws',
      'Missing_Components_Sheet',
      { omitSheets: ['FormulaComponents'] }
    );

    const normalized = normalizeGoogleSheetsResponse(metadata, batchValues);
    const parsed = await parseAndValidateNormalizedV120Workbook(normalized);

    assert.equal(parsed.validation.status, 'FAIL');
    assert.ok(
      parsed.validation.blockingErrors.some(
        (e) => e.code === 'MISSING_WORKSHEET' && e.sheet === 'FormulaComponents'
      ),
      'Expected MISSING_WORKSHEET error for FormulaComponents'
    );
  });

  it('7. Empty spreadsheet throws EMPTY_SPREADSHEET error', async () => {
    const mockFetch: FetchLike = async (url) => {
      if (url.includes('/values:batchGet')) {
        return makeMockJsonResponse({
          spreadsheetId: 'empty_1',
          valueRanges: [{ range: "'Sheet1'!A1:A1", values: [] }],
        });
      }
      return makeMockJsonResponse({
        spreadsheetId: 'empty_1',
        properties: { title: 'Empty Sheet' },
        sheets: [{ properties: { sheetId: 1, title: 'Sheet1', index: 0 } }],
      });
    };

    await assert.rejects(
      () =>
        fetchGoogleSheetsAsNormalizedWorkbook(
          'empty_1',
          'ya29.mock-valid-token',
          'Empty Sheet',
          mockFetch
        ),
      (err: unknown) =>
        err instanceof ImportPipelineError && err.category === 'EMPTY_SPREADSHEET'
    );
  });

  it('8. Authentication failure (missing token -> AUTH_REQUIRED, HTTP 403 -> PERMISSION_DENIED)', async () => {
    await assert.rejects(
      () => parseGoogleDriveWorkbook('sheet_1', GOOGLE_SHEETS_MIME, ''),
      (err: unknown) =>
        err instanceof ImportPipelineError && err.category === 'AUTH_REQUIRED'
    );

    const forbiddenFetch: FetchLike = async () =>
      makeMockJsonResponse(
        { error: { code: 403, message: 'The caller does not have permission' } },
        403
      );

    await assert.rejects(
      () =>
        parseGoogleDriveWorkbook('sheet_private', GOOGLE_SHEETS_MIME, 'ya29.token', {
          fileName: 'Private Sheet',
          fetchImpl: forbiddenFetch,
        }),
      (err: unknown) =>
        err instanceof ImportPipelineError && err.category === 'PERMISSION_DENIED'
    );
  });

  it('9. Expired access token (HTTP 401) is classified as TOKEN_EXPIRED for automatic refresh retry', async () => {
    const unauthorizedFetch: FetchLike = async () =>
      makeMockJsonResponse(
        { error: { code: 401, message: 'Invalid Credentials' } },
        401
      );

    await assert.rejects(
      () =>
        parseGoogleDriveWorkbook('sheet_exp', GOOGLE_SHEETS_MIME, 'ya29.expired', {
          fileName: 'Expired Session Sheet',
          fetchImpl: unauthorizedFetch,
        }),
      (err: unknown) =>
        err instanceof ImportPipelineError && err.category === 'TOKEN_EXPIRED'
    );
  });

  it('10. User cancelling Google Picker resolves cleanly to { action: "cancelled" } without throwing', async () => {
    // Minimal window/document mock simulating Google Picker emitting CANCEL
    const origWindow = (globalThis as Record<string, unknown>).window;
    const origDocument = (globalThis as Record<string, unknown>).document;
    try {
      let capturedCallback: ((data: Record<string, unknown>) => void) | null = null;
      (globalThis as Record<string, unknown>).document = {};
      (globalThis as Record<string, unknown>).window = {
        location: { origin: 'https://example.test' },
        google: {
          picker: {
            Action: { PICKED: 'picked', CANCEL: 'cancel' },
            ViewId: { DOCS: 'docs', SPREADSHEETS: 'spreadsheets' },
            DocsView: class {
              setIncludeFolders() {
                return this;
              }
              setSelectFolderEnabled() {
                return this;
              }
              setMimeTypes() {
                return this;
              }
            },
            PickerBuilder: class {
              addView() {
                return this;
              }
              setOAuthToken() {
                return this;
              }
              setOrigin() {
                return this;
              }
              setTitle() {
                return this;
              }
              setCallback(cb: (data: Record<string, unknown>) => void) {
                capturedCallback = cb;
                return this;
              }
              build() {
                return {
                  setVisible: () => {
                    if (capturedCallback) capturedCallback({ action: 'cancel' });
                  },
                };
              }
            },
          },
        },
      };

      const outcome = await openGoogleDrivePicker('ya29.valid-token');
      assert.deepEqual(outcome, { action: 'cancelled' });
    } finally {
      if (origWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = origWindow;
      }
      if (origDocument === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = origDocument;
      }
    }
  });
});

// =========================================================================
// 2. PIPELINE PARITY TEST (LOCAL .XLSX VS NATIVE GOOGLE SHEETS)
// =========================================================================
describe('Pipeline Parity: Local XLSX vs Native Google Sheets', () => {
  it('produces identical validation, selectable formulas, dependencies, commit package, and FSRS preservation', async () => {
    const { buffer, wb } = await buildProductionReadyXlsxClone();
    const { metadata, batchValues } = workbookToGoogleSheetsApiPayloads(
      wb,
      'gsheet_parity_1',
      'Parity_Chapter.xlsx'
    );

    const localNormalized: NormalizedWorkbook = await parseLocalWorkbook(
      buffer,
      'Parity_Chapter.xlsx',
      XLSX_MIME
    );
    const sheetsNormalized: NormalizedWorkbook = await parseGoogleDriveWorkbook(
      'gsheet_parity_1',
      GOOGLE_SHEETS_MIME,
      'ya29.parity-token',
      {
        fileName: 'Parity_Chapter.xlsx',
        fetchImpl: makeMockSheetsFetch(metadata, batchValues),
      }
    );

    // Pre-existing formula with student FSRS mastery to verify BOTH paths preserve progress identically
    const existingFormulaWithFsrs: FormulaRecord = {
      id: 'FRM_MATH_S01_001',
      subject: 'Mathematics',
      unitGroup: 'Algebra',
      chapterNum: 1,
      chapter: 'Quadratic Equations',
      topic: 'Roots',
      family: 'Quadratic Formula',
      name: 'Old Name Before Update',
      latex: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
      lhs: 'x',
      rhs: '\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
      variables: 'a, b, c',
      conditions: 'a != 0',
      units: '',
      mnemonic: '',
      explanation: '',
      equivalentForms: [],
      isShortcut: false,
      sourceFile: 'Legacy',
      bookPage: 1,
      pdfPage: 1,
      verificationStatus: 'verified',
      confidence: 1,
      mastery: {
        ...createDefaultMasteryRecord('FRM_MATH_S01_001'),
        attempts: 14,
        correctCount: 12,
        incorrectCount: 2,
        masteryEstimate: 88,
        fsrsStability: 18.5,
        fsrsDifficulty: 3.1,
        nextReviewDate: 1900000000000,
      },
    };

    const localParsed = await parseAndValidateNormalizedV120Workbook(localNormalized);
    const sheetsParsed = await parseAndValidateNormalizedV120Workbook(sheetsNormalized);

    assert.equal(localParsed.validation.status, 'PASS');
    assert.equal(sheetsParsed.validation.status, 'PASS');
    assert.deepEqual(localParsed.validation.entityCounts, sheetsParsed.validation.entityCounts);
    assert.deepEqual(
      localParsed.dataset.Formulas.map((f) => f.formula_id),
      sheetsParsed.dataset.Formulas.map((f) => f.formula_id)
    );

    const localDiff = diffAndProjectV120Workbook(localParsed, [existingFormulaWithFsrs], []);
    const sheetsDiff = diffAndProjectV120Workbook(sheetsParsed, [existingFormulaWithFsrs], []);

    const localSelectable = buildSelectableFormulaList(localParsed, localDiff);
    const sheetsSelectable = buildSelectableFormulaList(sheetsParsed, sheetsDiff);

    assert.deepEqual(
      localSelectable.items.map((i) => ({
        id: i.formulaId,
        name: i.formulaName,
        canonicalLatex: i.canonicalLatex,
        displayLatex: i.displayLatex,
        topic: i.topicName,
        concept: i.conceptName,
        status: i.diffStatus,
      })),
      sheetsSelectable.items.map((i) => ({
        id: i.formulaId,
        name: i.formulaName,
        canonicalLatex: i.canonicalLatex,
        displayLatex: i.displayLatex,
        topic: i.topicName,
        concept: i.conceptName,
        status: i.diffStatus,
      }))
    );

    const selectedIds = localParsed.dataset.Formulas.map((f) => f.formula_id);
    const FIXED_NOW = 1750000000000;

    const localResult = await importNormalizedWorkbook(
      localNormalized,
      selectedIds,
      [existingFormulaWithFsrs],
      [],
      { nowMs: FIXED_NOW, updatedByUid: 'admin@test.com' }
    );
    const sheetsResult = await importNormalizedWorkbook(
      sheetsNormalized,
      selectedIds,
      [existingFormulaWithFsrs],
      [],
      { nowMs: FIXED_NOW, updatedByUid: 'admin@test.com' }
    );

    assert.equal(localResult.addedCount, sheetsResult.addedCount);
    assert.equal(localResult.updatedCount, sheetsResult.updatedCount);
    assert.equal(localResult.unchangedCount, sheetsResult.unchangedCount);
    assert.deepEqual(localResult.effectiveFormulaIds, sheetsResult.effectiveFormulaIds);
    assert.deepEqual(
      localResult.commitPlan.chapterPackage.entityCounts,
      sheetsResult.commitPlan.chapterPackage.entityCounts
    );
    assert.equal(
      localResult.commitPlan.chapterPackage.idempotencyKey,
      sheetsResult.commitPlan.chapterPackage.idempotencyKey
    );

    // Verify FSRS mastery was preserved identically by BOTH pipelines
    const localUpdatedRec = localResult.commitPlan.nextFormulas.find(
      (f) => f.id === 'FRM_MATH_S01_001'
    );
    const sheetsUpdatedRec = sheetsResult.commitPlan.nextFormulas.find(
      (f) => f.id === 'FRM_MATH_S01_001'
    );
    assert.equal(localUpdatedRec?.mastery?.attempts, 14);
    assert.equal(localUpdatedRec?.mastery?.fsrsStability, 18.5);
    assert.deepEqual(localUpdatedRec?.mastery, sheetsUpdatedRec?.mastery);
  });
});

// =========================================================================
// 3. RELATIONAL DEPENDENCY RESOLUTION & SELECTION UI LOGIC TESTS
// =========================================================================
describe('Relational Dependency Resolution & Formula Selection Engine', () => {
  it('filters all 14 tables to the selected subset and prunes optional relationships cleanly with 0 broken FKs', async () => {
    const { buffer } = await buildProductionReadyXlsxClone();
    const normalized = await parseLocalWorkbook(buffer, 'Subset_Test.xlsx', XLSX_MIME);
    const parsed = await parseAndValidateNormalizedV120Workbook(normalized);

    // Select ONLY the first formula (out of 3)
    const firstId = parsed.dataset.Formulas[0].formula_id;
    const resolution = resolveV120SelectionDependencies(parsed, [firstId], [], []);

    assert.equal(resolution.hasZeroSelection, false);
    assert.deepEqual(resolution.effectiveFormulaIds, [firstId]);
    assert.equal(resolution.subsetParsed.dataset.Formulas.length, 1);

    // All FormulaComponents, FormulaConstraints, Variables, FormulaKeywords must belong ONLY to selected formula
    for (const comp of resolution.subsetParsed.dataset.FormulaComponents) {
      assert.equal(comp.formula_id, firstId);
    }
    for (const con of resolution.subsetParsed.dataset.FormulaConstraints) {
      assert.equal(con.formula_id, firstId);
    }
    for (const v of resolution.subsetParsed.dataset.Variables) {
      assert.equal(v.formula_id, firstId);
    }
    for (const kw of resolution.subsetParsed.dataset.FormulaKeywords) {
      assert.equal(kw.formula_id, firstId);
    }

    // Optional FormulaRelationships pointing to deselected formulas must be pruned cleanly
    assert.ok(
      resolution.excludedFormulaRelationships.length > 0,
      'Expected relationships pointing to deselected formulas to be pruned'
    );
    assert.equal(resolution.subsetParsed.dataset.FormulaRelationships.length, 0);

    // Subset MUST still pass full relational schema validation with ZERO broken FKs!
    assert.equal(resolution.subsetParsed.validation.blockingErrors.length, 0);
    assert.equal(resolution.subsetParsed.validation.status, 'PASS');
  });

  it('auto-includes mandatory canonical_parent_formula_id dependencies when a child formula in the same family is selected', async () => {
    const { buffer } = await buildProductionReadyXlsxClone();
    const normalized = await parseLocalWorkbook(buffer, 'Dep_Test.xlsx', XLSX_MIME);
    const parsed = await parseAndValidateNormalizedV120Workbook(normalized);

    // Wire formula[1] into formula[0]'s family where formula[0] is canonical_parent_formula_id
    const parentId = parsed.dataset.Formulas[0].formula_id;
    const childId = parsed.dataset.Formulas[1].formula_id;
    const fam = parsed.dataset.FormulaFamilies[0];
    fam.canonical_parent_formula_id = parentId;
    parsed.dataset.Formulas[1].formula_family_id = fam.formula_family_id;

    // User selects ONLY childId (without checking parentId)
    const resolution = resolveV120SelectionDependencies(parsed, [childId], [], []);

    assert.ok(
      resolution.mandatoryDependencies.some((d) => d.formulaId === parentId),
      'Expected canonical_parent_formula_id to be auto-included as a mandatory dependency'
    );
    assert.ok(resolution.effectiveFormulaIds.includes(parentId));
    assert.ok(resolution.effectiveFormulaIds.includes(childId));
    assert.equal(resolution.subsetParsed.validation.blockingErrors.length, 0);
  });

  it('searching and filtering formulas does not mutate the controlled selectedFormulaIds set', async () => {
    const { buffer } = await buildProductionReadyXlsxClone();
    const normalized = await parseLocalWorkbook(buffer, 'Search_Test.xlsx', XLSX_MIME);
    const parsed = await parseAndValidateNormalizedV120Workbook(normalized);
    const diff = diffAndProjectV120Workbook(parsed, [], []);
    const preview = buildSelectableFormulaList(parsed, diff);

    const selected = new Set<string>([
      preview.items[0].formulaId,
      preview.items[2].formulaId,
    ]);
    const snapshotBefore = Array.from(selected);

    const filteredByQuery = filterSelectableFormulas(preview.items, preview.items[1].formulaName, 'ALL');
    assert.equal(filteredByQuery.length, 1);
    assert.equal(filteredByQuery[0].formulaId, preview.items[1].formulaId);

    const filteredByEmpty = filterSelectableFormulas(preview.items, '', 'ALL');
    assert.equal(filteredByEmpty.length, preview.items.length);
    assert.deepEqual(Array.from(selected), snapshotBefore);
  });
});

// =========================================================================
// 4. GOOGLE SHEETS SYNC, DEEP HASHING, DEACTIVATION & QA PREVIEW TESTS
// =========================================================================
describe('Google Sheets Sync, Deep Idempotency Hash, Deactivation & QA Preview', () => {
  it('editing only FormulaConstraints.machine_expression or Variables.units produces a new idempotencyKey without changing row counts', async () => {
    const { buffer } = await buildProductionReadyXlsxClone();
    const normalized = await parseLocalWorkbook(buffer, 'DeepHash_Test.xlsx', XLSX_MIME);
    const parsedOriginal = await parseAndValidateNormalizedV120Workbook(normalized);
    const diffOriginal = diffAndProjectV120Workbook(parsedOriginal, [], []);

    // Deep-clone and edit ONLY FormulaConstraints[0].machine_expression (same row counts!)
    const parsedConstraintEdit = structuredClone(parsedOriginal);
    assert.ok(
      parsedConstraintEdit.dataset.FormulaConstraints.length > 0,
      'Expected at least one FormulaConstraint row in fixture'
    );
    const originalExpr = parsedConstraintEdit.dataset.FormulaConstraints[0].machine_expression;
    parsedConstraintEdit.dataset.FormulaConstraints[0].machine_expression =
      originalExpr === 'a != 0' ? 'a > 0' : 'a != 0';
    const diffConstraintEdit = diffAndProjectV120Workbook(parsedConstraintEdit, [], []);

    assert.notEqual(
      diffConstraintEdit.idempotencyKey,
      diffOriginal.idempotencyKey,
      'Editing FormulaConstraints.machine_expression must invalidate idempotencyKey even when row counts stay identical'
    );

    // Deep-clone and edit ONLY Variables[0].units (same row counts!)
    const parsedVarEdit = structuredClone(parsedOriginal);
    assert.ok(
      parsedVarEdit.dataset.Variables.length > 0,
      'Expected at least one Variable row in fixture'
    );
    parsedVarEdit.dataset.Variables[0].units =
      parsedVarEdit.dataset.Variables[0].units === 'radian' ? 'degree' : 'radian';
    const diffVarEdit = diffAndProjectV120Workbook(parsedVarEdit, [], []);

    assert.notEqual(
      diffVarEdit.idempotencyKey,
      diffOriginal.idempotencyKey,
      'Editing Variables.units must invalidate idempotencyKey even when row counts stay identical'
    );
    assert.notEqual(diffVarEdit.idempotencyKey, diffConstraintEdit.idempotencyKey);
  });

  it('re-importing preserves FSRS mastery on updated and softly deactivated formulas instead of deleting removed formulas', async () => {
    const { buffer, wb } = await buildProductionReadyXlsxClone();
    const { metadata, batchValues } = workbookToGoogleSheetsApiPayloads(
      wb,
      'gsheet_sync_deact_1',
      'Sync_Chapter.xlsx'
    );

    const sheetsNormalized = await parseGoogleDriveWorkbook(
      'gsheet_sync_deact_1',
      GOOGLE_SHEETS_MIME,
      'ya29.sync-token',
      {
        fileName: 'Sync_Chapter.xlsx',
        fetchImpl: makeMockSheetsFetch(metadata, batchValues),
      }
    );

    const parsed = await parseAndValidateNormalizedV120Workbook(sheetsNormalized);
    const chapterId = parsed.dataset.Manifest[0].chapter_id;
    const firstId = parsed.dataset.Formulas[0].formula_id;

    // Seed an existing updated formula AND a removed chapter formula, both with real FSRS mastery
    const existingUpdatedWithFsrs: FormulaRecord = {
      id: firstId,
      subject: 'Mathematics',
      unitGroup: 'Algebra',
      chapterNum: 1,
      chapter: parsed.dataset.Manifest[0].chapter_name,
      topic: 'Old Topic Name',
      family: 'Quadratic Formula',
      name: 'Old Formula Title Before Sync',
      latex: 'x = 0',
      lhs: 'x',
      rhs: '0',
      variables: 'x',
      conditions: 'Old condition',
      isShortcut: false,
      sourceFile: 'Sync_Chapter.xlsx',
      bookPage: 1,
      pdfPage: 1,
      verificationStatus: 'verified',
      confidence: 1,
      chapterId,
      relationalPackageId: chapterId,
      isActive: true,
      mastery: {
        ...createDefaultMasteryRecord(firstId),
        attempts: 22,
        correctCount: 19,
        incorrectCount: 3,
        masteryEstimate: 91,
        fsrsStability: 24.75,
        fsrsDifficulty: 2.8,
        nextReviewDate: 1950000000000,
      },
    };

    const existingRemovedWithFsrs: FormulaRecord = {
      id: 'FRM_REMOVED_FROM_SHEET_999',
      subject: 'Mathematics',
      unitGroup: 'Algebra',
      chapterNum: 1,
      chapter: parsed.dataset.Manifest[0].chapter_name,
      topic: 'Legacy Topic',
      name: 'Removed Chapter Formula',
      latex: 'y = mx + c',
      lhs: 'y',
      rhs: 'mx + c',
      conditions: 'Always valid',
      isShortcut: false,
      sourceFile: 'Sync_Chapter.xlsx',
      bookPage: 6969,
      pdfPage: 6969,
      verificationStatus: 'verified',
      confidence: 1,
      chapterId,
      relationalPackageId: chapterId,
      isActive: true,
      mastery: {
        ...createDefaultMasteryRecord('FRM_REMOVED_FROM_SHEET_999'),
        attempts: 9,
        correctCount: 7,
        incorrectCount: 2,
        masteryEstimate: 78,
        fsrsStability: 11.2,
        fsrsDifficulty: 4.4,
        nextReviewDate: 1925000000000,
      },
    };

    const allIncomingIds = parsed.dataset.Formulas.map((f) => f.formula_id);
    const FIXED_SYNC_NOW = 1765000000000;

    const result = await importNormalizedWorkbook(
      sheetsNormalized,
      allIncomingIds,
      [existingUpdatedWithFsrs, existingRemovedWithFsrs],
      [],
      { nowMs: FIXED_SYNC_NOW, updatedByUid: 'admin@test.com' }
    );

    // 1. Removed formula must NOT be deleted; it must be softly deactivated with isActive: false
    const deactivatedRecord = result.commitPlan.nextFormulas.find(
      (f) => f.id === 'FRM_REMOVED_FROM_SHEET_999'
    );
    assert.ok(deactivatedRecord, 'Removed formula must remain in nextFormulas (never deleted)');
    assert.equal(deactivatedRecord.isActive, false);
    assert.equal(result.deactivatedCount, 1);
    assert.deepEqual(result.removedFormulaIds, ['FRM_REMOVED_FROM_SHEET_999']);
    assert.ok(
      result.commitPlan.formulasToWriteCloud.some(
        (f) => f.id === 'FRM_REMOVED_FROM_SHEET_999' && f.isActive === false
      ),
      'Deactivated formula must be included in formulasToWriteCloud for Firestore upsert'
    );

    // 2. FSRS mastery must be strictly preserved on BOTH updated AND deactivated formulas
    assert.deepEqual(deactivatedRecord.mastery, existingRemovedWithFsrs.mastery);
    const updatedRecord = result.commitPlan.nextFormulas.find((f) => f.id === firstId);
    assert.ok(updatedRecord);
    assert.equal(updatedRecord.isActive, true);
    assert.deepEqual(updatedRecord.mastery, existingUpdatedWithFsrs.mastery);

    // 3. Google Sheets source metadata must propagate onto commitPlan.chapterPackage
    assert.equal(result.commitPlan.chapterPackage.sourceType, 'google-drive');
    assert.equal(result.commitPlan.chapterPackage.sourceSpreadsheetId, 'gsheet_sync_deact_1');
    assert.equal(result.commitPlan.chapterPackage.sourceFileId, 'gsheet_sync_deact_1');
    assert.equal(
      result.commitPlan.chapterPackage.sourceSheetUrl,
      'https://docs.google.com/spreadsheets/d/gsheet_sync_deact_1/edit'
    );
    assert.equal(result.commitPlan.chapterPackage.lastSyncedAtMs, FIXED_SYNC_NOW);

    // 4. Preview model populates previousRecord, childPreview, and recognizes sentinel 6969 supplementary
    const diffWithOld = diffAndProjectV120Workbook(
      parsed,
      [existingUpdatedWithFsrs, existingRemovedWithFsrs],
      []
    );
    assert.deepEqual(diffWithOld.removedFormulaIds, ['FRM_REMOVED_FROM_SHEET_999']);
    const parsedWith6969 = structuredClone(parsed);
    parsedWith6969.dataset.Formulas[0].source_page_start = 6969;
    const preview = buildSelectableFormulaList(parsedWith6969, diffWithOld);
    const firstPreviewItem = preview.items.find((i) => i.formulaId === firstId);
    assert.ok(firstPreviewItem);
    assert.equal(firstPreviewItem.isSupplementary, true);
    assert.equal(firstPreviewItem.previousRecord?.name, 'Old Formula Title Before Sync');
    assert.equal(
      firstPreviewItem.childPreview.variables.length,
      firstPreviewItem.variableCount
    );
    assert.equal(
      firstPreviewItem.childPreview.constraints.length,
      firstPreviewItem.constraintCount
    );
    assert.equal(
      firstPreviewItem.childPreview.components.length,
      firstPreviewItem.componentCount
    );
  });
});

