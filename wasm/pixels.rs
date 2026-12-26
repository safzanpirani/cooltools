// Pixel work a GPU is bad at because every step depends on the one before:
// error diffusion, palette search and GIF compression.
// Build: npm run build:wasm (needs rustc with wasm32-unknown-unknown)
#![no_std]
#![no_main]
use core::arch::wasm32::*;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    unreachable()
}

extern "C" {
    static __heap_base: u8;
}

// The caller lays out its buffers itself, starting at the returned address.
#[no_mangle]
pub unsafe extern "C" fn reserve(bytes: usize) -> usize {
    let base = (&__heap_base as *const u8 as usize + 15) & !15;
    let need = base + bytes;
    let have = memory_size(0) << 16;
    if need > have && memory_grow(0, (need - have + 0xffff) >> 16) == usize::MAX {
        return 0;
    }
    base
}

const LANE: usize = 256; // palette is r[256] g[256] b[256], padded with far values

#[inline(always)]
unsafe fn nearest(pal: *const f32, n: usize, r: f32, g: f32, b: f32) -> (usize, f32) {
    let (vr, vg, vb) = (f32x4_splat(r), f32x4_splat(g), f32x4_splat(b));
    let (wr, wg, wb) = (f32x4_splat(0.30), f32x4_splat(0.50), f32x4_splat(0.20));
    let mut best = f32x4_splat(f32::MAX);
    let mut at = i32x4_splat(0);
    let mut idx = i32x4(0, 1, 2, 3);
    let four = i32x4_splat(4);
    let mut i = 0;
    while i < n {
        let dr = f32x4_sub(v128_load(pal.add(i) as *const v128), vr);
        let dg = f32x4_sub(v128_load(pal.add(LANE + i) as *const v128), vg);
        let db = f32x4_sub(v128_load(pal.add(2 * LANE + i) as *const v128), vb);
        let d = f32x4_add(
            f32x4_add(f32x4_mul(f32x4_mul(dr, dr), wr), f32x4_mul(f32x4_mul(dg, dg), wg)),
            f32x4_mul(f32x4_mul(db, db), wb),
        );
        let m = f32x4_lt(d, best);
        best = v128_bitselect(d, best, m);
        at = v128_bitselect(idx, at, m);
        idx = i32x4_add(idx, four);
        i += 4;
    }
    let mut d = f32x4_extract_lane::<0>(best);
    let mut k = i32x4_extract_lane::<0>(at);
    macro_rules! lane {
        ($l:literal) => {
            let e = f32x4_extract_lane::<$l>(best);
            if e < d {
                d = e;
                k = i32x4_extract_lane::<$l>(at);
            }
        };
    }
    lane!(1);
    lane!(2);
    lane!(3);
    (k as usize, d)
}

// Nearest palette entry for every color at 5 bits per channel, and the palette
// as vectors. Looking colors up instead of searching keeps the chain from one
// pixel to the next short, which is what limits error diffusion.
#[no_mangle]
pub unsafe extern "C" fn index(pal: *const f32, n: usize, lut: *mut u8, colors: *mut v128) {
    for i in 0..n {
        *colors.add(i) = f32x4(*pal.add(i), *pal.add(LANE + i), *pal.add(2 * LANE + i), 255.0);
    }
    for i in 0..32768usize {
        let c = |shift: usize| ((i >> shift) & 31) as f32 * (255.0 / 31.0);
        *lut.add(i) = nearest(pal, n, c(10), c(5), c(0)).0 as u8;
    }
}

// error passed on within the row (next, one after) and to the rows below (dx, dy, weight)
struct Kernel<const K: usize> {
    next: f32,
    after: f32,
    below: [(isize, usize, f32); K],
}
const FLOYD: Kernel<3> = Kernel { next: 7.0 / 16.0, after: 0.0, below: [(-1, 1, 3.0 / 16.0), (0, 1, 5.0 / 16.0), (1, 1, 1.0 / 16.0)] };
const ATKINSON: Kernel<4> = Kernel { next: 0.125, after: 0.125, below: [(-1, 1, 0.125), (0, 1, 0.125), (1, 1, 0.125), (0, 2, 0.125)] };
const JARVIS: Kernel<10> = Kernel {
    next: 7.0 / 48.0,
    after: 5.0 / 48.0,
    below: [
        (-2, 1, 3.0 / 48.0), (-1, 1, 5.0 / 48.0), (0, 1, 7.0 / 48.0), (1, 1, 5.0 / 48.0), (2, 1, 3.0 / 48.0),
        (-2, 2, 1.0 / 48.0), (-1, 2, 3.0 / 48.0), (0, 2, 5.0 / 48.0), (1, 2, 3.0 / 48.0), (2, 2, 1.0 / 48.0),
    ],
};

