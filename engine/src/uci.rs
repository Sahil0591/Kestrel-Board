//! UCI protocol front end. Only the handshake exists so far; the full command set arrives in v2.

use std::io::{BufRead, Write};

/// Engine name reported over UCI.
pub const ENGINE_NAME: &str = "Kestrel";
/// Engine author reported over UCI.
pub const ENGINE_AUTHOR: &str = "Kestrel Board contributors";

/// The `id` lines sent in response to `uci`.
pub fn id_lines() -> Vec<String> {
    vec![
        format!("id name {ENGINE_NAME}"),
        format!("id author {ENGINE_AUTHOR}"),
    ]
}

/// Minimal UCI loop: answers `uci` and `isready`, stops on `quit` or end of input.
pub fn run(input: impl BufRead, mut output: impl Write) -> std::io::Result<()> {
    for line in input.lines() {
        match line?.trim() {
            "uci" => {
                for l in id_lines() {
                    writeln!(output, "{l}")?;
                }
                writeln!(output, "uciok")?;
            }
            "isready" => writeln!(output, "readyok")?,
            "quit" => break,
            _ => {}
        }
        output.flush()?;
    }
    output.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn id_lines_content() {
        assert_eq!(id_lines()[0], "id name Kestrel");
    }
}
