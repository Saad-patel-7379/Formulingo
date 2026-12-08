/**
 * Comprehensive FPG-1.1 Conformance, Adversarial, Importer & Runtime Consumer Tests
 *
 * Executes:
 * 1. Every test case in FPG-1.1_CONFORMANCE.json (shared contract with Python validator)
 * 2. Adversarial syntax, security/injection, singularity, modulo, and prime-notation edge cases
 * 3. v1.2.0 Workbook Importer integration tests (real master template clones)
 * 4. Runtime FormulaConstraints & DistractorRules evaluation via FormulaDistractorEngine & buildExerciseItem
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';

import {
  FPG_GRAMMAR_VERSION,
  auditTrigAngleUnitsInAst,
  euclideanModulo,
  evaluateFpg11Arith,
  evaluateFpg11Expression,
  normalizeLatexSymbolToFpgIdentifier,
  parseAngleUnitMetadata,
  parseFpg10Expression,
  parseFpg11ArithExpression,
  parseFpg11Expression,
  type FpgAngleUnit,
} from './fpg10Parser';
import {
  SUPPORTED_FPG_GRAMMAR_VERSION,
  SUPPORTED_V120_SCHEMA_VERSION,
  type RelationalChapterPackage,
  type V120DistractorRuleRow,
  type V120FormulaConstraintRow,
  type V120VariableRow,
} from './v120Schema';
import { parseAndValidateV120Workbook } from './v120WorkbookImporter';
import {
  buildRelationalRuleDistractorCandidates,
  evaluateDistractorRuleGuard,
  evaluateFormulaConstraints,
  synthesizeDomainWitnessBindings,
} from './fpgRuntimeEvaluator';
import { FormulaDistractorEngine, buildExerciseItem } from './distractorEngine';
import { createDefaultMasteryRecord } from './fsrsEngine';
import type { FormulaRecord } from '../types/formula';

const ROOT_DIR = process.cwd();
const CONFORMANCE_PATH = path.resolve(ROOT_DIR, 'FPG-1.1_CONFORMANCE.json');
const MASTER_XLSX_PATH = path.resolve(
  ROOT_DIR,
  'docs/schema/Formulingo_Master_Template_v1.2.0_FINAL.xlsx'
);

interface ConformanceFile {
  spec_version: string;
  schema_version: string;
  parse_cases: Array<{
    id: string;
    category: string;
    expression: string;
    expect_valid: boolean;
    expect_error_code?: string;
    expect_identifiers?: string[];
    expect_trig_fns?: string[];
  }>;
  arith_eval_cases: Array<{
    id: string;
    category: string;
    expression: string;
    variables: Record<string, number>;
    variable_units?: Record<string, string>;
    angle_unit?: FpgAngleUnit;
    expect_ok: boolean;
    expect_value?: number;
    tolerance?: number;
    expect_error_code?: string;
  }>;
  bool_eval_cases: Array<{
    id: string;
    category: string;
    expression: string;
    variables: Record<string, number>;
    variable_units?: Record<string, string>;
    angle_unit?: FpgAngleUnit;
    expect_ok: boolean;
    expect_value?: boolean;
    expect_error_code?: string;
  }>;
  symbol_normalization_cases: Array<{
    id: string;
    raw_latex: string;
    expect_fpg_ident: string;
  }>;
  relational_integration_cases: Array<{
    id: string;
    description: string;
    variables: Array<{ symbol_latex: string; units: string; domain: string }>;
    constraints: Array<{ constraint_id: string; machine_expression: string; severity: string }>;
    distractor_rule: { distractor_rule_id: string; constraint_guard_expr: string };
    bindings: Record<string, number>;
    angle_unit?: FpgAngleUnit;
    expect_constraints_satisfied: boolean;
    expect_guard_ok: boolean;
    expect_guard_value?: boolean;
    expect_guard_error_code?: string;
  }>;
}

const conformance: ConformanceFile = JSON.parse(fs.readFileSync(CONFORMANCE_PATH, 'utf8'));

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function cloneMasterXlsxWithCellEdits(
  edits: Array<{ sheetName: string; cellRef: string; value: string }>
): Promise<Uint8Array> {
  const raw = fs.readFileSync(MASTER_XLSX_PATH);
  const zip = await JSZip.loadAsync(raw);

  const wbXml = await zip.file('xl/workbook.xml')!.async('string');
  const relsXml = await zip.file('xl/_rels/workbook.xml.rels')!.async('string');

  const sheetTargetMap = new Map<string, string>();
  const sheetRe = /<sheet\b([^>]*)\/>/g;
  let m: RegExpExecArray | null;
  while ((m = sheetRe.exec(wbXml)) !== null) {
    const attrs = m[1];
    const nameMatch = attrs.match(/\bname="([^"]+)"/);
    const ridMatch = attrs.match(/\br:id="([^"]+)"/);
    if (!nameMatch || !ridMatch) continue;
    const relRe = new RegExp(`<Relationship[^>]*Id="${ridMatch[1]}"[^>]*Target="([^"]+)"`);
    const relMatch = relsXml.match(relRe);
    if (relMatch) {
      const target = relMatch[1].replace(/^\/+/, '');
      sheetTargetMap.set(nameMatch[1], target.startsWith('xl/') ? target : `xl/${target}`);
    }
  }

  for (const edit of edits) {
    const sheetPath = sheetTargetMap.get(edit.sheetName);
    if (!sheetPath) throw new Error(`Sheet not found in master workbook: ${edit.sheetName}`);
    let xml = await zip.file(sheetPath)!.async('string');

    const rowNumMatch = edit.cellRef.match(/(\d+)$/);
    const rowNum = rowNumMatch ? rowNumMatch[1] : '2';
    const newCellXml = `<c r="${edit.cellRef}" t="inlineStr"><is><t>${escapeXml(edit.value)}</t></is></c>`;

    const existingCellRe = new RegExp(
      `<c\\b[^>]*\\br="${edit.cellRef}"[^>]*?(?:\\/>|>[\\s\\S]*?<\\/c>)`
    );
    if (existingCellRe.test(xml)) {
      xml = xml.replace(existingCellRe, newCellXml);
    } else {
      const rowRe = new RegExp(`(<row\\b[^>]*\\br="${rowNum}"[^>]*>)([\\s\\S]*?)(<\\/row>)`);
      if (!rowRe.test(xml)) {
        throw new Error(`Row ${rowNum} not found in sheet ${edit.sheetName}`);
      }
      xml = xml.replace(rowRe, `$1$2${newCellXml}$3`);
    }

    zip.file(sheetPath, xml);
  }

  return zip.generateAsync({ type: 'uint8array' });
}

/* ========================================================================== */
/* 1. Independent Versioning & Backward Compatibility                         */
/* ========================================================================== */