#[inline(always)]
unsafe fn diffuse_with<const K: usize>(
    kernel: &Kernel<K>, px: *mut u8, w: usize, h: usize, lut: *const u8, colors: *const v128, spread: f32, idx: *mut u8, err: *mut v128,
) {
    let row = w + 4;
    let zero = f32x4_splat(0.0);
    let top = f32x4_splat(255.0);
    let to_lut = f32x4(31.0 / 255.0, 31.0 / 255.0, 31.0 / 255.0, 0.0);
    let half = f32x4_splat(0.5);
    let places = i32x4(1024, 32, 1, 0);
    for i in 0..row * 3 {
        *err.add(i) = zero;
    }
    let next = f32x4_splat(kernel.next * spread);
    let after = f32x4_splat(kernel.after * spread);
    let mut step = [zero; K];
    for k in 0..K {
        step[k] = f32x4_splat(kernel.below[k].2 * spread);
    }
    for y in 0..h {
        let rows = [err.add((y % 3) * row + 2), err.add(((y + 1) % 3) * row + 2), err.add(((y + 2) % 3) * row + 2)];
        let back = y & 1 == 1;
        let (mut one, mut two) = (zero, zero);
        for i in 0..w {
            let x = if back { w - 1 - i } else { i };
            let p = px.add((y * w + x) * 4);
            let raw = v128_load32_zero(p as *const u32);
            let own = f32x4_convert_i32x4(u32x4_extend_low_u16x8(u16x8_extend_low_u8x16(raw)));
            let given = f32x4_add(own, *rows[0].add(x));
            let c = f32x4_min(f32x4_max(f32x4_add(given, one), zero), top);
            let q5 = i32x4_mul(i32x4_trunc_sat_f32x4(f32x4_add(f32x4_mul(c, to_lut), half)), places);
            let at = i32x4_extract_lane::<0>(q5) + i32x4_extract_lane::<1>(q5) + i32x4_extract_lane::<2>(q5);
            let k = *lut.add(at as usize) as usize;
            let q = *colors.add(k);
            let e = f32x4_sub(c, q);
            one = f32x4_add(two, f32x4_mul(e, next));
            two = f32x4_mul(e, after);
            for j in 0..K {
                let dx = if back { -kernel.below[j].0 } else { kernel.below[j].0 };
                let t = rows[kernel.below[j].1].offset(x as isize + dx);
                *t = f32x4_add(*t, f32x4_mul(e, step[j]));
            }
            *idx.add(y * w + x) = k as u8;
            let i32s = i32x4_trunc_sat_f32x4(q);
            let u16s = u16x8_narrow_i32x4(i32s, i32s);
            v128_store32_lane::<0>(u8x16_narrow_i16x8(u16s, u16s), p as *mut u32);
        }
        for i in 0..row {
            *err.add((y % 3) * row + i) = zero;
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn diffuse(
    px: *mut u8, w: usize, h: usize, lut: *const u8, colors: *const v128, method: usize, spread: f32, idx: *mut u8, err: *mut v128,
) {
    match method {
        0 => diffuse_with(&FLOYD, px, w, h, lut, colors, spread, idx, err),
        1 => diffuse_with(&ATKINSON, px, w, h, lut, colors, spread, idx, err),
        _ => diffuse_with(&JARVIS, px, w, h, lut, colors, spread, idx, err),
    }
}

// Palette of a picture. Starting from the most different colors keeps small
// accents that averaging would lose; `warm` refines the palette already there.
#[no_mangle]
pub unsafe extern "C" fn palette(px: *const u8, count: usize, k: usize, pal: *mut f32, warm: u32, rounds: usize, scratch: *mut f32) {
    let at = |i: usize| {
        let p = px.add(i * 4);
        (*p as f32, *p.add(1) as f32, *p.add(2) as f32)
    };
    let put = |i: usize, c: (f32, f32, f32)| {
        *pal.add(i) = c.0;
        *pal.add(LANE + i) = c.1;
        *pal.add(2 * LANE + i) = c.2;
    };
    for i in 0..LANE {
        if warm == 0 || i >= k {
            put(i, (1.0e6, 1.0e6, 1.0e6));
        }
    }
    if warm == 0 {
        let mut dark = 0;
        let mut low = f32::MAX;
        for i in 0..count {
            let c = at(i);
            let l = c.0 * 0.3 + c.1 * 0.6 + c.2 * 0.1;
            if l < low {
                low = l;
                dark = i;
            }
            *scratch.add(i) = f32::MAX;
        }
        put(0, at(dark));
        for j in 1..k {
            let c = (*pal.add(j - 1), *pal.add(LANE + j - 1), *pal.add(2 * LANE + j - 1));
            let mut far = 0;
            let mut best = -1.0;
            for i in 0..count {
                let p = at(i);
                let (r, g, b) = (p.0 - c.0, p.1 - c.1, p.2 - c.2);
                let d = r * r * 0.3 + g * g * 0.5 + b * b * 0.2;
                let s = scratch.add(i);
                if d < *s {
                    *s = d;
                }
                if *s > best {
                    best = *s;
                    far = i;
                }
            }
            put(j, at(far));
        }
    }
    for _ in 0..rounds {
        for i in 0..k * 4 {
            *scratch.add(i) = 0.0;
        }
        for i in 0..count {
            let c = at(i);
            let (j, _) = nearest(pal, k, c.0, c.1, c.2);
            let s = scratch.add(j * 4);
            *s += c.0;
            *s.add(1) += c.1;
            *s.add(2) += c.2;
            *s.add(3) += 1.0;
        }
        let mut empty = false;
        for j in 0..k {
            let s = scratch.add(j * 4);
            let n = *s.add(3);
            if n > 0.0 {
                put(j, (*s / n, *s.add(1) / n, *s.add(2) / n));
            } else if warm != 0 {
                put(j, (1.0e6, 1.0e6, 1.0e6));
                empty = true;
            }
        }
        // entries the picture does not use take the samples farthest from the
        // colours it does, so warming can acquire a new scene's colours
        if empty {
            for i in 0..count {
                let c = at(i);
                *scratch.add(i) = nearest(pal, k, c.0, c.1, c.2).1;
            }
            for j in 0..k {
                if *pal.add(j) < 1.0e6 {
                    continue;
                }
                let mut far = 0;
                let mut best = 0.0;
                for i in 0..count {
                    let d = *scratch.add(i);
                    if d > best {
                        best = d;
                        far = i;
                    }
                }
                if best <= 0.0 {
                    break;
                }
                let c = at(far);
                put(j, c);
                for i in 0..count {
                    let p = at(i);
                    let (r, g, b) = (p.0 - c.0, p.1 - c.1, p.2 - c.2);
                    let d = r * r * 0.3 + g * g * 0.5 + b * b * 0.2;
                    if d < *scratch.add(i) {
                        *scratch.add(i) = d;
                    }
                }
            }
        }
    }
}

struct Bits {
    out: *mut u8,
    len: usize,
    block: usize,
    acc: u32,
    n: u32,
}

impl Bits {
    #[inline(always)]
    unsafe fn byte(&mut self, b: u8) {
        if self.len - self.block == 256 {
            *self.out.add(self.block) = 255;
            self.block = self.len;
            self.len += 1;
        }
        *self.out.add(self.len) = b;
        self.len += 1;
    }
    #[inline(always)]
    unsafe fn put(&mut self, code: u32, size: u32) {
        self.acc |= code << self.n;
        self.n += size;
        while self.n >= 8 {
            self.byte(self.acc as u8);
            self.acc >>= 8;
            self.n -= 8;
        }
    }
}

// GIF image data: min code size, LZW stream in 255-byte blocks, terminator.
// `table` needs 8192 u32. Output never exceeds 2 bytes per pixel + 1 KB.
#[no_mangle]
pub unsafe extern "C" fn lzw(idx: *const u8, count: usize, out: *mut u8, table: *mut u32) -> usize {
    const MASK: usize = 8191;
    const CLEAR: u32 = 256;
    *out = 8;
    let mut bits = Bits { out, len: 2, block: 1, acc: 0, n: 0 };
    let wipe = || {
        for i in 0..=MASK {
            *table.add(i) = 0;
        }
    };
    wipe();
    let mut size = 9;
    let mut next = 258u32;
    bits.put(CLEAR, size);
    let mut prefix = *idx as u32;
    for i in 1..count {
        let c = *idx.add(i) as u32;
        let key = prefix << 8 | c; // 20 bits; an entry is never 0 because codes start at 258
        let mut slot = (key.wrapping_mul(0x9E37_79B1) >> 19) as usize & MASK;
        loop {
            let e = *table.add(slot);
            if e == 0 {
                bits.put(prefix, size);
                if next < 4096 {
                    if next == 1 << size {
                        size += 1;
                    }
                    *table.add(slot) = key << 12 | next;
                    next += 1;
                } else {
                    bits.put(CLEAR, size);
                    wipe();
                    size = 9;
                    next = 258;
                }
                prefix = c;
                break;
            }
            if e >> 12 == key {
                prefix = e & 0xfff;
                break;
            }
            slot = (slot + 1) & MASK;
        }
    }
    bits.put(prefix, size);
    if next == 1 << size && size < 12 {
        size += 1;
    }
    bits.put(257, size);
    if bits.n > 0 {
        let b = bits.acc as u8;
        bits.byte(b);
    }
    *bits.out.add(bits.block) = (bits.len - bits.block - 1) as u8;
    *bits.out.add(bits.len) = 0;
    bits.len + 1
}
