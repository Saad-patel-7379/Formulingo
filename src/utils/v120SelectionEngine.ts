/**
 * Unified Formula Selection, Relational Dependency Resolution, and Shared Import Orchestration
 *
 * Ensures that BOTH local file imports and Google Drive / Google Sheets imports pass
 * through the exact same:
 * 1. Formula list extraction & metadata enrichment
 * 2. Selection-driven relational dependency resolution & orphan prevention
 * 3. Full v1.2.0 relational re-validation on the selected subset
 * 4. Shared commit plan & Firestore import execution (`importNormalizedWorkbook`)
 */

import type { FormulaRecord } from '../types/formula';
import {
  ImportPipelineError,
  detectNormalizedWorkbookFormat,
  type NormalizedWorkbook,
} from './normalizedWorkbook';
import type {
  RelationalChapterPackage,
  V120ConceptRelationshipRow,
  V120DistractorRuleRow,
  V120FormulaComponentRow,
  V120FormulaConstraintRow,
  V120FormulaRelationshipRow,
  V120FormulaRow,
  V120ParsedWorkbook,
  V120ValidationIssue,
  V120VariableRow,
  V120WorkbookDataset,
} from './v120Schema';
import {
  type V120CommitPlan,
  type V120FormulaDiffStatus,
  type V120ImportDiffSummary,
  computeV120CommitPlan,
  diffAndProjectV120Workbook,
  parseAndValidateNormalizedV120Workbook,
  validateV120Dataset,
} from './v120WorkbookImporter';

export interface V120SelectableFormulaChildPreview {
  components: V120FormulaComponentRow[];
  constraints: V120FormulaConstraintRow[];
  variables: V120VariableRow[];
  distractorRules: V120DistractorRuleRow[];
}

export interface V120SelectableFormulaItem {
  formulaId: string;
  formulaName: string;
  canonicalLatex: string;
  displayLatex: string;
  conditionsSummary: string;
  topicId: string;
  topicName: string;
  conceptId: string;
  conceptName: string;
  familyId: string;
  familyName: string;
  difficulty: string;
  recallComplexity: string;
  jeeRelevance: string;
  formulaType: string;
  sourceHandbook: string;
  sourcePageStart: number | null;
  sourcePageEnd: number | null;
  verificationStatus: string;
  isActive: boolean;
  isSupplementary: boolean;
  isValidForSelection: boolean;
  diffStatus: V120FormulaDiffStatus;
  previousRecord?: FormulaRecord;
  existingRecordId?: string;
  conflictReason?: string;
  rowIssues: V120ValidationIssue[];
  rowWarnings: V120ValidationIssue[];
  componentCount: number;
  constraintCount: number;
  variableCount: number;
  keywordCount: number;
  distractorRuleCount: number;
  childPreview: V120SelectableFormulaChildPreview;
}

export interface V120SelectablePreviewModel {
  items: V120SelectableFormulaItem[];
  defaultSelectedIds: string[];
  topics: Array<{ topicId: string; topicName: string; count: number }>;
  totalFormulas: number;
  validFormulaCount: number;
  supplementaryCount: number;
  blockedFormulaCount: number;
}

export interface V120MandatoryDependency {
  formulaId: string;
  formulaName: string;
  requiredByFormulaIds: string[];
  requiredByNames: string[];
  reason: string;
}

export interface V120SelectionResolution {
  userSelectedFormulaIds: string[];
  mandatoryDependencies: V120MandatoryDependency[];
  effectiveFormulaIds: string[];
  excludedFormulaRelationships: V120FormulaRelationshipRow[];
  excludedConceptRelationships: V120ConceptRelationshipRow[];
  subsetParsed: V120ParsedWorkbook;
  subsetDiff: V120ImportDiffSummary;
  isFullChapterSync: boolean;
  removedFormulaIds: string[];
  hasZeroSelection: boolean;
}

export interface UnifiedImportResult {
  source: NormalizedWorkbook['source'];
  chapterId: string;
  chapterName: string;
  subject: string;
  schemaVersion: string;
  contentVersion: string;
  selectedFormulaIds: string[];
  effectiveFormulaIds: string[];
  mandatoryDependencies: V120MandatoryDependency[];
  excludedFormulaRelationshipCount: number;
  excludedConceptRelationshipCount: number;
  addedCount: number;
  updatedCount: number;
  unchangedCount: number;
  conflictCount: number;
  deactivatedCount: number;
  removedFormulaIds: string[];
  commitPlan: V120CommitPlan;
  subsetParsed: V120ParsedWorkbook;
}

