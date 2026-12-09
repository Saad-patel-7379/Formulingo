import type {
  FormulaRecord,
  FractionalBlankFormat,
  FractionalQuestionSpec,
  PracticeMode,
  QuestionInteractionMode,
} from '../types/formula';
import {
  generateContextualTileDistractors,
  segmentFormulaIntoTiles,
  shuffleTileBankDeterministic,
} from './formulaTileSegmenter';
import { MathValidator } from './mathValidator';

export interface ParsedFractionCandidate {
  lhsLatex: string;
  prefixLatex: string;
  numeratorLatex: string;
  denominatorLatex: string;
  suffixLatex: string;
  fullRhsLatex: string;
  fullEquationLatex: string;
}

const FRAC_CMDS = ['\\frac', '\\dfrac', '\\tfrac', '\\cfrac'];

/**
 * Reads a balanced `{...}` block starting at `pos` (where `str[pos] === '{'`).
 * Returns `[innerContentWithoutOuterBraces, nextPosAfterClosingBrace]`.
 */
function readBalancedBraceInner(str: string, pos: number): [string, number] | null {
  let i = pos;
  while (i < str.length && /\s/.test(str[i])) i++;
  if (i >= str.length || str[i] !== '{') return null;

  const contentStart = i + 1;
  let depth = 0;
  while (i < str.length) {
    const ch = str[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return [str.slice(contentStart, i).trim(), i + 1];
      }
    }
    i++;
  }
  return null;
}

interface RawFractionSpan {
  cmd: string;
  start: number;
  end: number;
  numerator: string;
  denominator: string;
  score: number;
}

/**
 * Scans an expression at top level (not inside `\left(...\right)` or nested braces)
 * for `\frac{num}{den}` spans and scores them by algebraic richness.
 */
function findTopLevelFractionsInSegment(segmentLatex: string): RawFractionSpan[] {
  const str = String(segmentLatex || '').trim();
  const spans: RawFractionSpan[] = [];
  let i = 0;
  let braceDepth = 0;
  let parenDepth = 0;

  while (i < str.length) {
    if (str.startsWith('\\left', i) && !/[a-zA-Z]/.test(str[i + 5] || '')) {
      parenDepth++;
      i += 5;
      continue;
    }
    if (str.startsWith('\\right', i) && !/[a-zA-Z]/.test(str[i + 6] || '')) {
      parenDepth = Math.max(0, parenDepth - 1);
      i += 6;
      continue;
    }

    const ch = str[i];
    if (ch === '{') {
      braceDepth++;
      i++;
      continue;
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      i++;
      continue;
    }
    if (ch === '(' || ch === '[') {
      parenDepth++;
      i++;
      continue;
    }
    if (ch === ')' || ch === ']') {
      parenDepth = Math.max(0, parenDepth - 1);
      i++;
      continue;
    }

    if (braceDepth === 0 && parenDepth === 0 && ch === '\\') {
      let matchedCmd = '';
      for (const cmd of FRAC_CMDS) {
        if (str.startsWith(cmd, i) && !/[a-zA-Z]/.test(str[i + cmd.length] || '')) {
          matchedCmd = cmd;
          break;
        }
      }
      if (matchedCmd) {
        const numRes = readBalancedBraceInner(str, i + matchedCmd.length);
        if (numRes) {
          const [num, afterNum] = numRes;
          const denRes = readBalancedBraceInner(str, afterNum);
          if (denRes) {
            const [den, afterDen] = denRes;
            if (num.length > 0 && den.length > 0) {
              // Score algebraic richness so `\frac{q_1 q_2}{r^2}` beats `\frac{1}{2}`
              const hasVarsNum = /[a-zA-Z\\]/.test(num);
              const hasVarsDen = /[a-zA-Z\\]/.test(den);
              const score =
                (hasVarsNum ? 10 : 1) +
                (hasVarsDen ? 10 : 1) +
                Math.min(20, num.length + den.length);
              spans.push({
                cmd: matchedCmd,
                start: i,
                end: afterDen,
                numerator: num,
                denominator: den,
                score,
              });
              i = afterDen;
              continue;
            }
          }
        }
      }
    }
    i++;
  }

  return spans;
}

/**
 * Inspects a formula record or LaTeX equation and extracts the best top-level
 * fractional structure (`lhsLatex`, `prefixLatex`, `numeratorLatex`, `denominatorLatex`, `suffixLatex`).
 * Returns `null` if the formula does not contain a suitable top-level fraction.
 */
