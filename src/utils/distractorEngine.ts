import type {
  CustomTestQuestion,
  ExerciseItem,
  FormulaRecord,
  FractionalBlankFormat,
  OptionObject,
  PracticeMode,
} from '../types/formula';
import {
  buildFractionalQuestionSpec,
  composeFractionalRhsLatex,
} from './fractionalExerciseEngine';
import { segmentFormulaIntoTiles, shuffleTileBankDeterministic } from './formulaTileSegmenter';
import { isFormulaDue, isFormulaWeak, RECOGNITION_MODES, selectAdaptiveModeForFormula } from './fsrsEngine';
import { validateLatexSyntax } from './mathRenderer';
import { MathValidator } from './mathValidator';
import { storage } from './storageAdapter';
import { buildRelationalRuleDistractorCandidates } from './fpgRuntimeEvaluator';
import type { RelationalChapterPackage } from './v120Schema';

export interface DistractorCandidate {
  candidateId: string;
  latex: string;
  rhsLatex: string;
  strategy: string;
  category: string;
  description: string;
  basePlausibility: number;
  validationStatus?: string;
  plausibilityScore?: number;
}

export const QuestionRandomiser = {
  sessionTracker: {
    recentPositions: [] as number[],
    positionCounts: [0, 0, 0, 0],
    recentStrategies: [] as string[],
    questionCounter: 0,
    spotErrorVariantCounter: 0,
  },

  resetSessionTracker() {
    this.sessionTracker = {
      recentPositions: [],
      positionCounts: [0, 0, 0, 0],
      recentStrategies: [],
      questionCounter: 0,
      spotErrorVariantCounter: 0,
    };
  },

  recordUsedStrategies(strategies: string[]) {
    for (const st of strategies) {
      if (!st) continue;
      this.sessionTracker.recentStrategies.push(st);
      if (this.sessionTracker.recentStrategies.length > 9) {
        this.sessionTracker.recentStrategies.shift();
      }
    }
  },

  randomInt(maxExclusive: number): number {
    if (maxExclusive <= 1) return 0;
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      return buf[0] % maxExclusive;
    }
    return Math.floor(Math.random() * maxExclusive);
  },

  fisherYatesShuffle<T>(items: T[]): T[] {
    const arr = [...items];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = this.randomInt(i + 1);
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  },

  buildShuffledOptions(
    correctLatex: string,
    distractorCandidates: Array<string | DistractorCandidate>,
    formulaId = 'f',
    isTextOption = false
  ): { optionObjects: OptionObject[]; options: string[]; correctOptionId: string } {
    const cleanCorrect = String(correctLatex).trim();
    const isTextMode =
      isTextOption ||
      /^(?:Replace|Change|Reverse|Swap|Multiply|Divide|Invert|Correct|Formula is|No error)\b/i.test(
        cleanCorrect
      );

    const normalizeTextOpt = (str: string) =>
      str
        .replace(/\$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();

    const areOptionsDuplicate = (a: string, b: string): boolean => {
      if (isTextMode) {
        return normalizeTextOpt(a) === normalizeTextOpt(b);
      }
      return MathValidator.isEquivalent(a, b);
    };

    // Deduplicate distractors and ensure none is equivalent to correctLatex
    const uniqueDistractors: Array<{ latex: string; strategy: string; candidateId: string }> = [];
    for (let idx = 0; idx < distractorCandidates.length; idx++) {
      const d = distractorCandidates[idx];
      const dLatex = String(typeof d === 'string' ? d : d.latex).trim();
      if (!dLatex) continue;
      if (areOptionsDuplicate(dLatex, cleanCorrect)) continue;
      if (uniqueDistractors.some((u) => areOptionsDuplicate(u.latex, dLatex))) continue;
      uniqueDistractors.push({
        latex: dLatex,
        strategy: typeof d === 'string' ? 'distractor' : d.strategy || 'distractor',
        candidateId:
          typeof d === 'string' ? `${formulaId}_${idx}` : d.candidateId || `${formulaId}_${idx}`,
      });
    }

    const correctOptionId = `opt_correct_${formulaId}_${Date.now().toString(36)}_${this.randomInt(10000)}`;
    const optionObjects: OptionObject[] = [
      {
        optionId: correctOptionId,
        latex: cleanCorrect,
        isCorrect: true,
        strategy: 'canonical_correct',
      },
      ...uniqueDistractors.slice(0, 3).map((d) => ({
        optionId: `opt_dist_${d.candidateId}_${this.randomInt(10000)}`,
        latex: d.latex,
        isCorrect: false,
        strategy: d.strategy,
      })),
    ];

    if (optionObjects.length <= 1) {
      return { optionObjects, options: optionObjects.map((o) => o.latex), correctOptionId };
    }

    const nOpts = optionObjects.length;
    const recent = this.sessionTracker.recentPositions;
    const counts = this.sessionTracker.positionCounts;
    const lastPos = recent.length > 0 ? recent[recent.length - 1] : -1;

    let bestPerm: OptionObject[] = optionObjects;
    for (let attempt = 0; attempt < 12; attempt++) {
      const candidatePerm = this.fisherYatesShuffle(optionObjects);
      const cPos = candidatePerm.findIndex((o) => o.optionId === correctOptionId);
      bestPerm = candidatePerm;

      // Avoid repeating the exact same correct answer slot on consecutive questions
      if (nOpts > 1 && cPos === lastPos && attempt < 10) continue;

      if (nOpts === 4) {
        const minCount = Math.min(...counts);
        if (counts[cPos] - minCount >= 2 && attempt < 7) continue;
      }
      break;
    }

    let finalPos = bestPerm.findIndex((o) => o.optionId === correctOptionId);
    // Hard guarantee: never allow the correct answer to occupy the same position as the previous question when nOpts > 1
    if (nOpts > 1 && finalPos === lastPos) {
      // Pick the least-used slot different from lastPos
      const candidateSlots: number[] = [];
      for (let s = 0; s < nOpts; s++) {
        if (s !== lastPos) candidateSlots.push(s);
      }
      candidateSlots.sort((a, b) => (counts[a] || 0) - (counts[b] || 0));
      const minCandidateCount = counts[candidateSlots[0]] || 0;
      const bestSlots = candidateSlots.filter((s) => (counts[s] || 0) <= minCandidateCount + 1);
      const swapPos = bestSlots[this.randomInt(bestSlots.length)];
      [bestPerm[finalPos], bestPerm[swapPos]] = [bestPerm[swapPos], bestPerm[finalPos]];
      finalPos = swapPos;
    }

    if (finalPos >= 0 && finalPos < 4) {
      this.sessionTracker.positionCounts[finalPos]++;
      this.sessionTracker.recentPositions.push(finalPos);
      if (this.sessionTracker.recentPositions.length > 16) {
        this.sessionTracker.recentPositions.shift();
      }
    }
    this.sessionTracker.questionCounter++;

    return {
      optionObjects: bestPerm,
      options: bestPerm.map((o) => o.latex),
      correctOptionId,
    };
  },
};

export interface ParsedFormulaStructure {
  rawLatex: string;
  coreLatex: string;
  lhs: string;
  relOp: string;
  rhs: string;
  chainedComponents: string[];
  rhsComponents: string[];
  unitSuffix: string;
  isFullEquation: boolean;
  fractions: Array<{ num: string; den: string; start: number; end: number; fullMatch: string }>;
  signedTerms: Array<{ sign: string; body: string }>;
  factors: string[];
  symbols: string[];
}

