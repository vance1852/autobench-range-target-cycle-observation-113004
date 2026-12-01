// 本地测距联调入口：合成资料目录 -> 线路重建 -> 时间线 -> 裁决与复测计划。
// 用法：node cli.mjs [资料目录]（默认 fixtures），加 --json 输出机器可读完整报告。
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readInput } from './input.mjs';
import { reconstructSessions } from './wire.mjs';
import { buildTimeline, indexProvenance } from './timeline.mjs';
import { runAnalysis } from './analyze.mjs';

export async function run(folder = 'fixtures') {
  const { source, records } = await readInput(folder);
  const wire = JSON.parse(await readFile(join(folder, 'wire.json'), 'utf8'));
  const { batches, sessions } = reconstructSessions(wire);
  const envelopes = batches.flatMap(b => b.envelopes);
  const timeline = buildTimeline(records, indexProvenance(envelopes));
  const report = runAnalysis(records, timeline, envelopes);
  return { program: source.toString('utf8').trim(), sessions: [...sessions.keys()], report };
}

function summarize({ program, sessions, report }) {
  const lines = [];
  lines.push(`规程：${program}`);
  lines.push(`线路来源会话：${sessions.join('、')}；重连批次：${report.wireBatches.map(b => b.connection).join('、')}`);
  lines.push('');
  lines.push('布置区间：');
  for (const p of report.placements) {
    lines.push(`  ${p.fit} [${p.start}→${p.end}) 可见分面：${p.facets.join('、') || '无'}`);
  }
  lines.push('');
  lines.push('扫描片裁决：');
  const word = { confirmed: '实证唯一', ambiguous: '同距可混', forbidden: '不可混入', unexplained: '暂无解释' };
  for (const o of report.observations) {
    const viable = o.candidates.filter(c => c.viable).map(c => c.source).join('+');
    const basis = viable || (o.face ? `face:${o.face}` : '无活候选');
    const late = o.late ? `（晚到，received=${o.received}，归属 ${o.label}，连接${o.origin?.connection}）` : '';
    lines.push(`  ${o.id} ${o.device} beam${o.beam} ${o.label} d=${o.distance} 窗[${o.span}] => ${word[o.status]}，依据：${basis}${late}`);
  }
  lines.push('');
  lines.push('独立扇区覆盖：');
  for (const c of report.coverage) {
    lines.push(`  ${c.fit}/${c.sector}：${c.status === 'qualified' ? `合格（${c.conclusionId}）` : '开放'}`);
  }
  lines.push('');
  lines.push(`本轮复测计划（预算 ${report.plan.cost}/${report.plan.budget}）：`);
  if (report.plan.selected.length === 0) lines.push('  无报价可关闭开放疑问。');
  for (const offer of report.plan.selected) {
    lines.push(`  选用 ${offer.type} 时段[${offer.span}] 代价${offer.price}`);
  }
  lines.push('下一轮应保检验：');
  for (const item of report.retainNextRound) {
    lines.push(`  [${item.kind}] ${item.ref}`);
  }
  return lines.join('\n');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const positional = process.argv.slice(2).filter(a => !a.startsWith('--'));
  const result = await run(positional[0] ?? 'fixtures');
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(summarize(result));
  }
}
