/**
 * Formal Recursive-Descent Parser, Validator & Safe Unit-Aware Evaluator for FPG-1.1
 * (Formulingo Predicate Grammar v1.1 — strictly backward compatible with FPG-1.0)
 *
 * Used for FormulaConstraints.machine_expression, DistractorRules.constraint_guard_expr,
 * workbook import validation, and runtime constraint/distractor evaluation.
 *
 * Grammar versioning is intentionally decoupled from the relational database schema
 * version (v1.2.0). Never uses JavaScript `eval` or `Function`.
 */

export const FPG_GRAMMAR_VERSION = '1.1' as const;

export const FPG11_ALLOWED_PREDICATE_FUNCTIONS = new Set<string>(['in_set']);
/** Backward-compatible alias for FPG-1.0 consumers */
export const FPG10_ALLOWED_PREDICATE_FUNCTIONS = FPG11_ALLOWED_PREDICATE_FUNCTIONS;

export const FPG11_ALLOWED_ARITH_FUNCTIONS = new Set<'sin' | 'cos' | 'tan'>([
  'sin',
  'cos',
  'tan',
]);

export const FPG11_ALLOWED_SET_NAMES = new Set<string>([
  'REAL',
  'INT',
  'INTEGER',
  'NAT',
  'NATURAL',
  'COMPLEX',
  'RATIONAL',
  'POS_REAL',
  'NON_NEG_REAL',
  'NON_ZERO_REAL',
]);
/** Backward-compatible alias for FPG-1.0 consumers */
export const FPG10_ALLOWED_SET_NAMES = FPG11_ALLOWED_SET_NAMES;

export const FPG11_COMPARISON_EPSILON = 1e-9;
export const FPG11_TRIG_SINGULARITY_EPSILON = 1e-12;
export const FPG11_INTEGER_EPSILON = 1e-9;

const RESERVED_DISALLOWED_KEYWORDS = new Set<string>(['and', 'or', 'not', 'in', 'true', 'false']);

export type FpgAngleUnit = 'rad' | 'deg';
export type FpgUnitResolutionStatus =
  | 'rad'
  | 'deg'
  | 'dimensionless'
  | 'ambiguous'
  | 'unspecified';

export type FpgTokenType =
  | 'IDENT'
  | 'NUMBER'
  | 'AND'
  | 'OR'
  | 'NOT'
  | 'COMP'
  | 'PLUS'
  | 'MINUS'
  | 'STAR'
  | 'SLASH'
  | 'PERCENT'
  | 'CARET'
  | 'LPAREN'
  | 'RPAREN'
  | 'COMMA'
  | 'EOF';

export interface FpgToken {
  type: FpgTokenType;
  value: string;
  position: number;
}

export type FpgBoolAst =
  | { kind: 'binary_bool'; op: '&&' | '||'; left: FpgBoolAst; right: FpgBoolAst }
  | { kind: 'not'; operand: FpgBoolAst }
  | {
      kind: 'comparison';
      op: '==' | '!=' | '<' | '<=' | '>' | '>=';
      left: FpgArithAst;
      right: FpgArithAst;
    }
  | { kind: 'in_set'; target: FpgArithAst; setName: string };

export type FpgArithAst =
  | { kind: 'number'; raw: string; value: number }
  | { kind: 'ident'; name: string }
  | { kind: 'unary_arith'; op: '+' | '-'; operand: FpgArithAst }
  | {
      kind: 'binary_arith';
      op: '+' | '-' | '*' | '/' | '%' | '^';
      left: FpgArithAst;
      right: FpgArithAst;
    }
  | { kind: 'func_call'; name: 'sin' | 'cos' | 'tan'; arg: FpgArithAst };

export interface FpgTrigCallSummary {
  fn: 'sin' | 'cos' | 'tan';
  argIdentifiers: string[];
  hasNestedTrig: boolean;
}

export type FpgParseErrorCode =
  | 'FPG_EMPTY'
  | 'FPG_LEX_ERROR'
  | 'FPG_DISALLOWED_OPERATOR'
  | 'FPG_UNKNOWN_FUNCTION'
  | 'FPG_INVALID_ARITY'
  | 'FPG_INVALID_SET'
  | 'FPG_SYNTAX_ERROR'
  | 'FPG_UNBALANCED_PARENS';

export type FpgEvalErrorCode =
  | FpgParseErrorCode
  | 'FPG_UNDEFINED_VARIABLE'
  | 'FPG_DIVISION_BY_ZERO'
  | 'FPG_MODULO_BY_ZERO'
  | 'FPG_TRIG_SINGULARITY'
  | 'FPG_AMBIGUOUS_ANGLE_UNIT'
  | 'FPG_CONFLICTING_ANGLE_UNITS'
  | 'FPG_NON_FINITE_RESULT';

export interface FpgParseResult {
  valid: boolean;
  grammarVersion: typeof FPG_GRAMMAR_VERSION;
  ast?: FpgBoolAst;
  identifiers: string[];
  trigCalls: FpgTrigCallSummary[];
  error?: string;
  errorCode?: FpgParseErrorCode;
  position?: number;
}

export interface FpgArithParseResult {
  valid: boolean;
  grammarVersion: typeof FPG_GRAMMAR_VERSION;
  ast?: FpgArithAst;
  identifiers: string[];
  trigCalls: FpgTrigCallSummary[];
  error?: string;
  errorCode?: FpgParseErrorCode;
  position?: number;
}

export interface FpgVariableMetadataLike {
  symbol_latex: string;
  units?: string;
  domain?: string;
  is_constant?: string;
}

export interface FpgEvalContext {
  variables: Record<string, number>;
  /** Explicit per-variable unit map (e.g. `{ theta: 'deg', x: 'rad', n: 'dimensionless' }`) */
  variableUnits?: Record<string, string | FpgAngleUnit>;
  /** Explicit evaluation-level angle unit fallback when an angle expression has no variable unit */
  angleUnit?: FpgAngleUnit;
  /** Optional v1.2.0 Variables table rows used to resolve LaTeX symbols & unit metadata automatically */
  v120Variables?: FpgVariableMetadataLike[];
}

export interface FpgEvalResult {
  ok: boolean;
  value?: boolean;
  error?: string;
  errorCode?: FpgEvalErrorCode;
}

export interface FpgArithEvalResult {
  ok: boolean;
  value?: number;
  error?: string;
  errorCode?: FpgEvalErrorCode;
}

class FpgSyntaxError extends Error {
  code: FpgParseErrorCode;
  position: number;

