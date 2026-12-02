import type {
  AiDatabaseSuggestion,
  DatabaseQualityReport,
  FormulaRecord,
  SubjectId,
  VerificationStatus,
} from '../types/formula';
import { createDefaultMasteryRecord } from './fsrsEngine';
import { validateLatexSyntax } from './mathRenderer';
import { MathValidator } from './mathValidator';

export class FormulingoStorageAdapter {
  namespace: string;
  memoryFallback: Record<string, unknown>;
  dbPromise: Promise<IDBDatabase | null>;

  constructor(namespace = 'formulingo_jee_v1') {
    this.namespace = namespace;
    this.memoryFallback = {};
    this.dbPromise = this.initIndexedDB();
  }

  initIndexedDB(): Promise<IDBDatabase | null> {
    return new Promise((resolve) => {
      try {
        if (typeof indexedDB === 'undefined') return resolve(null);
        const req = indexedDB.open(this.namespace + '_idb', 1);
        req.onupgradeneeded = (e) => {
          const db = (e.target as IDBOpenDBRequest).result;
          if (!db.objectStoreNames.contains('kv')) {
            db.createObjectStore('kv');
          }
        };
        req.onsuccess = (e) => resolve((e.target as IDBOpenDBRequest).result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  loadSync<T>(key: string, defaultVal: T): T {
    const fullKey = this.namespace + ':' + key;
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(fullKey);
        if (raw !== null) return JSON.parse(raw) as T;
      }
    } catch {
      // Ignore storage read errors
    }
    try {
      if (typeof window !== 'undefined' && window.name && window.name.startsWith('{')) {
        const wnStore = JSON.parse(window.name);
        if (Object.prototype.hasOwnProperty.call(wnStore, fullKey)) {
          return wnStore[fullKey] as T;
        }
      }
    } catch {
      // Ignore window.name fallback errors
    }
    if (Object.prototype.hasOwnProperty.call(this.memoryFallback, fullKey)) {
      return this.memoryFallback[fullKey] as T;
    }
    return defaultVal;
  }

  saveSync(key: string, value: unknown): void {
    const fullKey = this.namespace + ':' + key;
    this.memoryFallback[fullKey] = value;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(fullKey, JSON.stringify(value));
      }
    } catch {
      // Ignore quota errors
    }
    try {
      if (typeof window !== 'undefined') {
        const wnStore = window.name && window.name.startsWith('{') ? JSON.parse(window.name) : {};
        wnStore[fullKey] = value;
        window.name = JSON.stringify(wnStore);
      }
    } catch {
      // Ignore window.name write errors
    }
    this.dbPromise.then((db) => {
      if (!db) return;
      try {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(value, fullKey);
      } catch {
        // Ignore IDB write errors
      }
    });
  }

  removeSync(key: string): void {
    const fullKey = this.namespace + ':' + key;
    delete this.memoryFallback[fullKey];
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(fullKey);
    } catch {
      // Ignore
    }
    try {
      if (typeof window !== 'undefined' && window.name && window.name.startsWith('{')) {
        const wnStore = JSON.parse(window.name);
        delete wnStore[fullKey];
        window.name = JSON.stringify(wnStore);
      }
    } catch {
      // Ignore
    }
  }
}

export const storage = new FormulingoStorageAdapter();

export function inferChemistryBranch(rec: Partial<FormulaRecord>): string | undefined {
  if (rec.subject !== 'Chemistry') return undefined;
  if (
    rec.branch === 'Physical Chemistry' ||
    rec.branch === 'Organic Chemistry' ||
    rec.branch === 'Inorganic Chemistry'
  ) {
    return rec.branch;
  }
  if (
    rec.unitGroup === 'Physical Chemistry' ||
    rec.unitGroup === 'Organic Chemistry' ||
    rec.unitGroup === 'Inorganic Chemistry'
  ) {
    return rec.unitGroup;
  }
  const combined = `${rec.chapter || ''} ${rec.topic || ''} ${rec.name || ''}`.toLowerCase();
  if (/organic|isomer|alkane|alkene|alkyne|arene|benzene|carbonyl|aldehyde|ketone|amine|phenol|alcohol|goc|kjeldahl|dumas|biomolecule|polymer/.test(combined)) {
    return 'Organic Chemistry';
  }
  if (/inorganic|bonding|vsepr|hybridization|coordination|cfse|ligand|block|metallurgy|periodic|salt|qualitative/.test(combined)) {
    return 'Inorganic Chemistry';
  }
  return 'Physical Chemistry';
}

