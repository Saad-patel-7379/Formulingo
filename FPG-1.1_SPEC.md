# FPG-1.1 Specification (Formulingo Predicate Grammar v1.1)

**Grammar Version:** `1.1`  
**Backward Compatibility:** Strict superset of `FPG-1.0`  
**Relational Workbook Schema Version:** `v1.2.0` (unchanged; grammar versioning is intentionally decoupled from database schema versioning)  
**Authoritative Contract:** Shared specification for Formulingo (TypeScript) and the Formulingo Python database validator.

---

## 1. Purpose & Scope

FPG-1.1 defines the formal syntax, static validation rules, and deterministic safe numerical evaluation semantics for boolean predicate expressions stored in:

- `FormulaConstraints.machine_expression`
- `DistractorRules.constraint_guard_expr`

FPG-1.1 extends FPG-1.0 with three strictly backward-compatible capabilities while preserving every FPG-1.0 rule and rejection guarantee:

1. **Native trigonometric functions**: `sin(x)`, `cos(x)`, and `tan(x)` with deterministic unit-aware evaluation (`rad` vs `deg`) and explicit singularity handling.
2. **Modulo arithmetic operator**: `%` with standard multiplicative precedence and mathematically consistent **Euclidean modulo** semantics.
3. **Prime notation in identifiers**: apostrophe-based prime notation such as `a'`, `a''`, `a'_n`, `a''_n`, `a_n'`, and `x'_12`, while continuing to reject quoted strings and malformed apostrophe tokens.

Implementations **MUST NOT** use `eval`, `Function`, `exec`, or arbitrary host-language expression execution. All parsing and evaluation MUST be performed over an explicit AST.

---

## 2. Lexical Grammar

Whitespace characters (`' '`, `'\t'`, `'\r'`, `'\n'`) separate tokens and are otherwise ignored.

### 2.1 Tokens

| Token | Pattern / Literal | Notes |
| --- | --- | --- |
| `NUMBER` | `([0-9]+(\.[0-9]+)?\|\.[0-9]+)([eE][+-]?[0-9]+)?` | Finite IEEE-754 double. Malformed forms like `1e+` or `1.2.3` MUST fail with `FPG_LEX_ERROR`. |
| `IDENT` | `[A-Za-z_][A-Za-z0-9_]*('+(?:_[A-Za-z0-9_]+)?)*` | Supports standard identifiers and prime notation (Section 2.2). |
| `OR` | `\|\|` | Logical OR (short-circuit). |
| `AND` | `&&` | Logical AND (short-circuit). |
| `NOT` | `!` | Logical NOT. |
| `COMP` | `==`, `!=`, `<=`, `>=`, `<`, `>` | Relational comparison operators. |
| `PLUS` / `MINUS` | `+`, `-` | Unary and binary addition/subtraction. |
| `STAR` / `SLASH` / `PERCENT` | `*`, `/`, `%` | Multiplication, division, Euclidean modulo. |
| `CARET` | `^` | Exponentiation. |
| `LPAREN` / `RPAREN` / `COMMA` | `(`, `)`, `,` | Grouping and argument separation. |

### 2.2 Prime Notation Identifier Rules

An identifier MUST start with `[A-Za-z_]` and may include one or more ASCII apostrophes (`'`, U+0027) representing prime derivatives or transformed variables, optionally followed by an underscore-delimited subscript:

```regex
^[A-Za-z_][A-Za-z0-9_]*('+(?:_[A-Za-z0-9_]+)?)*$
```

- **Valid examples**: `a`, `x_1`, `a'`, `a''`, `a'_n`, `a''_n`, `a_n'`, `x'_12`, `y''_0`, `theta`
- **Invalid examples (MUST be rejected)**:
  - `'a'`, `'0'`, `'REAL'`, `''` — leading apostrophe / quoted literal -> `FPG_LEX_ERROR`
  - `a'b` — alphanumeric character immediately after `'` without `_` -> tokenizes as `IDENT("a'")` followed by `IDENT("b")`, rejected by parser as `FPG_SYNTAX_ERROR` (no implicit multiplication)
  - `a′_n` — Unicode prime (U+2032) -> `FPG_LEX_ERROR` (must be normalized upstream to ASCII `'`)
  - `1x` — digit followed by identifier -> `FPG_SYNTAX_ERROR`