  constructor(code: FpgParseErrorCode, message: string, position: number) {
    super(message);
    this.code = code;
    this.position = position;
  }
}

class FpgRuntimeError extends Error {
  code: FpgEvalErrorCode;

  constructor(code: FpgEvalErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Normalizes a LaTeX variable symbol (e.g. `a'_{n}`, `a^{\prime}_n`, `\theta`, `x_{1}`)
 * into its canonical FPG-1.1 ASCII identifier (`a'_n`, `theta`, `x_1`) so `Variables`
 * and `FormulaConstraints` / `DistractorRules` resolve prime-notated and Greek symbols consistently.
 */
export function normalizeLatexSymbolToFpgIdentifier(rawSymbol: string): string {
  let s = String(rawSymbol ?? '').trim();
  if (!s) return '';

  // Strip surrounding math delimiters
  if (s.startsWith('$') && s.endsWith('$') && s.length >= 2) {
    s = s.slice(1, -1).trim();
  }

  // Convert LaTeX and Unicode prime forms to ASCII apostrophe(s)
  s = s.replace(/\u2033/g, "''").replace(/\u2032/g, "'");
  s = s.replace(/\^\{\s*(\\prime\s*)+\}/g, (match) => {
    const count = (match.match(/\\prime/g) || []).length;
    return "'".repeat(count);
  });
  s = s.replace(/\^\\prime\b/g, "'");
  s = s.replace(/\\prime\b/g, "'");

  // Unwrap simple single-token subscript braces: `a'_{n}` -> `a'_n`, `x_{12}` -> `x_12`
  s = s.replace(/_\{([A-Za-z0-9_]+)\}/g, '_$1');

  // Unwrap simple wrapper commands like \mathrm{x} or \text{x}
  s = s.replace(/^\\(?:mathrm|mathit|mathbf|text)\{([A-Za-z0-9_']+)\}$/, '$1');

  // Strip leading LaTeX command backslash on named/Greek symbols: `\theta` -> `theta`, `\alpha_1` -> `alpha_1`
  s = s.replace(/^\\([A-Za-z]+)/, '$1');

  // Remove internal spaces between command and prime/subscript
  s = s.replace(/\s+/g, '');

  return s;
}

/**
 * Parses a metadata unit string (e.g. from `Variables.units`) into a deterministic angle unit status.
 * Never silently guesses when units are ambiguous or unspecified.
 */
export function parseAngleUnitMetadata(unitString?: string | null): FpgUnitResolutionStatus {
  const raw = String(unitString ?? '').trim().toLowerCase();
  if (!raw) return 'unspecified';

  if (
    raw === 'dimensionless' ||
    raw === 'unitless' ||
    raw === 'none' ||
    raw === 'scalar' ||
    raw === '1' ||
    raw === '-' ||
    raw === 'n/a'
  ) {
    return 'dimensionless';
  }

  const mentionsRad = /\b(?:rad|radian|radians)\b/.test(raw);
  const mentionsDeg =
    /\b(?:deg|degree|degrees)\b/.test(raw) ||
    raw.includes('°') ||
    raw.includes('\\circ');

  if (mentionsRad && mentionsDeg) {
    return 'ambiguous';
  }
  if (raw === 'rad' || raw === 'radian' || raw === 'radians' || raw === 'rad.') {
    return 'rad';
  }
  if (
    raw === 'deg' ||
    raw === 'degree' ||
    raw === 'degrees' ||
    raw === 'deg.' ||
    raw === '°' ||
    raw === '\\circ' ||
    raw === '^{\\circ}'
  ) {
    return 'deg';
  }
  if (mentionsRad && !/[/]|per\b/.test(raw)) {
    return 'rad';
  }
  if (mentionsDeg && !/[/]|per\b/.test(raw)) {
    return 'deg';
  }

  return 'ambiguous';
}

/**
 * Tokenizes an FPG-1.1 expression.
 *
 * Extensions over FPG-1.0:
 * - `%` arithmetic modulo token (`PERCENT`).
 * - Prime notation inside identifiers (`a'`, `a''`, `a'_n`, `a_n'`, `x'_1`), while
 *   explicitly rejecting leading apostrophes / string quotes (`'x'`, `'REAL'`).
 */
export function tokenizeFpg11(input: string): FpgToken[] {
  const tokens: FpgToken[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    const two = input.slice(i, i + 2);
    if (two === '&&') {
      tokens.push({ type: 'AND', value: '&&', position: i });
      i += 2;
      continue;
    }
    if (two === '||') {
      tokens.push({ type: 'OR', value: '||', position: i });
      i += 2;
      continue;
    }
    if (two === '==' || two === '!=' || two === '<=' || two === '>=') {
      tokens.push({ type: 'COMP', value: two, position: i });
      i += 2;
      continue;
    }

    if (ch === '=') {
      throw new FpgSyntaxError(
        'FPG_DISALLOWED_OPERATOR',
        `Single '=' is not allowed in FPG-1.1 at position ${i}; use '==' for equality.`,
        i
      );
    }
    if (ch === '&') {
      throw new FpgSyntaxError(
        'FPG_DISALLOWED_OPERATOR',
        `Single '&' is not allowed in FPG-1.1 at position ${i}; use '&&'.`,
        i
      );
    }
    if (ch === '|') {
      throw new FpgSyntaxError(
        'FPG_DISALLOWED_OPERATOR',
        `Single '|' is not allowed in FPG-1.1 at position ${i}; use '||'.`,
        i
      );
    }

    if (ch === '!') {
      tokens.push({ type: 'NOT', value: '!', position: i });
      i++;
      continue;
    }
    if (ch === '<' || ch === '>') {
      tokens.push({ type: 'COMP', value: ch, position: i });
      i++;
      continue;
    }
    if (ch === '+') {
      tokens.push({ type: 'PLUS', value: '+', position: i });
      i++;
      continue;
    }
    if (ch === '-') {
      tokens.push({ type: 'MINUS', value: '-', position: i });
      i++;
      continue;
    }
    if (ch === '*') {
      tokens.push({ type: 'STAR', value: '*', position: i });
      i++;
      continue;
    }
    if (ch === '/') {
      tokens.push({ type: 'SLASH', value: '/', position: i });
      i++;
      continue;
    }
    if (ch === '%') {
      tokens.push({ type: 'PERCENT', value: '%', position: i });
      i++;
      continue;
    }
    if (ch === '^') {
      tokens.push({ type: 'CARET', value: '^', position: i });
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'LPAREN', value: '(', position: i });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'RPAREN', value: ')', position: i });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'COMMA', value: ',', position: i });
      i++;
      continue;
    }

    // Reject stray or leading apostrophes so quoted strings like 'a' or 'REAL' are never accepted
    if (ch === "'") {
      throw new FpgSyntaxError(
        'FPG_LEX_ERROR',
        `Unexpected apostrophe ''' at position ${i}. Prime notation is only valid after an identifier stem (e.g. a', a'_n); string literals are not supported in FPG-1.1.`,
        i
      );
    }

    if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < len && /[0-9]/.test(input[i + 1]))) {
      const start = i;
      let hasDot = false;
      while (i < len && (/[0-9]/.test(input[i]) || (!hasDot && input[i] === '.'))) {
        if (input[i] === '.') hasDot = true;
        i++;
      }
      if (i < len && (input[i] === 'e' || input[i] === 'E')) {
        i++;
        if (i < len && (input[i] === '+' || input[i] === '-')) i++;
        if (i < len && /[0-9]/.test(input[i])) {
          while (i < len && /[0-9]/.test(input[i])) i++;
        } else {
          throw new FpgSyntaxError(
            'FPG_LEX_ERROR',
            `Malformed scientific notation literal starting at position ${start}.`,
            start
          );
        }
      }
      tokens.push({ type: 'NUMBER', value: input.slice(start, i), position: start });
      continue;
    }

    // IDENT := [A-Za-z_][A-Za-z0-9_]* ( '+ ( _[A-Za-z0-9_]+ )? )*
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < len && /[A-Za-z0-9_]/.test(input[i])) {
        i++;
      }
      while (i < len && input[i] === "'") {
        while (i < len && input[i] === "'") {
          i++;
        }
        if (i + 1 < len && input[i] === '_' && /[A-Za-z0-9_]/.test(input[i + 1])) {
          i++; // consume '_'
          while (i < len && /[A-Za-z0-9_]/.test(input[i])) {
            i++;
          }
        }
      }
      const raw = input.slice(start, i);
      const lower = raw.toLowerCase();
      if (RESERVED_DISALLOWED_KEYWORDS.has(lower)) {
        throw new FpgSyntaxError(
          'FPG_DISALLOWED_OPERATOR',
          `Disallowed keyword '${raw}' at position ${start}; FPG-1.1 uses symbolic operators (&&, ||, !, ==, !=, <, <=, >, >=, %, in_set).`,
          start
        );
      }
      tokens.push({ type: 'IDENT', value: raw, position: start });
      continue;
    }

    throw new FpgSyntaxError(
      'FPG_LEX_ERROR',
      `Unexpected character '${ch}' in FPG-1.1 expression at position ${i}.`,
      i
    );
  }

  tokens.push({ type: 'EOF', value: '', position: len });
  return tokens;
}

