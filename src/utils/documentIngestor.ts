import * as XLSX from 'xlsx';
import { EMBEDDED_XLSX_TEMPLATE_B64 } from '../data/initialFormulas';
import type {
  ExcelPreviewRow,
  FormulaRecord,
  ImportColumnMapping,
  ImportCommitMode,
  ImportDefaults,
  SubjectId,
} from '../types/formula';
import { validateLatexSyntax } from './mathRenderer';
import { MathValidator } from './mathValidator';
import { inferChemistryBranch } from './storageAdapter';

declare global {
  interface Window {
    XLSX?: {
      read: (data: ArrayBuffer, opts: { type: string }) => {
        SheetNames: string[];
        Sheets: Record<string, unknown>;
      };
      utils: {
        sheet_to_json: (sheet: unknown, opts: { header?: number; defval?: string }) => unknown[][];
      };
    };
    pdfjsLib?: {
      GlobalWorkerOptions?: { workerSrc: string };
      getDocument: (params: { data: Uint8Array }) => {
        promise: Promise<{
          numPages: number;
          getPage: (pageNum: number) => Promise<{
            getTextContent: () => Promise<{
              items: Array<{ str?: string; transform?: number[] }>;
            }>;
          }>;
        }>;
      };
    };
  }
}

export const DEFAULT_COLUMN_MAPPING: ImportColumnMapping = {
  subject: 'Subject',
  branch: 'Branch',
  unitGroup: 'UnitGroup',
  chapterNum: 'ChapterNum',
  chapter: 'Chapter',
  topic: 'Topic',
  name: 'Formula Name',
  latex: 'LaTeX',
  lhs: 'LHS',
  rhs: 'RHS',
  variables: 'Variables',
  conditions: 'Conditions',
  units: 'Units',
  tags: 'Tags',
  notes: 'Notes',
  source: 'Source',
  bookPage: 'BookPage',
  isShortcut: 'IsShortcut',
};

export function downloadExcelTemplateFile(): boolean {
  try {
    const binStr = atob(EMBEDDED_XLSX_TEMPLATE_B64);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
    const blob = new Blob([bytes], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Formulingo_Formula_Import_Template.xlsx';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return true;
  } catch {
    return false;
  }
}

export function parseCsvMatrix(csvText: string): string[][] {
  const rows: string[][] = [];
  let curRow: string[] = [];
  let curCell = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    const next = csvText[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        curCell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        curCell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        curRow.push(curCell.trim());
        curCell = '';
      } else if (ch === '\r' && next === '\n') {
        curRow.push(curCell.trim());
        rows.push(curRow);
        curRow = [];
        curCell = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        curRow.push(curCell.trim());
        rows.push(curRow);
        curRow = [];
        curCell = '';
      } else {
        curCell += ch;
      }
    }
  }
  if (curCell.length > 0 || curRow.length > 0) {
    curRow.push(curCell.trim());
    rows.push(curRow);
  }
  return rows.filter((r) => r.some((c) => c.length > 0));
}