export function isFormulaSupplementary(frm: V120FormulaRow): boolean {
  if (frm.source_page_start === 6969 || frm.source_page_end === 6969) {
    return true;
  }
  const rel = (frm.jee_relevance || '').toLowerCase();
  const type = (frm.formula_type || '').toLowerCase();
  const status = (frm.verification_status || '').toLowerCase();
  const app = (frm.applicability || '').toLowerCase();
  return (
    rel.includes('supplementary') ||
    rel.includes('optional') ||
    rel.includes('enrichment') ||
    rel.includes('advanced_extra') ||
    type.includes('supplementary') ||
    status.includes('supplementary') ||
    app.includes('supplementary')
  );
}

/**
 * Builds the enriched formula list displayed in the shared Formula Selection & Preview screen.
 */
export function buildSelectableFormulaList(
  parsed: V120ParsedWorkbook,
  diff: V120ImportDiffSummary
): V120SelectablePreviewModel {
  const { dataset, validation } = parsed;
  const manifest = dataset.Manifest[0];
  const sourceHandbook = manifest?.source_handbook || parsed.filename;

  const topicMap = new Map(dataset.Topics.map((t) => [t.topic_id, t]));
  const conceptMap = new Map(dataset.Concepts.map((c) => [c.concept_id, c]));
  const familyMap = new Map(dataset.FormulaFamilies.map((f) => [f.formula_family_id, f]));
  const diffByFormulaId = new Map(diff.items.map((item) => [item.formulaId, item]));

  // Pre-group child tables & row-to-formula mappings in a single O(N) pass
  const compsByFormula = new Map<string, V120FormulaComponentRow[]>();
  const compRowToFormulaId = new Map<number, string>();
  for (const c of dataset.FormulaComponents) {
    const arr = compsByFormula.get(c.formula_id) || [];
    arr.push(c);
    compsByFormula.set(c.formula_id, arr);
    if (typeof c.__rowNum === 'number') compRowToFormulaId.set(c.__rowNum, c.formula_id);
  }

  const constsByFormula = new Map<string, V120FormulaConstraintRow[]>();
  const constRowToFormulaId = new Map<number, string>();
  for (const c of dataset.FormulaConstraints) {
    const arr = constsByFormula.get(c.formula_id) || [];
    arr.push(c);
    constsByFormula.set(c.formula_id, arr);
    if (typeof c.__rowNum === 'number') constRowToFormulaId.set(c.__rowNum, c.formula_id);
  }

  const varsByFormula = new Map<string, V120VariableRow[]>();
  const varRowToFormulaId = new Map<number, string>();
  for (const v of dataset.Variables) {
    const arr = varsByFormula.get(v.formula_id) || [];
    arr.push(v);
    varsByFormula.set(v.formula_id, arr);
    if (typeof v.__rowNum === 'number') varRowToFormulaId.set(v.__rowNum, v.formula_id);
  }

  const kwCounts = new Map<string, number>();
  const kwRowToFormulaId = new Map<number, string>();
  for (const k of dataset.FormulaKeywords) {
    kwCounts.set(k.formula_id, (kwCounts.get(k.formula_id) || 0) + 1);
    if (typeof k.__rowNum === 'number') kwRowToFormulaId.set(k.__rowNum, k.formula_id);
  }

  const drsByFormula = new Map<string, V120DistractorRuleRow[]>();
  const drRowToFormulaId = new Map<number, string>();
  for (const dr of dataset.DistractorRules) {
    if (dr.target_formula_id) {
      const arr = drsByFormula.get(dr.target_formula_id) || [];
      arr.push(dr);
      drsByFormula.set(dr.target_formula_id, arr);
      if (typeof dr.__rowNum === 'number') drRowToFormulaId.set(dr.__rowNum, dr.target_formula_id);
    }
  }

  const formulaRowToId = new Map<number, string>();
  for (const frm of dataset.Formulas) {
    if (frm.formula_id && typeof frm.__rowNum === 'number') {
      formulaRowToId.set(frm.__rowNum, frm.formula_id);
    }
  }

  const resolveIssueFormulaId = (issue: V120ValidationIssue): string | null => {
    if (typeof issue.row !== 'number') return null;
    switch (issue.sheet) {
      case 'Formulas':
        return formulaRowToId.get(issue.row) || null;
      case 'FormulaComponents':
        return compRowToFormulaId.get(issue.row) || null;
      case 'FormulaConstraints':
        return constRowToFormulaId.get(issue.row) || null;
      case 'Variables':
        return varRowToFormulaId.get(issue.row) || null;
      case 'FormulaKeywords':
        return kwRowToFormulaId.get(issue.row) || null;
      case 'DistractorRules':
        return drRowToFormulaId.get(issue.row) || null;
      default:
        return null;
    }
  };

  const errorsByFormulaId = new Map<string, V120ValidationIssue[]>();
  for (const err of validation.blockingErrors) {
    const fid = resolveIssueFormulaId(err);
    if (fid) {
      const list = errorsByFormulaId.get(fid) || [];
      list.push(err);
      errorsByFormulaId.set(fid, list);
    }
  }

  const warningsByFormulaId = new Map<string, V120ValidationIssue[]>();
  for (const warn of validation.warnings) {
    const fid = resolveIssueFormulaId(warn);
    if (fid) {
      const list = warningsByFormulaId.get(fid) || [];
      list.push(warn);
      warningsByFormulaId.set(fid, list);
    }
  }

  const topicCountMap = new Map<string, { topicName: string; count: number }>();
  const items: V120SelectableFormulaItem[] = [];
  const defaultSelectedIds: string[] = [];
  let supplementaryCount = 0;
  let blockedFormulaCount = 0;

  for (const frm of dataset.Formulas) {
    if (!frm.formula_id) continue;
    const topic = topicMap.get(frm.topic_id);
    const concept = conceptMap.get(frm.concept_id);
    const family = frm.formula_family_id ? familyMap.get(frm.formula_family_id) : undefined;
    const diffItem = diffByFormulaId.get(frm.formula_id);
    const rowIssues = errorsByFormulaId.get(frm.formula_id) || [];
    const rowWarnings = warningsByFormulaId.get(frm.formula_id) || [];
    const components = compsByFormula.get(frm.formula_id) || [];
    const constraints = constsByFormula.get(frm.formula_id) || [];
    const variables = varsByFormula.get(frm.formula_id) || [];
    const distractorRules = drsByFormula.get(frm.formula_id) || [];

    const isSupp = isFormulaSupplementary(frm);
    if (isSupp) supplementaryCount++;

    const isValidForSelection =
      rowIssues.length === 0 &&
      Boolean(frm.formula_name) &&
      Boolean(frm.display_latex || frm.canonical_latex);
    if (!isValidForSelection || frm.verification_status === 'sample_only') {
      blockedFormulaCount++;
    }

    const topicName = topic?.topic_name || frm.topic_id || 'General';
    const existingTopicStat = topicCountMap.get(frm.topic_id || topicName);
    if (existingTopicStat) {
      existingTopicStat.count++;
    } else {
      topicCountMap.set(frm.topic_id || topicName, { topicName, count: 1 });
    }

    if (isValidForSelection) {
      defaultSelectedIds.push(frm.formula_id);
    }

    const activeConstraints = constraints.filter((c) => c.is_active === 'TRUE');
    const conditionsSummary =
      frm.conditions_summary ||
      activeConstraints.map((c) => c.expression_latex).filter(Boolean).join(', ') ||
      'Always valid';

    items.push({
      formulaId: frm.formula_id,
      formulaName: frm.formula_name || frm.formula_id,
      canonicalLatex: frm.canonical_latex,
      displayLatex: frm.display_latex || frm.canonical_latex,
      conditionsSummary,
      topicId: frm.topic_id,
      topicName,
      conceptId: frm.concept_id,
      conceptName: concept?.concept_name || frm.concept_id || 'General',
      familyId: frm.formula_family_id || '',
      familyName: family?.family_name || '',
      difficulty: frm.difficulty || '',
      recallComplexity: frm.recall_complexity || '',
      jeeRelevance: frm.jee_relevance || '',
      formulaType: frm.formula_type || '',
      sourceHandbook,
      sourcePageStart: frm.source_page_start,
      sourcePageEnd: frm.source_page_end,
      verificationStatus: frm.verification_status || '',
      isActive: frm.is_active !== 'FALSE',
      isSupplementary: isSupp,
      isValidForSelection,
      diffStatus: diffItem?.status || 'new',
      previousRecord: diffItem?.previousRecord,
      existingRecordId: diffItem?.existingRecordId,
      conflictReason: diffItem?.conflictReason,
      rowIssues,
      rowWarnings,
      componentCount: components.length,
      constraintCount: constraints.length,
      variableCount: variables.length,
      keywordCount: kwCounts.get(frm.formula_id) || 0,
      distractorRuleCount: distractorRules.length,
      childPreview: {
        components,
        constraints,
        variables,
        distractorRules,
      },
    });
  }

  const topics = Array.from(topicCountMap.entries()).map(([topicId, info]) => ({
    topicId,
    topicName: info.topicName,
    count: info.count,
  }));

  return {
    items,
    defaultSelectedIds,
    topics,
    totalFormulas: items.length,
    validFormulaCount: defaultSelectedIds.length,
    supplementaryCount,
    blockedFormulaCount,
  };
}