/** Backward-compatible alias for FPG-1.0 callers */
export const tokenizeFpg10 = tokenizeFpg11;

function collectArithIdentifiersAndTrig(
  node: FpgArithAst,
  idents: Set<string>,
  hasTrigRef: { value: boolean }
): void {
  switch (node.kind) {
    case 'number':
      return;
    case 'ident':
      idents.add(node.name);
      return;
    case 'unary_arith':
      collectArithIdentifiersAndTrig(node.operand, idents, hasTrigRef);
      return;
    case 'binary_arith':
      collectArithIdentifiersAndTrig(node.left, idents, hasTrigRef);
      collectArithIdentifiersAndTrig(node.right, idents, hasTrigRef);
      return;
    case 'func_call':
      hasTrigRef.value = true;
      collectArithIdentifiersAndTrig(node.arg, idents, hasTrigRef);
      return;
  }
}

/**
 * Collects only top-level (direct, non-nested-trig) identifiers inside an arithmetic AST node.
 * Used for deterministic unit resolution: e.g. in `sin(cos(theta))`, `cos(theta)` returns a
 * dimensionless scalar, so `theta`'s angle unit does NOT automatically leak to the outer `sin(...)`.
 */
function collectDirectAngleIdentifiers(node: FpgArithAst, out: Set<string>): void {
  switch (node.kind) {
    case 'number':
      return;
    case 'ident':
      out.add(node.name);
      return;
    case 'unary_arith':
      collectDirectAngleIdentifiers(node.operand, out);
      return;
    case 'binary_arith':
      collectDirectAngleIdentifiers(node.left, out);
      collectDirectAngleIdentifiers(node.right, out);
      return;
    case 'func_call':
      // Output of sin/cos/tan is a dimensionless ratio in [-1, 1] (or R for tan).
      return;
  }
}

class Fpg11RecursiveParser {
  private tokens: FpgToken[];
  private cursor = 0;
  public identifiers = new Set<string>();
  public trigCalls: FpgTrigCallSummary[] = [];

  constructor(tokens: FpgToken[]) {
    this.tokens = tokens;
  }

  private peek(offset = 0): FpgToken {
    return this.tokens[Math.min(this.cursor + offset, this.tokens.length - 1)];
  }

  private consume(): FpgToken {
    const tok = this.peek();
    if (this.cursor < this.tokens.length - 1) this.cursor++;
    return tok;
  }

  private expect(
    type: FpgTokenType,
    message: string,
    code: FpgParseErrorCode = 'FPG_SYNTAX_ERROR'
  ): FpgToken {
    const tok = this.peek();
    if (tok.type !== type) {
      throw new FpgSyntaxError(
        code,
        `${message} (found '${tok.value || 'EOF'}' at position ${tok.position})`,
        tok.position
      );
    }
    return this.consume();
  }

  public parseBoolean(): FpgBoolAst {
    const ast = this.parseOrExpr();
    const end = this.peek();
    if (end.type !== 'EOF') {
      const code = end.type === 'RPAREN' ? 'FPG_UNBALANCED_PARENS' : 'FPG_SYNTAX_ERROR';
      throw new FpgSyntaxError(
        code,
        `Unexpected trailing token '${end.value}' at position ${end.position}.`,
        end.position
      );
    }
    return ast;
  }

  public parseArithmeticOnly(): FpgArithAst {
    const ast = this.parseArithExpr();
    const end = this.peek();
    if (end.type !== 'EOF') {
      const code = end.type === 'RPAREN' ? 'FPG_UNBALANCED_PARENS' : 'FPG_SYNTAX_ERROR';
      throw new FpgSyntaxError(
        code,
        `Unexpected trailing token '${end.value}' at position ${end.position}.`,
        end.position
      );
    }
    return ast;
  }