export function sanitizeFormulaRecord(rec: Partial<FormulaRecord> | null | undefined, idx = 0): FormulaRecord | null {
  if (!rec || typeof rec !== 'object') return null;
  const latex = String(rec.latex || '').trim();
  const name = String(rec.name || '').trim();
  if (!latex || !name) return null;
  const id = String(rec.id || `formula-migrated-${idx}`).replace(/[^a-zA-Z0-9_\-]/g, '-').slice(0, 128);
  const chained = MathValidator.extractChainedRepresentations(latex);
  const rel = MathValidator.splitPrimaryRelation(latex);

  const rawLhs = String(rec.lhs || '').trim();
  const rawRhs = String(rec.rhs || '').trim();
  const isRawLhsInvalid =
    !rawLhs ||
    rawLhs === latex ||
    (rawRhs && rawLhs === rawRhs) ||
    MathValidator.splitTopLevelEquals(rawLhs).length > 1;
  const isRawRhsInvalid = !rawRhs || (rawRhs === latex && rel.hasRelation);

  const lhs = (isRawLhsInvalid ? (rel.hasRelation ? rel.lhs : '') : rawLhs).slice(0, 1000);
  const rhs = (isRawRhsInvalid ? (rel.hasRelation ? rel.rhs : chained.fullRhs || latex) : rawRhs).slice(0, 1500);
  const relOp = rel.hasRelation ? rel.op : '=';
  const maskedPromptLatex = lhs ? `${lhs} ${relOp} \\square` : '\\square';

  const mergedEquivalentForms = Array.from(
    new Set([
      rhs,
      ...chained.equivalentForms,
      ...(Array.isArray(rec.equivalentForms)
        ? rec.equivalentForms
            .map((e) => String(e).trim())
            .filter((e) => Boolean(e) && (!rel.hasRelation || e !== latex))
        : []),
    ])
  );
  const conditions = String(rec.conditions || 'As stated in handbook').trim().slice(0, 2000);
  const status: VerificationStatus = (
    ['verified', 'needs_review', 'disputed'].includes(String(rec.verificationStatus))
      ? rec.verificationStatus
      : 'needs_review'
  ) as VerificationStatus;

  const subject = String(rec.subject || 'Mathematics').trim().slice(0, 80);
  const branch = inferChemistryBranch({ ...rec, subject });
  const unitGroup = String(rec.unitGroup || (subject === 'Chemistry' ? branch || 'Physical Chemistry' : subject === 'Physics' ? 'Mechanics' : 'Algebra'))
    .trim()
    .slice(0, 80);

  const rawFillBlank = rec.fillBlank;
  const sanitizedFillBlank = (() => {
    if (!rawFillBlank || typeof rawFillBlank !== 'object') {
      return { promptLatex: maskedPromptLatex, answerLatex: rhs, distractors: [], explanation: conditions };
    }
    const pLatex = String(rawFillBlank.promptLatex || '').trim();
    const aLatex = String(rawFillBlank.answerLatex || '').trim();
    const hasBlankMarker = pLatex.includes('\\square') || pLatex.includes('\\underline') || pLatex.includes('___');
    const leaksAnswer = !aLatex || !hasBlankMarker || pLatex.includes(aLatex) || pLatex.includes(latex);
    if (leaksAnswer) {
      return {
        promptLatex: maskedPromptLatex,
        answerLatex: rhs,
        distractors: Array.isArray(rawFillBlank.distractors) ? rawFillBlank.distractors : [],
        explanation: String(rawFillBlank.explanation || conditions),
      };
    }
    return rawFillBlank;
  })();

  const rawTransformation = rec.transformation;
  const sanitizedTransformation = (() => {
    const cleanPrompt =
      rawTransformation?.promptText && !/^Reproduce the RHS for\b/i.test(String(rawTransformation.promptText).trim())
        ? String(rawTransformation.promptText).trim().replace(/^Select the exact formula for\s+/i, '')
        : name;
    const rawTarget = String(rawTransformation?.targetLatex || '').trim();
    const cleanTarget = !rawTarget || (rawTarget === latex && rel.hasRelation) ? rhs : rawTarget;
    return {
      promptText: cleanPrompt,
      targetCondition: String(rawTransformation?.targetCondition || conditions),
      targetLatex: cleanTarget,
      distractors: Array.isArray(rawTransformation?.distractors) ? rawTransformation.distractors : [],
    };
  })();

  return Object.assign(
    {
      subject,
      unitGroup,
      chapterNum: Math.max(1, Math.min(200, Number(rec.chapterNum) || 1)),
      chapter: 'General',
      topic: 'Core Formula',
      family: 'Identity',
      variables: '',
      units: '',
      equivalentForms: mergedEquivalentForms,
      tags: [],
      isShortcut: false,
      sourceFile: 'Handbook',
      bookPage: 1,
      pdfPage: 1,
      confidence: status === 'verified' ? 0.95 : 0.7,
      version: 1,
      updatedBy: 'system',
      fillBlank: sanitizedFillBlank,
      spotError: {
        mutatedLatex: lhs ? `${lhs} ${relOp} -(${rhs})` : `-(${rhs})`,
        errorPartLatex: `-(${rhs})`,
        correctedPartLatex: rhs,
        errorType: 'sign_error',
        explanation: conditions,
      },
      transformation: sanitizedTransformation,
      distractors: [],
    },
    rec,
    {
      id,
      subject,
      ...(branch ? { branch } : {}),
      unitGroup,
      chapterNum: Math.max(1, Math.min(200, Number(rec.chapterNum) || 1)),
      chapter: String(rec.chapter || 'General').trim().slice(0, 160),
      topic: String(rec.topic || 'Core Formula').trim().slice(0, 160),
      name: name.slice(0, 240),
      latex: latex.slice(0, 2000),
      lhs,
      rhs,
      fillBlank: sanitizedFillBlank,
      transformation: sanitizedTransformation,
      equivalentForms: mergedEquivalentForms,
      conditions,
      verificationStatus: status,
      sourceFile: String(rec.sourceFile || 'Handbook').trim().slice(0, 240),
      tags: Array.isArray(rec.tags) ? rec.tags.map((t) => String(t).trim().slice(0, 64)).filter(Boolean).slice(0, 15) : [],
      version: Math.max(1, Number(rec.version) || 1),
      mastery: Object.assign(createDefaultMasteryRecord(id), rec.mastery || {}),
    }
  );
}

