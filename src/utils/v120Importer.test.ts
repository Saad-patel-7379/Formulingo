import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';

import type { FormulaRecord, MasteryRecord } from '../types/formula';
import {
  chunkRelationalDatasetJson,
  mergeCloudProgressIntoFormulas,
  reassembleRelationalDatasetJson,
} from './cloudSyncHelpers';
import {
  autoDetectColumnMapping,
  evaluateMappedRowsForImport,
  extractRawRecordsFromUniversalFile,
} from './documentIngestor';
import { parseFpg10Expression } from './fpg10Parser';
import { createDefaultMasteryRecord } from './fsrsEngine';
import {
  V120_DEFINED_NAME_TO_CV_COL,
  V120_EXPECTED_SHEET_VALIDATION_COUNTS,
  V120_TABLES,
  V120_WORKSHEET_ORDER,
} from './v120Schema';
import {
  computeV120CommitPlan,
  detectWorkbookFormat,
  diffAndProjectV120Workbook,
  inspectXlsxWorkbookStructure,
  parseAndValidateV120Workbook,
} from './v120WorkbookImporter';

const MASTER_XLSX_PATH = path.resolve(
  process.cwd(),
  'docs/schema/Formulingo_Master_Template_v1.2.0_FINAL.xlsx'
);
const MANIFEST_JSON_PATH = path.resolve(
  process.cwd(),
  'docs/schema/Formulingo_v1.2.0_Schema_Manifest.json'
);

const masterBuffer = fs.readFileSync(MASTER_XLSX_PATH);
const schemaManifestJson = JSON.parse(fs.readFileSync(MANIFEST_JSON_PATH, 'utf8'));

/**
 * Helper that clones the authentic OOXML `.xlsx` zip (preserving all 14 Excel Tables,
 * 19 Defined Names, and 46 Data Validations) and modifies specific cells using inline strings
 * or numeric values, or appends rows to a worksheet XML.
 */
async function cloneMasterXlsxWithCellEdits(
  edits: Array<{ sheetName: string; cellRef: string; value: string | number }>
): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(masterBuffer);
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

  const escapeXml = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const editsBySheet = new Map<string, Array<{ cellRef: string; value: string | number }>>();
  for (const edit of edits) {
    const list = editsBySheet.get(edit.sheetName) || [];
    list.push({ cellRef: edit.cellRef, value: edit.value });
    editsBySheet.set(edit.sheetName, list);
  }

  for (const [sheetName, sheetEdits] of editsBySheet.entries()) {
    const sheetPath = sheetPathByName[sheetName];
    assert.ok(sheetPath, `Unknown sheet '${sheetName}' in master workbook`);
    let xml = await zip.file(sheetPath)!.async('string');

    for (const { cellRef, value } of sheetEdits) {
      const replacement =
        typeof value === 'number'
          ? `<c r="${cellRef}"><v>${value}</v></c>`
          : `<c r="${cellRef}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`;

      const cellRegex = new RegExp(`<c\\b[^>]*r="${cellRef}"[^>]*>(?:[\\s\\S]*?<\\/c>)|<c\\b[^>]*r="${cellRef}"[^>]*\\/>`);
      if (cellRegex.test(xml)) {
        xml = xml.replace(cellRegex, replacement);
      } else {
        // Insert into matching row
        const rowNum = Number(cellRef.replace(/^[A-Z]+/, ''));
        const rowRegex = new RegExp(`(<row\\b[^>]*r="${rowNum}"[^>]*>)([\\s\\S]*?)(<\\/row>)`);
        if (rowRegex.test(xml)) {
          xml = xml.replace(rowRegex, `$1$2${replacement}$3`);
        } else {
          xml = xml.replace('</sheetData>', `<row r="${rowNum}">${replacement}</row></sheetData>`);
        }
      }
    }

    zip.file(sheetPath, xml);
  }

  return zip.generateAsync({ type: 'uint8array' });
}