  private parseOrExpr(): FpgBoolAst {
    let left = this.parseAndExpr();
    while (this.peek().type === 'OR') {
      this.consume();
      const right = this.parseAndExpr();
      left = { kind: 'binary_bool', op: '||', left, right };
    }
    return left;
  }

  private parseAndExpr(): FpgBoolAst {
    let left = this.parseUnaryBool();
    while (this.peek().type === 'AND') {
      this.consume();
      const right = this.parseUnaryBool();
      left = { kind: 'binary_bool', op: '&&', left, right };
    }
    return left;
  }

  private isGroupedBooleanParen(): boolean {
    if (this.peek().type !== 'LPAREN') return false;
    let depth = 0;
    let sawBoolInside = false;
    let endIdx = -1;
    for (let i = this.cursor; i < this.tokens.length; i++) {
      const t = this.tokens[i];
      if (t.type === 'LPAREN') {
        depth++;
      } else if (t.type === 'RPAREN') {
        depth--;
        if (depth === 0) {
          endIdx = i;
          break;
        }
      } else if (depth >= 1) {
        if (
          t.type === 'AND' ||
          t.type === 'OR' ||
          t.type === 'NOT' ||
          t.type === 'COMP' ||
          (t.type === 'IDENT' && FPG11_ALLOWED_PREDICATE_FUNCTIONS.has(t.value))
        ) {
          sawBoolInside = true;
        }
      }
    }
    if (endIdx === -1) {
      throw new FpgSyntaxError(
        'FPG_UNBALANCED_PARENS',
        `Unclosed '(' at position ${this.peek().position}.`,
        this.peek().position
      );
    }
    if (sawBoolInside) return true;
    const after = this.tokens[Math.min(endIdx + 1, this.tokens.length - 1)];
    if (
      after.type === 'COMP' ||
      after.type === 'PLUS' ||
      after.type === 'MINUS' ||
      after.type === 'STAR' ||
      after.type === 'SLASH' ||
      after.type === 'PERCENT' ||
      after.type === 'CARET'
    ) {
      return false;
    }
    return true;
  }

  private parseUnaryBool(): FpgBoolAst {
    const tok = this.peek();

    if (tok.type === 'NOT') {
      this.consume();
      const operand = this.parseUnaryBool();
      return { kind: 'not', operand };
    }

    if (tok.type === 'LPAREN' && this.isGroupedBooleanParen()) {
      this.consume();
      const inner = this.parseOrExpr();
      this.expect('RPAREN', `Expected closing ')'`, 'FPG_UNBALANCED_PARENS');
      return inner;
    }

    if (
      tok.type === 'IDENT' &&
      this.peek(1).type === 'LPAREN' &&
      FPG11_ALLOWED_PREDICATE_FUNCTIONS.has(tok.value)
    ) {
      return this.parsePredicateCall();
    }

    return this.parseComparison();
  }

  private parsePredicateCall(): FpgBoolAst {
    const fnTok = this.consume();
    if (!FPG11_ALLOWED_PREDICATE_FUNCTIONS.has(fnTok.value)) {
      throw new FpgSyntaxError(
        'FPG_UNKNOWN_FUNCTION',
        `Undocumented function '${fnTok.value}(...)' at position ${fnTok.position}. Permitted functions in FPG-1.1: in_set, sin, cos, tan.`,
        fnTok.position
      );
    }

    this.expect('LPAREN', `Expected '(' after '${fnTok.value}'`);
    const target = this.parseArithExpr();
    this.expect('COMMA', `Expected ',' between target expression and set name in '${fnTok.value}'`);
    const setTok = this.expect(
      'IDENT',
      `Expected set identifier (e.g. REAL) as second argument to '${fnTok.value}'`
    );
    if (!FPG11_ALLOWED_SET_NAMES.has(setTok.value)) {
      throw new FpgSyntaxError(
        'FPG_INVALID_SET',
        `Unsupported set name '${setTok.value}' in 'in_set' at position ${setTok.position}. Allowed sets: ${Array.from(FPG11_ALLOWED_SET_NAMES).join(', ')}.`,
        setTok.position
      );
    }
    this.expect(
      'RPAREN',
      `Expected closing ')' after '${fnTok.value}' arguments`,
      'FPG_UNBALANCED_PARENS'
    );
    return { kind: 'in_set', target, setName: setTok.value };
  }

  private parseComparison(): FpgBoolAst {
    const left = this.parseArithExpr();
    const opTok = this.peek();
    if (opTok.type !== 'COMP') {
      throw new FpgSyntaxError(
        'FPG_SYNTAX_ERROR',
        `Expected comparison operator (==, !=, <, <=, >, >=) at position ${opTok.position}, found '${opTok.value || 'EOF'}'.`,
        opTok.position
      );
    }
    this.consume();
    const right = this.parseArithExpr();
    return {
      kind: 'comparison',
      op: opTok.value as '==' | '!=' | '<' | '<=' | '>' | '>=',
      left,
      right,
    };
  }

  private parseArithExpr(): FpgArithAst {
    return this.parseAddExpr();
  }

  private parseAddExpr(): FpgArithAst {
    let left = this.parseMulExpr();
    while (this.peek().type === 'PLUS' || this.peek().type === 'MINUS') {
      const op = this.consume().value as '+' | '-';
      const right = this.parseMulExpr();
      left = { kind: 'binary_arith', op, left, right };
    }
    return left;
  }

  private parseMulExpr(): FpgArithAst {
    let left = this.parsePowExpr();
    while (
      this.peek().type === 'STAR' ||
      this.peek().type === 'SLASH' ||
      this.peek().type === 'PERCENT'
    ) {
      const op = this.consume().value as '*' | '/' | '%';
      const right = this.parsePowExpr();
      left = { kind: 'binary_arith', op, left, right };
    }
    return left;
  }

  private parsePowExpr(): FpgArithAst {
    const base = this.parseUnaryArith();
    if (this.peek().type === 'CARET') {
      this.consume();
      const exponent = this.parsePowExpr();
      return { kind: 'binary_arith', op: '^', left: base, right: exponent };
    }
    return base;
  }

