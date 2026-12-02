/**
 * Hierarchical, Context-Aware Mathematical Tile Segmentation Engine
 *
 * Groups meaningful mathematical structures into coherent, readable tiles
 * (similar to how Duolingo groups meaningful sentence phrases into tiles),
 * preserving mathematical grammar, LaTeX integrity, and exact reconstruction.
 */

export type MathNodeKind =
  | 'fraction'          // \frac{...}{...}, \dfrac{...}{...}, \tfrac{...}{...}
  | 'radical'           // \sqrt{...}, \sqrt[...]{...}
  | 'binom'             // \binom{...}{...}
  | 'big_operator'      // \sum_{...}^{...}, \prod_{...}^{...}, \int_{...}^{...}, \lim_{...}
  | 'function_call'     // \sin A, \cos^2 \theta, \ln(x), \log_a b
  | 'bracket_group'     // (...), [...], \{...\}, \left(...\right), \left[...\right)
  | 'combinatorics'     // {}^{2n}C_n, {}^nP_r
  | 'text_block'        // \text{...}, \mathrm{...}, \mathbf{...}
  | 'relational_op'     // =, \ne, \neq, \le, \leq, \ge, \geq, \approx, \equiv, \sim, \propto, <, >, \Rightarrow, \iff
  | 'binary_op'         // +, -, \pm, \mp, \cup, \cap, \setminus
  | 'mult_op'           // \cdot, \times, \div, *
  | 'punctuation'       // ,, ;, :
  | 'spacing'           // \quad, \qquad, \ , \,
  | 'atom';             // variables, numbers, Greek symbols, attached scripts/factorials, e.g., x^2, a_1, n!, \theta, \infty

export interface MathAstNode {
  kind: MathNodeKind;
  latex: string;
  startOffset: number;
  endOffset: number;
}

export interface SegmentedFormulaTiles {
  solutionTiles: string[];
  distractorTiles: string[];
  bankTokens: string[];
}

const FUNCTION_COMMANDS = new Set([
  '\\sin', '\\cos', '\\tan', '\\cot', '\\sec', '\\csc',
  '\\arcsin', '\\arccos', '\\arctan', '\\sinh', '\\cosh', '\\tanh',
  '\\log', '\\ln', '\\exp', '\\det', '\\gcd', '\\lcm', '\\min', '\\max',
  '\\arg', '\\deg', '\\dim', '\\ker', '\\Re', '\\Im',
]);

const BIG_OPERATORS = new Set([
  '\\sum', '\\prod', '\\coprod',
  '\\int', '\\iint', '\\iiint', '\\oint',
  '\\lim', '\\limsup', '\\liminf',
  '\\bigcup', '\\bigcap', '\\bigoplus', '\\bigotimes',
]);

const RELATIONAL_COMMANDS = new Set([
  '\\ne', '\\neq', '\\le', '\\leq', '\\ge', '\\geq',
  '\\approx', '\\equiv', '\\sim', '\\simeq', '\\cong', '\\propto',
  '\\implies', '\\Rightarrow', '\\Leftarrow', '\\iff', '\\Leftrightarrow',
  '\\subset', '\\subseteq', '\\supset', '\\supseteq', '\\parallel', '\\perp',
]);

const PHRASE_CONNECTOR_COMMANDS = new Set([
  '\\to', '\\rightarrow', '\\leftarrow', '\\mapsto',
  '\\in', '\\notin', '\\ni', '\\mid',
]);

const QUANTIFIER_COMMANDS = new Set([
  '\\forall', '\\exists', '\\nexists',
]);

const BINARY_OP_COMMANDS = new Set([
  '\\pm', '\\mp', '\\cup', '\\cap', '\\setminus', '\\oplus', '\\otimes', '\\vee', '\\wedge',
]);

const MULT_OP_COMMANDS = new Set([
  '\\cdot', '\\times', '\\div', '\\ast', '\\star', '\\circ', '\\bullet',
]);

const TEXT_COMMANDS = new Set([
  '\\text', '\\textrm', '\\textbf', '\\textit', '\\mathrm', '\\mathbf', '\\mathcal', '\\mathbb', '\\mathsf',
]);

const FRACTION_COMMANDS = new Set([
  '\\frac', '\\dfrac', '\\tfrac', '\\cfrac',
]);

const SPACING_COMMANDS = new Set([
  '\\quad', '\\qquad', '\\,', '\\;', '\\:', '\\!', '\\ ',
]);

const MODIFIER_COMMANDS = new Set([
  '\\hat', '\\vec', '\\bar', '\\overline', '\\underline', '\\tilde', '\\widetilde', '\\widehat', '\\dot', '\\ddot',
]);

/**
 * Helper: Read a balanced `{...}` group starting at `pos` (where `str[pos] === '{'`).
 * Returns `[contentWithBraces, nextIndex]`.
 */
function readBracedGroup(str: string, pos: number): [string, number] {
  if (pos >= str.length || str[pos] !== '{') return ['', pos];
  let depth = 0;
  let i = pos;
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
        return [str.slice(pos, i + 1), i + 1];
      }
    }
    i++;
  }
  return [str.slice(pos), str.length];
}

/**
 * Helper: Read an optional `[...]` argument starting at `pos` (where `str[pos] === '['`).
 */
function readOptionalBracketGroup(str: string, pos: number): [string, number] {
  if (pos >= str.length || str[pos] !== '[') return ['', pos];
  let depth = 0;
  let i = pos;
  while (i < str.length) {
    const ch = str[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '{') {
      const [, nextBrace] = readBracedGroup(str, i);
      i = nextBrace;
      continue;
    }
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) {
        return [str.slice(pos, i + 1), i + 1];
      }
    }
    i++;
  }
  return [str.slice(pos), str.length];
}

/**
 * Helper: Read a LaTeX command starting at `pos` (where `str[pos] === '\\'`).
 */
function readLatexCommand(str: string, pos: number): [string, number] {
  if (pos >= str.length || str[pos] !== '\\') return ['', pos];
  if (pos + 1 >= str.length) return ['\\', pos + 1];
  const nextChar = str[pos + 1];
  if (/[a-zA-Z]/.test(nextChar)) {
    let i = pos + 1;
    while (i < str.length && /[a-zA-Z]/.test(str[i])) i++;
    return [str.slice(pos, i), i];
  }
  return [str.slice(pos, pos + 2), pos + 2];
}

function skipInlineSpaces(str: string, pos: number): number {
  let i = pos;
  while (i < str.length && (str[i] === ' ' || str[i] === '\t' || str[i] === '\n')) i++;
  return i;
}

/**
 * Reads any trailing scripts (`_...`, `^...`, `'`, `!`) attached to the current unit.
 */