test('1. FPG grammar version (1.1) is independent of relational schema version (1.2.0)', () => {
  assert.equal(FPG_GRAMMAR_VERSION, '1.1');
  assert.equal(SUPPORTED_FPG_GRAMMAR_VERSION, '1.1');
  assert.equal(SUPPORTED_V120_SCHEMA_VERSION, '1.2.0');
  assert.equal(conformance.spec_version, '1.1');
  assert.equal(conformance.schema_version, '1.2.0');
  assert.equal(parseFpg10Expression, parseFpg11Expression);
});

/* ========================================================================== */
/* 2. Conformance Corpus: Parse Cases                                         */
/* ========================================================================== */

test('2. FPG-1.1_CONFORMANCE.json parse_cases all match specification', () => {
  assert.ok(conformance.parse_cases.length >= 25);

  for (const tc of conformance.parse_cases) {
    const res = parseFpg11Expression(tc.expression);
    assert.equal(
      res.valid,
      tc.expect_valid,
      `[${tc.id}] Expected valid=${tc.expect_valid} for '${tc.expression}', got valid=${res.valid} (${res.errorCode}: ${res.error})`
    );
    assert.equal(res.grammarVersion, '1.1', `[${tc.id}] grammarVersion must be 1.1`);

    if (!tc.expect_valid && tc.expect_error_code) {
      assert.equal(
        res.errorCode,
        tc.expect_error_code,
        `[${tc.id}] Expected errorCode=${tc.expect_error_code}, got ${res.errorCode}`
      );
    }

    if (tc.expect_valid && tc.expect_identifiers) {
      assert.deepEqual(
        res.identifiers,
        tc.expect_identifiers,
        `[${tc.id}] Identifiers mismatch for '${tc.expression}'`
      );
    }

    if (tc.expect_valid && tc.expect_trig_fns) {
      assert.deepEqual(
        res.trigCalls.map((t) => t.fn),
        tc.expect_trig_fns,
        `[${tc.id}] Trig call list mismatch for '${tc.expression}'`
      );
    }
  }
});

/* ========================================================================== */
/* 3. Conformance Corpus: Arithmetic Evaluation Cases                         */
/* ========================================================================== */

test('3. FPG-1.1_CONFORMANCE.json arith_eval_cases all match specification', () => {
  assert.ok(conformance.arith_eval_cases.length >= 20);

  for (const tc of conformance.arith_eval_cases) {
    const res = evaluateFpg11Arith(tc.expression, {
      variables: tc.variables,
      variableUnits: tc.variable_units,
      angleUnit: tc.angle_unit,
    });
    assert.equal(
      res.ok,
      tc.expect_ok,
      `[${tc.id}] Expected ok=${tc.expect_ok} for '${tc.expression}', got ok=${res.ok} (${res.errorCode}: ${res.error})`
    );
    if (tc.expect_ok && typeof tc.expect_value === 'number') {
      const tol = tc.tolerance ?? 1e-9;
      assert.ok(
        typeof res.value === 'number' && Math.abs(res.value - tc.expect_value) <= tol,
        `[${tc.id}] Expected ${tc.expect_value} (±${tol}), got ${res.value}`
      );
    }
    if (!tc.expect_ok && tc.expect_error_code) {
      assert.equal(
        res.errorCode,
        tc.expect_error_code,
        `[${tc.id}] Expected errorCode=${tc.expect_error_code}, got ${res.errorCode}`
      );
    }
  }
});

