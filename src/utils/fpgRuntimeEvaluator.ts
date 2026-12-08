/**
 * Runtime FPG-1.1 Consumer for Formulingo Relational v1.2.0 Data
 *
 * Evaluates FormulaConstraints.machine_expression and DistractorRules.constraint_guard_expr
 * at runtime using the safe, deterministic, unit-aware FPG-1.1 evaluator (never eval/Function).
 */

import type { FormulaRecord } from '../types/formula';
import {
  evaluateFpg11Expression,
  normalizeLatexSymbolToFpgIdentifier,
  parseAngleUnitMetadata,
  parseFpg11Expression,
  type FpgAngleUnit,
  type FpgEvalErrorCode,
} from './fpg10Parser';
import type {
  RelationalChapterPackage,
  V120DistractorRuleRow,
  V120FormulaComponentRow,
  V120FormulaConstraintRow,
  V120VariableRow,
} from './v120Schema';

export interface FormulaConstraintEvalOutcome {
  constraintId: string;
  expression: string;
  isStrictValidity: boolean;
  ok: boolean;
  value?: boolean;
  errorCode?: FpgEvalErrorCode;
  error?: string;
}

export interface FormulaConstraintsEvalSummary {
  satisfied: boolean;
  allEvaluatedCleanly: boolean;
  results: FormulaConstraintEvalOutcome[];
}

export interface DistractorRuleGuardEvalOutcome {
  ruleId: string;
  expression: string;
  skipped: boolean;
  ok: boolean;
  value?: boolean;
  errorCode?: FpgEvalErrorCode;
  error?: string;
}

export interface RelationalDistractorDraft {
  candidateId: string;
  ruleId: string;
  latex: string;
  rhsLatex: string;
  strategy: string;
  category: string;
  description: string;
  basePlausibility: number;
  guardPassed: boolean;
}

export interface RelationalDistractorRejection {
  ruleId: string;
  reason: string;
  errorCode?: FpgEvalErrorCode;
}

export interface RelationalDistractorBuildResult {
  matchedFormulaId: string | null;
  constraintsCount: number;
  witnessBindings: Record<string, number>[];
  candidates: RelationalDistractorDraft[];
  rejectedRules: RelationalDistractorRejection[];
}

/**
 * Evaluates a formula's `FormulaConstraints` against a concrete variable binding using FPG-1.1.
 */
export function evaluateFormulaConstraints(
  constraints: V120FormulaConstraintRow[],
  variables: V120VariableRow[],
  bindings: Record<string, number>,
  options: {
    angleUnit?: FpgAngleUnit;
    variableUnits?: Record<string, string | FpgAngleUnit>;
    includeAdvisory?: boolean;
  } = {}
): FormulaConstraintsEvalSummary {
  const results: FormulaConstraintEvalOutcome[] = [];
  let satisfied = true;
  let allEvaluatedCleanly = true;

  for (const cst of constraints) {
    if (String(cst.is_active || 'TRUE').trim().toUpperCase() === 'FALSE') continue;
    const expr = String(cst.machine_expression || '').trim();
    if (!expr) continue;

    const isStrictValidity =
      String(cst.is_strict_validity || 'TRUE').trim().toUpperCase() !== 'FALSE';
    const isBlocking = options.includeAdvisory ? true : isStrictValidity;

    const outcome = evaluateFpg11Expression(expr, {
      variables: bindings,
      v120Variables: variables,
      variableUnits: options.variableUnits,
      angleUnit: options.angleUnit,
    });

    results.push({
      constraintId: cst.constraint_id,
      expression: expr,
      isStrictValidity,
      ok: outcome.ok,
      value: outcome.value,
      errorCode: outcome.errorCode,
      error: outcome.error,
    });

    if (!outcome.ok) {
      allEvaluatedCleanly = false;
      if (isBlocking) satisfied = false;
    } else if (outcome.value === false && isBlocking) {
      satisfied = false;
    }
  }

  return { satisfied, allEvaluatedCleanly, results };
}

