// Run directly to send the frozen fiction through the Hub's configured member model.
// Optional positional case IDs select a subset. Follow-ups always execute their parent first.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fiction, openFictionHub } from './fixture.mjs';

const selected = new Set(process.argv.slice(2));
const byId = new Map(fiction.cases.map(item => [item.id, item]));
for (const id of selected) {
  assert.ok(byId.has(id), 'Unknown case ' + id);
  if (byId.get(id).follows) selected.add(byId.get(id).follows);
}
const hash = createHash('sha256').update(await readFile(new URL('./fiction.json', import.meta.url))).digest('hex');
const hub = await openFictionHub();
const results = new Map();
try {
  for (const item of fiction.cases.filter(item => !selected.size || selected.has(item.id))) {
    const history = [];
    if (item.follows) {
      const prior = results.get(item.follows);
      if (prior?.status !== 200) {
        console.log(JSON.stringify({fixtureSha256:hash, id:item.id, skipped:'missing-parent-answer', parent:item.follows}));
        process.exitCode = 1;
        continue;
      }
      history.push({role:'user', text:byId.get(item.follows).question},
        {role:'assistant', text:prior.paragraphs.map(row => row.text).join('\n')});
    }
    const start = performance.now();
    const day = await hub.day(item.date);
    const originals = new Map(day.pages.flatMap(page => page.evidence).map(row => [row.id, row]));
    const {status, body} = await hub.ask(item.question, {date:item.date, history});
    const result = {id:item.id, date:item.date ?? fiction.date, status, elapsedMs:Math.round(performance.now() - start),
      ...(status === 200 ? {paragraphs:body.paragraphs, sources:body.sources} : {error:body.error})};
    results.set(item.id, result);
    console.log(JSON.stringify({fixtureSha256:hash, ...result}));
    if (status !== 200) process.exitCode = 1;
    else {
      const ids = new Set(body.sources.map(row => row.id));
      assert.ok(body.paragraphs.some(row => row.sourceIds.length), 'no cited records for ' + item.id);
      assert.ok(body.paragraphs.every(row => row.sourceIds.every(id => ids.has(id))), 'unresolved citation for ' + item.id);
      for (const source of body.sources) {
        const original = originals.get(source.id);
        assert.ok(original, 'source from outside the selected day');
        for (const field of ['text','source','at','localTime']) assert.equal(source[field], original[field]);
      }
    }
  }
} finally { await hub.close(); }