/**
 * Produces a 100% valid production-ready v1.2.0 workbook clone from the real master template
 * (replacing all `sample_only` statuses with `passed` / `verified`).
 */
async function buildProductionReadyV120Workbook(): Promise<Uint8Array> {
  return cloneMasterXlsxWithCellEdits([
    // Manifest.validation_status (H2) & content_version (C2) & chapter_name (E2)
    { sheetName: 'Manifest', cellRef: 'C2', value: '1.0.0' },
    { sheetName: 'Manifest', cellRef: 'E2', value: 'Quadratic Equations (Production)' },
    { sheetName: 'Manifest', cellRef: 'H2', value: 'passed' },
    // Formulas.verification_status (S2:S4)
    { sheetName: 'Formulas', cellRef: 'S2', value: 'verified' },
    { sheetName: 'Formulas', cellRef: 'S3', value: 'verified' },
    { sheetName: 'Formulas', cellRef: 'S4', value: 'verified' },
    // FormulaRelationships.verification_status (H2:H3)
    { sheetName: 'FormulaRelationships', cellRef: 'H2', value: 'verified' },
    { sheetName: 'FormulaRelationships', cellRef: 'H3', value: 'verified' },
    // ConceptRelationships.verification_status (H2:H3)
    { sheetName: 'ConceptRelationships', cellRef: 'H2', value: 'verified' },
    { sheetName: 'ConceptRelationships', cellRef: 'H3', value: 'verified' },
    // DistractorRules.verification_status (I2:I4)
    { sheetName: 'DistractorRules', cellRef: 'I2', value: 'verified' },
    { sheetName: 'DistractorRules', cellRef: 'I3', value: 'verified' },
    { sheetName: 'DistractorRules', cellRef: 'I4', value: 'verified' },
  ]);
}

/* ========================================================================== */
/* 1-8. Authoritative Master Workbook Structural & Parsing Verification       */
/* ========================================================================== */