/**
 * Filters a formula list by search query (name, ID, topic, concept, family, or LaTeX notation)
 * and optional topic ID. Pure helper so selection state never resets on filter/search.
 */
export function filterSelectableFormulas(
  items: V120SelectableFormulaItem[],
  query: string,
  topicIdFilter = 'ALL'
): V120SelectableFormulaItem[] {
  const q = query.trim().toLowerCase();
  return items.filter((item) => {
    if (topicIdFilter !== 'ALL' && item.topicId !== topicIdFilter) return false;
    if (!q) return true;
    return (
      item.formulaName.toLowerCase().includes(q) ||
      item.formulaId.toLowerCase().includes(q) ||
      item.topicName.toLowerCase().includes(q) ||
      item.conceptName.toLowerCase().includes(q) ||
      item.familyName.toLowerCase().includes(q) ||
      item.displayLatex.toLowerCase().includes(q) ||
      item.canonicalLatex.toLowerCase().includes(q) ||
      item.difficulty.toLowerCase().includes(q) ||
      item.jeeRelevance.toLowerCase().includes(q)
    );
  });
}

/**
 * Resolves relational dependencies for the user's selected formula IDs, filters all 14
 * v1.2.0 tables cleanly without leaving orphaned records or broken foreign keys, and
 * re-runs the full relational v1.2.0 validator on the resulting subset package.
 */
