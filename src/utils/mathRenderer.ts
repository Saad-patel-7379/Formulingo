declare global {
  interface Window {
    katex?: {
      renderToString: (latex: string, options?: Record<string, unknown>) => string;
    };
  }
}

export function escapeHtml(str: unknown): string {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const escapeAttr = escapeHtml;

export function renderMathOffline(latex: string): string {
  if (!latex) return '';
  let s = String(latex);
  s = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // Preserve escaped literal braces \{ and \} before stripping grouping braces
  s = s.replace(/\\\{/g, '@@LBRACE@@').replace(/\\\}/g, '@@RBRACE@@');
  s = s.replace(/\\square/g, '<span class="m-blank">□</span>');
  s = s.replace(/\\begin\{cases\}([\s\S]*?)\\end\{cases\}/g, (_, body) => {
    const rows = body
      .split(/\\\\/)
      .map((r: string) => r.replace(/&amp;/g, ' : ').trim())
      .join('<br/>');
    return (
      '<span style="display:inline-flex;align-items:center;"><span style="font-size:1.5em;margin-right:4px;">{</span><span style="text-align:left;font-size:0.9em;">' +
      rows +
      '</span></span>'
    );
  });
  s = s.replace(/\\left/g, '').replace(/\\right/g, '');
  s = s.replace(
    /\\(?:text|mathrm)\{([^{}]*)\}/g,
    '<span style="font-family:Inter,sans-serif;font-style:normal;">$1</span>'
  );
  s = s.replace(/\\mathbf\{([^{}]*)\}/g, '<strong>$1</strong>');
  s = s.replace(/\\(?:bar|overline)\{([^{}]*)\}/g, '<span style="text-decoration:overline;">$1</span>');
  s = s
    .replace(/\\mathbb\{R\}/g, 'ℝ')
    .replace(/\\mathbb\{N\}/g, 'ℕ')
    .replace(/\\mathbb\{C\}/g, 'ℂ')
    .replace(/\\mathbb\{Z\}/g, 'ℤ')
    .replace(/\\mathbb\{Q\}/g, 'ℚ');
  for (let i = 0; i < 3; i++) {
    s = s.replace(
      /\\sqrt(?:\[([^\]]*)\])?\{([^{}]*)\}/g,
      (_, idx, body) =>
        `<span class="m-sqrt">${idx ? `<sup>${idx}</sup>` : ''}<span class="m-sqrt-rad">√</span><span class="m-sqrt-body">${body}</span></span>`
    );
  }
  for (let i = 0; i < 3; i++) {
    s = s.replace(
      /\\(?:d|t|c)?frac\{([^{}]*)\}\{([^{}]*)\}/g,
      '<span class="m-frac"><span class="m-num">$1</span><span class="m-den">$2</span></span>'
    );
    s = s.replace(
      /\\(?:d|t)?binom\{([^{}]*)\}\{([^{}]*)\}/g,
      '(<span class="m-frac"><span class="m-num">$1</span><span class="m-den">$2</span></span>)'
    );
  }
  for (let i = 0; i < 3; i++) {
    s = s.replace(/\^\{([^{}]*)\}/g, '<sup>$1</sup>');
    s = s.replace(/_\{([^{}]*)\}/g, '<sub>$1</sub>');
  }
  s = s.replace(/\^(\\[a-zA-Z]+|[a-zA-Z0-9+\-])/g, '<sup>$1</sup>');
  s = s.replace(/_(\\[a-zA-Z]+|[a-zA-Z0-9+\-])/g, '<sub>$1</sub>');
  const symMap: Record<string, string> = {
    '\\\\alpha': 'α',
    '\\\\beta': 'β',
    '\\\\gamma': 'γ',
    '\\\\delta': 'δ',
    '\\\\Delta': 'Δ',
    '\\\\theta': 'θ',
    '\\\\omega': 'ω',
    '\\\\pi': 'π',
    '\\\\Pi': 'Π',
    '\\\\sigma': 'σ',
    '\\\\phi': 'ϕ',
    '\\\\psi': 'ψ',
    '\\\\lambda': 'λ',
    '\\\\mu': 'μ',
    '\\\\rho': 'ρ',
    '\\\\varepsilon': 'ε',
    '\\\\epsilon': 'ε',
    '\\\\infty': '∞',
    '\\\\cup': '∪',
    '\\\\cap': '∩',
    '\\\\setminus': '∖',
    '\\\\pm': '±',
    '\\\\mp': '∓',
    '\\\\times': '×',
    '\\\\cdot': '·',
    '\\\\div': '÷',
    '\\\\leq': '≤',
    '\\\\le': '≤',
    '\\\\geq': '≥',
    '\\\\ge': '≥',
    '\\\\neq': '≠',
    '\\\\ne': '≠',
    '\\\\equiv': '≡',
    '\\\\approx': '≈',
    '\\\\sim': '∼',
    '\\\\propto': '∝',
    '\\\\wedge': '∧',
    '\\\\vee': '∨',
    '\\\\land': '∧',
    '\\\\lor': '∨',
    '\\\\Rightarrow': '⇒',
    '\\\\implies': '⇒',
    '\\\\Leftrightarrow': '⇔',
    '\\\\iff': '⇔',
    '\\\\to': '→',
    '\\\\notin': '∉',
    '\\\\in': '∈',
    '\\\\subseteq': '⊆',
    '\\\\subset': '⊂',
    '\\\\supseteq': '⊇',
    '\\\\supset': '⊃',
    '\\\\forall': '∀',
    '\\\\exists': '∃',
    '\\\\partial': '∂',
    '\\\\int': '∫',
    '\\\\sum': '∑',
    '\\\\prod': '∏',
    '\\\\cdots': '⋯',
    '\\\\dots': '…',
    '\\\\ldots': '…',
    '\\\\triangle': '△',
    '\\\\angle': '∠',
    '\\\\perp': '⊥',
    '\\\\parallel': '∥',
    '\\\\mid': '|',
    '\\\\circ': '°',
    '\\\\AA': 'Å',
    '\\\\sin': 'sin',
    '\\\\cos': 'cos',
    '\\\\tan': 'tan',
    '\\\\cot': 'cot',
    '\\\\sec': 'sec',
    '\\\\csc': 'csc',
    '\\\\ln': 'ln',
    '\\\\log': 'log',
    '\\\\lim': 'lim',
    '\\\\max': 'max',
    '\\\\min': 'min',
    '\\\\exp': 'exp',
    '\\\\qquad': '&nbsp;&nbsp;&nbsp;',
    '\\\\quad': '&nbsp;&nbsp;',
    '\\\\,': '&thinsp;',
    '\\\\;': '&nbsp;',
    '\\\\!': '',
  };
  for (const [k, v] of Object.entries(symMap)) {
    s = s.replace(new RegExp(`${k}(?![a-zA-Z])`, 'g'), v);
  }
  s = s.replace(/[{}]/g, '');
  s = s.replace(/@@LBRACE@@/g, '{').replace(/@@RBRACE@@/g, '}');
  return '<span class="offline-math">' + s + '</span>';
}