function readAttachedPostfixes(str: string, pos: number): [string, number] {
  let i = pos;
  let acc = '';
  while (i < str.length) {
    const ch = str[i];
    if (ch === '^' || ch === '_') {
      acc += ch;
      i++;
      i = skipInlineSpaces(str, i);
      if (i < str.length) {
        if (str[i] === '{') {
          const [grp, nextIdx] = readBracedGroup(str, i);
          acc += grp;
          i = nextIdx;
        } else if (str[i] === '\\') {
          const [cmd, nextIdx] = readLatexCommand(str, i);
          acc += cmd;
          i = nextIdx;
          if (MODIFIER_COMMANDS.has(cmd) && i < str.length && str[i] === '{') {
            const [mGrp, mNext] = readBracedGroup(str, i);
            acc += mGrp;
            i = mNext;
          }
        } else {
          acc += str[i];
          i++;
        }
      }
    } else if (ch === '\'' || ch === '!') {
      acc += ch;
      i++;
    } else {
      break;
    }
  }
  return [acc, i];
}

/**
 * Reads a bracketed group starting at `pos`, handling:
 * - `\left(...\right)` / `\left[...\right)` / `\left|...\right|`
 * - `(...)`, `[...]`, `\{...\}`
 * including half-open intervals like `[0, \infty)` or `(-\infty, 0]`.
 */
function readBalancedDelimiterGroup(str: string, pos: number): [string, number] {
  if (str.startsWith('\\left', pos) && !/[a-zA-Z]/.test(str[pos + 5] || '')) {
    let i = pos + 5;
    i = skipInlineSpaces(str, i);
    if (i < str.length) {
      if (str[i] === '\\') {
        const [, nextCmd] = readLatexCommand(str, i);
        i = nextCmd;
      } else {
        i++;
      }
    }
    let leftDepth = 1;
    while (i < str.length && leftDepth > 0) {
      if (str.startsWith('\\left', i) && !/[a-zA-Z]/.test(str[i + 5] || '')) {
        leftDepth++;
        i += 5;
        continue;
      }
      if (str.startsWith('\\right', i) && !/[a-zA-Z]/.test(str[i + 6] || '')) {
        leftDepth--;
        i += 6;
        i = skipInlineSpaces(str, i);
        if (i < str.length) {
          if (str[i] === '\\') {
            const [, nextCmd] = readLatexCommand(str, i);
            i = nextCmd;
          } else {
            i++;
          }
        }
        if (leftDepth === 0) break;
        continue;
      }
      if (str[i] === '\\') {
        const [, nextCmd] = readLatexCommand(str, i);
        i = nextCmd;
      } else if (str[i] === '{') {
        const [, nextBrace] = readBracedGroup(str, i);
        i = nextBrace;
      } else {
        i++;
      }
    }
    const [post, afterPost] = readAttachedPostfixes(str, i);
    return [str.slice(pos, i) + post, afterPost];
  }

  let openToken = '';
  let i = pos;
  if (str.startsWith('\\{', pos) || str.startsWith('\\lbrace', pos)) {
    openToken = str.startsWith('\\lbrace', pos) ? '\\lbrace' : '\\{';
    i += openToken.length;
  } else if (str[pos] === '(' || str[pos] === '[') {
    openToken = str[pos];
    i++;
  } else {
    return ['', pos];
  }

  let depth = 1;
  while (i < str.length && depth > 0) {
    if (str.startsWith('\\left', i) && !/[a-zA-Z]/.test(str[i + 5] || '')) {
      const [, afterLeft] = readBalancedDelimiterGroup(str, i);
      i = afterLeft;
      continue;
    }
    if (str.startsWith('\\{', i) || str.startsWith('\\lbrace', i)) {
      depth++;
      i += str.startsWith('\\lbrace', i) ? 7 : 2;
      continue;
    }
    if (str.startsWith('\\}', i) || str.startsWith('\\rbrace', i)) {
      depth--;
      i += str.startsWith('\\rbrace', i) ? 7 : 2;
      if (depth === 0) break;
      continue;
    }
    const ch = str[i];
    if (ch === '\\') {
      const [, nextCmd] = readLatexCommand(str, i);
      i = nextCmd;
      continue;
    }
    if (ch === '{') {
      const [, nextBrace] = readBracedGroup(str, i);
      i = nextBrace;
      continue;
    }
    if (ch === '(' || ch === '[') {
      depth++;
      i++;
      continue;
    }
    if (ch === ')' || ch === ']') {
      depth--;
      i++;
      if (depth === 0) break;
      continue;
    }
    i++;
  }

  const [post, afterPost] = readAttachedPostfixes(str, i);
  return [str.slice(pos, i) + post, afterPost];
}

/**
 * Reads a single atomic mathematical argument for a function like `\sin A`, `\cos 2\theta`, `\ln(1+x)`.
 */
function readFunctionArgument(str: string, pos: number): [string, number] {
  const start = skipInlineSpaces(str, pos);
  if (start >= str.length) return ['', pos];

  if (
    str[start] === '(' ||
    str[start] === '[' ||
    str.startsWith('\\left', start) ||
    str.startsWith('\\{', start)
  ) {
    const [grp, nextIdx] = readBalancedDelimiterGroup(str, start);
    return [str.slice(pos, start) + grp, nextIdx];
  }

  if (str[start] === '{') {
    const [grp, nextIdx] = readBracedGroup(str, start);
    const [post, afterPost] = readAttachedPostfixes(str, nextIdx);
    return [str.slice(pos, start) + grp + post, afterPost];
  }

  if (str.startsWith('\\frac', start) || str.startsWith('\\dfrac', start) || str.startsWith('\\tfrac', start)) {
    const [cmd, afterCmd] = readLatexCommand(str, start);
    const s1 = skipInlineSpaces(str, afterCmd);
    const [num, afterNum] = readBracedGroup(str, s1);
    const s2 = skipInlineSpaces(str, afterNum);
    const [den, afterDen] = readBracedGroup(str, s2);
    const [post, afterPost] = readAttachedPostfixes(str, afterDen);
    return [str.slice(pos, start) + cmd + num + den + post, afterPost];
  }

  if (str.startsWith('\\sqrt', start)) {
    let i = start + 5;
    i = skipInlineSpaces(str, i);
    if (str[i] === '[') {
      const [, afterOpt] = readOptionalBracketGroup(str, i);
      i = skipInlineSpaces(str, afterOpt);
    }
    if (str[i] === '{') {
      const [, afterRad] = readBracedGroup(str, i);
      i = afterRad;
    }
    const [post, afterPost] = readAttachedPostfixes(str, i);
    return [str.slice(pos, start) + str.slice(start, i) + post, afterPost];
  }

  let i = start;
  while (i < str.length && /[0-9]/.test(str[i])) i++;

  if (i < str.length) {
    if (str[i] === '\\') {
      const [cmd, nextCmd] = readLatexCommand(str, i);
      if (
        !RELATIONAL_COMMANDS.has(cmd) &&
        !PHRASE_CONNECTOR_COMMANDS.has(cmd) &&
        !QUANTIFIER_COMMANDS.has(cmd) &&
        !BINARY_OP_COMMANDS.has(cmd) &&
        !MULT_OP_COMMANDS.has(cmd) &&
        !SPACING_COMMANDS.has(cmd) &&
        !FUNCTION_COMMANDS.has(cmd) &&
        !BIG_OPERATORS.has(cmd)
      ) {
        i = nextCmd;
        if (MODIFIER_COMMANDS.has(cmd) && i < str.length && str[i] === '{') {
          const [, afterMod] = readBracedGroup(str, i);
          i = afterMod;
        }
        const [post, afterPost] = readAttachedPostfixes(str, i);
        i = afterPost;
      }
    } else if (/[a-zA-Z]/.test(str[i])) {
      i++;
      const [post, afterPost] = readAttachedPostfixes(str, i);
      i = afterPost;
    } else if (i > start) {
      const [post, afterPost] = readAttachedPostfixes(str, i);
      i = afterPost;
    }
  }

  if (i === start) return ['', pos];
  return [str.slice(pos, i), i];
}