export async function parseXlsxZipOffline(arrayBuffer: ArrayBuffer): Promise<string[][]> {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const files: Record<string, string> = {};
  let offset = 0;
  while (offset + 30 <= bytes.length) {
    const sig = view.getUint32(offset, true);
    if (sig !== 0x04034b50) {
      offset++;
      continue;
    }
    const compression = view.getUint16(offset + 8, true);
    const compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameBytes = bytes.subarray(offset + 30, offset + 30 + nameLen);
    const fileName = new TextDecoder('utf-8').decode(nameBytes);
    const dataStart = offset + 30 + nameLen + extraLen;
    const compData = bytes.subarray(dataStart, dataStart + compSize);

    if (fileName.endsWith('.xml')) {
      try {
        let xmlText = '';
        if (compression === 0) {
          xmlText = new TextDecoder('utf-8').decode(compData);
        } else if (compression === 8 && typeof DecompressionStream !== 'undefined') {
          const ds = new DecompressionStream('deflate-raw');
          const writer = ds.writable.getWriter();
          writer.write(compData);
          writer.close();
          const decompBuf = await new Response(ds.readable).arrayBuffer();
          xmlText = new TextDecoder('utf-8').decode(decompBuf);
        }
        if (xmlText) files[fileName] = xmlText;
      } catch {
        // Ignore individual XML stream error
      }
    }
    offset = dataStart + compSize;
  }

  const parser = new DOMParser();
  const sharedStrings: string[] = [];
  if (files['xl/sharedStrings.xml']) {
    const ssDoc = parser.parseFromString(files['xl/sharedStrings.xml'], 'application/xml');
    const siNodes = ssDoc.getElementsByTagName('si');
    for (let i = 0; i < siNodes.length; i++) {
      const tNodes = siNodes[i].getElementsByTagName('t');
      let combined = '';
      for (let j = 0; j < tNodes.length; j++) combined += tNodes[j].textContent || '';
      sharedStrings.push(combined);
    }
  }

  const sheetXml =
    files['xl/worksheets/sheet1.xml'] || Object.values(files).find((x) => x.includes('<worksheet'));
  if (!sheetXml) throw new Error('No worksheet XML found in .xlsx archive');

  const sheetDoc = parser.parseFromString(sheetXml, 'application/xml');
  const rowNodes = sheetDoc.getElementsByTagName('row');
  const matrix: string[][] = [];

  const colLettersToIndex = (colStr: string) => {
    let idx = 0;
    for (let i = 0; i < colStr.length; i++) idx = idx * 26 + (colStr.charCodeAt(i) - 64);
    return idx - 1;
  };

  for (let r = 0; r < rowNodes.length; r++) {
    const cNodes = rowNodes[r].getElementsByTagName('c');
    const rowArr: string[] = [];
    for (let c = 0; c < cNodes.length; c++) {
      const cell = cNodes[c];
      const ref = cell.getAttribute('r') || '';
      const colLetters = (ref.match(/^[A-Z]+/) || ['A'])[0];
      const colIdx = colLettersToIndex(colLetters);
      const cellType = cell.getAttribute('t') || '';
      let val = '';
      if (cellType === 's') {
        const vNode = cell.getElementsByTagName('v')[0];
        const ssIdx = parseInt(vNode ? vNode.textContent || '0' : '0', 10);
        val = sharedStrings[ssIdx] !== undefined ? sharedStrings[ssIdx] : '';
      } else if (cellType === 'inlineStr') {
        const tNode = cell.getElementsByTagName('t')[0];
        val = tNode ? tNode.textContent || '' : '';
      } else {
        const vNode = cell.getElementsByTagName('v')[0];
        val = vNode ? vNode.textContent || '' : '';
      }
      rowArr[colIdx] = String(val || '').trim();
    }
    matrix.push(rowArr);
  }
  return matrix;
}

export async function extractMatrixFromSpreadsheet(
  arrayBuffer: ArrayBuffer,
  filename = 'import.xlsx'
): Promise<string[][]> {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.csv')) {
    const text = new TextDecoder('utf-8').decode(arrayBuffer);
    return parseCsvMatrix(text);
  }
  let matrix: string[][] = [];
  try {
    const wb = XLSX.read(new Uint8Array(arrayBuffer), { type: 'array' });
    const sheetName =
      wb.SheetNames.find((n) => n.toLowerCase().includes('formula')) || wb.SheetNames[0];
    const ws = wb.Sheets[sheetName];
    const raw = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' });
    matrix = raw.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : []));
  } catch {
    if (typeof window !== 'undefined' && window.XLSX) {
      try {
        const wb = window.XLSX.read(arrayBuffer, { type: 'array' });
        const sheetName =
          wb.SheetNames.find((n) => n.toLowerCase().includes('formula')) || wb.SheetNames[0];
        const ws = wb.Sheets[sheetName];
        const raw = window.XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
        matrix = raw.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : []));
      } catch {
        matrix = await parseXlsxZipOffline(arrayBuffer);
      }
    } else {
      matrix = await parseXlsxZipOffline(arrayBuffer);
    }
  }
  return matrix;
}

