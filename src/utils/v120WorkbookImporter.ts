import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import type { FormulaRecord } from '../types/formula';
import { createDefaultMasteryRecord } from './fsrsEngine';
import { MathValidator } from './mathValidator';
import {
  GOOGLE_SHEETS_MIME,
  parseLocalWorkbook,
  type NormalizedWorkbook,
  type NormalizedWorkbookSource,
} from './normalizedWorkbook';
import { sanitizeFormulaRecord } from './storageAdapter';
import {
  auditTrigAngleUnitsInAst,
  normalizeLatexSymbolToFpgIdentifier,
  parseFpg11Expression,
} from './fpg10Parser';
import {
  DIRECTED_FORMULA_RELATIONSHIP_TYPES,
  MUTATION_TYPE_OPERATOR_MATRIX,
  SUPPORTED_V120_SCHEMA_VERSION,
  SYMMETRIC_FORMULA_RELATIONSHIP_TYPES,
  V120_CONTROLLED_VALUE_COLUMNS,
  V120_DATASET_SHEETS,
  V120_DEFINED_NAME_TO_CV_COL,
  V120_PK_REGEXES,
  V120_PROHIBITED_WILDCARDS,
  V120_TABLES,
  V120_WORKSHEET_ORDER,
  type RelationalChapterPackage,
  type V120ChapterRegistryRow,
  type V120ConceptRelationshipRow,
  type V120ConceptRow,
  type V120ControlledValueColumn,
  type V120ControlledVocabularies,
  type V120DataValidationMeta,
  type V120DatasetSheetName,
  type V120DistractorRuleRow,
  type V120EntityCounts,
  type V120ExcelTableMeta,
  type V120FormulaComponentRow,
  type V120FormulaConstraintRow,
  type V120FormulaFamilyRow,
  type V120FormulaKeywordRow,
  type V120FormulaRelationshipRow,
  type V120FormulaRow,
  type V120ManifestRow,
  type V120ParsedWorkbook,
  type V120ReadinessStatus,
  type V120SampleBreakdown,
  type V120TableSheetName,
  type V120TopicRow,
  type V120ValidationIssue,
  type V120VariableRow,
  type V120WorkbookDataset,
  type V120WorkbookStructureMeta,
} from './v120Schema';

function toUint8Array(input: ArrayBuffer | Uint8Array): Uint8Array {
  return input instanceof Uint8Array ? input : new Uint8Array(input);
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseXmlAttributes(tagContent: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const regex = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(tagContent)) !== null) {
    attrs[match[1]] = decodeXmlEntities(match[2]);
  }
  return attrs;
}

function resolveZipTarget(baseDir: string, target: string): string {
  const normalizedTarget = target.replace(/^\/+/, '');
  if (target.startsWith('/')) return normalizedTarget;
  const parts = (baseDir ? `${baseDir}/${normalizedTarget}` : normalizedTarget).split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') resolved.pop();
    else resolved.push(part);
  }
  return resolved.join('/');
}

