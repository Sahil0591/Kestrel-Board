// Loads fixture files as raw text through Vite (no Node typings needed).

const files = import.meta.glob<string>(['./*.pgn', './*.json'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** Raw text of `tests/fixtures/<name>`. Throws if the file does not exist. */
export function fixture(name: string): string {
  const text = files[`./${name}`];
  if (text === undefined) throw new Error(`missing fixture ${name}`);
  return text;
}