test('1-6. Master template .xlsx matches SHA-256, 15 worksheets, 14 Excel tables, exact headers, 19 defined names, and 46 data validations', async () => {
  const sha256 = crypto.createHash('sha256').update(masterBuffer).digest('hex');
  assert.equal(sha256, schemaManifestJson.source_sha256);

  const detection = detectWorkbookFormat(masterBuffer, 'Formulingo_Master_Template_v1.2.0_FINAL.xlsx');
  assert.equal(detection.format, 'v1.2.0_relational');
  assert.equal(detection.detectedVersion, '1.2.0');

  const structure = await inspectXlsxWorkbookStructure(masterBuffer);

  // 15 worksheets in exact order
  assert.deepEqual(structure.worksheetOrder, [...V120_WORKSHEET_ORDER]);

  // 14 Excel tables with exact sheets & column orders
  assert.equal(Object.keys(structure.tables).length, 14);
  for (const contract of Object.values(V120_TABLES)) {
    const tbl = structure.tables[contract.tableName];
    assert.ok(tbl, `Expected Excel Table '${contract.tableName}'`);
    assert.equal(tbl.sheet, contract.sheet);
    assert.deepEqual(tbl.columns, [...contract.columns]);
  }

  // 19 Defined Names (cv_*)
  assert.equal(Object.keys(structure.definedNames).length, 19);
  for (const dnName of Object.keys(V120_DEFINED_NAME_TO_CV_COL)) {
    assert.ok(structure.definedNames[dnName], `Missing defined name '${dnName}'`);
    assert.match(structure.definedNames[dnName], /^OFFSET\(ControlledValues!\$/);
  }

  // 46 Cell-Level Data Validations matching manifest sheet counts
  assert.equal(structure.totalDataValidations, 46);
  for (const [sheetName, expectedCount] of Object.entries(V120_EXPECTED_SHEET_VALIDATION_COUNTS)) {
    assert.equal(
      structure.sheetValidationCounts[sheetName],
      expectedCount,
      `Data validation count mismatch on sheet ${sheetName}`
    );
  }
});

test('7-8 & 13. Parses all 14 tables from master template, detects v1.2.0, has 0 structural/FK errors, and blocks production publish as BLOCKED (SAMPLE)', async () => {
  const parsed = await parseAndValidateV120Workbook(
    masterBuffer,
    'Formulingo_Master_Template_v1.2.0_FINAL.xlsx'
  );

  assert.equal(parsed.validation.schemaVersionDetected, '1.2.0');
  assert.equal(parsed.validation.schemaVersionSupported, true);
  assert.equal(parsed.validation.blockingErrors.length, 0);

  // Exact entity counts from actual master workbook
  assert.deepEqual(parsed.validation.entityCounts, {
    Manifest: 1,
    ChapterRegistry: 3,
    Topics: 1,
    Concepts: 2,
    FormulaFamilies: 2,
    Formulas: 3,
    FormulaComponents: 16,
    FormulaConstraints: 6,
    Variables: 12,
    FormulaRelationships: 2,
    ConceptRelationships: 2,
    FormulaKeywords: 4,
    DistractorRules: 3,
  });

  // Production readiness gate: BLOCKED (SAMPLE), NEVER counts ControlledValues.sample_only!
  assert.equal(parsed.validation.status, 'BLOCKED (SAMPLE)');
  assert.equal(parsed.validation.canPublishToProduction, false);
  assert.deepEqual(parsed.validation.sampleBreakdown, {
    manifestUnready: 1,
    formulasSample: 3,
    formulaRelationshipsSample: 2,
    conceptRelationshipsSample: 2,
    distractorRulesSample: 3,
    totalSampleMarkers: 11,
  });

  // Attempting to commit a BLOCKED (SAMPLE) workbook must throw
  assert.throws(
    () => computeV120CommitPlan(parsed, [], []),
    /BLOCKED \(SAMPLE\)/
  );
});

test('7b. Rejects unsupported relational schema versions cleanly (e.g. schema_version=2.0.0)', async () => {
  const unsupportedBuf = await cloneMasterXlsxWithCellEdits([
    { sheetName: 'Manifest', cellRef: 'B2', value: '2.0.0' },
  ]);

  const detected = detectWorkbookFormat(unsupportedBuf, 'future_v2.xlsx');
  assert.equal(detected.format, 'unsupported_relational_version');
  assert.equal(detected.detectedVersion, '2.0.0');

  const parsed = await parseAndValidateV120Workbook(unsupportedBuf, 'future_v2.xlsx');
  assert.equal(parsed.validation.schemaVersionSupported, false);
  assert.equal(parsed.validation.status, 'FAIL');
  assert.equal(parsed.validation.canPublishToProduction, false);
  assert.ok(
    parsed.validation.blockingErrors.some((e) => e.code === 'UNSUPPORTED_SCHEMA_VERSION')
  );
});

/* ========================================================================== */
/* 9. Foreign Key & Cross-Chapter Registry Validation                         */
/* ========================================================================== */

test('9. Rejects broken FKs, inactive ChapterRegistry targets, local cross-chapter targets, and wrong relationship directionality', async () => {
  const brokenBuf = await cloneMasterXlsxWithCellEdits([
    // Break Formula -> Topic FK (C2 in Formulas)
    { sheetName: 'Formulas', cellRef: 'C2', value: 'TOP_NONEXISTENT_99' },
    // Flip symmetric/directed flag on FormulaRelationships (E2: derived_from should be FALSE, set TRUE)
    { sheetName: 'FormulaRelationships', cellRef: 'E2', value: 'TRUE' },
    // Make cross-chapter ChapterRegistry entry inactive (G2 = REG_MATH_S00_01 / CON_MATH_S00_01)
    { sheetName: 'ChapterRegistry', cellRef: 'G2', value: 'FALSE' },
    // Point ConceptRelationships cross-chapter entry to local chapter (row 2 -> target CON_MATH_S01_02 while is_cross_chapter=TRUE)
    { sheetName: 'ConceptRelationships', cellRef: 'F2', value: 'TRUE' },
  ]);

  const parsed = await parseAndValidateV120Workbook(brokenBuf, 'broken_fks.xlsx');
  assert.equal(parsed.validation.status, 'FAIL');

  const codes = new Set(parsed.validation.blockingErrors.map((e) => e.code));
  assert.ok(codes.has('BROKEN_FK'), 'Expected BROKEN_FK error');
  assert.ok(codes.has('RELATIONSHIP_DIRECTIONALITY_MISMATCH'), 'Expected directionality error');
  assert.ok(
    codes.has('CROSS_CHAPTER_REGISTRY_INACTIVE'),
    'Expected CROSS_CHAPTER_REGISTRY_INACTIVE error'
  );
  assert.ok(
    codes.has('CROSS_CHAPTER_LOCAL_TARGET'),
    'Expected CROSS_CHAPTER_LOCAL_TARGET error'
  );
});

/* ========================================================================== */
/* 10. FormulaComponents Hierarchical AST Validation                          */
/* ========================================================================== */

test('10. Rejects AST cycles, wrong hierarchy_depth, cross-formula parent ownership, and duplicate/missing LHS/RHS roots', async () => {
  const badAstBuf = await cloneMasterXlsxWithCellEdits([
    // Cycle: CMP_MATH_S01_003 (row 4, parent CMP_MATH_S01_002) and CMP_MATH_S01_002 (row 3, set parent to CMP_MATH_S01_003)
    { sheetName: 'FormulaComponents', cellRef: 'C3', value: 'CMP_MATH_S01_003' },
    // Cross-formula parent: CMP_MATH_S01_004 (row 5, formula FRM_MATH_S01_001) -> set parent to CMP_MATH_S01_008 (belongs to FRM_MATH_S01_002)
    { sheetName: 'FormulaComponents', cellRef: 'C5', value: 'CMP_MATH_S01_008' },
    // Wrong depth on CMP_MATH_S01_005 (row 6, set hierarchy_depth=9)
    { sheetName: 'FormulaComponents', cellRef: 'G6', value: 9 },
    // Duplicate LHS root on FRM_MATH_S01_002 (row 10 is rhs root -> change role D10 to 'lhs', which also creates missing rhs root!)
    { sheetName: 'FormulaComponents', cellRef: 'D10', value: 'lhs' },
  ]);

  const parsed = await parseAndValidateV120Workbook(badAstBuf, 'bad_ast.xlsx');
  assert.equal(parsed.validation.status, 'FAIL');
  const codes = new Set(parsed.validation.blockingErrors.map((e) => e.code));

  assert.ok(codes.has('AST_CYCLE_DETECTED'), 'Expected AST_CYCLE_DETECTED');
  assert.ok(codes.has('AST_CROSS_FORMULA_PARENT'), 'Expected AST_CROSS_FORMULA_PARENT');
  assert.ok(codes.has('AST_INVALID_DEPTH'), 'Expected AST_INVALID_DEPTH');
  assert.ok(codes.has('AST_DUPLICATE_LHS_ROOT'), 'Expected AST_DUPLICATE_LHS_ROOT');
  assert.ok(codes.has('AST_MISSING_RHS_ROOT'), 'Expected AST_MISSING_RHS_ROOT');
});

/* ========================================================================== */
/* 11. Formal Recursive-Descent FPG-1.0 Grammar Parser & Validator            */
/* ========================================================================== */

test('11. FPG-1.0 parser validates valid expressions and rejects undocumented functions, English operators, single =, and unbalanced parens', async () => {
  // Valid FPG-1.0 expressions (including actual master template expressions)
  assert.equal(parseFpg10Expression('a != 0').valid, true);
  assert.equal(
    parseFpg10Expression('in_set(a, REAL) && in_set(b, REAL) && in_set(c, REAL)').valid,
    true
  );
  assert.equal(parseFpg10Expression('a != 0 && (b != 0 || c != 0)').valid, true);
  assert.equal(parseFpg10Expression('!(b^2 - 4*a*c < 0) && (a + b) >= 1').valid, true);

  // Invalid FPG-1.0 expressions
  const engAnd = parseFpg10Expression('a != 0 and b != 0');
  assert.equal(engAnd.valid, false);
  assert.equal(engAnd.errorCode, 'FPG_DISALLOWED_OPERATOR');

  const unknownFn = parseFpg10Expression('is_real(a) && a != 0');
  assert.equal(unknownFn.valid, false);
  assert.equal(unknownFn.errorCode, 'FPG_UNKNOWN_FUNCTION');

  // Native trig function sin(x) is supported in FPG-1.1
  const validTrig = parseFpg10Expression('sin(x) > 0');
  assert.equal(validTrig.valid, true);
  assert.equal(validTrig.grammarVersion, '1.1');

  const unknownArithFn = parseFpg10Expression('sec(x) > 0');
  assert.equal(unknownArithFn.valid, false);
  assert.equal(unknownArithFn.errorCode, 'FPG_UNKNOWN_FUNCTION');

  const singleEq = parseFpg10Expression('a = 0');
  assert.equal(singleEq.valid, false);
  assert.equal(singleEq.errorCode, 'FPG_DISALLOWED_OPERATOR');

  const unbalanced = parseFpg10Expression('(a != 0 && b != 0');
  assert.equal(unbalanced.valid, false);
  assert.equal(unbalanced.errorCode, 'FPG_UNBALANCED_PARENS');

  // Verify workbook validator catches invalid FPG-1.0 in FormulaConstraints & DistractorRules
  const badFpgBuf = await cloneMasterXlsxWithCellEdits([
    { sheetName: 'FormulaConstraints', cellRef: 'H2', value: 'eval(a) != 0' },
    { sheetName: 'DistractorRules', cellRef: 'O2', value: 'b != 0 and a != 0' },
  ]);
  const parsed = await parseAndValidateV120Workbook(badFpgBuf, 'bad_fpg.xlsx');
  assert.equal(parsed.validation.status, 'FAIL');
  assert.ok(
    parsed.validation.blockingErrors.some(
      (e) => e.sheet === 'FormulaConstraints' && e.code === 'FPG_UNKNOWN_FUNCTION'
    )
  );
  assert.ok(
    parsed.validation.blockingErrors.some(
      (e) => e.sheet === 'DistractorRules' && e.code === 'FPG_DISALLOWED_OPERATOR'
    )
  );
});

/* ========================================================================== */
/* 12. Dynamic ControlledValues & DistractorRules Matrix Validation           */
/* ========================================================================== */

test('12. ControlledValues loads dynamically from workbook, prohibits wildcards, and validates DistractorRules mutation matrix & tuple completeness', async () => {
  // Dynamically add a custom difficulty value 'jee_olympiad_custom' to ControlledValues!D6 and use it in Formulas!N2
  const dynamicCvBuf = await cloneMasterXlsxWithCellEdits([
    { sheetName: 'ControlledValues', cellRef: 'D6', value: 'jee_olympiad_custom' },
    { sheetName: 'Formulas', cellRef: 'N2', value: 'jee_olympiad_custom' },
  ]);
  const parsedDynamic = await parseAndValidateV120Workbook(dynamicCvBuf, 'dynamic_cv.xlsx');
  assert.equal(
    parsedDynamic.validation.blockingErrors.filter((e) => e.code === 'INVALID_CONTROLLED_VALUE').length,
    0,
    'Dynamically added ControlledValues entry must be accepted without hardcoding'
  );

  // Prohibited wildcards, incompatible mutation_operator, incomplete structured mutation, non-atomic keyword
  const invalidRulesBuf = await cloneMasterXlsxWithCellEdits([
    { sheetName: 'DistractorRules', cellRef: 'H2', value: 'all_mcq' }, // prohibited wildcard
    { sheetName: 'DistractorRules', cellRef: 'L3', value: 'swap_trig' }, // incompatible with factor_omission
    { sheetName: 'DistractorRules', cellRef: 'N4', value: '' }, // blank replacement_token_latex while target_component_id is set
    { sheetName: 'FormulaKeywords', cellRef: 'C2', value: 'quadratic, formula' }, // non-atomic keyword
  ]);
  const parsedBad = await parseAndValidateV120Workbook(invalidRulesBuf, 'bad_rules.xlsx');
  assert.equal(parsedBad.validation.status, 'FAIL');
  const codes = new Set(parsedBad.validation.blockingErrors.map((e) => e.code));
  assert.ok(codes.has('PROHIBITED_WILDCARD'), 'Expected PROHIBITED_WILDCARD');
  assert.ok(codes.has('INCOMPATIBLE_MUTATION_OPERATOR'), 'Expected INCOMPATIBLE_MUTATION_OPERATOR');
  assert.ok(codes.has('INCOMPLETE_STRUCTURED_MUTATION'), 'Expected INCOMPLETE_STRUCTURED_MUTATION');
  assert.ok(codes.has('NON_ATOMIC_KEYWORD'), 'Expected NON_ATOMIC_KEYWORD');
});

/* ========================================================================== */
/* 13b, 15, 16. Production Publish, Idempotency & FSRS Preservation           */
/* ========================================================================== */

test('13b, 15 & 16. Production-ready v1.2.0 workbook passes readiness gate, preserves existing chapters & FSRS mastery, and is idempotent on repeat imports', async () => {
  const prodBuf = await buildProductionReadyV120Workbook();
  const parsed = await parseAndValidateV120Workbook(prodBuf, 'Quadratic_Equations_v1.2.0_PROD.xlsx');

  assert.equal(parsed.validation.blockingErrors.length, 0);
  assert.equal(parsed.validation.status, 'PASS');
  assert.equal(parsed.validation.canPublishToProduction, true);
  assert.equal(parsed.validation.sampleBreakdown.totalSampleMarkers, 0);

  // Seed existing database with:
  // (a) An unrelated existing chapter formula with real FSRS mastery
  // (b) An already-existing v1.2.0 formula (FRM_MATH_S01_001) with rich student FSRS mastery
  // (c) A custom formula from a legacy chapter
  const existingMastery: MasteryRecord = {
    ...createDefaultMasteryRecord('FRM_MATH_S01_001'),
    attempts: 14,
    correctCount: 12,
    incorrectCount: 2,
    masteryEstimate: 88,
    recallMastery: 86,
    recognitionMastery: 92,
    fsrsStability: 18.5,
    fsrsDifficulty: 3.4,
    nextReviewDate: 1900000000000,
    lastSuccessfulRecall: 1800000000000,
    confusedWithIds: { FRM_MATH_S01_003: 2 },
  };

  const existingFormulas: FormulaRecord[] = [
    {
      id: 'legacy-trig-001',
      subject: 'Mathematics',
      unitGroup: 'Trigonometry',
      chapterNum: 5,
      chapter: 'Trigonometric Ratios',
      topic: 'Pythagorean Identity',
      name: 'Fundamental Trig Identity',
      latex: '\\sin^2\\theta + \\cos^2\\theta = 1',
      lhs: '\\sin^2\\theta + \\cos^2\\theta',
      rhs: '1',
      conditions: 'All real theta',
      isShortcut: false,
      bookPage: 42,
      pdfPage: 42,
      confidence: 1,
      verificationStatus: 'verified',
      sourceFile: 'Legacy_Handbook.xlsx',
      mastery: {
        ...createDefaultMasteryRecord('legacy-trig-001'),
        attempts: 7,
        correctCount: 7,
        fsrsStability: 11.2,
      },
    },
    {
      id: 'FRM_MATH_S01_001',
      subject: 'Mathematics',
      unitGroup: 'Algebra',
      chapterNum: 1,
      chapter: 'Quadratic Equations (Old Name)',
      topic: 'Roots',
      name: 'Quadratic Formula (Old)',
      latex: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
      lhs: 'x',
      rhs: '\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
      conditions: 'a != 0',
      isShortcut: false,
      bookPage: 1,
      pdfPage: 1,
      confidence: 1,
      verificationStatus: 'verified',
      sourceFile: 'Old_Import.xlsx',
      version: 2,
      mastery: existingMastery,
    },
  ];

  // First import diff & commit
  const diff1 = diffAndProjectV120Workbook(parsed, existingFormulas, []);
  assert.equal(diff1.newCount, 2); // FRM_MATH_S01_002, FRM_MATH_S01_003
  assert.equal(diff1.updatedCount, 1); // FRM_MATH_S01_001 updated in place
  assert.equal(diff1.unchangedCount, 0);
  assert.equal(diff1.conflictCount, 0);

  const plan1 = computeV120CommitPlan(parsed, existingFormulas, [], 1700000000000, 'admin-uid');
  assert.equal(plan1.addedCount, 2);
  assert.equal(plan1.updatedCount, 1);
  assert.equal(plan1.nextFormulas.length, 4); // 1 untouched legacy + 3 v1.2.0 formulas

  // Verify unrelated legacy chapter & its FSRS mastery remain 100% intact
  const legacyAfter = plan1.nextFormulas.find((f) => f.id === 'legacy-trig-001')!;
  assert.ok(legacyAfter);
  assert.equal(legacyAfter.mastery?.attempts, 7);
  assert.equal(legacyAfter.mastery?.fsrsStability, 11.2);

  // Verify updated v1.2.0 formula preserved exact ID, incremented version, AND preserved FSRS mastery 100%
  const updatedFrm = plan1.nextFormulas.find((f) => f.id === 'FRM_MATH_S01_001')!;
  assert.ok(updatedFrm);
  assert.equal(updatedFrm.version, 3);
  assert.equal(updatedFrm.schemaVersion, '1.2.0');
  assert.equal(updatedFrm.chapterId, 'CH_MATH_S01');
  assert.equal(updatedFrm.mastery?.attempts, 14);
  assert.equal(updatedFrm.mastery?.fsrsStability, 18.5);
  assert.equal(updatedFrm.mastery?.nextReviewDate, 1900000000000);
  assert.deepEqual(updatedFrm.mastery?.confusedWithIds, { FRM_MATH_S01_003: 2 });

  // Verify complete relational chapter package dataset is preserved & chunks round-trip cleanly
  assert.equal(plan1.chapterPackage.dataset.FormulaComponents.length, 16);
  assert.equal(plan1.chapterPackage.dataset.DistractorRules.length, 3);
  const chunks = chunkRelationalDatasetJson(plan1.chapterPackage.dataset, 4096);
  assert.ok(chunks.length >= 2);
  const reassembled = reassembleRelationalDatasetJson(chunks);
  assert.ok(reassembled);
  assert.equal(reassembled.Formulas.length, 3);
  assert.equal(reassembled.FormulaComponents.length, 16);

  // Repeat import of the exact same workbook -> 100% idempotent (0 new, 0 updated, 3 unchanged)
  const plan2 = computeV120CommitPlan(
    parsed,
    plan1.nextFormulas,
    [plan1.chapterPackage],
    1700000005000,
    'admin-uid'
  );
  assert.equal(plan2.addedCount, 0);
  assert.equal(plan2.updatedCount, 0);
  assert.equal(plan2.unchangedCount, 3);
  assert.equal(plan2.formulasToWriteCloud.length, 0);
  assert.equal(
    plan2.nextFormulas.find((f) => f.id === 'FRM_MATH_S01_001')?.mastery?.fsrsStability,
    18.5
  );
});

test('16b. Cloud FSRS progress hydration merges non-regressively onto formulas on sign-in', () => {
  const localFormulas: FormulaRecord[] = [
    {
      id: 'FRM_MATH_S01_001',
      subject: 'Mathematics',
      unitGroup: 'Algebra',
      chapterNum: 1,
      chapter: 'Quadratics',
      topic: 'Roots',
      name: 'Quadratic Formula',
      latex: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
      lhs: 'x',
      rhs: '\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
      conditions: 'a != 0',
      isShortcut: false,
      bookPage: 1,
      pdfPage: 1,
      confidence: 1,
      verificationStatus: 'verified',
      sourceFile: 'Handbook',
      mastery: createDefaultMasteryRecord('FRM_MATH_S01_001'), // fresh device: 0 attempts
    },
  ];

  const cloudProgress: Record<string, MasteryRecord> = {
    FRM_MATH_S01_001: {
      ...createDefaultMasteryRecord('FRM_MATH_S01_001'),
      attempts: 9,
      correctCount: 8,
      incorrectCount: 1,
      masteryEstimate: 84,
      fsrsStability: 14.2,
      fsrsDifficulty: 4.1,
      nextReviewDate: 1950000000000,
      lastSuccessfulRecall: 1850000000000,
      confusedWithIds: { FRM_MATH_S01_002: 1 },
    },
  };

  const hydrated = mergeCloudProgressIntoFormulas(localFormulas, cloudProgress);
  assert.equal(hydrated[0].mastery?.attempts, 9);
  assert.equal(hydrated[0].mastery?.fsrsStability, 14.2);
  assert.equal(hydrated[0].mastery?.masteryEstimate, 84);
  assert.deepEqual(hydrated[0].mastery?.confusedWithIds, { FRM_MATH_S01_002: 1 });
});

/* ========================================================================== */
/* 14. Legacy Flat Workbook Coexistence & Backward Compatibility              */
/* ========================================================================== */

test('14. Legacy flat .xlsx workbooks are auto-detected as legacy_flat and parsed seamlessly by existing universal importer', async () => {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['Subject', 'Chapter', 'Topic', 'Formula Name', 'LaTeX', 'Conditions', 'BookPage'],
    ['Physics', 'Kinematics', 'Equations of Motion', 'First Equation', 'v = u + at', 'Constant acceleration', 12],
    ['Physics', 'Kinematics', 'Equations of Motion', 'Second Equation', 's = ut + \\frac{1}{2}at^2', 'Constant acceleration', 12],
  ]);
  XLSX.utils.book_append_sheet(wb, ws, 'Formulas');
  const legacyBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  const arrayBuf = new Uint8Array(legacyBuf).buffer as ArrayBuffer;

  // Format detector routes legacy workbook to legacy_flat (NOT v1.2.0)
  const detected = detectWorkbookFormat(arrayBuf, 'Legacy_Kinematics.xlsx');
  assert.equal(detected.format, 'legacy_flat');

  // Existing universal flat importer parses and evaluates rows normally
  const extracted = await extractRawRecordsFromUniversalFile(arrayBuf, 'Legacy_Kinematics.xlsx');
  assert.equal(extracted.format, 'xlsx');
  assert.equal(extracted.records.length, 2);

  const mapping = autoDetectColumnMapping(extracted.headers);
  const evaluated = evaluateMappedRowsForImport(
    extracted.records,
    mapping,
    {
      subject: 'Physics',
      branch: '',
      unitGroup: 'Mechanics',
      chapterNum: 1,
      chapter: 'Kinematics',
      topic: 'Equations of Motion',
      tags: ['Physics'],
      source: 'Legacy_Kinematics.xlsx',
    },
    [],
    'insert_only'
  );
  assert.equal(evaluated.length, 2);
  assert.equal(evaluated.every((r) => r.isValid), true);
  assert.equal(evaluated[0].formulaName, 'First Equation');
});
