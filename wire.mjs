// 线路层：把两次 TCP 连接的十六进制分片重建成换行分隔的 JSON 信封。
// 分片边界没有消息含义，因此用跨字节的行缓冲成帧，并保留连接与会话来源。

export function concatChunks(chunks, encoding = 'hex') {
  return Buffer.concat(chunks.map(chunk => Buffer.from(chunk, encoding)));
}

// 任意字节边界成帧：保留每条信封来自第几次连接（重连批次）与局部行号。
export function frameEnvelopes(connections) {
  const envelopes = [];
  let carry = '';
  connections.forEach((chunks, connection) => {
    carry += concatChunks(chunks).toString('utf8');
    const lines = carry.split('\n');
    carry = lines.pop(); // 最后一段可能是不完整行，留给下一批连接
    let lineNo = 0;
    for (const line of lines) {
      if (line.length === 0) continue;
      envelopes.push({ connection, line: lineNo++, ...JSON.parse(line) });
    }
  });
  if (carry.length > 0) {
    throw new Error('线路末存在未以换行结束的残片');
  }
  return envelopes;
}

// 重连后上送的旧扫描片仍要挂回原批次：一次全量成帧，再按连接/会话分组，不做跨连接重排。
export function reconstructSessions(wire) {
  const envelopes = frameEnvelopes(wire);
  const sessions = new Map();
  for (const envelope of envelopes) {
    const key = envelope.session;
    if (!sessions.has(key)) sessions.set(key, []);
    sessions.get(key).push({
      connection: envelope.connection,
      channel: envelope.channel,
      record: envelope.record,
    });
  }
  return { batches: groupByConnection(envelopes), sessions };
}

function groupByConnection(envelopes) {
  const batches = new Map();
  for (const envelope of envelopes) {
    if (!batches.has(envelope.connection)) batches.set(envelope.connection, []);
    batches.get(envelope.connection).push(envelope);
  }
  return [...batches.entries()].sort((a, b) => a[0] - b[0])
    .map(([connection, env]) => ({ connection, envelopes: env }));
}