export function computeDatabaseQualityReport(formulas: FormulaRecord[]): DatabaseQualityReport {
  const bySubject: Record<string, number> = { Mathematics: 0, Physics: 0, Chemistry: 0 };
  const byChemistryBranch: Record<string, number> = {
    'Physical Chemistry': 0,
    'Organic Chemistry': 0,
    'Inorganic Chemistry': 0,
  };
  let missingVariablesCount = 0;
  let missingUnitsCount = 0;
  let missingTagsCount = 0;
  let syntaxWarningCount = 0;
  let flaggedRecordsCount = 0;
  let disputedRecordsCount = 0;
  const inconsistentBranchRecords: Array<{ id: string; name: string; subject: string; branch?: string }> = [];

  const byNormLatex = new Map<string, FormulaRecord[]>();

  for (const f of formulas) {
    bySubject[f.subject] = (bySubject[f.subject] || 0) + 1;
    if (f.subject === 'Chemistry') {
      const b = f.branch || f.unitGroup;
      if (b === 'Physical Chemistry' || b === 'Organic Chemistry' || b === 'Inorganic Chemistry') {
        byChemistryBranch[b] = (byChemistryBranch[b] || 0) + 1;
      } else {
        inconsistentBranchRecords.push({ id: f.id, name: f.name, subject: f.subject, branch: f.branch });
      }
    } else if (f.branch) {
      inconsistentBranchRecords.push({ id: f.id, name: f.name, subject: f.subject, branch: f.branch });
    }

    if (!f.variables || !f.variables.trim()) missingVariablesCount++;
    if ((f.subject === 'Physics' || f.subject === 'Chemistry') && (!f.units || !f.units.trim())) {
      missingUnitsCount++;
    }
    if (!Array.isArray(f.tags) || f.tags.length === 0) missingTagsCount++;
    if (!validateLatexSyntax(f.latex).valid) syntaxWarningCount++;
    if (f.verificationStatus === 'needs_review') flaggedRecordsCount++;
    if (f.verificationStatus === 'disputed') disputedRecordsCount++;

    const norm = MathValidator.normalizeString(f.latex);
    if (norm) {
      const list = byNormLatex.get(norm) || [];
      list.push(f);
      byNormLatex.set(norm, list);
    }
  }

  const exactDuplicateGroups: Array<{ ids: string[]; names: string[]; latex: string }> = [];
  byNormLatex.forEach((group) => {
    if (group.length > 1) {
      exactDuplicateGroups.push({
        ids: group.map((g) => g.id),
        names: group.map((g) => g.name),
        latex: group[0].latex,
      });
    }
  });

  const likelyDuplicatePairs: Array<{ idA: string; nameA: string; idB: string; nameB: string; reason: string }> = [];
  for (let i = 0; i < formulas.length; i++) {
    for (let j = i + 1; j < formulas.length; j++) {
      const a = formulas[i];
      const b = formulas[j];
      if (a.subject !== b.subject) continue;
      const normA = MathValidator.normalizeString(a.latex);
      const normB = MathValidator.normalizeString(b.latex);
      if (normA === normB) continue; // Already in exactDuplicateGroups
      if (MathValidator.isEquivalent(a.latex, b.latex, a)) {
        likelyDuplicatePairs.push({
          idA: a.id,
          nameA: a.name,
          idB: b.id,
          nameB: b.name,
          reason: 'Algebraically / numerically equivalent expression',
        });
      }
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    totalFormulas: formulas.length,
    bySubject,
    byChemistryBranch,
    missingVariablesCount,
    missingUnitsCount,
    missingTagsCount,
    syntaxWarningCount,
    exactDuplicateGroups,
    likelyDuplicatePairs,
    inconsistentBranchRecords,
    flaggedRecordsCount,
    disputedRecordsCount,
  };
}

export function deterministicDatabasingAnalysis(rec: FormulaRecord): AiDatabaseSuggestion {
  const text = `${rec.name} ${rec.chapter} ${rec.topic} ${rec.latex} ${rec.conditions}`.toLowerCase();
  let suggestedSubject: SubjectId = (rec.subject as SubjectId) || 'Mathematics';
  let suggestedBranch: string | undefined = rec.branch;
  let suggestedUnitGroup = rec.unitGroup || 'Algebra';

  if (
    /nernst|molarity|molality|arrhenius|colligative|enthalpy|gibbs|vsepr|cfse|kjeldahl|unsaturation|dbe|hybridization|electrochem/.test(
      text
    )
  ) {
    suggestedSubject = 'Chemistry';
    suggestedBranch = inferChemistryBranch({ ...rec, subject: 'Chemistry' });
    suggestedUnitGroup = suggestedBranch || 'Physical Chemistry';
  } else if (
    /projectile|incline|moment of inertia|gyration|capacitance|bohr|wavelength|velocity|acceleration|thermodynamics|rms speed/.test(
      text
    ) &&
    rec.subject !== 'Chemistry'
  ) {
    suggestedSubject = 'Physics';
    suggestedBranch = undefined;
    if (/projectile|incline|inertia|gyration/.test(text)) suggestedUnitGroup = 'Mechanics';
    else if (/rms|gas|adiabatic/.test(text)) suggestedUnitGroup = 'Thermodynamics & KTG';
    else if (/capacit|electric|magnetic/.test(text)) suggestedUnitGroup = 'Electrodynamics';
    else if (/bohr|photon|broglie/.test(text)) suggestedUnitGroup = 'Modern Physics';
  }

  const flags: string[] = [];
  const syn = validateLatexSyntax(rec.latex);
  if (!syn.valid && syn.error) flags.push(`LaTeX Warning: ${syn.error}`);
  if (!rec.variables || !rec.variables.trim()) flags.push('Missing variable definitions');
  if ((suggestedSubject === 'Physics' || suggestedSubject === 'Chemistry') && (!rec.units || !rec.units.trim())) {
    flags.push('Missing applicable units for Physics/Chemistry formula');
  }
  if (suggestedSubject === 'Chemistry' && !rec.branch) {
    flags.push(`Missing Chemistry branch (recommended: ${suggestedBranch})`);
  }

  const baseTags = new Set<string>(rec.tags || []);
  baseTags.add(suggestedSubject);
  if (suggestedBranch) baseTags.add(suggestedBranch);
  if (rec.isShortcut) baseTags.add('Shortcut');
  baseTags.add(rec.chapter);

  return {
    formulaId: rec.id,
    formulaName: rec.name,
    currentSubject: rec.subject,
    suggestedSubject,
    suggestedBranch,
    suggestedUnitGroup,
    suggestedChapter: rec.chapter,
    suggestedTopic: rec.topic,
    suggestedTags: Array.from(baseTags).slice(0, 8),
    suggestedLatex: rec.latex,
    suggestedConditions: rec.conditions,
    suggestedVariables: rec.variables || 'Standard chapter variables apply',
    suggestedUnits:
      rec.units || (suggestedSubject === 'Mathematics' ? 'Dimensionless / Algebraic' : 'SI Units'),
    flags,
    explanation:
      flags.length > 0
        ? `Deterministic check flagged ${flags.length} item(s): ${flags.join('; ')}.`
        : 'Metadata and mathematical notation pass deterministic validation.',
    confidence: 0.92,
    sourceType: 'deterministic_rule',
  };
}

export interface MathTopicIsland {
  topicKey: string;
  topicIndex: number;
  topic: string;
  chapter: string;
  chapterKey: string;
  minPage: number;
  maxPage: number;
  formulas: FormulaRecord[];
}

export interface MathChapterNode {
  chapterKey: string;
  displayOrder: number;
  chapterNum: number;
  chapter: string;
  unitGroup: string;
  minPage: number;
  maxPage: number;
  formulas: FormulaRecord[];
  topics: MathTopicIsland[];
}

/**
 * Dynamically constructs the Level 2 (Chapters) -> Level 3 (Topic Islands) hierarchy
 * for Mathematics directly from the formula records in the database.
 */
export function buildMathematicsHierarchy(formulas: FormulaRecord[]): MathChapterNode[] {
  const mathFormulas = formulas.filter((f) => (f.subject || 'Mathematics') === 'Mathematics');
  const chapterMap = new Map<
    string,
    {
      chapterKey: string;
      firstSeenIdx: number;
      chapterNum: number;
      chapter: string;
      unitGroup: string;
      minPage: number;
      maxPage: number;
      formulas: FormulaRecord[];
      topicMap: Map<string, { topic: string; firstSeenIdx: number; minPage: number; maxPage: number; formulas: FormulaRecord[] }>;
    }
  >();

  mathFormulas.forEach((f, idx) => {
    const chapName = String(f.chapter || 'General').trim();
    const chapKey = `Mathematics::${chapName}`;
    if (!chapterMap.has(chapKey)) {
      chapterMap.set(chapKey, {
        chapterKey: chapKey,
        firstSeenIdx: idx,
        chapterNum: Number(f.chapterNum) || 1,
        chapter: chapName,
        unitGroup: String(f.unitGroup || 'Algebra').trim(),
        minPage: Number(f.bookPage) || 1,
        maxPage: Number(f.bookPage) || 1,
        formulas: [],
        topicMap: new Map(),
      });
    }
    const ch = chapterMap.get(chapKey)!;
    const page = Number(f.bookPage) || 1;
    ch.minPage = Math.min(ch.minPage, page);
    ch.maxPage = Math.max(ch.maxPage, page);
    ch.formulas.push(f);

    const topName = String(f.topic || 'Core Formula').trim();
    if (!ch.topicMap.has(topName)) {
      ch.topicMap.set(topName, {
        topic: topName,
        firstSeenIdx: idx,
        minPage: page,
        maxPage: page,
        formulas: [],
      });
    }
    const tp = ch.topicMap.get(topName)!;
    tp.minPage = Math.min(tp.minPage, page);
    tp.maxPage = Math.max(tp.maxPage, page);
    tp.formulas.push(f);
  });

  const sortedChapters = Array.from(chapterMap.values()).sort((a, b) => {
    if (a.chapterNum !== b.chapterNum) return a.chapterNum - b.chapterNum;
    if (a.minPage !== b.minPage) return a.minPage - b.minPage;
    return a.firstSeenIdx - b.firstSeenIdx;
  });

  return sortedChapters.map((ch, cIdx) => {
    const sortedTopics = Array.from(ch.topicMap.values()).sort((a, b) => {
      if (a.minPage !== b.minPage) return a.minPage - b.minPage;
      return a.firstSeenIdx - b.firstSeenIdx;
    });

    const topics: MathTopicIsland[] = sortedTopics.map((tp, tIdx) => ({
      topicKey: `${ch.chapterKey}::${tp.topic}`,
      topicIndex: tIdx + 1,
      topic: tp.topic,
      chapter: ch.chapter,
      chapterKey: ch.chapterKey,
      minPage: tp.minPage,
      maxPage: tp.maxPage,
      formulas: tp.formulas,
    }));

    return {
      chapterKey: ch.chapterKey,
      displayOrder: cIdx + 1,
      chapterNum: ch.chapterNum,
      chapter: ch.chapter,
      unitGroup: ch.unitGroup,
      minPage: ch.minPage,
      maxPage: ch.maxPage,
      formulas: ch.formulas,
      topics,
    };
  });
}

/**
 * Strictly filters formulas belonging to one exact Mathematics (chapter, topic) island.
 * Never mixes formulas from neighbouring chapters or other topics.
 */
export function filterFormulasForMathematicsTopic(
  formulas: FormulaRecord[],
  chapterName: string,
  topicName: string
): FormulaRecord[] {
  const targetChapter = String(chapterName || '').trim();
  const targetTopic = String(topicName || '').trim();
  if (!targetChapter || !targetTopic) return [];
  return formulas.filter(
    (f) =>
      (f.subject || 'Mathematics') === 'Mathematics' &&
      String(f.chapter || '').trim() === targetChapter &&
      String(f.topic || '').trim() === targetTopic
  );
}

/**
 * Strictly filters formulas belonging to one exact chapter within a subject.
 */
export function filterFormulasForChapter(
  formulas: FormulaRecord[],
  subject: SubjectId,
  chapterName: string
): FormulaRecord[] {
  const targetChapter = String(chapterName || '').trim();
  if (!targetChapter) return [];
  return formulas.filter(
    (f) =>
      (f.subject || 'Mathematics') === subject &&
      String(f.chapter || '').trim() === targetChapter
  );
}