/**
 * Evaluates a single `DistractorRules.constraint_guard_expr` against concrete bindings using FPG-1.1.
 */
export function evaluateDistractorRuleGuard(
  rule: Pick<V120DistractorRuleRow, 'distractor_rule_id' | 'constraint_guard_expr'>,
  variables: V120VariableRow[],
  bindings: Record<string, number>,
  options: {
    angleUnit?: FpgAngleUnit;
    variableUnits?: Record<string, string | FpgAngleUnit>;
  } = {}
): DistractorRuleGuardEvalOutcome {
  const expr = String(rule.constraint_guard_expr || '').trim();
  if (!expr) {
    return {
      ruleId: rule.distractor_rule_id,
      expression: '',
      skipped: true,
      ok: true,
      value: true,
    };
  }

  const outcome = evaluateFpg11Expression(expr, {
    variables: bindings,
    v120Variables: variables,
    variableUnits: options.variableUnits,
    angleUnit: options.angleUnit,
  });

  return {
    ruleId: rule.distractor_rule_id,
    expression: expr,
    skipped: false,
    ok: outcome.ok,
    value: outcome.value,
    errorCode: outcome.errorCode,
    error: outcome.error,
  };
}

function candidateSampleValuesForVariable(variable: V120VariableRow): number[] {
  const unitStatus = parseAngleUnitMetadata(variable.units);
  if (unitStatus === 'deg') {
    return [30, 45, 60, 120, 135, 150, 210, 300, 0];
  }
  if (unitStatus === 'rad') {
    return [Math.PI / 6, Math.PI / 4, Math.PI / 3, (2 * Math.PI) / 3, 0.5, 1.0, 2.0, 0];
  }

  const dom = String(variable.domain || '').trim().toUpperCase();
  if (dom.includes('NAT')) {
    return [1, 2, 3, 4, 5, 6];
  }
  if (dom.includes('INT')) {
    return [2, 3, 1, 4, -2, -1, 0, 5];
  }
  if (dom.includes('POS_REAL')) {
    return [2, 3, 0.5, 1.5, 4, 1];
  }
  if (dom.includes('NON_NEG_REAL')) {
    return [2, 3, 1, 0, 0.5, 4];
  }
  if (dom.includes('NON_ZERO_REAL')) {
    return [2, 3, -2, 1, -1, 0.5];
  }
  return [2, 3, 1, 4, -2, 0.5, 0];
}

/**
 * Deterministically synthesizes witness variable bindings that satisfy a formula's
 * `FormulaConstraints` under FPG-1.1, so runtime `DistractorRules.constraint_guard_expr`
 * predicates can be evaluated truthfully over valid domain points.
 */