/**
 * Low-level structural scanner: converts a LaTeX string into a sequence of well-formed `MathAstNode`s.
 * Guaranteed never to split inside a LaTeX command, balanced brace, radical, fraction, or bracket group.
 */
export function scanMathematicalNodes(latex: string): MathAstNode[] {
  const cleaned = String(latex ?? '');
  if (!cleaned.trim()) return [];

  const nodes: MathAstNode[] = [];
  let i = 0;

  while (i < cleaned.length) {
    i = skipInlineSpaces(cleaned, i);
    if (i >= cleaned.length) break;
    const nodeStart = i;

    // 1. Check for combinatorics prefix: `{}^{...}C_{...}` or `{}^{...}P_{...}`
    if (cleaned.startsWith('{}^', i) || cleaned.startsWith('{}_', i)) {
      i += 2;
      const [, afterPreScript] = readAttachedPostfixes(cleaned, i);
      i = afterPreScript;
      if (i < cleaned.length && (cleaned[i] === 'C' || cleaned[i] === 'P')) {
        i++;
        const [, afterPostScript] = readAttachedPostfixes(cleaned, i);
        i = afterPostScript;
        nodes.push({
          kind: 'combinatorics',
          latex: cleaned.slice(nodeStart, i),
          startOffset: nodeStart,
          endOffset: i,
        });
        continue;
      } else {
        nodes.push({
          kind: 'atom',
          latex: cleaned.slice(nodeStart, i),
          startOffset: nodeStart,
          endOffset: i,
        });
        continue;
      }
    }

    // 2. Check for balanced delimiters: `\left...`, `(`, `[`, `\{`
    if (
      cleaned[i] === '(' ||
      cleaned[i] === '[' ||
      (cleaned.startsWith('\\left', i) && !/[a-zA-Z]/.test(cleaned[i + 5] || '')) ||
      cleaned.startsWith('\\{', i) ||
      cleaned.startsWith('\\lbrace', i)
    ) {
      const [grp, nextIdx] = readBalancedDelimiterGroup(cleaned, i);
      if (nextIdx > i) {
        nodes.push({
          kind: 'bracket_group',
          latex: grp,
          startOffset: nodeStart,
          endOffset: nextIdx,
        });
        i = nextIdx;
        continue;
      }
    }

    // 3. Check for bare `{...}` group at top level
    if (cleaned[i] === '{') {
      const [grp, nextIdx] = readBracedGroup(cleaned, i);
      const [post, afterPost] = readAttachedPostfixes(cleaned, nextIdx);
      nodes.push({
        kind: 'atom',
        latex: grp + post,
        startOffset: nodeStart,
        endOffset: afterPost,
      });
      i = afterPost;
      continue;
    }

    // 4. Check for LaTeX commands starting with `\`
    if (cleaned[i] === '\\') {
      const [cmd, afterCmd] = readLatexCommand(cleaned, i);

      if (SPACING_COMMANDS.has(cmd)) {
        nodes.push({
          kind: 'spacing',
          latex: cmd,
          startOffset: nodeStart,
          endOffset: afterCmd,
        });
        i = afterCmd;
        continue;
      }

      if (FRACTION_COMMANDS.has(cmd)) {
        let cur = skipInlineSpaces(cleaned, afterCmd);
        let num = '';
        let den = '';
        if (cleaned[cur] === '{') {
          [num, cur] = readBracedGroup(cleaned, cur);
        }
        cur = skipInlineSpaces(cleaned, cur);
        if (cleaned[cur] === '{') {
          [den, cur] = readBracedGroup(cleaned, cur);
        }
        const [post, afterPost] = readAttachedPostfixes(cleaned, cur);
        nodes.push({
          kind: 'fraction',
          latex: `${cmd}${num}${den}${post}`,
          startOffset: nodeStart,
          endOffset: afterPost,
        });
        i = afterPost;
        continue;
      }

      if (cmd === '\\binom' || cmd === '\\dbinom' || cmd === '\\tbinom') {
        let cur = skipInlineSpaces(cleaned, afterCmd);
        let top = '';
        let bot = '';
        if (cleaned[cur] === '{') [top, cur] = readBracedGroup(cleaned, cur);
        cur = skipInlineSpaces(cleaned, cur);
        if (cleaned[cur] === '{') [bot, cur] = readBracedGroup(cleaned, cur);
        const [post, afterPost] = readAttachedPostfixes(cleaned, cur);
        nodes.push({
          kind: 'binom',
          latex: `${cmd}${top}${bot}${post}`,
          startOffset: nodeStart,
          endOffset: afterPost,
        });
        i = afterPost;
        continue;
      }

      if (cmd === '\\sqrt') {
        let cur = skipInlineSpaces(cleaned, afterCmd);
        let opt = '';
        let body = '';
        if (cleaned[cur] === '[') {
          [opt, cur] = readOptionalBracketGroup(cleaned, cur);
          cur = skipInlineSpaces(cleaned, cur);
        }
        if (cleaned[cur] === '{') {
          [body, cur] = readBracedGroup(cleaned, cur);
        }
        const [post, afterPost] = readAttachedPostfixes(cleaned, cur);
        nodes.push({
          kind: 'radical',
          latex: `${cmd}${opt}${body}${post}`,
          startOffset: nodeStart,
          endOffset: afterPost,
        });
        i = afterPost;
        continue;
      }

      if (TEXT_COMMANDS.has(cmd)) {
        let cur = skipInlineSpaces(cleaned, afterCmd);
        let body = '';
        if (cleaned[cur] === '{') {
          [body, cur] = readBracedGroup(cleaned, cur);
        }
        const [post, afterPost] = readAttachedPostfixes(cleaned, cur);
        nodes.push({
          kind: 'text_block',
          latex: `${cmd}${body}${post}`,
          startOffset: nodeStart,
          endOffset: afterPost,
        });
        i = afterPost;
        continue;
      }

      if (MODIFIER_COMMANDS.has(cmd)) {
        let cur = skipInlineSpaces(cleaned, afterCmd);
        let body = '';
        if (cleaned[cur] === '{') {
          [body, cur] = readBracedGroup(cleaned, cur);
        } else if (cleaned[cur] === '\\') {
          [body, cur] = readLatexCommand(cleaned, cur);
        } else if (cur < cleaned.length) {
          body = cleaned[cur];
          cur++;
        }
        const [post, afterPost] = readAttachedPostfixes(cleaned, cur);
        nodes.push({
          kind: 'atom',
          latex: `${cmd}${body}${post}`,
          startOffset: nodeStart,
          endOffset: afterPost,
        });
        i = afterPost;
        continue;
      }

      if (BIG_OPERATORS.has(cmd)) {
        const [post, afterPost] = readAttachedPostfixes(cleaned, afterCmd);
        nodes.push({
          kind: 'big_operator',
          latex: `${cmd}${post}`,
          startOffset: nodeStart,
          endOffset: afterPost,
        });
        i = afterPost;
        continue;
      }

      if (FUNCTION_COMMANDS.has(cmd)) {
        const [post, afterPost] = readAttachedPostfixes(cleaned, afterCmd);
        const [arg, afterArg] = readFunctionArgument(cleaned, afterPost);
        nodes.push({
          kind: 'function_call',
          latex: `${cmd}${post}${arg}`,
          startOffset: nodeStart,
          endOffset: afterArg,
        });
        i = afterArg;
        continue;
      }

      if (RELATIONAL_COMMANDS.has(cmd)) {
        nodes.push({
          kind: 'relational_op',
          latex: cmd,
          startOffset: nodeStart,
          endOffset: afterCmd,
        });
        i = afterCmd;
        continue;
      }

      if (PHRASE_CONNECTOR_COMMANDS.has(cmd) || QUANTIFIER_COMMANDS.has(cmd)) {
        const [post, afterPost] = readAttachedPostfixes(cleaned, afterCmd);
        nodes.push({
          kind: 'atom',
          latex: `${cmd}${post}`,
          startOffset: nodeStart,
          endOffset: afterPost,
        });
        i = afterPost;
        continue;
      }

      if (BINARY_OP_COMMANDS.has(cmd)) {
        nodes.push({
          kind: 'binary_op',
          latex: cmd,
          startOffset: nodeStart,
          endOffset: afterCmd,
        });
        i = afterCmd;
        continue;
      }

      if (MULT_OP_COMMANDS.has(cmd)) {
        nodes.push({
          kind: 'mult_op',
          latex: cmd,
          startOffset: nodeStart,
          endOffset: afterCmd,
        });
        i = afterCmd;
        continue;
      }

      // Default command (Greek letters like \alpha, \theta, \Delta, \infty, \hbar, \varepsilon, etc.)
      let cur = afterCmd;
      if (cur < cleaned.length && cleaned[cur] === '{') {
        const [, nextBrace] = readBracedGroup(cleaned, cur);
        cur = nextBrace;
      }
      const [post, afterPost] = readAttachedPostfixes(cleaned, cur);
      nodes.push({
        kind: 'atom',
        latex: cleaned.slice(i, cur) + post,
        startOffset: nodeStart,
        endOffset: afterPost,
      });
      i = afterPost;
      continue;
    }

    // 5. Check for relational characters: `=`, `<`, `>`
    if (cleaned[i] === '=' || cleaned[i] === '<' || cleaned[i] === '>') {
      nodes.push({
        kind: 'relational_op',
        latex: cleaned[i],
        startOffset: nodeStart,
        endOffset: i + 1,
      });
      i++;
      continue;
    }

    // 6. Check for additive/subtractive operators: `+`, `-`
    if (cleaned[i] === '+' || cleaned[i] === '-') {
      nodes.push({
        kind: 'binary_op',
        latex: cleaned[i],
        startOffset: nodeStart,
        endOffset: i + 1,
      });
      i++;
      continue;
    }

    // 7. Check for multiplicative/divisive ASCII operators: `*`, `/`
    if (cleaned[i] === '*' || cleaned[i] === '/') {
      nodes.push({
        kind: 'mult_op',
        latex: cleaned[i],
        startOffset: nodeStart,
        endOffset: i + 1,
      });
      i++;
      continue;
    }

    // 8. Check for punctuation: `,`, `;`, `:`
    if (cleaned[i] === ',' || cleaned[i] === ';' || cleaned[i] === ':') {
      nodes.push({
        kind: 'punctuation',
        latex: cleaned[i],
        startOffset: nodeStart,
        endOffset: i + 1,
      });
      i++;
      continue;
    }

    // 9. Numbers (including decimals like `3.14` or `2.303`)
    if (/[0-9]/.test(cleaned[i])) {
      while (i < cleaned.length && /[0-9.]/.test(cleaned[i])) i++;
      const [post, afterPost] = readAttachedPostfixes(cleaned, i);
      i = afterPost;
      nodes.push({
        kind: 'atom',
        latex: cleaned.slice(nodeStart, i),
        startOffset: nodeStart,
        endOffset: i,
      });
      continue;
    }

    // 10. Single variable letter + attached scripts/factorials (`x^2`, `a_n`, `n!`, `r`)
    if (/[a-zA-Z]/.test(cleaned[i])) {
      i++;
      const [post, afterPost] = readAttachedPostfixes(cleaned, i);
      i = afterPost;
      nodes.push({
        kind: 'atom',
        latex: cleaned.slice(nodeStart, i),
        startOffset: nodeStart,
        endOffset: i,
      });
      continue;
    }

    // 11. Stray closing delimiters or any other single character: attach safely to previous node if possible
    const ch = cleaned[i];
    i++;
    const [post, afterPost] = readAttachedPostfixes(cleaned, i);
    i = afterPost;
    const fragment = ch + post;
    if (nodes.length > 0 && (ch === '^' || ch === '_' || ch === ')' || ch === ']' || ch === '}' || ch === '!')) {
      nodes[nodes.length - 1].latex += fragment;
      nodes[nodes.length - 1].endOffset = i;
    } else {
      nodes.push({
        kind: 'atom',
        latex: fragment,
        startOffset: nodeStart,
        endOffset: i,
      });
    }
  }

  return mergeCohesiveSubunits(nodes, cleaned);
}

