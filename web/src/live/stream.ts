// Splits a stream of PGN text into complete games. Chunks may end anywhere,
// even mid-line or mid-header, so text is handled line by line and an
// unfinished last line waits for the next chunk.
//
// A game is complete when:
// - the next game's header starts after its movetext (or after its header
//   block and a blank line, or repeats a header key of the current block,
//   as happens when a stream is cut mid-header), or
// - its movetext ends with a result token (1-0, 0-1, 1/2-1/2, *) and a blank
//   line follows.
// Braced comments may span lines. A line that looks like a header always
// starts a new game, so an unclosed brace in broken input cannot swallow the
// games after it.

const HEADER_RE = /^\[([A-Za-z0-9_]+)\s+"/;
const RESULT_END_RE = /(?:^|\s)(?:1-0|0-1|1\/2-1\/2|\*)$/;

type State = 'idle' | 'headers' | 'afterHeaders' | 'movetext';

export class PgnStreamSplitter {
  private partial = '';
  private lines: string[] = [];
  private state: State = 'idle';
  private commentDepth = 0;
  private endsWithResult = false;
  private readonly headerKeys = new Set<string>();

  /** Adds a chunk and returns the games it completed, in order. */
  push(chunk: string): string[] {
    const out: string[] = [];
    const text = this.partial + chunk;
    const parts = text.split('\n');
    this.partial = parts.pop() ?? '';
    for (const line of parts) this.handleLine(line, out);
    return out;
  }

  /** Ends the stream: returns whatever game is still buffered, complete or not. */
  flush(): string[] {
    const out: string[] = [];
    if (this.partial.length > 0) {
      const last = this.partial;
      this.partial = '';
      this.handleLine(last, out);
    }
    this.emit(out);
    return out;
  }

  private handleLine(raw: string, out: string[]): void {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const trimmed = line.trim();

    const header = HEADER_RE.exec(trimmed);
    if (header) {
      const key = header[1] ?? '';
      const repeated = this.headerKeys.has(key);
      if (this.state === 'movetext' || this.state === 'afterHeaders' || repeated) this.emit(out);
      this.headerKeys.add(key);
      this.lines.push(line);
      this.state = 'headers';
      return;
    }

    if (trimmed.length === 0) {
      if (this.state === 'movetext' && this.commentDepth === 0 && this.endsWithResult) {
        this.emit(out);
        return;
      }
      if (this.state === 'headers') this.state = 'afterHeaders';
      if (this.state !== 'idle') this.lines.push(line);
      return;
    }

    this.lines.push(line);
    this.state = 'movetext';
    this.scanMovetext(line);
  }

  /** Tracks braced comments and whether the text so far ends with a result. */
  private scanMovetext(line: string): void {
    let visible = '';
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (this.commentDepth > 0) {
        if (ch === '}') this.commentDepth = 0;
        continue;
      }
      if (ch === '{') {
        this.commentDepth = 1;
        visible += ' ';
      } else if (ch === ';') {
        break;
      } else {
        visible += ch;
      }
    }
    const tail = visible.trim();
    if (tail.length > 0) this.endsWithResult = RESULT_END_RE.test(tail);
  }

  private emit(out: string[]): void {
    const pgn = this.lines.join('\n').trim();
    if (pgn.length > 0) out.push(pgn);
    this.lines = [];
    this.state = 'idle';
    this.commentDepth = 0;
    this.endsWithResult = false;
    this.headerKeys.clear();
  }
}
