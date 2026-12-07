import test from 'node:test';
import assert from 'node:assert/strict';
import { visibleMathRelation } from '../src/visible-math.ts';

test('captures exactly the visible notation without reconstructing subscripts or a missing right hand side', () => {
  for (const line of ['E[P₁ − P₂]', 'Var(P1−P2)', 'q₁ = 1 − p₁', 'sin(θ)', 'A = πr²', 'λ ≈ 0.42', 'F = m × a', 'P(A ∩ B)']) {
    assert.equal(visibleMathRelation(line), line);
  }
  for (const line of ['E[P1−P2', 'Var(P1−P2) =', 'Var()', 'Var(  )', 'P₁−P₂', '=x', 'x=12']) {
    assert.equal(visibleMathRelation(line), undefined);
  }
});

test('rejects code, prose, authentication fields and mixed or truncated fragments', () => {
  for (const line of ['if(x==1)', 'x = 123456', 'API_KEY=ab-cd', 'id=ghp_abcd', 'foo(x) = 3', 'https://x.y/1',
      '输入一次性验证码', 'The mean is E[x]', 'Var(X)\n+1', 'Var(x) // note', 'E[x] ... Var[y]', 'x => x + 1']) {
    assert.equal(visibleMathRelation(line), undefined);
  }
});