/* ========================================================================== */
/* 4. Conformance Corpus: Boolean Evaluation Cases                            */
/* ========================================================================== */

test('4. FPG-1.1_CONFORMANCE.json bool_eval_cases all match specification', () => {
  assert.ok(conformance.bool_eval_cases.length >= 15);

  for (const tc of conformance.bool_eval_cases) {
    const res = evaluateFpg11Expression(tc.expression, {
      variables: tc.variables,
      variableUnits: tc.variable_units,
      angleUnit: tc.angle_unit,
    });
    assert.equal(
      res.ok,
      tc.expect_ok,
      `[${tc.id}] Expected ok=${tc.expect_ok} for '${tc.expression}', got ok=${res.ok} (${res.errorCode}: ${res.error})`
    );
    if (tc.expect_ok) {
      assert.equal(
        res.value,
        tc.expect_value,
        `[${tc.id}] Expected boolean ${tc.expect_value}, got ${res.value}`
      );
    } else if (tc.expect_error_code) {
      assert.equal(
        res.errorCode,
        tc.expect_error_code,
        `[${tc.id}] Expected errorCode=${tc.expect_error_code}, got ${res.errorCode}`
      );
    }
  }
});

/* ========================================================================== */
/* 5. Conformance Corpus: Symbol Normalization & Relational Cases             */
/* ========================================================================== */

test('5. FPG-1.1_CONFORMANCE.json symbol_normalization_cases & relational_integration_cases pass', () => {
  for (const sc of conformance.symbol_normalization_cases) {
    assert.equal(
      normalizeLatexSymbolToFpgIdentifier(sc.raw_latex),
      sc.expect_fpg_ident,
      `[${sc.id}] Normalization failed for '${sc.raw_latex}'`
    );
  }

  for (const rc of conformance.relational_integration_cases) {
    const vars: V120VariableRow[] = rc.variables.map((v, i) => ({
      variable_id: `VAR_${i}`,
      formula_id: 'FRM_TEST',
      symbol_latex: v.symbol_latex,
      symbol_name: v.symbol_latex,
      definition: v.symbol_latex,
      variable_role: 'independent',
      units: v.units,
      domain: v.domain,
      is_constant: 'FALSE',
      notes: '',
      __rowNum: i + 2,
    }));
    const csts: V120FormulaConstraintRow[] = rc.constraints.map((c, i) => ({
      constraint_id: c.constraint_id,
      formula_id: 'FRM_TEST',
      constraint_type: 'domain',
      target_symbol_latex: '',
      constraint_operator: 'custom',
      constraint_rhs_latex: '',
      expression_latex: c.machine_expression,
      machine_expression: c.machine_expression,
      is_strict_validity: c.severity === 'advisory' ? 'FALSE' : 'TRUE',
      explanation: c.machine_expression,
      is_active: 'TRUE',
      __rowNum: i + 2,
    }));

    const cstSummary = evaluateFormulaConstraints(csts, vars, rc.bindings, {
      angleUnit: rc.angle_unit,
    });
    assert.equal(
      cstSummary.satisfied,
      rc.expect_constraints_satisfied,
      `[${rc.id}] Constraint satisfaction mismatch`
    );

    const guardRes = evaluateDistractorRuleGuard(rc.distractor_rule, vars, rc.bindings, {
      angleUnit: rc.angle_unit,
    });
    assert.equal(guardRes.ok, rc.expect_guard_ok, `[${rc.id}] Guard ok mismatch`);
    if (rc.expect_guard_ok) {
      assert.equal(guardRes.value, rc.expect_guard_value, `[${rc.id}] Guard value mismatch`);
    } else if (rc.expect_guard_error_code) {
      assert.equal(guardRes.errorCode, rc.expect_guard_error_code);
    }
  }
});

/* ========================================================================== */
/* 6. Adversarial Security, Grammar, Precedence & Edge-Case Corpus            */
/* ========================================================================== */