/**
 * Joins a list of `MathAstNode`s or tile strings into valid LaTeX with intelligent spacing:
 * - Preserves command boundaries (e.g., `\sin A` + `\cos B` -> `\sin A \cos B`)
 * - Preserves tight variable-bracket boundaries (e.g., `r` + `(\cos\theta + i\sin\theta)` -> `r(\cos\theta + i\sin\theta)`)
 * - Preserves tight single-letter monomials (e.g. `2` + `m` + `g` + `h` -> `2mgh`, `q_1` + `q_2` -> `q_1 q_2`)
 * - Adds spaces around relational and binary operators for clean canonical LaTeX formatting
 */
export function joinTilesToLatex(tiles: string[]): string {
  const nonEmpty = tiles.filter((t) => t != null && t.length > 0);
  if (nonEmpty.length === 0) return '';

  let result = nonEmpty[0];
  for (let idx = 1; idx < nonEmpty.length; idx++) {
    const prev = result;
    const lastTileTrim = nonEmpty[idx - 1].trim();
    const curr = nonEmpty[idx];
    const currTrim = curr.trimStart();

    const eitherIsOperator =
      /^(=|<|>|\\ne|\\neq|\\le|\\leq|\\ge|\\geq|\\approx|\\equiv|\\sim|\\propto|\\implies|\\Rightarrow|\\iff|\\Leftrightarrow|\\subset|\\subseteq|\\supset|\\supseteq|\+|-|\\pm|\\mp|\\cup|\\cap|\\setminus|\\cdot|\\times|\\div)$/.test(
        lastTileTrim
      ) ||
      /^(=|<|>|\\ne|\\neq|\\le|\\leq|\\ge|\\geq|\\approx|\\equiv|\\sim|\\propto|\\implies|\\Rightarrow|\\iff|\\Leftrightarrow|\+|-|\\pm|\\mp|\\cup|\\cap|\\setminus|\\cdot|\\times|\\div)$/.test(
        currTrim
      );

    // Check if `lastTileTrim` ends with `,` or `;` or `\quad` or `\qquad` or `\ `
    const prevEndsWithPunctOrQuad = /[,;:]\s*(\\(?:quad|qquad| ))?$/.test(lastTileTrim);

    // Check if `lastTileTrim` is a single letter or prefix `f`, `P`, `n`, `r` and `currTrim` starts with `(` or `[`
    const isTightPrefixCall =
      /^[a-zA-Z0-9_^{}\\]+$/.test(lastTileTrim) &&
      !lastTileTrim.startsWith('\\') &&
      (currTrim.startsWith('(') || currTrim.startsWith('['));

    // Check if `lastTileTrim` is a plain single letter/number (`T`, `r`, `2`, `4`) and `currTrim` is a variable or Greek symbol without space (`\Delta S`, `e^{i\theta}`)
    const isTightMonomialPair =
      /^[0-9a-zA-Z]+$/.test(lastTileTrim) &&
      (/^[a-zA-Z](\^[^\s]+|_[^\s]+)?$/.test(currTrim) || /^\\[a-zA-Z]+$/.test(currTrim));

    // Check if `lastTileTrim` ends with a backslash command name (letters) and `currTrim` starts with a letter/number
    const needsCommandSpace = /\\[a-zA-Z]+$/.test(lastTileTrim) && /^[a-zA-Z0-9]/.test(currTrim);

    const needsSpaceBetweenFactors =
      !isTightPrefixCall &&
      !isTightMonomialPair &&
      (eitherIsOperator ||
        prevEndsWithPunctOrQuad ||
        needsCommandSpace ||
        currTrim.startsWith('\\') ||
        lastTileTrim.endsWith('}') ||
        lastTileTrim.endsWith(')') ||
        lastTileTrim.endsWith(']') ||
        /[a-zA-Z0-9!]$/.test(lastTileTrim));

    if (prev.endsWith(' ') || curr.startsWith(' ')) {
      result = prev + curr;
    } else if (needsSpaceBetweenFactors) {
      result = `${prev} ${curr}`;
    } else {
      result = `${prev}${curr}`;
    }
  }
  return result;
}