### 2.3 Canonical LaTeX Symbol Normalization

When matching `Variables.symbol_latex` or `FormulaConstraints.target_symbol_latex` against FPG-1.1 identifiers:

1. Trim surrounding whitespace and `$` delimiters.
2. Convert `\prime` and `\prime\prime` forms (`^{\prime}`, `^{\prime\prime}`, `\prime`) to ASCII `'` / `''`.
3. Convert Unicode prime (`′`, U+2032) to `'` and double prime (`″`, U+2033) to `''`.
4. Unwrap brace-wrapped subscripts: `_{n}` -> `_n`, `_{12}` -> `_12`.
5. Strip leading LaTeX backslash on Greek/named symbols (e.g., `\theta` -> `theta`, `\alpha_1` -> `alpha_1`).
6. Collapse whitespace.

Examples:
- `a'_{n}` -> `a'_n`
- `a^{\prime}_n` -> `a'_n`
- `a^{\prime\prime}_{n}` -> `a''_n`
- `x_{1}` -> `x_1`
- `\theta` -> `theta`

### 2.4 Explicitly Disallowed Keywords & Operators

To prevent silent semantic bugs from English or single-character C/SQL operators, the lexer MUST reject the following with `FPG_DISALLOWED_OPERATOR`:

- Case-insensitive reserved words: `and`, `or`, `not`, `in`, `true`, `false`
- Single `=` (must use `==`)
- Single `&` (must use `&&`)
- Single `|` (must use `||`)

---

## 3. Formal EBNF Grammar

```ebnf
bool_expr      := or_expr EOF ;

or_expr        := and_expr ( "||" and_expr )* ;
and_expr       := unary_bool ( "&&" unary_bool )* ;
unary_bool     := "!" unary_bool
                | primary_bool ;

primary_bool   := "(" bool_expr ")"
                | predicate_call
                | comparison ;

predicate_call := "in_set" "(" arith_expr "," SET_NAME ")" ;

comparison     := arith_expr COMP_OP arith_expr ;
COMP_OP        := "==" | "!=" | "<" | "<=" | ">" | ">=" ;

arith_expr     := add_expr ;
add_expr       := mul_expr ( ( "+" | "-" ) mul_expr )* ;
mul_expr       := pow_expr ( ( "*" | "/" | "%" ) pow_expr )* ;
pow_expr       := unary_arith ( "^" pow_expr )? ;
unary_arith    := ( "+" | "-" ) unary_arith
                | primary_arith ;

primary_arith  := NUMBER
                | trig_call
                | IDENT
                | "(" arith_expr ")" ;

trig_call      := ( "sin" | "cos" | "tan" ) "(" arith_expr ")" ;
```

### 3.1 Precedence & Associativity (Highest to Lowest)

| Precedence | Construct | Associativity |
| --- | --- | --- |
| 1 (highest) | `( expr )`, `sin(x)`, `cos(x)`, `tan(x)` | — |
| 2 | Unary `+`, `-` | Right-to-left |
| 3 | `^` (exponentiation) | Right-to-left |
| 4 | `*`, `/`, `%` | Left-to-right |
| 5 | `+`, `-` | Left-to-right |
| 6 | `==`, `!=`, `<`, `<=`, `>`, `>=`, `in_set(x, SET)` | Non-associative (chained comparisons forbidden) |
| 7 | `!` | Right-to-left |
| 8 | `&&` | Left-to-right (short-circuit) |
| 9 (lowest) | `\|\|` | Left-to-right (short-circuit) |

**Notes:**
- `%` has the exact same precedence as `*` and `/`, and is left-associative:
  - `1 + 7 % 4 == 4` parses as `1 + (7 % 4) == 4`
  - `20 / 4 % 3 == 2` parses as `(20 / 4) % 3 == 2`
  - `10 % 4 * 2 == 4` parses as `(10 % 4) * 2 == 4`
  - `10 % 6 % 3 == 1` parses as `(10 % 6) % 3 == 1`
  - `2^3 % 5 == 3` parses as `(2^3) % 5 == 3`
