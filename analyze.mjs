// 裁决引擎：把重建后的时间线转成可复验的观察结论与复测计划。
//
// 领域规则（均由资料驱动，不内建具体物理数值）：
// 1. possible 中 sameReturn 与回波距离相等的每个来源都是一个候选假设；
//    两个来源同距时初始状态为“不可区分”，不能任选其一证明覆盖。
// 2. 串扰（other 候选）只能由三类证据排除：
//    - facet：观察带显式分面且该分面属于本布置可见面，而对侧扇区在本布置不可见；
//    - solo-slot：该扫描时段落在对方暂停的独立时段（复测计划执行证据）；
//    - phase-confirmed：对方在扫描开始前已有 observed-phase，且实见相位与本车不同。
//      同周期下相位相同才有同时轮扫，ready 不算实见，不能排除。
// 3. 显式分面不在本布置 targets 清单内的观察为“不可混入”，判 forbidden，
//    不能拿来证明本布置的任何覆盖。
// 4. 一次布置是全局状态：该布置下任一观察仍有其他解释，相关扇区覆盖即为 open；
//    合格结论按“布置 + 独立扇区”保存，标靶移动后仍然保留。
// 5. 晚到证据只归属记录自带布置；事后才出现的相位证据不能回溯改写旧观察，
//    要关闭旧疑问必须在特定角度复测。

function facetsOf(records, fit) {
  return records.targets[`fit${fit}`] ?? [];
}

export function actualPhase(timeline, device, at) {
  const seen = timeline.phaseHistory[device]?.filter(p => p.at <= at) ?? [];
  return seen.length ? seen[seen.length - 1].phase : null; // null 表示从无实见
}

// 同周期轮扫：两台实见相位相同才有同时轮扫窗口；未实见者按其初始相位也不可作实据。
function simultaneousRound(records, timeline, obs, otherDevice) {
  const mine = obs.phaseAtScan;
  const otherConfirmed = actualPhase(timeline, otherDevice, obs.span[0]);
  if (otherConfirmed === null) return { possible: true, reason: 'other-phase-unconfirmed' };
  return {
    possible: otherConfirmed === mine,
    reason: otherConfirmed === mine ? 'equal-confirmed-phase' : 'phase-separated',
    confirmedOther: otherConfirmed,
  };
}

function otherDeviceOf(records, device) {
  return Object.keys(records.heads).find(h => h !== device);
}

export function candidatesFor(records, timeline, obs) {
  const facets = facetsOf(records, obs.fit);
  const other = otherDeviceOf(records, obs.device);
  return records.possible.map(hypothesis => {
    const candidate = { source: hypothesis.id, sector: hypothesis.sector, viable: true, excludedBy: null };
    if (hypothesis.sameReturn !== obs.distance) {
      candidate.viable = false;
      candidate.excludedBy = 'distance';
      return candidate;
    }
    if (hypothesis.id === 'local') {
      return candidate; // 本车回波距离相等即成立，是否被混入取决于 other 是否也活
    }
    // 以下为串扰候选（other）的三条排除通道。
    // 角度/分面通道：显式分面属于本布置，而对方扇区在本布置不可见。
    if (obs.face && facets.includes(obs.face) && !facets.includes(hypothesis.sector)) {
      candidate.viable = false;
      candidate.excludedBy = 'facet';
      return candidate;
    }
    // 独立时段通道：由计划执行结果写入 obs.soloSlot。
    if (obs.soloSlot) {
      candidate.viable = false;
      candidate.excludedBy = 'solo-slot';
      return candidate;
    }
    // 相位通道：对方实见相位与本车不同，轮播时刻错开。
    const round = simultaneousRound(records, timeline, obs, other);
    if (!round.possible) {
      candidate.viable = false;
      candidate.excludedBy = 'phase-confirmed';
    }
    return candidate;
  });
}