export function renderMath(latex: string, displayMode = false): string {
  if (!latex) return '';
  const str = String(latex);
  if (typeof window !== 'undefined' && window.katex && typeof window.katex.renderToString === 'function') {
    try {
      const katexInput = str.replace(/\\square/g, '\\boxed{\\phantom{X}}');
      return (
        '<span class="math-render">' +
        window.katex.renderToString(katexInput, {
          throwOnError: false,
          displayMode: Boolean(displayMode),
          strict: false,
        }) +
        '</span>'
      );
    } catch {
      return renderMathOffline(str);
    }
  }
  return renderMathOffline(str);
}

// ============================================================================
// Rich Inline Math + Prose Formatter (supports $...$, $$...$$, \(...\), \[...\],
// AND un-delimited LaTeX/math notations embedded in English titles & conditions)
// ============================================================================

const COMMON_SHORT_ENGLISH_WORDS = new Set([
  'of', 'in', 'is', 'to', 'or', 'as', 'at', 'by', 'on', 'if', 'an', 'no', 'so', 'do',
  'be', 'we', 'it', 'he', 'up', 'us', 'my', 'am', 'vs', 'ex', 're',
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her', 'was',
  'one', 'our', 'out', 'has', 'his', 'how', 'its', 'may', 'new', 'now', 'old', 'see',
  'two', 'way', 'who', 'did', 'get', 'let', 'put', 'say', 'she', 'too', 'use', 'any',
  'sum', 'set', 'end', 'per', 'via', 'odd', 'raw', 'key', 'row', 'col', 'map', 'law',
  'arc', 'ray', 'dot', 'box', 'bit', 'bar', 'sub', 'sup', 'non', 'yes', 'jee', 'lhs',
  'rhs', 'ast', 'pdf', 'url', 'api', 'fpg', 'ap', 'gp', 'hp', 'am', 'gm', 'hm', 'gcd',
  'lcm', 'max', 'min', 'mod', 'deg',
]);

const MATH_FUNCTION_NAMES = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'sinh', 'cosh', 'tanh',
  'arcsin', 'arccos', 'arctan', 'ln', 'log', 'exp', 'lim', 'det', 'arg',
]);

const TWO_ARG_LATEX_CMDS = new Set([
  '\\frac', '\\dfrac', '\\tfrac', '\\cfrac',
  '\\binom', '\\dbinom', '\\tbinom',
  '\\overset', '\\underset', '\\stackrel',
]);