test('6. Adversarial corpus: rejects injections, malformed syntax, unicode primes, quotes, and edge singularities', () => {
  const mustRejectParse: Array<{ expr: string; codes: string[] }> = [
    // Host-language injection / prototype pollution attempts
    { expr: 'constructor(1) > 0', codes: ['FPG_UNKNOWN_FUNCTION'] },
    { expr: 'process.exit(0) == 0', codes: ['FPG_LEX_ERROR', 'FPG_SYNTAX_ERROR'] },
    { expr: 'Math.sin(x) > 0', codes: ['FPG_LEX_ERROR', 'FPG_SYNTAX_ERROR'] },
    { expr: 'Function("return 1")() == 1', codes: ['FPG_UNKNOWN_FUNCTION', 'FPG_LEX_ERROR'] },
    { expr: 'globalThis[0] == 0', codes: ['FPG_LEX_ERROR'] },
    // Malformed numbers & operators
    { expr: '1e+ == 1', codes: ['FPG_LEX_ERROR'] },
    { expr: '1.2.3 == 1', codes: ['FPG_LEX_ERROR', 'FPG_SYNTAX_ERROR'] },
    { expr: 'a %% 2 == 0', codes: ['FPG_SYNTAX_ERROR'] },
    { expr: 'a % * 2 == 0', codes: ['FPG_SYNTAX_ERROR'] },
    { expr: '% 2 == 0', codes: ['FPG_SYNTAX_ERROR'] },
    // Prime notation abuse & quoted literals
    { expr: "'' == 0", codes: ['FPG_LEX_ERROR'] },
    { expr: "'0' == 0", codes: ['FPG_LEX_ERROR'] },
    { expr: "a' == 'b'", codes: ['FPG_LEX_ERROR'] },
    { expr: "a'b == 0", codes: ['FPG_SYNTAX_ERROR'] },
    { expr: "a'_n'b == 0", codes: ['FPG_SYNTAX_ERROR'] },
    { expr: 'a′_n != 0', codes: ['FPG_LEX_ERROR'] }, // Unicode U+2032 prime must not slip past ASCII lexer
    // Trig abuse
    { expr: 'sin() == 0', codes: ['FPG_INVALID_ARITY'] },
    { expr: 'tan(x, 1) == 0', codes: ['FPG_INVALID_ARITY'] },
    { expr: 'cos(x == 0) == 1', codes: ['FPG_UNBALANCED_PARENS', 'FPG_SYNTAX_ERROR'] },
    { expr: 'sin(x', codes: ['FPG_UNBALANCED_PARENS'] },
    { expr: 'sin(x)) > 0', codes: ['FPG_SYNTAX_ERROR', 'FPG_UNBALANCED_PARENS'] },
    { expr: 'asin(x) > 0', codes: ['FPG_UNKNOWN_FUNCTION'] },
    { expr: 'cot(x) > 0', codes: ['FPG_UNKNOWN_FUNCTION'] },
    { expr: 'abs(x) > 0', codes: ['FPG_UNKNOWN_FUNCTION'] },
    // Bare arithmetic without relational comparison
    { expr: 'sin(x)', codes: ['FPG_SYNTAX_ERROR'] },
    { expr: 'n % 2', codes: ['FPG_SYNTAX_ERROR'] },
    { expr: "a'_n", codes: ['FPG_SYNTAX_ERROR'] },
    // Implicit multiplication
    { expr: '2x > 0', codes: ['FPG_SYNTAX_ERROR'] },
    { expr: '2sin(x) > 0', codes: ['FPG_SYNTAX_ERROR'] },
    // Disallowed keywords & operators
    { expr: 'true || false', codes: ['FPG_DISALLOWED_OPERATOR'] },
    { expr: 'not (a == 0)', codes: ['FPG_DISALLOWED_OPERATOR'] },
    { expr: 'a != 0 & b != 0', codes: ['FPG_DISALLOWED_OPERATOR'] },
    { expr: 'a != 0 | b != 0', codes: ['FPG_DISALLOWED_OPERATOR'] },
  ];

  for (const item of mustRejectParse) {
    const res = parseFpg11Expression(item.expr);
    assert.equal(res.valid, false, `Adversarial expression MUST be rejected: '${item.expr}'`);
    assert.ok(
      res.errorCode && item.codes.includes(res.errorCode),
      `Expected errorCode in [${item.codes.join(', ')}] for '${item.expr}', got '${res.errorCode}' (${res.error})`
    );
  }

  // Euclidean modulo properties over negative, zero, positive values
  assert.equal(euclideanModulo(-3, 2), 1);
  assert.equal(euclideanModulo(-2, 2), 0);
  assert.equal(euclideanModulo(-1, 2), 1);
  assert.equal(euclideanModulo(0, 2), 0);
  assert.equal(euclideanModulo(7, 3), 1);
  assert.equal(euclideanModulo(-7, 3), 2);
  assert.equal(euclideanModulo(7, -3), 1);
  assert.equal(euclideanModulo(-7, -3), 2);
  assert.throws(() => euclideanModulo(5, 0), /Modulo by zero/);

  // Angle unit metadata classification
  assert.equal(parseAngleUnitMetadata('rad'), 'rad');
  assert.equal(parseAngleUnitMetadata('radians'), 'rad');
  assert.equal(parseAngleUnitMetadata('deg'), 'deg');
  assert.equal(parseAngleUnitMetadata('degrees'), 'deg');
  assert.equal(parseAngleUnitMetadata('°'), 'deg');
  assert.equal(parseAngleUnitMetadata('^{\\circ}'), 'deg');
  assert.equal(parseAngleUnitMetadata('dimensionless'), 'dimensionless');
  assert.equal(parseAngleUnitMetadata(''), 'unspecified');
  assert.equal(parseAngleUnitMetadata('m/s'), 'ambiguous');

  // Verify nested trig: sin(cos(theta)) with theta in deg — outer sin receives dimensionless cos(theta),
  // so without explicit angleUnit for outer sin it MUST reject as ambiguous, while with angleUnit='rad' it succeeds!
  const nestedAmbig = evaluateFpg11Arith('sin(cos(theta))', {
    variables: { theta: 60 },
    variableUnits: { theta: 'deg' },
  });
  assert.equal(nestedAmbig.ok, false);
  assert.equal(nestedAmbig.errorCode, 'FPG_AMBIGUOUS_ANGLE_UNIT');

  const nestedExplicit = evaluateFpg11Arith('sin(cos(theta))', {
    variables: { theta: 60 },
    variableUnits: { theta: 'deg' },
    angleUnit: 'rad',
  });
  assert.equal(nestedExplicit.ok, true);
  assert.ok(Math.abs((nestedExplicit.value ?? 0) - Math.sin(0.5)) < 1e-12);

  // Check arithmetic-only parser rejects empty & boolean operators cleanly
  assert.equal(parseFpg11ArithExpression('').errorCode, 'FPG_EMPTY');
  assert.equal(parseFpg11ArithExpression('x > 0').valid, false);

  // Undefined variable & NaN input rejection
  const undefVar = evaluateFpg11Expression("a'_n > 0", { variables: {} });
  assert.equal(undefVar.ok, false);
  assert.equal(undefVar.errorCode, 'FPG_UNDEFINED_VARIABLE');

  const nanInput = evaluateFpg11Expression('x > 0', { variables: { x: Number.NaN } });
  assert.equal(nanInput.ok, false);
  assert.equal(nanInput.errorCode, 'FPG_NON_FINITE_RESULT');
});