  private parseUnaryArith(): FpgArithAst {
    const tok = this.peek();
    if (tok.type === 'MINUS' || tok.type === 'PLUS') {
      this.consume();
      const operand = this.parseUnaryArith();
      return { kind: 'unary_arith', op: tok.value as '+' | '-', operand };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): FpgArithAst {
    const tok = this.peek();

    if (tok.type === 'NUMBER') {
      this.consume();
      const num = Number(tok.value);
      if (!Number.isFinite(num)) {
        throw new FpgSyntaxError(
          'FPG_SYNTAX_ERROR',
          `Invalid numeric literal '${tok.value}' at position ${tok.position}.`,
          tok.position
        );
      }
      return { kind: 'number', raw: tok.value, value: num };
    }

    if (tok.type === 'IDENT') {
      if (this.peek(1).type === 'LPAREN') {
        if (FPG11_ALLOWED_ARITH_FUNCTIONS.has(tok.value as 'sin' | 'cos' | 'tan')) {
          const fnName = tok.value as 'sin' | 'cos' | 'tan';
          this.consume(); // fnName
          const lparen = this.expect('LPAREN', `Expected '(' after '${fnName}'`);

          if (this.peek().type === 'RPAREN') {
            throw new FpgSyntaxError(
              'FPG_INVALID_ARITY',
              `Function '${fnName}(...)' requires exactly 1 numeric argument (received 0) at position ${lparen.position}.`,
              lparen.position
            );
          }

          const arg = this.parseArithExpr();

          if (this.peek().type === 'COMMA') {
            const commaTok = this.peek();
            throw new FpgSyntaxError(
              'FPG_INVALID_ARITY',
              `Function '${fnName}(...)' requires exactly 1 numeric argument (received multiple arguments) at position ${commaTok.position}.`,
              commaTok.position
            );
          }

          this.expect(
            'RPAREN',
            `Expected closing ')' after '${fnName}' argument`,
            'FPG_UNBALANCED_PARENS'
          );

          const argIdents = new Set<string>();
          const hasTrigRef = { value: false };
          collectArithIdentifiersAndTrig(arg, argIdents, hasTrigRef);
          this.trigCalls.push({
            fn: fnName,
            argIdentifiers: Array.from(argIdents),
            hasNestedTrig: hasTrigRef.value,
          });

          return { kind: 'func_call', name: fnName, arg };
        }

        throw new FpgSyntaxError(
          'FPG_UNKNOWN_FUNCTION',
          `Undocumented function '${tok.value}(...)' at position ${tok.position}. FPG-1.1 permits only 'in_set', 'sin', 'cos', and 'tan'.`,
          tok.position
        );
      }

      this.consume();
      this.identifiers.add(tok.value);
      return { kind: 'ident', name: tok.value };
    }

    if (tok.type === 'LPAREN') {
      this.consume();
      const inner = this.parseArithExpr();
      this.expect(
        'RPAREN',
        `Expected closing ')' in arithmetic expression`,
        'FPG_UNBALANCED_PARENS'
      );
      return inner;
    }

    throw new FpgSyntaxError(
      'FPG_SYNTAX_ERROR',
      `Unexpected token '${tok.value || 'EOF'}' at position ${tok.position}.`,
      tok.position
    );
  }
}

export function parseFpg11Expression(expression: string): FpgParseResult {
  const trimmed = String(expression ?? '').trim();
  if (!trimmed) {
    return {
      valid: false,
      grammarVersion: FPG_GRAMMAR_VERSION,
      identifiers: [],
      trigCalls: [],
      errorCode: 'FPG_EMPTY',
      error: 'FPG-1.1 expression is empty.',
      position: 0,
    };
  }

  try {
    const tokens = tokenizeFpg11(trimmed);
    const parser = new Fpg11RecursiveParser(tokens);
    const ast = parser.parseBoolean();
    return {
      valid: true,
      grammarVersion: FPG_GRAMMAR_VERSION,
      ast,
      identifiers: Array.from(parser.identifiers),
      trigCalls: parser.trigCalls,
    };
  } catch (err) {
    if (err instanceof FpgSyntaxError) {
      return {
        valid: false,
        grammarVersion: FPG_GRAMMAR_VERSION,
        identifiers: [],
        trigCalls: [],
        errorCode: err.code,
        error: err.message,
        position: err.position,
      };
    }
    return {
      valid: false,
      grammarVersion: FPG_GRAMMAR_VERSION,
      identifiers: [],
      trigCalls: [],
      errorCode: 'FPG_SYNTAX_ERROR',
      error: err instanceof Error ? err.message : 'Unknown FPG-1.1 parser error',
      position: 0,
    };
  }
}

/** Backward-compatible alias: FPG-1.1 is a strict superset of FPG-1.0 */
export const parseFpg10Expression = parseFpg11Expression;

export function parseFpg11ArithExpression(expression: string): FpgArithParseResult {
  const trimmed = String(expression ?? '').trim();
  if (!trimmed) {
    return {
      valid: false,
      grammarVersion: FPG_GRAMMAR_VERSION,
      identifiers: [],
      trigCalls: [],
      errorCode: 'FPG_EMPTY',
      error: 'FPG-1.1 arithmetic expression is empty.',
      position: 0,
    };
  }

  try {
    const tokens = tokenizeFpg11(trimmed);
    const parser = new Fpg11RecursiveParser(tokens);
    const ast = parser.parseArithmeticOnly();
    return {
      valid: true,
      grammarVersion: FPG_GRAMMAR_VERSION,
      ast,
      identifiers: Array.from(parser.identifiers),
      trigCalls: parser.trigCalls,
    };
  } catch (err) {
    if (err instanceof FpgSyntaxError) {
      return {
        valid: false,
        grammarVersion: FPG_GRAMMAR_VERSION,
        identifiers: [],
        trigCalls: [],
        errorCode: err.code,
        error: err.message,
        position: err.position,
      };
    }
    return {
      valid: false,
      grammarVersion: FPG_GRAMMAR_VERSION,
      identifiers: [],
      trigCalls: [],
      errorCode: 'FPG_SYNTAX_ERROR',
      error: err instanceof Error ? err.message : 'Unknown FPG-1.1 arithmetic parser error',
      position: 0,
    };
  }
}

// =========================================================================
// SAFE DETERMINISTIC UNIT-AWARE EVALUATOR (NO eval, NO Function)
// =========================================================================

function normalizeZero(n: number): number {
  return Object.is(n, -0) || Math.abs(n) === 0 ? 0 : n;
}

function assertFiniteResult(n: number, contextDesc: string): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new FpgRuntimeError(
      'FPG_NON_FINITE_RESULT',
      `Non-finite numerical result produced during ${contextDesc}.`
    );
  }
  return normalizeZero(n);
}

