// Builds the Kestrel engine (../engine) for wasm32-unknown-unknown in release
// mode and copies the module to public/engine/kestrel.wasm (gitignored). Run
// by predev, pretest and prebuild. Needs Rust with the wasm32-unknown-unknown
// target; cargo is taken from PATH or ~/.cargo/bin (where rustup installs it,
// for example in the Vercel build, see vercel.json).
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const engine = join(root, '..', 'engine');
const target = 'wasm32-unknown-unknown';
const built = join(engine, 'target', target, 'release', 'kestrel_engine.wasm');
const out = join(root, 'public', 'engine');

function findCargo() {
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const probe = spawnSync(exe, ['--version'], { stdio: 'ignore' });
  if (probe.status === 0) return exe;
  const local = join(homedir(), '.cargo', 'bin', exe);
  return existsSync(local) ? local : null;
}

const cargo = findCargo();
if (!cargo) {
  console.error(
    'build-kestrel: cargo not found. Install Rust (https://rustup.rs) and run ' +
      `"rustup target add ${target}".`,
  );
  process.exit(1);
}

const result = spawnSync(cargo, ['build', '--release', '--lib', '--target', target], {
  cwd: engine,
  stdio: 'inherit',
});
if (result.status !== 0 || !existsSync(built)) {
  console.error(
    `build-kestrel: cargo build failed. Is the target installed? "rustup target add ${target}"`,
  );
  process.exit(1);
}

mkdirSync(out, { recursive: true });
copyFileSync(built, join(out, 'kestrel.wasm'));
console.log('build-kestrel: copied kestrel.wasm to public/engine/');