export function extractFractionalStructure(
  recOrLatex: FormulaRecord | string,
  lhsFallback = ''
): ParsedFractionCandidate | null {
  const fullLatex =
    typeof recOrLatex === 'string' ? recOrLatex.trim() : String(recOrLatex.latex || '').trim();
  const explicitLhs =
    typeof recOrLatex === 'string'
      ? lhsFallback.trim()
      : String(recOrLatex.lhs || lhsFallback || '').trim();

  if (!fullLatex) return null;

  // Split by top-level `=` to handle both standard `LHS = RHS` and chained `LHS = MID = RHS`
  const eqParts = MathValidator.splitTopLevelEquals(fullLatex);
  const lhsLatex = explicitLhs || (eqParts.length > 1 ? eqParts[0].trim() : '');
  const rhsCandidates = eqParts.length > 1 ? eqParts.slice(1) : [fullLatex];

  let bestCandidate: ParsedFractionCandidate | null = null;
  let bestScore = -1;

  for (const seg of rhsCandidates) {
    // Strip trailing clause conditions like `, \quad n \in \mathbb{N}` when checking the mathematical segment
    const cleanSeg = seg.trim();
    const spans = findTopLevelFractionsInSegment(cleanSeg);
    if (spans.length === 0) continue;

    // Pick highest-scoring fraction span in this equality component
    const topSpan = [...spans].sort((a, b) => b.score - a.score)[0];
    if (topSpan.score > bestScore) {
      bestScore = topSpan.score;
      const prefixLatex = cleanSeg.slice(0, topSpan.start).trim();
      const suffixLatex = cleanSeg.slice(topSpan.end).trim();
      bestCandidate = {
        lhsLatex: lhsLatex || 'f(x)',
        prefixLatex,
        numeratorLatex: topSpan.numerator,
        denominatorLatex: topSpan.denominator,
        suffixLatex,
        fullRhsLatex: cleanSeg,
        fullEquationLatex: lhsLatex ? `${lhsLatex} = ${cleanSeg}` : cleanSeg,
      };
    }
  }

  return bestCandidate;
}

let fractionalFormatRotationCounter = 0;

export function resetFractionalFormatRotation(): void {
  fractionalFormatRotationCounter = 0;
}

/**
 * Selects which of the three fractional blank formats (`fill_numerator`, `fill_denominator`, `fill_both`)
 * is most appropriate for a given fractional candidate and FSRS mastery level.
 */
export function chooseFractionalBlankFormat(
  candidate: ParsedFractionCandidate,
  masteryEstimate = 0,
  preferredFormat?: FractionalBlankFormat | null
): FractionalBlankFormat {
  if (preferredFormat) return preferredFormat;

  const num = candidate.numeratorLatex.trim();
  const den = candidate.denominatorLatex.trim();

  const numIsTrivialConstant = /^[0-9]$/.test(num);
  const denIsTrivialConstant = /^[0-9]$/.test(den);

  if (numIsTrivialConstant && !denIsTrivialConstant) {
    // e.g. \frac{1}{4\pi\varepsilon_0} -> don't just ask for "1" alone; ask denominator or both
    const pick = fractionalFormatRotationCounter % 2 === 0 ? 'fill_denominator' : 'fill_both';
    fractionalFormatRotationCounter++;
    return pick;
  }

  if (denIsTrivialConstant && !numIsTrivialConstant && num.length >= 4) {
    // e.g. \frac{n(n+1)(2n+1)}{6} -> prefer numerator or both
    const pick = fractionalFormatRotationCounter % 2 === 0 ? 'fill_numerator' : 'fill_both';
    fractionalFormatRotationCounter++;
    return pick;
  }

  // When mastery is high (>= 60%), weight slightly more toward `fill_both`, while rotating all 3 formats
  const formats: FractionalBlankFormat[] =
    masteryEstimate >= 60
      ? ['fill_both', 'fill_numerator', 'fill_denominator']
      : ['fill_numerator', 'fill_denominator', 'fill_both'];

  const chosen = formats[fractionalFormatRotationCounter % formats.length];
  fractionalFormatRotationCounter++;
  return chosen;
}

/**
 * Builds a complete `FractionalQuestionSpec` for a formula record if it contains a top-level fraction.
 */