/**
 * Mathematical Euclidean Modulo:
 *   r = a - |b| * floor(a / |b|), satisfying 0 <= r < |b| for all finite real a and b != 0.
 *
 * For all positive divisors b > 0, this matches standard mathematical & Python modulo:
 *   (-3) % 2 = 1, (-2) % 2 = 0, (-1) % 2 = 1, 7 % 3 = 1, (-7) % 3 = 2.
 * Thus parity checks `n % 2 == 0` and `n % 2 == 1` work consistently for all integers (positive, zero, and negative).
 */
export function euclideanModulo(a: number, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    throw new FpgRuntimeError('FPG_NON_FINITE_RESULT', 'Non-finite operand in modulo operation.');
  }
  if (b === 0) {
    throw new FpgRuntimeError('FPG_MODULO_BY_ZERO', 'Modulo by zero is undefined.');
  }
  const absB = Math.abs(b);
  let rem = a - absB * Math.floor(a / absB);
  if (
    Math.abs(rem) <= FPG11_TRIG_SINGULARITY_EPSILON ||
    Math.abs(rem - absB) <= FPG11_TRIG_SINGULARITY_EPSILON
  ) {
    rem = 0;
  }
  return assertFiniteResult(rem, 'modulo operation');
}

interface NormalizedEvalMaps {
  values: Map<string, number>;
  units: Map<string, FpgUnitResolutionStatus>;
  angleUnit?: FpgAngleUnit;
}

function buildNormalizedEvalMaps(context: FpgEvalContext): NormalizedEvalMaps {
  const values = new Map<string, number>();
  const units = new Map<string, FpgUnitResolutionStatus>();

  // 1. Seed unit metadata from v1.2.0 Variables rows first
  if (Array.isArray(context.v120Variables)) {
    for (const v of context.v120Variables) {
      const exactKey = String(v.symbol_latex || '').trim();
      const normKey = normalizeLatexSymbolToFpgIdentifier(exactKey);
      const parsedUnit = parseAngleUnitMetadata(v.units);
      if (exactKey) units.set(exactKey, parsedUnit);
      if (normKey) units.set(normKey, parsedUnit);
    }
  }

  // 2. Overlay explicit variableUnits from context
  if (context.variableUnits) {
    for (const [key, rawUnit] of Object.entries(context.variableUnits)) {
      const parsedUnit = parseAngleUnitMetadata(rawUnit);
      units.set(key, parsedUnit);
      const normKey = normalizeLatexSymbolToFpgIdentifier(key);
      if (normKey) units.set(normKey, parsedUnit);
    }
  }

  // 3. Populate variable numeric bindings (both exact and normalized keys)
  for (const [key, val] of Object.entries(context.variables || {})) {
    values.set(key, val);
    const normKey = normalizeLatexSymbolToFpgIdentifier(key);
    if (normKey && !values.has(normKey)) {
      values.set(normKey, val);
    }
  }

  return {
    values,
    units,
    angleUnit: context.angleUnit,
  };
}

function resolveIdentifierValue(name: string, maps: NormalizedEvalMaps): number {
  if (maps.values.has(name)) {
    const val = maps.values.get(name)!;
    return assertFiniteResult(val, `variable '${name}' lookup`);
  }
  const norm = normalizeLatexSymbolToFpgIdentifier(name);
  if (norm && maps.values.has(norm)) {
    const val = maps.values.get(norm)!;
    return assertFiniteResult(val, `variable '${name}' lookup`);
  }
  // Standard mathematical constant pi (only if not shadowed in variables)
  if (name === 'pi') {
    return Math.PI;
  }
  throw new FpgRuntimeError(
    'FPG_UNDEFINED_VARIABLE',
    `Undefined variable '${name}' in FPG-1.1 evaluation context.`
  );
}

/**
 * Deterministically resolves the angle unit ('rad' or 'deg') for a trig call argument.
 * NEVER silently defaults to radians or degrees when ambiguous.
 */
export function resolveTrigArgumentAngleUnit(
  argAst: FpgArithAst,
  maps: NormalizedEvalMaps
): FpgAngleUnit {
  const directIdents = new Set<string>();
  collectDirectAngleIdentifiers(argAst, directIdents);

  const discoveredUnits = new Set<FpgAngleUnit>();
  let hasExplicitAmbiguousVar = false;

  for (const ident of directIdents) {
    // Built-in pi constant does not conflict with explicit angle units
    if (ident === 'pi' && !maps.units.has('pi')) {
      continue;
    }
    const status =
      maps.units.get(ident) ??
      maps.units.get(normalizeLatexSymbolToFpgIdentifier(ident)) ??
      'unspecified';

    if (status === 'rad' || status === 'deg') {
      discoveredUnits.add(status);
    } else if (status === 'ambiguous') {
      hasExplicitAmbiguousVar = true;
    }
  }

  if (discoveredUnits.size > 1) {
    throw new FpgRuntimeError(
      'FPG_CONFLICTING_ANGLE_UNITS',
      `Conflicting angle units ('rad' and 'deg') inside trigonometric argument.`
    );
  }

  if (hasExplicitAmbiguousVar) {
    throw new FpgRuntimeError(
      'FPG_AMBIGUOUS_ANGLE_UNIT',
      `Trigonometric argument references a variable with an ambiguous or non-angle unit specification.`
    );
  }

  if (discoveredUnits.size === 1) {
    return Array.from(discoveredUnits)[0];
  }

  if (maps.angleUnit === 'rad' || maps.angleUnit === 'deg') {
    return maps.angleUnit;
  }

  throw new FpgRuntimeError(
    'FPG_AMBIGUOUS_ANGLE_UNIT',
    `Ambiguous angle unit for trigonometric function argument: declare variable units ('rad' or 'deg') or provide an explicit evaluation angleUnit.`
  );
}