export async function extractRawRecordsFromUniversalFile(
  arrayBuffer: ArrayBuffer,
  filename: string
): Promise<{
  format: 'xlsx' | 'csv' | 'json';
  headers: string[];
  records: Array<Record<string, unknown>>;
}> {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.json')) {
    const text = new TextDecoder('utf-8').decode(arrayBuffer);
    const parsed = JSON.parse(text);
    const arr: Array<Record<string, unknown>> = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.formulas)
      ? parsed.formulas
      : Array.isArray(parsed?.records)
      ? parsed.records
      : [];
    if (arr.length === 0) {
      throw new Error('JSON file contains no formula records array.');
    }
    const headerSet = new Set<string>();
    arr.forEach((obj) => {
      if (obj && typeof obj === 'object') {
        Object.keys(obj).forEach((k) => headerSet.add(k));
      }
    });
    return {
      format: 'json',
      headers: Array.from(headerSet),
      records: arr,
    };
  }

  const matrix = await extractMatrixFromSpreadsheet(arrayBuffer, filename);
  if (!matrix || matrix.length < 2) {
    throw new Error('Spreadsheet is empty or missing data rows.');
  }
  const headers = matrix[0].map((h, i) => String(h || `Column_${i + 1}`).trim());
  const records: Array<Record<string, unknown>> = [];
  for (let r = 1; r < matrix.length; r++) {
    const row = matrix[r];
    if (!row || row.every((c) => !String(c || '').trim())) continue;
    const obj: Record<string, unknown> = { __rowNum: r + 1 };
    headers.forEach((h, cIdx) => {
      obj[h] = row[cIdx] !== undefined ? String(row[cIdx]).trim() : '';
    });
    records.push(obj);
  }
  return {
    format: lower.endsWith('.csv') ? 'csv' : 'xlsx',
    headers,
    records,
  };
}

export function autoDetectColumnMapping(headers: string[]): ImportColumnMapping {
  const findHeader = (candidates: string[], fallback: string): string => {
    const lowerMap = new Map(headers.map((h) => [h.toLowerCase().trim(), h]));
    for (const c of candidates) {
      if (lowerMap.has(c.toLowerCase())) return lowerMap.get(c.toLowerCase())!;
    }
    for (const h of headers) {
      const lh = h.toLowerCase();
      if (candidates.some((c) => lh.includes(c.toLowerCase()))) return h;
    }
    return fallback;
  };

  return {
    subject: findHeader(['subject', 'course'], 'Subject'),
    branch: findHeader(['branch', 'subbranch', 'chemistry branch'], 'Branch'),
    unitGroup: findHeader(['unitgroup', 'unit', 'module'], 'UnitGroup'),
    chapterNum: findHeader(['chapternum', 'chapter number', 'ch no'], 'ChapterNum'),
    chapter: findHeader(['chapter', 'chapter name'], 'Chapter'),
    topic: findHeader(['topic', 'subtopic', 'section'], 'Topic'),
    name: findHeader(['formula name', 'name', 'title'], 'Formula Name'),
    latex: findHeader(['latex', 'formula', 'expression', 'equation'], 'LaTeX'),
    lhs: findHeader(['lhs', 'left hand side'], 'LHS'),
    rhs: findHeader(['rhs', 'right hand side'], 'RHS'),
    variables: findHeader(['variables', 'symbols', 'notation'], 'Variables'),
    conditions: findHeader(['conditions', 'assumptions', 'restrictions'], 'Conditions'),
    units: findHeader(['units', 'unit', 'si unit'], 'Units'),
    tags: findHeader(['tags', 'keywords', 'labels'], 'Tags'),
    notes: findHeader(['notes', 'mnemonic', 'explanation'], 'Notes'),
    source: findHeader(['source', 'sourcefile', 'reference', 'book'], 'Source'),
    bookPage: findHeader(['bookpage', 'page', 'pagenum'], 'BookPage'),
    isShortcut: findHeader(['isshortcut', 'shortcut'], 'IsShortcut'),
  };
}

