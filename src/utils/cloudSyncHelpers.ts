import type {
  AiDatabaseSuggestion,
  ExcelPreviewRow,
  FormulaRecord,
  MasteryRecord,
} from '../types/formula';
import { createDefaultMasteryRecord } from './fsrsEngine';
import { sanitizeFormulaRecord } from './storageAdapter';
import type { V120WorkbookDataset } from './v120Schema';

export interface SnapshotChunkPayload {
  chunkIndex: number;
  items: Record<string, unknown>[];
}

/**
 * Recursively strips `undefined` properties and normalizes non-finite numbers
 * so Firestore never rejects nested objects/arrays inside snapshot chunks.
 */
export function stripUndefinedDeep<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (typeof value === 'number') {
    return (Number.isFinite(value) ? value : 0) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = stripUndefinedDeep(v);
    }
    return out as T;
  }
  return value;
}

/**
 * Prepares a sanitized, Firestore-safe plain object for a single formula inside a snapshot chunk.
 */
export function prepareSnapshotFormulaItem(rec: FormulaRecord, idx = 0): Record<string, unknown> | null {
  const clean = sanitizeFormulaRecord(rec, idx);
  if (!clean) return null;
  const copy: Record<string, unknown> = { ...clean };
  delete copy.mastery;
  delete copy.createdAt;
  delete copy.updatedAt;
  return stripUndefinedDeep(copy);
}

/**
 * Splits a list of formulas into Firestore-safe chunks bounded by both item count
 * (<= 100 per firestore.rules) and UTF-8 byte size (well below Firestore's 1 MiB doc limit).
 */
export function chunkFormulasForSnapshot(
  formulas: FormulaRecord[],
  maxItemsPerChunk = 35,
  maxChunkBytes = 360000
): SnapshotChunkPayload[] {
  const safeMaxItems = Math.max(1, Math.min(100, maxItemsPerChunk));
  const chunks: SnapshotChunkPayload[] = [];
  let currentItems: Record<string, unknown>[] = [];
  let currentBytes = 256; // metadata overhead

  const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  const byteLength = (str: string) =>
    encoder ? encoder.encode(str).length : str.length * 2;

  for (let i = 0; i < formulas.length; i++) {
    const item = prepareSnapshotFormulaItem(formulas[i], i);
    if (!item) continue;
    const itemBytes = byteLength(JSON.stringify(item)) + 32;

    if (
      currentItems.length > 0 &&
      (currentItems.length >= safeMaxItems || currentBytes + itemBytes > maxChunkBytes)
    ) {
      chunks.push({
        chunkIndex: chunks.length,
        items: currentItems,
      });
      currentItems = [];
      currentBytes = 256;
    }

    currentItems.push(item);
    currentBytes += itemBytes;
  }

  if (currentItems.length > 0) {
    chunks.push({
      chunkIndex: chunks.length,
      items: currentItems,
    });
  }

  return chunks;
}

/**
 * Reassembles a complete FormulaRecord[] array from either chunked Firestore documents
 * or a legacy `payloadJson` string.
 */
export function reassembleSnapshotFormulas(
  chunks: Array<{ chunkIndex?: number; items?: unknown[] }>,
  legacyPayloadJson?: string
): FormulaRecord[] {
  const rawList: unknown[] = [];

  if (Array.isArray(chunks) && chunks.length > 0) {
    const sorted = [...chunks].sort(
      (a, b) => Number(a.chunkIndex ?? 0) - Number(b.chunkIndex ?? 0)
    );
    for (const ch of sorted) {
      if (Array.isArray(ch.items)) {
        rawList.push(...ch.items);
      }
    }
  } else if (legacyPayloadJson && typeof legacyPayloadJson === 'string') {
    const parsed = JSON.parse(legacyPayloadJson);
    if (Array.isArray(parsed)) {
      rawList.push(...parsed);
    }
  }

  return rawList
    .map((r, idx) => sanitizeFormulaRecord(r as Partial<FormulaRecord>, idx))
    .filter(Boolean) as FormulaRecord[];
}

/**
 * Produces a non-PII creator label for publicly visible snapshot documents.
 * Never returns a raw email address.
 */
