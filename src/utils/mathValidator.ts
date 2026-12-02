import type { FormulaRecord } from '../types/formula';

export const MathValidator = {
  /**
   * Splits a LaTeX expression on top-level '=' signs while respecting brace depth {},
   * bracket/parenthesis depth [] (), \begin{...}...\end{...} environments, and
   * ignoring '=' that are part of <=, >=, !=.
   * Preserves all components (1st, 2nd, 3rd, 4th, ...) without truncation.
   */
  splitTopLevelEquals(rawLatex: string): string[] {
    const s = String(rawLatex || '').trim();
    if (!s) return [];

    // If the formula is a logical equivalence or implication (e.g. "z_1 = z_2 \iff x_1 = x_2 \land y_1 = y_2"
    // or "f(x_1) = f(x_2) \implies x_1 = x_2"), it is NOT a chained equality!
    if (/\\(?:iff|Leftrightarrow|implies|Rightarrow)\b/.test(s)) {
      return [s];
    }

    // First separate any trailing comma/quad domain clause so we don't split on '=' inside "where x = 0"
    const parts: string[] = [];
    let braceDepth = 0;
    let envDepth = 0;
    let cur = '';
    let i = 0;

    while (i < s.length) {
      if (s.slice(i).startsWith('\\begin{')) {
        envDepth++;
      } else if (s.slice(i).startsWith('\\end{')) {
        envDepth = Math.max(0, envDepth - 1);
      }

      const ch = s[i];
      if ((ch === '{' || ch === '(' || ch === '[') && s[i - 1] !== '\\') {
        braceDepth++;
      } else if ((ch === '}' || ch === ')' || ch === ']') && s[i - 1] !== '\\') {
        braceDepth = Math.max(0, braceDepth - 1);
      }

      if (
        braceDepth === 0 &&
        envDepth === 0 &&
        ch === '=' &&
        s[i - 1] !== '<' &&
        s[i - 1] !== '>' &&
        s[i - 1] !== '!' &&
        s[i + 1] !== '=' &&
        s[i + 1] !== '>'
      ) {
        // Ensure this '=' is not inside a trailing ", \quad \text{Dom} = ..." clause or after a logical/clause boundary
        const hasUnescapedCommaOrText =
          /[,;]\s*\\(?:quad|qquad|text|mathrm)|\b(?:where|for|Dom|Range|Codom|Re|Im)\b|\\(?:iff|Leftrightarrow|implies|Rightarrow|land|lor|wedge|vee|forall|exists)\b/.test(
            cur
          ) ||
          (parts.length >= 1 && /[,;]/.test(cur));
        if (!hasUnescapedCommaOrText) {
          parts.push(cur.trim());
          cur = '';
          i++;
          continue;
        }
      }
      cur += ch;
      i++;
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts.filter(Boolean);
  },

  /**
   * Splits a formula LaTeX string on its primary top-level relational or logical operator
   * (`=`, `\iff`, `\Leftrightarrow`, `\implies`, `\Rightarrow`, `\le`, `\leq`, `\ge`, `\geq`, `<`, `>`, `\approx`, `\equiv`, `\propto`, `\to`, `\in`).
   * Used by Reproduce-the-RHS (`transformation`), `complete_rhs`, `reverse_recall`, and `fill_blank`
   * so that the RHS is always masked (`LHS op \square`) and never leaked in the main display.
   */
  splitPrimaryRelation(rawLatex: string): {
    lhs: string;
    op: string;
    rhs: string;
    hasRelation: boolean;
  } {
    const s = String(rawLatex || '').trim();
    if (!s) return { lhs: '', op: '', rhs: '', hasRelation: false };

    const eqParts = this.splitTopLevelEquals(s);
    if (eqParts.length >= 2) {
      return {
        lhs: eqParts[0].trim(),
        op: '=',
        rhs: eqParts.slice(1).join(' = ').trim(),
        hasRelation: true,
      };
    }

    const relOps = [
      '\\Leftrightarrow',
      '\\iff',
      '\\Rightarrow',
      '\\implies',
      '\\leq',
      '\\le',
      '\\geq',
      '\\ge',
      '\\neq',
      '\\ne',
      '\\approx',
      '\\equiv',
      '\\propto',
      '\\subseteq',
      '\\subset',
      '\\rightarrow',
      '\\to',
      '\\in',
      '<',
      '>',
    ];

    let braceDepth = 0;
    let envDepth = 0;
    for (let i = 0; i < s.length; i++) {
      if (s.slice(i).startsWith('\\begin{')) envDepth++;
      else if (s.slice(i).startsWith('\\end{')) envDepth = Math.max(0, envDepth - 1);

      const ch = s[i];
      if ((ch === '{' || ch === '(' || ch === '[') && s[i - 1] !== '\\') {
        braceDepth++;
        continue;
      }
      if ((ch === '}' || ch === ')' || ch === ']') && s[i - 1] !== '\\') {
        braceDepth = Math.max(0, braceDepth - 1);
        continue;
      }

      if (braceDepth === 0 && envDepth === 0) {
        for (const op of relOps) {
          if (s.startsWith(op, i)) {
            if (op.startsWith('\\') && /[a-zA-Z]/.test(s[i + op.length] || '')) {
              continue;
            }
            const lhs = s.slice(0, i).trim();
            const rhs = s.slice(i + op.length).trim();
            if (lhs && rhs) {
              return { lhs, op, rhs, hasRelation: true };
            }
          }
        }
      }
    }

    return { lhs: '', op: '', rhs: s, hasRelation: false };
  },

  /**
   * Extracts all valid mathematical representations from a formula record or LaTeX string,
   * including all 3rd+ components of chained equalities (A = B = C = D).
   */
  extractChainedRepresentations(latexStr: string): {
    components: string[];
    lhs: string;
    fullRhs: string;
    equivalentForms: string[];
  } {
    const raw = String(latexStr || '').trim();
    const components = this.splitTopLevelEquals(raw);
    if (components.length <= 1) {
      const rel = this.splitPrimaryRelation(raw);
      if (rel.hasRelation && rel.lhs && rel.rhs) {
        return {
          components: raw ? [raw] : [],
          lhs: rel.lhs,
          fullRhs: rel.rhs,
          equivalentForms: [raw, rel.rhs],
        };
      }
      return {
        components: raw ? [raw] : [],
        lhs: raw,
        fullRhs: raw,
        equivalentForms: raw ? [raw] : [],
      };
    }

    const lhs = components[0];
    const rhsComponents = components.slice(1);
    const fullRhs = rhsComponents.join(' = ');
    const eqForms = new Set<string>();
    eqForms.add(raw);
    eqForms.add(fullRhs);
    for (const comp of rhsComponents) {
      if (comp.trim()) {
        eqForms.add(comp.trim());
        eqForms.add(`${lhs} = ${comp.trim()}`);
      }
    }
    return {
      components,
      lhs,
      fullRhs,
      equivalentForms: Array.from(eqForms),
    };
  },

  normalizeString(raw: unknown): string {
    if (!raw) return '';
    let s = String(raw).trim();
    s = s.replace(/\\(?:left|right|displaystyle|textstyle|scriptstyle|!|,|;|:|quad|qquad)\b/g, '');
    s = s.replace(/\\(?:text|mathrm|mathbf)\{([^{}]*)\}/g, '$1');
    s = s.replace(/\\log_e\b/g, '\\ln').replace(/\\log_\{e\}/g, '\\ln');
    s = s.replace(/\\cosec\b/g, '\\csc');
    s = s.replace(/\\leq\b/g, '\\le').replace(/<=/g, '\\le');
    s = s.replace(/\\geq\b/g, '\\ge').replace(/>=/g, '\\ge');
    s = s.replace(/\\neq\b/g, '\\ne').replace(/!=/g, '\\ne');
    s = s.replace(/\\implies\b/g, '\\Rightarrow').replace(/=>/g, '\\Rightarrow');
    s = s.replace(/\\iff\b/g, '\\Leftrightarrow').replace(/<=>/g, '\\Leftrightarrow');
    s = s.replace(/\\land\b/g, '\\wedge').replace(/\\lor\b/g, '\\vee');
    s = s.replace(/\\cdot\b/g, '*').replace(/\\times\b/g, '*');
    // Normalize adjacent trig functions with simple arguments like "\tan A \tan B" -> "\tan(A)*\tan(B)"
    s = s.replace(
      /\\(sin|cos|tan|cot|sec|csc)\s+([A-Za-z0-9]|\\[a-zA-Z]+)\s+(?=\\(?:sin|cos|tan|cot|sec|csc)\b)/g,
      '\\$1($2)*'
    );
    s = s.replace(/\\(sin|cos|tan|cot|sec|csc)\s+([A-Za-z0-9]|\\[a-zA-Z]+)\b/g, '\\$1($2)');
    s = s.replace(/\\varnothing\b/g, '\\phi');
    s = s.replace(/\{\}\^\{\s*([^{}]+?)\s*\}C_\{\s*([^{}]+?)\s*\}/g, 'nCr($1,$2)');
    s = s.replace(/\^\{\s*([^{}]+?)\s*\}C_\{\s*([^{}]+?)\s*\}/g, 'nCr($1,$2)');
    s = s.replace(/\^([a-zA-Z0-9]+)C_([a-zA-Z0-9]+)/g, 'nCr($1,$2)');
    s = s.replace(/\\binom\{\s*([^{}]+?)\s*\}\{\s*([^{}]+?)\s*\}/g, 'nCr($1,$2)');
    s = s.replace(/\{\}\^\{\s*([^{}]+?)\s*\}P_\{\s*([^{}]+?)\s*\}/g, 'nPr($1,$2)');
    s = s.replace(/\^\{\s*([^{}]+?)\s*\}P_\{\s*([^{}]+?)\s*\}/g, 'nPr($1,$2)');
    s = s.replace(/\^([a-zA-Z0-9]+)P_([a-zA-Z0-9]+)/g, 'nPr($1,$2)');
    for (let i = 0; i < 3; i++) {
      s = s.replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '(($1)/($2))');
    }
    s = s.replace(/\^\{\s*([^{}]*?)\s*\}/g, '^($1)');
    s = s.replace(/\^([a-zA-Z0-9])/g, '^($1)');
    s = s.replace(/_\{\s*([^{}]*?)\s*\}/g, '_($1)');
    s = s.replace(/_([a-zA-Z0-9])/g, '_($1)');
    s = s.replace(/\s+/g, '');
    s = s.replace(/\{/g, '(').replace(/\}/g, ')');
    // Insert explicit '*' between coefficients/variables/closing parens and trig/log/sqrt calls
    s = s.replace(/([0-9a-zA-Z)])(?=\\(?:sin|cos|tan|cot|sec|csc|ln|log|sqrt)\b)/g, '$1*');
    while (s.startsWith('(') && s.endsWith(')') && this.isBalancedParens(s.slice(1, -1))) {
      s = s.slice(1, -1);
    }
    return s;
  },

  isBalancedParens(str: string): boolean {
    let depth = 0;
    for (let i = 0; i < str.length; i++) {
      if (str[i] === '(') depth++;
      else if (str[i] === ')') {
        depth--;
        if (depth < 0) return false;
      }
    }
    return depth === 0;
  },

  isValidMathematicalSyntax(rawLatex: unknown, expectedLatex?: unknown): boolean {
    const s = String(rawLatex || '').trim();
    if (!s) return false;

    const exp = expectedLatex !== undefined && expectedLatex !== null ? String(expectedLatex).trim() : '';

    // 1. Check balanced delimiters (), {}, []
    const stack: string[] = [];
    const pairs: Record<string, string> = { ')': '(', '}': '{', ']': '[' };
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '(' || ch === '{' || ch === '[') {
        stack.push(ch);
      } else if (ch === ')' || ch === '}' || ch === ']') {
        if (stack.length === 0 || stack[stack.length - 1] !== pairs[ch]) {
          return false;
        }
        stack.pop();
      }
    }
    if (stack.length > 0) return false;

    // 2. Reject empty parentheses () or empty braces {} unless expectedLatex uses {} (e.g. {}^{n}C_r)
    if (/\(\s*\)/.test(s)) return false;
    if (/\{\s*\}/.test(s) && !/\{\s*\}/.test(exp)) return false;

    // 3. Strip \text{...} content temporarily so words inside \text{} don't trigger operator checks
    const strippedText = s.replace(/\\(?:text|mathrm|mathbf)\{[^{}]*\}/g, 'TXT');
    const strippedExp = exp.replace(/\\(?:text|mathrm|mathbf)\{[^{}]*\}/g, 'TXT');

    // 4. Reject leading binary/relational operators (*, /, ^, _, =, <, >, ,, ;, \cdot, \times, \cup, \cap, \to, \Rightarrow)
    if (
      /^(?:[*\/^_=<>:;]|\\(?:cdot|times|div|cup|cap|setminus|to|rightarrow|Rightarrow|implies|Leftrightarrow|iff|le|leq|ge|geq|ne|neq|approx|equiv|propto)\b)/.test(
        strippedText
      )
    ) {
      return false;
    }

    // Reject leading '+' or '\pm' or '\mp' unless expectedLatex also starts with that operator
    if (/^(?:\+|\\pm\b|\\mp\b)/.test(strippedText)) {
      if (!strippedExp || !/^(?:\+|\\pm\b|\\mp\b)/.test(strippedExp)) {
        return false;
      }
    }

    // 5. Reject trailing operators (+, -, *, /, ^, _, =, <, >, ,, ;, \pm, \mp, \cdot, \times, \cup, \cap, \to)
    if (
      /(?:[+\-*\/^_=<>:;]|\\(?:pm|mp|cdot|times|div|cup|cap|setminus|to|rightarrow|Rightarrow|implies|Leftrightarrow|iff|le|leq|ge|geq|ne|neq|approx|equiv|propto))\s*$/.test(
        strippedText
      )
    ) {
      return false;
    }

    // 6. Reject consecutive binary operators (e.g. "+ +", "+ -", "- +", "- -", "* +", "/ -", "\pm +")
    if (
      /(?:[+\-*\/=]|\\(?:pm|mp|cdot|times|div|cup|cap|setminus|le|leq|ge|geq|ne|neq|Rightarrow|implies|Leftrightarrow|iff))\s*(?:[+*\/=]|\\(?:pm|mp|cdot|times|div|cup|cap|setminus|le|leq|ge|geq|ne|neq|Rightarrow|implies|Leftrightarrow|iff)\b)/.test(
        strippedText
      )
    ) {
      return false;
    }
    if (/(?:[+\-]|\\(?:pm|mp))\s*[+\-]/.test(strippedText)) {
      return false;
    }

    // 7. Reject binary operator immediately after opening bracket "( +", "{ *" or before closing bracket "+ )"
    if (/([({\[])\s*(?:[*\/^_=]|\\(?:cdot|times|div|cup|cap)\b)/.test(strippedText)) {
      return false;
    }
    if (/(?:[+\-*\/^_=]|\\(?:pm|mp|cdot|times|div|cup|cap))\s*([)}\]])/.test(strippedText)) {
      return false;
    }

    // 8. Reject mid-term/postfix bare numbers placed directly after a variable, closing delimiter, or function argument
    // e.g. "x 2", "n(A) 2", "\sin A 2", "\cos B 2\sin A", "(a + b) 2" (unless expectedLatex has the same pattern)
    if (/(?:[a-zA-Z)\]}])\s+\d/.test(strippedText) && !(strippedExp && /(?:[a-zA-Z)\]}])\s+\d/.test(strippedExp))) {
      return false;
    }

    // Reject purely numerical fraction coefficient placed after a variable or closing delimiter without an operator
    // e.g. "v^2 \frac{1}{2} m" or "m v^2 \frac{1}{2}" when expected has "\frac{1}{2} m v^2"
    if (
      /(?:[a-zA-Z0-9)\]}])\s+\\(?:d?frac|tfrac)\{\s*\d+\s*\}\{\s*\d+\s*\}/.test(strippedText) &&
      !(strippedExp && /(?:[a-zA-Z0-9)\]}])\s+\\(?:d?frac|tfrac)\{\s*\d+\s*\}\{\s*\d+\s*\}/.test(strippedExp))
    ) {
      return false;
    }

    // 9. Reject two adjacent parenthesized/function expressions that were separated by '+' or '-' in expected
    if (/n\([A-Za-z0-9\\_\s]+\)\s+n\([A-Za-z0-9\\_\s]+\)/.test(strippedText)) {
      return false;
    }

    return true;
  },

  /**
   * Splits a normalized string at top level (`depth === 0`) by any of the non-commutative
   * structural separators (clauses `,` `;`, relations `=`, `\le`, `\ge`, `<`, `>`, `\ne`, `\approx`, `\equiv`, `\propto`,
   * arrows/logic `\to`, `\Rightarrow`, `\Leftrightarrow`, `\in`, `\subset`, `\subseteq`, `\wedge`, `\vee`,
   * set operators `\cup`, `\cap`, `\setminus`, and `\pm`, `\mp`), preserving the exact separators in order.
   */
  splitTopLevelNonCommutative(normStr: string): string[] {
    const nonCommOps = [
      '\\Leftrightarrow',
      '\\Rightarrow',
      '\\subseteq',
      '\\setminus',
      '\\approx',
      '\\propto',
      '\\subset',
      '\\equiv',
      '\\wedge',
      '\\vee',
      '\\cup',
      '\\cap',
      '\\pm',
      '\\mp',
      '\\le',
      '\\ge',
      '\\ne',
      '\\to',
      '\\in',
      '=',
      '<',
      '>',
      ',',
      ';',
      ':',
    ];

    const tokens: string[] = [];
    let depth = 0;
    let cur = '';
    let i = 0;

    while (i < normStr.length) {
      const ch = normStr[i];
      if (ch === '(' || ch === '[') {
        depth++;
        cur += ch;
        i++;
        continue;
      }
      if (ch === ')' || ch === ']') {
        depth = Math.max(0, depth - 1);
        cur += ch;
        i++;
        continue;
      }

      if (depth === 0) {
        let matchedOp = '';
        for (const op of nonCommOps) {
          if (normStr.startsWith(op, i)) {
            if (op.startsWith('\\') && /[a-zA-Z]/.test(normStr[i + op.length] || '')) {
              continue;
            }
            matchedOp = op;
            break;
          }
        }
        if (matchedOp) {
          tokens.push(cur);
          tokens.push(matchedOp);
          cur = '';
          i += matchedOp.length;
          continue;
        }
      }

      cur += ch;
      i++;
    }
    tokens.push(cur);
    return tokens;
  },

  canonicalizeCommutative(normStr: string): string {
    if (!normStr) return '';
    // Handle \sum or \prod prefix before sorting factors/terms
    const sumPrefixMatch = normStr.match(/^(\\sum|\\prod)(.+)$/);
    if (sumPrefixMatch) {
      return sumPrefixMatch[1] + this.canonicalizeCommutative(sumPrefixMatch[2]);
    }

    // Split by top-level non-commutative operators (relations, clauses, \pm, \mp, \cup, \cap, etc.)
    // so terms NEVER commute across '=', '\le', '\ge', '\pm', '\mp', ',', ';', '\iff', '\implies'!
    const segments = this.splitTopLevelNonCommutative(normStr);
    if (segments.length > 1) {
      return segments
        .map((seg, idx) => (idx % 2 === 1 ? seg : this.sortTopLevelTerms(seg)))
        .join('');
    }

    return this.sortTopLevelTerms(normStr);
  },

  hasTopLevelAddSub(expr: string): boolean {
    let depth = 0;
    for (let i = 0; i < expr.length; i++) {
      const ch = expr[i];
      if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth--;
      else if (
        depth === 0 &&
        (ch === '+' || ch === '-') &&
        i > 0 &&
        expr[i - 1] !== '^' &&
        expr[i - 1] !== '*' &&
        expr[i - 1] !== '/'
      ) {
        return true;
      }
    }
    return false;
  },

  sortTopLevelTerms(expr: string): string {
    let s = expr;
    while (s.startsWith('(') && s.endsWith(')') && this.isBalancedParens(s.slice(1, -1))) {
      s = s.slice(1, -1);
    }
    // If unwrapping outer parens exposed a top-level non-commutative separator, canonicalize via splitTopLevelNonCommutative
    const nonCommCheck = this.splitTopLevelNonCommutative(s);
    if (nonCommCheck.length > 1) {
      return nonCommCheck
        .map((seg, idx) => (idx % 2 === 1 ? seg : this.sortTopLevelTerms(seg)))
        .join('');
    }
    // Do not strip or canonicalize malformed leading/trailing/consecutive operators
    if (/^[+*\/^_]|[+\-*\/^_]$/.test(s)) {
      return expr;
    }
    const terms: string[] = [];
    let depth = 0;
    let current = '';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth--;
      if (
        depth === 0 &&
        (ch === '+' || ch === '-') &&
        i > 0 &&
        s[i - 1] !== '^' &&
        s[i - 1] !== '*' &&
        s[i - 1] !== '/' &&
        s[i - 1] !== '+' &&
        s[i - 1] !== '-'
      ) {
        terms.push(current);
        current = ch;
      } else {
        current += ch;
      }
    }
    if (current) terms.push(current);
    if (terms.length > 1) {
      // If any term is just a bare sign ('+' or '-'), expression is malformed
      if (terms.some((t) => t === '+' || t === '-' || !t)) {
        return expr;
      }
      const normalizedTerms = terms.map((t) => {
        const sign = t.startsWith('-') ? '-' : '+';
        const body = t.startsWith('+') || t.startsWith('-') ? t.slice(1) : t;
        let strippedBody = body;
        while (
          strippedBody.startsWith('(') &&
          strippedBody.endsWith(')') &&
          this.isBalancedParens(strippedBody.slice(1, -1))
        ) {
          strippedBody = strippedBody.slice(1, -1);
        }
        // CRITICAL: If sign is '-' and body had parentheses wrapping a sum/difference like "-(b+c)",
        // preserve the parentheses around the sorted inner sum so "a - (b + c)" never collides with "a - b + c"!
        if (sign === '-' && this.hasTopLevelAddSub(strippedBody)) {
          return `-(${this.sortTopLevelTerms(strippedBody)})`;
        }
        return sign + this.sortFactors(body);
      });
      normalizedTerms.sort();
      return normalizedTerms.join('');
    }
    return this.sortFactors(s);
  },

  sortFactors(term: string): string {
    let s = term;
    while (s.startsWith('(') && s.endsWith(')') && this.isBalancedParens(s.slice(1, -1))) {
      s = s.slice(1, -1);
    }
    // Do not commute factors if there is an unparenthesized top-level '/'
    let checkDepth = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '(' || s[i] === '[') checkDepth++;
      else if (s[i] === ')' || s[i] === ']') checkDepth--;
      else if (checkDepth === 0 && s[i] === '/') return s;
    }

    const factors: string[] = [];
    let depth = 0;
    let cur = '';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth--;
      if (depth === 0 && ch === '*') {
        factors.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    if (cur) factors.push(cur);
    if (factors.length > 1) {
      if (factors.some((f) => !f)) return term;
      return factors
        .map((f) => {
          let inner = f;
          while (inner.startsWith('(') && inner.endsWith(')') && this.isBalancedParens(inner.slice(1, -1))) {
            inner = inner.slice(1, -1);
          }
          // Preserve parentheses around additive factors so "a * (b + c)" never becomes "a * +b+c"
          if (this.hasTopLevelAddSub(inner)) {
            return `(${this.sortTopLevelTerms(inner)})`;
          }
          return this.sortTopLevelTerms(inner);
        })
        .sort()
        .join('*');
    }
    return s;
  },

  /**
   * Extracts a canonical sorted multiset of all atomic mathematical symbols (LaTeX commands,
   * numbers, variable letters, and non-multiplicative operators) from a normalized expression.
   * Ensures Tiler answers conserve every required variable, number, function, and operator instance.
   */
  extractAtomicSymbolMultiset(rawExpr: string): string[] {
    const norm = this.normalizeString(rawExpr);
    if (!norm) return [];
    const tokens =
      norm.match(/\\[a-zA-Z]+|\d+(?:\.\d+)?|[a-zA-Z]|[+\-\/^_=<>:;,\[\]|]/g) || [];
    return tokens.sort();
  },

  hasMatchingTokenMultiset(exprA: string, exprB: string): boolean {
    const msA = this.extractAtomicSymbolMultiset(exprA);
    const msB = this.extractAtomicSymbolMultiset(exprB);
    if (msA.length !== msB.length) return false;
    for (let i = 0; i < msA.length; i++) {
      if (msA[i] !== msB[i]) return false;
    }
    return true;
  },

  extractVariablesFromCode(jsCode: string): string[] {
    if (!jsCode) return [];
    const reserved = new Set([
      'Math',
      'sin',
      'cos',
      'tan',
      'log',
      'log10',
      'sqrt',
      'PI',
      'exp',
      'abs',
      'pow',
      '__nCr',
      '__nPr',
      'fact',
      'pt',
      'return',
      'with',
    ]);
    const matches = String(jsCode).match(/\b[a-zA-Z_][a-zA-Z0-9_]*\b/g) || [];
    const vars: string[] = [];
    for (const m of matches) {
      if (!reserved.has(m) && !vars.includes(m)) vars.push(m);
    }
    return vars;
  },

  toNumericEvaluator(latexStr: string): string | null {
    if (!latexStr) return null;
    const rawTrimmed = String(latexStr).trim();
    if (!this.isValidMathematicalSyntax(rawTrimmed)) return null;

    // Do not numerically evaluate expressions containing general function calls f(x), g(x), P(k), Dom(f), Range(f), Re(z), Im(z),
    // complex conjugates \bar / \overline, absolute value bars |...|, floor brackets [...], or multi-clause punctuation!
    if (
      /\b(?:f|g|h|P|Q|Dom|Range|Codom|Re|Im|n|arg|det|adj|tr)\s*\(|\\(?:bar|overline|vec|hat|forall|exists|in|notin|subset|subseteq|cup|cap|setminus|to|rightarrow|mapsto|implies|Rightarrow|iff|Leftrightarrow|land|lor|wedge|vee|leq|le|geq|ge|neq|ne|approx|equiv|propto|int|oint|lim|dots|cdots|mathbb|mathcal|begin)\b|[|;\[\]]/.test(
        rawTrimmed
      )
    ) {
      return null;
    }

    let pre = rawTrimmed;
    pre = pre.replace(/\\text\{\s*(?:eV\/atom|eV|J\/mol|kJ\/mol|g\/mol|mol\/L|atm|K|BM|s\^-1|\\AA)\s*\}/g, '');
    pre = pre.replace(/\\Delta\s*([A-Za-z0-9_]+)/g, 'Delta_$1');

    // Convert trig/log with bare arguments BEFORE inserting '*' across spaces so "\sin A" becomes "\sin(A)", NOT "\sin*A"!
    pre = pre.replace(
      /\\(sin|cos|tan|cot|sec|csc)\s+(\d+)\s*([A-Za-z]|\\[a-zA-Z]+)\b/g,
      '\\$1($2*$3)'
    );
    pre = pre.replace(
      /\\(sin|cos|tan|cot|sec|csc)\s+([A-Za-z0-9]|\\[a-zA-Z]+)\b/g,
      '\\$1($2)'
    );
    pre = pre.replace(/\\(ln|log)\s+([A-Za-z0-9]|\\[a-zA-Z]+)\b/g, '\\$1($2)');

    // Replace \pm and \mp with distinct deterministic numeric operators so they don't throw or collide with + / -
    pre = pre.replace(/\\pm\b/g, ' + 2.137 * ').replace(/\\mp\b/g, ' - 2.137 * ');

    pre = pre.replace(/\}\s+([A-Za-z0-9\\\[])/g, '}*$1');
    pre = pre.replace(/([A-Za-z0-9_\]])\s+([A-Za-z0-9\\\[])/g, '$1*$2');
    pre = pre.replace(/([A-Za-z0-9_\]])\s+([A-Za-z0-9\\\[])/g, '$1*$2');
    let s = this.normalizeString(pre);
    if (!s) return null;
    if (/\\cup|\\cap|\\Rightarrow|\\Leftrightarrow|\\wedge|\\vee|\\in|\\subset|\\int|\\lim|n\(A|\\dots|\\cdots/.test(s)) {
      return null;
    }
    s = s.replace(/\\sum/g, '1.732*').replace(/\\prod/g, '2.236*');
    s = s.replace(/eV\/atom|J\/mol|g\/mol|mol\/L|BM/g, '');
    s = s.replace(/nCr\(([^,]+),([^)]+)\)/g, '@NCR(($1),($2))');
    s = s.replace(/nPr\(([^,]+),([^)]+)\)/g, '@NPR(($1),($2))');
    s = s.replace(/\\log_\(10\)/g, '@LOG10').replace(/\\log10/g, '@LOG10').replace(/\\log/g, '@LOG10');
    s = s.replace(/\\ln/g, '@LN').replace(/\\sqrt/g, '@SQRT');
    s = s.replace(/\\sin\^\(([^)]+)\)\(([^)]+)\)/g, '(@SIN($2)**($1))');
    s = s.replace(/\\cos\^\(([^)]+)\)\(([^)]+)\)/g, '(@COS($2)**($1))');
    s = s.replace(/\\tan\^\(([^)]+)\)\(([^)]+)\)/g, '(@TAN($2)**($1))');
    s = s.replace(/\\cot\(([^)]+)\)/g, '(1/@TAN($1))');
    s = s.replace(/\\sec\(([^)]+)\)/g, '(1/@COS($1))');
    s = s.replace(/\\csc\(([^)]+)\)/g, '(1/@SIN($1))');
    s = s.replace(/\\sin\(([^)]+)\)/g, '(@SIN($1))');
    s = s.replace(/\\cos\(([^)]+)\)/g, '(@COS($1))');
    s = s.replace(/\\tan\(([^)]+)\)/g, '(@TAN($1))');
    s = s.replace(/\\sin/g, '@SIN').replace(/\\cos/g, '@COS').replace(/\\tan/g, '@TAN');
    s = s.replace(/\\pi/g, '(@PI)');
    s = s.replace(/([a-zA-Z0-9_)])Delta_([a-zA-Z0-9_]+)/g, '$1*Delta_$2');
    s = s.replace(/\\Delta([a-zA-Z_0-9]+)/g, 'Delta_$1').replace(/\\Delta/g, 'Delta_X');
    s = s.replace(/\\Pi/g, 'Pi_osm').replace(/\\lambda/g, 'lambda_v').replace(/\\omega/g, 'omega_v');
    s = s.replace(/\\theta/g, 'theta_v').replace(/\\alpha/g, 'alpha_v').replace(/\\beta/g, 'beta_v');
    s = s.replace(/\\gamma/g, 'gamma_v').replace(/\\sigma/g, 'sigma_v').replace(/\\rho/g, 'rho_v');
    s = s.replace(/\\varepsilon/g, 'eps_v').replace(/\\phi/g, 'phi_v').replace(/\\psi/g, 'psi_v');
    s = s.replace(/\\mu/g, 'mu_v').replace(/\\AA/g, 'angstrom_v');
    s = s.replace(/\\circ/g, '_std');
    s = s.replace(/\^\(_std\)/g, '_std');
    s = s.replace(/\[([a-zA-Z0-9_]+)\]/g, 'conc_$1');
    s = s.replace(/_\(([^()]+)\)/g, (_, sub) => '_' + sub.replace(/[^a-zA-Z0-9]/g, ''));

    const multiIdentList: string[] = [];
    s = s.replace(/\b(?:Delta|Pi|lambda|omega|theta|alpha|beta|gamma|sigma|rho|eps|phi|psi|mu|angstrom|conc)_[a-zA-Z0-9_]+\b|\b[a-zA-Z0-9]_[a-zA-Z0-9_]+\b/g, (match) => {
      const idx = multiIdentList.length;
      multiIdentList.push(match);
      return `@ID${idx}@`;
    });
    for (let i = 0; i < 3; i++) {
      s = s.replace(/(?<![@A-Z0-9_])([a-zA-Z])([a-zA-Z])(?![A-Z0-9_@])/g, '$1*$2');
    }
    s = s.replace(/@ID(\d+)@/g, (_, idx) => multiIdentList[Number(idx)]);
    s = s.replace(/(\d)([a-zA-Z(@])/g, '$1*$2');
    s = s.replace(/(\))([a-zA-Z0-9(@])/g, '$1*$2');
    s = s.replace(/(?<!@[A-Z0-9]*)([a-zA-Z0-9_])(@[A-Z0-9]+|\()/g, '$1*$2');
    s = s.replace(/\^/g, '**');
    s = s.replace(/@NCR/g, '__nCr').replace(/@NPR/g, '__nPr');
    s = s.replace(/@LOG10/g, 'Math.log10').replace(/@LN/g, 'Math.log').replace(/@SQRT/g, 'Math.sqrt');
    s = s.replace(/@SIN/g, 'Math.sin').replace(/@COS/g, 'Math.cos').replace(/@TAN/g, 'Math.tan');
    s = s.replace(/@PI/g, 'Math.PI');
    return s;
  },

  numericEquivalence(exprA: string, exprB: string): boolean {
    try {
      const strA = String(exprA || '').trim();
      const strB = String(exprB || '').trim();
      if (!strA || !strB) return false;
      if (!this.isValidMathematicalSyntax(strA, strB) || !this.isValidMathematicalSyntax(strB, strA)) {
        return false;
      }

      const compsA = this.splitTopLevelEquals(strA);
      const compsB = this.splitTopLevelEquals(strB);

      // Handle chained equalities A = B = C vs A = B = D
      if (compsA.length >= 2 && compsB.length >= 2) {
        if (compsA.length === compsB.length && this.normalizeString(compsA[0]) === this.normalizeString(compsB[0])) {
          for (let i = 1; i < compsA.length; i++) {
            if (
              this.normalizeString(compsA[i]) !== this.normalizeString(compsB[i]) &&
              this.canonicalizeCommutative(this.normalizeString(compsA[i])) !==
                this.canonicalizeCommutative(this.normalizeString(compsB[i])) &&
              !this.numericEquivalence(compsA[i], compsB[i])
            ) {
              return false;
            }
          }
          return true;
        }
        if (compsA.length > 2 || compsB.length > 2) {
          return false;
        }
      }

      const jsA = this.toNumericEvaluator(strA);
      const jsB = this.toNumericEvaluator(strB);
      if (!jsA || !jsB) return false;

      const isEqA = jsA.includes('=');
      const isEqB = jsB.includes('=');
      if (isEqA !== isEqB) return false;

      const splitEq = (s: string) => {
        const parts = s.split('=');
        return parts.length === 2 ? `(${parts[0]}) - (${parts[1]})` : s;
      };
      const codeA = splitEq(jsA);
      const codeB = splitEq(jsB);
      if (codeA.includes('=') || codeB.includes('=')) return false;

      const varsA = this.extractVariablesFromCode(codeA);
      const varsB = this.extractVariablesFromCode(codeB);
      if (varsA.length !== varsB.length || varsA.some((v) => !varsB.includes(v))) {
        return false;
      }
      const allVars = varsA;

      const primes = [1.37, 2.23, 3.11, 1.79, 2.69, 3.47, 1.53, 2.91, 4.13, 1.93, 2.41, 3.73];
      const testPoints = [0, 1, 2, 3].map((trialIdx) => {
        const pt: Record<string, number> = { e: Math.E };
        allVars.forEach((vName, vIdx) => {
          if (vName === 'e') {
            pt[vName] = Math.E;
          } else {
            const base = primes[(vIdx + trialIdx * 3) % primes.length];
            pt[vName] = Number((base + 0.17 * trialIdx + 0.07 * (vIdx % 5)).toFixed(4));
          }
        });
        return pt;
      });

      const helperHeader = `
        const fact = (n) => { n = Math.max(0, Math.min(12, Math.round(n))); if (n <= 1) return 1; let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
        const __nCr = (n, r) => fact(n) / (fact(r) * fact(n - r));
        const __nPr = (n, r) => fact(n) / fact(n - r);
      `;
      const fnA = new Function('pt', helperHeader + `with(pt){ return (${codeA}); }`);
      const fnB = new Function('pt', helperHeader + `with(pt){ return (${codeB}); }`);

      let validCount = 0;
      let ratio: number | null = null;
      for (const pt of testPoints) {
        const valA = fnA(pt);
        const valB = fnB(pt);
        if (typeof valA !== 'number' || typeof valB !== 'number' || !isFinite(valA) || !isFinite(valB)) continue;
        validCount++;
        if (isEqA && isEqB) {
          if (Math.abs(valA) < 1e-7 && Math.abs(valB) < 1e-7) continue;
          if (Math.abs(valB) < 1e-9) return false;
          const curRatio = valA / valB;
          if (ratio === null) ratio = curRatio;
          else if (Math.abs(curRatio - ratio) > 1e-4) return false;
        } else {
          const tol = Math.max(1e-5, Math.abs(valA) * 1e-5);
          if (Math.abs(valA - valB) > tol) return false;
        }
      }
      return validCount >= 2;
    } catch {
      return false;
    }
  },

  isSingleExprEquivalent(exprA: string, exprB: string): boolean {
    if (!this.isValidMathematicalSyntax(exprA, exprB) || !this.isValidMathematicalSyntax(exprB, exprA)) {
      return false;
    }
    const normA = this.normalizeString(exprA);
    const normB = this.normalizeString(exprB);
    if (!normA || !normB) return false;
    if (normA === normB) return true;
    if (this.canonicalizeCommutative(normA) === this.canonicalizeCommutative(normB)) return true;
    if (this.numericEquivalence(exprA, exprB)) return true;
    return false;
  },

  /**
   * Strict validator for Tiler (formula-tile construction) responses.
   * Rejects syntactically malformed tile sequences, dangling/consecutive operators,
   * mid-term/postfix coefficients, missing/extra/substituted tiles (via strict atomic symbol
   * multiset conservation), and non-equivalent arrangements.
   */
  validateTilerAnswer(
    userRaw: unknown,
    expectedRaw: unknown,
    record: Partial<FormulaRecord> | null = null
  ): boolean {
    if (!userRaw || !expectedRaw) return false;
    const userStr = String(userRaw).trim();
    const expStr = String(expectedRaw).trim();
    if (!userStr || !expStr) return false;

    // 1. Must be a syntactically well-formed mathematical arrangement
    if (!this.isValidMathematicalSyntax(userStr, expStr)) {
      return false;
    }

    // 2. If expected answer is a single RHS expression (no '='), reject if user only entered the LHS
    if (record?.lhs && !expStr.includes('=')) {
      const normUser = this.normalizeString(userStr);
      const normLhs = this.normalizeString(record.lhs);
      const normExp = this.normalizeString(expStr);
      if (normUser === normLhs && normLhs !== normExp) {
        return false;
      }
    }

    // 3. Check against a single target candidate expression with strict token multiset conservation
    const matchesCompleteTarget = (candidateExp: string): boolean => {
      if (!this.isValidMathematicalSyntax(userStr, candidateExp)) return false;
      // User's assembled tiles must conserve the exact atomic symbol multiset of the target expression
      // (no missing tiles, no extra distractor tiles, no incomplete partial fragments!)
      if (!this.hasMatchingTokenMultiset(userStr, candidateExp)) return false;

      const uComps = this.splitTopLevelEquals(userStr);
      const cComps = this.splitTopLevelEquals(candidateExp);
      if (uComps.length !== cComps.length) return false;

      if (uComps.length === 1) {
        return this.isSingleExprEquivalent(userStr, candidateExp);
      }
      return uComps.every((uc, idx) => this.isSingleExprEquivalent(uc, cComps[idx]));
    };

    if (matchesCompleteTarget(expStr)) {
      return true;
    }

    // 4. Also allow if user assembled the full LHS = RHS equation when expected was RHS (or vice versa),
    // provided the full target's complete token multiset is conserved
    if (record && record.latex) {
      const chained = this.extractChainedRepresentations(record.latex);
      const normExp = this.normalizeString(expStr);
      const isExpectedRhsOrFull =
        normExp === this.normalizeString(record.rhs) ||
        normExp === this.normalizeString(chained.fullRhs) ||
        normExp === this.normalizeString(record.latex);

      if (isExpectedRhsOrFull) {
        const fullCandidates = [
          record.rhs,
          chained.fullRhs,
          ...chained.components.slice(1),
          record.latex,
        ].filter(Boolean) as string[];
        for (const cand of fullCandidates) {
          if (matchesCompleteTarget(cand)) {
            return true;
          }
        }
      }
    }

    return false;
  },

  isEquivalent(userRaw: unknown, expectedRaw: unknown, record: Partial<FormulaRecord> | null = null): boolean {
    if (!userRaw || !expectedRaw) return false;
    const userStr = String(userRaw).trim();
    const expStr = String(expectedRaw).trim();
    if (!userStr || !expStr) return false;

    const normUser = this.normalizeString(userStr);
    const normExp = this.normalizeString(expStr);
    if (!normUser) return false;

    if (normUser === normExp) return true;

    if (!this.isValidMathematicalSyntax(userStr, expStr)) {
      return false;
    }

    const commUser = this.canonicalizeCommutative(normUser);
    const commExp = this.canonicalizeCommutative(normExp);
    if (commUser === commExp) return true;

    // Handle multi-equality expressions (A = B = C)
    const userComps = this.splitTopLevelEquals(userStr);
    const expComps = this.splitTopLevelEquals(expStr);

    if (userComps.length >= 2 && expComps.length >= 2 && userComps.length === expComps.length) {
      const allMatch = userComps.every((uc, idx) => this.isSingleExprEquivalent(uc, expComps[idx]));
      if (allMatch) return true;
    }

    if (record) {
      const chained = this.extractChainedRepresentations(record.latex || expStr);
      const candidates = [
        record.latex,
        record.rhs,
        ...chained.equivalentForms,
        ...(record.equivalentForms || []),
      ].filter(Boolean) as string[];

      const isExpectedCanonical =
        normExp === this.normalizeString(record.latex) ||
        normExp === this.normalizeString(record.rhs) ||
        normExp === this.normalizeString(chained.fullRhs);

      if (isExpectedCanonical) {
        // If user/candidate has multiple '=' parts, EVERY part must be equivalent to a true component of the record
        if (userComps.length >= 2 && chained.components.length >= 2) {
          const everyPartValid = userComps.every((uc) =>
            chained.components.some((rc) => this.isSingleExprEquivalent(uc, rc))
          );
          const distinctMatches = new Set(
            userComps.map((uc) => chained.components.findIndex((rc) => this.isSingleExprEquivalent(uc, rc)))
          );
          if (everyPartValid && distinctMatches.size === userComps.length) {
            return true;
          }
          return false;
        }

        for (const cand of candidates) {
          const normCand = this.normalizeString(cand);
          if (
            normUser === normCand ||
            commUser === this.canonicalizeCommutative(normCand) ||
            (userComps.length === 1 &&
              this.splitTopLevelEquals(cand).length === 1 &&
              this.numericEquivalence(userStr, cand))
          ) {
            return true;
          }
        }
      }
    }

    if (this.numericEquivalence(userStr, expStr)) return true;
    return false;
  },
};
