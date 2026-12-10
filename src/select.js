// Tiny arrow-key multi-select. Pure state functions plus a raw-mode runner.

export function initialState(options, selected, allowEmpty = false) {
  return { options, cursor: 0, selected: new Set(selected), done: false, aborted: false, error: '', allowEmpty };
}

export function reduce(state, key) {
  const next = { ...state, selected: new Set(state.selected), error: '' };
  const count = state.options.length;
  if (key === 'up' || key === 'k') next.cursor = (state.cursor - 1 + count) % count;
  else if (key === 'down' || key === 'j') next.cursor = (state.cursor + 1) % count;
  else if (key === 'space') {
    const value = state.options[state.cursor].value;
    if (next.selected.has(value)) next.selected.delete(value);
    else next.selected.add(value);
  } else if (key === 'enter') {
    if (next.selected.size === 0 && !state.allowEmpty) next.error = 'Select at least one (Space).';
    else next.done = true;
  } else if (key === 'abort') next.aborted = true;
  return next;
}

export function values(state) {
  return state.options.map((option) => option.value).filter((value) => state.selected.has(value));
}

export function render(title, state) {
  const lines = [`? ${title}  (↑/↓ move, Space select, Enter confirm)`];
  state.options.forEach((option, index) => {
    const pointer = index === state.cursor ? '❯' : ' ';
    const box = state.selected.has(option.value) ? '◉' : '◯';
    lines.push(`${pointer} ${box} ${option.label}`);
  });
  if (state.error) lines.push(`  ${state.error}`);
  return lines;
}

export function tokenize(data) {
  const keys = [];
  const text = String(data);
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\u001b' && text[i + 1] === '[') {
      const code = text[i + 2];
      i += 2;
      if (code === 'A') keys.push('up');
      else if (code === 'B') keys.push('down');
      continue;
    }
    if (ch === ' ') keys.push('space');
    else if (ch === '\r' || ch === '\n') keys.push('enter');
    else if (ch === '\u0003' || ch === '\u0004') keys.push('abort');
    else if (ch === 'k' || ch === 'j') keys.push(ch);
  }
  return keys;
}

export class KeyReader {
  constructor(input) {
    this.input = input;
    this.queue = [];
    this.waiting = null;
    this.onData = (data) => {
      this.queue.push(...tokenize(data));
      this.flush();
    };
    this.onEnd = () => {
      this.queue.push('abort');
      this.flush();
    };
    if (input.isTTY && input.setRawMode) input.setRawMode(true);
    input.on('data', this.onData);
    input.on('end', this.onEnd);
    input.resume();
  }

  flush() {
    if (this.waiting && this.queue.length) {
      const resolve = this.waiting;
      this.waiting = null;
      resolve(this.queue.shift());
    }
  }

  next() {
    return new Promise((resolve) => {
      this.waiting = resolve;
      this.flush();
    });
  }

  close() {
    this.input.off('data', this.onData);
    this.input.off('end', this.onEnd);
    if (this.input.isTTY && this.input.setRawMode) this.input.setRawMode(false);
    this.input.pause();
  }
}

// Returns the chosen values, or null when the user aborts.
export async function multiSelect({ title, options, selected, keys, output, allowEmpty = false }) {
  let state = initialState(options, selected, allowEmpty);
  let drawn = 0;
  const draw = (lines) => {
    if (drawn) output.write(`\u001b[${drawn}A\u001b[0J`);
    output.write(`${lines.join('\n')}\n`);
    drawn = lines.length;
  };
  draw(render(title, state));
  while (!state.done && !state.aborted) {
    state = reduce(state, await keys.next());
    if (!state.done && !state.aborted) draw(render(title, state));
  }
  if (state.aborted) return null;
  const picked = values(state);
  draw([`✔ ${title}: ${options.filter((option) => picked.includes(option.value)).map((option) => option.label).join(', ') || 'none'}`]);
  return picked;
}

// Single-select (radio): the cursor is the choice. Same keys, Space or Enter confirms.
export function initialSingle(options, selected) {
  const index = options.findIndex((option) => option.value === selected);
  return { options, cursor: index === -1 ? 0 : index, done: false, aborted: false };
}

export function reduceSingle(state, key) {
  const next = { ...state };
  const count = state.options.length;
  if (key === 'up' || key === 'k') next.cursor = (state.cursor - 1 + count) % count;
  else if (key === 'down' || key === 'j') next.cursor = (state.cursor + 1) % count;
  else if (key === 'space' || key === 'enter') next.done = true;
  else if (key === 'abort') next.aborted = true;
  return next;
}

export function renderSingle(title, state) {
  const lines = [`? ${title}  (↑/↓ move, Enter confirm)`];
  state.options.forEach((option, index) => {
    const pointer = index === state.cursor ? '❯' : ' ';
    const dot = index === state.cursor ? '●' : '○';
    lines.push(`${pointer} ${dot} ${option.label}`);
  });
  return lines;
}

// Returns the chosen value, or null when the user aborts.
export async function singleSelect({ title, options, selected, keys, output }) {
  let state = initialSingle(options, selected);
  let drawn = 0;
  const draw = (lines) => {
    if (drawn) output.write(`\u001b[${drawn}A\u001b[0J`);
    output.write(`${lines.join('\n')}\n`);
    drawn = lines.length;
  };
  draw(renderSingle(title, state));
  while (!state.done && !state.aborted) {
    state = reduceSingle(state, await keys.next());
    if (!state.done && !state.aborted) draw(renderSingle(title, state));
  }
  if (state.aborted) return null;
  const picked = options[state.cursor];
  draw([`✔ ${title}: ${picked.label}`]);
  return picked.value;
}