export function evaluateMappedRowsForImport(
  rawRecords: Array<Record<string, unknown>>,
  mapping: ImportColumnMapping,
  defaults: ImportDefaults,
  existingFormulas: FormulaRecord[],
  commitMode: ImportCommitMode = 'insert_only'
): ExcelPreviewRow[] {
  const readVal = (rec: Record<string, unknown>, mappedHeader: string, altKeys: string[] = []): string => {
    if (mappedHeader && rec[mappedHeader] !== undefined && rec[mappedHeader] !== null) {
      return String(rec[mappedHeader]).trim();
    }
    const lowerTarget = (mappedHeader || '').toLowerCase();
    for (const [k, v] of Object.entries(rec)) {
      if (k.toLowerCase() === lowerTarget || altKeys.includes(k.toLowerCase())) {
        if (v !== undefined && v !== null) return String(v).trim();
      }
    }
    return '';
  };

  return rawRecords.map((raw, idx) => {
    const rowNum = Number(raw.__rowNum) || idx + 2;
    const rawId = String(raw.id || raw.ID || '').trim();
    const subjectRaw = readVal(raw, mapping.subject, ['subject']) || defaults.subject || 'Mathematics';
    const subject: SubjectId | string =
      /phys/i.test(subjectRaw)
        ? 'Physics'
        : /chem/i.test(subjectRaw)
        ? 'Chemistry'
        : /math/i.test(subjectRaw)
        ? 'Mathematics'
        : subjectRaw;

    const chapter = readVal(raw, mapping.chapter, ['chapter']) || defaults.chapter || '';
    const topic = readVal(raw, mapping.topic, ['topic']) || defaults.topic || '';
    const formulaName = readVal(raw, mapping.name, ['name', 'formulaname', 'title']);
    const latex = readVal(raw, mapping.latex, ['latex', 'formula', 'expression']);
    const lhs = readVal(raw, mapping.lhs, ['lhs']);
    const rhs = readVal(raw, mapping.rhs, ['rhs']);
    const variables = readVal(raw, mapping.variables, ['variables']);
    const conditions =
      readVal(raw, mapping.conditions, ['conditions']) || 'Standard handbook conditions apply';
    const units = readVal(raw, mapping.units, ['units']);
    const notes = readVal(raw, mapping.notes, ['notes', 'mnemonic', 'explanation']);
    const source = readVal(raw, mapping.source, ['source', 'sourcefile']) || defaults.source || 'Universal Import';
    const bookPage = parseInt(readVal(raw, mapping.bookPage, ['bookpage', 'page']), 10) || 1;
    const chapterNum =
      parseInt(readVal(raw, mapping.chapterNum, ['chapternum']), 10) || defaults.chapterNum || 1;

    const rawTagsVal = raw[mapping.tags] ?? raw.tags;
    let tags: string[] = [];
    if (Array.isArray(rawTagsVal)) {
      tags = rawTagsVal.map((t) => String(t).trim()).filter(Boolean);
    } else {
      const tagsStr = readVal(raw, mapping.tags, ['tags']);
      if (tagsStr) {
        tags = tagsStr.split(/[,;|]/).map((t) => t.trim()).filter(Boolean);
      }
    }
    if (tags.length === 0 && defaults.tags.length > 0) {
      tags = [...defaults.tags];
    }

    const branchRaw = readVal(raw, mapping.branch, ['branch']) || (subject === 'Chemistry' ? defaults.branch : '');
    const branch =
      subject === 'Chemistry'
        ? inferChemistryBranch({
            subject: 'Chemistry',
            branch: branchRaw,
            chapter,
            topic,
            name: formulaName,
          })
        : undefined;

    const unitGroup =
      readVal(raw, mapping.unitGroup, ['unitgroup', 'unit']) ||
      (subject === 'Chemistry' ? branch || 'Physical Chemistry' : defaults.unitGroup || 'Algebra');

    const shortcutRaw = readVal(raw, mapping.isShortcut, ['isshortcut', 'shortcut']);
    const isShortcut =
      shortcutRaw === 'true' ||
      shortcutRaw === '1' ||
      shortcutRaw.toLowerCase() === 'yes' ||
      Boolean(notes && /shortcut|trick/i.test(notes));

    const errors: string[] = [];
    const warnings: string[] = [];
    if (!subject) errors.push('Missing Subject');
    if (!chapter) errors.push('Missing Chapter');
    if (!topic) errors.push('Missing Topic');
    if (!formulaName) errors.push('Missing Formula Name');
    if (!latex) errors.push('Missing LaTeX');
    else {
      const syn = validateLatexSyntax(latex);
      if (!syn.valid && syn.error) errors.push(syn.error);
    }
    if (subject === 'Chemistry' && !branch) {
      warnings.push('Chemistry branch inferred automatically');
    }

    let duplicateType: 'none' | 'exact_id' | 'exact_latex' | 'likely_equivalent' = 'none';
    let existingMatch: FormulaRecord | undefined;

    if (rawId) {
      existingMatch = existingFormulas.find((f) => f.id === rawId);
      if (existingMatch) duplicateType = 'exact_id';
    }
    if (!existingMatch && latex) {
      const normCand = MathValidator.normalizeString(latex);
      existingMatch = existingFormulas.find((f) => MathValidator.normalizeString(f.latex) === normCand);
      if (existingMatch) duplicateType = 'exact_latex';
    }
    if (!existingMatch && latex) {
      existingMatch = existingFormulas.find((f) => MathValidator.isEquivalent(f.latex, latex, f));
      if (existingMatch) duplicateType = 'likely_equivalent';
    }

    const isDuplicate = Boolean(existingMatch);
    const isValid = errors.length === 0;

    let resolutionAction: 'insert' | 'update' | 'skip' = 'insert';
    if (!isValid) {
      resolutionAction = 'skip';
    } else if (isDuplicate) {
      if (commitMode === 'insert_only') resolutionAction = 'skip';
      else if (commitMode === 'update_existing') resolutionAction = 'update';
      else resolutionAction = duplicateType === 'likely_equivalent' ? 'skip' : 'update';
    }

    return {
      rowNum,
      rawRecord: raw,
      existingId: existingMatch ? existingMatch.id : rawId || null,
      subject,
      branch,
      unitGroup,
      chapterNum,
      chapter,
      topic,
      formulaName,
      latex,
      lhs,
      rhs,
      variables,
      conditions,
      units,
      tags,
      notes,
      source,
      bookPage,
      isShortcut,
      errors,
      warnings,
      isValid,
      duplicateType,
      isDuplicate,
      duplicateOfId: existingMatch ? existingMatch.id : null,
      duplicateOfName: existingMatch ? existingMatch.name : null,
      skipRow: !isValid || resolutionAction === 'skip',
      resolutionAction,
    };
  });
}

