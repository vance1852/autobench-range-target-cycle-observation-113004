import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test("距离相同不可区分两个来源，重连可晚到旧布置。", async () => {
  const source = new URL('./fixtures/records.json', import.meta.url);
  const records = JSON.parse(await readFile(source, 'utf8'));
  assert.equal(records.possible[0].sameReturn,records.possible[1].sameReturn);
  assert.notEqual(records.events[3].fit,records.events[5].fit);
});