/* ========================================================================== */
/* 7. Workbook Importer Integration with Real v1.2.0 Master Template Clones   */
/* ========================================================================== */

test('7. v1.2.0 workbook importer accepts FPG-1.1 trig, modulo, and prime expressions and audits angle units', async () => {
  // 7a. Valid FPG-1.1 expressions across FormulaConstraints & DistractorRules:
  // Master template Variables rows for FRM_MATH_S01_001:
  //   row 2 = x, row 3 = a, row 4 = b, row 5 = c; column C = symbol_latex, column H = units.
  // FormulaConstraints row 2: column D = target_symbol_latex, column H = machine_expression.
  const validFpg11Buf = await cloneMasterXlsxWithCellEdits([
    { sheetName: 'Variables', cellRef: 'H3', value: 'deg' },
    { sheetName: 'Variables', cellRef: 'C5', value: "a'_{n}" },
    {
      sheetName: 'FormulaConstraints',
      cellRef: 'D2',
      value: "a'_n",
    },
    {
      sheetName: 'FormulaConstraints',
      cellRef: 'H2',
      value: "cos(a) != 0 && tan(a) >= 0 && b % 2 == 0 && a'_n != 0",
    },
    {
      sheetName: 'DistractorRules',
      cellRef: 'O2',
      value: "(b + 1) % 2 == 1 && sin(a) > 0",
    },
  ]);

  const parsedValid = await parseAndValidateV120Workbook(validFpg11Buf, 'valid_fpg11.xlsx');
  const fpgErrors = parsedValid.validation.blockingErrors.filter((e) =>
    e.code.startsWith('FPG_')
  );
  assert.equal(
    fpgErrors.length,
    0,
    `Expected 0 FPG blocking errors, got: ${JSON.stringify(fpgErrors)}`
  );

  // Confirm prime-notation symbol matching suppressed LATEX_SYMBOL_UNDECLARED for a'_n <-> a'_{n}
  const undeclaredSymWarnings = parsedValid.validation.warnings.filter(
    (w) =>
      w.sheet === 'FormulaConstraints' &&
      w.row === 2 &&
      (w.code === 'LATEX_SYMBOL_UNDECLARED' || w.code === 'FPG_UNDECLARED_VARIABLE')
  );
  assert.equal(
    undeclaredSymWarnings.length,
    0,
    `Prime-notated symbol a'_n should match Variables.symbol_latex a'_{n} without warning: ${JSON.stringify(undeclaredSymWarnings)}`
  );

  // Confirm NO ambiguous angle-unit warning when `a` has units='deg'
  const ambigWarningsValid = parsedValid.validation.warnings.filter(
    (w) => w.code === 'FPG_AMBIGUOUS_ANGLE_UNIT'
  );
  assert.equal(ambigWarningsValid.length, 0);

  // 7b. Conflicting angle units ('deg' + 'rad') in the same trig call MUST produce blocking error
  const conflictingUnitsBuf = await cloneMasterXlsxWithCellEdits([
    { sheetName: 'Variables', cellRef: 'H3', value: 'deg' },
    { sheetName: 'Variables', cellRef: 'H4', value: 'rad' },
    {
      sheetName: 'FormulaConstraints',
      cellRef: 'H2',
      value: 'sin(a + b) > 0',
    },
  ]);
  const parsedConflict = await parseAndValidateV120Workbook(
    conflictingUnitsBuf,
    'conflict_units.xlsx'
  );
  assert.equal(parsedConflict.validation.status, 'FAIL');
  assert.ok(
    parsedConflict.validation.blockingErrors.some(
      (e) => e.sheet === 'FormulaConstraints' && e.code === 'FPG_CONFLICTING_ANGLE_UNITS'
    ),
    'Conflicting deg + rad in sin(a + b) must raise blocking error FPG_CONFLICTING_ANGLE_UNITS'
  );

  // 7c. Missing angle unit metadata on trig variable emits advisory warning (syntax valid, non-blocking)
  const unannotatedTrigBuf = await cloneMasterXlsxWithCellEdits([
    { sheetName: 'Variables', cellRef: 'H3', value: 'dimensionless' },
    {
      sheetName: 'FormulaConstraints',
      cellRef: 'H2',
      value: 'sin(a) > 0',
    },
  ]);
  const parsedUnannotated = await parseAndValidateV120Workbook(
    unannotatedTrigBuf,
    'unannotated_trig.xlsx'
  );
  assert.equal(
    parsedUnannotated.validation.blockingErrors.filter((e) => e.code.startsWith('FPG_')).length,
    0,
    'Valid FPG-1.1 trig syntax with unannotated unit should not be a syntax blocking error'
  );
  assert.ok(
    parsedUnannotated.validation.warnings.some(
      (w) => w.sheet === 'FormulaConstraints' && w.code === 'FPG_AMBIGUOUS_ANGLE_UNIT'
    ),
    'Unannotated trig angle variable must emit FPG_AMBIGUOUS_ANGLE_UNIT warning'
  );

  // Also test auditTrigAngleUnitsInAst directly
  const astRes = parseFpg11Expression('cos(alpha) != 0 && sin(alpha + beta) > 0');
  assert.ok(astRes.valid && astRes.ast);
  const audit = auditTrigAngleUnitsInAst(astRes.ast, [
    { symbol_latex: '\\alpha', units: 'deg' },
    { symbol_latex: '\\beta', units: 'rad' },
  ]);
  assert.equal(audit.conflictingErrors.length, 1);
  assert.equal(audit.ambiguousWarnings.length, 0);
});

