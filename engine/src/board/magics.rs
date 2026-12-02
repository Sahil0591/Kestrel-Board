//! Magic numbers for slider attack lookup, plus the slow reference code they are built and checked with.
//!
//! The constants were found offline by [`find_magic`] (a trial-and-error search over sparse random
//! numbers from a fixed-seed xorshift generator) and pasted here, so startup only has to fill the
//! lookup tables. To regenerate them run
//! `cargo test --release --lib print_magics -- --ignored --nocapture`.

/// Rook ray directions as (file step, rank step).
pub(crate) const ROOK_DIRS: [(i8, i8); 4] = [(1, 0), (-1, 0), (0, 1), (0, -1)];
/// Bishop ray directions as (file step, rank step).
pub(crate) const BISHOP_DIRS: [(i8, i8); 4] = [(1, 1), (1, -1), (-1, 1), (-1, -1)];

/// Slider attacks from `sq` given occupancy `occ`, walking each ray square by square.
pub(crate) fn slider_attacks_slow(sq: usize, occ: u64, dirs: &[(i8, i8); 4]) -> u64 {
    let mut attacks = 0;
    for &(df, dr) in dirs {
        let (mut f, mut r) = ((sq % 8) as i8, (sq / 8) as i8);
        loop {
            f += df;
            r += dr;
            if !(0..8).contains(&f) || !(0..8).contains(&r) {
                break;
            }
            let bit = 1u64 << (r * 8 + f);
            attacks |= bit;
            if occ & bit != 0 {
                break;
            }
        }
    }
    attacks
}

/// Squares whose occupancy matters for a slider on `sq`: every ray square except the last one
/// before the board edge.
pub(crate) fn relevant_mask(sq: usize, dirs: &[(i8, i8); 4]) -> u64 {
    let mut mask = 0;
    for &(df, dr) in dirs {
        let (mut f, mut r) = ((sq % 8) as i8, (sq / 8) as i8);
        loop {
            f += df;
            r += dr;
            let (nf, nr) = (f + df, r + dr);
            if !(0..8).contains(&nf) || !(0..8).contains(&nr) {
                break;
            }
            mask |= 1u64 << (r * 8 + f);
        }
    }
    mask
}

/// Searches for a magic for `sq` with a deterministic xorshift generator seeded by `seed`.
#[cfg(test)]
pub(crate) fn find_magic(sq: usize, dirs: &[(i8, i8); 4], seed: u64) -> u64 {
    let mask = relevant_mask(sq, dirs);
    let bits = mask.count_ones();
    let size = 1usize << bits;
    let mut occs = Vec::with_capacity(size);
    let mut refs = Vec::with_capacity(size);
    let mut sub = 0u64;
    loop {
        occs.push(sub);
        refs.push(slider_attacks_slow(sq, sub, dirs));
        sub = sub.wrapping_sub(mask) & mask;
        if sub == 0 {
            break;
        }
    }
    let mut state = seed;
    let mut next = || {
        state ^= state >> 12;
        state ^= state << 25;
        state ^= state >> 27;
        state.wrapping_mul(0x2545_F491_4F6C_DD1D)
    };
    let mut used = vec![0u64; size];
    let mut epoch = vec![0u32; size];
    let mut attempt = 0u32;
    loop {
        let magic = next() & next() & next();
        if (mask.wrapping_mul(magic) >> 56).count_ones() < 6 {
            continue;
        }
        attempt += 1;
        let ok = occs.iter().zip(&refs).all(|(&o, &a)| {
            let idx = (o.wrapping_mul(magic) >> (64 - bits)) as usize;
            if epoch[idx] != attempt {
                epoch[idx] = attempt;
                used[idx] = a;
                true
            } else {
                used[idx] == a
            }
        });
        if ok {
            return magic;
        }
    }
}

