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
  s = s.replace(/\\(?:text|mathrm)\{([^{}]*)\}/g, '<span style="font-family:Inter,sans-serif;font-style:normal;">$1</span>');
  s = s.replace(/\\mathbf\{([^{}]*)\}/g, '<strong>$1</strong>');
  s = s.replace(/\\bar\{([^{}]*)\}/g, '<span style="text-decoration:overline;">$1</span>');
  for (let i = 0; i < 2; i++) {
    s = s.replace(
      /\\sqrt\{([^{}]*)\}/g,
      '<span class="m-sqrt"><span class="m-sqrt-rad">√</span><span class="m-sqrt-body">$1</span></span>'
    );
  }
  for (let i = 0; i < 2; i++) {
    s = s.replace(
      /\\frac\{([^{}]*)\}\{([^{}]*)\}/g,
      '<span class="m-frac"><span class="m-num">$1</span><span class="m-den">$2</span></span>'
    );
  }
  for (let i = 0; i < 2; i++) {
    s = s.replace(/\^\{([^{}]*)\}/g, '<sup>$1</sup>');
    s = s.replace(/_\{([^{}]*)\}/g, '<sub>$1</sub>');
  }
  s = s.replace(/\^([a-zA-Z0-9+\-\\pi\\theta\\infty])/g, '<sup>$1</sup>');
  s = s.replace(/_([a-zA-Z0-9+\-])/g, '<sub>$1</sub>');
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
    '\\\\infty': '∞',
    '\\\\cup': '∪',
    '\\\\cap': '∩',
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
    '\\\\wedge': '∧',
    '\\\\vee': '∨',
    '\\\\Rightarrow': '⇒',
    '\\\\implies': '⇒',
    '\\\\Leftrightarrow': '⇔',
    '\\\\iff': '⇔',
    '\\\\to': '→',
    '\\\\notin': '∉',
    '\\\\in': '∈',
    '\\\\subseteq': '⊆',
    '\\\\subset': '⊂',
    '\\\\forall': '∀',
    '\\\\exists': '∃',
    '\\\\partial': '∂',
    '\\\\int': '∫',
    '\\\\sum': '∑',
    '\\\\prod': '∏',
    '\\\\dots': '…',
    '\\\\ldots': '…',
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
    s = s.replace(new RegExp(k, 'g'), v);
  }
  s = s.replace(/[{}]/g, '');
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

export function formatTextWithMath(text: string): string {
  if (!text) return '';
  const raw = String(text);
  if (raw.includes('$')) {
    const parts = raw.split(/\$([^$]+)\$/g);
    return parts
      .map((part, idx) => (idx % 2 === 1 ? renderMath(part.trim(), false) : formatTextWithMath(part)))
      .join('');
  }
  let t = escapeHtml(raw);
  t = t
    .replace(/\\mathbb\{R\}/g, 'ℝ')
    .replace(/\\mathbb\{N\}/g, 'ℕ')
    .replace(/\\mathbb\{C\}/g, 'ℂ')
    .replace(/\\mathbb\{Z\}/g, 'ℤ');
  t = t.replace(/\\cup/g, '∪').replace(/\\cap/g, '∩').replace(/\\phi/g, 'ϕ').replace(/\\Delta/g, 'Δ');
  t = t.replace(/\\alpha/g, 'α').replace(/\\beta/g, 'β').replace(/\\gamma/g, 'γ').replace(/\\theta/g, 'θ');
  t = t.replace(/\\omega/g, 'ω').replace(/\\pi/g, 'π').replace(/\\Pi/g, 'Π').replace(/\\sigma/g, 'σ').replace(/\\lambda/g, 'λ');
  t = t
    .replace(/\\infty/g, '∞')
    .replace(/\\pm/g, '±')
    .replace(/\\leq/g, '≤')
    .replace(/\\le/g, '≤')
    .replace(/\\geq/g, '≥')
    .replace(/\\ge/g, '≥')
    .replace(/\\neq/g, '≠')
    .replace(/\\ne/g, '≠');
  t = t.replace(/\\implies/g, '⇒').replace(/\\Rightarrow/g, '⇒').replace(/\\iff/g, '⇔').replace(/\\Leftrightarrow/g, '⇔');
  t = t.replace(/\\forall/g, '∀').replace(/\\exists/g, '∃').replace(/\\equiv/g, '≡').replace(/\\approx/g, '≈').replace(/\\times/g, '×').replace(/\\cdot/g, '·');
  t = t.replace(/\\to/g, '→').replace(/\\notin/g, '∉').replace(/\\in/g, '∈').replace(/\\subseteq/g, '⊆').replace(/\\subset/g, '⊂').replace(/\\triangle/g, '△');
  t = t.replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '($1/$2)');
  t = t.replace(/\\mathbf\{([^{}]*)\}/g, '<strong>$1</strong>');
  t = t.replace(/\\text\{([^{}]*)\}/g, '$1');
  t = t.replace(/\^\\circ/g, '°').replace(/\^\circ/g, '°').replace(/\^2/g, '²').replace(/\^3/g, '³').replace(/\^n/g, 'ⁿ');
  t = t.replace(/_1/g, '₁').replace(/_2/g, '₂').replace(/_3/g, '₃').replace(/_i/g, 'ᵢ').replace(/_n/g, 'ₙ').replace(/_0/g, '₀');
  return t;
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