- Function names are case-sensitive: `sin`, `cos`, `tan`, and `in_set` MUST be lowercase. Any other function name (e.g., `SIN`, `sec`, `log`, `eval`, `is_real`) MUST be rejected with `FPG_UNKNOWN_FUNCTION`.
- `sin`, `cos`, and `tan` MUST receive **exactly 1** arithmetic argument: 0 arguments (`sin()`) or >1 arguments (`cos(x, y)`) MUST fail with `FPG_INVALID_ARITY`. Passing a boolean predicate (`sin(x > 0)`) MUST fail with `FPG_SYNTAX_ERROR` / `FPG_UNBALANCED_PARENS`.
- Parenthesized arithmetic expressions followed by `%`, `*`, `/`, `+`, `-`, `^`, or a comparison operator (e.g., `(n + 1) % 2 == 0`) parse as arithmetic subexpressions inside `comparison`, not as grouped boolean expressions.

### 3.2 Allowed Set Names for `in_set(expr, SET_NAME)`

`SET_NAME` is case-sensitive and MUST be one of the 10 canonical sets:

`REAL`, `INT`, `INTEGER`, `NAT`, `NATURAL`, `COMPLEX`, `RATIONAL`, `POS_REAL`, `NON_NEG_REAL`, `NON_ZERO_REAL`

Any other set name MUST fail with `FPG_INVALID_SET`.

---

## 4. Safe Numerical Evaluation Semantics

### 4.1 Numerical Tolerances

| Constant | Value | Purpose |
| --- | --- | --- |
| `COMPARISON_EPSILON` | `1e-9` | Floating-point tolerance for `==`, `!=`, `<`, `<=`, `>`, `>=` |
| `INTEGER_EPSILON` | `1e-9` | Tolerance for `INT`/`INTEGER`/`NAT`/`NATURAL` membership |
| `TRIG_SINGULARITY_EPSILON` | `1e-12` | Tolerance for `tan` asymptote rejection and exact trig landmarks |

### 4.2 Variable Lookup & Built-In Constants

- Identifiers look up their finite numeric value in the evaluation context (`variables`), checking both exact and normalized prime/LaTeX keys.
- `pi` resolves to IEEE-754 `Math.PI` (`3.141592653589793`) unless explicitly overridden in `variables`.
- Missing identifiers MUST fail with `FPG_UNDEFINED_VARIABLE`.
- Any `NaN`, `+Infinity`, or `-Infinity` input or intermediate result MUST fail with `FPG_NON_FINITE_RESULT`.

### 4.3 Division & Exponentiation

- Division `a / b`: if `b == 0` -> MUST fail with `FPG_DIVISION_BY_ZERO`.
- Exponentiation `a ^ b`: computed as `a ** b`; if non-finite (e.g., `(-1)^0.5` -> `NaN`, `10^1000` -> `Infinity`, `0^(-1)` -> `Infinity`) -> MUST fail with `FPG_NON_FINITE_RESULT`.

### 4.4 Modulo Semantics (Euclidean Modulo)

FPG-1.1 defines `%` using **mathematical Euclidean modulo** so remainder parity predicates work consistently across positive, zero, and negative integers (matching mathematical convention and Python `%` for positive divisors):

$$a \bmod b = a - |b| \cdot \left\lfloor \frac{a}{|b|} \right\rfloor \quad \text{with } 0 \le (a \bmod b) < |b|$$

- If `b == 0` -> MUST fail with `FPG_MODULO_BY_ZERO`.
- Floating-point boundary snapping: if $|r| \le 10^{-12}$ or $|r - |b|| \le 10^{-12}$, snap $r = 0$.
- Canonical examples:
  - `7 % 3 = 1`
  - `(-3) % 2 = 1` (so `n % 2 == 1` is `true` for **every** odd integer `..., -3, -1, 1, 3, ...`)
  - `(-2) % 2 = 0` (so `n % 2 == 0` is `true` for **every** even integer `..., -4, -2, 0, 2, 4, ...`)
  - `(-7) % 3 = 2`
  - `7 % (-3) = 1`
  - `(-7) % (-3) = 2`