export function computeImportIdempotencyKey(
  filename: string,
  mode: ImportCommitMode,
  rows: ExcelPreviewRow[]
): string {
  const activeSignature = rows
    .filter((r) => r.isValid && !r.skipRow)
    .map((r) => `${r.subject}:${r.formulaName}:${MathValidator.normalizeString(r.latex)}`)
    .join('|');
  let hash = 5381;
  for (let i = 0; i < activeSignature.length; i++) {
    hash = (hash * 33) ^ activeSignature.charCodeAt(i);
  }
  return `${filename.replace(/[^a-zA-Z0-9_-]/g, '_')}_${mode}_${rows.length}_${(hash >>> 0).toString(16)}`;
}

export async function parseExcelArrayBufferToRows(
  arrayBuffer: ArrayBuffer,
  existingFormulas: FormulaRecord[] = [],
  filename = 'Imported_Formulas.xlsx'
): Promise<ExcelPreviewRow[]> {
  const { headers, records } = await extractRawRecordsFromUniversalFile(arrayBuffer, filename);
  const requiredCols = ['Subject', 'Chapter', 'Topic', 'Formula Name', 'LaTeX'];
  const lowerHeaders = new Set(headers.map((h) => h.toLowerCase()));
  const missingHeaders = requiredCols.filter((rc) => !lowerHeaders.has(rc.toLowerCase()));
  if (missingHeaders.length > 0 && !filename.toLowerCase().endsWith('.json')) {
    throw new Error(`Missing required column(s): ${missingHeaders.join(', ')}`);
  }

  const mapping = autoDetectColumnMapping(headers);
  const defaults: ImportDefaults = {
    subject: 'Mathematics',
    branch: 'Physical Chemistry',
    unitGroup: 'Algebra',
    chapterNum: 38,
    chapter: '',
    topic: '',
    tags: [],
    source: 'Excel .xlsx Import',
  };

  return evaluateMappedRowsForImport(records, mapping, defaults, existingFormulas, 'insert_only');
}