export function formatNonPiiCreatorLabel(
  displayName?: string | null,
  email?: string | null
): string {
  const name = String(displayName || '').trim();
  if (name && !name.includes('@')) {
    return name.slice(0, 120);
  }
  const emailStr = String(email || '').trim();
  if (emailStr && emailStr.includes('@')) {
    const handle = emailStr.split('@')[0].replace(/[^a-zA-Z0-9_\-. ]/g, '').trim();
    if (handle.length >= 2) {
      return `Admin (${handle.slice(0, 24)})`;
    }
  }
  return 'Admin';
}

/**
 * Validates that a prepared Firestore formula payload satisfies all key constraints
 * enforced by `firestore.rules` (isValidFormula).
 */
export function validateFirestoreFormulaRulesCompliance(
  payload: Record<string, unknown>,
  docId: string
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const idRegex = /^[a-zA-Z0-9_-]+$/;

  if (typeof payload.id !== 'string' || payload.id !== docId || !idRegex.test(payload.id) || payload.id.length > 128) {
    errors.push('Invalid id');
  }
  const nonEmptyStringBounds: Array<[string, number]> = [
    ['subject', 80],
    ['unitGroup', 80],
    ['chapter', 160],
    ['topic', 160],
    ['name', 240],
    ['latex', 2000],
    ['rhs', 1500],
    ['conditions', 2000],
    ['sourceFile', 240],
    ['updatedBy', 128],
  ];
  for (const [field, maxLen] of nonEmptyStringBounds) {
    const val = payload[field];
    if (typeof val !== 'string' || val.length < 1 || val.length > maxLen) {
      errors.push(`Field "${field}" must be a non-empty string (<= ${maxLen})`);
    }
  }
  if (typeof payload.lhs !== 'string' || payload.lhs.length > 1000) {
    errors.push('Field "lhs" must be a string (0..1000)');
  }
  if (typeof payload.chapterNum !== 'number' || !Number.isInteger(payload.chapterNum) || payload.chapterNum < 1 || payload.chapterNum > 200) {
    errors.push('Invalid chapterNum');
  }
  if (typeof payload.bookPage !== 'number' || !Number.isInteger(payload.bookPage) || payload.bookPage < 0 || payload.bookPage > 5000) {
    errors.push('Invalid bookPage');
  }
  if (typeof payload.pdfPage !== 'number' || !Number.isInteger(payload.pdfPage) || payload.pdfPage < 0 || payload.pdfPage > 5000) {
    errors.push('Invalid pdfPage');
  }
  if (typeof payload.confidence !== 'number' || payload.confidence < 0 || payload.confidence > 1) {
    errors.push('Invalid confidence');
  }
  if (!['verified', 'needs_review', 'disputed'].includes(String(payload.verificationStatus))) {
    errors.push('Invalid verificationStatus');
  }
  if (typeof payload.isShortcut !== 'boolean') {
    errors.push('Invalid isShortcut');
  }
  if (typeof payload.version !== 'number' || !Number.isInteger(payload.version) || payload.version < 1) {
    errors.push('Invalid version');
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Pure synchronous computation for Universal Importer commits.
 * Eliminates the React async state-updater closure bug where `toWriteCloud` was empty.
 */
export function computeUniversalImportDiff(
  currentFormulas: FormulaRecord[],
  rows: ExcelPreviewRow[],
  filename: string,
  nowMs = Date.now()
): {
  nextFormulas: FormulaRecord[];
  toWriteCloud: FormulaRecord[];
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
} {
  const byId = new Map(currentFormulas.map((f) => [f.id, f]));
  const toWriteCloud: FormulaRecord[] = [];
  let importedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;

  for (const r of rows) {
    if (r.skipRow || !r.isValid || r.resolutionAction === 'skip') {
      skippedCount++;
      continue;
    }

    if (r.resolutionAction === 'update' && r.duplicateOfId && byId.has(r.duplicateOfId)) {
      const existing = byId.get(r.duplicateOfId)!;
      const updated = sanitizeFormulaRecord({
        ...existing,
        subject: r.subject,
        branch: r.branch || existing.branch,
        unitGroup: r.unitGroup || existing.unitGroup,
        chapterNum: r.chapterNum || existing.chapterNum,
        chapter: r.chapter || existing.chapter,
        topic: r.topic || existing.topic,
        name: r.formulaName || existing.name,
        latex: r.latex || existing.latex,
        conditions: r.conditions || existing.conditions,
        units: r.units || existing.units,
        tags: Array.from(new Set([...(existing.tags || []), ...(r.tags || [])])),
        mnemonic: r.notes || existing.mnemonic,
        version: (existing.version || 1) + 1,
      });
      if (updated) {
        updated.mastery = existing.mastery || createDefaultMasteryRecord(updated.id);
        byId.set(updated.id, updated);
        toWriteCloud.push(updated);
        updatedCount++;
      }
    } else {
      const newId = `imp-${nowMs}-${importedCount}`;
      const created = sanitizeFormulaRecord({
        id: newId,
        subject: r.subject,
        branch: r.branch,
        unitGroup: r.unitGroup,
        chapterNum: r.chapterNum || 38,
        chapter: r.chapter,
        topic: r.topic,
        name: r.formulaName,
        latex: r.latex,
        lhs: r.lhs,
        rhs: r.rhs,
        variables: r.variables,
        conditions: r.conditions,
        units: r.units,
        tags: r.tags,
        mnemonic: r.notes,
        isShortcut: r.isShortcut,
        sourceFile: r.source || filename || 'Imported',
        bookPage: r.bookPage || 1,
        pdfPage: r.bookPage || 1,
        confidence: 1.0,
        verificationStatus: 'verified',
      });
      if (created) {
        byId.set(created.id, created);
        toWriteCloud.push(created);
        importedCount++;
      }
    }
  }

  const nextFormulas = Array.from(byId.values()).sort(
    (a, b) => a.chapterNum - b.chapterNum || a.id.localeCompare(b.id)
  );

  return {
    nextFormulas,
    toWriteCloud,
    importedCount,
    updatedCount,
    skippedCount,
  };
}

/**
 * Pure synchronous computation for applying AI Databasing Assistant suggestions.
 */
export function computeAiSuggestionsDiff(
  currentFormulas: FormulaRecord[],
  accepted: AiDatabaseSuggestion[]
): {
  nextFormulas: FormulaRecord[];
  updatedList: FormulaRecord[];
} {
  const sugMap = new Map(accepted.map((s) => [s.formulaId, s]));
  const updatedList: FormulaRecord[] = [];

  const nextFormulas = currentFormulas.map((f) => {
    const s = sugMap.get(f.id);
    if (!s) return f;
    const updated: FormulaRecord = {
      ...f,
      subject: s.suggestedSubject,
      branch:
        s.suggestedSubject === 'Chemistry'
          ? s.suggestedBranch || f.branch || 'Physical Chemistry'
          : undefined,
      unitGroup: s.suggestedUnitGroup || f.unitGroup,
      chapter: s.suggestedChapter || f.chapter,
      topic: s.suggestedTopic || f.topic,
      tags: s.suggestedTags,
      variables: s.suggestedVariables || f.variables,
      units: s.suggestedUnits || f.units,
      version: (f.version || 1) + 1,
    };
    updatedList.push(updated);
    return updated;
  });

  return { nextFormulas, updatedList };
}

/**
 * Merges authoritative Cloud Firestore formulas with base built-in catalog formulas,
 * preserving per-formula local user mastery and removing deleted cloud IDs.
 */
export function mergeCloudFormulasWithBaseCatalog(
  baseCatalog: FormulaRecord[],
  currentLocalFormulas: FormulaRecord[],
  cloudFormulas: FormulaRecord[],
  removedIds: string[] = []
): FormulaRecord[] {
  const masteryById = new Map<string, FormulaRecord['mastery']>();
  currentLocalFormulas.forEach((f) => {
    if (f.mastery) masteryById.set(f.id, f.mastery);
  });

  const removedSet = new Set(removedIds);
  const map = new Map<string, FormulaRecord>();

  // Start with built-in base catalog (unless explicitly deleted in this live session)
  baseCatalog.forEach((base) => {
    if (removedSet.has(base.id)) return;
    map.set(base.id, {
      ...base,
      mastery: masteryById.get(base.id) || base.mastery || createDefaultMasteryRecord(base.id),
    });
  });

  // Overlay all authoritative Cloud Firestore records
  cloudFormulas.forEach((cf) => {
    if (removedSet.has(cf.id)) return;
    map.set(cf.id, {
      ...cf,
      mastery: masteryById.get(cf.id) || createDefaultMasteryRecord(cf.id),
    });
  });

  return Array.from(map.values()).sort(
    (a, b) => a.chapterNum - b.chapterNum || a.id.localeCompare(b.id)
  );
}

/**
 * Non-regressively merges Firestore per-user FSRS progress onto the active formula list.
 * Preserves whichever record has more attempts (or newer review activity), while merging
 * `mistakeHistory` and `confusedWithIds` so no student progress is ever lost on sign-in or reload.
 */
export function mergeCloudProgressIntoFormulas(
  formulas: FormulaRecord[],
  cloudProgressByFormulaId: Record<string, MasteryRecord>
): FormulaRecord[] {
  if (!cloudProgressByFormulaId || Object.keys(cloudProgressByFormulaId).length === 0) {
    return formulas;
  }

  return formulas.map((f) => {
    const cloud = cloudProgressByFormulaId[f.id];
    if (!cloud) return f;

    const local = f.mastery || createDefaultMasteryRecord(f.id);
    const cloudAttempts = Number(cloud.attempts || 0);
    const localAttempts = Number(local.attempts || 0);
    const cloudLastTs = Number(cloud.lastSuccessfulRecall || 0);
    const localLastTs = Number(local.lastSuccessfulRecall || 0);

    const preferCloud =
      cloudAttempts > localAttempts ||
      (cloudAttempts === localAttempts && cloudLastTs > localLastTs);

    const primary = preferCloud ? cloud : local;
    const secondary = preferCloud ? local : cloud;

    const mergedMistakes = {
      ...createDefaultMasteryRecord(f.id).mistakeHistory,
      ...(secondary.mistakeHistory || {}),
      ...(primary.mistakeHistory || {}),
    };
    const mergedConfused: Record<string, number> = {
      ...(secondary.confusedWithIds || {}),
    };
    for (const [cid, count] of Object.entries(primary.confusedWithIds || {})) {
      mergedConfused[cid] = Math.max(Number(mergedConfused[cid] || 0), Number(count || 0));
    }

    return {
      ...f,
      mastery: {
        ...createDefaultMasteryRecord(f.id),
        ...primary,
        formulaId: f.id,
        mistakeHistory: mergedMistakes,
        confusedWithIds: mergedConfused,
      },
    };
  });
}

/**
 * Splits a v1.2.0 relational dataset into bounded string chunks (<= 320 KB each)
 * so large chapters never hit Firestore's 1 MiB document size limit.
 */
export function chunkRelationalDatasetJson(
  dataset: V120WorkbookDataset,
  maxCharsPerChunk = 300000
): Array<{ chunkIndex: number; payloadPart: string }> {
  const safeMax = Math.max(1024, Math.min(380000, maxCharsPerChunk));
  const serialized = JSON.stringify(stripUndefinedDeep(dataset));
  const chunks: Array<{ chunkIndex: number; payloadPart: string }> = [];
  for (let offset = 0; offset < serialized.length; offset += safeMax) {
    chunks.push({
      chunkIndex: chunks.length,
      payloadPart: serialized.slice(offset, offset + safeMax),
    });
  }
  return chunks;
}

/**
 * Reassembles a v1.2.0 relational dataset from ordered Firestore chunk documents.
 */
export function reassembleRelationalDatasetJson(
  chunks: Array<{ chunkIndex?: number; payloadPart?: string }>
): V120WorkbookDataset | null {
  if (!Array.isArray(chunks) || chunks.length === 0) return null;
  const sorted = [...chunks].sort(
    (a, b) => Number(a.chunkIndex ?? 0) - Number(b.chunkIndex ?? 0)
  );
  const fullJson = sorted.map((c) => String(c.payloadPart || '')).join('');
  if (!fullJson) return null;
  return JSON.parse(fullJson) as V120WorkbookDataset;
}