export function buildFractionalQuestionSpec(
  rec: FormulaRecord,
  preferredFormat?: FractionalBlankFormat | null
): FractionalQuestionSpec | null {
  const candidate = extractFractionalStructure(rec);
  if (!candidate) return null;

  const masteryEst = rec.mastery?.masteryEstimate || 0;
  const format = chooseFractionalBlankFormat(candidate, masteryEst, preferredFormat);

  const numSeg = segmentFormulaIntoTiles(candidate.numeratorLatex);
  const denSeg = segmentFormulaIntoTiles(candidate.denominatorLatex);

  const filterNonEquivalentDistractors = (
    solutionTiles: string[],
    distractors: string[],
    targetLatex: string
  ): string[] => {
    const filtered: string[] = [];
    for (const d of distractors) {
      // If the solution is a single tile, ensure a distractor tile is not mathematically equivalent to the target
      if (solutionTiles.length === 1 && MathValidator.validateTilerAnswer(d, targetLatex)) {
        continue;
      }
      filtered.push(d);
    }
    return filtered;
  };

  const numDistractorsRaw = generateContextualTileDistractors(
    numSeg.solutionTiles,
    3,
    denSeg.solutionTiles
  );
  const numDistractors = filterNonEquivalentDistractors(
    numSeg.solutionTiles,
    numDistractorsRaw,
    candidate.numeratorLatex
  );
  const numeratorTokens = shuffleTileBankDeterministic(
    [...numSeg.solutionTiles, ...(numDistractors.length >= 2 ? numDistractors : numSeg.distractorTiles)],
    `${rec.id}:num:${candidate.numeratorLatex}`
  );

  const denDistractorsRaw = generateContextualTileDistractors(
    denSeg.solutionTiles,
    3,
    numSeg.solutionTiles
  );
  const denDistractors = filterNonEquivalentDistractors(
    denSeg.solutionTiles,
    denDistractorsRaw,
    candidate.denominatorLatex
  );
  const denominatorTokens = shuffleTileBankDeterministic(
    [...denSeg.solutionTiles, ...(denDistractors.length >= 2 ? denDistractors : denSeg.distractorTiles)],
    `${rec.id}:den:${candidate.denominatorLatex}`
  );

  // Build combined token bank for `fill_both` preserving exact duplicate multiplicities
  // across BOTH numerator and denominator!
  const allSolutionTiles = [...numSeg.solutionTiles, ...denSeg.solutionTiles];
  const combinedDistractors = generateContextualTileDistractors(allSolutionTiles, 3);
  const combinedTokens = shuffleTileBankDeterministic(
    [...allSolutionTiles, ...combinedDistractors],
    `${rec.id}:${candidate.numeratorLatex}/${candidate.denominatorLatex}`
  );

  return {
    format,
    lhsLatex: candidate.lhsLatex,
    prefixLatex: candidate.prefixLatex,
    numeratorLatex: candidate.numeratorLatex,
    denominatorLatex: candidate.denominatorLatex,
    suffixLatex: candidate.suffixLatex,
    numeratorTokens,
    denominatorTokens,
    combinedTokens,
  };
}

/**
 * Composes the full RHS LaTeX string from a `FractionalQuestionSpec` and the user's
 * current numerator and/or denominator answers.
 */
export function composeFractionalRhsLatex(
  spec: FractionalQuestionSpec,
  userNumerator: string,
  userDenominator: string
): string {
  const num =
    spec.format === 'fill_denominator'
      ? spec.numeratorLatex
      : String(userNumerator || '').trim();
  const den =
    spec.format === 'fill_numerator'
      ? spec.denominatorLatex
      : String(userDenominator || '').trim();

  if (spec.format === 'fill_numerator' && !num) return '';
  if (spec.format === 'fill_denominator' && !den) return '';
  if (spec.format === 'fill_both' && (!num || !den)) return '';

  const pre = spec.prefixLatex ? `${spec.prefixLatex} ` : '';
  const suf = spec.suffixLatex ? ` ${spec.suffixLatex}` : '';
  return `${pre}\\frac{${num}}{${den}}${suf}`.trim();
}

/**
 * Parses a composed fractional LaTeX string (or `num|||den` pair) back into
 * `{ numerator: string, denominator: string }`.
 */