export function adjudicate(records, timeline) {
  const forbidden = [];
  const observations = timeline.observations.map(obs => {
    const facets = facetsOf(records, obs.fit);
    const candidates = candidatesFor(records, timeline, obs);
    const viable = candidates.filter(c => c.viable);

    let status;
    if (obs.face && !facets.includes(obs.face)) {
      status = 'forbidden'; // 不可混入：显式分面不属于本布置
      forbidden.push({ obs: obs.id, face: obs.face, fit: obs.label, visible: facets });
    } else if (obs.face && facets.includes(obs.face)) {
      status = 'confirmed'; // 分面直接证实：本布置应可见分面上的显式标记回波
    } else if (viable.length === 1) {
      status = 'confirmed'; // 同距候选唯一（串扰已被证据排除或本来不存在）
    } else if (viable.length > 1) {
      status = 'ambiguous'; // 同距多源，仍有其他解释
    } else {
      status = 'unexplained'; // 无假设能解释且无分面证据，留给下一批资料
    }
    return { ...obs, facets, candidates, status };
  });

  return {
    observations,
    forbidden,
    confirmed: observations.filter(o => o.status === 'confirmed'),
    ambiguous: observations.filter(o => o.status === 'ambiguous'),
  };
}

// 一个开放疑问 = 同一布置下同一本地扇区、同一同距值的未决观察集合。
export function openGroups(adjudicated) {
  const map = new Map();
  for (const obs of adjudicated.ambiguous) {
    const local = obs.candidates.find(c => c.source === 'local');
    const key = `${obs.label}/${local?.sector ?? '?'}/d${obs.distance}`;
    if (!map.has(key)) {
      map.set(key, { id: key, fit: obs.fit, sector: local?.sector ?? null, distance: obs.distance, observations: [] });
    }
    map.get(key).observations.push(obs.id);
  }
  return [...map.values()];
}

// 覆盖按“布置 + 独立扇区”判定：必须共用一套全局解释，不允许逐角各取最好候选。
export function evaluateCoverage(records, adjudicated) {
  const rows = [];
  const conclusions = [];
  for (const fit of Object.keys(records.targets).map(k => Number(k.slice(3))).sort((a, b) => a - b)) {
    const facets = facetsOf(records, fit);
    const inFit = adjudicated.observations.filter(o => o.fit === fit);
    for (const sector of facets) {
      const touching = inFit.filter(o =>
        o.face === sector || o.candidates.some(c => c.viable && c.sector === sector));
      const blocked = touching.some(o => o.status !== 'confirmed');
      const status = touching.length === 0 || blocked ? 'open' : 'qualified';
      const row = { fit: `fit${fit}`, sector, status, observations: touching.map(o => o.id) };
      if (status === 'qualified') {
        row.conclusionId = `conclusion-fit${fit}-${sector}`;
        conclusions.push({
          id: row.conclusionId,
          fit: row.fit,
          sector,
          basis: row.observations,
          saved: true, // 独立扇区合格结论先保存，后续布置移动不抹除
        });
      }
      rows.push(row);
    }
  }
  return { coverage: rows, conclusions };
}

// 名义接收窗：相位 φ、周期 P 的轮次窗 [φ+kP, φ+(k+1)P)，并挂接落在窗内的观察。
export function windowsFor(head, phase, period, horizon, observations) {
  const windows = [];
  const firstK = Math.floor((horizon[0] - phase) / period);
  const lastK = Math.ceil((horizon[1] - phase) / period);
  for (let k = firstK; k <= lastK; k++) {
    const start = phase + k * period;
    const end = start + period;
    if (end <= horizon[0] || start >= horizon[1]) continue;
    windows.push({
      head,
      phase,
      round: k,
      span: [start, end],
      observations: observations
        .filter(o => o.device === head && o.span[0] >= start && o.span[1] <= end)
        .map(o => o.id),
    });
  }
  return windows;
}

export function buildWindows(records, timeline, adjudicated) {
  const starts = adjudicated.observations.flatMap(o => o.span);
  const horizon = [Math.min(...starts), Math.max(...starts) + 1];
  const current = {};
  for (const [head, spec] of Object.entries(records.heads)) {
    const confirmed = actualPhase(timeline, head, horizon[1]);
    const phase = confirmed ?? spec.phase;
    current[head] = {
      period: spec.period,
      phase,
      confirmed: confirmed !== null,
      windows: windowsFor(head, phase, spec.period, horizon, adjudicated.observations),
    };
  }
  return { horizon, current };
}

// 评估一次调相：同时给出发送相位变化前后窗口，并保留受影响车辆原有的合格窗口。
export function previewPhaseChange(records, timeline, adjudicated, device, nextPhase, span) {
  const spec = records.heads[device];
  const currentPhase = actualPhase(timeline, device, span[1]) ?? spec.phase;
  const before = windowsFor(device, currentPhase, spec.period, span, adjudicated.observations);
  const after = windowsFor(device, nextPhase, spec.period, span, []);
  const retained = evaluateCoverage(records, adjudicated).conclusions;
  const affected = Object.keys(records.heads).filter(h => h !== device);
  return {
    device,
    span,
    before,
    after,
    retainedWindows: retained.map(c => ({ conclusionId: c.id, fit: c.fit, sector: c.sector })),
    affected,
  };
}

