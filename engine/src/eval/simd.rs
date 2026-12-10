//! Vector versions of the two NNUE inner loops, with a scalar reference that gives the same
//! results (`docs/research/5-browser-speed.md`).
//!
//! - [`screlu_dot`]: `sum of clamp(a, 0, QA)^2 * w`. With `v = clamp(a, 0, QA)` the product
//!   `v * w` fits in 16 bits (the network loader checks `|w| <= MAX_OUTPUT_WEIGHT`), and a
//!   widening multiply-add by `v` again gives the 32-bit sums, so no lane ever overflows.
//! - [`update`]: subtracts and adds weight columns. Plain loops that the compiler vectorises;
//!   on x86-64 they are also compiled for AVX2 and picked when the CPU has it.

use super::nnue::{HIDDEN, QA};

/// Largest output weight for which `QA * w` fits in an `i16`.
pub const MAX_OUTPUT_WEIGHT: i16 = (i16::MAX as i32 / QA) as i16;

/// `sum over j of clamp(acc[j], 0, QA)^2 * w[j]`, the scalar reference.
pub fn screlu_dot_scalar(acc: &[i16; HIDDEN], w: &[i16]) -> i32 {
    acc.iter()
        .zip(&w[..HIDDEN])
        .map(|(&a, &w)| {
            let v = i32::from(a).clamp(0, QA);
            v * v * i32::from(w)
        })
        .sum()
}

/// `sum over j of clamp(acc[j], 0, QA)^2 * w[j]` with the fastest available instructions.
#[inline]
pub fn screlu_dot(acc: &[i16; HIDDEN], w: &[i16]) -> i32 {
    let w = &w[..HIDDEN];
    #[cfg(target_arch = "x86_64")]
    {
        if std::arch::is_x86_feature_detected!("avx2") {
            // SAFETY: AVX2 is available; slices are HIDDEN long (a multiple of 16).
            return unsafe { x86::screlu_dot_avx2(acc, w) };
        }
        // SAFETY: SSE2 is part of every x86-64 CPU.
        unsafe { x86::screlu_dot_sse2(acc, w) }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        wasm::screlu_dot(acc, w)
    }
    #[cfg(not(any(
        target_arch = "x86_64",
        all(target_arch = "wasm32", target_feature = "simd128")
    )))]
    {
        screlu_dot_scalar(acc, w)
    }
}

/// `acc -= each column in sub; acc += each column in add`, the scalar reference.
#[inline(always)]
fn update_body(acc: &mut [i16; HIDDEN], sub: &[&[i16; HIDDEN]], add: &[&[i16; HIDDEN]]) {
    for col in sub {
        for (a, w) in acc.iter_mut().zip(col.iter()) {
            *a = a.wrapping_sub(*w);
        }
    }
    for col in add {
        for (a, w) in acc.iter_mut().zip(col.iter()) {
            *a = a.wrapping_add(*w);
        }
    }
}

/// Scalar reference for [`update`].
pub fn update_scalar(acc: &mut [i16; HIDDEN], sub: &[&[i16; HIDDEN]], add: &[&[i16; HIDDEN]]) {
    update_body(acc, sub, add);
}

/// `acc -= each column in sub; acc += each column in add`.
#[inline]
pub fn update(acc: &mut [i16; HIDDEN], sub: &[&[i16; HIDDEN]], add: &[&[i16; HIDDEN]]) {
    #[cfg(target_arch = "x86_64")]
    {
        if std::arch::is_x86_feature_detected!("avx2") {
            // SAFETY: AVX2 is available.
            return unsafe { x86::update_avx2(acc, sub, add) };
        }
    }
    update_body(acc, sub, add);
}

#[cfg(target_arch = "x86_64")]
mod x86 {
    use super::{update_body, HIDDEN, QA};
    use std::arch::x86_64::*;

    #[target_feature(enable = "avx2")]
    pub unsafe fn update_avx2(
        acc: &mut [i16; HIDDEN],
        sub: &[&[i16; HIDDEN]],
        add: &[&[i16; HIDDEN]],
    ) {
        update_body(acc, sub, add);
    }

    #[target_feature(enable = "sse2")]
    pub unsafe fn screlu_dot_sse2(acc: &[i16; HIDDEN], w: &[i16]) -> i32 {
        let zero = _mm_setzero_si128();
        let qa = _mm_set1_epi16(QA as i16);
        let mut sum = _mm_setzero_si128();
        for i in (0..HIDDEN).step_by(8) {
            let a = _mm_loadu_si128(acc.as_ptr().add(i).cast());
            let wv = _mm_loadu_si128(w.as_ptr().add(i).cast());
            let v = _mm_min_epi16(_mm_max_epi16(a, zero), qa);
            let vw = _mm_mullo_epi16(v, wv);
            sum = _mm_add_epi32(sum, _mm_madd_epi16(vw, v));
        }
        let hi = _mm_shuffle_epi32::<0b01_00_11_10>(sum);
        let sum = _mm_add_epi32(sum, hi);
        let hi = _mm_shuffle_epi32::<0b10_11_00_01>(sum);
        _mm_cvtsi128_si32(_mm_add_epi32(sum, hi))
    }