const ONE_ARG_LATEX_CMDS = new Set([
  '\\sqrt', '\\mathbb', '\\mathrm', '\\mathbf', '\\mathcal', '\\mathfrak',
  '\\text', '\\textit', '\\textbf', '\\bar', '\\overline', '\\underline',
  '\\hat', '\\widehat', '\\vec', '\\tilde', '\\widetilde', '\\dot', '\\ddot',
  '\\boxed', '\\operatorname',
]);

function readBalancedDelim(str: string, startIdx: number, openCh: string, closeCh: string): number {
  if (str[startIdx] !== openCh) return -1;
  let depth = 0;
  for (let i = startIdx; i < str.length; i++) {
    if (str[i] === '\\') {
      i++;
      continue;
    }
    if (str[i] === openCh) depth++;
    else if (str[i] === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function consumeScriptsAndFactorials(str: string, startIdx: number): number {
  let i = startIdx;
  while (i < str.length) {
    if (str[i] === '^' || str[i] === '_') {
      if (i + 1 >= str.length) break;
      if (str[i + 1] === '{') {
        const end = readBalancedDelim(str, i + 1, '{', '}');
        if (end !== -1) {
          i = end + 1;
          continue;
        }
        break;
      } else if (str[i + 1] === '\\') {
        let j = i + 2;
        while (j < str.length && /[a-zA-Z]/.test(str[j])) j++;
        if (j > i + 2) {
          i = j;
          continue;
        }
        break;
      } else if (/[a-zA-Z0-9+\-]/.test(str[i + 1])) {
        i += 2;
        continue;
      }
      break;
    }
    if (str[i] === '!' && str[i + 1] !== '=') {
      i++;
      continue;
    }
    if (str[i] === "'") {
      i++;
      continue;
    }
    break;
  }
  return i;
}

function splitDelimitedMathSegments(raw: string): Array<{ type: 'text' | 'math'; value: string }> {
  const segments: Array<{ type: 'text' | 'math'; value: string }> = [];
  let textStart = 0;
  let i = 0;

  const flushText = (endIdx: number) => {
    if (endIdx > textStart) {
      segments.push({ type: 'text', value: raw.slice(textStart, endIdx) });
    }
  };

  while (i < raw.length) {
    // Escaped dollar \$ -> skip
    if (raw[i] === '\\' && raw[i + 1] === '$') {
      i += 2;
      continue;
    }

    // $$ ... $$
    if (raw[i] === '$' && raw[i + 1] === '$') {
      let close = raw.indexOf('$$', i + 2);
      if (close !== -1 && close > i + 2) {
        flushText(i);
        segments.push({ type: 'math', value: raw.slice(i + 2, close) });
        i = close + 2;
        textStart = i;
        continue;
      }
    }

    // \[ ... \]
    if (raw[i] === '\\' && raw[i + 1] === '[') {
      const close = raw.indexOf('\\]', i + 2);
      if (close !== -1 && close > i + 2) {
        flushText(i);
        segments.push({ type: 'math', value: raw.slice(i + 2, close) });
        i = close + 2;
        textStart = i;
        continue;
      }
    }

    // \( ... \)
    if (raw[i] === '\\' && raw[i + 1] === '(') {
      const close = raw.indexOf('\\)', i + 2);
      if (close !== -1 && close > i + 2) {
        flushText(i);
        segments.push({ type: 'math', value: raw.slice(i + 2, close) });
        i = close + 2;
        textStart = i;
        continue;
      }
    }

    // $ ... $
    if (raw[i] === '$') {
      let close = -1;
      for (let j = i + 1; j < raw.length; j++) {
        if (raw[j] === '\\') {
          j++;
          continue;
        }
        if (raw[j] === '\n') break;
        if (raw[j] === '$') {
          close = j;
          break;
        }
      }
      if (close !== -1 && close > i + 1) {
        const inner = raw.slice(i + 1, close);
        if (inner.trim().length > 0) {
          flushText(i);
          segments.push({ type: 'math', value: inner });
          i = close + 1;
          textStart = i;
          continue;
        }
      }
    }

    i++;
  }

  flushText(raw.length);
  return segments;
}

type ProseMathTokenKind =
  | 'ws'
  | 'latex_cmd'
  | 'math_atom'
  | 'math_paren'
  | 'prose_paren'
  | 'math_op'
  | 'ambig'
  | 'comma'
  | 'semi'
  | 'english'
  | 'punct';

interface ProseMathToken {
  kind: ProseMathTokenKind;
  raw: string;
  isRelationOp?: boolean;
}

function classifyParenGroup(rawGroup: string, hasMathSuffix: boolean): 'math_paren' | 'prose_paren' {
  if (hasMathSuffix) return 'math_paren';
  const inner = rawGroup.slice(1, -1).trim();
  if (!inner) return 'prose_paren';

  const openCh = rawGroup[0];
  const closeCh = rawGroup[rawGroup.length - 1];

  // Interval like [0, \infty), (-1, 1), [a, b], (0, 1]
  if (
    (openCh === '[' || openCh === '(') &&
    (closeCh === ']' || closeCh === ')') &&
    inner.includes(',')
  ) {
    const parts = inner.split(',');
    if (
      parts.length === 2 &&
      parts.every((p) => {
        const pt = p.trim();
        return (
          pt.length > 0 &&
          /^(?:[+-]?\s*(?:\d+(?:\.\d+)?|[a-zA-Z]|\\(?:infty|pi|theta|alpha|beta|frac\{[^{}]+\}\{[^{}]+\}))(?:\s*[+\-*/^_]\s*[\w\\{}]+)*)$/.test(
            pt
          )
        );
      })
    ) {
      return 'math_paren';
    }
  }

  // Detect English prose words inside parentheses (e.g. "(strict)", "(JEE regime)", "(real roots)", "(Sridharacharya Formula)")
  // Strip LaTeX commands before scanning for English words so \infty or \theta aren't mistaken for prose words!
  const withoutLatexCmds = inner.replace(/\\[a-zA-Z]+/g, ' ');
  const words = withoutLatexCmds.match(/\b[a-zA-Z]{2,}\b/g) || [];
  const englishWords = words.filter(
    (w) =>
      !MATH_FUNCTION_NAMES.has(w.toLowerCase()) &&
      (w.length >= 3 || COMMON_SHORT_ENGLISH_WORDS.has(w.toLowerCase()))
  );

  if (englishWords.length > 0) {
    return 'prose_paren';
  }

  // If it contains math commands, scripts, or algebraic operators (e.g. (x + a), (2n + 1), (n - r), (a^2 - b^2))
  if (/[\\^_=<>+\-*/|]/.test(inner)) {
    return 'math_paren';
  }

  // Comma-separated single math vars like (x, y) or (a, b, c)
  if (/^[a-zA-Z0-9](\s*,\s*[a-zA-Z0-9])+$/.test(inner)) {
    return 'math_paren';
  }

  return 'prose_paren';
}

function tokenizeMixedProseAndMath(text: string): ProseMathToken[] {
  const tokens: ProseMathToken[] = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    // 1. Whitespace
    if (/\s/.test(ch)) {
      const start = i;
      while (i < text.length && /\s/.test(text[i])) i++;
      tokens.push({ kind: 'ws', raw: text.slice(start, i) });
      continue;
    }

    // 2. LaTeX command: \left...\right, \begin...\end, \{...\}, \cmd{...}{...}
    if (ch === '\\') {
      const start = i;

      // \left ... \right
      if (text.startsWith('\\left', i) && i + 5 < text.length && !/[a-zA-Z]/.test(text[i + 5])) {
        let j = i + 5;
        let depth = 1;
        while (j < text.length && depth > 0) {
          if (text.startsWith('\\left', j) && !/[a-zA-Z]/.test(text[j + 5] || '')) {
            depth++;
            j += 5;
            continue;
          }
          if (text.startsWith('\\right', j) && !/[a-zA-Z]/.test(text[j + 6] || '')) {
            depth--;
            j += 6;
            // consume delimiter after \right (e.g., ), ], \|, \}, .)
            if (j < text.length && text[j] === '\\') {
              j += 2;
            } else if (j < text.length) {
              j += 1;
            }
            continue;
          }
          j++;
        }
        j = consumeScriptsAndFactorials(text, j);
        tokens.push({ kind: 'latex_cmd', raw: text.slice(start, j) });
        i = j;
        continue;
      }

      // \{ ... \} set literal
      if (text[i + 1] === '{') {
        let j = i + 2;
        let depth = 1;
        while (j < text.length && depth > 0) {
          if (text[j] === '\\' && text[j + 1] === '{') {
            depth++;
            j += 2;
            continue;
          }
          if (text[j] === '\\' && text[j + 1] === '}') {
            depth--;
            j += 2;
            continue;
          }
          j++;
        }
        j = consumeScriptsAndFactorials(text, j);
        tokens.push({ kind: 'latex_cmd', raw: text.slice(start, j) });
        i = j;
        continue;
      }

      // \cmd
      if (i + 1 < text.length && /[a-zA-Z]/.test(text[i + 1])) {
        let j = i + 1;
        while (j < text.length && /[a-zA-Z]/.test(text[j])) j++;
        const cmd = text.slice(start, j);

        // \begin{env}...\end{env}
        if (cmd === '\\begin' && text[j] === '{') {
          const envEnd = readBalancedDelim(text, j, '{', '}');
          if (envEnd !== -1) {
            const envName = text.slice(j + 1, envEnd);
            const endTag = `\\end{${envName}}`;
            const closeIdx = text.indexOf(endTag, envEnd + 1);
            if (closeIdx !== -1) {
              i = closeIdx + endTag.length;
              tokens.push({ kind: 'latex_cmd', raw: text.slice(start, i) });
              continue;
            }
          }
        }

        // Consume optional [arg] for \sqrt[n]{x}
        if (cmd === '\\sqrt' && text[j] === '[') {
          const brEnd = readBalancedDelim(text, j, '[', ']');
          if (brEnd !== -1) j = brEnd + 1;
        }

        // Consume braced arguments for known 1-arg / 2-arg commands or immediately attached {..}
        const expectedArgs = TWO_ARG_LATEX_CMDS.has(cmd)
          ? 2
          : ONE_ARG_LATEX_CMDS.has(cmd)
          ? 1
          : 0;
        let consumedArgs = 0;
        while (consumedArgs < expectedArgs) {
          let k = j;
          while (k < text.length && text[k] === ' ') k++;
          if (text[k] === '{') {
            const grpEnd = readBalancedDelim(text, k, '{', '}');
            if (grpEnd !== -1) {
              j = grpEnd + 1;
              consumedArgs++;
              continue;
            }
          }
          break;
        }
        // Also consume any directly attached scripts (e.g., \sum_{r=0}^n, \sin^{-1}, \mathbb{Z}^+)
        j = consumeScriptsAndFactorials(text, j);

        // If a function command like \sin, \cos, \ln, \log is immediately followed by (arg), attach it
        if (
          /^\\(?:sin|cos|tan|cot|sec|csc|sinh|cosh|tanh|arcsin|arccos|arctan|ln|log|exp)$/.test(
            cmd
          ) &&
          text[j] === '('
        ) {
          const pEnd = readBalancedDelim(text, j, '(', ')');
          if (pEnd !== -1) {
            j = consumeScriptsAndFactorials(text, pEnd + 1);
          }
        }

        tokens.push({ kind: 'latex_cmd', raw: text.slice(start, j) });
        i = j;
        continue;
      }

      // Escaped single symbol like \, \; \! \| \}
      tokens.push({ kind: 'latex_cmd', raw: text.slice(i, Math.min(text.length, i + 2)) });
      i += 2;
      continue;
    }

    // 3. Braced group (e.g. {}^{n}C_r)
    if (ch === '{') {
      const end = readBalancedDelim(text, i, '{', '}');
      if (end !== -1) {
        let j = consumeScriptsAndFactorials(text, end + 1);
        // Attach trailing combinatorics letter + script like C_r or P_r
        if (j < text.length && /[CP]/.test(text[j]) && text[j + 1] === '_') {
          j = consumeScriptsAndFactorials(text, j + 1);
        }
        tokens.push({ kind: 'math_atom', raw: text.slice(i, j) });
        i = j;
        continue;
      }
    }

    // 4. Parenthesized / bracketed groups: (...), [...], [a, b), (a, b]
    if (ch === '(' || ch === '[') {
      // Find matching close delimiter (also allowing half-open intervals [a, b) or (a, b])
      let depth = 0;
      let matchIdx = -1;
      for (let j = i; j < text.length; j++) {
        if (text[j] === '\\') {
          j++;
          continue;
        }
        if (text[j] === '(' || text[j] === '[') depth++;
        else if (text[j] === ')' || text[j] === ']') {
          depth--;
          if (depth === 0) {
            matchIdx = j;
            break;
          }
        }
      }
      if (matchIdx !== -1) {
        const afterGroup = consumeScriptsAndFactorials(text, matchIdx + 1);
        const hasMathSuffix = afterGroup > matchIdx + 1;
        const rawGroup = text.slice(i, afterGroup);
        const kind = classifyParenGroup(text.slice(i, matchIdx + 1), hasMathSuffix);
        tokens.push({ kind, raw: rawGroup });
        i = afterGroup;
        continue;
      }
    }

    // 5. Absolute value |...|
    if (ch === '|') {
      const closeBar = text.indexOf('|', i + 1);
      if (closeBar !== -1 && closeBar > i + 1 && closeBar - i <= 24) {
        const inner = text.slice(i + 1, closeBar).trim();
        if (inner && !/\n/.test(inner) && !/\b[a-zA-Z]{4,}\b/.test(inner.replace(/\\[a-zA-Z]+/g, ''))) {
          const endIdx = consumeScriptsAndFactorials(text, closeBar + 1);
          tokens.push({ kind: 'math_atom', raw: text.slice(i, endIdx) });
          i = endIdx;
          continue;
        }
      }
    }

    // 6. Multi-char ASCII comparison operators: !=, <=, >=
    const twoChar = text.slice(i, i + 2);
    if (twoChar === '!=' || twoChar === '<=' || twoChar === '>=') {
      tokens.push({ kind: 'math_op', raw: twoChar, isRelationOp: true });
      i += 2;
      continue;
    }

    // 7. Single-char math operators / unicode math relations
    if (/^[=<>≠≤≥∈∉⊂⊆⊃⊇∪∩→⇒⇔]$/.test(ch)) {
      tokens.push({ kind: 'math_op', raw: ch, isRelationOp: true });
      i++;
      continue;
    }
    if (/^[+\-*/±×·]$/.test(ch)) {
      tokens.push({ kind: 'math_op', raw: ch, isRelationOp: false });
      i++;
      continue;
    }

    // 8. Punctuation
    if (ch === ',') {
      tokens.push({ kind: 'comma', raw: ',' });
      i++;
      continue;
    }
    if (ch === ';') {
      tokens.push({ kind: 'semi', raw: ';' });
      i++;
      continue;
    }

    // 9. Identifiers, numbers, hyphenated English words, scripted math tokens
    if (/[a-zA-Z0-9]/.test(ch)) {
      const start = i;
      // Number (possibly decimal or followed by algebraic letters like 2n, 4ac, 2x^2)
      if (/[0-9]/.test(ch)) {
        while (i < text.length && /[0-9]/.test(text[i])) i++;
        if (text[i] === '.' && /[0-9]/.test(text[i + 1] || '')) {
          i++;
          while (i < text.length && /[0-9]/.test(text[i])) i++;
        }
        // Check for hyphenated English numeric token like "2-step" or "3-D"
        if (text[i] === '-' && /[a-zA-Z]{1,}/.test(text.slice(i + 1)) && !/[+\-*/^_=<>]/.test(text[i + 2] || '')) {
          let k = i + 1;
          while (k < text.length && /[a-zA-Z0-9-]/.test(text[k])) k++;
          const wordPart = text.slice(i + 1, k);
          if (wordPart.length >= 2 || wordPart === 'D') {
            i = k;
            tokens.push({ kind: 'english', raw: text.slice(start, i) });
            continue;
          }
        }
        // Attached monomial variables like 2a, 4ac, 2n, 2x
        if (/[a-zA-Z]/.test(text[i] || '')) {
          let k = i;
          while (k < text.length && /[a-zA-Z]/.test(text[k])) k++;
          const alphaPart = text.slice(i, k);
          if (alphaPart.length <= 2) {
            i = k;
          }
        }
        const afterScript = consumeScriptsAndFactorials(text, i);
        const hasScript = afterScript > i;
        i = afterScript;
        const raw = text.slice(start, i);
        tokens.push({ kind: hasScript ? 'math_atom' : 'ambig', raw });
        continue;
      }

      // Word / variable starting with letter
      while (i < text.length && /[a-zA-Z]/.test(text[i])) i++;
      const baseWord = text.slice(start, i);

      // Version token like v1.2.0
      if (baseWord.length === 1 && /^[vV]$/.test(baseWord) && /^[0-9]+\.[0-9]/.test(text.slice(i))) {
        while (i < text.length && /[0-9.]/.test(text[i])) i++;
        tokens.push({ kind: 'english', raw: text.slice(start, i) });
        continue;
      }

      // Contraction / possessive like Euler's, Newton's, De Moivre's
      if ((text[i] === "'" || text[i] === '’') && /[a-zA-Z]/.test(text[i + 1] || '')) {
        i++;
        while (i < text.length && /[a-zA-Z]/.test(text[i])) i++;
        tokens.push({ kind: 'english', raw: text.slice(start, i) });
        continue;
      }

      // Hyphenated English word like non-zero, degree-2, x-axis, multi-step
      if (text[i] === '-' && /[a-zA-Z0-9]/.test(text[i + 1] || '')) {
        let k = i + 1;
        while (k < text.length && /[a-zA-Z0-9-]/.test(text[k])) k++;
        const rhsHyphen = text.slice(i + 1, k);
        if (baseWord.length >= 2 || rhsHyphen.length >= 2) {
          i = k;
          tokens.push({ kind: 'english', raw: text.slice(start, i) });
          continue;
        }
      }

      // Snake_case code identifier (2+ letters on left AND 2+ letters after _) -> NOT math!
      if (
        baseWord.length >= 2 &&
        text[i] === '_' &&
        text[i + 1] !== '{' &&
        /^[a-zA-Z]{2,}/.test(text.slice(i + 1))
      ) {
        while (i < text.length && /[a-zA-Z0-9_]/.test(text[i])) i++;
        tokens.push({ kind: 'english', raw: text.slice(start, i) });
        continue;
      }

      // ASCII math function call like cos(theta), sin(x), log(x)
      if (MATH_FUNCTION_NAMES.has(baseWord.toLowerCase()) && text[i] === '(') {
        const pEnd = readBalancedDelim(text, i, '(', ')');
        if (pEnd !== -1) {
          i = consumeScriptsAndFactorials(text, pEnd + 1);
          tokens.push({ kind: 'math_atom', raw: text.slice(start, i) });
          continue;
        }
      }

      // Check for attached ^, _, or factorial ! (only for short bases <= 2 chars or braced script)
      if (
        (text[i] === '^' && i + 1 < text.length) ||
        (text[i] === '_' && (text[i + 1] === '{' || baseWord.length <= 2)) ||
        (text[i] === '!' && text[i + 1] !== '=' && baseWord.length <= 2)
      ) {
        const afterScript = consumeScriptsAndFactorials(text, i);
        if (afterScript > i) {
          i = afterScript;
          tokens.push({ kind: 'math_atom', raw: text.slice(start, i) });
          continue;
        }
      }

      // Classify plain word
      const lower = baseWord.toLowerCase();
      if (baseWord.length === 1) {
        tokens.push({ kind: 'ambig', raw: baseWord });
      } else if (
        baseWord.length === 2 &&
        !COMMON_SHORT_ENGLISH_WORDS.has(lower) &&
        /^[a-z]{2}$/.test(baseWord)
      ) {
        // Short 2-letter lowercase algebraic monomial like ax, bx, ab, ac, xy, dx, dy
        tokens.push({ kind: 'ambig', raw: baseWord });
      } else if (baseWord.length === 3 && /^[A-Z]{3}$/.test(baseWord) && !COMMON_SHORT_ENGLISH_WORDS.has(lower)) {
        // Geometric label like ABC (only joins math run if next to \triangle / \angle)
        tokens.push({ kind: 'ambig', raw: baseWord });
      } else {
        tokens.push({ kind: 'english', raw: baseWord });
      }
      continue;
    }

    // 10. Any other punctuation / symbol
    tokens.push({ kind: 'punct', raw: ch });
    i++;
  }

  return tokens;
}

function normalizeAsciiMathRunForKatex(mathRun: string): string {
  return mathRun
    .replace(/!=/g, '\\neq')
    .replace(/<=/g, '\\le')
    .replace(/>=/g, '\\ge')
    .replace(/(^|[^\\a-zA-Z])(sin|cos|tan|cot|sec|csc|ln|log|exp)\s*\(/g, '$1\\$2(')
    .replace(
      /(^|[^\\a-zA-Z])(theta|alpha|beta|gamma|delta|lambda|sigma|omega|phi|psi|pi)(?![a-zA-Z])/g,
      '$1\\$2'
    );
}

function isTokenEligibleForMathRun(tok: ProseMathToken): boolean {
  return (
    tok.kind === 'latex_cmd' ||
    tok.kind === 'math_atom' ||
    tok.kind === 'math_paren' ||
    tok.kind === 'math_op' ||
    tok.kind === 'ambig' ||
    tok.kind === 'ws' ||
    tok.kind === 'comma'
  );
}

function isConfirmedMathRun(runTokens: ProseMathToken[]): boolean {
  const significant = runTokens.filter((t) => t.kind !== 'ws' && t.kind !== 'comma');
  if (significant.length === 0) return false;

  // Any explicit LaTeX command, scripted/factorial/abs atom, or math parenthetical group confirms math
  if (
    significant.some(
      (t) => t.kind === 'latex_cmd' || t.kind === 'math_atom' || t.kind === 'math_paren'
    )
  ) {
    return true;
  }

  // Relation operator (=, <, >, !=, <=, >=, etc.) with at least one operand confirms math (e.g. a > 0, a != 0)
  if (significant.some((t) => t.kind === 'math_op' && t.isRelationOp) && significant.length >= 2) {
    return true;
  }

  // Binary operator (+, -, *, /, ±, ×, ·) between at least two operands confirms math (e.g. x + y, a - b)
  if (significant.some((t) => t.kind === 'math_op') && significant.length >= 3) {
    return true;
  }

  return false;
}

function formatUndelimitedTextWithMath(text: string): string {
  if (!text) return '';
  // Fast path: plain English prose with no mathematical notation markers
  if (!/[\\^_=<>|±≠≤≥∈∉⊂⊆⊃⊇∪∩→⇒⇔×·]|\s[+\-*/]\s|[a-zA-Z0-9]!/.test(text)) {
    return escapeHtml(text);
  }

  const tokens = tokenizeMixedProseAndMath(text);
  const out: string[] = [];
  let idx = 0;

  while (idx < tokens.length) {
    const tok = tokens[idx];

    // Parenthesized English prose: recursively format interior so e.g. "(for n \ge 1)" renders cleanly
    if (tok.kind === 'prose_paren') {
      const openCh = tok.raw[0];
      const closeCh = tok.raw[tok.raw.length - 1];
      const inner = tok.raw.slice(1, -1);
      out.push(`${escapeHtml(openCh)}${formatUndelimitedTextWithMath(inner)}${escapeHtml(closeCh)}`);
      idx++;
      continue;
    }

    if (!isTokenEligibleForMathRun(tok) || tok.kind === 'ws' || tok.kind === 'comma') {
      out.push(escapeHtml(tok.raw));
      idx++;
      continue;
    }

    // Collect maximal contiguous math-eligible run
    const runStart = idx;
    let runEnd = idx;
    while (runEnd < tokens.length && isTokenEligibleForMathRun(tokens[runEnd])) {
      runEnd++;
    }

    // Trim trailing whitespace and trailing commas so punctuation stays outside the KaTeX span
    let trimmedEnd = runEnd;
    while (
      trimmedEnd > runStart &&
      (tokens[trimmedEnd - 1].kind === 'ws' || tokens[trimmedEnd - 1].kind === 'comma')
    ) {
      trimmedEnd--;
    }

    // Trim leading whitespace/commas (already guaranteed not to start with ws/comma, but defensive)
    let trimmedStart = runStart;
    while (
      trimmedStart < trimmedEnd &&
      (tokens[trimmedStart].kind === 'ws' || tokens[trimmedStart].kind === 'comma')
    ) {
      trimmedStart++;
    }

    // Do not swallow an isolated English article "a" at the very start of a run if it's followed directly
    // by a strong math token without an operator/comma (e.g., "a \triangle ABC" -> "a " + KaTeX)
    if (
      trimmedEnd - trimmedStart >= 3 &&
      tokens[trimmedStart].kind === 'ambig' &&
      /^[aA]$/.test(tokens[trimmedStart].raw) &&
      tokens[trimmedStart + 1].kind === 'ws' &&
      tokens[trimmedStart + 2].kind === 'latex_cmd' &&
      /^\\(?:triangle|angle|sqrt|frac|binom|sum|prod|int|lim)/.test(tokens[trimmedStart + 2].raw)
    ) {
      out.push(escapeHtml(tokens[trimmedStart].raw + tokens[trimmedStart + 1].raw));
      trimmedStart += 2;
    }

    const candidateRun = tokens.slice(trimmedStart, trimmedEnd);

    if (isConfirmedMathRun(candidateRun)) {
      const rawMath = candidateRun.map((t) => t.raw).join('');
      const normalizedLatex = normalizeAsciiMathRunForKatex(rawMath);
      out.push(renderMath(normalizedLatex, false));
      // Emit any trimmed trailing whitespace/commas as plain text
      for (let k = trimmedEnd; k < runEnd; k++) {
        out.push(escapeHtml(tokens[k].raw));
      }
    } else {
      for (let k = runStart; k < runEnd; k++) {
        out.push(escapeHtml(tokens[k].raw));
      }
    }

    idx = runEnd;
  }

  return out.join('');
}

export function formatTextWithMath(text: string): string {
  if (!text) return '';
  const raw = String(text);
  const segments = splitDelimitedMathSegments(raw);
  return segments
    .map((seg) =>
      seg.type === 'math'
        ? renderMath(seg.value.trim(), false)
        : formatUndelimitedTextWithMath(seg.value)
    )
    .join('');
}

export function formatPlainTitle(text: string): string {
  if (!text) return '';
  return String(text)
    .replace(/\\Delta/g, 'Δ')
    .replace(/\\alpha/g, 'α')
    .replace(/\\beta/g, 'β')
    .replace(/\\gamma/g, 'γ')
    .replace(/\\theta/g, 'θ')
    .replace(/\\omega/g, 'ω')
    .replace(/\\pi/g, 'π')
    .replace(/\\sigma/g, 'σ')
    .replace(/\\lambda/g, 'λ')
    .replace(/\\phi/g, 'ϕ')
    .replace(/\\psi/g, 'ψ')
    .replace(/\\infty/g, '∞')
    .replace(/\\times/g, '×')
    .replace(/\\Rightarrow/g, '⇒')
    .replace(/\\tan\^\{-1\}/g, 'tan⁻¹')
    .replace(/\\int/g, '∫')
    .replace(/\\sum/g, '∑')
    .replace(/\\,/g, ' ');
}

export function validateLatexSyntax(latexStr: string): { valid: boolean; error: string | null } {
  if (!latexStr || !String(latexStr).trim()) {
    return { valid: false, error: 'Empty LaTeX string' };
  }
  const s = String(latexStr).trim();
  if (s.includes('corrupt_stream') || s.includes('???')) {
    return { valid: false, error: 'Unreadable / corrupted OCR tokens' };
  }
  let braceDepth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '{' && s[i - 1] !== '\\') braceDepth++;
    else if (s[i] === '}' && s[i - 1] !== '\\') {
      braceDepth--;
      if (braceDepth < 0) return { valid: false, error: 'Unbalanced closing brace "}" in LaTeX' };
    }
  }
  if (braceDepth !== 0) {
    return { valid: false, error: `Unbalanced curly braces (missing ${braceDepth} closing "}")` };
  }
  return { valid: true, error: null };
}
