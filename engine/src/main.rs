//! The `kestrel` binary: a UCI engine on stdin and stdout, `kestrel bench [depth]`, or
//! `kestrel datagen OUT.txt [games] [nodes] [seed]` (self-play training data).

use std::fs::File;
use std::io::BufWriter;

fn main() -> std::io::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("datagen") {
        let Some(path) = args.get(1) else {
            eprintln!("usage: kestrel datagen OUT.txt [games] [nodes] [seed]");
            std::process::exit(2);
        };
        let mut config = kestrel_engine::datagen::Config::default();
        let number =
            |i: usize, default: u64| args.get(i).and_then(|v| v.parse().ok()).unwrap_or(default);
        config.games = number(2, config.games);
        config.nodes = number(3, config.nodes);
        config.seed = number(4, config.seed);
        let mut out = BufWriter::new(File::create(path)?);
        let stats =
            kestrel_engine::datagen::run(&config, &mut out, &mut |line| eprintln!("{line}"))?;
        eprintln!("{stats:?}");
        return Ok(());
    }
    if args.first().map(String::as_str) == Some("bench") {
        let depth = args.get(1).and_then(|d| d.parse().ok());
        kestrel_engine::bench::run(depth, &mut |line| println!("{line}"));
        return Ok(());
    }
    kestrel_engine::uci::run(std::io::stdin().lock(), std::io::stdout())
}
