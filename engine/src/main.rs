fn main() -> std::io::Result<()> {
    kestrel_engine::uci::run(std::io::stdin().lock(), std::io::stdout().lock())
}