// =========================================================================
// PDF & DOCUMENT EXTRACTION UTILITIES
// =========================================================================
function uint8ToBinaryString(u8: Uint8Array): string {
  let out = '';
  const chunk = 8192;
  for (let i = 0; i < u8.length; i += chunk) {
    out += String.fromCharCode.apply(null, Array.from(u8.subarray(i, i + chunk)));
  }
  return out;
}

async function tryDecompressFlateStream(rawBytes: Uint8Array): Promise<string | null> {
  if (typeof DecompressionStream === 'undefined' || !rawBytes || rawBytes.length < 4) return null;
  for (const fmt of ['deflate', 'deflate-raw'] as const) {
    try {
      const stream = new Blob([rawBytes as unknown as BlobPart]).stream().pipeThrough(new DecompressionStream(fmt));
      const buf = await new Response(stream).arrayBuffer();
      const text = uint8ToBinaryString(new Uint8Array(buf));
      if (text && text.length > 0) return text;
    } catch {
      // Try next format
    }
  }
  return null;
}

export function extractPdfTextOperators(contentStream: string): string {
  const chunks: string[] = [];
  const tjRegex = /\(([\s\S]*?)\)\s*Tj\b|\[([^\]]*)\]\s*TJ\b/g;
  let m: RegExpExecArray | null;
  while ((m = tjRegex.exec(contentStream)) !== null) {
    if (m[1] !== undefined) chunks.push(m[1].replace(/\\([()])/g, '$1'));
    else if (m[2] !== undefined) {
      const subRe = /\(([\s\S]*?)\)/g;
      let sm: RegExpExecArray | null;
      let part = '';
      while ((sm = subRe.exec(m[2])) !== null) part += sm[1].replace(/\\([()])/g, '$1');
      if (part) chunks.push(part);
    }
  }
  return chunks.join('\n');
}