/**
 * Pass 1: Merge cohesive subunits that must NEVER be split across tiles:
 * 1. Leading unary sign (`-` or `+` or `\pm`) at the start of an expression, after `(`, `,`, or after a relational operator (`=`, `\le`, etc.)
 * 2. Numeric or simple coefficient before a function call (`2\sin A`, `4\cos^3 \theta`)
 * 3. Prefix function/measure notation where a single identifier precedes a parenthesized argument (`n(A \cup B)`, `P(A \mid B)`, `f(x)`, `\text{Dom}(f)`)
 * 4. Punctuation + spacing (`f: A \to B, \quad` keeps `, \quad` attached to the preceding clause)
 */
function mergeCohesiveSubunits(rawNodes: MathAstNode[], sourceLatex: string): MathAstNode[] {
  const pass1: MathAstNode[] = [];

  for (let i = 0; i < rawNodes.length; i++) {
    const cur = rawNodes[i];

    // Attach punctuation (`,`, `;`, `:`) and any immediate `\quad`/`\qquad`/`\ ` to the previous node
    if (cur.kind === 'punctuation') {
      if (cur.latex === ':' && pass1.length > 0) {
        pass1[pass1.length - 1].latex += ':';
        pass1[pass1.length - 1].endOffset = cur.endOffset;
        continue;
      }
      if (pass1.length > 0) {
        let punctLatex = cur.latex;
        let endOff = cur.endOffset;
        if (i + 1 < rawNodes.length && rawNodes[i + 1].kind === 'spacing') {
          punctLatex += ` ${rawNodes[i + 1].latex}`;
          endOff = rawNodes[i + 1].endOffset;
          i++;
        }
        pass1[pass1.length - 1].latex += punctLatex;
        pass1[pass1.length - 1].endOffset = endOff;
        continue;
      }
    }

    // Attach standalone `\quad` / `\qquad` / `\ ` to previous node
    if (cur.kind === 'spacing' && pass1.length > 0) {
      pass1[pass1.length - 1].latex += ` ${cur.latex}`;
      pass1[pass1.length - 1].endOffset = cur.endOffset;
      continue;
    }

    // Merge `\text{Dom}` + `(f)` or `\text{Range}` + `(f)` into a single cohesive unit `\text{Dom}(f)`
    if (
      cur.kind === 'text_block' &&
      i + 1 < rawNodes.length &&
      rawNodes[i + 1].kind === 'bracket_group' &&
      rawNodes[i + 1].latex.startsWith('(')
    ) {
      const nextNode = rawNodes[i + 1];
      pass1.push({
        kind: 'function_call',
        latex: sourceLatex.slice(cur.startOffset, nextNode.endOffset),
        startOffset: cur.startOffset,
        endOffset: nextNode.endOffset,
      });
      i++;
      continue;
    }

    // Prefix function call or set cardinality: `n` + `(A \cup B)` -> `n(A \cup B)`, `P` + `(E)` -> `P(E)`, `f` + `(x)` -> `f(x)`, `(C_r)^2`
    if (
      cur.kind === 'atom' &&
      /^[a-zA-Z](?:_[a-zA-Z0-9]+)?$/.test(cur.latex) &&
      i + 1 < rawNodes.length &&
      rawNodes[i + 1].kind === 'bracket_group' &&
      rawNodes[i + 1].latex.startsWith('(')
    ) {
      const nextNode = rawNodes[i + 1];
      if (nextNode.latex.length <= 16) {
        pass1.push({
          kind: 'function_call',
          latex: sourceLatex.slice(cur.startOffset, nextNode.endOffset),
          startOffset: cur.startOffset,
          endOffset: nextNode.endOffset,
        });
        i++;
        continue;
      }
    }

    // Big operator + immediate summand/integrand on LHS of equation: e.g. `\sum_{r=0}^n` + `(C_r)^2` -> `\sum_{r=0}^n (C_r)^2`
    if (
      cur.kind === 'big_operator' &&
      i + 1 < rawNodes.length &&
      (rawNodes[i + 1].kind === 'bracket_group' || rawNodes[i + 1].kind === 'atom') &&
      i + 2 < rawNodes.length &&
      rawNodes[i + 2].kind === 'relational_op'
    ) {
      const nextNode = rawNodes[i + 1];
      pass1.push({
        kind: 'big_operator',
        latex: sourceLatex.slice(cur.startOffset, nextNode.endOffset),
        startOffset: cur.startOffset,
        endOffset: nextNode.endOffset,
      });
      i++;
      continue;
    }

    // Coefficient + function_call: e.g. `2` + `\sin A` -> `2\sin A`, `3` + `\cos \theta` -> `3\cos \theta`
    if (
      cur.kind === 'atom' &&
      /^[0-9]+$/.test(cur.latex) &&
      i + 1 < rawNodes.length &&
      rawNodes[i + 1].kind === 'function_call'
    ) {
      const nextNode = rawNodes[i + 1];
      pass1.push({
        kind: 'function_call',
        latex: sourceLatex.slice(cur.startOffset, nextNode.endOffset),
        startOffset: cur.startOffset,
        endOffset: nextNode.endOffset,
      });
      i++;
      continue;
    }

    pass1.push({ ...cur });
  }

  // Pass 2: Merge unary leading signs (`-`, `+`, `\pm`) at the beginning of the expression or immediately after `relational_op`
  const pass2: MathAstNode[] = [];
  for (let i = 0; i < pass1.length; i++) {
    const cur = pass1[i];
    const prev = pass2.length > 0 ? pass2[pass2.length - 1] : null;
    const isUnaryPosition =
      prev === null ||
      prev.kind === 'relational_op' ||
      /[,;:]\s*(\\(?:quad|qquad| ))?$/.test(prev.latex);

    if (
      isUnaryPosition &&
      cur.kind === 'binary_op' &&
      (cur.latex === '-' || cur.latex === '+' || cur.latex === '\\pm' || cur.latex === '\\mp') &&
      i + 1 < pass1.length &&
      pass1[i + 1].kind !== 'relational_op' &&
      pass1[i + 1].kind !== 'binary_op'
    ) {
      const nextNode = pass1[i + 1];
      pass2.push({
        kind: nextNode.kind,
        latex: sourceLatex.slice(cur.startOffset, nextNode.endOffset),
        startOffset: cur.startOffset,
        endOffset: nextNode.endOffset,
      });
      i++;
      continue;
    }

    pass2.push(cur);
  }

  return pass2;
}

