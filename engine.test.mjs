import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { frameEnvelopes, reconstructSessions } from './wire.mjs';
import { buildTimeline, indexProvenance } from './timeline.mjs';
import {
  actualPhase,
  adjudicate,
  buildWindows,
  candidatesFor,
  evaluateCoverage,
  openGroups,
  previewPhaseChange,
  runAnalysis,
  selectPlan,
} from './analyze.mjs';

async function load() {
  const records = JSON.parse(await readFile('fixtures/records.json', 'utf8'));
  const wire = JSON.parse(await readFile('fixtures/wire.json', 'utf8'));
  const rec = reconstructSessions(wire);
  const envelopes = rec.batches.flatMap(b => b.envelopes);
  const timeline = buildTimeline(records, indexProvenance(envelopes));
  return { records, wire, batches: rec.batches, envelopes, sessions: rec.sessions, timeline };
}

test('任意分片边界都能成帧，且信封保留连接与会话来源', () => {
  const wire = [
    [Buffer.from('{"v":1}\n{"v"').toString('hex'), Buffer.from(':2}\n').toString('hex')],
    [Buffer.from('{"v":3}\n').toString('hex')],
  ];
  const envelopes = frameEnvelopes(wire);
  assert.deepEqual(envelopes.map(e => e.connection), [0, 0, 1]);
  assert.deepEqual(envelopes.map(e => e.v), [1, 2, 3]);
});

test('两次连接的六个信封全部重建，并按会话保留来源', async () => {
  const { envelopes, sessions } = await load();
  assert.equal(envelopes.length, 6);
  assert.deepEqual([...sessions.keys()].sort(), ['R1', 'R2', 'board']);
  assert.deepEqual(envelopes.map(e => e.connection), [0, 0, 0, 1, 1, 1]);
});

test('ready 不更新实见相位，observed-phase 才更新', async () => {
  const { timeline, records } = await load();
  assert.equal(actualPhase(timeline, 'R2', 3), null); // t=3 时只有 ready(2)，不算实见
  assert.equal(actualPhase(timeline, 'R2', 5), 2);    // t=5 observed-phase 后实见为 2
  assert.deepEqual(timeline.phaseCommands.map(c => [c.at, c.confirmed]), [[2, true]]);
  assert.equal(records.heads.R1.phase, 0);
});

test('晚到扫描片按自带布置归属，并保留重连批次来源', async () => {
  const { timeline } = await load();
  const late = timeline.observations.filter(o => o.late);
  assert.equal(late.length, 1);
  assert.equal(late[0].id, 'obs-2');
  assert.equal(late[0].fit, 1);                       // received=5 已在 fit2，记录仍归属 fit1
  assert.equal(late[0].origin.connection, 1);         // 来自第二次连接（重连上送）
  assert.equal(late[0].origin.session, 'R1');
});

test('同距双源在未获角度或独立时段证据前保持不可区分', async () => {
  const { records, timeline } = await load();
  const result = adjudicate(records, timeline);
  assert.deepEqual(result.ambiguous.map(o => o.id), ['obs-0', 'obs-2']);
  for (const id of ['obs-0', 'obs-2']) {
    const obs = result.observations.find(o => o.id === id);
    assert.deepEqual(obs.candidates.filter(c => c.viable).map(c => c.source), ['local', 'other']);
  }
});

test('事后才出现的相位证据不能回溯关闭旧布置的同距疑问', async () => {
  const { records, timeline } = await load();
  const result = adjudicate(records, timeline);
  const obs2 = result.observations.find(o => o.id === 'obs-2');
  // R2 的 observed-phase 发生在 t=5，晚于扫描窗 [2,3)，obs-2 仍可混
  assert.equal(obs2.status, 'ambiguous');
});

test('显式分面且本布置可见的回波直接实证，距离不在同距表中也成立', async () => {
  const { records, timeline } = await load();
  const result = adjudicate(records, timeline);
  const obs5 = result.observations.find(o => o.id === 'obs-5');
  assert.equal(obs5.status, 'confirmed');
  assert.equal(obs5.face, 'side');
});