export async function extractPdfPagesOffline(
  arrayBuffer: ArrayBuffer
): Promise<Array<{ pageNum: number; text: string; isScanned: boolean }>> {
  const bytes = new Uint8Array(arrayBuffer);
  const rawBin = uint8ToBinaryString(bytes);
  const pages: Array<{ pageNum: number; text: string; isScanned: boolean }> = [];
  const streamRegex = /stream(\r?\n)([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  let pageIndex = 1;
  while ((match = streamRegex.exec(rawBin)) !== null && pageIndex <= 150) {
    const nlLen = match[1].length;
    const bodyStr = match[2];
    const bodyStartOffset = match.index + 6 + nlLen;
    const bodyEndOffset = bodyStartOffset + bodyStr.length;
    let decodedText = '';
    if (bodyStr.includes('Tj') || bodyStr.includes('TJ')) {
      decodedText = extractPdfTextOperators(bodyStr);
    } else {
      const sliceBytes = bytes.subarray(bodyStartOffset, bodyEndOffset);
      const decomp = await tryDecompressFlateStream(sliceBytes);
      if (decomp && (decomp.includes('Tj') || decomp.includes('TJ'))) {
        decodedText = extractPdfTextOperators(decomp);
      }
    }
    if (decodedText && decodedText.trim().length > 0) {
      const clean = decodedText.trim();
      const alphaCount = (clean.match(/[a-zA-Z0-9]/g) || []).length;
      pages.push({ pageNum: pageIndex++, text: clean, isScanned: alphaCount < 35 });
    }
  }
  if (pages.length === 0) {
    const printable = rawBin
      .replace(/[^\x20-\x7E\n\r]/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
    pages.push({ pageNum: 1, text: printable.slice(0, 8000), isScanned: printable.length < 50 });
  }
  return pages;
}

export async function extractPdfPagesWithPdfJs(
  arrayBuffer: ArrayBuffer
): Promise<Array<{ pageNum: number; text: string; isScanned: boolean }>> {
  if (typeof window === 'undefined' || !window.pdfjsLib) return extractPdfPagesOffline(arrayBuffer);
  try {
    if (window.pdfjsLib.GlobalWorkerOptions && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc =
        'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    }
    const loadingTask = window.pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) });
    const pdfDoc = await loadingTask.promise;
    const numPages = Math.min(pdfDoc.numPages, 200);
    const pages: Array<{ pageNum: number; text: string; isScanned: boolean }> = [];
    for (let p = 1; p <= numPages; p++) {
      const page = await pdfDoc.getPage(p);
      const textContent = await page.getTextContent();
      const rowsMap = new Map<number, Array<{ x: number; str: string }>>();
      for (const item of textContent.items || []) {
        const str = String(item.str || '');
        if (!str.trim()) continue;
        const y = Math.round((item.transform ? item.transform[5] : 0) / 3) * 3;
        const x = item.transform ? item.transform[4] : 0;
        if (!rowsMap.has(y)) rowsMap.set(y, []);
        rowsMap.get(y)!.push({ x, str });
      }
      const sortedYs = Array.from(rowsMap.keys()).sort((a, b) => b - a);
      const lines = sortedYs.map((y) =>
        rowsMap
          .get(y)!
          .sort((a, b) => a.x - b.x)
          .map((it) => it.str)
          .join(' ')
      );
      const fullText = lines.join('\n').trim();
      const alphaCount = (fullText.match(/[a-zA-Z0-9]/g) || []).length;
      pages.push({ pageNum: p, text: fullText, isScanned: alphaCount < 35 });
    }
    return pages;
  } catch {
    return extractPdfPagesOffline(arrayBuffer);
  }
}

export function normalizeExtractedMathToLatex(raw: string): string {
  let s = String(raw || '')
    .trim()
    .replace(/□/g, ' ')
    .replace(/\/c\d+/g, '');
  const uniMap: Record<string, string> = {
    '∪': '\\cup ',
    '∩': '\\cap ',
    '∆': '\\Delta ',
    'Δ': '\\Delta ',
    'α': '\\alpha ',
    'β': '\\beta ',
    'γ': '\\gamma ',
    'θ': '\\theta ',
    'ω': '\\omega ',
    'π': '\\pi ',
    'σ': '\\sigma ',
    'λ': '\\lambda ',
    '∞': '\\infty ',
    '±': '\\pm ',
    '≤': '\\le ',
    '≥': '\\ge ',
    '≠': '\\ne ',
    '≡': '\\equiv ',
    '⇒': '\\Rightarrow ',
    '⇔': '\\Leftrightarrow ',
    '∫': '\\int ',
    '∑': '\\sum ',
    '√': '\\sqrt',
  };
  for (const [k, v] of Object.entries(uniMap)) s = s.split(k).join(v);
  return s.replace(/\s{2,}/g, ' ').trim();
}

export function extractFormulaCandidatesFromPageText(
  pageText: string,
  pageNum: number,
  contextState: { subject: string; branch?: string; chapterNum: number; chapter: string; topic: string },
  sourceFilename: string
): FormulaRecord[] {
  const candidates: FormulaRecord[] = [];
  const lines = String(pageText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^(?:Chapter|Unit)\s*(\d+)\s*[:\-–]?\s*(.+)/i.test(line)) {
      const m = line.match(/^(?:Chapter|Unit)\s*(\d+)\s*[:\-–]?\s*(.+)/i);
      if (m) {
        contextState.chapterNum = parseInt(m[1], 10) || contextState.chapterNum;
        contextState.chapter = m[2].trim();
      }
      continue;
    }
    if (/^(Physics|Chemistry|Mathematics)\b/i.test(line) && line.length < 40) {
      const m = line.match(/^(Physics|Chemistry|Mathematics)/i);
      if (m) contextState.subject = m[1];
      continue;
    }
    if (/^[A-Z][A-Za-z0-9\s,\-&()]{4,48}$/.test(line) && !/[=<>+\-*/^]/.test(line)) {
      contextState.topic = line.replace(/□/g, ' ').trim();
      continue;
    }

    const hasMathRelation = /(=|\\le|\\ge|\\equiv|\\Rightarrow|\\iff|≤|≥|≡|⇒|⇔)/.test(line);
    const hasMathTokens =
      /(\\[a-zA-Z]+|[\^_+\-*/]|sin|cos|tan|cot|sec|csc|log|ln|lim|int|sum|sqrt|alpha|beta|gamma|delta|epsilon|theta|lambda|mu|pi|rho|sigma|tau|phi|omega|∪|∩|Δ|π|θ|α|β|ω|\b[a-zA-Z]\([a-zA-Z]\)|\b[A-Za-z0-9_]{1,8}\s*=\s*[A-Za-z0-9_\\(){}\[\]\s]{2,40})/.test(
        line
      );

    if (hasMathRelation && hasMathTokens && line.length >= 5 && line.length <= 260) {
      let formulaName = '';
      let rawMath = line;
      let conditions = `Extracted from ${sourceFilename} (p. ${pageNum})`;
      const condMatch = rawMath.match(/^(.*?)(?:,\s*(?:where|if|when|for|provided)\s+|;\s*)(.+)$/i);
      if (condMatch && /[=≤≥≡⇒]/.test(condMatch[1])) {
        rawMath = condMatch[1].trim();
        conditions = condMatch[2].trim();
      }
      rawMath = rawMath.replace(/^(?:\([ivxab0-9]+\)|\d+\.|[•\-*])\s*/i, '').trim();
      const colonIdx = rawMath.indexOf(':');
      if (colonIdx > 2 && colonIdx < 55 && !/[=<>+\-*/^]/.test(rawMath.slice(0, colonIdx))) {
        formulaName = rawMath.slice(0, colonIdx).trim();
        rawMath = rawMath.slice(colonIdx + 1).trim();
      }

      const cleanLatex = normalizeExtractedMathToLatex(rawMath);
      const relSplit = cleanLatex.split(/\s*(?:=|\\equiv|\\Rightarrow|\\iff)\s*/);
      const lhs = (relSplit[0] || cleanLatex).trim();
      const rhs = (relSplit.slice(1).join(' = ') || cleanLatex).trim();
      if (!formulaName) formulaName = `${contextState.topic || contextState.chapter} — ${lhs.slice(0, 28)}`;

      const syntaxCheck = validateLatexSyntax(cleanLatex);
      const hasCorrupt = /□|\/c\d+|\?\?\?/.test(line);
      const confidence = !syntaxCheck.valid || hasCorrupt ? 0.65 : 0.94;
      const flagReason = !syntaxCheck.valid
        ? syntaxCheck.error || 'LaTeX syntax issue'
        : hasCorrupt
        ? `Source page ${pageNum} contains uncertain OCR font glyphs; held for review.`
        : '';

      const subject = contextState.subject || 'Mathematics';
      const branch = inferChemistryBranch({
        subject,
        branch: contextState.branch,
        chapter: contextState.chapter,
        topic: contextState.topic,
        name: formulaName,
      });

      candidates.push({
        id: `ext-p${pageNum}-${i}-${Date.now().toString(36).slice(-4)}`,
        subject,
        ...(branch ? { branch } : {}),
        unitGroup:
          subject === 'Chemistry'
            ? branch || 'Physical Chemistry'
            : subject === 'Physics'
            ? 'Mechanics'
            : 'Algebra',
        chapterNum: contextState.chapterNum || 1,
        chapter: contextState.chapter || 'Extracted Handbook Chapter',
        topic: contextState.topic || 'Core Formulas',
        family: contextState.topic || 'Extracted Identity',
        name: formulaName,
        latex: cleanLatex,
        lhs,
        rhs,
        variables: '',
        conditions,
        equivalentForms: [rhs],
        tags: [subject, ...(branch ? [branch] : [])],
        isShortcut: /shortcut|trick|quick|note|important/i.test(contextState.topic + ' ' + formulaName),
        sourceFile: sourceFilename,
        bookPage: pageNum,
        pdfPage: pageNum,
        confidence,
        verificationStatus: confidence >= 0.85 ? 'verified' : 'needs_review',
        flagReason,
        rawExtractSnippet: line,
        fillBlank: { promptLatex: `${lhs} = \\square`, answerLatex: rhs, distractors: [], explanation: conditions },
        spotError: {
          mutatedLatex: `${lhs} = -(${rhs})`,
          errorPartLatex: `-(${rhs})`,
          correctedPartLatex: rhs,
          errorType: 'sign_error',
          explanation: conditions,
        },
        transformation: {
          promptText: formulaName,
          targetCondition: conditions,
          targetLatex: rhs,
          distractors: [],
        },
        distractors: [],
      });
    }
  }
  return candidates;
}