export function synthesizeDomainWitnessBindings(
  variables: V120VariableRow[],
  constraints: V120FormulaConstraintRow[],
  extraIdentifiers: string[] = [],
  options: {
    angleUnit?: FpgAngleUnit;
    variableUnits?: Record<string, string | FpgAngleUnit>;
    maxWitnesses?: number;
  } = {}
): Record<string, number>[] {
  const maxWitnesses = options.maxWitnesses ?? 12;

  const varByNormName = new Map<string, V120VariableRow>();
  const orderedNames: string[] = [];
  const seenNames = new Set<string>();

  for (const v of variables) {
    const norm = normalizeLatexSymbolToFpgIdentifier(v.symbol_latex);
    const key = norm || String(v.symbol_latex || '').trim();
    if (!key || key === 'pi' || seenNames.has(key)) continue;
    seenNames.add(key);
    orderedNames.push(key);
    varByNormName.set(key, v);
  }

  for (const id of extraIdentifiers) {
    if (!id || id === 'pi' || seenNames.has(id)) continue;
    seenNames.add(id);
    orderedNames.push(id);
  }

  if (orderedNames.length === 0) {
    const emptyEval = evaluateFormulaConstraints(constraints, variables, {}, options);
    return emptyEval.satisfied ? [{}] : [];
  }

  const perVarPools: number[][] = orderedNames.map((name) => {
    const meta = varByNormName.get(name);
    return meta ? candidateSampleValuesForVariable(meta) : [2, 3, 1, 4, -2, 0.5, 0];
  });

  // Build deterministic candidate tuples:
  // 1) Diagonal sweeps across sample pools
  // 2) Cross-index offset sweeps so variables take distinct values (crucial for a != b, x != y)
  const candidates: Record<string, number>[] = [];
  const seenKey = new Set<string>();

  const pushTuple = (values: number[]) => {
    const sig = values.join(',');
    if (seenKey.has(sig)) return;
    seenKey.add(sig);
    const binding: Record<string, number> = {};
    for (let i = 0; i < orderedNames.length; i++) {
      binding[orderedNames[i]] = values[i];
    }
    candidates.push(binding);
  };

  const maxPoolLen = Math.max(...perVarPools.map((p) => p.length));
  for (let offset = 0; offset < maxPoolLen && candidates.length < 48; offset++) {
    // Distinct-index assignment
    pushTuple(perVarPools.map((pool, varIdx) => pool[(offset + varIdx) % pool.length]));
    // Uniform-index assignment
    pushTuple(perVarPools.map((pool) => pool[offset % pool.length]));
    // Reversed-index assignment
    pushTuple(perVarPools.map((pool, varIdx) => pool[(offset + pool.length - (varIdx % pool.length)) % pool.length]));
  }

  const validWitnesses: Record<string, number>[] = [];
  for (const binding of candidates) {
    if (validWitnesses.length >= maxWitnesses) break;
    const check = evaluateFormulaConstraints(constraints, variables, binding, options);
    if (check.satisfied) {
      validWitnesses.push(binding);
    }
  }

  return validWitnesses;
}

function replaceFirstOccurrence(source: string, target: string, replacement: string): string | null {
  if (!target || !source.includes(target)) return null;
  const idx = source.indexOf(target);
  return `${source.slice(0, idx)}${replacement}${source.slice(idx + target.length)}`;
}

function applyStructuredRuleMutation(
  canonicalFull: string,
  canonicalRhs: string,
  isFullEquation: boolean,
  rule: V120DistractorRuleRow,
  targetComponent?: V120FormulaComponentRow
): { latex: string; rhsLatex: string } | null {
  const targetTok = String(rule.target_token_latex || '').trim();
  const replTok = String(rule.replacement_token_latex || '').trim();
  if (!targetTok || !replTok || targetTok === replTok) return null;

  const baseExpr = isFullEquation ? canonicalFull : canonicalRhs;

  // Prefer component-scoped replacement when target_component_id matches a fragment in baseExpr
  if (targetComponent && targetComponent.component_latex) {
    const frag = String(targetComponent.component_latex).trim();
    if (frag && baseExpr.includes(frag)) {
      const mutatedFrag = replaceFirstOccurrence(frag, targetTok, replTok);
      if (mutatedFrag && mutatedFrag !== frag) {
        const mutatedFull = replaceFirstOccurrence(baseExpr, frag, mutatedFrag);
        if (mutatedFull && mutatedFull !== baseExpr) {
          const rhsOut = isFullEquation
            ? mutatedFull.includes('=')
              ? mutatedFull.slice(mutatedFull.indexOf('=') + 1).trim()
              : mutatedFull
            : mutatedFull;
          return { latex: mutatedFull, rhsLatex: rhsOut };
        }
      }
    }
  }

  const directMutated = replaceFirstOccurrence(baseExpr, targetTok, replTok);
  if (!directMutated || directMutated === baseExpr) return null;

  const rhsOut = isFullEquation
    ? directMutated.includes('=')
      ? directMutated.slice(directMutated.indexOf('=') + 1).trim()
      : directMutated
    : directMutated;

  return { latex: directMutated, rhsLatex: rhsOut };
}

