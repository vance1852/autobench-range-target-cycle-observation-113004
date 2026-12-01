// 时间线重建：从事件流恢复布置区间与设备实见相位，并为每条扫描片固定来源。
// 关键约定：
// - ready 只表示相位更新请求，不改变实际相位；observed-phase 才是实见证据。
// - board moved 之后进入新布置；一次布置是全局状态，不能按角度各取最好解释。
// - 设备缓冲的扫描片可能在重连后晚到，其 fit 以记录自带布置为准并与时间线核对。

function fitLabel(fit) {
  return `fit${fit}`;
}

function buildFitIntervals(events) {
  const moves = events.filter(e => e.kind === 'moved');
  const firstFit = moves.length ? 1 : (events.find(e => typeof e.fit === 'number')?.fit ?? 1);
  const intervals = [{ fit: firstFit, label: fitLabel(firstFit), start: -Infinity, end: moves[0]?.at ?? Infinity }];
  for (let i = 0; i < moves.length; i++) {
    intervals.push({
      fit: moves[i].fit,
      label: fitLabel(moves[i].fit),
      start: moves[i].at,
      end: moves[i + 1]?.at ?? Infinity,
    });
  }
  return intervals;
}

function fitAt(intervals, t) {
  return intervals.find(i => t >= i.start && t < i.end) ?? intervals[intervals.length - 1];
}

export function buildTimeline(records, provenance = new Map()) {
  const events = [...records.events].sort((a, b) => {
    const ta = a.at ?? a.span?.[0];
    const tb = b.at ?? b.span?.[0];
    return ta - tb;
  });
  const fitIntervals = buildFitIntervals(events);

  // 实见相位：仅 observed-phase 更新；ready 单独保留为“请求未证实”。
  const phaseHistory = {};
  for (const head of Object.keys(records.heads)) phaseHistory[head] = [];
  const phaseCommands = [];

  const observations = [];
  const violations = [];

  events.forEach((event, order) => {
    if (event.kind === 'ready') {
      phaseCommands.push({ device: event.device, phase: event.phase, at: event.at, confirmed: false });
    } else if (event.kind === 'observed-phase') {
      phaseHistory[event.device].push({ phase: event.phase, at: event.at });
      const pending = [...phaseCommands].reverse().find(c => c.device === event.device && !c.confirmed);
      if (pending) pending.confirmed = true;
    } else if (event.kind === 'rx') {
      const spanStart = event.span[0];
      const expected = fitAt(fitIntervals, spanStart);
      const late = event.received != null && event.received >= expected.end;
      if (event.fit !== expected.fit) {
        violations.push({
          code: 'fit-mismatch',
          order,
          event,
          declaredFit: event.fit,
          timelineFit: expected.fit,
        });
      }
      const observed = [...phaseHistory[event.device]].filter(p => p.at <= spanStart);
      const phase = observed.length ? observed[observed.length - 1].phase : records.heads[event.device].phase;
      const origin = provenance.get(stableKey(event)) ?? null;
      observations.push({
        order,
        id: `obs-${order}`,
        device: event.device,
        fit: event.fit,
        label: fitLabel(event.fit),
        beam: event.beam,
        face: event.face ?? null,
        distance: event.distance,
        span: event.span,
        received: event.received ?? event.span[1],
        late: Boolean(late),
        phaseAtScan: phase,
        soloSlot: event.soloSlot ?? null,
        origin: origin ?? null,
      });
    }
  });

  return {
    events,
    fitIntervals,
    phaseHistory,
    phaseCommands,
    observations,
    violations,
  };
}

// 把线路信封与业务事件按记录内容对齐（信封与 records 来自不同文件，无对象身份）。
export function indexProvenance(envelopes) {
  const provenance = new Map();
  for (const envelope of envelopes) {
    if (envelope.record?.kind === 'rx') {
      provenance.set(stableKey(envelope.record), {
        connection: envelope.connection,
        session: envelope.session,
        channel: envelope.channel,
      });
    }
  }
  return provenance;
}

function stableKey(record) {
  return JSON.stringify([
    record.device, record.kind, record.fit, record.beam, record.distance,
    record.face ?? null, record.span, record.received ?? null, record.soloSlot ?? null,
  ]);
}
