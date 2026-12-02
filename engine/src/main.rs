//! The `kestrel` binary: a UCI engine on stdin and stdout, or `kestrel bench [depth]`.

fn main() -> std::io::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("bench") {
        let depth = args.get(1).and_then(|d| d.parse().ok());
        kestrel_engine::bench::run(depth, &mut |line| println!("{line}"));
        return Ok(());
    }
    kestrel_engine::uci::run(std::io::stdin().lock(), std::io::stdout())
}