test('不可混入：显式分面不属于本布置可见面时判 forbidden', () => {
  const records = {
    heads: { R1: { period: 4, phase: 0 }, R2: { period: 4, phase: 0 } },
    possible: [{ id: 'local', sameReturn: 8, sector: 'front' }, { id: 'other', sameReturn: 8, sector: 'side' }],
    targets: { fit1: ['front'] },
    events: [
      { device: 'R1', kind: 'rx', fit: 1, beam: 4, face: 'side', distance: 9, span: [1, 2] },
    ],
  };
  const timeline = buildTimeline(records);
  const result = adjudicate(records, timeline);
  assert.equal(result.observations[0].status, 'forbidden');
  assert.deepEqual(result.forbidden[0].visible, ['front']);
});

test('对方实见相位与本车不同时，相位通道可排除串扰', () => {
  const records = {
    heads: { R1: { period: 4, phase: 0 }, R2: { period: 4, phase: 0 } },
    possible: [{ id: 'local', sameReturn: 8, sector: 'front' }, { id: 'other', sameReturn: 8, sector: 'side' }],
    targets: { fit1: ['front'] },
    events: [
      { device: 'R2', kind: 'observed-phase', phase: 2, at: 0 },
      { device: 'R1', kind: 'rx', fit: 1, beam: 1, distance: 8, span: [1, 2] },
    ],
  };
  const timeline = buildTimeline(records);
  const result = adjudicate(records, timeline);
  assert.equal(result.observations[0].status, 'confirmed');
  const other = result.observations[0].candidates.find(c => c.source === 'other');
  assert.equal(other.excludedBy, 'phase-confirmed');
});

test('独立时段（对方暂停）复测可排除串扰并关闭疑问', () => {
  const records = {
    heads: { R1: { period: 4, phase: 0 }, R2: { period: 4, phase: 0 } },
    possible: [{ id: 'local', sameReturn: 8, sector: 'front' }, { id: 'other', sameReturn: 8, sector: 'side' }],
    targets: { fit1: ['front'] },
    events: [
      { device: 'R1', kind: 'rx', fit: 1, beam: 1, distance: 8, span: [1, 2] },
    ],
  };
  const timeline = buildTimeline(records);
  const obs = timeline.observations[0];
  assert.equal(adjudicate(records, timeline).observations[0].status, 'ambiguous');
  const retest = { ...obs, soloSlot: { offer: 'side-solo', span: [5, 7] } };
  const c = candidatesFor(records, timeline, retest).find(x => x.source === 'other');
  assert.equal(c.viable, false);
  assert.equal(c.excludedBy, 'solo-slot');
});

test('覆盖按布置+独立扇区判定：fit2/side 合格并保存，front 保持开放', async () => {
  const { records, timeline } = await load();
  const adjudicated = adjudicate(records, timeline);
  const { coverage, conclusions } = evaluateCoverage(records, adjudicated);
  const byKey = Object.fromEntries(coverage.map(c => [`${c.fit}/${c.sector}`, c.status]));
  assert.equal(byKey['fit1/front'], 'open');
  assert.equal(byKey['fit2/front'], 'open');
  assert.equal(byKey['fit2/side'], 'qualified');
  assert.equal(conclusions[0].id, 'conclusion-fit2-side');
});

test('一次布置移动不抹除已保存的独立扇区合格结论', async () => {
  const { records, timeline } = await load();
  const first = evaluateCoverage(records, adjudicate(records, timeline));
  assert.ok(first.conclusions.some(c => c.id === 'conclusion-fit2-side'));
  // 新布置 fit3 资料到达后，fit2 的结论仍在保留清单中
  const extended = JSON.parse(JSON.stringify(records));
  extended.targets.fit3 = ['front'];
  extended.events.push({ device: 'board', kind: 'moved', fit: 3, at: 9 });
  extended.events.push({ device: 'R1', kind: 'rx', fit: 3, beam: 1, distance: 8, span: [9, 10] });
  const tl2 = buildTimeline(extended);
  const report = runAnalysis(extended, tl2, []);
  assert.ok(report.retainNextRound.some(r => r.ref === 'conclusion-fit2-side'));
});

test('预算内选择能关闭疑问的报价，平手保留低价并把其余报价转入下一轮', async () => {
  const { records, timeline } = await load();
  const plan = selectPlan(records, adjudicate(records, timeline));
  assert.equal(plan.selected[0].type, 'side-solo');
  assert.equal(plan.cost, 2);
  assert.deepEqual(plan.deferred.map(o => o.type), ['phase-only']);
  assert.deepEqual(plan.openGroups.map(g => g.id), ['fit1/front/d8']);
});