export function parseUserFractionalAnswer(
  rawAnswer: string,
  spec: FractionalQuestionSpec
): { numerator: string; denominator: string } {
  const trimmed = String(rawAnswer || '').trim();
  if (!trimmed) {
    return {
      numerator: spec.format === 'fill_denominator' ? spec.numeratorLatex : '',
      denominator: spec.format === 'fill_numerator' ? spec.denominatorLatex : '',
    };
  }

  // Check if encoded or if it contains \frac{...}{...}
  const spans = findTopLevelFractionsInSegment(trimmed);
  if (spans.length > 0) {
    const targetSpan = spans[spans.length - 1];
    return {
      numerator:
        spec.format === 'fill_denominator' ? spec.numeratorLatex : targetSpan.numerator,
      denominator:
        spec.format === 'fill_numerator' ? spec.denominatorLatex : targetSpan.denominator,
    };
  }

  // If user answered a single part in fill_numerator or fill_denominator
  if (spec.format === 'fill_numerator') {
    return { numerator: trimmed, denominator: spec.denominatorLatex };
  }
  if (spec.format === 'fill_denominator') {
    return { numerator: spec.numeratorLatex, denominator: trimmed };
  }

  return { numerator: trimmed, denominator: '' };
}

/**
 * Validates the user's numerator and denominator answers against a `FractionalQuestionSpec`.
 */
export function validateFractionalAnswer(
  spec: FractionalQuestionSpec,
  userNumerator: string,
  userDenominator: string,
  rec?: FormulaRecord
): boolean {
  const cleanNum = String(userNumerator || '').trim();
  const cleanDen = String(userDenominator || '').trim();

  if (spec.format === 'fill_numerator') {
    if (!cleanNum) return false;
    return MathValidator.validateTilerAnswer(cleanNum, spec.numeratorLatex);
  }

  if (spec.format === 'fill_denominator') {
    if (!cleanDen) return false;
    return MathValidator.validateTilerAnswer(cleanDen, spec.denominatorLatex);
  }

  // fill_both: both numerator and denominator must independently match the expected fraction parts
  if (!cleanNum || !cleanDen) return false;
  const partsMatch =
    MathValidator.validateTilerAnswer(cleanNum, spec.numeratorLatex) &&
    MathValidator.validateTilerAnswer(cleanDen, spec.denominatorLatex);
  if (partsMatch) return true;

  // Also check if the record has another chained fractional component (e.g. A = \frac{n1}{d1} = \frac{n2}{d2})
  if (rec?.latex) {
    const eqParts = MathValidator.splitTopLevelEquals(rec.latex);
    for (const seg of eqParts.slice(1)) {
      const spans = findTopLevelFractionsInSegment(seg);
      for (const sp of spans) {
        if (
          MathValidator.validateTilerAnswer(cleanNum, sp.numerator) &&
          MathValidator.validateTilerAnswer(cleanDen, sp.denominator)
        ) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Determines the mutually exclusive `QuestionInteractionMode` (`'options' | 'tiler'`)
 * for a given practice mode and formula record.
 *
 * Guarantees:
 * - Strictly two response formats exist across Formulingo: 'options' and 'tiler'.
 * - Never returns 'typer' or combines Options + Tiler.
 */
export function resolveExclusiveInteractionMode(
  modeOrParams:
    | PracticeMode
    | string
    | {
        mode: PracticeMode | string;
        hasOptions?: boolean;
        hasTokens?: boolean;
        hasFractionalSpec?: boolean;
      },
  hasValidOptions = false,
  hasFractionalSpec = false
): QuestionInteractionMode {
  const mode = typeof modeOrParams === 'object' ? modeOrParams.mode : modeOrParams;
  const validOpts =
    typeof modeOrParams === 'object' ? Boolean(modeOrParams.hasOptions) : hasValidOptions;
  const fracSpec =
    typeof modeOrParams === 'object'
      ? Boolean(modeOrParams.hasFractionalSpec)
      : hasFractionalSpec;

  if (mode === 'recognition' || mode === 'spot_error' || mode === 'transformation') {
    return validOpts ? 'options' : 'tiler';
  }

  if (mode === 'fill_blank') {
    if (fracSpec) {
      return 'tiler';
    }
    return validOpts ? 'options' : 'tiler';
  }

  if (mode === 'reverse_recall' || mode === 'complete_rhs' || mode === 'shortcut') {
    return 'tiler';
  }

  return validOpts ? 'options' : 'tiler';
}