/**
 * Groups multiplicative factors within a single term (between `+` / `-` / `=` boundaries)
 * into balanced, readable tiles, preserving exact substrings from `sourceLatex` whenever adjacent nodes are merged.
 */
function segmentSingleTermFactors(
  termNodes: MathAstNode[],
  context: 'part_of_sum' | 'sole_rhs_term' | 'lhs_of_equation',
  sourceLatex: string
): string[] {
  if (termNodes.length === 0) return [];
  if (termNodes.length === 1) return [termNodes[0].latex];

  const sliceNodes = (nodes: MathAstNode[]): string => {
    if (nodes.length === 0) return '';
    return sourceLatex.slice(nodes[0].startOffset, nodes[nodes.length - 1].endOffset).trim();
  };

  const fullTerm = sliceNodes(termNodes);

  // Check if this term is a quantifier or mapping phrase (contains `:`, `\to`, `\in`, `\forall`, `\exists`)
  if (/(\\to|\\mapsto|\\in|\\notin|\\forall|\\exists|:)/.test(fullTerm)) {
    const phraseChunks: string[] = [];
    let currentBuf: MathAstNode[] = [];
    for (const node of termNodes) {
      if (node.kind === 'text_block') {
        if (currentBuf.length > 0) {
          phraseChunks.push(sliceNodes(currentBuf));
          currentBuf = [];
        }
        phraseChunks.push(node.latex);
      } else {
        currentBuf.push(node);
      }
    }
    if (currentBuf.length > 0) {
      phraseChunks.push(sliceNodes(currentBuf));
    }
    return phraseChunks;
  }

  const groups: string[] = [];
  let atomBuffer: MathAstNode[] = [];

  const flushAtomBuffer = () => {
    if (atomBuffer.length === 0) return;
    groups.push(sliceNodes(atomBuffer));
    atomBuffer = [];
  };

  for (let i = 0; i < termNodes.length; i++) {
    const node = termNodes[i];

    // If `node` is a `\left(...\right)` bracket group immediately preceded by a fraction/atom with NO space in `sourceLatex`
    // (e.g. `\frac{E_a}{R}\left(\frac{1}{T_1} - \frac{1}{T_2}\right)`), keep them separate ONLY if there's space or split cleanly:
    // Note: if we split `\frac{E_a}{R}` and `\left(...\right)`, `joinTilesToLatex` adds a space between `}` and `\left`,
    // so if `sourceLatex` had NO space between `}` and `\left`, keeping them together or handling `\left` in `joinTilesToLatex` ensures exact match!
    if (
      node.kind === 'fraction' ||
      node.kind === 'radical' ||
      node.kind === 'binom' ||
      node.kind === 'big_operator' ||
      node.kind === 'function_call' ||
      node.kind === 'bracket_group' ||
      node.kind === 'combinatorics' ||
      node.kind === 'text_block'
    ) {
      flushAtomBuffer();
      groups.push(node.latex);
    } else if (node.kind === 'mult_op') {
      flushAtomBuffer();
      groups.push(node.latex);
    } else {
      atomBuffer.push(node);
    }
  }
  flushAtomBuffer();

  if (context === 'part_of_sum') {
    const hasFractionOrBigOp = termNodes.some(
      (n) => n.kind === 'fraction' || n.kind === 'big_operator' || n.kind === 'radical'
    );
    if (!hasFractionOrBigOp && fullTerm.length <= 20) {
      return [fullTerm];
    }
    if (groups.length === 2 && fullTerm.length <= 18) {
      return [fullTerm];
    }
  }

  if (context === 'lhs_of_equation') {
    const complexFactorCount = termNodes.filter(
      (n) =>
        n.kind === 'function_call' ||
        n.kind === 'fraction' ||
        n.kind === 'radical' ||
        n.kind === 'bracket_group' ||
        n.kind === 'big_operator'
    ).length;
    if (complexFactorCount < 2 && fullTerm.length <= 24) {
      return [fullTerm];
    }
  }

  // Verify that joining `groups` with `joinTilesToLatex` matches `fullTerm`; if a tight LaTeX boundary
  // like `\frac{E_a}{R}\left(` had no space in `sourceLatex`, merge the tight pair so reconstruction is 100% lossless.
  if (groups.length > 1 && joinTilesToLatex(groups) !== fullTerm) {
    // Check if merging adjacent tight groups restores exact match
    const repaired: string[] = [groups[0]];
    for (let g = 1; g < groups.length; g++) {
      const candidateJoin = joinTilesToLatex([repaired[repaired.length - 1], groups[g]]);
      if (!fullTerm.includes(candidateJoin)) {
        repaired[repaired.length - 1] = `${repaired[repaired.length - 1]}${groups[g]}`;
      } else {
        repaired.push(groups[g]);
      }
    }
    return repaired;
  }

  return groups;
}

/**
 * Segments a single clause (no top-level `, \quad` boundaries) into hierarchical tiles.
 */