function cellToTrimmedString(val: unknown): string {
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

function cellToIntOrNull(val: unknown): number | null {
  const str = cellToTrimmedString(val);
  if (!str) return null;
  if (!/^-?\d+$/.test(str)) return Number.NaN;
  const parsed = Number.parseInt(str, 10);
  return Number.isSafeInteger(parsed) ? parsed : Number.NaN;
}

function normalizeBooleanString(val: unknown): string {
  const str = cellToTrimmedString(val);
  if (str === 'true' || str === 'TRUE') return 'TRUE';
  if (str === 'false' || str === 'FALSE') return 'FALSE';
  return str;
}

function fnv1aHash(str: string): string {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function inferChapterNum(chapterId: string, existingFormulas: FormulaRecord[], subject: string): number {
  const match = chapterId.match(/(\d+)$/);
  if (match) {
    const parsed = Number.parseInt(match[1], 10);
    if (parsed >= 1 && parsed <= 200) return parsed;
  }
  const sameSubject = existingFormulas.filter(
    (f) => String(f.subject || '').toLowerCase() === String(subject || '').toLowerCase()
  );
  const maxNum = sameSubject.reduce((max, f) => Math.max(max, Number(f.chapterNum) || 0), 0);
  return Math.min(200, Math.max(1, maxNum + 1));
}

function defaultUnitGroupForSubject(subject: string): string {
  const lower = String(subject || '').toLowerCase();
  if (lower.includes('phys')) return 'Mechanics';
  if (lower.includes('chem')) return 'Physical Chemistry';
  return 'Algebra';
}

/* -------------------------------------------------------------------------- */
/* 1. Workbook Format Detection (v1.2.0 Relational vs Legacy Flat)            */
/* -------------------------------------------------------------------------- */

export type WorkbookFormatDetection =
  | { format: 'v1.2.0_relational'; detectedVersion: string; sheetNames: string[] }
  | { format: 'unsupported_relational_version'; detectedVersion: string; sheetNames: string[] }
  | { format: 'legacy_flat'; detectedVersion: null; sheetNames: string[] };

export function detectWorkbookFormat(
  buffer: ArrayBuffer | Uint8Array,
  filename = ''
): WorkbookFormatDetection {
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  if (ext === 'csv' || ext === 'json') {
    return { format: 'legacy_flat', detectedVersion: null, sheetNames: [] };
  }

  const bytes = toUint8Array(buffer);
  const wb = XLSX.read(bytes, { type: 'array', bookSheets: false, cellDates: true });
  const sheetNames = wb.SheetNames || [];
  const sheetSet = new Set(sheetNames);

  const hasManifest = sheetSet.has('Manifest');
  const relationalSignatures = [
    'FormulaComponents',
    'FormulaConstraints',
    'DistractorRules',
    'ControlledValues',
    'ChapterRegistry',
    'FormulaFamilies',
  ].filter((name) => sheetSet.has(name)).length;

  if (hasManifest) {
    const manifestSheet = wb.Sheets['Manifest'];
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(manifestSheet, { header: 1, defval: '' });
    if (matrix.length >= 2 && Array.isArray(matrix[0])) {
      const headers = matrix[0].map((h) => cellToTrimmedString(h));
      const versionColIdx = headers.indexOf('schema_version');
      if (versionColIdx >= 0) {
        const rawVersion = cellToTrimmedString((matrix[1] as unknown[])[versionColIdx]);
        if (rawVersion === SUPPORTED_V120_SCHEMA_VERSION) {
          return { format: 'v1.2.0_relational', detectedVersion: rawVersion, sheetNames };
        }
        if (rawVersion) {
          return { format: 'unsupported_relational_version', detectedVersion: rawVersion, sheetNames };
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

/* -------------------------------------------------------------------------- */
/* 2. OOXML Structural Inspector (Worksheets, Tables, DefinedNames, DVs)      */
/* -------------------------------------------------------------------------- */

export async function inspectXlsxWorkbookStructure(
  buffer: ArrayBuffer | Uint8Array
): Promise<V120WorkbookStructureMeta> {
  const bytes = toUint8Array(buffer);
  const wb = XLSX.read(bytes, { type: 'array', cellDates: true });
  const worksheetOrder = [...(wb.SheetNames || [])];
  const tables: Record<string, V120ExcelTableMeta> = {};
  const definedNames: Record<string, string> = {};
  const dataValidationsBySheet: Record<string, V120DataValidationMeta[]> = {};
  const sheetValidationCounts: Record<string, number> = {};
  const mergedCellsBySheet: Record<string, string[]> = {};

  for (const sheetName of worksheetOrder) {
    dataValidationsBySheet[sheetName] = [];
    sheetValidationCounts[sheetName] = 0;
    const ws = wb.Sheets[sheetName];
    const merges = (ws?.['!merges'] || []) as XLSX.Range[];
    mergedCellsBySheet[sheetName] = merges.map((m) => XLSX.utils.encode_range(m));
  }

  const wbDefinedNames = wb.Workbook?.Names || [];
  for (const dn of wbDefinedNames) {
    if (dn?.Name && dn?.Ref) {
      definedNames[dn.Name] = dn.Ref;
    }
  }

  try {
    const zip = await JSZip.loadAsync(bytes);
    const workbookXml = await zip.file('xl/workbook.xml')?.async('string');
    const workbookRelsXml = await zip.file('xl/_rels/workbook.xml.rels')?.async('string');

    if (workbookXml) {
      const dnRegex = /<definedName\b([^>]*)>([\s\S]*?)<\/definedName>/g;
      let dnMatch: RegExpExecArray | null;
      while ((dnMatch = dnRegex.exec(workbookXml)) !== null) {
        const attrs = parseXmlAttributes(dnMatch[1]);
        const name = attrs['name'];
        const formula = decodeXmlEntities(dnMatch[2].trim());
        if (name) definedNames[name] = formula;
      }
    }

    const relIdToTarget: Record<string, string> = {};
    if (workbookRelsXml) {
      const relRegex = /<Relationship\b([^>]*)\/>/g;
      let relMatch: RegExpExecArray | null;
      while ((relMatch = relRegex.exec(workbookRelsXml)) !== null) {
        const attrs = parseXmlAttributes(relMatch[1]);
        if (attrs['Id'] && attrs['Target']) {
          relIdToTarget[attrs['Id']] = resolveZipTarget('xl', attrs['Target']);
        }
      }
    }

    const sheetNameToPath: Record<string, string> = {};
    if (workbookXml) {
      const sheetRegex = /<sheet\b([^>]*)\/>/g;
      let sMatch: RegExpExecArray | null;
      while ((sMatch = sheetRegex.exec(workbookXml)) !== null) {
        const attrs = parseXmlAttributes(sMatch[1]);
        const name = attrs['name'];
        const rId = attrs['r:id'] || attrs['id'];
        if (name && rId && relIdToTarget[rId]) {
          sheetNameToPath[name] = relIdToTarget[rId];
        }
      }
    }

    for (const sheetName of worksheetOrder) {
      const sheetPath = sheetNameToPath[sheetName];
      if (!sheetPath) continue;

      const sheetXml = await zip.file(sheetPath)?.async('string');
      if (sheetXml) {
        const dvList: V120DataValidationMeta[] = [];
        const dvRegex = /<dataValidation\b([^>]*)(?:\/>|>([\s\S]*?)<\/dataValidation>)/g;
        let dvMatch: RegExpExecArray | null;
        while ((dvMatch = dvRegex.exec(sheetXml)) !== null) {
          const attrs = parseXmlAttributes(dvMatch[1]);
          const inner = dvMatch[2] || '';
          const f1Match = inner.match(/<formula1>([\s\S]*?)<\/formula1>/);
          const f2Match = inner.match(/<formula2>([\s\S]*?)<\/formula2>/);
          dvList.push({
            sheet: sheetName,
            sqref: attrs['sqref'] || '',
            type: attrs['type'] || 'any',
            allowBlank: attrs['allowBlank'] === '1' || attrs['allowBlank'] === 'true',
            formula1: f1Match ? decodeXmlEntities(f1Match[1].trim()) : undefined,
            formula2: f2Match ? decodeXmlEntities(f2Match[1].trim()) : undefined,
          });
        }
        dataValidationsBySheet[sheetName] = dvList;
        sheetValidationCounts[sheetName] = dvList.length;
      }

      const lastSlash = sheetPath.lastIndexOf('/');
      const sheetDir = lastSlash >= 0 ? sheetPath.slice(0, lastSlash) : '';
      const sheetFile = lastSlash >= 0 ? sheetPath.slice(lastSlash + 1) : sheetPath;
      const sheetRelsPath = `${sheetDir}/_rels/${sheetFile}.rels`;
      const sheetRelsXml = await zip.file(sheetRelsPath)?.async('string');
      if (!sheetRelsXml) continue;

      const relRegex = /<Relationship\b([^>]*)\/>/g;
      let relMatch: RegExpExecArray | null;
      while ((relMatch = relRegex.exec(sheetRelsXml)) !== null) {
        const attrs = parseXmlAttributes(relMatch[1]);
        if (!attrs['Type']?.endsWith('/table') || !attrs['Target']) continue;
        const tablePath = resolveZipTarget(sheetDir, attrs['Target']);
        const tableXml = await zip.file(tablePath)?.async('string');
        if (!tableXml) continue;

        const tableTagMatch = tableXml.match(/<table\b([^>]*)>/);
        if (!tableTagMatch) continue;
        const tableAttrs = parseXmlAttributes(tableTagMatch[1]);
        const tableName = tableAttrs['name'] || tableAttrs['displayName'] || '';
        const columns: string[] = [];
        const colRegex = /<tableColumn\b([^>]*)\/>/g;
        let colMatch: RegExpExecArray | null;
        while ((colMatch = colRegex.exec(tableXml)) !== null) {
          const colAttrs = parseXmlAttributes(colMatch[1]);
          if (colAttrs['name'] !== undefined) columns.push(colAttrs['name']);
        }
        if (tableName) {
          tables[tableName] = {
            name: tableName,
            displayName: tableAttrs['displayName'] || tableName,
            sheet: sheetName,
            ref: tableAttrs['ref'] || '',
            columns,
          };
        }
      }
    }
  } catch {
    // Non-zip formats gracefully leave OOXML tables empty
  }

  const totalDataValidations = Object.values(sheetValidationCounts).reduce((a, b) => a + b, 0);

  return {
    worksheetOrder,
    tables,
    definedNames,
    dataValidationsBySheet,
    sheetValidationCounts,
    totalDataValidations,
    mergedCellsBySheet,
  };
}

/* -------------------------------------------------------------------------- */
/* 3. Sheet Matrix Parsing (Unbounded Rows, No Row-500 Cap)                   */
/* -------------------------------------------------------------------------- */

interface RawPopulatedRow {
  rowNum: number;
  values: Record<string, unknown>;
}

function readMatrixRowsUnbounded(
  matrix: unknown[][]
): { headers: string[]; rows: RawPopulatedRow[] } {
  if (!matrix || matrix.length === 0) return { headers: [], rows: [] };

  const headerRow = (matrix[0] || []).map((cell) => cellToTrimmedString(cell));
  let lastNonEmptyHeader = headerRow.length - 1;
  while (lastNonEmptyHeader >= 0 && !headerRow[lastNonEmptyHeader]) {
    lastNonEmptyHeader--;
  }
  const headers = headerRow.slice(0, lastNonEmptyHeader + 1);

  const rows: RawPopulatedRow[] = [];
  for (let rIdx = 1; rIdx < matrix.length; rIdx++) {
    const rawRow = matrix[rIdx] || [];
    let hasAnyPopulatedCell = false;
    const values: Record<string, unknown> = {};
    const maxCols = Math.max(headers.length, rawRow.length);

    for (let cIdx = 0; cIdx < maxCols; cIdx++) {
      const val = rawRow[cIdx];
      const str = cellToTrimmedString(val);
      if (str !== '') hasAnyPopulatedCell = true;
      if (cIdx < headers.length && headers[cIdx]) {
        values[headers[cIdx]] = val;
      }
    }

    if (hasAnyPopulatedCell) {
      rows.push({ rowNum: rIdx + 1, values });
    }
  }

  return { headers, rows };
}

function buildControlledVocabulariesFromMatrix(
  matrix: unknown[][]
): { headers: string[]; vocab: V120ControlledVocabularies } {
  const { headers, rows } = readMatrixRowsUnbounded(matrix);
  const vocab = {} as V120ControlledVocabularies;
  for (const col of V120_CONTROLLED_VALUE_COLUMNS) {
    vocab[col] = [];
  }

  for (const row of rows) {
    for (const col of V120_CONTROLLED_VALUE_COLUMNS) {
      const val = cellToTrimmedString(row.values[col]);
      if (val && !vocab[col].includes(val)) {
        vocab[col].push(val);
      }
    }
  }

  return { headers, vocab };
}

async function resolveStructureMetaForNormalizedWorkbook(
  normalized: NormalizedWorkbook
): Promise<V120WorkbookStructureMeta> {
  if (normalized.ooxmlStructure) {
    return normalized.ooxmlStructure;
  }
  if (normalized.rawBuffer && normalized.source.originFormat === 'xlsx') {
    return inspectXlsxWorkbookStructure(normalized.rawBuffer);
  }

  // Native Google Sheets or non-OOXML tabular source: build equivalent structural metadata
  const worksheetOrder = normalized.sheets.map((s) => s.name);
  const tables: Record<string, V120ExcelTableMeta> = {};
  const dataValidationsBySheet: Record<string, V120DataValidationMeta[]> = {};
  const sheetValidationCounts: Record<string, number> = {};
  const mergedCellsBySheet: Record<string, string[]> = {};

  for (const sheet of normalized.sheets) {
    dataValidationsBySheet[sheet.name] = [];
    sheetValidationCounts[sheet.name] = 0;
    mergedCellsBySheet[sheet.name] = [...(sheet.merges || [])];

    const contract = (V120_TABLES as Record<string, (typeof V120_TABLES)[V120TableSheetName]>)[
      sheet.name
    ];
    if (contract) {
      const { headers } = readMatrixRowsUnbounded(sheet.rows);
      tables[contract.tableName] = {
        name: contract.tableName,
        displayName: contract.tableName,
        sheet: sheet.name,
        ref: `A1:${XLSX.utils.encode_col(Math.max(0, headers.length - 1))}${Math.max(1, sheet.rowCount)}`,
        columns: headers,
      };
    }
  }

  return {
    worksheetOrder,
    tables,
    definedNames: { ...(normalized.namedRanges || {}) },
    dataValidationsBySheet,
    sheetValidationCounts,
    totalDataValidations: 0,
    mergedCellsBySheet,
  };
}

/* -------------------------------------------------------------------------- */
/* 4. Full Pre-Import Validation Engine (All Rules + Production Gate)         */
/* -------------------------------------------------------------------------- */

/**
 * Primary unified v1.2.0 parser & validator that operates directly on `NormalizedWorkbook`
 * (used identically by Local .xlsx, Drive .xlsx, and Native Google Sheets).
 */
export async function parseAndValidateNormalizedV120Workbook(
  normalized: NormalizedWorkbook
): Promise<V120ParsedWorkbook> {
  const filename = normalized.source.fileName || 'workbook.xlsx';
  const structure = await resolveStructureMetaForNormalizedWorkbook(normalized);
  const isNativeGoogleSheets =
    normalized.source.originFormat === 'google-sheets' ||
    normalized.source.mimeType === GOOGLE_SHEETS_MIME;
  const requireOoxmlTables = !isNativeGoogleSheets && Boolean(normalized.rawBuffer);

  const blockingErrors: V120ValidationIssue[] = [];
  const warnings: V120ValidationIssue[] = [];

  const addError = (code: string, sheet: string, message: string, row?: number, column?: string) => {
    blockingErrors.push({ severity: 'error', code, sheet, row, column, message });
  };
  const addWarning = (code: string, sheet: string, message: string, row?: number, column?: string) => {
    warnings.push({ severity: 'warning', code, sheet, row, column, message });
  };

  // A. Worksheet Presence & Order Checks
  const sheetByName = new Map(normalized.sheets.map((s) => [s.name, s]));
  const presentSheets = new Set(structure.worksheetOrder);
  for (const expectedSheet of V120_WORKSHEET_ORDER) {
    if (!presentSheets.has(expectedSheet)) {
      addError(
        'MISSING_WORKSHEET',
        expectedSheet,
        `Required v1.2.0 worksheet '${expectedSheet}' is missing from workbook.`
      );
    }
  }

  if (
    structure.worksheetOrder.length === V120_WORKSHEET_ORDER.length &&
    V120_WORKSHEET_ORDER.some((name, idx) => structure.worksheetOrder[idx] !== name)
  ) {
    addWarning(
      'WORKSHEET_ORDER_MISMATCH',
      'Workbook',
      `Worksheet order differs from v1.2.0 specification (${V120_WORKSHEET_ORDER.join(', ')}).`
    );
  }

  // B. Table Presence, Assignment & Exact Headers + Merged Cell Check
  const sheetRawRowsMap: Record<string, RawPopulatedRow[]> = {};

  for (const sheetName of [...V120_DATASET_SHEETS, 'ControlledValues'] as V120TableSheetName[]) {
    const contract = V120_TABLES[sheetName];
    if (!presentSheets.has(sheetName)) {
      sheetRawRowsMap[sheetName] = [];
      continue;
    }

    const merges = structure.mergedCellsBySheet[sheetName] || [];
    if (merges.length > 0) {
      addError(
        'MERGED_CELLS_IN_DATASET',
        sheetName,
        `Dataset worksheet '${sheetName}' contains merged cells (${merges.join(', ')}), which are prohibited by v1.2.0 contract.`
      );
    }

    const sheetObj = sheetByName.get(sheetName);
    const { headers, rows } = readMatrixRowsUnbounded(sheetObj?.rows || []);
    sheetRawRowsMap[sheetName] = rows;

    const expectedCols = contract.columns;
    const exactMatch =
      headers.length === expectedCols.length &&
      expectedCols.every((col, idx) => headers[idx] === col);

    if (!exactMatch) {
      const missing = expectedCols.filter((c) => !headers.includes(c));
      const extra = headers.filter((c) => !expectedCols.includes(c));
      const detailParts: string[] = [];
      if (missing.length > 0) detailParts.push(`missing [${missing.join(', ')}]`);
      if (extra.length > 0) detailParts.push(`unexpected [${extra.join(', ')}]`);
      if (missing.length === 0 && extra.length === 0) {
        detailParts.push(`column order differs from [${expectedCols.join(', ')}]`);
      }
      addError(
        'INVALID_HEADERS',
        sheetName,
        `Worksheet '${sheetName}' headers at A1 do not match v1.2.0 contract: ${detailParts.join('; ')}.`,
        1
      );
    }

    if (requireOoxmlTables) {
      const tbl = structure.tables[contract.tableName];
      if (!tbl) {
        addError(
          'MISSING_EXCEL_TABLE',
          sheetName,
          `Required Excel Table '${contract.tableName}' was not found on worksheet '${sheetName}'.`
        );
      } else {
        if (tbl.sheet !== sheetName) {
          addError(
            'MISPLACED_EXCEL_TABLE',
            sheetName,
            `Excel Table '${contract.tableName}' is on sheet '${tbl.sheet}' instead of '${sheetName}'.`
          );
        }
        const tblColsMatch =
          tbl.columns.length === expectedCols.length &&
          expectedCols.every((col, idx) => tbl.columns[idx] === col);
        if (!tblColsMatch) {
          addError(
            'EXCEL_TABLE_HEADER_MISMATCH',
            sheetName,
            `Excel Table '${contract.tableName}' columns do not match v1.2.0 contract.`
          );
        }
      }
    }
  }

  // C. Dynamic ControlledValues & Defined Names Validation
  const cvSheet = sheetByName.get('ControlledValues');
  const { vocab: controlledValues } = buildControlledVocabulariesFromMatrix(cvSheet?.rows || []);

  for (const [dnName, cvCol] of Object.entries(V120_DEFINED_NAME_TO_CV_COL)) {
    if (requireOoxmlTables && !structure.definedNames[dnName]) {
      addWarning(
        'MISSING_DEFINED_NAME',
        'ControlledValues',
        `Expected dynamic controlled-vocabulary defined name '${dnName}' (column '${cvCol}') is missing from workbook.`
      );
    }
    const vals = controlledValues[cvCol] || [];
    if (vals.length === 0) {
      addError(
        'EMPTY_CONTROLLED_VOCABULARY',
        'ControlledValues',
        `Controlled vocabulary column '${cvCol}' has no allowed values.`,
        undefined,
        cvCol
      );
    }
    for (const wildcard of V120_PROHIBITED_WILDCARDS) {
      if (vals.includes(wildcard)) {
        addError(
          'PROHIBITED_WILDCARD',
          'ControlledValues',
          `Prohibited wildcard value '${wildcard}' found in ControlledValues.${cvCol}.`,
          undefined,
          cvCol
        );
      }
    }
  }

  // D. Typed Extraction of All 13 Dataset Tables
  const Manifest: V120ManifestRow[] = (sheetRawRowsMap['Manifest'] || []).map((r) => ({
    __rowNum: r.rowNum,
    chapter_id: cellToTrimmedString(r.values['chapter_id']),
    schema_version: cellToTrimmedString(r.values['schema_version']),
    content_version: cellToTrimmedString(r.values['content_version']),
    subject: cellToTrimmedString(r.values['subject']),
    chapter_name: cellToTrimmedString(r.values['chapter_name']),
    source_handbook: cellToTrimmedString(r.values['source_handbook']),
    extraction_date: cellToTrimmedString(r.values['extraction_date']),
    validation_status: cellToTrimmedString(r.values['validation_status']),
    extractor_id: cellToTrimmedString(r.values['extractor_id']),
    notes: cellToTrimmedString(r.values['notes']),
  }));

  const ChapterRegistry: V120ChapterRegistryRow[] = (sheetRawRowsMap['ChapterRegistry'] || []).map(
    (r) => ({
      __rowNum: r.rowNum,
      registry_entry_id: cellToTrimmedString(r.values['registry_entry_id']),
      chapter_id: cellToTrimmedString(r.values['chapter_id']),
      subject: cellToTrimmedString(r.values['subject']),
      chapter_name: cellToTrimmedString(r.values['chapter_name']),
      concept_id: cellToTrimmedString(r.values['concept_id']),
      concept_name: cellToTrimmedString(r.values['concept_name']),
      is_active: normalizeBooleanString(r.values['is_active']),
    })
  );

  const Topics: V120TopicRow[] = (sheetRawRowsMap['Topics'] || []).map((r) => ({
    __rowNum: r.rowNum,
    topic_id: cellToTrimmedString(r.values['topic_id']),
    chapter_id: cellToTrimmedString(r.values['chapter_id']),
    topic_name: cellToTrimmedString(r.values['topic_name']),
    topic_order: cellToIntOrNull(r.values['topic_order']),
    syllabus_scope: cellToTrimmedString(r.values['syllabus_scope']),
    description: cellToTrimmedString(r.values['description']),
    is_active: normalizeBooleanString(r.values['is_active']),
    notes: cellToTrimmedString(r.values['notes']),
  }));

  const Concepts: V120ConceptRow[] = (sheetRawRowsMap['Concepts'] || []).map((r) => ({
    __rowNum: r.rowNum,
    concept_id: cellToTrimmedString(r.values['concept_id']),
    chapter_id: cellToTrimmedString(r.values['chapter_id']),
    topic_id: cellToTrimmedString(r.values['topic_id']),
    concept_name: cellToTrimmedString(r.values['concept_name']),
    concept_order: cellToIntOrNull(r.values['concept_order']),
    concept_summary: cellToTrimmedString(r.values['concept_summary']),
    jee_relevance: cellToTrimmedString(r.values['jee_relevance']),
    is_active: normalizeBooleanString(r.values['is_active']),
    notes: cellToTrimmedString(r.values['notes']),
  }));

  const FormulaFamilies: V120FormulaFamilyRow[] = (sheetRawRowsMap['FormulaFamilies'] || []).map(
    (r) => ({
      __rowNum: r.rowNum,
      formula_family_id: cellToTrimmedString(r.values['formula_family_id']),
      chapter_id: cellToTrimmedString(r.values['chapter_id']),
      topic_id: cellToTrimmedString(r.values['topic_id']),
      concept_id: cellToTrimmedString(r.values['concept_id']),
      family_name: cellToTrimmedString(r.values['family_name']),
      family_description: cellToTrimmedString(r.values['family_description']),
      canonical_parent_formula_id: cellToTrimmedString(r.values['canonical_parent_formula_id']),
      is_active: normalizeBooleanString(r.values['is_active']),
      notes: cellToTrimmedString(r.values['notes']),
    })
  );

  const Formulas: V120FormulaRow[] = (sheetRawRowsMap['Formulas'] || []).map((r) => ({
    __rowNum: r.rowNum,
    formula_id: cellToTrimmedString(r.values['formula_id']),
    chapter_id: cellToTrimmedString(r.values['chapter_id']),
    topic_id: cellToTrimmedString(r.values['topic_id']),
    concept_id: cellToTrimmedString(r.values['concept_id']),
    formula_family_id: cellToTrimmedString(r.values['formula_family_id']),
    formula_name: cellToTrimmedString(r.values['formula_name']),
    canonical_latex: cellToTrimmedString(r.values['canonical_latex']),
    display_latex: cellToTrimmedString(r.values['display_latex']),
    verbal_form: cellToTrimmedString(r.values['verbal_form']),
    formula_type: cellToTrimmedString(r.values['formula_type']),
    recall_cue: cellToTrimmedString(r.values['recall_cue']),
    applicability: cellToTrimmedString(r.values['applicability']),
    conditions_summary: cellToTrimmedString(r.values['conditions_summary']),
    difficulty: cellToTrimmedString(r.values['difficulty']),
    recall_complexity: cellToTrimmedString(r.values['recall_complexity']),
    jee_relevance: cellToTrimmedString(r.values['jee_relevance']),
    source_page_start: cellToIntOrNull(r.values['source_page_start']),
    source_page_end: cellToIntOrNull(r.values['source_page_end']),
    verification_status: cellToTrimmedString(r.values['verification_status']),
    is_active: normalizeBooleanString(r.values['is_active']),
  }));

  const FormulaComponents: V120FormulaComponentRow[] = (
    sheetRawRowsMap['FormulaComponents'] || []
  ).map((r) => ({
    __rowNum: r.rowNum,
    component_id: cellToTrimmedString(r.values['component_id']),
    formula_id: cellToTrimmedString(r.values['formula_id']),
    parent_component_id: cellToTrimmedString(r.values['parent_component_id']),
    component_role: cellToTrimmedString(r.values['component_role']),
    component_latex: cellToTrimmedString(r.values['component_latex']),
    position_index: cellToIntOrNull(r.values['position_index']),
    hierarchy_depth: cellToIntOrNull(r.values['hierarchy_depth']),
    cloze_eligible: normalizeBooleanString(r.values['cloze_eligible']),
    cloze_difficulty: cellToTrimmedString(r.values['cloze_difficulty']),
    semantic_label: cellToTrimmedString(r.values['semantic_label']),
    notes: cellToTrimmedString(r.values['notes']),
  }));

  const FormulaConstraints: V120FormulaConstraintRow[] = (
    sheetRawRowsMap['FormulaConstraints'] || []
  ).map((r) => ({
    __rowNum: r.rowNum,
    constraint_id: cellToTrimmedString(r.values['constraint_id']),
    formula_id: cellToTrimmedString(r.values['formula_id']),
    constraint_type: cellToTrimmedString(r.values['constraint_type']),
    target_symbol_latex: cellToTrimmedString(r.values['target_symbol_latex']),
    constraint_operator: cellToTrimmedString(r.values['constraint_operator']),
    constraint_rhs_latex: cellToTrimmedString(r.values['constraint_rhs_latex']),
    expression_latex: cellToTrimmedString(r.values['expression_latex']),
    machine_expression: cellToTrimmedString(r.values['machine_expression']),
    is_strict_validity: normalizeBooleanString(r.values['is_strict_validity']),
    explanation: cellToTrimmedString(r.values['explanation']),
    is_active: normalizeBooleanString(r.values['is_active']),
  }));

  const Variables: V120VariableRow[] = (sheetRawRowsMap['Variables'] || []).map((r) => ({
    __rowNum: r.rowNum,
    variable_id: cellToTrimmedString(r.values['variable_id']),
    formula_id: cellToTrimmedString(r.values['formula_id']),
    symbol_latex: cellToTrimmedString(r.values['symbol_latex']),
    symbol_name: cellToTrimmedString(r.values['symbol_name']),
    definition: cellToTrimmedString(r.values['definition']),
    variable_role: cellToTrimmedString(r.values['variable_role']),
    domain: cellToTrimmedString(r.values['domain']),
    units: cellToTrimmedString(r.values['units']),
    is_constant: normalizeBooleanString(r.values['is_constant']),
    notes: cellToTrimmedString(r.values['notes']),
  }));

  const FormulaRelationships: V120FormulaRelationshipRow[] = (
    sheetRawRowsMap['FormulaRelationships'] || []
  ).map((r) => ({
    __rowNum: r.rowNum,
    formula_rel_id: cellToTrimmedString(r.values['formula_rel_id']),
    source_formula_id: cellToTrimmedString(r.values['source_formula_id']),
    target_formula_id: cellToTrimmedString(r.values['target_formula_id']),
    relationship_type: cellToTrimmedString(r.values['relationship_type']),
    is_bidirectional: normalizeBooleanString(r.values['is_bidirectional']),
    relationship_strength: cellToTrimmedString(r.values['relationship_strength']),
    explanation: cellToTrimmedString(r.values['explanation']),
    verification_status: cellToTrimmedString(r.values['verification_status']),
  }));

  const ConceptRelationships: V120ConceptRelationshipRow[] = (
    sheetRawRowsMap['ConceptRelationships'] || []
  ).map((r) => ({
    __rowNum: r.rowNum,
    concept_rel_id: cellToTrimmedString(r.values['concept_rel_id']),
    source_concept_id: cellToTrimmedString(r.values['source_concept_id']),
    target_concept_id: cellToTrimmedString(r.values['target_concept_id']),
    relationship_type: cellToTrimmedString(r.values['relationship_type']),
    dependency_strength: cellToTrimmedString(r.values['dependency_strength']),
    is_cross_chapter: normalizeBooleanString(r.values['is_cross_chapter']),
    explanation: cellToTrimmedString(r.values['explanation']),
    verification_status: cellToTrimmedString(r.values['verification_status']),
  }));

  const FormulaKeywords: V120FormulaKeywordRow[] = (sheetRawRowsMap['FormulaKeywords'] || []).map(
    (r) => ({
      __rowNum: r.rowNum,
      keyword_id: cellToTrimmedString(r.values['keyword_id']),
      formula_id: cellToTrimmedString(r.values['formula_id']),
      keyword: cellToTrimmedString(r.values['keyword']),
      keyword_type: cellToTrimmedString(r.values['keyword_type']),
      weight: cellToIntOrNull(r.values['weight']),
      is_active: normalizeBooleanString(r.values['is_active']),
    })
  );

  const DistractorRules: V120DistractorRuleRow[] = (sheetRawRowsMap['DistractorRules'] || []).map(
    (r) => ({
      __rowNum: r.rowNum,
      distractor_rule_id: cellToTrimmedString(r.values['distractor_rule_id']),
      target_formula_id: cellToTrimmedString(r.values['target_formula_id']),
      target_formula_family_id: cellToTrimmedString(r.values['target_formula_family_id']),
      mutation_type: cellToTrimmedString(r.values['mutation_type']),
      generation_rule: cellToTrimmedString(r.values['generation_rule']),
      expected_misconception: cellToTrimmedString(r.values['expected_misconception']),
      mathematical_constraints: cellToTrimmedString(r.values['mathematical_constraints']),
      applicable_question_types: cellToTrimmedString(r.values['applicable_question_types']),
      verification_status: cellToTrimmedString(r.values['verification_status']),
      is_active: normalizeBooleanString(r.values['is_active']),
      target_component_id: cellToTrimmedString(r.values['target_component_id']),
      mutation_operator: cellToTrimmedString(r.values['mutation_operator']),
      target_token_latex: cellToTrimmedString(r.values['target_token_latex']),
      replacement_token_latex: cellToTrimmedString(r.values['replacement_token_latex']),
      constraint_guard_expr: cellToTrimmedString(r.values['constraint_guard_expr']),
    })
  );

  const dataset: V120WorkbookDataset = {
    Manifest,
    ChapterRegistry,
    Topics,
    Concepts,
    FormulaFamilies,
    Formulas,
    FormulaComponents,
    FormulaConstraints,
    Variables,
    FormulaRelationships,
    ConceptRelationships,
    FormulaKeywords,
    DistractorRules,
    ControlledValues: controlledValues,
  };

  return validateV120Dataset(dataset, structure, filename, blockingErrors, warnings);
}

/**
 * Backward-compatible wrapper for local binary `.xlsx` ArrayBuffer / Uint8Array inputs.
 * Delegates straight through `parseLocalWorkbook` -> `parseAndValidateNormalizedV120Workbook`
 * so binary uploads and Google Sheets share 100% of the validation engine.
 */
export async function parseAndValidateV120Workbook(
  buffer: ArrayBuffer | Uint8Array,
  filename = 'workbook.xlsx'
): Promise<V120ParsedWorkbook> {
  const normalized = await parseLocalWorkbook(buffer, filename);
  return parseAndValidateNormalizedV120Workbook(normalized);
}

/**
 * Pure relational v1.2.0 dataset validator shared by both initial workbook parsing and
 * post-selection dependency subset verification.
 */
export function validateV120Dataset(
  dataset: V120WorkbookDataset,
  structure: V120WorkbookStructureMeta,
  filename: string,
  initialBlockingErrors: V120ValidationIssue[] = [],
  initialWarnings: V120ValidationIssue[] = []
): V120ParsedWorkbook {
  const {
    Manifest,
    ChapterRegistry,
    Topics,
    Concepts,
    FormulaFamilies,
    Formulas,
    FormulaComponents,
    FormulaConstraints,
    Variables,
    FormulaRelationships,
    ConceptRelationships,
    FormulaKeywords,
    DistractorRules,
    ControlledValues: controlledValues,
  } = dataset;

  const blockingErrors: V120ValidationIssue[] = [...initialBlockingErrors];
  const warnings: V120ValidationIssue[] = [...initialWarnings];

  const addError = (code: string, sheet: string, message: string, row?: number, column?: string) => {
    blockingErrors.push({ severity: 'error', code, sheet, row, column, message });
  };
  const addWarning = (code: string, sheet: string, message: string, row?: number, column?: string) => {
    warnings.push({ severity: 'warning', code, sheet, row, column, message });
  };

  const cvSets: Record<V120ControlledValueColumn, Set<string>> = {} as Record<
    V120ControlledValueColumn,
    Set<string>
  >;
  for (const col of V120_CONTROLLED_VALUE_COLUMNS) {
    cvSets[col] = new Set(controlledValues[col] || []);
  }

  // E. Manifest & Schema Version Enforcement
  let schemaVersionDetected: string | null = null;
  let schemaVersionSupported = false;

  if (Manifest.length === 0) {
    addError('MISSING_MANIFEST_ROW', 'Manifest', 'Manifest worksheet must contain exactly 1 chapter metadata row.');
  } else {
    if (Manifest.length > 1) {
      addError(
        'MULTIPLE_MANIFEST_ROWS',
        'Manifest',
        `Manifest worksheet contains ${Manifest.length} rows; v1.2.0 requires exactly 1 chapter row per workbook.`,
        Manifest[1].__rowNum
      );
    }
    const m = Manifest[0];
    schemaVersionDetected = m.schema_version || null;
    if (m.schema_version === SUPPORTED_V120_SCHEMA_VERSION) {
      schemaVersionSupported = true;
    } else {
      addError(
        'UNSUPPORTED_SCHEMA_VERSION',
        'Manifest',
        `Unsupported schema_version '${m.schema_version || '(blank)'}'. This importer supports v${SUPPORTED_V120_SCHEMA_VERSION} only.`,
        m.__rowNum,
        'schema_version'
      );
    }

    if (m.extraction_date && !/^\d{4}-\d{2}-\d{2}$/.test(m.extraction_date)) {
      addError(
        'INVALID_DATE_FORMAT',
        'Manifest',
        `Manifest extraction_date '${m.extraction_date}' must follow YYYY-MM-DD format.`,
        m.__rowNum,
        'extraction_date'
      );
    }
  }

  // F. Generic Row-Level PK, Mandatory Fields, and Dynamic ControlledValues Validation
  const datasetMap: Record<V120DatasetSheetName, Array<Record<string, unknown> & { __rowNum: number }>> = {
    Manifest: Manifest as unknown as Array<Record<string, unknown> & { __rowNum: number }>,
    ChapterRegistry: ChapterRegistry as unknown as Array<Record<string, unknown> & { __rowNum: number }>,
    Topics: Topics as unknown as Array<Record<string, unknown> & { __rowNum: number }>,
    Concepts: Concepts as unknown as Array<Record<string, unknown> & { __rowNum: number }>,
    FormulaFamilies: FormulaFamilies as unknown as Array<Record<string, unknown> & { __rowNum: number }>,
    Formulas: Formulas as unknown as Array<Record<string, unknown> & { __rowNum: number }>,
    FormulaComponents: FormulaComponents as unknown as Array<Record<string, unknown> & { __rowNum: number }>,
    FormulaConstraints: FormulaConstraints as unknown as Array<Record<string, unknown> & { __rowNum: number }>,
    Variables: Variables as unknown as Array<Record<string, unknown> & { __rowNum: number }>,
    FormulaRelationships: FormulaRelationships as unknown as Array<Record<string, unknown> & { __rowNum: number }>,
    ConceptRelationships: ConceptRelationships as unknown as Array<Record<string, unknown> & { __rowNum: number }>,
    FormulaKeywords: FormulaKeywords as unknown as Array<Record<string, unknown> & { __rowNum: number }>,
    DistractorRules: DistractorRules as unknown as Array<Record<string, unknown> & { __rowNum: number }>,
  };

  for (const sheetName of V120_DATASET_SHEETS) {
    const contract = V120_TABLES[sheetName];
    const rows = datasetMap[sheetName];
    const seenPks = new Set<string>();

    for (const row of rows) {
      if (contract.pkColumn) {
        const pkVal = cellToTrimmedString(row[contract.pkColumn]);
        if (!pkVal) {
          addError(
            'BLANK_PK_IN_POPULATED_ROW',
            sheetName,
            `Row ${row.__rowNum} has populated data but blank primary key '${contract.pkColumn}'.`,
            row.__rowNum,
            contract.pkColumn
          );
        } else {
          if (seenPks.has(pkVal)) {
            addError(
              'DUPLICATE_PK',
              sheetName,
              `Duplicate primary key '${pkVal}' in ${sheetName}.${contract.pkColumn}.`,
              row.__rowNum,
              contract.pkColumn
            );
          }
          seenPks.add(pkVal);

          if (/[\s,]/.test(pkVal) || pkVal !== pkVal.toUpperCase()) {
            addError(
              'INVALID_PK_FORMAT',
              sheetName,
              `Primary key '${pkVal}' must be uppercase with no spaces or commas.`,
              row.__rowNum,
              contract.pkColumn
            );
          } else if (contract.pkRegex && !contract.pkRegex.test(pkVal)) {
            addError(
              'INVALID_PK_FORMAT',
              sheetName,
              `Primary key '${pkVal}' does not match required pattern ${contract.pkRegex.source}.`,
              row.__rowNum,
              contract.pkColumn
            );
          }
        }
      }

      for (const mandCol of contract.mandatoryColumns) {
        const rawVal = row[mandCol];
        const isBlank =
          rawVal === null ||
          rawVal === undefined ||
          (typeof rawVal === 'string' && rawVal.trim() === '');
        if (isBlank && mandCol !== contract.pkColumn) {
          addError(
            'MISSING_MANDATORY_FIELD',
            sheetName,
            `Mandatory field '${mandCol}' is blank on row ${row.__rowNum}.`,
            row.__rowNum,
            mandCol
          );
        }
      }

      if (contract.cvColumns) {
        for (const [colName, cvKey] of Object.entries(contract.cvColumns)) {
          const val = cellToTrimmedString(row[colName]);
          if (!val) continue;
          if ((V120_PROHIBITED_WILDCARDS as readonly string[]).includes(val)) {
            addError(
              'PROHIBITED_WILDCARD',
              sheetName,
              `Prohibited wildcard value '${val}' in ${sheetName}.${colName} on row ${row.__rowNum}.`,
              row.__rowNum,
              colName
            );
          } else if (cvSets[cvKey] && cvSets[cvKey].size > 0 && !cvSets[cvKey].has(val)) {
            addError(
              'INVALID_CONTROLLED_VALUE',
              sheetName,
              `Value '${val}' in ${sheetName}.${colName} is not in ControlledValues.${cvKey}.`,
              row.__rowNum,
              colName
            );
          }
        }
      }
    }
  }

  // G. Cross-Table FK & Semantic Validation
  const manifestChapterId = Manifest[0]?.chapter_id || '';
  const manifestChapterSet = new Set(Manifest.map((m) => m.chapter_id).filter(Boolean));
  const topicById = new Map(Topics.filter((t) => t.topic_id).map((t) => [t.topic_id, t]));
  const conceptById = new Map(Concepts.filter((c) => c.concept_id).map((c) => [c.concept_id, c]));
  const familyById = new Map(
    FormulaFamilies.filter((f) => f.formula_family_id).map((f) => [f.formula_family_id, f])
  );
  const formulaById = new Map(Formulas.filter((f) => f.formula_id).map((f) => [f.formula_id, f]));
  const componentById = new Map(
    FormulaComponents.filter((c) => c.component_id).map((c) => [c.component_id, c])
  );
  const registryByConceptId = new Map<string, V120ChapterRegistryRow>();

  for (const reg of ChapterRegistry) {
    if (reg.chapter_id && !V120_PK_REGEXES.chapter_id.test(reg.chapter_id)) {
      addError('INVALID_FK_FORMAT', 'ChapterRegistry', `Invalid chapter_id '${reg.chapter_id}' on row ${reg.__rowNum}.`, reg.__rowNum, 'chapter_id');
    }
    if (reg.concept_id) {
      if (!V120_PK_REGEXES.concept_id.test(reg.concept_id)) {
        addError('INVALID_FK_FORMAT', 'ChapterRegistry', `Invalid concept_id '${reg.concept_id}' on row ${reg.__rowNum}.`, reg.__rowNum, 'concept_id');
      }
      if (registryByConceptId.has(reg.concept_id)) {
        addError('DUPLICATE_REGISTRY_CONCEPT', 'ChapterRegistry', `Duplicate global concept_id '${reg.concept_id}' in ChapterRegistry.`, reg.__rowNum, 'concept_id');
      } else {
        registryByConceptId.set(reg.concept_id, reg);
      }
    }
  }

  for (const top of Topics) {
    if (top.chapter_id && !manifestChapterSet.has(top.chapter_id)) {
      addError('BROKEN_FK', 'Topics', `Topics.chapter_id '${top.chapter_id}' does not match Manifest.chapter_id '${manifestChapterId}'.`, top.__rowNum, 'chapter_id');
    }
    if (top.topic_order === null || Number.isNaN(top.topic_order) || top.topic_order < 1) {
      addError('INVALID_INTEGER', 'Topics', `topic_order must be an integer >= 1 on row ${top.__rowNum}.`, top.__rowNum, 'topic_order');
    }
  }

  for (const con of Concepts) {
    if (con.chapter_id && !manifestChapterSet.has(con.chapter_id)) {
      addError('BROKEN_FK', 'Concepts', `Concepts.chapter_id '${con.chapter_id}' does not exist in Manifest.`, con.__rowNum, 'chapter_id');
    }
    if (con.topic_id) {
      const top = topicById.get(con.topic_id);
      if (!top) {
        addError('BROKEN_FK', 'Concepts', `Concepts.topic_id '${con.topic_id}' does not exist in Topics.`, con.__rowNum, 'topic_id');
      } else if (con.chapter_id && top.chapter_id !== con.chapter_id) {
        addError('HIERARCHY_MISMATCH', 'Concepts', `Concept '${con.concept_id}' chapter_id '${con.chapter_id}' does not match Topic '${top.topic_id}' chapter_id '${top.chapter_id}'.`, con.__rowNum, 'chapter_id');
      }
    }
    if (con.concept_order === null || Number.isNaN(con.concept_order) || con.concept_order < 1) {
      addError('INVALID_INTEGER', 'Concepts', `concept_order must be an integer >= 1 on row ${con.__rowNum}.`, con.__rowNum, 'concept_order');
    }
  }

  for (const fam of FormulaFamilies) {
    if (fam.chapter_id && !manifestChapterSet.has(fam.chapter_id)) {
      addError('BROKEN_FK', 'FormulaFamilies', `FormulaFamilies.chapter_id '${fam.chapter_id}' does not exist in Manifest.`, fam.__rowNum, 'chapter_id');
    }
    if (fam.topic_id) {
      const top = topicById.get(fam.topic_id);
      if (!top) {
        addError('BROKEN_FK', 'FormulaFamilies', `FormulaFamilies.topic_id '${fam.topic_id}' does not exist in Topics.`, fam.__rowNum, 'topic_id');
      } else if (fam.chapter_id && top.chapter_id !== fam.chapter_id) {
        addError('HIERARCHY_MISMATCH', 'FormulaFamilies', `FormulaFamily '${fam.formula_family_id}' chapter_id does not match Topic '${top.topic_id}'.`, fam.__rowNum, 'chapter_id');
      }
    }
    if (fam.concept_id) {
      const con = conceptById.get(fam.concept_id);
      if (!con) {
        addError('BROKEN_FK', 'FormulaFamilies', `FormulaFamilies.concept_id '${fam.concept_id}' does not exist in Concepts.`, fam.__rowNum, 'concept_id');
      } else if ((fam.topic_id && con.topic_id !== fam.topic_id) || (fam.chapter_id && con.chapter_id !== fam.chapter_id)) {
        addError('HIERARCHY_MISMATCH', 'FormulaFamilies', `FormulaFamily '${fam.formula_family_id}' concept_id '${fam.concept_id}' does not match its topic/chapter.`, fam.__rowNum, 'concept_id');
      }
    }
    if (fam.canonical_parent_formula_id) {
      const parentFormula = formulaById.get(fam.canonical_parent_formula_id);
      if (!parentFormula) {
        addError('BROKEN_FK', 'FormulaFamilies', `canonical_parent_formula_id '${fam.canonical_parent_formula_id}' does not exist in Formulas.`, fam.__rowNum, 'canonical_parent_formula_id');
      } else if (parentFormula.formula_family_id !== fam.formula_family_id) {
        addError('FAMILY_PARENT_MISMATCH', 'FormulaFamilies', `canonical_parent_formula_id '${fam.canonical_parent_formula_id}' does not belong to family '${fam.formula_family_id}'.`, fam.__rowNum, 'canonical_parent_formula_id');
      }
    }
  }

  for (const frm of Formulas) {
    if (frm.chapter_id && !manifestChapterSet.has(frm.chapter_id)) {
      addError('BROKEN_FK', 'Formulas', `Formulas.chapter_id '${frm.chapter_id}' does not exist in Manifest.`, frm.__rowNum, 'chapter_id');
    }
    if (frm.topic_id && !topicById.has(frm.topic_id)) {
      addError('BROKEN_FK', 'Formulas', `Formulas.topic_id '${frm.topic_id}' does not exist in Topics.`, frm.__rowNum, 'topic_id');
    }
    if (frm.concept_id) {
      const con = conceptById.get(frm.concept_id);
      if (!con) {
        addError('BROKEN_FK', 'Formulas', `Formulas.concept_id '${frm.concept_id}' does not exist in Concepts.`, frm.__rowNum, 'concept_id');
      } else {
        if (frm.topic_id && con.topic_id !== frm.topic_id) {
          addError('HIERARCHY_MISMATCH', 'Formulas', `Formula '${frm.formula_id}' topic_id '${frm.topic_id}' does not match Concept '${con.concept_id}' topic_id '${con.topic_id}'.`, frm.__rowNum, 'topic_id');
        }
        if (frm.chapter_id && con.chapter_id !== frm.chapter_id) {
          addError('HIERARCHY_MISMATCH', 'Formulas', `Formula '${frm.formula_id}' chapter_id '${frm.chapter_id}' does not match Concept '${con.concept_id}' chapter_id '${con.chapter_id}'.`, frm.__rowNum, 'chapter_id');
        }
      }
    }
    if (frm.formula_family_id) {
      const fam = familyById.get(frm.formula_family_id);
      if (!fam) {
        addError('BROKEN_FK', 'Formulas', `Formulas.formula_family_id '${frm.formula_family_id}' does not exist in FormulaFamilies.`, frm.__rowNum, 'formula_family_id');
      } else if (frm.chapter_id && fam.chapter_id !== frm.chapter_id) {
        addError('HIERARCHY_MISMATCH', 'Formulas', `Formula '${frm.formula_id}' chapter_id does not match FormulaFamily '${fam.formula_family_id}'.`, frm.__rowNum, 'formula_family_id');
      }
    }
    if (frm.source_page_start === null || Number.isNaN(frm.source_page_start) || frm.source_page_start < 1) {
      addError('INVALID_PAGE_RANGE', 'Formulas', `source_page_start must be an integer >= 1 on row ${frm.__rowNum}.`, frm.__rowNum, 'source_page_start');
    }
    if (
      frm.source_page_end === null ||
      Number.isNaN(frm.source_page_end) ||
      frm.source_page_end < 1 ||
      (frm.source_page_start !== null && !Number.isNaN(frm.source_page_start) && frm.source_page_end < frm.source_page_start)
    ) {
      addError('INVALID_PAGE_RANGE', 'Formulas', `source_page_end must be an integer >= source_page_start on row ${frm.__rowNum}.`, frm.__rowNum, 'source_page_end');
    }
  }

  // FormulaComponents Hierarchical AST Validation
  const componentsByFormula = new Map<string, V120FormulaComponentRow[]>();
  for (const cmp of FormulaComponents) {
    if (cmp.formula_id) {
      if (!formulaById.has(cmp.formula_id)) {
        addError('BROKEN_FK', 'FormulaComponents', `FormulaComponents.formula_id '${cmp.formula_id}' does not exist in Formulas.`, cmp.__rowNum, 'formula_id');
      } else {
        const list = componentsByFormula.get(cmp.formula_id) || [];
        list.push(cmp);
        componentsByFormula.set(cmp.formula_id, list);
      }
    }

    if (cmp.position_index === null || Number.isNaN(cmp.position_index) || cmp.position_index < 1 || cmp.position_index > 9999) {
      addError('INVALID_INTEGER', 'FormulaComponents', `position_index must be an integer between 1 and 9999 on row ${cmp.__rowNum}.`, cmp.__rowNum, 'position_index');
    }
    if (cmp.hierarchy_depth === null || Number.isNaN(cmp.hierarchy_depth) || cmp.hierarchy_depth < 0 || cmp.hierarchy_depth > 20) {
      addError('AST_INVALID_DEPTH', 'FormulaComponents', `hierarchy_depth must be an integer between 0 and 20 on row ${cmp.__rowNum}.`, cmp.__rowNum, 'hierarchy_depth');
    }

    if (!cmp.parent_component_id) {
      if (cmp.hierarchy_depth !== 0) {
        addError('AST_INVALID_DEPTH', 'FormulaComponents', `Root component '${cmp.component_id}' has blank parent_component_id so hierarchy_depth must be 0 (found ${cmp.hierarchy_depth}).`, cmp.__rowNum, 'hierarchy_depth');
      }
    } else if (cmp.parent_component_id === cmp.component_id) {
      addError('AST_CYCLE_DETECTED', 'FormulaComponents', `Component '${cmp.component_id}' references itself as parent_component_id.`, cmp.__rowNum, 'parent_component_id');
    } else {
      const parent = componentById.get(cmp.parent_component_id);
      if (!parent) {
        addError('BROKEN_FK', 'FormulaComponents', `parent_component_id '${cmp.parent_component_id}' does not exist in FormulaComponents.`, cmp.__rowNum, 'parent_component_id');
      } else {
        if (parent.formula_id !== cmp.formula_id) {
          addError('AST_CROSS_FORMULA_PARENT', 'FormulaComponents', `Component '${cmp.component_id}' belongs to formula '${cmp.formula_id}', but its parent '${parent.component_id}' belongs to '${parent.formula_id}'.`, cmp.__rowNum, 'parent_component_id');
        }
        if (parent.hierarchy_depth !== null && !Number.isNaN(parent.hierarchy_depth) && cmp.hierarchy_depth !== parent.hierarchy_depth + 1) {
          addError('AST_INVALID_DEPTH', 'FormulaComponents', `Component '${cmp.component_id}' has hierarchy_depth=${cmp.hierarchy_depth}, expected parent (${parent.component_id}) depth + 1 = ${parent.hierarchy_depth + 1}.`, cmp.__rowNum, 'hierarchy_depth');
        }
      }
    }
  }

  const cycleReported = new Set<string>();
  for (const cmp of FormulaComponents) {
    if (!cmp.component_id || !cmp.parent_component_id || cmp.parent_component_id === cmp.component_id) continue;
    const visited = new Set<string>([cmp.component_id]);
    let currParentId = cmp.parent_component_id;
    let steps = 0;
    while (currParentId && steps < 50) {
      if (visited.has(currParentId)) {
        if (!cycleReported.has(cmp.component_id)) {
          cycleReported.add(cmp.component_id);
          addError('AST_CYCLE_DETECTED', 'FormulaComponents', `Cycle detected in parent_component_id ancestry involving component '${cmp.component_id}'.`, cmp.__rowNum, 'parent_component_id');
        }
        break;
      }
      visited.add(currParentId);
      const next = componentById.get(currParentId);
      if (!next) break;
      currParentId = next.parent_component_id;
      steps++;
    }
  }

  for (const frm of Formulas) {
    if (!frm.formula_id) continue;
    const cmps = componentsByFormula.get(frm.formula_id) || [];
    const lhsRoots = cmps.filter((c) => !c.parent_component_id && c.hierarchy_depth === 0 && c.component_role === 'lhs');
    const rhsRoots = cmps.filter((c) => !c.parent_component_id && c.hierarchy_depth === 0 && c.component_role === 'rhs');

    if (lhsRoots.length === 0) {
      addError('AST_MISSING_LHS_ROOT', 'FormulaComponents', `Formula '${frm.formula_id}' is missing a depth-0 root component with component_role='lhs'.`, frm.__rowNum, 'formula_id');
    } else if (lhsRoots.length > 1) {
      addError('AST_DUPLICATE_LHS_ROOT', 'FormulaComponents', `Formula '${frm.formula_id}' has ${lhsRoots.length} depth-0 'lhs' root components (expected exactly 1).`, lhsRoots[1].__rowNum, 'component_role');
    }

    if (rhsRoots.length === 0) {
      addError('AST_MISSING_RHS_ROOT', 'FormulaComponents', `Formula '${frm.formula_id}' is missing a depth-0 root component with component_role='rhs'.`, frm.__rowNum, 'formula_id');
    } else if (rhsRoots.length > 1) {
      addError('AST_DUPLICATE_RHS_ROOT', 'FormulaComponents', `Formula '${frm.formula_id}' has ${rhsRoots.length} depth-0 'rhs' root components (expected exactly 1).`, rhsRoots[1].__rowNum, 'component_role');
    }
  }

  // Variables Validation
  const varSymbolsByFormula = new Map<string, Set<string>>();
  const normalizedVarSymbolsByFormula = new Map<string, Set<string>>();
  const variablesByFormula = new Map<string, V120VariableRow[]>();
  for (const v of Variables) {
    if (v.formula_id && !formulaById.has(v.formula_id)) {
      addError('BROKEN_FK', 'Variables', `Variables.formula_id '${v.formula_id}' does not exist in Formulas.`, v.__rowNum, 'formula_id');
    } else if (v.formula_id) {
      const varRows = variablesByFormula.get(v.formula_id) || [];
      varRows.push(v);
      variablesByFormula.set(v.formula_id, varRows);

      if (v.symbol_latex) {
        const symSet = varSymbolsByFormula.get(v.formula_id) || new Set<string>();
        if (symSet.has(v.symbol_latex)) {
          addWarning('DUPLICATE_VARIABLE_SYMBOL', 'Variables', `Duplicate symbol_latex '${v.symbol_latex}' for formula '${v.formula_id}'.`, v.__rowNum, 'symbol_latex');
        }
        symSet.add(v.symbol_latex);
        varSymbolsByFormula.set(v.formula_id, symSet);

        const normSet = normalizedVarSymbolsByFormula.get(v.formula_id) || new Set<string>();
        const normSym = normalizeLatexSymbolToFpgIdentifier(v.symbol_latex);
        if (normSym) normSet.add(normSym);
        normalizedVarSymbolsByFormula.set(v.formula_id, normSet);
      }
    }
  }

  // FormulaConstraints Validation (FK + Formal FPG-1.1 Parser + Trig Angle-Unit Audit)
  for (const cst of FormulaConstraints) {
    if (cst.formula_id && !formulaById.has(cst.formula_id)) {
      addError('BROKEN_FK', 'FormulaConstraints', `FormulaConstraints.formula_id '${cst.formula_id}' does not exist in Formulas.`, cst.__rowNum, 'formula_id');
    }
    const formulaVars = cst.formula_id ? variablesByFormula.get(cst.formula_id) || [] : [];
    const normalizedDeclared = cst.formula_id
      ? normalizedVarSymbolsByFormula.get(cst.formula_id)
      : undefined;

    if (cst.machine_expression) {
      const parsedExpr = parseFpg11Expression(cst.machine_expression);
      if (!parsedExpr.valid) {
        addError(
          parsedExpr.errorCode || 'FPG_INVALID_EXPRESSION',
          'FormulaConstraints',
          `Invalid FPG-1.1 machine_expression '${cst.machine_expression}': ${parsedExpr.error}`,
          cst.__rowNum,
          'machine_expression'
        );
      } else if (parsedExpr.ast) {
        if (parsedExpr.trigCalls.length > 0) {
          const trigAudit = auditTrigAngleUnitsInAst(parsedExpr.ast, formulaVars);
          for (const conflictMsg of trigAudit.conflictingErrors) {
            addError(
              'FPG_CONFLICTING_ANGLE_UNITS',
              'FormulaConstraints',
              `Constraint '${cst.constraint_id}' has conflicting trig angle units in '${cst.machine_expression}': ${conflictMsg}`,
              cst.__rowNum,
              'machine_expression'
            );
          }
          for (const ambigMsg of trigAudit.ambiguousWarnings) {
            addWarning(
              'FPG_AMBIGUOUS_ANGLE_UNIT',
              'FormulaConstraints',
              `Constraint '${cst.constraint_id}' trig expression '${cst.machine_expression}' lacks explicit angle units ('rad'/'deg') in Variables.units: ${ambigMsg}`,
              cst.__rowNum,
              'machine_expression'
            );
          }
        }

        if (normalizedDeclared && normalizedDeclared.size > 0) {
          for (const ident of parsedExpr.identifiers) {
            if (ident === 'pi') continue;
            const normIdent = normalizeLatexSymbolToFpgIdentifier(ident);
            if (!normalizedDeclared.has(ident) && !normalizedDeclared.has(normIdent)) {
              addWarning(
                'FPG_UNDECLARED_VARIABLE',
                'FormulaConstraints',
                `Constraint '${cst.constraint_id}' references identifier '${ident}' in '${cst.machine_expression}', which is not declared in Variables for formula '${cst.formula_id}'.`,
                cst.__rowNum,
                'machine_expression'
              );
            }
          }
        }
      }
    }
    if (cst.formula_id && cst.target_symbol_latex) {
      const declared = varSymbolsByFormula.get(cst.formula_id);
      const normTarget = normalizeLatexSymbolToFpgIdentifier(cst.target_symbol_latex);
      const isDeclared =
        (declared && declared.has(cst.target_symbol_latex)) ||
        (normalizedDeclared && normTarget && normalizedDeclared.has(normTarget));
      if (declared && declared.size > 0 && !isDeclared) {
        addWarning('LATEX_SYMBOL_UNDECLARED', 'FormulaConstraints', `Constraint '${cst.constraint_id}' targets symbol '${cst.target_symbol_latex}', which is not declared in Variables for formula '${cst.formula_id}'.`, cst.__rowNum, 'target_symbol_latex');
      }
    }
  }

  // FormulaRelationships Validation
  for (const rel of FormulaRelationships) {
    if (rel.source_formula_id && !formulaById.has(rel.source_formula_id)) {
      addError('BROKEN_FK', 'FormulaRelationships', `source_formula_id '${rel.source_formula_id}' does not exist in Formulas.`, rel.__rowNum, 'source_formula_id');
    }
    if (rel.target_formula_id && !formulaById.has(rel.target_formula_id)) {
      addError('BROKEN_FK', 'FormulaRelationships', `target_formula_id '${rel.target_formula_id}' does not exist in Formulas.`, rel.__rowNum, 'target_formula_id');
    }
    if (rel.source_formula_id && rel.source_formula_id === rel.target_formula_id) {
      addError('SELF_RELATIONSHIP', 'FormulaRelationships', `FormulaRelationship '${rel.formula_rel_id}' cannot reference the same formula as source and target.`, rel.__rowNum, 'target_formula_id');
    }
    if (SYMMETRIC_FORMULA_RELATIONSHIP_TYPES.has(rel.relationship_type) && rel.is_bidirectional !== 'TRUE') {
      addError('RELATIONSHIP_DIRECTIONALITY_MISMATCH', 'FormulaRelationships', `Symmetric relationship_type '${rel.relationship_type}' requires is_bidirectional='TRUE' (found '${rel.is_bidirectional}').`, rel.__rowNum, 'is_bidirectional');
    }
    if (DIRECTED_FORMULA_RELATIONSHIP_TYPES.has(rel.relationship_type) && rel.is_bidirectional !== 'FALSE') {
      addError('RELATIONSHIP_DIRECTIONALITY_MISMATCH', 'FormulaRelationships', `Directed relationship_type '${rel.relationship_type}' requires is_bidirectional='FALSE' (found '${rel.is_bidirectional}').`, rel.__rowNum, 'is_bidirectional');
    }
  }

  // ConceptRelationships Validation
  for (const crel of ConceptRelationships) {
    if (crel.source_concept_id && !conceptById.has(crel.source_concept_id)) {
      addError('BROKEN_FK', 'ConceptRelationships', `source_concept_id '${crel.source_concept_id}' does not exist in local Concepts.`, crel.__rowNum, 'source_concept_id');
    }
    if (crel.source_concept_id && crel.source_concept_id === crel.target_concept_id) {
      addError('SELF_RELATIONSHIP', 'ConceptRelationships', `ConceptRelationship '${crel.concept_rel_id}' cannot reference the same concept as source and target.`, crel.__rowNum, 'target_concept_id');
    }
    if (crel.is_cross_chapter === 'FALSE') {
      if (crel.target_concept_id && !conceptById.has(crel.target_concept_id)) {
        addError('BROKEN_FK', 'ConceptRelationships', `Intra-chapter target_concept_id '${crel.target_concept_id}' does not exist in local Concepts.`, crel.__rowNum, 'target_concept_id');
      }
    } else if (crel.is_cross_chapter === 'TRUE') {
      const regEntry = registryByConceptId.get(crel.target_concept_id);
      if (!regEntry) {
        addError('BROKEN_CROSS_CHAPTER_FK', 'ConceptRelationships', `Cross-chapter target_concept_id '${crel.target_concept_id}' does not exist in ChapterRegistry.`, crel.__rowNum, 'target_concept_id');
      } else {
        if (regEntry.is_active !== 'TRUE') {
          addError('CROSS_CHAPTER_REGISTRY_INACTIVE', 'ConceptRelationships', `Cross-chapter target_concept_id '${crel.target_concept_id}' points to an inactive ChapterRegistry entry ('${regEntry.registry_entry_id}').`, crel.__rowNum, 'target_concept_id');
        }
        if (manifestChapterId && regEntry.chapter_id === manifestChapterId) {
          addError('CROSS_CHAPTER_LOCAL_TARGET', 'ConceptRelationships', `Cross-chapter ConceptRelationship '${crel.concept_rel_id}' points to local chapter '${manifestChapterId}'; set is_cross_chapter='FALSE' or target an external chapter.`, crel.__rowNum, 'target_concept_id');
        }
      }
    }
  }

  // FormulaKeywords Validation
  for (const kw of FormulaKeywords) {
    if (kw.formula_id && !formulaById.has(kw.formula_id)) {
      addError('BROKEN_FK', 'FormulaKeywords', `FormulaKeywords.formula_id '${kw.formula_id}' does not exist in Formulas.`, kw.__rowNum, 'formula_id');
    }
    if (kw.keyword && /[,;]/.test(kw.keyword)) {
      addError('NON_ATOMIC_KEYWORD', 'FormulaKeywords', `Keyword '${kw.keyword}' contains a comma/semicolon; FormulaKeywords must contain one atomic term per row.`, kw.__rowNum, 'keyword');
    }
    if (kw.weight !== null && (Number.isNaN(kw.weight) || kw.weight < 1 || kw.weight > 5)) {
      addError('INVALID_INTEGER', 'FormulaKeywords', `FormulaKeywords.weight must be an integer between 1 and 5 on row ${kw.__rowNum}.`, kw.__rowNum, 'weight');
    }
  }

  // DistractorRules Validation
  for (const dr of DistractorRules) {
    if (!dr.target_formula_id && !dr.target_formula_family_id) {
      addError('DISTRACTOR_MISSING_TARGET', 'DistractorRules', `DistractorRule '${dr.distractor_rule_id}' must specify target_formula_id, target_formula_family_id, or both.`, dr.__rowNum, 'target_formula_id');
    }

    const targetFormula = dr.target_formula_id ? formulaById.get(dr.target_formula_id) : undefined;
    const targetFamily = dr.target_formula_family_id ? familyById.get(dr.target_formula_family_id) : undefined;

    if (dr.target_formula_id && !targetFormula) {
      addError('BROKEN_FK', 'DistractorRules', `target_formula_id '${dr.target_formula_id}' does not exist in Formulas.`, dr.__rowNum, 'target_formula_id');
    }
    if (dr.target_formula_family_id && !targetFamily) {
      addError('BROKEN_FK', 'DistractorRules', `target_formula_family_id '${dr.target_formula_family_id}' does not exist in FormulaFamilies.`, dr.__rowNum, 'target_formula_family_id');
    }
    if (targetFormula && dr.target_formula_family_id && targetFormula.formula_family_id !== dr.target_formula_family_id) {
      addError('DISTRACTOR_FAMILY_MISMATCH', 'DistractorRules', `DistractorRule '${dr.distractor_rule_id}' target_formula_id '${targetFormula.formula_id}' belongs to family '${targetFormula.formula_family_id || '(none)'}', not '${dr.target_formula_family_id}'.`, dr.__rowNum, 'target_formula_family_id');
    }

    if (dr.target_component_id) {
      const targetComp = componentById.get(dr.target_component_id);
      if (!targetComp) {
        addError('BROKEN_FK', 'DistractorRules', `target_component_id '${dr.target_component_id}' does not exist in FormulaComponents.`, dr.__rowNum, 'target_component_id');
      } else if (dr.target_formula_id && targetComp.formula_id !== dr.target_formula_id) {
        addError('DISTRACTOR_COMPONENT_OWNERSHIP', 'DistractorRules', `target_component_id '${dr.target_component_id}' belongs to formula '${targetComp.formula_id}', not target_formula_id '${dr.target_formula_id}'.`, dr.__rowNum, 'target_component_id');
      }
    }

    const hasAnyStructuredMutation = Boolean(
      dr.target_component_id || dr.mutation_operator || dr.target_token_latex || dr.replacement_token_latex
    );
    if (hasAnyStructuredMutation) {
      if (!dr.mutation_operator || !dr.target_token_latex || !dr.replacement_token_latex) {
        addError('INCOMPLETE_STRUCTURED_MUTATION', 'DistractorRules', `Structured mutation on '${dr.distractor_rule_id}' is incomplete: mutation_operator, target_token_latex, and replacement_token_latex must all be populated when any structured mutation column is used.`, dr.__rowNum, 'mutation_operator');
      }
    }

    if (dr.mutation_type && dr.mutation_operator) {
      const allowedOps = MUTATION_TYPE_OPERATOR_MATRIX[dr.mutation_type];
      if (allowedOps && !allowedOps.includes(dr.mutation_operator)) {
        addError('INCOMPATIBLE_MUTATION_OPERATOR', 'DistractorRules', `mutation_operator '${dr.mutation_operator}' is incompatible with mutation_type '${dr.mutation_type}'. Allowed operators: ${allowedOps.join(', ')}.`, dr.__rowNum, 'mutation_operator');
      }
    }

    if (dr.applicable_question_types && /[,;|]/.test(dr.applicable_question_types)) {
      addError('NON_ATOMIC_QUESTION_TYPE', 'DistractorRules', `applicable_question_types '${dr.applicable_question_types}' must be a single atomic value from ControlledValues.question_type (no comma-separated lists).`, dr.__rowNum, 'applicable_question_types');
    }

    if (dr.constraint_guard_expr) {
      const parsedGuard = parseFpg11Expression(dr.constraint_guard_expr);
      if (!parsedGuard.valid) {
        addError(
          parsedGuard.errorCode || 'FPG_INVALID_EXPRESSION',
          'DistractorRules',
          `Invalid FPG-1.1 constraint_guard_expr '${dr.constraint_guard_expr}': ${parsedGuard.error}`,
          dr.__rowNum,
          'constraint_guard_expr'
        );
      } else if (parsedGuard.ast && parsedGuard.trigCalls.length > 0 && dr.target_formula_id) {
        const formulaVars = variablesByFormula.get(dr.target_formula_id) || [];
        const trigAudit = auditTrigAngleUnitsInAst(parsedGuard.ast, formulaVars);
        for (const conflictMsg of trigAudit.conflictingErrors) {
          addError(
            'FPG_CONFLICTING_ANGLE_UNITS',
            'DistractorRules',
            `DistractorRule '${dr.distractor_rule_id}' has conflicting trig angle units in '${dr.constraint_guard_expr}': ${conflictMsg}`,
            dr.__rowNum,
            'constraint_guard_expr'
          );
        }
        for (const ambigMsg of trigAudit.ambiguousWarnings) {
          addWarning(
            'FPG_AMBIGUOUS_ANGLE_UNIT',
            'DistractorRules',
            `DistractorRule '${dr.distractor_rule_id}' trig guard '${dr.constraint_guard_expr}' lacks explicit angle units ('rad'/'deg') in Variables.units: ${ambigMsg}`,
            dr.__rowNum,
            'constraint_guard_expr'
          );
        }
      }
    }
  }

  // H. Production Readiness Gate (Never counts ControlledValues!)
  const manifestUnready = Manifest.filter((m) => m.validation_status !== 'passed').length;
  const formulasSample = Formulas.filter((f) => f.verification_status === 'sample_only').length;
  const formulaRelationshipsSample = FormulaRelationships.filter((r) => r.verification_status === 'sample_only').length;
  const conceptRelationshipsSample = ConceptRelationships.filter((r) => r.verification_status === 'sample_only').length;
  const distractorRulesSample = DistractorRules.filter((d) => d.verification_status === 'sample_only').length;

  const totalSampleMarkers =
    manifestUnready +
    formulasSample +
    formulaRelationshipsSample +
    conceptRelationshipsSample +
    distractorRulesSample;

  const sampleBreakdown: V120SampleBreakdown = {
    manifestUnready,
    formulasSample,
    formulaRelationshipsSample,
    conceptRelationshipsSample,
    distractorRulesSample,
    totalSampleMarkers,
  };

  if (manifestUnready > 0 && Manifest[0]) {
    addWarning('MANIFEST_NOT_PASSED', 'Manifest', `Manifest.validation_status is '${Manifest[0].validation_status}' (must be 'passed' before production publish).`, Manifest[0].__rowNum, 'validation_status');
  }
  if (formulasSample + formulaRelationshipsSample + conceptRelationshipsSample + distractorRulesSample > 0) {
    addWarning(
      'SAMPLE_RECORDS_PRESENT',
      'Formulas',
      `Workbook contains sample_only records (Formulas: ${formulasSample}, FormulaRelationships: ${formulaRelationshipsSample}, ConceptRelationships: ${conceptRelationshipsSample}, DistractorRules: ${distractorRulesSample}). Production publishing is blocked until replaced.`
    );
  }

  let status: V120ReadinessStatus;
  let canPublishToProduction = false;

  if (blockingErrors.length > 0 || !schemaVersionSupported) {
    status = 'FAIL';
    canPublishToProduction = false;
  } else if (totalSampleMarkers > 0 || Formulas.length === 0) {
    status = 'BLOCKED (SAMPLE)';
    canPublishToProduction = false;
  } else {
    status = 'PASS';
    canPublishToProduction = true;
  }

  const entityCounts: V120EntityCounts = {
    Manifest: Manifest.length,
    ChapterRegistry: ChapterRegistry.length,
    Topics: Topics.length,
    Concepts: Concepts.length,
    FormulaFamilies: FormulaFamilies.length,
    Formulas: Formulas.length,
    FormulaComponents: FormulaComponents.length,
    FormulaConstraints: FormulaConstraints.length,
    Variables: Variables.length,
    FormulaRelationships: FormulaRelationships.length,
    ConceptRelationships: ConceptRelationships.length,
    FormulaKeywords: FormulaKeywords.length,
    DistractorRules: DistractorRules.length,
  };

  return {
    filename,
    structure,
    dataset,
    validation: {
      status,
      schemaVersionDetected,
      schemaVersionSupported,
      canPublishToProduction,
      blockingErrors,
      warnings,
      sampleBreakdown,
      entityCounts,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 5. Projection to FormulaRecord, Diff Classification & Idempotent Commit    */
/* -------------------------------------------------------------------------- */

export type V120FormulaDiffStatus = 'new' | 'updated' | 'unchanged' | 'conflict';

export interface V120FormulaDiffItem {
  formulaId: string;
  formulaName: string;
  topicName: string;
  latex: string;
  status: V120FormulaDiffStatus;
  projectedRecord: FormulaRecord;
  previousRecord?: FormulaRecord;
  existingRecordId?: string;
  conflictReason?: string;
}

export interface V120ImportDiffSummary {
  chapterId: string;
  chapterName: string;
  subject: string;
  schemaVersion: string;
  contentVersion: string;
  idempotencyKey: string;
  items: V120FormulaDiffItem[];
  newCount: number;
  updatedCount: number;
  unchangedCount: number;
  conflictCount: number;
  removedFormulaIds: string[];
  deactivatedCount: number;
}

function mapV120VerificationStatus(status: string): FormulaRecord['verificationStatus'] {
  if (status === 'verified' || status === 'peer_reviewed') return 'verified';
  if (status === 'deprecated') return 'disputed';
  return 'needs_review';
}

function stableProjectionFingerprint(rec: FormulaRecord): string {
  return JSON.stringify({
    id: rec.id,
    subject: rec.subject,
    chapter: rec.chapter,
    topic: rec.topic,
    family: rec.family || '',
    name: rec.name,
    latex: rec.latex,
    lhs: rec.lhs,
    rhs: rec.rhs,
    variables: rec.variables || '',
    conditions: rec.conditions,
    units: rec.units || '',
    mnemonic: rec.mnemonic || '',
    explanation: rec.explanation || '',
    equivalentForms: rec.equivalentForms || [],
    tags: rec.tags || [],
    bookPage: rec.bookPage,
    verificationStatus: rec.verificationStatus,
    schemaVersion: rec.schemaVersion || '',
    chapterId: rec.chapterId || '',
    topicId: rec.topicId || '',
    conceptId: rec.conceptId || '',
    formulaFamilyId: rec.formulaFamilyId || '',
    isActive: rec.isActive !== false,
  });
}

export function projectV120FormulaToRecord(
  frm: V120FormulaRow,
  dataset: V120WorkbookDataset,
  chapterNum: number,
  filename: string
): FormulaRecord | null {
  const manifest = dataset.Manifest[0];
  const topic = dataset.Topics.find((t) => t.topic_id === frm.topic_id);
  const concept = dataset.Concepts.find((c) => c.concept_id === frm.concept_id);
  const family = dataset.FormulaFamilies.find((f) => f.formula_family_id === frm.formula_family_id);

  const cmps = dataset.FormulaComponents.filter((c) => c.formula_id === frm.formula_id);
  const lhsRoot = cmps.find((c) => !c.parent_component_id && c.hierarchy_depth === 0 && c.component_role === 'lhs');
  const rhsRoot = cmps.find((c) => !c.parent_component_id && c.hierarchy_depth === 0 && c.component_role === 'rhs');

  const primaryLatex = frm.display_latex || frm.canonical_latex;
  const fallbackSplit = MathValidator.splitPrimaryRelation(primaryLatex);
  const lhs = lhsRoot?.component_latex || fallbackSplit.lhs || '';
  const rhs = rhsRoot?.component_latex || fallbackSplit.rhs || primaryLatex;

  const vars = dataset.Variables.filter((v) => v.formula_id === frm.formula_id);
  const variablesStr = vars
    .map((v) => `${v.symbol_latex}: ${v.symbol_name}${v.definition ? ` (${v.definition})` : ''}`)
    .join('; ');
  const unitsList = Array.from(
    new Set(vars.map((v) => v.units).filter((u) => u && u.toLowerCase() !== 'dimensionless'))
  );

  const activeConstraints = dataset.FormulaConstraints.filter(
    (c) => c.formula_id === frm.formula_id && c.is_active === 'TRUE'
  );
  const conditionsText =
    frm.conditions_summary ||
    activeConstraints.map((c) => c.expression_latex).filter(Boolean).join(', ') ||
    'Always valid';

  const tags = dataset.FormulaKeywords.filter((k) => k.formula_id === frm.formula_id && k.is_active === 'TRUE')
    .map((k) => k.keyword)
    .filter(Boolean)
    .slice(0, 15);

  const equivalentForms: string[] = [];
  for (const rel of dataset.FormulaRelationships) {
    if (rel.relationship_type !== 'equivalent_form') continue;
    const otherId =
      rel.source_formula_id === frm.formula_id
        ? rel.target_formula_id
        : rel.target_formula_id === frm.formula_id
          ? rel.source_formula_id
          : null;
    if (otherId) {
      const other = dataset.Formulas.find((f) => f.formula_id === otherId);
      if (other?.canonical_latex && !equivalentForms.includes(other.canonical_latex)) {
        equivalentForms.push(other.canonical_latex);
      }
    }
  }
  if (frm.canonical_latex && frm.display_latex && frm.canonical_latex !== frm.display_latex && !equivalentForms.includes(frm.canonical_latex)) {
    equivalentForms.unshift(frm.canonical_latex);
  }

  const subject = manifest?.subject || 'Mathematics';
  const chapterName = manifest?.chapter_name || frm.chapter_id;

  return sanitizeFormulaRecord({
    id: frm.formula_id,
    subject,
    branch: subject === 'Chemistry' ? 'Physical Chemistry' : undefined,
    unitGroup: concept?.concept_name || defaultUnitGroupForSubject(subject),
    chapterNum,
    chapter: chapterName,
    topic: topic?.topic_name || concept?.concept_name || 'General',
    family: family?.family_name,
    name: frm.formula_name,
    latex: primaryLatex,
    lhs,
    rhs,
    variables: variablesStr || undefined,
    conditions: conditionsText,
    units: unitsList.length > 0 ? unitsList.join(', ').slice(0, 280) : undefined,
    mnemonic: frm.recall_cue || undefined,
    explanation: [frm.verbal_form, frm.applicability].filter(Boolean).join(' — ').slice(0, 1950),
    equivalentForms: equivalentForms.length > 0 ? equivalentForms.slice(0, 10) : undefined,
    tags: tags.length > 0 ? tags : undefined,
    isShortcut: frm.formula_type === 'algorithm_rule' || frm.formula_type === 'special_value',
    bookPage: frm.source_page_start || 1,
    pdfPage: frm.source_page_start || 1,
    confidence: 1.0,
    verificationStatus: mapV120VerificationStatus(frm.verification_status),
    sourceFile: manifest?.source_handbook || filename,
    schemaVersion: manifest?.schema_version || SUPPORTED_V120_SCHEMA_VERSION,
    chapterId: frm.chapter_id,
    topicId: frm.topic_id,
    conceptId: frm.concept_id,
    formulaFamilyId: frm.formula_family_id || undefined,
    relationalPackageId: frm.chapter_id,
    isActive: frm.is_active !== 'FALSE',
  });
}

export function diffAndProjectV120Workbook(
  parsed: V120ParsedWorkbook,
  existingFormulas: FormulaRecord[],
  _existingPackages: RelationalChapterPackage[] = []
): V120ImportDiffSummary {
  const manifest = parsed.dataset.Manifest[0];
  const chapterId = manifest?.chapter_id || 'UNKNOWN_CHAPTER';
  const chapterName = manifest?.chapter_name || chapterId;
  const subject = manifest?.subject || 'Mathematics';
  const schemaVersion = manifest?.schema_version || 'unknown';
  const contentVersion = manifest?.content_version || '0.0.0';

  const existingById = new Map(existingFormulas.map((f) => [f.id, f]));
  const existingChapterRecord = existingFormulas.find(
    (f) =>
      f.chapterId === chapterId ||
      (String(f.subject).toLowerCase() === subject.toLowerCase() &&
        String(f.chapter).toLowerCase() === chapterName.toLowerCase())
  );
  const chapterNum =
    existingChapterRecord?.chapterNum || inferChapterNum(chapterId, existingFormulas, subject);

  const legacyByNormLatex = new Map<string, FormulaRecord>();
  for (const existing of existingFormulas) {
    const key = `${String(existing.subject).toLowerCase()}::${MathValidator.normalizeString(existing.latex)}`;
    if (!legacyByNormLatex.has(key)) legacyByNormLatex.set(key, existing);
  }

  const items: V120FormulaDiffItem[] = [];
  let newCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;
  let conflictCount = 0;

  for (const frm of parsed.dataset.Formulas) {
    const projected = projectV120FormulaToRecord(frm, parsed.dataset, chapterNum, parsed.filename);
    if (!projected) continue;

    const topicName =
      parsed.dataset.Topics.find((t) => t.topic_id === frm.topic_id)?.topic_name || projected.topic;

    const existingSameId = existingById.get(projected.id);
    if (existingSameId) {
      const sameContent =
        stableProjectionFingerprint(existingSameId) === stableProjectionFingerprint(projected);
      if (sameContent) {
        unchangedCount++;
        items.push({
          formulaId: projected.id,
          formulaName: projected.name,
          topicName,
          latex: projected.latex,
          status: 'unchanged',
          projectedRecord: { ...projected, version: existingSameId.version || 1, mastery: existingSameId.mastery },
          previousRecord: existingSameId,
          existingRecordId: existingSameId.id,
        });
      } else {
        updatedCount++;
        items.push({
          formulaId: projected.id,
          formulaName: projected.name,
          topicName,
          latex: projected.latex,
          status: 'updated',
          projectedRecord: { ...projected, version: (existingSameId.version || 1) + 1, mastery: existingSameId.mastery },
          previousRecord: existingSameId,
          existingRecordId: existingSameId.id,
        });
      }
      continue;
    }

    const latexKey = `${subject.toLowerCase()}::${MathValidator.normalizeString(projected.latex)}`;
    const legacyMatch = legacyByNormLatex.get(latexKey);
    if (legacyMatch && legacyMatch.id !== projected.id) {
      conflictCount++;
      items.push({
        formulaId: projected.id,
        formulaName: projected.name,
        topicName,
        latex: projected.latex,
        status: 'conflict',
        projectedRecord: projected,
        previousRecord: legacyMatch,
        existingRecordId: legacyMatch.id,
        conflictReason: `Matches existing formula '${legacyMatch.name}' (ID: ${legacyMatch.id}) by normalized LaTeX. Existing record & its FSRS progress will remain untouched unless merged manually.`,
      });
      continue;
    }

    newCount++;
    items.push({
      formulaId: projected.id,
      formulaName: projected.name,
      topicName,
      latex: projected.latex,
      status: 'new',
      projectedRecord: projected,
    });
  }

  const incomingFormulaIds = new Set(
    parsed.dataset.Formulas.map((f) => f.formula_id).filter(Boolean)
  );
  const removedFormulaIds = existingFormulas
    .filter(
      (f) =>
        (f.chapterId === chapterId || f.relationalPackageId === chapterId) &&
        f.isActive !== false &&
        !incomingFormulaIds.has(f.id)
    )
    .map((f) => f.id);

  // Full deterministic hash across ALL 14 tables in parsed.dataset (stripping volatile __rowNum)
  // so any edit in FormulaConstraints, Variables, FormulaComponents, DistractorRules, etc.
  // invalidates the idempotencyKey even when row counts stay identical.
  const canonicalizeRows = <T extends object>(rows: T[]): Record<string, unknown>[] =>
    rows.map((row) => {
      const clean: Record<string, unknown> = {};
      const keys = Object.keys(row as Record<string, unknown>)
        .filter((k) => k !== '__rowNum')
        .sort();
      for (const k of keys) {
        clean[k] = (row as Record<string, unknown>)[k];
      }
      return clean;
    });

  const canonicalControlledValues: Record<string, string[]> = {};
  for (const k of Object.keys(parsed.dataset.ControlledValues || {}).sort()) {
    canonicalControlledValues[k] = [
      ...(parsed.dataset.ControlledValues[k as V120ControlledValueColumn] || []),
    ];
  }

  const contentHash = fnv1aHash(
    JSON.stringify({
      chapterId,
      schemaVersion,
      contentVersion,
      Manifest: canonicalizeRows(parsed.dataset.Manifest),
      ChapterRegistry: canonicalizeRows(parsed.dataset.ChapterRegistry),
      Topics: canonicalizeRows(parsed.dataset.Topics),
      Concepts: canonicalizeRows(parsed.dataset.Concepts),
      FormulaFamilies: canonicalizeRows(parsed.dataset.FormulaFamilies),
      Formulas: canonicalizeRows(parsed.dataset.Formulas),
      FormulaComponents: canonicalizeRows(parsed.dataset.FormulaComponents),
      FormulaConstraints: canonicalizeRows(parsed.dataset.FormulaConstraints),
      Variables: canonicalizeRows(parsed.dataset.Variables),
      FormulaRelationships: canonicalizeRows(parsed.dataset.FormulaRelationships),
      ConceptRelationships: canonicalizeRows(parsed.dataset.ConceptRelationships),
      FormulaKeywords: canonicalizeRows(parsed.dataset.FormulaKeywords),
      DistractorRules: canonicalizeRows(parsed.dataset.DistractorRules),
      ControlledValues: canonicalControlledValues,
    })
  );

  return {
    chapterId,
    chapterName,
    subject,
    schemaVersion,
    contentVersion,
    idempotencyKey: `v120::${chapterId}::${contentVersion}::${contentHash}`,
    items,
    newCount,
    updatedCount,
    unchangedCount,
    conflictCount,
    removedFormulaIds,
    deactivatedCount: removedFormulaIds.length,
  };
}

export interface V120CommitPlan {
  nextFormulas: FormulaRecord[];
  formulasToWriteCloud: FormulaRecord[];
  chapterPackage: RelationalChapterPackage;
  addedCount: number;
  updatedCount: number;
  unchangedCount: number;
  conflictCount: number;
  deactivatedCount: number;
  removedFormulaIds: string[];
}

export interface V120CommitPlanOptions {
  source?: NormalizedWorkbookSource;
  isFullChapterSync?: boolean;
}

export function computeV120CommitPlan(
  parsed: V120ParsedWorkbook,
  currentFormulas: FormulaRecord[],
  existingPackages: RelationalChapterPackage[] = [],
  nowMs = Date.now(),
  updatedByUid?: string,
  options?: V120CommitPlanOptions
): V120CommitPlan {
  if (!parsed.validation.canPublishToProduction) {
    throw new Error(
      `Cannot commit workbook '${parsed.filename}': production readiness status is '${parsed.validation.status}'.`
    );
  }

  const diff = diffAndProjectV120Workbook(parsed, currentFormulas, existingPackages);
  const byId = new Map(currentFormulas.map((f) => [f.id, f]));
  const formulasToWriteCloud: FormulaRecord[] = [];
  const publishedFormulaIds: string[] = [];

  let addedCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;
  let conflictCount = 0;
  let deactivatedCount = 0;
  const deactivatedIds: string[] = [];

  for (const item of diff.items) {
    if (item.status === 'unchanged') {
      unchangedCount++;
      publishedFormulaIds.push(item.formulaId);
      continue;
    }
    if (item.status === 'conflict') {
      conflictCount++;
      continue;
    }
    if (item.status === 'updated') {
      const existing = byId.get(item.formulaId)!;
      const merged: FormulaRecord = {
        ...item.projectedRecord,
        id: existing.id,
        version: (existing.version || 1) + 1,
        mastery: existing.mastery || createDefaultMasteryRecord(existing.id),
      };
      byId.set(merged.id, merged);
      formulasToWriteCloud.push(merged);
      publishedFormulaIds.push(merged.id);
      updatedCount++;
      continue;
    }
    if (item.status === 'new') {
      const created: FormulaRecord = {
        ...item.projectedRecord,
        version: 1,
        mastery: createDefaultMasteryRecord(item.projectedRecord.id),
      };
      byId.set(created.id, created);
      formulasToWriteCloud.push(created);
      publishedFormulaIds.push(created.id);
      addedCount++;
    }
  }

  // On a full-chapter sync, softly deactivate any chapter formulas absent from the incoming workbook
  // WITHOUT deleting them so student FSRS mastery records remain intact.
  const isFullChapterSync = options?.isFullChapterSync !== false;
  if (isFullChapterSync && diff.removedFormulaIds.length > 0) {
    for (const removedId of diff.removedFormulaIds) {
      const existing = byId.get(removedId);
      if (!existing || existing.isActive === false) continue;
      const deactivated: FormulaRecord = {
        ...existing,
        isActive: false,
        version: (existing.version || 1) + 1,
        mastery: existing.mastery || createDefaultMasteryRecord(existing.id),
      };
      byId.set(deactivated.id, deactivated);
      formulasToWriteCloud.push(deactivated);
      deactivatedCount++;
      deactivatedIds.push(deactivated.id);
    }
  }

  const nextFormulas = Array.from(byId.values()).sort(
    (a, b) => a.chapterNum - b.chapterNum || a.id.localeCompare(b.id)
  );

  const source = options?.source;
  const sourceSpreadsheetId = source?.spreadsheetId ?? null;
  const sourceFileId = source?.fileId ?? null;
  const sourceSheetUrl = sourceSpreadsheetId
    ? `https://docs.google.com/spreadsheets/d/${sourceSpreadsheetId}/edit`
    : null;

  const manifest = parsed.dataset.Manifest[0];
  const chapterPackage: RelationalChapterPackage = {
    chapterId: diff.chapterId,
    schemaVersion: diff.schemaVersion,
    contentVersion: diff.contentVersion,
    subject: diff.subject,
    chapterName: diff.chapterName,
    sourceHandbook: manifest?.source_handbook || parsed.filename,
    sourceFilename: parsed.filename,
    extractionDate: manifest?.extraction_date || '',
    validationStatus: manifest?.validation_status || 'passed',
    publishState: 'published',
    idempotencyKey: diff.idempotencyKey,
    entityCounts: parsed.validation.entityCounts,
    publishedFormulaIds,
    updatedByUid,
    updatedAtMs: nowMs,
    sourceType: source?.type,
    sourceSpreadsheetId,
    sourceFileId,
    sourceSheetUrl,
    lastSyncedAtMs: nowMs,
    dataset: parsed.dataset,
  };

  return {
    nextFormulas,
    formulasToWriteCloud,
    chapterPackage,
    addedCount,
    updatedCount,
    unchangedCount,
    conflictCount,
    deactivatedCount,
    removedFormulaIds: deactivatedIds,
  };
}