export function resolveV120SelectionDependencies(
  parsed: V120ParsedWorkbook,
  userSelectedFormulaIds: string[],
  existingFormulas: FormulaRecord[] = [],
  existingPackages: RelationalChapterPackage[] = []
): V120SelectionResolution {
  const { dataset, structure, filename } = parsed;
  const formulaById = new Map(dataset.Formulas.map((f) => [f.formula_id, f]));
  const familyById = new Map(dataset.FormulaFamilies.map((fam) => [fam.formula_family_id, fam]));

  // Keep only IDs that genuinely exist in this workbook
  const validUserSelected = Array.from(
    new Set(userSelectedFormulaIds.filter((id) => formulaById.has(id)))
  );
  const userSelectedSet = new Set(validUserSelected);

  // 1. Identify mandatory formula dependencies:
  //    In v1.2.0 schema, `FormulaFamilies.canonical_parent_formula_id` is a foreign key
  //    pointing to `Formulas.formula_id`. If a selected formula references a family whose
  //    canonical_parent_formula_id is another formula in this workbook, including that
  //    family requires including its canonical parent formula so zero broken FKs occur.
  const effectiveSet = new Set<string>(validUserSelected);
  const mandatoryReasonMap = new Map<
    string,
    { requiredByIds: Set<string>; requiredByNames: Set<string>; familyNames: Set<string> }
  >();

  let addedInPass = true;
  let guard = 0;
  while (addedInPass && guard < 15) {
    addedInPass = false;
    guard++;
    for (const fid of Array.from(effectiveSet)) {
      const frm = formulaById.get(fid);
      if (!frm?.formula_family_id) continue;
      const fam = familyById.get(frm.formula_family_id);
      const parentFid = fam?.canonical_parent_formula_id;
      if (parentFid && formulaById.has(parentFid) && parentFid !== fid) {
        if (!userSelectedSet.has(parentFid)) {
          const entry = mandatoryReasonMap.get(parentFid) || {
            requiredByIds: new Set<string>(),
            requiredByNames: new Set<string>(),
            familyNames: new Set<string>(),
          };
          entry.requiredByIds.add(fid);
          entry.requiredByNames.add(frm.formula_name || fid);
          entry.familyNames.add(fam.family_name || fam.formula_family_id);
          mandatoryReasonMap.set(parentFid, entry);
        }
        if (!effectiveSet.has(parentFid)) {
          effectiveSet.add(parentFid);
          addedInPass = true;
        }
      }
    }
  }

  const mandatoryDependencies: V120MandatoryDependency[] = Array.from(
    mandatoryReasonMap.entries()
  )
    .filter(([fid]) => !userSelectedSet.has(fid))
    .map(([fid, info]) => {
      const parentFrm = formulaById.get(fid);
      const families = Array.from(info.familyNames).join(', ');
      const dependents = Array.from(info.requiredByNames).slice(0, 3).join(', ');
      return {
        formulaId: fid,
        formulaName: parentFrm?.formula_name || fid,
        requiredByFormulaIds: Array.from(info.requiredByIds),
        requiredByNames: Array.from(info.requiredByNames),
        reason: `Canonical parent formula for family "${families}" (required by ${dependents})`,
      };
    });

  // Preserve original workbook order
  const effectiveFormulaIds = dataset.Formulas.filter((f) =>
    effectiveSet.has(f.formula_id)
  ).map((f) => f.formula_id);

  // 2. Filter child & parent tables strictly based on effectiveFormulaIds
  const selectedFormulas = dataset.Formulas.filter((f) => effectiveSet.has(f.formula_id));

  const includedFamilyIds = new Set<string>(
    selectedFormulas.map((f) => f.formula_family_id).filter(Boolean)
  );
  const selectedFamilies = dataset.FormulaFamilies.filter((fam) =>
    includedFamilyIds.has(fam.formula_family_id)
  );

  const includedConceptIds = new Set<string>();
  for (const f of selectedFormulas) {
    if (f.concept_id) includedConceptIds.add(f.concept_id);
  }
  for (const fam of selectedFamilies) {
    if (fam.concept_id) includedConceptIds.add(fam.concept_id);
  }
  const selectedConcepts = dataset.Concepts.filter((c) =>
    includedConceptIds.has(c.concept_id)
  );

  const includedTopicIds = new Set<string>();
  for (const f of selectedFormulas) {
    if (f.topic_id) includedTopicIds.add(f.topic_id);
  }
  for (const fam of selectedFamilies) {
    if (fam.topic_id) includedTopicIds.add(fam.topic_id);
  }
  for (const c of selectedConcepts) {
    if (c.topic_id) includedTopicIds.add(c.topic_id);
  }
  const selectedTopics = dataset.Topics.filter((t) => includedTopicIds.has(t.topic_id));

  const selectedComponents = dataset.FormulaComponents.filter((c) =>
    effectiveSet.has(c.formula_id)
  );
  const includedComponentIds = new Set(selectedComponents.map((c) => c.component_id));

  const selectedConstraints = dataset.FormulaConstraints.filter((c) =>
    effectiveSet.has(c.formula_id)
  );
  const selectedVariables = dataset.Variables.filter((v) =>
    effectiveSet.has(v.formula_id)
  );
  const selectedKeywords = dataset.FormulaKeywords.filter((k) =>
    effectiveSet.has(k.formula_id)
  );

  const selectedDistractorRules = dataset.DistractorRules.filter((dr) => {
    const formulaMatches = dr.target_formula_id
      ? effectiveSet.has(dr.target_formula_id)
      : false;
    const familyOnlyMatches =
      !dr.target_formula_id &&
      Boolean(dr.target_formula_family_id) &&
      includedFamilyIds.has(dr.target_formula_family_id);
    if (!formulaMatches && !familyOnlyMatches) return false;
    if (dr.target_component_id && !includedComponentIds.has(dr.target_component_id)) {
      return false;
    }
    return true;
  });

  // Optional FormulaRelationships: keep ONLY if both endpoints are included
  const selectedFormulaRelationships: V120FormulaRelationshipRow[] = [];
  const excludedFormulaRelationships: V120FormulaRelationshipRow[] = [];
  for (const rel of dataset.FormulaRelationships) {
    if (effectiveSet.has(rel.source_formula_id) && effectiveSet.has(rel.target_formula_id)) {
      selectedFormulaRelationships.push(rel);
    } else {
      excludedFormulaRelationships.push(rel);
    }
  }

  // ConceptRelationships: keep ONLY if source is included AND target is included (local) or registered (cross-chapter)
  const selectedConceptRelationships: V120ConceptRelationshipRow[] = [];
  const excludedConceptRelationships: V120ConceptRelationshipRow[] = [];
  const requiredCrossChapterConceptIds = new Set<string>();

  for (const crel of dataset.ConceptRelationships) {
    const sourceIncluded = includedConceptIds.has(crel.source_concept_id);
    if (!sourceIncluded) {
      excludedConceptRelationships.push(crel);
      continue;
    }
    if (crel.is_cross_chapter === 'TRUE') {
      selectedConceptRelationships.push(crel);
      if (crel.target_concept_id) {
        requiredCrossChapterConceptIds.add(crel.target_concept_id);
      }
    } else if (includedConceptIds.has(crel.target_concept_id)) {
      selectedConceptRelationships.push(crel);
    } else {
      excludedConceptRelationships.push(crel);
    }
  }

  // ChapterRegistry: keep entries for included local concepts + referenced cross-chapter concepts
  const selectedChapterRegistry = dataset.ChapterRegistry.filter(
    (reg) =>
      includedConceptIds.has(reg.concept_id) ||
      requiredCrossChapterConceptIds.has(reg.concept_id)
  );

  const subsetDataset: V120WorkbookDataset = {
    Manifest: [...dataset.Manifest],
    ChapterRegistry: selectedChapterRegistry,
    Topics: selectedTopics,
    Concepts: selectedConcepts,
    FormulaFamilies: selectedFamilies,
    Formulas: selectedFormulas,
    FormulaComponents: selectedComponents,
    FormulaConstraints: selectedConstraints,
    Variables: selectedVariables,
    FormulaRelationships: selectedFormulaRelationships,
    ConceptRelationships: selectedConceptRelationships,
    FormulaKeywords: selectedKeywords,
    DistractorRules: selectedDistractorRules,
    ControlledValues: dataset.ControlledValues,
  };

  // Preserve workbook-level structural blocking errors (missing worksheets, bad headers, merges)
  const structuralErrorCodes = new Set([
    'MISSING_WORKSHEET',
    'MERGED_CELLS_IN_DATASET',
    'INVALID_HEADERS',
    'MISSING_EXCEL_TABLE',
    'MISPLACED_EXCEL_TABLE',
    'EXCEL_TABLE_HEADER_MISMATCH',
    'EMPTY_CONTROLLED_VOCABULARY',
  ]);
  const preservedStructuralErrors = parsed.validation.blockingErrors.filter((e) =>
    structuralErrorCodes.has(e.code)
  );
  const preservedStructuralWarnings = parsed.validation.warnings.filter(
    (w) => w.code === 'WORKSHEET_ORDER_MISMATCH' || w.code === 'MISSING_DEFINED_NAME'
  );

  // 3. Re-run the FULL relational validator on the exact selected subset!
  const subsetParsed = validateV120Dataset(
    subsetDataset,
    structure,
    filename,
    preservedStructuralErrors,
    preservedStructuralWarnings
  );

  const subsetDiff = diffAndProjectV120Workbook(
    subsetParsed,
    existingFormulas,
    existingPackages
  );

  const isFullChapterSync = effectiveFormulaIds.length === dataset.Formulas.length;

  return {
    userSelectedFormulaIds: validUserSelected,
    mandatoryDependencies,
    effectiveFormulaIds,
    excludedFormulaRelationships,
    excludedConceptRelationships,
    subsetParsed,
    subsetDiff,
    isFullChapterSync,
    removedFormulaIds: isFullChapterSync ? subsetDiff.removedFormulaIds : [],
    hasZeroSelection: effectiveFormulaIds.length === 0,
  };
}

