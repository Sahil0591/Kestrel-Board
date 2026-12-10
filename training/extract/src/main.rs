//! `kestrel-extract [--valid-every N] [--limit N] TRAIN.txt VALID.txt < lichess_db_eval.jsonl.zst`
//!
//! Reads the zstd-compressed Lichess evaluation database from standard input (so it can be
//! streamed straight from the download), keeps the positions that pass the filters and
//! writes every `N`th kept line (default 200) to the validation file, the rest to the
//! training file. Counts per outcome go to standard error.

use std::fs::File;
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::process::ExitCode;

use kestrel_extract::{process_line, Outcome};

#[derive(Default)]
struct Counts {
    lines: u64,
    kept: u64,
    malformed: u64,
    mate: u64,
    extreme: u64,
    in_check: u64,
    tactical: u64,
}

impl Counts {
    fn report(&self) {
        eprintln!(
            "lines {} kept {} malformed {} mate {} extreme {} in_check {} tactical {}",
            self.lines,
            self.kept,
            self.malformed,
            self.mate,
            self.extreme,
            self.in_check,
            self.tactical
        );
    }
}

fn main() -> ExitCode {
    let mut valid_every = 200u64;
    let mut limit = u64::MAX;
    let mut paths = Vec::new();
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--valid-every" => valid_every = args.next().and_then(|v| v.parse().ok()).unwrap_or(0),
            "--limit" => limit = args.next().and_then(|v| v.parse().ok()).unwrap_or(0),
            _ => paths.push(arg),
        }
    }
    if paths.len() != 2 || valid_every == 0 || limit == 0 {
        eprintln!(
            "usage: kestrel-extract [--valid-every N] [--limit N] TRAIN.txt VALID.txt < db.jsonl.zst"
        );
        return ExitCode::FAILURE;
    }
    match run(&paths[0], &paths[1], valid_every, limit) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("error: {e}");
            ExitCode::FAILURE
        }
    }
}

fn run(train: &str, valid: &str, valid_every: u64, limit: u64) -> io::Result<()> {
    let input = BufReader::with_capacity(1 << 20, zstd::Decoder::new(io::stdin().lock())?);
    let mut train = BufWriter::with_capacity(1 << 20, File::create(train)?);
    let mut valid = BufWriter::with_capacity(1 << 20, File::create(valid)?);
    let mut c = Counts::default();
    for line in input.lines() {
        let line = line?;
        c.lines += 1;
        match process_line(&line) {
            Outcome::Kept(out) => {
                c.kept += 1;
                let file = if c.kept % valid_every == 0 {
                    &mut valid
                } else {
                    &mut train
                };
                writeln!(file, "{out}")?;
            }
            Outcome::Malformed => c.malformed += 1,
            Outcome::Mate => c.mate += 1,
            Outcome::Extreme => c.extreme += 1,
            Outcome::InCheck => c.in_check += 1,
            Outcome::Tactical => c.tactical += 1,
        }
        if c.lines % 10_000_000 == 0 {
            c.report();
        }
        if c.lines >= limit {
            break;
        }
    }
    train.flush()?;
    valid.flush()?;
    c.report();
    Ok(())
}