function evaluateTrigValue(
  fn: 'sin' | 'cos' | 'tan',
  rawArg: number,
  unit: FpgAngleUnit
): number {
  const arg = assertFiniteResult(rawArg, `${fn}() argument`);

  if (unit === 'deg') {
    const dMod = euclideanModulo(arg, 360);

    // Singularity detection for tan at odd multiples of 90 degrees
    if (
      fn === 'tan' &&
      (Math.abs(dMod - 90) <= FPG11_TRIG_SINGULARITY_EPSILON ||
        Math.abs(dMod - 270) <= FPG11_TRIG_SINGULARITY_EPSILON)
    ) {
      throw new FpgRuntimeError(
        'FPG_TRIG_SINGULARITY',
        `tan(${arg} deg) is undefined (vertical asymptote at odd multiples of 90 deg).`
      );
    }

    // Exact landmark values eliminate IEEE-754 radian conversion drift
    if (fn === 'sin') {
      if (Math.abs(dMod) <= FPG11_TRIG_SINGULARITY_EPSILON || Math.abs(dMod - 180) <= FPG11_TRIG_SINGULARITY_EPSILON) return 0;
      if (Math.abs(dMod - 90) <= FPG11_TRIG_SINGULARITY_EPSILON) return 1;
      if (Math.abs(dMod - 270) <= FPG11_TRIG_SINGULARITY_EPSILON) return -1;
      if (Math.abs(dMod - 30) <= FPG11_TRIG_SINGULARITY_EPSILON || Math.abs(dMod - 150) <= FPG11_TRIG_SINGULARITY_EPSILON) return 0.5;
      if (Math.abs(dMod - 210) <= FPG11_TRIG_SINGULARITY_EPSILON || Math.abs(dMod - 330) <= FPG11_TRIG_SINGULARITY_EPSILON) return -0.5;
      return assertFiniteResult(Math.sin((dMod * Math.PI) / 180), 'sin(deg)');
    }

    if (fn === 'cos') {
      if (Math.abs(dMod) <= FPG11_TRIG_SINGULARITY_EPSILON) return 1;
      if (Math.abs(dMod - 180) <= FPG11_TRIG_SINGULARITY_EPSILON) return -1;
      if (Math.abs(dMod - 90) <= FPG11_TRIG_SINGULARITY_EPSILON || Math.abs(dMod - 270) <= FPG11_TRIG_SINGULARITY_EPSILON) return 0;
      if (Math.abs(dMod - 60) <= FPG11_TRIG_SINGULARITY_EPSILON || Math.abs(dMod - 300) <= FPG11_TRIG_SINGULARITY_EPSILON) return 0.5;
      if (Math.abs(dMod - 120) <= FPG11_TRIG_SINGULARITY_EPSILON || Math.abs(dMod - 240) <= FPG11_TRIG_SINGULARITY_EPSILON) return -0.5;
      return assertFiniteResult(Math.cos((dMod * Math.PI) / 180), 'cos(deg)');
    }

    // tan(deg)
    if (Math.abs(dMod) <= FPG11_TRIG_SINGULARITY_EPSILON || Math.abs(dMod - 180) <= FPG11_TRIG_SINGULARITY_EPSILON) return 0;
    if (Math.abs(dMod - 45) <= FPG11_TRIG_SINGULARITY_EPSILON || Math.abs(dMod - 225) <= FPG11_TRIG_SINGULARITY_EPSILON) return 1;
    if (Math.abs(dMod - 135) <= FPG11_TRIG_SINGULARITY_EPSILON || Math.abs(dMod - 315) <= FPG11_TRIG_SINGULARITY_EPSILON) return -1;

    const rad = (dMod * Math.PI) / 180;
    const cosVal = Math.cos(rad);
    if (Math.abs(cosVal) <= FPG11_TRIG_SINGULARITY_EPSILON) {
      throw new FpgRuntimeError(
        'FPG_TRIG_SINGULARITY',
        `tan(${arg} deg) is undefined (cos(${arg} deg) = 0).`
      );
    }
    return assertFiniteResult(Math.sin(rad) / cosVal, 'tan(deg)');
  }

  // Radian mode
  const halfPi = Math.PI / 2;
  const nearestK = Math.round(arg / halfPi);
  if (Math.abs(arg - nearestK * halfPi) <= FPG11_TRIG_SINGULARITY_EPSILON) {
    const kMod = ((nearestK % 4) + 4) % 4;
    if (fn === 'tan' && (kMod === 1 || kMod === 3)) {
      throw new FpgRuntimeError(
        'FPG_TRIG_SINGULARITY',
        `tan(${arg} rad) is undefined (vertical asymptote at odd multiples of pi/2).`
      );
    }
    if (fn === 'sin') {
      return kMod === 1 ? 1 : kMod === 3 ? -1 : 0;
    }
    if (fn === 'cos') {
      return kMod === 0 ? 1 : kMod === 2 ? -1 : 0;
    }
    return 0; // tan at 0 or pi
  }

  if (fn === 'sin') {
    return assertFiniteResult(Math.sin(arg), 'sin(rad)');
  }
  if (fn === 'cos') {
    return assertFiniteResult(Math.cos(arg), 'cos(rad)');
  }
  const cosVal = Math.cos(arg);
  if (Math.abs(cosVal) <= FPG11_TRIG_SINGULARITY_EPSILON) {
    throw new FpgRuntimeError(
      'FPG_TRIG_SINGULARITY',
      `tan(${arg} rad) is undefined (cos(${arg} rad) = 0).`
    );
  }
  return assertFiniteResult(Math.sin(arg) / cosVal, 'tan(rad)');
}

function evalArithNode(node: FpgArithAst, maps: NormalizedEvalMaps): number {
  switch (node.kind) {
    case 'number':
      return assertFiniteResult(node.value, 'numeric literal');
    case 'ident':
      return resolveIdentifierValue(node.name, maps);
    case 'unary_arith': {
      const v = evalArithNode(node.operand, maps);
      return assertFiniteResult(node.op === '-' ? -v : +v, `unary '${node.op}'`);
    }
    case 'binary_arith': {
      const left = evalArithNode(node.left, maps);
      const right = evalArithNode(node.right, maps);
      switch (node.op) {
        case '+':
          return assertFiniteResult(left + right, 'addition');
        case '-':
          return assertFiniteResult(left - right, 'subtraction');
        case '*':
          return assertFiniteResult(left * right, 'multiplication');
        case '/':
          if (right === 0) {
            throw new FpgRuntimeError('FPG_DIVISION_BY_ZERO', 'Division by zero is undefined.');
          }
          return assertFiniteResult(left / right, 'division');
        case '%':
          return euclideanModulo(left, right);
        case '^':
          return assertFiniteResult(Math.pow(left, right), 'exponentiation');
      }
      break;
    }
    case 'func_call': {
      const unit = resolveTrigArgumentAngleUnit(node.arg, maps);
      const argVal = evalArithNode(node.arg, maps);
      return evaluateTrigValue(node.name, argVal, unit);
    }
  }
  throw new FpgRuntimeError('FPG_SYNTAX_ERROR', 'Unsupported arithmetic AST node.');
}

