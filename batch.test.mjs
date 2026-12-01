import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './cli.mjs';
import { buildTimeline } from './timeline.mjs';
import { adjudicate, evaluateCoverage } from './analyze.mjs';

async function materialize(records, programText, wire) {
  const dir = await mkdtemp(join(tmpdir(), 'workshop-batch-'));
  const program = Buffer.from(programText + '\n');
  const recordsBytes = Buffer.from(JSON.stringify(records, null, 2));
  const manifest = {
    'program.txt': createHash('sha256').update(program).digest('hex'),
    'records.json': createHash('sha256').update(recordsBytes).digest('hex'),
  };
  await writeFile(join(dir, 'program.txt'), program);
  await writeFile(join(dir, 'records.json'), recordsBytes);
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  await writeFile(join(dir, 'wire.json'), JSON.stringify(wire));
  return dir;
}

function envelope(session, record) {
  return Buffer.from(JSON.stringify({ channel: 'events', session, record }) + '\n').toString('hex');
}

test('下一批合成资料可独立进入引擎：独立时段复测关闭同距疑问并保留旧合格结论', async () => {
  // 新批次：fit3 标靶，R2 在独立时段暂停，front 同距回波此时只能来自 R1。
  const records = {
    heads: { R1: { period: 4, phase: 0 }, R2: { period: 4, phase: 2 } },
    possible: [
      { id: 'local', sameReturn: 8, sector: 'front' },
      { id: 'other', sameReturn: 8, sector: 'side' },
    ],
    targets: { fit3: ['front'] },
    events: [
      // R2 本时段暂停（soloSlot 为执行证据），且未给实见相位，确保由独立时段通道排除串扰
      { device: 'R1', kind: 'rx', fit: 3, beam: 1, distance: 8, span: [5, 6], soloSlot: ['side-solo', [5, 7]] },
    ],
    offers: [{ type: 'side-solo', span: [5, 7], price: 2 }],
    budget: 2,
  };
  const wire = [
    [envelope('R1', records.events[0])],
  ];
  records.retainedConclusions = [
    { id: 'conclusion-fit2-side', fit: 'fit2', sector: 'side', basis: ['obs-5'] },
  ];
  const dir = await materialize(records, '第二批合成设备与标靶：R2 侧窗独立时段暂停。', wire);
  try {
    const result = await run(dir);
    const obs = result.report.observations[0];
    assert.equal(obs.status, 'confirmed');
    assert.equal(obs.candidates.find(c => c.source === 'other').excludedBy, 'solo-slot');
    const coverage = evaluateCoverage(records, adjudicate(records, buildTimeline(records)));
    assert.equal(coverage.coverage[0].status, 'qualified');
    // 上一批保存的结论经 retainedConclusions 原生并入下一轮检验清单
    assert.ok(result.report.retainNextRound.some(
      r => r.ref === 'conclusion-fit2-side' && r.carried === true));
    assert.ok(result.report.wireBatches[0].sessions.includes('R1'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('新批次缺少清单保护时读取入口拒绝，避免把未核定资料当实证', async () => {
  const records = { heads: {}, possible: [], targets: {}, events: [] };
  const dir = await materialize(records, 'x', []);
  try {
    const { writeFile: wf } = await import('node:fs/promises');
    await wf(join(dir, 'records.json'), JSON.stringify(records) + '\n'); // 篡改后与清单不符
    await assert.rejects(run(dir), /资料原始字节与清单不符/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
