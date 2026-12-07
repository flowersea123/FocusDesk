import { isPrivateVisibleText } from '../../contracts/visible-topic.ts';

const standardOperators = new Set([
  'E', 'P', 'Pr', 'Var', 'Cov', 'Corr', 'SD', 'sin', 'cos', 'tan', 'exp',
  'ln', 'log', 'lim', 'min', 'max', 'det', 'tr', 'dim', 'rank', 'sqrt',
]);
const relation = /(?:=|[≈≠≤≥∝≡<>])/u;
const arithmetic = /[+\-−×÷·*/^√∑∏∫∂∇∪∩±]/u;
const symbols = /^[A-Za-z\p{Script=Greek}\p{M}\p{N}\s+\-−×÷·*/^_=≈≠≤≥∝≡<>√∑Σ∏∫∂∇∞∪∩±|.,()[\]]+$/u;

/** A quotation of a single on-screen formula. The caller verifies the source
 * pane and nearby prose. Normalization is for validation only. */
export function visibleMathRelation(value: string): string | undefined {
  const original = value.trim();
  if (!original || original.length > 120 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value) || isPrivateVisibleText(original)) return;
  const text = original.normalize('NFKC');
  if (!symbols.test(text) || /(?:==|=>|<=|>=|!=|\/\/|\/\*|\*\/|\.\.|--|\+\+|\d{5,}|[+\-−×÷·*/^_=≈≤≥∝<>,]$)/u.test(text)) return;
  // A prose label, code identifier or secret is never a mathematical variable.
  const names = text.match(/[A-Za-z]+/gu) ?? [];
  if (names.some(name => name.length > 2 && !standardOperators.has(name))) return;
  if (!/[A-Za-z\p{Script=Greek}∂∇]/u.test(text)) return;

  const closers: string[] = [];
  for (const char of text) {
    if (char === '(' || char === '[') closers.push(char === '(' ? ')' : ']');
    if ((char === ')' || char === ']') && char !== closers.pop()) return;
  }
  if (closers.length || /[[(]\s*[\])]/u.test(text)) return;
  const parts = text.split(relation);
  if (parts.length > 1) {
    if (parts.some(part => !part.trim())) return;
    // Single scalar assignments such as x=123 are ambiguous outside a proof.
    if (arithmetic.test(text) || /[⁰¹²³⁴⁵⁶⁷⁸⁹≈≠≤≥∝≡]/u.test(original) ||
        /[A-Za-z]+\s*[[(]/u.test(text)) return original;
    return;
  }
  const call = /^([A-Za-z]+)\s*[[(](.+)[\])]$/u.exec(text);
  if (call && standardOperators.has(call[1]) && /[A-Za-z\p{Script=Greek}]/u.test(call[2])) return original;
}