// 报价对开放疑问的作用：side-solo 以独立时段排除对方串扰；phase-only 产出实见相位证据。
function offerResolves(offer, group, adjudicated) {
  if (offer.type === 'side-solo') {
    return group.observations.some(id => {
      const obs = adjudicated.observations.find(o => o.id === id);
      return obs?.candidates.some(c => c.source === 'other' && c.sector === 'side' && c.viable);
    });
  }
  return 0; // 调相本身只制造证据，不直接裁决旧观察
}

// 0/1 背包：预算内最大化关闭的开放疑问数；平手取动作数多、再取费用低。
export function selectPlan(records, adjudicated) {
  const groups = openGroups(adjudicated);
  const offers = records.offers ?? [];
  const budget = records.budget ?? 0;
  let best = { selected: [], cost: 0, resolves: [] };

  const search = (i, chosen, cost, resolved) => {
    const score = resolved.size;
    const bestScore = new Set(best.resolves).size;
    // 平手顺序：解决疑问多 > 入选报价多（采取动作优先于空等）> 花钱少 > 原顺序。
    const better = score > bestScore ||
      (score === bestScore && chosen.length > best.selected.length) ||
      (score === bestScore && chosen.length === best.selected.length && cost < best.cost);
    if (better) {
      best = { selected: [...chosen], cost, resolves: [...resolved] };
    }
    for (let j = i; j < offers.length; j++) {
      const offer = offers[j];
      if (cost + offer.price > budget) continue; // 仅跳过当前报价，继续考察后续
      const gained = groups.filter(g => offerResolves(offer, g, adjudicated)).map(g => g.id);
      search(j + 1, [...chosen, offer], cost + offer.price, new Set([...resolved, ...gained]));
    }
  };
  search(0, [], 0, new Set());

  const selectedIds = new Set(best.selected.map(o => o.type));
  const deferred = offers.filter(o => !selectedIds.has(o.type));
  return { selected: best.selected, cost: best.cost, budget, openGroups: groups, deferred };
}

export function runAnalysis(records, timeline, envelopes = []) {
  const adjudicated = adjudicate(records, timeline);
  const { coverage, conclusions } = evaluateCoverage(records, adjudicated);
  const windows = buildWindows(records, timeline, adjudicated);
  const plan = selectPlan(records, adjudicated);

  // 下一轮应保留的检验：上一批带入的合格结论、本批结论、未关闭疑问与未用报价。
  const carried = (records.retainedConclusions ?? []).map(c => ({
    kind: 'qualified-conclusion', ref: c.id, fit: c.fit, sector: c.sector, carried: true,
  }));
  const retainNextRound = [
    ...carried,
    ...conclusions.map(c => ({ kind: 'qualified-conclusion', ref: c.id, fit: c.fit, sector: c.sector })),
    ...plan.openGroups.map(g => ({ kind: 'open-question', ref: g.id, observations: g.observations })),
    ...plan.deferred.map(o => ({ kind: 'deferred-offer', ref: o.type, span: o.span, price: o.price })),
  ];

  return {
    placements: timeline.fitIntervals.map(i => ({
      fit: i.label, start: i.start, end: i.end, facets: facetsOf(records, i.fit),
    })),
    phaseCommands: timeline.phaseCommands,
    observations: adjudicated.observations,
    evidence: {
      confirmed: adjudicated.confirmed.map(o => o.id),
      ambiguous: adjudicated.ambiguous.map(o => o.id),
      forbidden: adjudicated.forbidden,
      late: adjudicated.observations.filter(o => o.late).map(o => ({
        id: o.id, declaredFit: o.label, scanSpan: o.span, receivedAt: o.received, origin: o.origin,
      })),
    },
    coverage,
    conclusions,
    windows,
    plan,
    retainNextRound,
    violations: timeline.violations,
    wireBatches: envelopes.map(e => e.connection).filter((v, i, a) => a.indexOf(v) === i)
      .map(connection => ({
        connection,
        sessions: [...new Set(envelopes.filter(e => e.connection === connection).map(e => e.session))],
      })),
  };
}