function segmentClauseNodes(clauseNodes: MathAstNode[], sourceLatex: string): string[] {
  if (clauseNodes.length === 0) return [];

  // 1. Split by top-level `relational_op` (`=`, `\le`, `\ge`, `\neq`, `\Rightarrow`, etc.)
  const relationalSegments: { op?: string; nodes: MathAstNode[] }[] = [];
  let currentNodes: MathAstNode[] = [];

  for (const node of clauseNodes) {
    if (node.kind === 'relational_op') {
      relationalSegments.push({ nodes: currentNodes });
      relationalSegments.push({ op: node.latex, nodes: [] });
      currentNodes = [];
    } else {
      currentNodes.push(node);
    }
  }
  if (currentNodes.length > 0) {
    relationalSegments.push({ nodes: currentNodes });
  }

  const tiles: string[] = [];
  const hasRelational = relationalSegments.some((s) => s.op !== undefined);

  for (let r = 0; r < relationalSegments.length; r++) {
    const seg = relationalSegments[r];
    if (seg.op !== undefined) {
      tiles.push(seg.op);
      continue;
    }

    const exprNodes = seg.nodes;
    if (exprNodes.length === 0) continue;

    // 2. Check for top-level additive/subtractive/set operators (`+`, `-`, `\pm`, `\mp`, `\cup`, `\cap`)
    const additiveParts: { op?: string; nodes: MathAstNode[] }[] = [];
    let termBuf: MathAstNode[] = [];

    for (const node of exprNodes) {
      if (node.kind === 'binary_op') {
        if (termBuf.length > 0) {
          additiveParts.push({ nodes: termBuf });
          termBuf = [];
        }
        additiveParts.push({ op: node.latex, nodes: [] });
      } else {
        termBuf.push(node);
      }
    }
    if (termBuf.length > 0) {
      additiveParts.push({ nodes: termBuf });
    }

    const termCount = additiveParts.filter((p) => p.op === undefined && p.nodes.length > 0).length;

    if (termCount > 1) {
      // Multi-term sum/difference/set expression:
      for (const part of additiveParts) {
        if (part.op !== undefined) {
          tiles.push(part.op);
        } else {
          const factorTiles = segmentSingleTermFactors(part.nodes, 'part_of_sum', sourceLatex);
          tiles.push(...factorTiles);
        }
      }
    } else {
      // Single-term expression on this side of `=` (or standalone RHS):
      const isLhs = hasRelational && r === 0 && relationalSegments.length > 1;
      const factorTiles = segmentSingleTermFactors(
        exprNodes,
        isLhs ? 'lhs_of_equation' : 'sole_rhs_term',
        sourceLatex
      );
      tiles.push(...factorTiles);
    }
  }

  return tiles;
}

/**
 * Primary Entry Point:
 * Segments any mathematical expression or full formula LaTeX into a hierarchical,
 * context-aware sequence of complete, meaningful mathematical tiles, along with
 * structurally plausible distractor tiles and a deterministically shuffled tile bank.
 *
 * Guarantees:
 * 1. Every tile is a valid, self-contained KaTeX-renderable mathematical unit.
 * 2. Never produces orphaned parentheses `(`, `)`, `[`, `]`, braces `{`, `}`, or naked scripts `^2`, `_n`.
 * 3. `joinTilesToLatex(segmentFormulaIntoTiles(latex).solutionTiles)` reconstructs the exact mathematical formula.
 */
export function segmentFormulaIntoTiles(latex: string): SegmentedFormulaTiles {
  const cleaned = String(latex ?? '').trim();
  if (!cleaned) {
    return { solutionTiles: [], distractorTiles: [], bankTokens: [] };
  }

  const nodes = scanMathematicalNodes(cleaned);
  if (nodes.length === 0) {
    return { solutionTiles: [cleaned], distractorTiles: [], bankTokens: [cleaned] };
  }

  // Split at clause boundaries (where a node ends with `,` or `;` or `, \quad` or `, \ `)
  const clauses: MathAstNode[][] = [];
  let currentClause: MathAstNode[] = [];

  for (const node of nodes) {
    currentClause.push(node);
    if (/[,;]\s*(\\(?:quad|qquad| ))?$/.test(node.latex)) {
      clauses.push(currentClause);
      currentClause = [];
    }
  }
  if (currentClause.length > 0) {
    clauses.push(currentClause);
  }

  let allTiles: string[] = [];
  for (const clause of clauses) {
    const clauseTiles = segmentClauseNodes(clause, cleaned);
    allTiles.push(...clauseTiles);
  }

  // Cap excessively fragmented tiles (> 9 tiles) by merging adjacent non-operator or additive term pairs
  if (allTiles.length > 9) {
    allTiles = compactExcessiveTiles(allTiles, 9);
  }

  const solutionTiles = allTiles.filter((t) => t.trim().length > 0);
  const distractorTiles = generateContextualTileDistractors(solutionTiles, 3);
  const combinedBank = [...solutionTiles, ...distractorTiles];
  const bankTokens = shuffleTileBankDeterministic(combinedBank, cleaned);

  return {
    solutionTiles,
    distractorTiles,
    bankTokens,
  };
}

/**
 * Compacts a tile array if it exceeds `maxTiles` by merging adjacent factor tiles
 * or additive subexpressions (never merging across `=` or clause boundaries).
 */
function compactExcessiveTiles(tiles: string[], maxTiles: number): string[] {
  let result = [...tiles];

  // Pass 1: Merge adjacent multiplicative factor tiles (neither is relational or additive operator)
  while (result.length > maxTiles) {
    let mergedInPass = false;
    const next: string[] = [];
    for (let i = 0; i < result.length; i++) {
      if (
        !mergedInPass &&
        i + 1 < result.length &&
        !isOperatorTile(result[i]) &&
        !isOperatorTile(result[i + 1]) &&
        !/[,;]\s*(\\(?:quad|qquad| ))?$/.test(result[i])
      ) {
        next.push(joinTilesToLatex([result[i], result[i + 1]]));
        i++;
        mergedInPass = true;
      } else {
        next.push(result[i]);
      }
    }
    result = next;
    if (!mergedInPass) break;
  }

  // Pass 2: If still > maxTiles, merge `term + term` into a combined subexpression tile
  while (result.length > maxTiles) {
    let mergedInPass = false;
    const next: string[] = [];
    for (let i = 0; i < result.length; i++) {
      if (
        !mergedInPass &&
        i + 2 < result.length &&
        !isRelationalTile(result[i]) &&
        isAdditiveOperatorTile(result[i + 1]) &&
        !isRelationalTile(result[i + 2]) &&
        result[i].length + result[i + 2].length <= 28
      ) {
        next.push(joinTilesToLatex([result[i], result[i + 1], result[i + 2]]));
        i += 2;
        mergedInPass = true;
      } else {
        next.push(result[i]);
      }
    }
    result = next;
    if (!mergedInPass) break;
  }

  return result;
}

export function isRelationalTile(tile: string): boolean {
  const t = tile.trim();
  return (
    t === '=' ||
    t === '<' ||
    t === '>' ||
    RELATIONAL_COMMANDS.has(t)
  );
}

export function isAdditiveOperatorTile(tile: string): boolean {
  const t = tile.trim();
  return (
    t === '+' ||
    t === '-' ||
    BINARY_OP_COMMANDS.has(t)
  );
}