function checkSetMembership(val: number, setName: string): boolean {
  const v = assertFiniteResult(val, `in_set(..., ${setName})`);
  const isInt = Math.abs(v - Math.round(v)) <= FPG11_INTEGER_EPSILON;
  switch (setName) {
    case 'REAL':
    case 'COMPLEX':
    case 'RATIONAL':
      return Number.isFinite(v);
    case 'INT':
    case 'INTEGER':
      return isInt;
    case 'NAT':
    case 'NATURAL':
      return isInt && Math.round(v) >= 1;
    case 'POS_REAL':
      return v > FPG11_COMPARISON_EPSILON;
    case 'NON_NEG_REAL':
      return v >= -FPG11_COMPARISON_EPSILON;
    case 'NON_ZERO_REAL':
      return Math.abs(v) > FPG11_COMPARISON_EPSILON;
    default:
      throw new FpgRuntimeError('FPG_INVALID_SET', `Unsupported set name '${setName}'.`);
  }
}

function evalBoolNode(node: FpgBoolAst, maps: NormalizedEvalMaps): boolean {
  switch (node.kind) {
    case 'binary_bool': {
      const left = evalBoolNode(node.left, maps);
      if (node.op === '&&') {
        // Deterministic left-to-right short-circuit prevents spurious errors on guarded domains
        return left ? evalBoolNode(node.right, maps) : false;
      }
      return left ? true : evalBoolNode(node.right, maps);
    }
    case 'not':
      return !evalBoolNode(node.operand, maps);
    case 'in_set': {
      const targetVal = evalArithNode(node.target, maps);
      return checkSetMembership(targetVal, node.setName);
    }
    case 'comparison': {
      const left = evalArithNode(node.left, maps);
      const right = evalArithNode(node.right, maps);
      const eps = FPG11_COMPARISON_EPSILON;
      switch (node.op) {
        case '==':
          return Math.abs(left - right) <= eps;
        case '!=':
          return Math.abs(left - right) > eps;
        case '<':
          return left < right - eps;
        case '<=':
          return left <= right + eps;
        case '>':
          return left > right + eps;
        case '>=':
          return left >= right - eps;
      }
    }
  }
}

export function evaluateFpg11Expression(
  exprOrAst: string | FpgBoolAst,
  context: FpgEvalContext
): FpgEvalResult {
  let ast: FpgBoolAst;
  if (typeof exprOrAst === 'string') {
    const parsed = parseFpg11Expression(exprOrAst);
    if (!parsed.valid || !parsed.ast) {
      return {
        ok: false,
        errorCode: parsed.errorCode || 'FPG_SYNTAX_ERROR',
        error: parsed.error || 'Invalid FPG-1.1 expression.',
      };
    }
    ast = parsed.ast;
  } else {
    ast = exprOrAst;
  }

  try {
    const maps = buildNormalizedEvalMaps(context);
    const value = evalBoolNode(ast, maps);
    return { ok: true, value };
  } catch (err) {
    if (err instanceof FpgRuntimeError) {
      return { ok: false, errorCode: err.code, error: err.message };
    }
    return {
      ok: false,
      errorCode: 'FPG_SYNTAX_ERROR',
      error: err instanceof Error ? err.message : 'Unknown FPG-1.1 evaluation error.',
    };
  }
}

export function evaluateFpg11Arith(
  exprOrAst: string | FpgArithAst,
  context: FpgEvalContext
): FpgArithEvalResult {
  let ast: FpgArithAst;
  if (typeof exprOrAst === 'string') {
    const parsed = parseFpg11ArithExpression(exprOrAst);
    if (!parsed.valid || !parsed.ast) {
      return {
        ok: false,
        errorCode: parsed.errorCode || 'FPG_SYNTAX_ERROR',
        error: parsed.error || 'Invalid FPG-1.1 arithmetic expression.',
      };
    }
    ast = parsed.ast;
  } else {
    ast = exprOrAst;
  }

  try {
    const maps = buildNormalizedEvalMaps(context);
    const value = evalArithNode(ast, maps);
    return { ok: true, value };
  } catch (err) {
    if (err instanceof FpgRuntimeError) {
      return { ok: false, errorCode: err.code, error: err.message };
    }
    return {
      ok: false,
      errorCode: 'FPG_SYNTAX_ERROR',
      error: err instanceof Error ? err.message : 'Unknown FPG-1.1 arithmetic evaluation error.',
    };
  }
}

/**
 * Inspects a parsed FPG-1.1 AST against formula `Variables` metadata to check whether
 * any trigonometric call has conflicting ('rad' vs 'deg') or unspecified/ambiguous angle units.
 */
export function auditTrigAngleUnitsInAst(
  ast: FpgBoolAst,
  v120Variables: FpgVariableMetadataLike[]
): {
  conflictingErrors: string[];
  ambiguousWarnings: string[];
} {
  const maps = buildNormalizedEvalMaps({ variables: {}, v120Variables });
  const conflictingErrors: string[] = [];
  const ambiguousWarnings: string[] = [];

  const visitArith = (node: FpgArithAst): void => {
    switch (node.kind) {
      case 'unary_arith':
        visitArith(node.operand);
        return;
      case 'binary_arith':
        visitArith(node.left);
        visitArith(node.right);
        return;
      case 'func_call': {
        try {
          resolveTrigArgumentAngleUnit(node.arg, maps);
        } catch (err) {
          if (err instanceof FpgRuntimeError) {
            if (err.code === 'FPG_CONFLICTING_ANGLE_UNITS') {
              conflictingErrors.push(`${node.name}(...): ${err.message}`);
            } else if (err.code === 'FPG_AMBIGUOUS_ANGLE_UNIT') {
              ambiguousWarnings.push(`${node.name}(...): ${err.message}`);
            }
          }
        }
        visitArith(node.arg);
        return;
      }
      default:
        return;
    }
  };

  const visitBool = (node: FpgBoolAst): void => {
    switch (node.kind) {
      case 'binary_bool':
        visitBool(node.left);
        visitBool(node.right);
        return;
      case 'not':
        visitBool(node.operand);
        return;
      case 'in_set':
        visitArith(node.target);
        return;
      case 'comparison':
        visitArith(node.left);
        visitArith(node.right);
        return;
    }
  };

  visitBool(ast);
  return { conflictingErrors, ambiguousWarnings };
}