function ruleMatchesMode(rule: V120DistractorRuleRow, mode: string): boolean {
  const qType = String(rule.applicable_question_types || '').trim().toLowerCase();
  if (!qType || qType === 'all' || qType === 'any') return true;
  const m = String(mode || '').trim().toLowerCase();
  if (qType === m) return true;
  if (m === 'recognition' && (qType === 'multiple_choice' || qType === 'mcq' || qType === 'formula_recognition')) {
    return true;
  }
  if (m === 'spot_error' && (qType === 'error_spotting' || qType === 'spot_the_error')) {
    return true;
  }
  if (m === 'fill_blank' && (qType === 'fill_in_blank' || qType === 'cloze')) {
    return true;
  }
  if (m === 'transformation' && (qType === 'algebraic_transformation' || qType === 'derivation')) {
    return true;
  }
  return false;
}

/**
 * Resolves relational v1.2.0 `FormulaConstraints` and `DistractorRules` for a formula
 * and evaluates every active rule's FPG-1.1 `constraint_guard_expr` at runtime.
 */
export function buildRelationalRuleDistractorCandidates(
  record: Partial<FormulaRecord>,
  relationalPackages: RelationalChapterPackage[] | undefined,
  options: {
    mode: string;
    canonicalCorrect: string;
    rhsLatex: string;
    isFullEquation: boolean;
    angleUnit?: FpgAngleUnit;
    witnessBindingsOverride?: Record<string, number>[];
  }
): RelationalDistractorBuildResult {
  if (!relationalPackages || relationalPackages.length === 0 || !record.id) {
    return {
      matchedFormulaId: null,
      constraintsCount: 0,
      witnessBindings: [],
      candidates: [],
      rejectedRules: [],
    };
  }

  // Locate matching relational chapter package
  let matchedPkg: RelationalChapterPackage | undefined;
  if (record.chapterId) {
    matchedPkg = relationalPackages.find((p) => p.chapterId === record.chapterId);
  }
  if (!matchedPkg && record.relationalPackageId) {
    matchedPkg = relationalPackages.find((p) => p.idempotencyKey === record.relationalPackageId);
  }
  if (!matchedPkg) {
    matchedPkg = relationalPackages.find((p) =>
      p.dataset.Formulas.some((f) => f.formula_id === record.id)
    );
  }
  if (!matchedPkg) {
    return {
      matchedFormulaId: null,
      constraintsCount: 0,
      witnessBindings: [],
      candidates: [],
      rejectedRules: [],
    };
  }

  const ds = matchedPkg.dataset;
  const formulaRow = ds.Formulas.find((f) => f.formula_id === record.id);
  if (!formulaRow) {
    return {
      matchedFormulaId: null,
      constraintsCount: 0,
      witnessBindings: [],
      candidates: [],
      rejectedRules: [],
    };
  }

  const variables = ds.Variables.filter((v) => v.formula_id === formulaRow.formula_id);
  const constraints = ds.FormulaConstraints.filter((c) => c.formula_id === formulaRow.formula_id);
  const componentsById = new Map<string, V120FormulaComponentRow>();
  for (const comp of ds.FormulaComponents) {
    if (comp.formula_id === formulaRow.formula_id) {
      componentsById.set(comp.component_id, comp);
    }
  }

  const matchingRules = ds.DistractorRules.filter((rule) => {
    if (String(rule.is_active || '').toUpperCase() === 'FALSE') return false;
    const matchesFormula = rule.target_formula_id === formulaRow.formula_id;
    const matchesFamily =
      !rule.target_formula_id &&
      Boolean(formulaRow.formula_family_id) &&
      rule.target_formula_family_id === formulaRow.formula_family_id;
    if (!matchesFormula && !matchesFamily) return false;
    return ruleMatchesMode(rule, options.mode);
  });

  if (matchingRules.length === 0) {
    return {
      matchedFormulaId: formulaRow.formula_id,
      constraintsCount: constraints.length,
      witnessBindings: [],
      candidates: [],
      rejectedRules: [],
    };
  }

  // Gather all FPG-1.1 identifiers referenced across constraints and matching rule guards
  const extraIdents: string[] = [];
  for (const cst of constraints) {
    if (cst.machine_expression) {
      const p = parseFpg11Expression(cst.machine_expression);
      if (p.valid) extraIdents.push(...p.identifiers);
    }
  }
  for (const rule of matchingRules) {
    if (rule.constraint_guard_expr) {
      const p = parseFpg11Expression(rule.constraint_guard_expr);
      if (p.valid) extraIdents.push(...p.identifiers);
    }
  }

  const witnessBindings =
    options.witnessBindingsOverride && options.witnessBindingsOverride.length > 0
      ? options.witnessBindingsOverride.filter(
          (b) =>
            evaluateFormulaConstraints(constraints, variables, b, {
              angleUnit: options.angleUnit,
            }).satisfied
        )
      : synthesizeDomainWitnessBindings(variables, constraints, extraIdents, {
          angleUnit: options.angleUnit,
        });

  const candidates: RelationalDistractorDraft[] = [];
  const rejectedRules: RelationalDistractorRejection[] = [];

  for (const rule of matchingRules) {
    const guardExpr = String(rule.constraint_guard_expr || '').trim();
    if (guardExpr) {
      const parsed = parseFpg11Expression(guardExpr);
      if (!parsed.valid) {
        rejectedRules.push({
          ruleId: rule.distractor_rule_id,
          reason: `Invalid FPG-1.1 constraint_guard_expr: ${parsed.error || 'parse error'}`,
          errorCode: parsed.errorCode,
        });
        continue;
      }

      if (witnessBindings.length === 0) {
        rejectedRules.push({
          ruleId: rule.distractor_rule_id,
          reason: 'No valid variable witness satisfies FormulaConstraints for guard evaluation.',
        });
        continue;
      }

      let passedAnyWitness = false;
      let lastErrorCode: FpgEvalErrorCode | undefined;
      let lastErrorMsg: string | undefined;

      for (const witness of witnessBindings) {
        const guardRes = evaluateDistractorRuleGuard(rule, variables, witness, {
          angleUnit: options.angleUnit,
        });
        if (guardRes.ok && guardRes.value === true) {
          passedAnyWitness = true;
          break;
        }
        if (!guardRes.ok) {
          lastErrorCode = guardRes.errorCode;
          lastErrorMsg = guardRes.error;
        }
      }

      if (!passedAnyWitness) {
        rejectedRules.push({
          ruleId: rule.distractor_rule_id,
          reason: lastErrorMsg
            ? `Guard evaluation failed: ${lastErrorMsg}`
            : `Guard '${guardExpr}' evaluated false across all valid domain witnesses.`,
          errorCode: lastErrorCode,
        });
        continue;
      }
    }

    const targetComp = rule.target_component_id
      ? componentsById.get(rule.target_component_id)
      : undefined;
    const mutated = applyStructuredRuleMutation(
      options.canonicalCorrect,
      options.rhsLatex,
      options.isFullEquation,
      rule,
      targetComp
    );
    if (!mutated) {
      rejectedRules.push({
        ruleId: rule.distractor_rule_id,
        reason: 'Structured mutation did not match or modify the formula expression.',
      });
      continue;
    }

    candidates.push({
      candidateId: `rel-${rule.distractor_rule_id}`,
      ruleId: rule.distractor_rule_id,
      latex: mutated.latex,
      rhsLatex: mutated.rhsLatex,
      strategy: `relational_${rule.mutation_type || 'rule'}`,
      category: 'R_relational_rule',
      description:
        rule.expected_misconception ||
        rule.generation_rule ||
        `Relational distractor rule ${rule.distractor_rule_id}`,
      basePlausibility: 95,
      guardPassed: true,
    });
  }

  return {
    matchedFormulaId: formulaRow.formula_id,
    constraintsCount: constraints.length,
    witnessBindings,
    candidates,
    rejectedRules,
  };
}