/* ========================================================================== */
/* 8. Runtime Consumer Tests: FormulaDistractorEngine & buildExerciseItem     */
/* ========================================================================== */

test('8. Runtime distractor engine evaluates FPG-1.1 FormulaConstraints and DistractorRules guards', () => {
  const formulaId = 'FRM_TRIG_MOD_01';
  const rec: FormulaRecord = {
    id: formulaId,
    chapterId: 'CH_TRIG_01',
    relationalPackageId: 'PKG_TRIG_01',
    chapterNum: 3,
    chapter: 'Trigonometry & Series',
    unitGroup: 'Algebra & Trigonometry',
    topic: 'Trigonometric Identities',
    subject: 'Mathematics',
    name: 'Shifted Tangent Recurrence',
    latex: "a'_n = \\tan(\\theta) + 2n",
    lhs: "a'_n",
    rhs: '\\tan(\\theta) + 2n',
    conditions: 'cos(theta) != 0',
    bookPage: 42,
    pdfPage: 42,
    sourceFile: 'v1.2.0 Test Package',
    isShortcut: false,
    confidence: 1,
    verificationStatus: 'verified',
    mastery: createDefaultMasteryRecord(formulaId),
  };

  const emptyControlledValues = {
    subject: [],
    difficulty: [],
    recall_complexity: [],
    jee_relevance: [],
    formula_type: [],
    component_role: [],
    constraint_type: [],
    constraint_operator: [],
    variable_role: [],
    formula_relationship_type: [],
    concept_relationship_type: [],
    relationship_strength: [],
    keyword_type: [],
    mutation_type: [],
    mutation_operator: [],
    question_type: [],
    verification_status: [],
    validation_status: [],
    boolean_flag: [],
  };

  const pkg: RelationalChapterPackage = {
    chapterId: 'CH_TRIG_01',
    schemaVersion: '1.2.0',
    contentVersion: '1.0.0',
    subject: 'Mathematics',
    chapterName: 'Trigonometry & Series',
    sourceHandbook: 'Test Handbook',
    sourceFilename: 'trig_series_v120.xlsx',
    extractionDate: '2026-01-01',
    validationStatus: 'passed',
    publishState: 'published',
    idempotencyKey: 'PKG_TRIG_01',
    entityCounts: {
      Manifest: 0,
      ChapterRegistry: 0,
      Topics: 0,
      Concepts: 0,
      FormulaFamilies: 0,
      Formulas: 1,
      FormulaComponents: 0,
      FormulaConstraints: 2,
      Variables: 4,
      FormulaRelationships: 0,
      ConceptRelationships: 0,
      FormulaKeywords: 0,
      DistractorRules: 3,
    },
    publishedFormulaIds: [formulaId],
    updatedAtMs: Date.now(),
    dataset: {
      Manifest: [],
      ChapterRegistry: [],
      Topics: [],
      Concepts: [],
      FormulaFamilies: [],
      Formulas: [
        {
          formula_id: formulaId,
          chapter_id: 'CH_TRIG_01',
          topic_id: 'TOP_1',
          concept_id: 'CON_1',
          formula_family_id: 'FAM_1',
          formula_name: rec.name,
          canonical_latex: rec.latex,
          display_latex: rec.latex,
          verbal_form: rec.name,
          formula_type: 'identity',
          recall_cue: 'Tangent recurrence',
          applicability: 'JEE Main',
          conditions_summary: 'cos(theta) != 0',
          difficulty: 'jee_main',
          recall_complexity: 'medium',
          jee_relevance: 'high',
          source_page_start: 42,
          source_page_end: 42,
          verification_status: 'verified',
          is_active: 'TRUE',
          __rowNum: 2,
        },
      ],
      FormulaComponents: [],
      Variables: [
        {
          variable_id: 'VAR_1',
          formula_id: formulaId,
          symbol_latex: '\\theta',
          symbol_name: 'theta',
          definition: 'Angle',
          variable_role: 'independent',
          units: 'deg',
          domain: 'REAL',
          is_constant: 'FALSE',
          notes: '',
          __rowNum: 2,
        },
        {
          variable_id: 'VAR_2',
          formula_id: formulaId,
          symbol_latex: 'n',
          symbol_name: 'n',
          definition: 'Integer index',
          variable_role: 'parameter',
          units: 'dimensionless',
          domain: 'INT',
          is_constant: 'FALSE',
          notes: '',
          __rowNum: 3,
        },
        {
          variable_id: 'VAR_3',
          formula_id: formulaId,
          symbol_latex: "a'_{n}",
          symbol_name: 'a_prime_n',
          definition: 'Derivative sequence term',
          variable_role: 'dependent',
          units: 'dimensionless',
          domain: 'NON_ZERO_REAL',
          is_constant: 'FALSE',
          notes: '',
          __rowNum: 4,
        },
        {
          variable_id: 'VAR_4',
          formula_id: formulaId,
          symbol_latex: '\\alpha',
          symbol_name: 'alpha',
          definition: 'Unannotated angle',
          variable_role: 'independent',
          units: 'dimensionless',
          domain: 'REAL',
          is_constant: 'FALSE',
          notes: '',
          __rowNum: 5,
        },
      ],
      FormulaConstraints: [
        {
          constraint_id: 'CST_1',
          formula_id: formulaId,
          constraint_type: 'non_zero_denominator',
          target_symbol_latex: '\\theta',
          constraint_operator: 'neq',
          constraint_rhs_latex: '0',
          expression_latex: '\\cos(\\theta) \\neq 0',
          machine_expression: 'cos(theta) != 0',
          is_strict_validity: 'TRUE',
          explanation: 'Tangent requires non-zero cosine',
          is_active: 'TRUE',
          __rowNum: 2,
        },
        {
          constraint_id: 'CST_2',
          formula_id: formulaId,
          constraint_type: 'domain',
          target_symbol_latex: "a'_n",
          constraint_operator: 'neq',
          constraint_rhs_latex: '0',
          expression_latex: "a'_n \\neq 0",
          machine_expression: "a'_n != 0 && in_set(n, INT)",
          is_strict_validity: 'TRUE',
          explanation: 'Non-zero prime sequence term with integer index',
          is_active: 'TRUE',
          __rowNum: 3,
        },
      ],
      FormulaRelationships: [],
      ConceptRelationships: [],
      FormulaKeywords: [],
      DistractorRules: [
        // Rule 1: VALID FPG-1.1 trig + modulo + prime guard -> MUST PASS & produce relational distractor
        {
          distractor_rule_id: 'DR_VALID_FPG11',
          target_formula_id: formulaId,
          target_formula_family_id: 'FAM_1',
          target_component_id: '',
          mutation_type: 'sign_flip',
          generation_rule: 'Flip +2n to -2n',
          expected_misconception: 'Sign error on 2n term',
          mathematical_constraints: 'cos(theta) != 0 && tan(theta) > 0',
          applicable_question_types: 'recognition',
          verification_status: 'verified',
          is_active: 'TRUE',
          mutation_operator: 'change_operator',
          target_token_latex: '+ 2n',
          replacement_token_latex: '- 2n',
          constraint_guard_expr: "cos(theta) != 0 && tan(theta) > 0 && n % 2 == 1 && a'_n != 0",
          __rowNum: 2,
        },
        // Rule 2: UNSATISFIABLE modulo guard -> MUST BE REJECTED at runtime
        {
          distractor_rule_id: 'DR_UNSAT_MOD',
          target_formula_id: formulaId,
          target_formula_family_id: 'FAM_1',
          target_component_id: '',
          mutation_type: 'factor_swap',
          generation_rule: 'Double coefficient 2n -> 4n',
          expected_misconception: 'Doubled coefficient',
          mathematical_constraints: 'Unsatisfiable guard must be blocked',
          applicable_question_types: 'recognition',
          verification_status: 'verified',
          is_active: 'TRUE',
          mutation_operator: 'replace_token',
          target_token_latex: '2n',
          replacement_token_latex: '4n',
          constraint_guard_expr: 'n % 2 == 0 && n % 2 == 1',
          __rowNum: 3,
        },
        // Rule 3: AMBIGUOUS angle unit (`alpha` is dimensionless, not deg/rad) -> MUST BE REJECTED at runtime
        {
          distractor_rule_id: 'DR_AMBIG_ANGLE',
          target_formula_id: formulaId,
          target_formula_family_id: 'FAM_1',
          target_component_id: '',
          mutation_type: 'trig_function_swap',
          generation_rule: 'Swap tan for sin',
          expected_misconception: 'Trig function confusion',
          mathematical_constraints: 'Ambiguous unit must be rejected at runtime',
          applicable_question_types: 'recognition',
          verification_status: 'verified',
          is_active: 'TRUE',
          mutation_operator: 'swap_trig',
          target_token_latex: '\\tan',
          replacement_token_latex: '\\sin',
          constraint_guard_expr: 'sin(alpha) > 0',
          __rowNum: 4,
        },
      ],
      ControlledValues: emptyControlledValues,
    },
  };

  // Verify witness synthesis respects FPG-1.1 FormulaConstraints
  const witnesses = synthesizeDomainWitnessBindings(
    pkg.dataset.Variables,
    pkg.dataset.FormulaConstraints,
    ['theta', 'n', "a'_n", 'alpha']
  );
  assert.ok(witnesses.length > 0, 'Must synthesize valid domain witnesses satisfying FPG-1.1 constraints');

  // Verify relational distractor builder accepts valid rule & rejects unsatisfiable + ambiguous rules
  const relBuild = buildRelationalRuleDistractorCandidates(rec, [pkg], {
    mode: 'recognition',
    canonicalCorrect: rec.latex,
    rhsLatex: rec.rhs,
    isFullEquation: true,
  });
  assert.equal(relBuild.candidates.length, 1);
  assert.equal(relBuild.candidates[0].ruleId, 'DR_VALID_FPG11');
  assert.equal(relBuild.candidates[0].latex, "a'_n = \\tan(\\theta) - 2n");
  assert.equal(relBuild.rejectedRules.length, 2);
  assert.ok(relBuild.rejectedRules.some((r) => r.ruleId === 'DR_UNSAT_MOD'));
  assert.ok(
    relBuild.rejectedRules.some(
      (r) => r.ruleId === 'DR_AMBIG_ANGLE' && r.errorCode === 'FPG_AMBIGUOUS_ANGLE_UNIT'
    )
  );

  // Verify FormulaDistractorEngine incorporates the validated FPG-1.1 relational distractor
  const gen = FormulaDistractorEngine.generateDistractorsForRecord(rec, {
    mode: 'recognition',
    targetAnswer: rec.latex,
    count: 3,
    relationalPackages: [pkg],
  });
  assert.ok(
    gen.selectedDistractors.some((d) => d.candidateId === 'rel-DR_VALID_FPG11'),
    'Validated FPG-1.1 relational distractor must appear in selectedDistractors'
  );
  assert.ok(
    gen.rejectedCandidates.some((r) => r.candidateId === 'rel-DR_AMBIG_ANGLE'),
    'Ambiguous angle-unit relational rule must appear in rejectedCandidates'
  );

  // Verify buildExerciseItem wires relationalPackages end-to-end
  const ex = buildExerciseItem(rec, 'recognition', false, undefined, [pkg]);
  assert.equal(ex.interactionMode, 'options');
  assert.ok(
    ex.options && ex.options.includes("a'_n = \\tan(\\theta) - 2n"),
    'buildExerciseItem must surface the FPG-1.1-validated relational distractor in quiz options'
  );
});