/**
 * THE SINGLE SHARED ORCHESTRATION FUNCTION FOR BOTH LOCAL AND GOOGLE DRIVE / SHEETS IMPORTS.
 *
 * Accepts any `NormalizedWorkbook` + user-selected formula IDs, runs relational schema validation,
 * resolves relational dependencies, re-validates the subset, enforces the production readiness gate,
 * builds the idempotent FSRS-safe commit plan, and executes the unified commit callback.
 */
export async function importNormalizedWorkbook(
  workbook: NormalizedWorkbook,
  selectedFormulaIds: string[],
  existingFormulas: FormulaRecord[],
  existingPackages: RelationalChapterPackage[] = [],
  options?: {
    updatedByUid?: string;
    nowMs?: number;
    onCommit?: (plan: V120CommitPlan, subsetParsed: V120ParsedWorkbook) => Promise<void>;
  }
): Promise<UnifiedImportResult> {
  const format = detectNormalizedWorkbookFormat(workbook);
  if (format.format === 'unsupported_relational_version') {
    throw new ImportPipelineError(
      'VALIDATION_FAILED',
      `Unsupported relational schema version "${format.detectedVersion}". Only Formulingo v1.2.0 is supported.`
    );
  }
  if (format.format !== 'v1.2.0_relational') {
    throw new ImportPipelineError(
      'MISSING_WORKSHEET',
      `Workbook "${workbook.source.fileName}" is not a Formulingo v1.2.0 relational workbook.`
    );
  }

  const parsed = await parseAndValidateNormalizedV120Workbook(workbook);
  if (selectedFormulaIds.length === 0) {
    throw new ImportPipelineError(
      'VALIDATION_FAILED',
      'Select at least one formula before importing.'
    );
  }

  const resolution = resolveV120SelectionDependencies(
    parsed,
    selectedFormulaIds,
    existingFormulas,
    existingPackages
  );

  if (!resolution.subsetParsed.validation.canPublishToProduction) {
    const status = resolution.subsetParsed.validation.status;
    const errCount = resolution.subsetParsed.validation.blockingErrors.length;
    const sampleCount =
      resolution.subsetParsed.validation.sampleBreakdown.totalSampleMarkers;
    throw new ImportPipelineError(
      'VALIDATION_FAILED',
      status === 'BLOCKED (SAMPLE)'
        ? `Production Readiness Gate blocked import: ${sampleCount} sample/unready marker(s) present.`
        : `Relational validation failed with ${errCount} blocking error(s).`
    );
  }

  const commitPlan = computeV120CommitPlan(
    resolution.subsetParsed,
    existingFormulas,
    existingPackages,
    options?.nowMs ?? Date.now(),
    options?.updatedByUid,
    {
      source: workbook.source,
      isFullChapterSync: resolution.isFullChapterSync,
    }
  );

  if (options?.onCommit) {
    await options.onCommit(commitPlan, resolution.subsetParsed);
  }

  return {
    source: workbook.source,
    chapterId: commitPlan.chapterPackage.chapterId,
    chapterName: commitPlan.chapterPackage.chapterName,
    subject: commitPlan.chapterPackage.subject,
    schemaVersion: commitPlan.chapterPackage.schemaVersion,
    contentVersion: commitPlan.chapterPackage.contentVersion,
    selectedFormulaIds: resolution.userSelectedFormulaIds,
    effectiveFormulaIds: resolution.effectiveFormulaIds,
    mandatoryDependencies: resolution.mandatoryDependencies,
    excludedFormulaRelationshipCount: resolution.excludedFormulaRelationships.length,
    excludedConceptRelationshipCount: resolution.excludedConceptRelationships.length,
    addedCount: commitPlan.addedCount,
    updatedCount: commitPlan.updatedCount,
    unchangedCount: commitPlan.unchangedCount,
    conflictCount: commitPlan.conflictCount,
    deactivatedCount: commitPlan.deactivatedCount,
    removedFormulaIds: commitPlan.removedFormulaIds,
    commitPlan,
    subsetParsed: resolution.subsetParsed,
  };
}