test('预算只够低价报价时不取无效组合，费用不超预算', () => {
  const records = {
    heads: { R1: { period: 4, phase: 0 }, R2: { period: 4, phase: 0 } },
    possible: [{ id: 'local', sameReturn: 8, sector: 'front' }, { id: 'other', sameReturn: 8, sector: 'side' }],
    targets: { fit1: ['front'] },
    events: [{ device: 'R1', kind: 'rx', fit: 1, beam: 1, distance: 8, span: [1, 2] }],
    offers: [
      { type: 'phase-only', span: [3, 5], price: 1 },
      { type: 'side-solo', span: [5, 7], price: 2 },
    ],
    budget: 1,
  };
  const plan = selectPlan(records, adjudicate(records, buildTimeline(records)));
  assert.equal(plan.cost, 1);
  assert.deepEqual(plan.selected.map(o => o.type), ['phase-only']);
});

test('接收窗按实见相位与周期展开，窗内挂接观察', async () => {
  const { records, timeline } = await load();
  const adjudicated = adjudicate(records, timeline);
  const windows = buildWindows(records, timeline, adjudicated);
  assert.equal(windows.current.R2.phase, 2);
  assert.equal(windows.current.R2.confirmed, true);
  assert.equal(windows.current.R1.confirmed, false); // R1 从无 observed-phase
  const r1Win = windows.current.R1.windows.find(w => w.observations.includes('obs-0'));
  assert.deepEqual(r1Win.span, [0, 4]);
});

test('调相预览同时给出发送前后窗口并保留原有合格窗口', async () => {
  const { records, timeline } = await load();
  const adjudicated = adjudicate(records, timeline);
  const preview = previewPhaseChange(records, timeline, adjudicated, 'R2', 2, [0, 8]);
  // R2 已实见相位 2：调相前窗口从 -2 起（周期 4 的更早轮次），调相后本轮从 2 起
  assert.ok(preview.before.some(w => w.span[0] === -2));
  assert.ok(preview.after.some(w => w.span[0] === 2));
  assert.ok(preview.retainedWindows.some(r => r.conclusionId === 'conclusion-fit2-side'));
  assert.deepEqual(preview.affected, ['R1']);
});

test('开放疑问按布置/扇区/同距值归组，不逐角各取解释', async () => {
  const { records, timeline } = await load();
  const groups = openGroups(adjudicate(records, timeline));
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].observations, ['obs-0', 'obs-2']);
});

test('扫描片声明布置与时间线位置不符时登记 fit-mismatch 违规', () => {
  const records = {
    heads: { R1: { period: 4, phase: 0 }, R2: { period: 4, phase: 0 } },
    possible: [{ id: 'local', sameReturn: 8, sector: 'front' }, { id: 'other', sameReturn: 8, sector: 'side' }],
    targets: { fit1: ['front'], fit2: ['front', 'side'] },
    events: [
      { device: 'board', kind: 'moved', fit: 2, at: 3 },
      // 扫描发生在 t=4（已是 fit2），记录却声明 fit1
      { device: 'R1', kind: 'rx', fit: 1, beam: 1, distance: 8, span: [4, 5] },
    ],
  };
  const timeline = buildTimeline(records);
  assert.equal(timeline.violations.length, 1);
  assert.equal(timeline.violations[0].code, 'fit-mismatch');
  assert.equal(timeline.violations[0].timelineFit, 2);
  assert.equal(timeline.violations[0].declaredFit, 1);
});

test('完整报告同时给出实证、其他解释、晚到归属与下一轮应保检验', async () => {
  const { records, timeline, envelopes } = await load();
  const report = runAnalysis(records, timeline, envelopes);
  assert.deepEqual(report.evidence.confirmed, ['obs-5']);
  assert.deepEqual(report.evidence.ambiguous, ['obs-0', 'obs-2']);
  assert.equal(report.evidence.late[0].declaredFit, 'fit1');
  assert.equal(report.evidence.late[0].origin.connection, 1);
  assert.ok(report.retainNextRound.some(r => r.kind === 'open-question' && r.ref === 'fit1/front/d8'));
  assert.ok(report.retainNextRound.some(r => r.kind === 'qualified-conclusion'));
  assert.deepEqual(report.wireBatches.map(b => b.connection), [0, 1]);
});
