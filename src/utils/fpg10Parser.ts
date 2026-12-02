/**
 * Formal Recursive-Descent Parser & Validator for FPG-1.0
 * (Formulingo Predicate Grammar v1.0)
 *
 * Used for FormulaConstraints.machine_expression and DistractorRules.constraint_guard_expr.
 */

export const FPG10_ALLOWED_PREDICATE_FUNCTIONS = new Set<string>(['in_set']);

export const FPG10_ALLOWED_SET_NAMES = new Set<string>([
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

const RESERVED_DISALLOWED_KEYWORDS = new Set<string>(['and', 'or', 'not', 'in', 'true', 'false']);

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
  | { kind: 'comparison'; op: '==' | '!=' | '<' | '<=' | '>' | '>='; left: FpgArithAst; right: FpgArithAst }
  | { kind: 'in_set'; target: FpgArithAst; setName: string };

export type FpgArithAst =
  | { kind: 'number'; raw: string; value: number }
  | { kind: 'ident'; name: string }
  | { kind: 'unary_arith'; op: '+' | '-'; operand: FpgArithAst }
  | { kind: 'binary_arith'; op: '+' | '-' | '*' | '/' | '^'; left: FpgArithAst; right: FpgArithAst };

export interface FpgParseResult {
  valid: boolean;
  ast?: FpgBoolAst;
  identifiers: string[];
  error?: string;
  errorCode?:
    | 'FPG_EMPTY'
    | 'FPG_LEX_ERROR'
    | 'FPG_DISALLOWED_OPERATOR'
    | 'FPG_UNKNOWN_FUNCTION'
    | 'FPG_INVALID_SET'
    | 'FPG_SYNTAX_ERROR'
    | 'FPG_UNBALANCED_PARENS';
  position?: number;
}

class FpgSyntaxError extends Error {
  code: NonNullable<FpgParseResult['errorCode']>;
  position: number;

  constructor(code: NonNullable<FpgParseResult['errorCode']>, message: string, position: number) {
    super(message);
    this.code = code;
    this.position = position;
  }
}

export function tokenizeFpg10(input: string): FpgToken[] {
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
        `Single '=' is not allowed in FPG-1.0 at position ${i}; use '==' for equality.`,
        i
      );
    }
    if (ch === '&') {
      throw new FpgSyntaxError(
        'FPG_DISALLOWED_OPERATOR',
        `Single '&' is not allowed in FPG-1.0 at position ${i}; use '&&'.`,
        i
      );
    }
    if (ch === '|') {
      throw new FpgSyntaxError(
        'FPG_DISALLOWED_OPERATOR',
        `Single '|' is not allowed in FPG-1.0 at position ${i}; use '||'.`,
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

    if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < len && /[0-9]/.test(input[i + 1]))) {
      const start = i;
      let hasDot = false;
      while (i < len && (/[0-9]/.test(input[i]) || (!hasDot && input[i] === '.'))) {
        if (input[i] === '.') hasDot = true;
        i++;
      }
      if (i < len && (input[i] === 'e' || input[i] === 'E')) {
        const expStart = i;
        i++;
        if (i < len && (input[i] === '+' || input[i] === '-')) i++;
        if (i < len && /[0-9]/.test(input[i])) {
          while (i < len && /[0-9]/.test(input[i])) i++;
        } else {
          i = expStart;
        }
      }
      tokens.push({ type: 'NUMBER', value: input.slice(start, i), position: start });
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < len && /[A-Za-z0-9_]/.test(input[i])) {
        i++;
      }
      const raw = input.slice(start, i);
      const lower = raw.toLowerCase();
      if (RESERVED_DISALLOWED_KEYWORDS.has(lower)) {
        throw new FpgSyntaxError(
          'FPG_DISALLOWED_OPERATOR',
          `Disallowed keyword '${raw}' at position ${start}; FPG-1.0 uses symbolic operators (&&, ||, !, ==, !=, <, <=, >, >=, in_set).`,
          start
        );
      }
      tokens.push({ type: 'IDENT', value: raw, position: start });
      continue;
    }

    throw new FpgSyntaxError(
      'FPG_LEX_ERROR',
      `Unexpected character '${ch}' in FPG-1.0 expression at position ${i}.`,
      i
    );
  }

  tokens.push({ type: 'EOF', value: '', position: len });
  return tokens;
}

class Fpg10RecursiveParser {
  private tokens: FpgToken[];
  private cursor = 0;
  public identifiers = new Set<string>();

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
    code: NonNullable<FpgParseResult['errorCode']> = 'FPG_SYNTAX_ERROR'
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

  public parse(): FpgBoolAst {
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
          (t.type === 'IDENT' && FPG10_ALLOWED_PREDICATE_FUNCTIONS.has(t.value))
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

    if (tok.type === 'IDENT' && this.peek(1).type === 'LPAREN') {
      return this.parsePredicateCall();
    }

    return this.parseComparison();
  }

  private parsePredicateCall(): FpgBoolAst {
    const fnTok = this.consume();
    if (!FPG10_ALLOWED_PREDICATE_FUNCTIONS.has(fnTok.value)) {
      throw new FpgSyntaxError(
        'FPG_UNKNOWN_FUNCTION',
        `Undocumented function '${fnTok.value}(...)' at position ${fnTok.position}. Only 'in_set(expr, SET)' is permitted in FPG-1.0.`,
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
    if (!FPG10_ALLOWED_SET_NAMES.has(setTok.value)) {
      throw new FpgSyntaxError(
        'FPG_INVALID_SET',
        `Unsupported set name '${setTok.value}' in 'in_set' at position ${setTok.position}. Allowed sets: ${Array.from(FPG10_ALLOWED_SET_NAMES).join(', ')}.`,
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
    while (this.peek().type === 'STAR' || this.peek().type === 'SLASH') {
      const op = this.consume().value as '*' | '/';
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
        throw new FpgSyntaxError(
          'FPG_UNKNOWN_FUNCTION',
          `Undocumented function '${tok.value}(...)' at position ${tok.position}. FPG-1.0 does not permit arbitrary function calls.`,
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
      this.expect('RPAREN', `Expected closing ')' in arithmetic expression`, 'FPG_UNBALANCED_PARENS');
      return inner;
    }

    throw new FpgSyntaxError(
      'FPG_SYNTAX_ERROR',
      `Unexpected token '${tok.value || 'EOF'}' at position ${tok.position}.`,
      tok.position
    );
  }
}

export function parseFpg10Expression(expression: string): FpgParseResult {
  const trimmed = String(expression ?? '').trim();
  if (!trimmed) {
    return {
      valid: false,
      identifiers: [],
      errorCode: 'FPG_EMPTY',
      error: 'FPG-1.0 expression is empty.',
      position: 0,
    };
  }

  try {
    const tokens = tokenizeFpg10(trimmed);
    const parser = new Fpg10RecursiveParser(tokens);
    const ast = parser.parse();
    return {
      valid: true,
      ast,
      identifiers: Array.from(parser.identifiers),
    };
  } catch (err) {
    if (err instanceof FpgSyntaxError) {
      return {
        valid: false,
        identifiers: [],
        errorCode: err.code,
        error: err.message,
        position: err.position,
      };
    }
    return {
      valid: false,
      identifiers: [],
      errorCode: 'FPG_SYNTAX_ERROR',
      error: err instanceof Error ? err.message : 'Unknown FPG-1.0 parser error',
      position: 0,
    };
  }
}
