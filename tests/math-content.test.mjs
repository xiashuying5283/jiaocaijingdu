import test from 'node:test';
import assert from 'node:assert/strict';
import { protectMathSource, MATH_DELIMITERS } from '../src/shared/math-content.js';

test('all four delimiters survive Markdown protection with their LaTeX intact', () => {
  const formulas = ['$x_1$', '$$x^2=1$$', '\\(x_1+\\sqrt{3}\\)', '\\[\\frac{a}{b}\\]'];
  const protectedText = protectMathSource(formulas.join('\n\n'));
  assert.deepEqual(protectedText.formulas, formulas);
  assert.equal(MATH_DELIMITERS.length, 4);
  assert.doesNotMatch(protectedText.source, /sqrt|frac|x_1/);
});

test('multiline quoted display math loses Markdown quote prefixes inside the formula only', () => {
  const text = '> 原文\n> \\[\n> f=\\prod_{k=1}^n(X-x_k).\n> \\]\n> 下文';
  const result = protectMathSource(text);
  assert.deepEqual(result.formulas, ['\\[\nf=\\prod_{k=1}^n(X-x_k).\n\\]']);
  assert.match(result.source, /^> 原文\n> TEXTBOOKMATH0TOKEN\n> 下文$/);
  assert.deepEqual(protectMathSource('\\[\n>0\n\\]').formulas, ['\\[\n>0\n\\]']);
});

test('code samples, escaped currency and existing placeholder-like text remain literal', () => {
  const code = '~~~js\nconst x = "\\(x\\)";\n~~~';
  const literal = 'TEXTBOOKMATH0TOKEN';
  const result = protectMathSource(code + '\n价格 \\$20，' + literal + ' 与 $x$');
  assert.deepEqual(result.formulas, ['$x$']);
  assert(result.source.includes(code));
  assert(result.source.includes(literal));
  assert.notEqual(result.prefix, 'TEXTBOOKMATH');
});
