const REQ_HEADER = /^### (REQ-[A-Za-z0-9-]+)[ \t]+(\S.*?)\s*$/;

export function parseBlocks(markdown) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const preamble = [];
  const reqs = [];
  let current = null;
  for (const line of lines) {
    const match = line.match(REQ_HEADER);
    if (match) {
      if (current) reqs.push(finish(current));
      current = { id: match[1], title: match[2], lines: [] };
    } else if (current) {
      current.lines.push(line);
    } else {
      preamble.push(line);
    }
  }
  if (current) reqs.push(finish(current));
  return { preamble, reqs };
}

function finish(current) {
  return {
    id: current.id,
    title: current.title,
    body: current.lines.join('\n').replace(/^\n+/, '').replace(/\s+$/, ''),
  };
}

export function parseDelta(markdown) {
  const text = markdown.replace(/\r\n/g, '\n');
  const parts = text.split(/^## /m);
  const errors = [];
  const buckets = { ADDED: [], MODIFIED: [], REMOVED: [] };
  const preamble = parts[0] || '';
  if (/^### REQ-/m.test(preamble)) {
    errors.push('requirement nằm ngoài mục ADDED, MODIFIED hoặc REMOVED');
  }
  for (const part of parts.slice(1)) {
    const breakAt = part.indexOf('\n');
    const title = (breakAt === -1 ? part : part.slice(0, breakAt)).trim();
    const body = breakAt === -1 ? '' : part.slice(breakAt + 1);
    const kind = title.split(/\s+/)[0];
    if (!Object.prototype.hasOwnProperty.call(buckets, kind)) continue;
    buckets[kind].push(...parseBlocks(body).reqs);
  }
  for (const kind of Object.keys(buckets)) {
    const seen = new Set();
    for (const req of buckets[kind]) {
      if (seen.has(req.id)) errors.push(`${kind} lặp ${req.id}`);
      seen.add(req.id);
    }
  }
  return { added: buckets.ADDED, modified: buckets.MODIFIED, removed: buckets.REMOVED, errors };
}

export function renderSpec(preambleLines, reqs) {
  const head = preambleLines.join('\n').replace(/\s+$/, '');
  const blocks = reqs.map((req) => `### ${req.id} ${req.title}\n\n${req.body}`.trimEnd());
  if (!head) return `${blocks.join('\n\n')}\n`;
  if (blocks.length === 0) return `${head}\n`;
  return `${head}\n\n${blocks.join('\n\n')}\n`;
}

export function mergeSpec(capability, baseMarkdown, delta) {
  const errors = [...delta.errors];
  const base = baseMarkdown
    ? parseBlocks(baseMarkdown)
    : { preamble: [`# ${capability}`, ''], reqs: [] };
  const reqs = base.reqs.map((req) => ({ ...req }));
  const indexOf = () => new Map(reqs.map((req, index) => [req.id, index]));
  let index = indexOf();

  for (const req of delta.removed) {
    if (!index.has(req.id)) {
      errors.push(`REMOVED ${req.id} không có trong spec ${capability}`);
      continue;
    }
    reqs.splice(index.get(req.id), 1);
    index = indexOf();
  }
  for (const req of delta.modified) {
    if (!index.has(req.id)) {
      errors.push(`MODIFIED ${req.id} không có trong spec ${capability}`);
      continue;
    }
    reqs[index.get(req.id)] = { id: req.id, title: req.title, body: req.body };
  }
  for (const req of delta.added) {
    if (index.has(req.id)) {
      errors.push(`ADDED ${req.id} đã tồn tại trong spec ${capability}`);
      continue;
    }
    reqs.push({ id: req.id, title: req.title, body: req.body });
    index.set(req.id, reqs.length - 1);
  }
  if (errors.length) return { errors, markdown: null };
  return { errors: [], markdown: renderSpec(base.preamble, reqs) };
}