/// Rook magics, indexed by square (a1 = 0).
pub(crate) const ROOK_MAGICS: [u64; 64] = [
    0x2180008020184000,
    0x2040100040002000,
    0x4300102000420900,
    0x4500100020050008,
    0x0280040081080002,
    0x0500040008010042,
    0x4480208002000100,
    0x0200002082004104,
    0x8404800440008021,
    0x0035004001002080,
    0x01C0808010002000,
    0x00020012004188A0,
    0x3420800400800802,
    0x0003000400280300,
    0x0012000102008408,
    0x00430000885F0002,
    0x4000208000804000,
    0x2540028060008340,
    0xC010002020040800,
    0x4050010008102100,
    0x0004808008000400,
    0xC180808004000200,
    0x0088040048019002,
    0x00020A000080410C,
    0x2080004840002002,
    0xB420200040401000,
    0x1020001010020400,
    0x0020090100201003,
    0x4200080080800400,
    0x0002000200041008,
    0x0010500400824108,
    0x060A124200042881,
    0x0000804008800020,
    0x0021002085004000,
    0x0000100080802002,
    0x0000082012004200,
    0x0010080080800400,
    0x0505040080800200,
    0x2880080104001002,
    0x0010269102000844,
    0x8000804000208000,
    0x0400201000404002,
    0x3100100020008080,
    0x0123001002090020,
    0x3800080004008080,
    0x4101001400090026,
    0x4040900201040008,
    0x00A410891842000C,
    0x8010800030400080,
    0x0860400020008080,
    0x4200110020004100,
    0x4810030111082100,
    0x0012000904201200,
    0x8014010040020040,
    0x000001281002C400,
    0x0008188044050200,
    0x0080281102004082,
    0xD180400021008011,
    0x0205082000410211,
    0x6A04042009001001,
    0x1007000800040211,
    0x0002001008040102,
    0x0021000C020040A1,
    0xA48000C084130022,
];

/// Bishop magics, indexed by square (a1 = 0).
pub(crate) const BISHOP_MAGICS: [u64; 64] = [
    0x1004901200411200,
    0x0010044800882010,
    0x0404980083000008,
    0x0A44440180000000,
    0x0004030800040060,
    0x10008260200045C0,
    0x0506008460280106,
    0x0082821310010400,
    0x0201060802040400,
    0x0510103408C40040,
    0x005A100400902002,
    0x8104290401000250,
    0x0000411040200000,
    0x0802110420840568,
    0x0000084410051008,
    0x0002010101012005,
    0x1120000420440100,
    0x81042020080A2441,
    0x3881040208010100,
    0x0008400404000A00,
    0x0290840400A02100,
    0x0001000A0090A410,
    0xA000502208040400,
    0xC111000A41209000,
    0x0284400010104108,
    0x0984600810222080,
    0x0408040208002020,
    0x8012080094004108,
    0x0054040000410041,
    0x0002002012101000,
    0x0408108000420820,
    0x00A2008800240128,
    0x8021201108608480,
    0x028E0A1010A00100,
    0x00010801000A0C00,
    0x0080C20080080080,
    0x0421010400320020,
    0x0000902100008082,
    0x1401312402220208,
    0x0042040034010080,
    0x2020820840812000,
    0x1002014402002000,
    0x0402910808001104,
    0x810004420480C808,
    0x6101080100400402,
    0x1020081001200242,
    0x49B0840800800440,
    0x0844240042088240,
    0x800C121804B40180,
    0x004094041104000E,
    0x0440004404040430,
    0x0800000820A80800,
    0x00300A4005010200,
    0x00002584080A0900,
    0x0020090108008800,
    0x8110101242424802,
    0x04028202A2200200,
    0x02803182A8080200,
    0x0000080025080808,
    0x8004000000840400,
    0x0902000022024400,
    0x0800104008322420,
    0x8618214204010400,
    0x2442A01A02184100,
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore]
    fn print_magics() {
        for (name, dirs) in [("ROOK", &ROOK_DIRS), ("BISHOP", &BISHOP_DIRS)] {
            println!("pub(crate) const {name}_MAGICS: [u64; 64] = [");
            for sq in 0..64 {
                let m = find_magic(sq, dirs, 0x4B45_5354_5245_4C00 ^ (sq as u64 + 1));
                println!("    0x{m:016X},");
            }
            println!("];");
        }
    }

    #[test]
    fn masks_have_expected_sizes() {
        assert_eq!(relevant_mask(0, &ROOK_DIRS).count_ones(), 12);
        assert_eq!(relevant_mask(27, &ROOK_DIRS).count_ones(), 10);
        assert_eq!(relevant_mask(0, &BISHOP_DIRS).count_ones(), 6);
        assert_eq!(relevant_mask(27, &BISHOP_DIRS).count_ones(), 9);
    }
}