    #[target_feature(enable = "avx2")]
    pub unsafe fn screlu_dot_avx2(acc: &[i16; HIDDEN], w: &[i16]) -> i32 {
        let zero = _mm256_setzero_si256();
        let qa = _mm256_set1_epi16(QA as i16);
        let mut sum = _mm256_setzero_si256();
        for i in (0..HIDDEN).step_by(16) {
            let a = _mm256_loadu_si256(acc.as_ptr().add(i).cast());
            let wv = _mm256_loadu_si256(w.as_ptr().add(i).cast());
            let v = _mm256_min_epi16(_mm256_max_epi16(a, zero), qa);
            let vw = _mm256_mullo_epi16(v, wv);
            sum = _mm256_add_epi32(sum, _mm256_madd_epi16(vw, v));
        }
        let s = _mm_add_epi32(
            _mm256_castsi256_si128(sum),
            _mm256_extracti128_si256::<1>(sum),
        );
        let hi = _mm_shuffle_epi32::<0b01_00_11_10>(s);
        let s = _mm_add_epi32(s, hi);
        let hi = _mm_shuffle_epi32::<0b10_11_00_01>(s);
        _mm_cvtsi128_si32(_mm_add_epi32(s, hi))
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod wasm {
    use super::{HIDDEN, QA};
    use std::arch::wasm32::*;

    pub fn screlu_dot(acc: &[i16; HIDDEN], w: &[i16]) -> i32 {
        let zero = i16x8_splat(0);
        let qa = i16x8_splat(QA as i16);
        let mut sum = i32x4_splat(0);
        for i in (0..HIDDEN).step_by(8) {
            // SAFETY: i + 8 <= HIDDEN for both slices; unaligned loads are allowed.
            let (a, wv) = unsafe {
                (
                    v128_load(acc.as_ptr().add(i).cast()),
                    v128_load(w.as_ptr().add(i).cast()),
                )
            };
            let v = i16x8_min(i16x8_max(a, zero), qa);
            let vw = i16x8_mul(v, wv);
            sum = i32x4_add(sum, i32x4_dot_i16x8(vw, v));
        }
        i32x4_extract_lane::<0>(sum)
            + i32x4_extract_lane::<1>(sum)
            + i32x4_extract_lane::<2>(sum)
            + i32x4_extract_lane::<3>(sum)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A small deterministic generator, so the test needs no dependency.
    fn rng(seed: &mut u64) -> i32 {
        *seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (*seed >> 33) as i32
    }

    #[test]
    fn vector_paths_match_scalar() {
        let mut seed = 42;
        for _ in 0..2000 {
            let mut acc = [0i16; HIDDEN];
            for a in acc.iter_mut() {
                *a = (rng(&mut seed) % 1200 - 400) as i16;
            }
            let w: Vec<i16> = (0..HIDDEN)
                .map(|_| {
                    let m = i32::from(MAX_OUTPUT_WEIGHT);
                    (rng(&mut seed) % (2 * m + 1) - m) as i16
                })
                .collect();
            assert_eq!(screlu_dot(&acc, &w), screlu_dot_scalar(&acc, &w));

            let cols: Vec<[i16; HIDDEN]> = (0..4)
                .map(|_| std::array::from_fn(|_| (rng(&mut seed) % 1000 - 500) as i16))
                .collect();
            let mut fast = acc;
            let mut slow = acc;
            update(&mut fast, &[&cols[0], &cols[1]], &[&cols[2], &cols[3]]);
            update_scalar(&mut slow, &[&cols[0], &cols[1]], &[&cols[2], &cols[3]]);
            assert_eq!(fast, slow);
        }
    }

    #[test]
    fn extreme_values_match_scalar() {
        let acc = [i16::MAX; HIDDEN];
        let w = [MAX_OUTPUT_WEIGHT; HIDDEN];
        assert_eq!(screlu_dot(&acc, &w), screlu_dot_scalar(&acc, &w));
        let w = [-MAX_OUTPUT_WEIGHT; HIDDEN];
        assert_eq!(screlu_dot(&acc, &w), screlu_dot_scalar(&acc, &w));
    }
}
