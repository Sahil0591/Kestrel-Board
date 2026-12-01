// Parses every ```mermaid block in the given markdown files.
// Usage: node mermaid-parse.mjs file.md [file2.md ...]
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>');
globalThis.window = dom.window;
globalThis.document = dom.window.document;
for (const key of ['Element', 'HTMLElement', 'SVGElement', 'Node', 'DOMParser']) {
  if (!(key in globalThis)) globalThis[key] = dom.window[key];
}

const { default: mermaid } = await import('mermaid');
mermaid.initialize({ startOnLoad: false });

let failures = 0;
let total = 0;
for (const file of process.argv.slice(2)) {
  const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const re = /^```mermaid[^\n]*\n([\s\S]*?)^```/gm;
  let match;
  let index = 0;
  while ((match = re.exec(text)) !== null) {
    index += 1;
    total += 1;
    const line = text.slice(0, match.index).split('\n').length;
    try {
      await mermaid.parse(match[1]);
    } catch (err) {
      failures += 1;
      const msg = String(err?.message ?? err).split('\n').slice(0, 4).join('\n    ');
      console.error(`${file}: mermaid block #${index} (line ${line}) failed to parse:\n    ${msg}`);
    }
  }
}
console.log(`mermaid: ${total} block(s) checked, ${failures} failed`);
process.exit(failures > 0 ? 1 : 0);