> **Python Validator Note:** In Python, `a % b` uses floored modulo (which equals Euclidean modulo for all `b > 0`, but differs when `b < 0` because Python returns a negative remainder). To match FPG-1.1 for ALL `b != 0` including negative divisors, Python MUST compute:
> ```python
> abs_b = abs(b)
> rem = a - abs_b * math.floor(a / abs_b)
> if abs(rem) <= 1e-12 or abs(rem - abs_b) <= 1e-12:
>     rem = 0.0
> ```

### 4.5 Trigonometric Functions & Deterministic Angle-Unit Convention

FPG-1.1 supports `sin(x)`, `cos(x)`, and `tan(x)` in either `'rad'` (radians) or `'deg'` (degrees), and **NEVER silently guesses an ambiguous angle unit**.

#### Unit Classification of `Variables.units` Metadata

| Metadata Value (trimmed, case-insensitive) | Classification |
| --- | --- |
| `rad`, `radian`, `radians`, `rad.` | `'rad'` |
| `deg`, `degree`, `degrees`, `deg.`, `°`, `\circ`, `^{\circ}` | `'deg'` |
| `""`, `none`, `n/a`, `na`, `-`, `unitless`, `dimensionless`, `1` | `'unspecified'` / `'dimensionless'` |
| Any other non-angle physical unit (e.g., `m`, `s`, `kg`, `Hz`) or mixed/unclear text | `'ambiguous'` |

#### Deterministic Angle-Unit Resolution Algorithm (Per Trig Call)

For each `sin(arg)`, `cos(arg)`, `tan(arg)`:

1. Collect all **direct** identifiers inside `arg` (stopping before descending into nested trig calls, because the output of an inner `sin(...)`/`cos(...)`/`tan(...)` is a dimensionless ratio, not an angle variable).
2. Look up the classified unit of each direct identifier (ignoring built-in `pi` unless explicitly annotated in `variableUnits`).
3. If both `'rad'` and `'deg'` appear among direct identifiers -> **FAIL** with `FPG_CONFLICTING_ANGLE_UNITS`.
4. If any direct identifier has classification `'ambiguous'` -> **FAIL** with `FPG_AMBIGUOUS_ANGLE_UNIT`.
5. If exactly one angle unit (`'rad'` or `'deg'`) is discovered from direct identifiers -> use that unit.
6. Otherwise, if the caller explicitly supplied `context.angleUnit` (`'rad'` or `'deg'`) -> use `context.angleUnit`.
7. Otherwise -> **FAIL** with `FPG_AMBIGUOUS_ANGLE_UNIT`.

#### Import-Time vs Runtime Policy for Angle Units

- **Workbook Importer (Static Validation):**
  - Conflicting angle units inside a trig call (`'rad'` + `'deg'`) -> **blocking validation ERROR** (`FPG_CONFLICTING_ANGLE_UNITS`).
  - Trig expression whose variables lack explicit `'rad'`/`'deg'` metadata in `Variables.units` -> **advisory validation WARNING** (`FPG_AMBIGUOUS_ANGLE_UNIT`), allowing legacy/unannotated workbooks to be audited while warning content authors.
- **Numerical Evaluator (Runtime Evaluation):**
  - Both conflicting units and unspecified/ambiguous units **ALWAYS FAIL** deterministically (`FPG_CONFLICTING_ANGLE_UNITS` / `FPG_AMBIGUOUS_ANGLE_UNIT`). Never silently assume radians or degrees.

#### Singularities & Landmark Precision

- **`tan` singularities**:
  - In `'deg'` mode: if `euclideanModulo(x, 360)` is within `1e-12` of `90` or `270` -> **FAIL** with `FPG_TRIG_SINGULARITY`.
  - In `'rad'` mode: if `x` is within `1e-12` of `(2k + 1) * pi / 2` (or `|cos(x)| <= 1e-12`) -> **FAIL** with `FPG_TRIG_SINGULARITY`.
