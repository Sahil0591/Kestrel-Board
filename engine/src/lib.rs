//! Kestrel chess engine library.

pub const ENGINE_NAME: &str = "Kestrel";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn engine_name() {
        assert_eq!(ENGINE_NAME, "Kestrel");
    }
}