export const FormulaDistractorEngine = {
  isBannedDummyDistractor(candLatex: string, targetLatex: string, rhsLatex = ''): boolean {
    if (!candLatex) return true;
    const raw = String(candLatex).trim();
    const norm = MathValidator.normalizeString(raw);
    const normTarget = MathValidator.normalizeString(targetLatex);
    const normRhs = MathValidator.normalizeString(rhsLatex || targetLatex);

    const targetIsDigit = /^[01]$|^-[1]$/.test(normTarget) || /^[01]$/.test(normRhs);
    if (!targetIsDigit && (norm === '0' || norm === '1' || norm === '-1')) return true;
    if (!targetIsDigit && /=0$|=1$|=-1$/.test(norm)) return true;

    const rhsPart = raw.includes('=') ? MathValidator.splitTopLevelEquals(raw).slice(1).join(' = ').trim() : raw;
    const cleanRhsTarget = (
      targetLatex.includes('=') ? MathValidator.splitTopLevelEquals(targetLatex).slice(1).join(' = ') : targetLatex
    ).trim();
    if (
      rhsPart === `-(${cleanRhsTarget})` ||
      rhsPart === `2(${cleanRhsTarget})` ||
      rhsPart === `\\frac{1}{2}(${cleanRhsTarget})`
    ) {
      return true;
    }
    return false;
  },

  readBalancedBrace(str: string, openBraceIdx: number): { content: string; endIdx: number } | null {
    if (str[openBraceIdx] !== '{') return null;
    let depth = 0;
    for (let i = openBraceIdx; i < str.length; i++) {
      if (str[i] === '{' && str[i - 1] !== '\\') depth++;
      else if (str[i] === '}' && str[i - 1] !== '\\') {
        depth--;
        if (depth === 0) {
          return { content: str.slice(openBraceIdx + 1, i), endIdx: i };
        }
      }
    }
    return null;
  },

  extractFractions(expr: string) {
    const fracs: Array<{ start: number; end: number; fullMatch: string; num: string; den: string }> = [];
    let idx = 0;
    while ((idx = expr.indexOf('\\frac', idx)) !== -1) {
      let p = idx + 5;
      while (p < expr.length && /\s/.test(expr[p])) p++;
      const numGroup = this.readBalancedBrace(expr, p);
      if (!numGroup) {
        idx += 5;
        continue;
      }
      let q = numGroup.endIdx + 1;
      while (q < expr.length && /\s/.test(expr[q])) q++;
      const denGroup = this.readBalancedBrace(expr, q);
      if (!denGroup) {
        idx += 5;
        continue;
      }
      fracs.push({
        start: idx,
        end: denGroup.endIdx + 1,
        fullMatch: expr.slice(idx, denGroup.endIdx + 1),
        num: numGroup.content.trim(),
        den: denGroup.content.trim(),
      });
      idx += 5;
    }
    return fracs;
  },

  splitTopLevelSignedTerms(expr: string) {
    const terms: Array<{ sign: string; body: string }> = [];
    let depth = 0;
    let cur = '';
    let sign = '+';
    for (let i = 0; i < expr.length; i++) {
      const ch = expr[i];
      if (ch === '{' || ch === '(' || ch === '[') depth++;
      else if (ch === '}' || ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
      if (depth === 0 && (ch === '+' || ch === '-') && i > 0 && !/[\^_*/=]/.test(expr[i - 1])) {
        if (cur.trim()) terms.push({ sign, body: cur.trim() });
        sign = ch;
        cur = '';
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) terms.push({ sign, body: cur.trim() });
    return terms;
  },

  splitTopLevelFactors(termStr: string): string[] {
    const s = String(termStr || '').trim();
    const factors: string[] = [];
    let i = 0;
    while (i < s.length) {
      while (i < s.length && (/\s/.test(s[i]) || s[i] === '*')) i++;
      if (i >= s.length) break;
      if (s.slice(i).startsWith('\\times') || s.slice(i).startsWith('\\cdot')) {
        i += s.slice(i).startsWith('\\times') ? 6 : 5;
        continue;
      }
      const start = i;
      if (s.slice(i).startsWith('\\frac')) {
        const fr = this.extractFractions(s.slice(i));
        if (fr.length > 0 && fr[0].start === 0) {
          i += fr[0].end;
          factors.push(s.slice(start, i).trim());
          continue;
        }
      }
      if (s[i] === '(' || s[i] === '[') {
        const closeCh = s[i] === '(' ? ')' : ']';
        let d = 0;
        while (i < s.length) {
          if (s[i] === s[start]) d++;
          else if (s[i] === closeCh) {
            d--;
            if (d === 0) {
              i++;
              break;
            }
          }
          i++;
        }
        if (i < s.length && s[i] === '^') {
          i++;
          if (s[i] === '{') {
            const bg = this.readBalancedBrace(s, i);
            if (bg) i = bg.endIdx + 1;
          } else if (i < s.length) i++;
        }
        factors.push(s.slice(start, i).trim());
        continue;
      }
      if (s[i] === '\\') {
        i++;
        while (i < s.length && /[a-zA-Z]/.test(s[i])) i++;
        if (s.slice(start, i) === '\\left') {
          factors.push(s.slice(start).trim());
          break;
        }
        if (i < s.length && s[i] === '{') {
          const bg = this.readBalancedBrace(s, i);
          if (bg) i = bg.endIdx + 1;
        }
      } else if (/[0-9.]/.test(s[i])) {
        while (i < s.length && /[0-9.]/.test(s[i])) i++;
      } else {
        i++;
      }
      while (i < s.length && (s[i] === '_' || s[i] === '^')) {
        i++;
        if (i < s.length && s[i] === '{') {
          const bg = this.readBalancedBrace(s, i);
          if (bg) i = bg.endIdx + 1;
        } else if (i < s.length && s[i] === '\\') {
          i++;
          while (i < s.length && /[a-zA-Z]/.test(s[i])) i++;
        } else if (i < s.length) {
          i++;
        }
      }
      let tok = s.slice(start, i).trim();
      if (tok === '\\Delta' && i < s.length) {
        while (i < s.length && /\s/.test(s[i])) i++;
        const symStart = i;
        if (i < s.length && /[A-Za-z]/.test(s[i])) {
          i++;
          while (i < s.length && (s[i] === '_' || s[i] === '^')) {
            i++;
            if (i < s.length && s[i] === '{') {
              const bg = this.readBalancedBrace(s, i);
              if (bg) i = bg.endIdx + 1;
            } else if (i < s.length) i++;
          }
          tok = `\\Delta ${s.slice(symStart, i).trim()}`;
        }
      }
      if (/^\\(?:log(?:_\{10\})?|ln|sin|cos|tan|cot|sec|csc)$/.test(tok) && i < s.length) {
        while (i < s.length && /\s/.test(s[i])) i++;
        const argStart = i;
        if (s.slice(i).startsWith('\\left(')) {
          const closeIdx = s.indexOf('\\right)', i);
          if (closeIdx !== -1) i = closeIdx + 7;
        } else if (s[i] === '(' || s[i] === '{') {
          const closeCh = s[i] === '(' ? ')' : '}';
          let d = 0;
          while (i < s.length) {
            if (s[i] === s[argStart]) d++;
            else if (s[i] === closeCh) {
              d--;
              if (d === 0) {
                i++;
                break;
              }
            }
            i++;
          }
        } else {
          while (i < s.length && !/\s/.test(s[i]) && s[i] !== '+' && s[i] !== '-') i++;
        }
        tok = `${tok} ${s.slice(argStart, i).trim()}`;
      }
      if (tok && tok !== '\\,' && tok !== '\\;') factors.push(tok);
    }
    return factors.filter(Boolean);
  },

  parseFormulaStructure(
    record: Partial<FormulaRecord>,
    targetExpr: string | null = null,
    isFullEquation = true
  ): ParsedFormulaStructure {
    const rawLatex = String(targetExpr || record.latex || '').trim();
    let unitSuffix = '';
    const coreLatex = rawLatex
      .replace(/(\\text\{\s*(?:eV\/atom|eV|J\/mol|kJ\/mol|g\/mol|mol\/L|atm|K|BM|s\^-1|\\AA)\s*\})$/, (m) => {
        unitSuffix = m;
        return '';
      })
      .trim();

    let lhs = '';
    let relOp = '=';
    let rhs = coreLatex;
    const eqParts = MathValidator.splitTopLevelEquals(coreLatex);

    if (eqParts.length >= 2 && isFullEquation) {
      lhs = eqParts[0].trim();
      relOp = '=';
      // Preserve ALL chained components (2nd, 3rd, 4th...) instead of truncating!
      rhs = eqParts.slice(1).join(' = ').trim();
    } else {
      const relMatch = coreLatex.match(
        /^(.*?)\s*(\\equiv|\\le|\\ge|\\leq|\\geq|\\Rightarrow|\\implies|\\iff|\\Leftrightarrow|\\propto|\\subseteq|\\subset)\s*(.+)$/
      );
      if (relMatch && isFullEquation) {
        lhs = relMatch[1].trim();
        relOp = relMatch[2].trim();
        rhs = relMatch[3].trim();
      } else if (!isFullEquation) {
        lhs = '';
        relOp = '';
        rhs = coreLatex;
      }
    }

    const rhsComponents = eqParts.length >= 2 && isFullEquation ? eqParts.slice(1) : MathValidator.splitTopLevelEquals(rhs);
    const fractions = this.extractFractions(rhs);
    const signedTerms = this.splitTopLevelSignedTerms(rhs);
    const factors = this.splitTopLevelFactors(rhs);

    const varRegex =
      /\\Delta\s*[A-Za-z](?:_\{?[A-Za-z0-9\\]+\}?)?|\[[A-Za-z0-9_]+\](?:_\{?[A-Za-z0-9]+\}?)?|(?:\\[a-zA-Z]+|[A-Za-z])(?:\^\\circ)?(?:_\{?[A-Za-z0-9\\]+\}?)?/g;
    const ignoredCmds = new Set([
      '\\frac',
      '\\sqrt',
      '\\left',
      '\\right',
      '\\text',
      '\\mathrm',
      '\\mathbf',
      '\\mathbb',
      '\\ln',
      '\\log',
      '\\sin',
      '\\cos',
      '\\tan',
      '\\cot',
      '\\sec',
      '\\csc',
      '\\exp',
      '\\lim',
      '\\sum',
      '\\int',
      '\\prod',
      '\\times',
      '\\cdot',
      '\\pm',
      '\\mp',
      '\\cup',
      '\\cap',
      '\\subset',
      '\\subseteq',
      '\\in',
      '\\to',
      '\\infty',
      '\\quad',
      '\\qquad',
      '\\begin',
      '\\end',
      '\\forall',
      '\\exists',
      '\\iff',
      '\\implies',
    ]);
    const rawSyms = rhs.match(varRegex) || [];
    const symbols: string[] = [];
    for (const sym of rawSyms) {
      const baseCmd = (sym.match(/^\\[a-zA-Z]+/) || [''])[0];
      if (baseCmd && ignoredCmds.has(baseCmd)) continue;
      if (!symbols.includes(sym)) symbols.push(sym);
    }

    return {
      rawLatex,
      coreLatex,
      lhs,
      relOp,
      rhs,
      chainedComponents: eqParts.length > 0 ? eqParts : [coreLatex],
      rhsComponents: rhsComponents.length > 0 ? rhsComponents : [rhs],
      unitSuffix,
      isFullEquation: Boolean(lhs && relOp),
      fractions,
      signedTerms,
      factors,
      symbols,
    };
  },

  assembleCandidate(
    parsed: ParsedFormulaStructure,
    mutatedRhs: string,
    mutatedRelOp: string | null = null
  ): string {
    const cleanRhs = String(mutatedRhs || '').trim();
    if (!cleanRhs) return '';
    const op = mutatedRelOp || parsed.relOp;
    if (parsed.isFullEquation && parsed.lhs) {
      return `${parsed.lhs} ${op} ${cleanRhs}${parsed.unitSuffix}`;
    }
    return `${cleanRhs}${parsed.unitSuffix}`;
  },

  /**
   * Mutates a single mathematical expression component using targeted JEE algebraic/calculus/trig misconceptions.
   */
  mutateSingleComponent(comp: string): Array<{ mutated: string; strategy: string; category: string; desc: string; score: number }> {
    const out: Array<{ mutated: string; strategy: string; category: string; desc: string; score: number }> = [];
    const s = comp.trim();
    if (!s) return out;

    // 1. Fraction numerator/denominator sign flip or inversion
    const fracs = this.extractFractions(s);
    for (const fr of fracs) {
      if (fr.den.includes('+') || fr.den.includes('-')) {
        const flippedDen = fr.den.replace(/[+-]/g, (m) => (m === '+' ? '-' : '+'));
        if (flippedDen !== fr.den) {
          out.push({
            mutated: s.slice(0, fr.start) + `\\frac{${fr.num}}{${flippedDen}}` + s.slice(fr.end),
            strategy: 'denominator_sign_misconception',
            category: 'A_algebraic',
            desc: `Flipped sign in denominator of ${fr.fullMatch}`,
            score: 96,
          });
        }
      }
      if (fr.num.includes('+') || fr.num.includes('-')) {
        const flippedNum = fr.num.replace(/[+-]/g, (m) => (m === '+' ? '-' : '+'));
        if (flippedNum !== fr.num) {
          out.push({
            mutated: s.slice(0, fr.start) + `\\frac{${flippedNum}}{${fr.den}}` + s.slice(fr.end),
            strategy: 'numerator_sign_misconception',
            category: 'A_algebraic',
            desc: `Flipped sign in numerator of ${fr.fullMatch}`,
            score: 95,
          });
        }
      }
      if (fr.num !== fr.den && fr.num !== '1') {
        out.push({
          mutated: s.slice(0, fr.start) + `\\frac{${fr.den}}{${fr.num}}` + s.slice(fr.end),
          strategy: 'fraction_inversion',
          category: 'A_algebraic',
          desc: `Inverted ratio ${fr.fullMatch}`,
          score: 94,
        });
      }
      if (fr.den === '2' || fr.den === '4' || fr.den === '6') {
        const altDen = fr.den === '2' ? '4' : fr.den === '4' ? '2' : '3';
        out.push({
          mutated: s.slice(0, fr.start) + `\\frac{${fr.num}}{${altDen}}` + s.slice(fr.end),
          strategy: 'coefficient_factor_confusion',
          category: 'A_algebraic',
          desc: `Changed denominator factor ${fr.den} to ${altDen}`,
          score: 92,
        });
      }
    }

    // 2. Top-level +/- sign reversal
    const terms = this.splitTopLevelSignedTerms(s);
    if (terms.length >= 2) {
      const t0 = terms[0];
      const t1 = terms[1];
      const flipped = t1.sign === '+' ? '-' : '+';
      const rest = terms
        .slice(2)
        .map((t) => `${t.sign} ${t.body}`)
        .join(' ');
      out.push({
        mutated: `${t0.sign === '-' ? '-' : ''}${t0.body} ${flipped} ${t1.body}${rest ? ' ' + rest : ''}`.trim(),
        strategy: 'sign_reversal_term',
        category: 'A_algebraic',
        desc: `Flipped sign between ${t0.body} and ${t1.body}`,
        score: 95,
      });
    }

    // 3. Trigonometric co-function swap
    if (/\\sin|\\cos/.test(s)) {
      out.push({
        mutated: s.replace(/\\sin|\\cos/g, (m) => (m === '\\sin' ? '\\cos' : '\\sin')),
        strategy: 'trig_cofunction_confusion',
        category: 'D_symbol',
        desc: 'Swapped \\sin and \\cos',
        score: 93,
      });
    }
    if (/\\tan|\\cot/.test(s)) {
      out.push({
        mutated: s.replace(/\\tan|\\cot/g, (m) => (m === '\\tan' ? '\\cot' : '\\tan')),
        strategy: 'trig_cofunction_confusion',
        category: 'D_symbol',
        desc: 'Swapped \\tan and \\cot',
        score: 93,
      });
    }

    // 4. Binomial / Factorial / Exponent mutations
    if (/\{\}\^\{2n\}C_n|\^\{2n\}C_n/.test(s)) {
      out.push({
        mutated: s.replace(/(\{\}\^\{2n\}C_n|\^\{2n\}C_n)/, '{}^{2n}C_{n-1}'),
        strategy: 'binomial_index_shift',
        category: 'C_combinatorics',
        desc: 'Shifted central binomial index n to n-1',
        score: 95,
      });
      out.push({
        mutated: s.replace(/(\{\}\^\{2n\}C_n|\^\{2n\}C_n)/, '{}^{n}C_{n/2}'),
        strategy: 'binomial_index_shift',
        category: 'C_combinatorics',
        desc: 'Confused upper index 2n with n',
        score: 93,
      });
    }
    if (/2\^\{n-1\}|2\^n|2\^\{2n-1\}|2\^\{2n\}/.test(s)) {
      const mutPow = s
        .replace(/2\^\{n-1\}/g, '2^n')
        .replace(/2\^\{2n-1\}/g, '2^{2n}');
      if (mutPow !== s) {
        out.push({
          mutated: mutPow,
          strategy: 'power_of_two_index_error',
          category: 'A_algebraic',
          desc: 'Off-by-one power of 2 exponent error',
          score: 95,
        });
      } else if (s.includes('2^n')) {
        out.push({
          mutated: s.replace(/2\^n/g, '2^{n-1}'),
          strategy: 'power_of_two_index_error',
          category: 'A_algebraic',
          desc: 'Replaced 2^n with 2^{n-1}',
          score: 95,
        });
      }
    }

    return out;
  },

  generateRawCandidates(
    record: Partial<FormulaRecord>,
    { targetExpr = null, isFullEquation = true }: { targetExpr?: string | null; isFullEquation?: boolean } = {}
  ) {
    const parsed = this.parseFormulaStructure(record, targetExpr, isFullEquation);
    const rhs = parsed.rhs;
    const candidates: DistractorCandidate[] = [];
    let seq = 1;

    const pushCand = (
      mutatedRhs: string,
      strategy: string,
      category: string,
      description: string,
      basePlausibility = 85,
      mutatedRelOp: string | null = null
    ) => {
      const fullExpr = this.assembleCandidate(parsed, mutatedRhs, mutatedRelOp);
      if (!fullExpr) return;
      candidates.push({
        candidateId: `${record.id || 'rec'}-cand-${seq++}`,
        latex: fullExpr,
        rhsLatex: String(mutatedRhs).trim(),
        strategy,
        category,
        description,
        basePlausibility,
      });
    };

    const curatedList = Array.isArray(record.distractors) ? record.distractors : [];
    for (const cur of curatedList) {
      const curParts = MathValidator.splitTopLevelEquals(cur);
      const curRhs = parsed.isFullEquation && curParts.length >= 2 ? curParts.slice(1).join(' = ').trim() : cur;
      const curFull = parsed.isFullEquation && curParts.length < 2 ? `${parsed.lhs} ${parsed.relOp} ${cur}` : cur;
      candidates.push({
        candidateId: `${record.id || 'rec'}-curated-${seq++}`,
        latex: curFull,
        rhsLatex: curRhs,
        strategy: 'curated_domain_misconception',
        category: 'E_curated',
        description: 'Curated candidate from formula record',
        basePlausibility: 94,
      });
    }

    // STRATEGY FAMILY 0: Multi-equality / Chained Equality Component Mutations (Requirement 4)
    // When a formula has 3+ components (A = B = C or A = B = C = D), mutate individual RHS components
    // while keeping the full chained structure intact!
    if (parsed.rhsComponents.length >= 2) {
      parsed.rhsComponents.forEach((comp, compIdx) => {
        const compMutations = this.mutateSingleComponent(comp);
        for (const m of compMutations.slice(0, 3)) {
          const nextRhsComps = [...parsed.rhsComponents];
          nextRhsComps[compIdx] = m.mutated;
          pushCand(
            nextRhsComps.join(' = '),
            `chained_${m.strategy}`,
            m.category,
            `In chained equality component ${compIdx + 2}: ${m.desc}`,
            m.score + 2
          );
        }
      });
    }

    // STRATEGY FAMILY 1: Fraction Inversion, Numerator/Denominator Sign Flips, and Factor Swaps
    parsed.fractions.forEach((fr, fIdx) => {
      if (fr.den.includes('+') || fr.den.includes('-')) {
        const flippedDen = fr.den.replace(/[+-]/g, (m) => (m === '+' ? '-' : '+'));
        if (flippedDen !== fr.den) {
          const mutated = rhs.slice(0, fr.start) + `\\frac{${fr.num}}{${flippedDen}}` + rhs.slice(fr.end);
          pushCand(
            mutated,
            'denominator_sign_misconception',
            'A_algebraic',
            `Flipped sign inside denominator of ${fr.fullMatch}`,
            96
          );
        }
      }
      if (fr.num.includes('+') || fr.num.includes('-')) {
        const flippedNum = fr.num.replace(/[+-]/g, (m) => (m === '+' ? '-' : '+'));
        if (flippedNum !== fr.num) {
          const mutated = rhs.slice(0, fr.start) + `\\frac{${flippedNum}}{${fr.den}}` + rhs.slice(fr.end);
          pushCand(
            mutated,
            'numerator_sign_misconception',
            'A_algebraic',
            `Flipped sign inside numerator of ${fr.fullMatch}`,
            95
          );
        }
      }
      if (fr.num !== fr.den && fr.num !== '1') {
        const invFrac = `\\frac{${fr.den}}{${fr.num}}`;
        const mutated = rhs.slice(0, fr.start) + invFrac + rhs.slice(fr.end);
        pushCand(mutated, 'fraction_inversion', 'A_algebraic', `Inverted ratio ${fr.fullMatch} to ${invFrac}`, 95);
      }
      if (fIdx === 0 && fr.start === 0 && fr.end === rhs.length) {
        const prodForm = fr.num === '1' ? fr.den : `${fr.num} \\cdot ${fr.den}`;
        pushCand(prodForm, 'factor_num_den_swap', 'A_algebraic', `Multiplied ${fr.num} and ${fr.den} instead of dividing`, 90);
        if (!fr.den.includes('^') && !fr.den.includes('+') && !fr.den.includes('-') && fr.den.length <= 16) {
          pushCand(`\\frac{${fr.num}}{${fr.den}^2}`, 'exponent_perturbation', 'A_algebraic', `Squared denominator ${fr.den}`, 91);
        }
        if (fr.num !== '1' && !fr.num.includes('^') && !fr.num.includes('+') && !fr.num.includes('-') && fr.num.length <= 16) {
          pushCand(`\\frac{${fr.num}^2}{${fr.den}}`, 'exponent_perturbation', 'A_algebraic', `Squared numerator ${fr.num}`, 88);
        }
      } else {
        if (fr.num === '1' && fr.den.length <= 12) {
          const flatFactor = rhs.slice(0, fr.start) + fr.den + rhs.slice(fr.end);
          pushCand(flatFactor, 'factor_num_den_swap', 'A_algebraic', `Replaced reciprocal with direct factor ${fr.den}`, 90);
        } else if (fr.num !== '1') {
          const prodSub = `(${fr.num} \\cdot ${fr.den})`;
          const mutated = rhs.slice(0, fr.start) + prodSub + rhs.slice(fr.end);
          pushCand(mutated, 'factor_num_den_swap', 'A_algebraic', `Multiplied ${fr.num} and ${fr.den} instead of dividing`, 89);
        }
      }
    });

    // STRATEGY FAMILY 2: Product Factor & Coefficient Mutations
    if (parsed.signedTerms.length === 1 && parsed.fractions.length === 0 && parsed.factors.length >= 2) {
      const facs = parsed.factors;
      const nF = facs.length;
      const numPart1 = facs.slice(0, nF - 1).join(' ');
      const denPart1 = facs[nF - 1];
      pushCand(`\\frac{${numPart1}}{${denPart1}}`, 'factor_num_den_swap', 'A_algebraic', `Divided by ${denPart1}`, 93);
      if (nF >= 3) {
        const numPart2 = [facs[0], ...facs.slice(2)].join(' ');
        const denPart2 = facs[1];
        pushCand(`\\frac{${numPart2}}{${denPart2}}`, 'factor_num_den_swap', 'A_algebraic', `Divided by ${denPart2}`, 91);
      }
      const lastFac = facs[nF - 1];
      if (!lastFac.includes('^') && /^[A-Za-z\\]/.test(lastFac)) {
        pushCand([...facs.slice(0, nF - 1), `${lastFac}^2`].join(' '), 'exponent_perturbation', 'A_algebraic', `Squared factor ${lastFac}`, 88);
      }
      if (/^[234]$/.test(facs[0])) {
        const omittedCoeff = facs.slice(1).join(' ');
        pushCand(omittedCoeff, 'omitted_leading_coefficient', 'A_algebraic', `Omitted leading coefficient ${facs[0]}`, 94);
        pushCand(
          `\\frac{1}{${facs[0]}} ${omittedCoeff}`,
          'reciprocal_leading_coefficient',
          'A_algebraic',
          `Used reciprocal coefficient 1/${facs[0]} instead of ${facs[0]}`,
          92
        );
      }
    }

    // STRATEGY FAMILY 3: Additive Sign Flips & Order Reversals
    if (parsed.signedTerms.length >= 2) {
      const t0 = parsed.signedTerms[0];
      const t1 = parsed.signedTerms[1];
      const flippedSign1 = t1.sign === '+' ? '-' : '+';
      const restTerms = parsed.signedTerms
        .slice(2)
        .map((t) => `${t.sign} ${t.body}`)
        .join(' ');
      const mutatedSum = `${t0.sign === '-' ? '-' : ''}${t0.body} ${flippedSign1} ${t1.body}${restTerms ? ' ' + restTerms : ''}`.trim();
      pushCand(mutatedSum, 'sign_reversal_term', 'A_algebraic', `Flipped sign between ${t0.body} and ${t1.body}`, 95);

      if (parsed.signedTerms.length === 2 && t0.sign === '+' && t1.sign === '-') {
        pushCand(`${t1.body} - ${t0.body}`, 'order_reversal_subtraction', 'A_algebraic', `Reversed subtraction order`, 92);
        pushCand(`\\frac{${t0.body}}{${t1.body}}`, 'operator_confusion_add_mul', 'A_algebraic', `Divided instead of subtracting`, 87);
      }
      if (parsed.signedTerms.length >= 3) {
        const t2 = parsed.signedTerms[2];
        const flippedSign2 = t2.sign === '+' ? '-' : '+';
        const tail = parsed.signedTerms
          .slice(3)
          .map((t) => `${t.sign} ${t.body}`)
          .join(' ');
        const mutatedThird = `${t0.sign === '-' ? '-' : ''}${t0.body} ${t1.sign} ${t1.body} ${flippedSign2} ${t2.body}${tail ? ' ' + tail : ''}`.trim();
        pushCand(mutatedThird, 'sign_reversal_term', 'A_algebraic', `Flipped sign of third term ${t2.body}`, 93);
      }
    }

    if (rhs.startsWith('-')) {
      const withoutMinus = rhs.slice(1).trim();
      if (withoutMinus) {
        pushCand(withoutMinus, 'sign_reversal_thermo', 'A_algebraic', 'Omitted leading negative sign', 94);
      }
    }

    // STRATEGY FAMILY 4: Exponent, Index & Power-of-2 Perturbations
    if (rhs.includes('^')) {
      const sqMatch = rhs.match(/([A-Za-z0-9_)\]}])\^2(?!\d)/);
      if (sqMatch) {
        pushCand(rhs.replace(/([A-Za-z0-9_)\]}])\^2(?!\d)/, '$1^3'), 'exponent_perturbation', 'A_algebraic', `Changed exponent ^2 to ^3`, 88);
        pushCand(rhs.replace(/([A-Za-z0-9_)\]}])\^2(?!\d)/, '$1'), 'exponent_perturbation', 'A_algebraic', `Omitted exponent ^2`, 90);
      }
      if (/n-1/.test(rhs)) {
        pushCand(rhs.replace(/n-1/g, 'n+1'), 'index_shift_misconception', 'A_algebraic', 'Shifted exponent/index n-1 to n+1', 95);
        pushCand(rhs.replace(/n-1/g, 'n'), 'index_shift_misconception', 'A_algebraic', 'Replaced n-1 with n', 93);
      } else if (/n\+1/.test(rhs)) {
        pushCand(rhs.replace(/n\+1/g, 'n-1'), 'index_shift_misconception', 'A_algebraic', 'Shifted exponent/index n+1 to n-1', 95);
      }
      if (/2n-1/.test(rhs)) {
        pushCand(rhs.replace(/2n-1/g, '2n+1'), 'index_shift_misconception', 'A_algebraic', 'Shifted 2n-1 to 2n+1', 95);
      } else if (/2n\+1/.test(rhs)) {
        pushCand(rhs.replace(/2n\+1/g, '2n-1'), 'index_shift_misconception', 'A_algebraic', 'Shifted 2n+1 to 2n-1', 95);
      }
    }

    // STRATEGY FAMILY 5: Radical & Parentheses Scope Mutations
    if (rhs.includes('\\sqrt{')) {
      const sqIdx = rhs.indexOf('\\sqrt{');
      const sqGroup = this.readBalancedBrace(rhs, sqIdx + 5);
      if (sqGroup) {
        const withoutSqrt = rhs.slice(0, sqIdx) + `\\left(${sqGroup.content}\\right)` + rhs.slice(sqGroup.endIdx + 1);
        pushCand(withoutSqrt, 'parentheses_and_scope_mutation', 'A_algebraic', 'Omitted square root radical', 90);
        if (sqGroup.content.includes('+') || sqGroup.content.includes('-')) {
          const flippedRad = sqGroup.content.replace(/[+-]/g, (m) => (m === '+' ? '-' : '+'));
          if (flippedRad !== sqGroup.content) {
            pushCand(
              rhs.slice(0, sqIdx) + `\\sqrt{${flippedRad}}` + rhs.slice(sqGroup.endIdx + 1),
              'radical_interior_sign_flip',
              'A_algebraic',
              'Flipped sign inside square root radical',
              95
            );
          }
        }
      }
    }

    // STRATEGY FAMILY 6: Trigonometric & Inverse Trig Misconceptions
    if (/\\sin|\\cos/.test(rhs)) {
      const swappedTrig = rhs.replace(/\\sin|\\cos/g, (m) => (m === '\\sin' ? '\\cos' : '\\sin'));
      pushCand(swappedTrig, 'trig_and_calculus_pair_confusion', 'D_symbol', 'Swapped \\sin and \\cos', 93);
    }
    if (/\\tan|\\cot/.test(rhs)) {
      const swappedTan = rhs.replace(/\\tan|\\cot/g, (m) => (m === '\\tan' ? '\\cot' : '\\tan'));
      pushCand(swappedTan, 'trig_and_calculus_pair_confusion', 'D_symbol', 'Swapped \\tan and \\cot', 93);
    }
    if (/\\sec|\\csc/.test(rhs)) {
      const swappedSec = rhs.replace(/\\sec|\\csc/g, (m) => (m === '\\sec' ? '\\csc' : '\\sec'));
      pushCand(swappedSec, 'trig_and_calculus_pair_confusion', 'D_symbol', 'Swapped \\sec and \\csc', 92);
    }
    if (/\\frac\{A\s*\+\s*B\}\{2\}/.test(rhs) && /\\frac\{A\s*-\s*B\}\{2\}/.test(rhs)) {
      const omittedHalf = rhs
        .replace(/\\frac\{A\s*\+\s*B\}\{2\}/g, '(A+B)')
        .replace(/\\frac\{A\s*-\s*B\}\{2\}/g, '(A-B)');
      pushCand(omittedHalf, 'omitted_half_angle_factor', 'D_symbol', 'Omitted /2 in sum-to-product half-angles', 94);
    }

    // STRATEGY FAMILY 7: Complex Numbers, De Moivre & Roots of Unity Misconceptions
    if (/\\omega/.test(rhs)) {
      if (rhs.includes('\\omega^2')) {
        pushCand(rhs.replace(/\\omega\^2/g, '-\\omega^2'), 'roots_of_unity_sign_confusion', 'D_symbol', 'Flipped sign on \\omega^2', 94);
      }
      if (rhs.includes('\\sqrt{3}i')) {
        pushCand(
          rhs.replace(/\\sqrt\{3\}i/g, '\\sqrt{3}'),
          'complex_imaginary_unit_omission',
          'D_symbol',
          'Omitted imaginary unit i in cube root of unity',
          95
        );
      }
    }
    if (/e\^\{i/.test(rhs) || /e\^\{-i/.test(rhs)) {
      const flippedEuler = rhs.includes('e^{-i')
        ? rhs.replace(/e\^\{-i/g, 'e^{i')
        : rhs.replace(/e\^\{i/g, 'e^{-i');
      pushCand(flippedEuler, 'euler_exponent_sign_flip', 'D_symbol', 'Flipped sign of i in Euler exponential form', 95);
    }
    if (/\\bar\{z\}|\\overline\{z\}/.test(rhs)) {
      const removedConj = rhs.replace(/\\(?:bar|overline)\{([^{}]+)\}/g, '$1');
      pushCand(removedConj, 'conjugate_omission_error', 'D_symbol', 'Omitted complex conjugate bar', 93);
    }

    // STRATEGY FAMILY 8: Domain, Range, Interval & Set / Relation Notation Mutations
    if (/\\cup|\\cap/.test(rhs)) {
      const swappedSet = rhs.replace(/\\cup|\\cap/g, (m) => (m === '\\cup' ? '\\cap' : '\\cup'));
      pushCand(swappedSet, 'relation_operator_mutation', 'B_equation', 'Swapped union and intersection', 93);
    }
    if (/\\wedge|\\vee/.test(rhs)) {
      const swappedLogic = rhs.replace(/\\wedge|\\vee/g, (m) => (m === '\\wedge' ? '\\vee' : '\\wedge'));
      pushCand(swappedLogic, 'relation_operator_mutation', 'B_equation', 'Swapped logical AND and OR', 93);
    }
    if (/\\le|\\ge|\\leq|\\geq/.test(rhs) || parsed.relOp === '\\le' || parsed.relOp === '\\ge') {
      if (parsed.relOp === '\\le' || parsed.relOp === '\\ge') {
        pushCand(
          rhs,
          'inequality_direction_reversal',
          'B_equation',
          'Reversed inequality direction',
          94,
          parsed.relOp === '\\le' ? '\\ge' : '\\le'
        );
        pushCand(
          rhs,
          'strict_vs_slack_inequality',
          'B_equation',
          'Replaced slack inequality with strict inequality',
          92,
          parsed.relOp === '\\le' ? '<' : '>'
        );
      }
      const flippedIneq = rhs.replace(/\\le|\\ge|\\leq|\\geq/g, (m) =>
        m.startsWith('\\l') ? '\\ge' : '\\le'
      );
      if (flippedIneq !== rhs) {
        pushCand(flippedIneq, 'inequality_direction_reversal', 'B_equation', 'Reversed inequality signs', 94);
      }
    }
    if (/\[0,\s*\\infty\)|\(0,\s*\\infty\)|\[-1,\s*1\]|\(-1,\s*1\)|\\mathbb\{R\}/.test(rhs)) {
      if (rhs.includes('[0, \\infty)')) {
        pushCand(rhs.replace(/\[0,\s*\\infty\)/g, '(0, \\infty)'), 'interval_boundary_confusion', 'B_equation', 'Changed closed interval [0, ∞) to open (0, ∞)', 95);
        pushCand(rhs.replace(/\[0,\s*\\infty\)/g, '\\mathbb{R}'), 'domain_range_confusion', 'B_equation', 'Confused non-negative range [0, ∞) with all reals R', 93);
      } else if (rhs.includes('(0, \\infty)')) {
        pushCand(rhs.replace(/\(0,\s*\\infty\)/g, '[0, \\infty)'), 'interval_boundary_confusion', 'B_equation', 'Included 0 in open interval (0, ∞)', 95);
        pushCand(rhs.replace(/\(0,\s*\\infty\)/g, '\\mathbb{R} \\setminus \\{0\\}'), 'domain_range_confusion', 'B_equation', 'Confused positive reals with non-zero reals', 93);
      }
      if (rhs.includes('[-1, 1]')) {
        pushCand(rhs.replace(/\[-1,\s*1\]/g, '(-1, 1)'), 'interval_boundary_confusion', 'B_equation', 'Changed closed interval [-1, 1] to open (-1, 1)', 95);
      }
      if (rhs.includes('\\mathbb{R} \\setminus \\{0\\}')) {
        pushCand(rhs.replace(/\\mathbb\{R\}\s*\\setminus\s*\\\{0\\\}/g, '(0, \\infty)'), 'domain_range_confusion', 'B_equation', 'Restricted domain to (0, ∞) instead of R \\ {0}', 94);
      } else if (rhs.includes('\\mathbb{R}')) {
        pushCand(rhs.replace(/\\mathbb\{R\}/, '[0, \\infty)'), 'domain_range_confusion', 'B_equation', 'Restricted R to [0, ∞)', 91);
        pushCand(rhs.replace(/\\mathbb\{R\}/, '\\mathbb{R} \\setminus \\{0\\}'), 'domain_range_confusion', 'B_equation', 'Excluded {0} from R', 90);
      }
    }

    // STRATEGY FAMILY 9: Subscript & Intra-Formula Variable Swaps
    if (rhs.includes('_0') && rhs.includes('_t')) {
      const swappedSub = rhs.replace(/_0|_t/g, (m) => (m === '_0' ? '_t' : '_0'));
      pushCand(swappedSub, 'subscript_swap_initial_final', 'D_symbol', 'Swapped initial and time-t subscripts', 96);
    }
    if (rhs.includes('_1') && rhs.includes('_2')) {
      const swapped12 = rhs.replace(/_1|_2/g, (m) => (m === '_1' ? '_2' : '_1'));
      pushCand(swapped12, 'subscript_swap_initial_final', 'D_symbol', 'Swapped subscripts 1 and 2', 91);
    }

    if (parsed.symbols.length >= 2 && !/\\sum|\\prod/.test(rhs) && /[-/^_]/.test(rhs)) {
      const [sA, sB] = parsed.symbols;
      if (sA !== sB && sA.length <= 12 && sB.length <= 12) {
        const escA = sA.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const escB = sB.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const swapRe = new RegExp(`(${escA})|(${escB})`, 'g');
        const swappedVars = rhs.replace(swapRe, (m) => (m === sA ? sB : sA));
        if (swappedVars !== rhs && !MathValidator.isEquivalent(swappedVars, rhs)) {
          pushCand(swappedVars, 'intra_formula_variable_swap', 'D_symbol', `Swapped variables ${sA} and ${sB}`, 89);
        }
      }
    }

    // Also add cyclic sum / product misconceptions when \sum or \prod is present
    if (/\\sum|\\prod/.test(rhs)) {
      const swappedSumProd = rhs.replace(/\\sum|\\prod/g, (m) => (m === '\\sum' ? '\\prod' : '\\sum'));
      pushCand(swappedSumProd, 'sum_product_operator_confusion', 'D_symbol', 'Confused summation \\sum with product \\prod', 94);
    }

    // STRATEGY FAMILY 10: Universal Structural Perturbations (ensures every formula has >= 3 valid distractors)
    if (candidates.length < 6) {
      const primaryRhs = parsed.rhsComponents[parsed.rhsComponents.length - 1] || rhs;
      const prefixChain =
        parsed.rhsComponents.length > 1 ? parsed.rhsComponents.slice(0, -1).join(' = ') + ' = ' : '';

      if (/[+-]/.test(primaryRhs)) {
        const allSignsFlipped = primaryRhs.replace(/[+-]/g, (m) => (m === '+' ? '-' : '+'));
        if (allSignsFlipped !== primaryRhs) {
          pushCand(
            prefixChain + allSignsFlipped,
            'global_internal_sign_flip',
            'A_algebraic',
            'Reversed internal +/- operations',
            89
          );
        }
      }
      if (/\d+/.test(primaryRhs)) {
        const incrementedNum = primaryRhs.replace(/\b(\d+)\b/, (_, d) => {
          const n = parseInt(d, 10);
          return String(n === 1 ? 2 : n === 2 ? 4 : n + 1);
        });
        if (incrementedNum !== primaryRhs) {
          pushCand(
            prefixChain + incrementedNum,
            'numeric_constant_perturbation',
            'A_algebraic',
            'Perturbed numerical constant',
            87
          );
        }
        const decrementedNum = primaryRhs.replace(/\b(\d+)\b/, (_, d) => {
          const n = parseInt(d, 10);
          return String(n <= 1 ? 3 : n - 1);
        });
        if (decrementedNum !== primaryRhs && decrementedNum !== incrementedNum) {
          pushCand(
            prefixChain + decrementedNum,
            'numeric_constant_perturbation_alt',
            'A_algebraic',
            'Shifted numerical constant',
            86
          );
        }
      }
      // Structural algebraic perturbations that are never trivial -(RHS) or 2(RHS)
      if (parsed.symbols.length > 0) {
        const sym = parsed.symbols[0];
        pushCand(
          `${prefixChain}${primaryRhs} + ${sym}`,
          'spurious_additive_term',
          'A_algebraic',
          `Added extra term ${sym}`,
          84
        );
        pushCand(
          `${prefixChain}${primaryRhs} - ${sym}`,
          'spurious_subtractive_term',
          'A_algebraic',
          `Subtracted extra term ${sym}`,
          83
        );
        pushCand(
          `${prefixChain}\\frac{${primaryRhs}}{${sym}}`,
          'spurious_divisor_variable',
          'A_algebraic',
          `Divided expression by ${sym}`,
          85
        );
      } else {
        pushCand(`${prefixChain}${primaryRhs} + 1`, 'constant_offset_plus_one', 'A_algebraic', 'Off-by-one +1 shift', 84);
        pushCand(`${prefixChain}${primaryRhs} - 1`, 'constant_offset_minus_one', 'A_algebraic', 'Off-by-one -1 shift', 83);
        pushCand(`${prefixChain}\\left(${primaryRhs}\\right)^2`, 'squared_expression_trap', 'A_algebraic', 'Squared entire expression', 82);
      }
    }

    return { parsed, candidates };
  },

  generateDistractorsForRecord(
    record: Partial<FormulaRecord>,
    {
      mode = 'recognition',
      targetAnswer = null,
      count = 3,
      relationalPackages,
    }: {
      mode?: string;
      targetAnswer?: string | null;
      count?: number;
      relationalPackages?: RelationalChapterPackage[];
    } = {}
  ) {
    const isFullEquation =
      (mode === 'recognition' || mode === 'reverse_recall' || mode === 'shortcut') &&
      String(targetAnswer || record.latex || '').includes('=');
    const canonicalCorrect = String(
      targetAnswer || (isFullEquation ? record.latex : record.rhs || record.latex) || ''
    ).trim();

    const { parsed, candidates: heuristicCandidates } = this.generateRawCandidates(record, {
      targetExpr: canonicalCorrect,
      isFullEquation,
    });

    const relationalResult = buildRelationalRuleDistractorCandidates(record, relationalPackages, {
      mode,
      canonicalCorrect,
      rhsLatex: parsed.rhs || canonicalCorrect,
      isFullEquation,
    });

    const candidates: DistractorCandidate[] = [
      ...relationalResult.candidates.map((c) => ({
        candidateId: c.candidateId,
        latex: c.latex,
        rhsLatex: c.rhsLatex,
        strategy: c.strategy,
        category: c.category,
        description: c.description,
        basePlausibility: c.basePlausibility,
      })),
      ...heuristicCandidates,
    ];

    const accepted: DistractorCandidate[] = [];
    const rejected: Array<{ candidateId: string; latex: string; strategy: string; reason: string }> =
      relationalResult.rejectedRules.map((rej) => ({
        candidateId: `rel-${rej.ruleId}`,
        latex: '',
        strategy: 'relational_rule',
        reason: rej.errorCode ? `${rej.errorCode}: ${rej.reason}` : rej.reason,
      }));
    const seenNorm = new Set([MathValidator.normalizeString(canonicalCorrect)]);

    const recentStrategies = QuestionRandomiser.sessionTracker.recentStrategies;

    for (const cand of candidates) {
      if (this.isBannedDummyDistractor(cand.latex, canonicalCorrect, parsed.rhs)) {
        rejected.push({
          candidateId: cand.candidateId,
          latex: cand.latex,
          strategy: cand.strategy,
          reason: 'BANNED_TRIVIAL_PATTERN',
        });
        continue;
      }

      const syn = validateLatexSyntax(cand.latex);
      if (!syn.valid) {
        rejected.push({
          candidateId: cand.candidateId,
          latex: cand.latex,
          strategy: cand.strategy,
          reason: 'MALFORMED_LATEX',
        });
        continue;
      }

      const isEqFull = MathValidator.isEquivalent(cand.latex, canonicalCorrect, record);
      const isEqRhs = Boolean(
        parsed.rhs && cand.rhsLatex && MathValidator.isEquivalent(cand.rhsLatex, parsed.rhs, record)
      );
      if (isEqFull || isEqRhs) {
        rejected.push({
          candidateId: cand.candidateId,
          latex: cand.latex,
          strategy: cand.strategy,
          reason: 'EQUIVALENT_TO_CORRECT',
        });
        continue;
      }

      const normCand = MathValidator.normalizeString(cand.latex);
      if (seenNorm.has(normCand) || accepted.some((a) => MathValidator.isEquivalent(a.latex, cand.latex))) {
        rejected.push({
          candidateId: cand.candidateId,
          latex: cand.latex,
          strategy: cand.strategy,
          reason: 'DUPLICATE_CANDIDATE',
        });
        continue;
      }

      const lenRatio =
        Math.min(cand.latex.length, canonicalCorrect.length) /
        Math.max(1, Math.max(cand.latex.length, canonicalCorrect.length));
      const similarityBonus = Math.round(lenRatio * 8);
      // Apply a slight freshness penalty if this exact strategy was just used in the previous question
      const recentPenalty = recentStrategies.includes(cand.strategy) ? -4 : 0;
      const randomTieBreak = QuestionRandomiser.randomInt(3);
      const plausibilityScore = Math.min(
        99,
        cand.basePlausibility + similarityBonus + recentPenalty + randomTieBreak
      );

      seenNorm.add(normCand);
      accepted.push(
        Object.assign({}, cand, {
          validationStatus: 'valid_distractor',
          plausibilityScore,
        })
      );
    }

    accepted.sort((a, b) => (b.plausibilityScore || 0) - (a.plausibilityScore || 0));

    // Select diverse strategies across categories first
    const selected: DistractorCandidate[] = [];
    const usedStrategies = new Set<string>();
    const usedCategories = new Set<string>();

    for (const cand of accepted) {
      if (selected.length >= count) break;
      if (!usedStrategies.has(cand.strategy) && !usedCategories.has(cand.category)) {
        selected.push(cand);
        usedStrategies.add(cand.strategy);
        usedCategories.add(cand.category);
      }
    }
    for (const cand of accepted) {
      if (selected.length >= count) break;
      if (!usedStrategies.has(cand.strategy) && !selected.includes(cand)) {
        selected.push(cand);
        usedStrategies.add(cand.strategy);
      }
    }
    for (const cand of accepted) {
      if (selected.length >= count) break;
      if (!selected.includes(cand)) {
        selected.push(cand);
      }
    }

    QuestionRandomiser.recordUsedStrategies(selected.map((s) => s.strategy));

    return {
      formulaId: record.id,
      mode,
      canonicalCorrect,
      selectedDistractors: selected,
      allValidCandidates: accepted,
      rejectedCandidates: rejected,
      usedFallback: selected.length < count,
    };
  },

  generateFillBlankDistractors(record: FormulaRecord): string[] {
    if (!record.fillBlank || !record.fillBlank.answerLatex) return [];
    const ans = String(record.fillBlank.answerLatex).trim();
    const existing = (record.fillBlank.distractors || []).filter(
      (d) => !this.isBannedDummyDistractor(d, ans, ans) && !MathValidator.isEquivalent(d, ans, record)
    );
    if (existing.length >= 3) return existing.slice(0, 3);

    if (MathValidator.isEquivalent(ans, record.rhs || record.latex, record)) {
      const res = this.generateDistractorsForRecord(record, { mode: 'fill_blank', targetAnswer: ans, count: 3 });
      return res.selectedDistractors.map((d) => d.rhsLatex || d.latex);
    }

    const out = [...existing];
    const addIfValid = (d: string) => {
      const clean = String(d || '').trim();
      if (!clean || MathValidator.isEquivalent(clean, ans, record)) return;
      if (!out.some((x) => MathValidator.isEquivalent(x, clean))) out.push(clean);
    };
    if (ans === '-') {
      addIfValid('+');
      addIfValid('\\times');
      addIfValid('\\div');
    } else if (ans === '+') {
      addIfValid('-');
      addIfValid('\\times');
      addIfValid('2');
    } else if (/^\d+$/.test(ans)) {
      const n = parseInt(ans, 10);
      addIfValid(String(n + 1));
      addIfValid(String(Math.max(1, n * 2)));
      addIfValid(`\\frac{1}{${n}}`);
    } else {
      const res = this.generateDistractorsForRecord(record, { mode: 'fill_blank', targetAnswer: ans, count: 3 });
      res.selectedDistractors.forEach((d) => addIfValid(d.rhsLatex || d.latex));
    }
    return out.slice(0, 3);
  },
};

/**
 * FormulaSelectionEngine (Requirement 5):
 * Eliminates unwanted back-to-back and short-cycle repetition of formulas during exercises,
 * tracks recently used formula IDs across sessions, and guarantees that if a small topic pool
 * is smaller than the requested exercise length, any second appearance uses a genuinely different
 * question format/skill rather than repeating the same question.
 */
export const FormulaSelectionEngine = {
  RECENT_STORAGE_KEY: 'recent_formula_history_v1',

  getRecentFormulaIds(): string[] {
    return storage.loadSync<string[]>(this.RECENT_STORAGE_KEY, []) || [];
  },

  recordFormulaUsed(formulaId: string): void {
    if (!formulaId) return;
    const recent = this.getRecentFormulaIds().filter((id) => id !== formulaId);
    recent.push(formulaId);
    if (recent.length > 40) {
      recent.splice(0, recent.length - 40);
    }
    storage.saveSync(this.RECENT_STORAGE_KEY, recent);
  },

  clearRecentHistory(): void {
    storage.removeSync(this.RECENT_STORAGE_KEY);
  },

  /**
   * Builds a non-repeating sequence of (FormulaRecord, PracticeMode) pairs from the given pool.
   */
  buildNonRepeatingQueue(
    pool: FormulaRecord[],
    requestedCount = 6,
    forcedMode: PracticeMode | null = null
  ): Array<{ rec: FormulaRecord; mode: PracticeMode }> {
    const uniquePoolMap = new Map<string, FormulaRecord>();
    for (const f of pool) {
      if (f && f.id && !uniquePoolMap.has(f.id)) {
        uniquePoolMap.set(f.id, f);
      }
    }
    const uniquePool = Array.from(uniquePoolMap.values());
    if (uniquePool.length === 0) return [];

    const recentIds = this.getRecentFormulaIds();
    const lastUsedGlobalId = recentIds.length > 0 ? recentIds[recentIds.length - 1] : null;

    // Shuffle first with Fisher-Yates so equal-priority items are randomized without bias
    const shuffledPool = QuestionRandomiser.fisherYatesShuffle(uniquePool);

    // Sort by:
    // 1. Not equal to the very last formula practiced globally
    // 2. Least recently seen in recentIds (unseen in recent history comes first)
    // 3. Weak or due formulas prioritized for spaced repetition
    const rankedPool = [...shuffledPool].sort((a, b) => {
      const aIsLast = a.id === lastUsedGlobalId && uniquePool.length > 1 ? 1 : 0;
      const bIsLast = b.id === lastUsedGlobalId && uniquePool.length > 1 ? 1 : 0;
      if (aIsLast !== bIsLast) return aIsLast - bIsLast;

      const aRecIdx = recentIds.indexOf(a.id);
      const bRecIdx = recentIds.indexOf(b.id);
      if (aRecIdx !== bRecIdx) return aRecIdx - bRecIdx; // -1 (not recent) comes before >= 0

      const aPriority = isFormulaWeak(a.mastery) ? 0 : isFormulaDue(a.mastery) ? 1 : (a.mastery?.attempts || 0) === 0 ? 2 : 3;
      const bPriority = isFormulaWeak(b.mastery) ? 0 : isFormulaDue(b.mastery) ? 1 : (b.mastery?.attempts || 0) === 0 ? 2 : 3;
      return aPriority - bPriority;
    });

    const distinctModes: PracticeMode[] = [
      'recognition',
      'fill_blank',
      'spot_error',
      'reverse_recall',
      'transformation',
      'complete_rhs',
    ];

    const targetLen = Math.max(1, requestedCount);
    const result: Array<{ rec: FormulaRecord; mode: PracticeMode }> = [];
    const usedModesByFormula = new Map<string, Set<PracticeMode>>();

    let pass = 0;
    while (result.length < targetLen) {
      let passCandidates = pass === 0 ? [...rankedPool] : QuestionRandomiser.fisherYatesShuffle(rankedPool);

      // Prevent immediate back-to-back repetition across pass boundary when uniquePool.length > 1
      if (
        result.length > 0 &&
        uniquePool.length > 1 &&
        passCandidates[0].id === result[result.length - 1].rec.id
      ) {
        const swapIdx = passCandidates.findIndex((c) => c.id !== result[result.length - 1].rec.id);
        if (swapIdx > 0) {
          [passCandidates[0], passCandidates[swapIdx]] = [passCandidates[swapIdx], passCandidates[0]];
        }
      }

      for (const rec of passCandidates) {
        if (result.length >= targetLen) break;
        const usedSet = usedModesByFormula.get(rec.id) || new Set<PracticeMode>();

        let chosenMode: PracticeMode;
        if (forcedMode && usedSet.size === 0) {
          chosenMode = forcedMode;
        } else if (usedSet.size === 0) {
          // First time this formula appears in the exercise: use adaptive mode varied across position
          let adaptive = selectAdaptiveModeForFormula(rec);
          const pos = result.length;
          if (pos % 6 === 1 && adaptive === 'recognition') adaptive = 'fill_blank';
          else if (pos % 6 === 2 && adaptive === 'recognition') adaptive = 'spot_error';
          else if (pos % 6 === 3 && RECOGNITION_MODES.has(adaptive)) adaptive = 'reverse_recall';
          else if (pos % 6 === 4 && RECOGNITION_MODES.has(adaptive)) adaptive = 'transformation';
          else if (pos % 6 === 5) adaptive = rec.isShortcut ? 'shortcut' : 'complete_rhs';
          chosenMode = adaptive;
        } else {
          // Formula is being repeated because the topic pool is smaller than targetLen:
          // MUST pick a genuinely different PracticeMode not yet used for this formula!
          const unusedModes = distinctModes.filter((m) => !usedSet.has(m));
          if (unusedModes.length === 0) continue;
          chosenMode = unusedModes[0];
        }

        usedSet.add(chosenMode);
        usedModesByFormula.set(rec.id, usedSet);
        result.push({ rec, mode: chosenMode });
        this.recordFormulaUsed(rec.id);
      }

      pass++;
      if (pass > 6) break;
    }

    return result;
  },
};

export function shuffleDeterministic(arr: string[], seedStr: string): string[] {
  const unique: string[] = [];
  const seenNorm = new Set<string>();
  for (const item of arr) {
    const n = MathValidator.normalizeString(item);
    if (!seenNorm.has(n)) {
      seenNorm.add(n);
      unique.push(item);
    }
  }
  const copy = [...unique];
  let hash = 0;
  for (let i = 0; i < seedStr.length; i++) {
    hash = (hash << 5) - hash + seedStr.charCodeAt(i);
    hash |= 0;
  }
  for (let i = copy.length - 1; i > 0; i--) {
    hash = (hash * 1664525 + 1013904223) | 0;
    const j = Math.abs(hash) % (i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function extractFormulaTokens(latexStr: string, fullFormulaLatex?: string): string[] {
  const seg = segmentFormulaIntoTiles(latexStr);
  if (fullFormulaLatex && fullFormulaLatex.trim() && fullFormulaLatex.trim() !== String(latexStr || '').trim()) {
    const fullSeg = segmentFormulaIntoTiles(fullFormulaLatex);
    if (seg.solutionTiles.length <= 1 && fullSeg.solutionTiles.length > 1) {
      return shuffleTileBankDeterministic(
        [...seg.bankTokens, ...fullSeg.solutionTiles],
        String(fullFormulaLatex)
      );
    }
  }
  return seg.bankTokens;
}

/**
 * Isolates the concise differing sub-expression between two LaTeX RHS expressions
 * when they share common additive terms or factors, so replacement options stay
 * focused and readable rather than always repeating the entire equation.
 */
function isolateDifferingSubExpression(
  mutatedRhs: string,
  canonicalRhs: string
): { errorSub: string; correctSub: string } {
  const mut = String(mutatedRhs || '').trim();
  const can = String(canonicalRhs || '').trim();
  if (!mut || !can || mut === can) {
    return { errorSub: mut || can, correctSub: can };
  }

  // If both are chained equalities (e.g. B = C), compare the component that actually changed
  const mutComps = MathValidator.splitTopLevelEquals(mut);
  const canComps = MathValidator.splitTopLevelEquals(can);
  if (mutComps.length === canComps.length && mutComps.length > 1) {
    for (let i = 0; i < mutComps.length; i++) {
      if (MathValidator.normalizeString(mutComps[i]) !== MathValidator.normalizeString(canComps[i])) {
        return isolateDifferingSubExpression(mutComps[i], canComps[i]);
      }
    }
  }

  const mutSeg = segmentFormulaIntoTiles(mut).solutionTiles;
  const canSeg = segmentFormulaIntoTiles(can).solutionTiles;

  if (mutSeg.length === canSeg.length && mutSeg.length >= 2) {
    const diffIndices: number[] = [];
    for (let i = 0; i < mutSeg.length; i++) {
      if (mutSeg[i] !== canSeg[i]) diffIndices.push(i);
    }
    if (diffIndices.length === 1) {
      const idx = diffIndices[0];
      // If only an operator (+ or -) changed, include the adjacent term for mathematical context
      if (/^[+\-]|\\(?:pm|mp|cup|cap)$/.test(mutSeg[idx]) && idx + 1 < mutSeg.length) {
        return {
          errorSub: `${mutSeg[idx]} ${mutSeg[idx + 1]}`,
          correctSub: `${canSeg[idx]} ${canSeg[idx + 1]}`,
        };
      }
      return { errorSub: mutSeg[idx], correctSub: canSeg[idx] };
    }
    if (diffIndices.length === 2 && diffIndices[1] === diffIndices[0] + 1) {
      const i0 = diffIndices[0];
      return {
        errorSub: `${mutSeg[i0]} ${mutSeg[i0 + 1]}`,
        correctSub: `${canSeg[i0]} ${canSeg[i0 + 1]}`,
      };
    }
  }

  return { errorSub: mut, correctSub: can };
}

/**
 * Formats a mathematical correction option using diverse, specific correction phrasings
 * depending on the nature of the difference (sign, exponent, coefficient, ratio, or term).
 */
function formatCorrectionOptionText(
  fromLatex: string,
  toLatex: string,
  strategyHint = ''
): string {
  const f = String(fromLatex || '').trim();
  const t = String(toLatex || '').trim();
  if (!f || !t) return `Replace $${f}$ with $${t}$`;

  if (
    strategyHint.includes('sign') ||
    (/^[+\-]|\\(?:pm|mp)/.test(f) && /^[+\-]|\\(?:pm|mp)/.test(t))
  ) {
    return `Correct sign: replace $${f}$ with $${t}$`;
  }
  if (
    strategyHint.includes('power') ||
    strategyHint.includes('exponent') ||
    (/\^/.test(f) &&
      /\^/.test(t) &&
      f.replace(/\^[0-9a-zA-Z{}+-]+/g, '') === t.replace(/\^[0-9a-zA-Z{}+-]+/g, ''))
  ) {
    return `Change power: replace $${f}$ with $${t}$`;
  }
  if (strategyHint.includes('coeff') || strategyHint.includes('factor')) {
    return `Adjust coefficient: replace $${f}$ with $${t}$`;
  }
  if (strategyHint.includes('frac') || strategyHint.includes('invert') || (f.startsWith('\\frac') && t.startsWith('\\frac'))) {
    return `Correct fraction: replace $${f}$ with $${t}$`;
  }
  return `Replace $${f}$ with $${t}$`;
}

function buildMaskedRelationDisplay(rec: FormulaRecord): {
  maskedDisplay: string;
  targetRhs: string;
  lhsPart: string;
  relOp: string;
} {
  const rel = MathValidator.splitPrimaryRelation(rec.latex);
  if (rel.hasRelation && rel.lhs && rel.rhs) {
    return {
      maskedDisplay: `${rel.lhs} ${rel.op} \\square`,
      targetRhs: rel.rhs,
      lhsPart: rel.lhs,
      relOp: rel.op,
    };
  }
  const hasDistinctLhs =
    Boolean(rec.lhs) &&
    rec.lhs.trim() !== '' &&
    rec.lhs.trim() !== rec.latex.trim() &&
    rec.lhs.trim() !== (rec.rhs || '').trim();
  if (hasDistinctLhs) {
    return {
      maskedDisplay: `${rec.lhs} = \\square`,
      targetRhs: rec.rhs || rec.latex,
      lhsPart: rec.lhs,
      relOp: '=',
    };
  }
  return {
    maskedDisplay: '\\square',
    targetRhs: rec.rhs || rec.latex,
    lhsPart: '',
    relOp: '',
  };
}

export function buildExerciseItem(
  rec: FormulaRecord,
  mode: PracticeMode | string,
  isRetry = false,
  preferredFractionFormat?: FractionalBlankFormat | null,
  relationalPackages?: RelationalChapterPackage[]
): ExerciseItem {
  const maskedRel = buildMaskedRelationDisplay(rec);

  const formatFractionalDisplayLatex = (spec: NonNullable<ExerciseItem['fractionalSpec']>): string => {
    const pre = spec.prefixLatex ? `${spec.prefixLatex} ` : '';
    const suf = spec.suffixLatex ? ` ${spec.suffixLatex}` : '';
    const numBox = spec.format === 'fill_denominator' ? spec.numeratorLatex : '\\square';
    const denBox = spec.format === 'fill_numerator' ? spec.denominatorLatex : '\\square';
    const lhsPrefix = spec.lhsLatex ? `${spec.lhsLatex} = ` : maskedRel.lhsPart ? `${maskedRel.lhsPart} ${maskedRel.relOp} ` : '';
    return `${lhsPrefix}${pre}\\frac{${numBox}}{${denBox}}${suf}`;
  };

  if (mode === 'fill_blank') {
    const fracSpec = buildFractionalQuestionSpec(rec, preferredFractionFormat);
    if (fracSpec) {
      const canonicalRhs = composeFractionalRhsLatex(
        fracSpec,
        fracSpec.numeratorLatex,
        fracSpec.denominatorLatex
      );
      const activeTokens =
        fracSpec.format === 'fill_numerator'
          ? fracSpec.numeratorTokens
          : fracSpec.format === 'fill_denominator'
          ? fracSpec.denominatorTokens
          : fracSpec.combinedTokens;

      return {
        rec,
        mode,
        interactionMode: 'tiler',
        fractionalSpec: fracSpec,
        isRetry,
        promptTitle: rec.name,
        mathDisplay: formatFractionalDisplayLatex(fracSpec),
        expectedAnswer: canonicalRhs,
        expectedFullLatex: rec.latex,
        options: null,
        optionObjects: null,
        correctOptionId: null,
        tokens: activeTokens,
        explanation: '',
        useOptionsAndInput: false,
        mistakeCategory: 'term_error',
      };
    }

    if (rec.fillBlank) {
      const rawPrompt = String(rec.fillBlank.promptLatex || '').trim();
      const rawAns = String(rec.fillBlank.answerLatex || '').trim();
      const hasBlankMarker =
        rawPrompt.includes('\\square') || rawPrompt.includes('\\underline') || rawPrompt.includes('___');
      const leaksAnswer =
        !rawAns || !hasBlankMarker || rawPrompt.includes(rawAns) || rawPrompt.includes(rec.latex);
      const safePromptLatex = leaksAnswer ? maskedRel.maskedDisplay : rawPrompt;
      const safeAnswerLatex = leaksAnswer ? maskedRel.targetRhs : rawAns;

      const distStrs = FormulaDistractorEngine.generateFillBlankDistractors({
        ...rec,
        rhs: safeAnswerLatex,
        fillBlank: {
          ...rec.fillBlank,
          promptLatex: safePromptLatex,
          answerLatex: safeAnswerLatex,
        },
      });
      const shuffled = QuestionRandomiser.buildShuffledOptions(
        safeAnswerLatex,
        distStrs.map((latex: string, idx: number) => ({
          candidateId: `${rec.id}-fb-${idx}`,
          latex,
          rhsLatex: latex,
          strategy: 'fill_blank_mutation',
          category: 'A',
          description: '',
          basePlausibility: 90,
        })),
        rec.id
      );
      return {
        rec,
        mode,
        interactionMode: 'options',
        fractionalSpec: null,
        isRetry,
        promptTitle: rec.name,
        mathDisplay: safePromptLatex,
        expectedAnswer: safeAnswerLatex,
        options: shuffled.options,
        optionObjects: shuffled.optionObjects,
        correctOptionId: shuffled.correctOptionId,
        tokens: undefined,
        explanation: '',
        useOptionsAndInput: false,
        mistakeCategory: 'term_error',
      };
    }
  }

  if (mode === 'spot_error') {
    const variantStep = QuestionRandomiser.sessionTracker.spotErrorVariantCounter++;
    const gen = FormulaDistractorEngine.generateDistractorsForRecord(rec, {
      mode: 'recognition',
      count: 4,
      relationalPackages,
    });
    const distPool = gen.selectedDistractors;

    const alreadyCorrectLabel = 'Formula is already mathematically correct';
    // Every 4th spot_error question (variantStep % 4 === 2), display the ALREADY CORRECT formula
    // so "Formula is already mathematically correct" is genuinely the true answer!
    const isAlreadyCorrectCase = variantStep % 4 === 2 || distPool.length === 0;

    if (isAlreadyCorrectCase) {
      const falseCorrections: string[] = [];
      for (let i = 0; i < distPool.length; i++) {
        const d = distPool[i];
        const { errorSub: mutatedSub, correctSub: canonicalSub } = isolateDifferingSubExpression(
          d.rhsLatex,
          maskedRel.targetRhs
        );
        const optText = formatCorrectionOptionText(canonicalSub, mutatedSub, d.strategy);
        if (!falseCorrections.includes(optText)) {
          falseCorrections.push(optText);
        }
      }
      // Ensure at least 3 distinct mathematically grounded false corrections
      if (falseCorrections.length < 3) {
        const fallbackCandidates = [
          `Correct sign: replace $${maskedRel.targetRhs}$ with $-(${maskedRel.targetRhs})$`,
          `Adjust coefficient: replace $${maskedRel.targetRhs}$ with $2(${maskedRel.targetRhs})$`,
          `Change power: replace $${maskedRel.targetRhs}$ with $(${maskedRel.targetRhs})^2$`,
        ];
        for (const fb of fallbackCandidates) {
          if (falseCorrections.length >= 3) break;
          if (!falseCorrections.includes(fb)) falseCorrections.push(fb);
        }
      }

      const shuffled = QuestionRandomiser.buildShuffledOptions(
        alreadyCorrectLabel,
        falseCorrections.slice(0, 3).map((latex, idx) => ({
          candidateId: `${rec.id}-se-already-${idx}`,
          latex,
          rhsLatex: latex,
          strategy: 'spot_error_false_correction',
          category: 'B',
          description: '',
          basePlausibility: 90,
        })),
        rec.id,
        true
      );

      return {
        rec,
        mode,
        interactionMode: 'options',
        fractionalSpec: null,
        isRetry,
        promptTitle: `Spot the error for ${rec.name}:`,
        mathDisplay: rec.latex,
        expectedAnswer: alreadyCorrectLabel,
        options: shuffled.options,
        optionObjects: shuffled.optionObjects,
        correctOptionId: shuffled.correctOptionId,
        tokens: undefined,
        explanation: 'The displayed formula is already in its exact canonical form.',
        useOptionsAndInput: false,
        isTextOptionWithMath: true,
        mistakeCategory: 'term_error',
      };
    }

    // Mutated formula case: rotate across the generated distractors so different error types are tested
    const pickedIdx = variantStep % distPool.length;
    const primaryMut = distPool[pickedIdx];
    const mutatedLatex = primaryMut.latex;
    const { errorSub, correctSub } = isolateDifferingSubExpression(primaryMut.rhsLatex, maskedRel.targetRhs);
    const correctFix = formatCorrectionOptionText(errorSub, correctSub, primaryMut.strategy);

    const wrongFixes: string[] = [];
    // Include "Formula is already mathematically correct" as a plausible distractor on most mutated questions,
    // while rotating alternative mathematical corrections
    if (variantStep % 3 !== 1) {
      wrongFixes.push(alreadyCorrectLabel);
    }

    for (let i = 0; i < distPool.length; i++) {
      if (i === pickedIdx) continue;
      const altD = distPool[i];
      const { errorSub: altMutSub } = isolateDifferingSubExpression(altD.rhsLatex, maskedRel.targetRhs);
      if (
        altMutSub &&
        MathValidator.normalizeString(altMutSub) !== MathValidator.normalizeString(correctSub) &&
        MathValidator.normalizeString(altMutSub) !== MathValidator.normalizeString(errorSub)
      ) {
        const altOpt = formatCorrectionOptionText(errorSub, altMutSub, altD.strategy);
        if (altOpt !== correctFix && !wrongFixes.includes(altOpt)) {
          wrongFixes.push(altOpt);
        }
      }
      // Also generate a distractor that proposes modifying a different valid part of the formula
      const { errorSub: otherMut, correctSub: otherCan } = isolateDifferingSubExpression(
        altD.rhsLatex,
        maskedRel.targetRhs
      );
      if (
        otherCan &&
        otherMut &&
        MathValidator.normalizeString(otherCan) !== MathValidator.normalizeString(errorSub)
      ) {
        const crossOpt = formatCorrectionOptionText(otherCan, otherMut, altD.strategy);
        if (crossOpt !== correctFix && !wrongFixes.includes(crossOpt)) {
          wrongFixes.push(crossOpt);
        }
      }
    }

    // Mathematical fallbacks specific to the formula's expressions (never generic filler!)
    const mathFallbacks = [
      `Correct sign: replace $${errorSub}$ with $-(${errorSub})$`,
      `Adjust coefficient: replace $${errorSub}$ with $2(${correctSub})$`,
      `Change power: replace $${errorSub}$ with $(${correctSub})^2$`,
      alreadyCorrectLabel,
    ];
    for (const fb of mathFallbacks) {
      if (wrongFixes.length >= 3) break;
      if (fb !== correctFix && !wrongFixes.includes(fb)) {
        wrongFixes.push(fb);
      }
    }

    const shuffled = QuestionRandomiser.buildShuffledOptions(
      correctFix,
      wrongFixes.slice(0, 3).map((latex, idx) => ({
        candidateId: `${rec.id}-se-${idx}`,
        latex,
        rhsLatex: latex,
        strategy: 'spot_error_option',
        category: 'B',
        description: '',
        basePlausibility: 88,
      })),
      rec.id,
      true
    );
    return {
      rec,
      mode,
      interactionMode: 'options',
      fractionalSpec: null,
      isRetry,
      promptTitle: `Spot the error for ${rec.name}:`,
      mathDisplay: mutatedLatex,
      expectedAnswer: correctFix,
      options: shuffled.options,
      optionObjects: shuffled.optionObjects,
      correctOptionId: shuffled.correctOptionId,
      tokens: undefined,
      explanation: primaryMut.description || (rec.spotError ? rec.spotError.explanation : ''),
      useOptionsAndInput: false,
      isTextOptionWithMath: true,
      mistakeCategory: (rec.spotError && rec.spotError.errorType) || 'sign_error',
    };
  }

  if (mode === 'transformation' && rec.transformation) {
    const rawTarget = String(rec.transformation.targetLatex || '').trim();
    const targetLatex =
      !rawTarget || (rawTarget === rec.latex.trim() && maskedRel.targetRhs !== rec.latex.trim())
        ? maskedRel.targetRhs
        : rawTarget;
    const rawCurated = (rec.transformation.distractors || []).filter(
      (d) =>
        !FormulaDistractorEngine.isBannedDummyDistractor(d, targetLatex, targetLatex) &&
        !MathValidator.isEquivalent(d, targetLatex, rec)
    );
    let distCands: DistractorCandidate[] = rawCurated.map((latex, idx) => ({
      candidateId: `${rec.id}-tr-${idx}`,
      latex,
      rhsLatex: latex,
      strategy: 'transformation_curated',
      category: 'E',
      description: '',
      basePlausibility: 92,
    }));
    if (distCands.length < 3) {
      const gen = FormulaDistractorEngine.generateDistractorsForRecord(
        { ...rec, lhs: maskedRel.lhsPart || rec.lhs, rhs: targetLatex },
        {
          mode: 'transformation',
          targetAnswer: targetLatex,
          count: 3,
          relationalPackages,
        }
      );
      distCands = gen.selectedDistractors;
    }
    const shuffled = QuestionRandomiser.buildShuffledOptions(targetLatex, distCands.slice(0, 3), rec.id);
    // CRITICAL: Never display `rec.latex` (which includes the RHS!) when asking the user to reproduce/select the RHS!
    const maskedMathDisplay = maskedRel.maskedDisplay;
    const cleanTransformationTitle =
      rec.transformation.promptText &&
      !/^Reproduce the RHS for\b/i.test(rec.transformation.promptText.trim())
        ? rec.transformation.promptText
        : rec.name;

    return {
      rec,
      mode,
      interactionMode: 'options',
      fractionalSpec: null,
      isRetry,
      promptTitle: cleanTransformationTitle,
      mathDisplay: maskedMathDisplay,
      expectedAnswer: targetLatex,
      options: shuffled.options,
      optionObjects: shuffled.optionObjects,
      correctOptionId: shuffled.correctOptionId,
      tokens: undefined,
      explanation: '',
      useOptionsAndInput: false,
      mistakeCategory: 'condition_ignored',
    };
  }

  if (mode === 'complete_rhs' || mode === 'shortcut' || mode === 'reverse_recall') {
    const fracSpec = buildFractionalQuestionSpec(rec, preferredFractionFormat);
    const activeTokens = fracSpec
      ? fracSpec.format === 'fill_numerator'
        ? fracSpec.numeratorTokens
        : fracSpec.format === 'fill_denominator'
        ? fracSpec.denominatorTokens
        : fracSpec.combinedTokens
      : extractFormulaTokens(maskedRel.targetRhs, rec.latex);
    const canonicalRhs = fracSpec
      ? composeFractionalRhsLatex(fracSpec, fracSpec.numeratorLatex, fracSpec.denominatorLatex)
      : maskedRel.targetRhs;

    return {
      rec,
      mode,
      interactionMode: 'tiler',
      fractionalSpec: fracSpec,
      isRetry,
      promptTitle: rec.name,
      mathDisplay: fracSpec ? formatFractionalDisplayLatex(fracSpec) : maskedRel.maskedDisplay,
      expectedAnswer: canonicalRhs,
      expectedFullLatex: rec.latex,
      options: null,
      optionObjects: null,
      correctOptionId: null,
      tokens: activeTokens,
      explanation: '',
      useOptionsAndInput: false,
      mistakeCategory: 'recall_incomplete',
    };
  }

  const gen = FormulaDistractorEngine.generateDistractorsForRecord(rec, {
    mode: 'recognition',
    targetAnswer: rec.latex,
    count: 3,
    relationalPackages,
  });
  if (gen.selectedDistractors.length === 0) {
    return buildExerciseItem(rec, 'complete_rhs', isRetry, preferredFractionFormat, relationalPackages);
  }
  const shuffled = QuestionRandomiser.buildShuffledOptions(rec.latex, gen.selectedDistractors, rec.id);
  return {
    rec,
    mode: 'recognition',
    interactionMode: 'options',
    fractionalSpec: null,
    isRetry,
    promptTitle: rec.name,
    mathDisplay: '',
    expectedAnswer: rec.latex,
    options: shuffled.options,
    optionObjects: shuffled.optionObjects,
    correctOptionId: shuffled.correctOptionId,
    tokens: undefined,
    explanation: '',
    useOptionsAndInput: false,
    mistakeCategory: 'term_error',
  };
}

export function buildGroundedQuestionFromRecord(
  rec: FormulaRecord,
  mode: PracticeMode | string,
  idx: number,
  difficulty: string,
  relationalPackages?: RelationalChapterPackage[]
): CustomTestQuestion {
  const effectiveMode = mode === 'complete_rhs' ? 'reverse_recall' : mode;
  const ex = buildExerciseItem(rec, effectiveMode, false, undefined, relationalPackages);
  return {
    questionId: `q-${rec.id}-${effectiveMode}-${idx}`,
    questionType: ex.mode,
    interactionMode: ex.interactionMode,
    fractionalSpec: ex.fractionalSpec || null,
    prompt: ex.promptTitle,
    mathDisplay: ex.mathDisplay,
    options: ex.options,
    optionObjects: ex.optionObjects,
    correctOptionId: ex.correctOptionId,
    correctAnswer: ex.expectedAnswer,
    explanation: ex.explanation,
    formulaRecordId: rec.id,
    sourceReference: `${rec.sourceFile || 'Arihant Handbook'} • Ch. ${rec.chapterNum} • p. ${rec.bookPage}`,
    difficulty: difficulty === 'Mixed' ? (rec.isShortcut ? 'JEE Advanced' : 'JEE Main') : difficulty,
    validationStatus: 'verified_grounded',
  };
}