- **Exact landmarks**:
  - Degree multiples of `0, 30, 45, 60, 90, 120, 135, 150, 180, 210, 225, 240, 270, 300, 315, 330` and radian multiples of `k * pi / 2` return exact values (`0`, `±0.5`, `±1`) to prevent floating-point drift on predicates like `sin(pi) == 0` or `cos(90) == 0`.

### 4.6 Comparisons & Logical Short-Circuiting

- Comparisons use `EPS = 1e-9`:
  - `a == b`: `|a - b| <= EPS`
  - `a != b`: `|a - b| > EPS`
  - `a < b`: `a < b - EPS`
  - `a <= b`: `a <= b + EPS`
  - `a > b`: `a > b + EPS`
  - `a >= b`: `a >= b - EPS`
- Logical `&&` and `||` **MUST short-circuit left-to-right**:
  - If the LHS of `&&` evaluates to `false`, the RHS is **not evaluated** (e.g., `a != 0 && b / a > 1` with `a = 0` evaluates cleanly to `false`; `cos(theta) != 0 && tan(theta) > 0` with `theta = 90 deg` evaluates cleanly to `false` without raising `FPG_TRIG_SINGULARITY`).
  - If the LHS of `||` evaluates to `true`, the RHS is **not evaluated**.

### 4.7 `in_set(expr, SET_NAME)` Semantics

Evaluates `v = eval(expr)` (finite real number) and returns:

| Set Name | Condition |
| --- | --- |
| `REAL`, `COMPLEX`, `RATIONAL` | `Number.isFinite(v)` |
| `INT`, `INTEGER` | `|v - round(v)| <= 1e-9` |
| `NAT`, `NATURAL` | `|v - round(v)| <= 1e-9 && round(v) >= 1` |
| `POS_REAL` | `v > 1e-9` |
| `NON_NEG_REAL` | `v >= -1e-9` |
| `NON_ZERO_REAL` | `|v| > 1e-9` |

---

## 5. Standard Error Code Catalog

| Error Code | Phase | Meaning |
| --- | --- | --- |
| `FPG_EMPTY` | Parse | Expression is empty or whitespace-only. |
| `FPG_LEX_ERROR` | Lex | Invalid character, malformed number, or invalid/leading apostrophe token. |
| `FPG_DISALLOWED_OPERATOR` | Lex | Disallowed keyword (`and`/`or`/`not`/`in`/`true`/`false`) or single `=`/`&`/`\|`. |
| `FPG_UNKNOWN_FUNCTION` | Parse | Function call not in `{in_set, sin, cos, tan}` (case-sensitive). |
| `FPG_INVALID_ARITY` | Parse | Wrong argument count (`sin`/`cos`/`tan` require 1 arg; `in_set` requires 2 args). |
| `FPG_INVALID_SET` | Parse | `in_set` second argument is not one of the 10 allowed set names. |
| `FPG_UNBALANCED_PARENS` | Parse | Missing closing `)` or stray unmatched `)`. |
| `FPG_SYNTAX_ERROR` | Parse | General grammar violation (e.g., missing comparison operator, chained comparisons, implicit multiplication `2x` / `a'b`). |
| `FPG_UNDEFINED_VARIABLE` | Eval | Identifier missing from evaluation bindings (and not `pi`). |
| `FPG_DIVISION_BY_ZERO` | Eval | Division by `0`. |
| `FPG_MODULO_BY_ZERO` | Eval | Modulo by `0`. |
| `FPG_TRIG_SINGULARITY` | Eval | `tan(x)` evaluated at vertical asymptote `(2k+1)*90 deg` or `(2k+1)*pi/2 rad`. |
| `FPG_AMBIGUOUS_ANGLE_UNIT` | Eval / Audit | Trig call has no explicit `'rad'`/`'deg'` unit or uses an ambiguous/non-angle unit. |
| `FPG_CONFLICTING_ANGLE_UNITS` | Eval / Audit | Trig call mixes `'rad'` and `'deg'` variables inside the same argument. |
| `FPG_NON_FINITE_RESULT` | Eval | Operation yielded `NaN` or `±Infinity`. |