export function isOperatorTile(tile: string): boolean {
  const t = tile.trim();
  return (
    isRelationalTile(t) ||
    isAdditiveOperatorTile(t) ||
    MULT_OP_COMMANDS.has(t) ||
    t === '*' ||
    t === '/'
  );
}

/**
 * Validates that a tile string is a complete, well-formed mathematical fragment:
 * - Balanced `{` and `}`
 * - Not a bare bracket `(`, `)`, `[`, `]`
 * - Not a detached script `^2`, `_n`, `^`, `_`
 * - Not ending with a dangling `\`
 */
export function isValidMathematicalTile(tile: string): boolean {
  const t = formatTileForDisplay(tile);
  if (!t) return false;

  // Never allow isolated brackets or braces
  if (/^[()[\]{}]$/.test(t)) return false;

  // Never allow detached superscript/subscript starts
  if (/^[\^_]/.test(t)) return false;

  // Never allow dangling backslash
  if (/(?:^|[^\\])\\$/.test(t)) return false;

  // Check balanced curly braces `{` and `}`
  let braceDepth = 0;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '\\') {
      i++;
      continue;
    }
    if (t[i] === '{') braceDepth++;
    else if (t[i] === '}') {
      braceDepth--;
      if (braceDepth < 0) return false;
    }
  }
  if (braceDepth !== 0) return false;

  return true;
}

/**
 * Generates structurally plausible, mathematically well-formed distractor tiles
 * that match the visual granularity and notation of the correct tiles.
 */
export function generateContextualTileDistractors(
  correctTiles: string[],
  maxDistractors = 3
): string[] {
  const correctSet = new Set(correctTiles.map((t) => t.trim()));
  const candidates: string[] = [];

  for (const tile of correctTiles) {
    const t = tile.trim();
    if (!t || isOperatorTile(t)) continue;

    // 1. Sign/operation mutations inside compound tiles (e.g. `1 + \tan^2 A` -> `1 - \tan^2 A`, `(\cos \theta + i\sin \theta)` -> `(\cos \theta - i\sin \theta)`)
    if (t.includes('+')) {
      candidates.push(t.replace('+', '-'));
    } else if (t.includes('-') && !t.startsWith('-')) {
      candidates.push(t.replace('-', '+'));
    }

    // 2. Trigonometric pair swaps (`\sin` <-> `\cos`, `\tan` <-> `\cot`)
    if (/\\sin(?![a-zA-Z])/.test(t)) {
      candidates.push(t.replace(/\\sin(?![a-zA-Z])/g, '\\cos'));
    } else if (/\\cos(?![a-zA-Z])/.test(t)) {
      candidates.push(t.replace(/\\cos(?![a-zA-Z])/g, '\\sin'));
    }
    if (/\\tan(?![a-zA-Z])/.test(t)) {
      candidates.push(t.replace(/\\tan(?![a-zA-Z])/g, '\\cot'));
    }

    // 3. Set operator swaps (`\cup` <-> `\cap`, `\subset` <-> `\supset`, `\forall` <-> `\exists`, `\in` <-> `\notin`)
    if (t.includes('\\cup')) {
      candidates.push(t.replace(/\\cup(?![a-zA-Z])/g, '\\cap'));
    } else if (t.includes('\\cap')) {
      candidates.push(t.replace(/\\cap(?![a-zA-Z])/g, '\\cup'));
    }
    if (t.includes('\\forall')) {
      candidates.push(t.replace(/\\forall(?![a-zA-Z])/g, '\\exists'));
    } else if (/\\in(?![a-zA-Z])/.test(t)) {
      candidates.push(t.replace(/\\in(?![a-zA-Z])/g, '\\notin'));
    }

    // 4. Interval boundary & infinity variations (`[0, \infty)` -> `(0, \infty)`, `(-\infty, \infty)`)
    if (t.includes('\\infty')) {
      if (t.startsWith('[0,')) {
        candidates.push(t.replace(/^\[0,/, '(0,'));
      } else if (t.startsWith('(0,')) {
        candidates.push(t.replace(/^\(0,/, '[0,'));
      }
      if (!t.includes('-\\infty')) {
        candidates.push(t.replace('[0, \\infty)', '(-\\infty, \\infty)'));
      }
    }

    // 5. Exponent / coefficient variations (`^2` <-> `^3`, `2` <-> `4`, `\frac{1}{2}` <-> `\frac{1}{3}`)
    if (t.includes('^2')) {
      candidates.push(t.replace(/\^2/g, '^3'));
    } else if (t.includes('^3')) {
      candidates.push(t.replace(/\^3/g, '^2'));
    }

    if (t === '\\frac{1}{2}') {
      candidates.push('\\frac{1}{3}', '2');
    } else if (t.startsWith('\\frac{')) {
      if (t.includes('2')) {
        candidates.push(t.replace('2', '4'));
      } else if (t.includes('4')) {
        candidates.push(t.replace('4', '2'));
      }
    }
  }

  // Add operator distractors only if the correct tiles actually use operators
  if (correctSet.has('+')) candidates.push('-');
  else if (correctSet.has('-')) candidates.push('+');
  if (correctSet.has('\\cup')) candidates.push('\\cap');
  else if (correctSet.has('\\cap')) candidates.push('\\cup');
  if (correctSet.has('\\le')) candidates.push('\\ge');
  else if (correctSet.has('\\ge')) candidates.push('\\le');

  const uniqueDistractors: string[] = [];
  const seen = new Set<string>(correctSet);

  for (const cand of candidates) {
    const cleanCand = cand.trim();
    if (!cleanCand || seen.has(cleanCand)) continue;
    if (!isValidMathematicalTile(cleanCand)) continue;
    seen.add(cleanCand);
    uniqueDistractors.push(cleanCand);
    if (uniqueDistractors.length >= maxDistractors) break;
  }

  return uniqueDistractors;
}

/**
 * Formats a tile's LaTeX for clean visual display inside a tile badge:
 * strips trailing `\quad` / `\qquad` / `\ ` spacing commands so the badge padding remains symmetric,
 * while the underlying `token` string retains the exact LaTeX for lossless reconstruction.
 */
export function formatTileForDisplay(tileLatex: string): string {
  return String(tileLatex ?? '')
    .replace(/\s*\\(?:quad|qquad| )\s*$/g, '')
    .trim();
}

/**
 * Deterministic shuffle of a tile bank (correct tiles + distractors) so that
 * identical formulas produce a consistent, non-trivial tile bank order.
 */
export function shuffleTileBankDeterministic(tiles: string[], seedStr: string): string[] {
  const arr = [...tiles];
  let hash = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    hash ^= seedStr.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  for (let i = arr.length - 1; i > 0; i--) {
    hash ^= i + 1;
    hash = Math.imul(hash, 16777619);
    const j = Math.abs(hash) % (i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  // Ensure the shuffled order isn't accidentally identical to the original order when length >= 2
  if (arr.length >= 2 && arr.every((val, idx) => val === tiles[idx])) {
    const tmp = arr[0];
    arr[0] = arr[arr.length - 1];
    arr[arr.length - 1] = tmp;
  }
  return arr;
}
