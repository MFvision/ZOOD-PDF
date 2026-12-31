//! Whether a JPEG's pixels are all there.
//!
//! A decoder fills what it cannot read with grey, or with the wrong picture,
//! and says nothing: a scan damaged in its middle, or a photo that came half
//! way, was a page like any other (bug list, J17). So the picture's codes are
//! read here once more, without making pixels of them: a picture of so many
//! blocks holds codes for exactly that many. Damage puts the reader out of
//! step, and by the time it is in step again it has counted too few or too
//! many — or has met a code that means nothing.
//!
//! Only what no whole picture can have is called damage. A kind of JPEG this
//! does not read (arithmetic coding, lossless) is not judged, and damage that
//! leaves the count as it was is not seen.

/// Blocks a picture may have to be looked into: 268 million samples. The
/// progressive kind needs eight bytes for each.
const MAX_BLOCKS: usize = 1 << 22;
/// Blocks gone through for each byte of the file. A block takes two bits or
/// more, but the progressive kind can pass over 32 767 of them with one code,
/// in every one of its scans; a hostile file has room for many scans.
const MAX_BLOCKS_PER_BYTE: usize = 64;
/// And in all, a second or two of work: the largest picture above has a sixth
/// of it in the ten scans a progressive photo is usually written in.
const MAX_BLOCKS_READ: usize = 1 << 28;

/// Zero bytes let stand between a scan's last block and the next marker.
const MAX_FILLING: usize = 4;

/// What was found: `Damaged` only when it is sure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Verdict {
    Whole,
    Damaged,
    /// Not a kind this reads, or too much work to say.
    Unknown,
}
use Verdict::{Damaged, Unknown, Whole};

/// Whether a JPEG goes on to its end with every block of its picture there.
/// `tables` are the ones a TIFF keeps apart from its strips.
pub(crate) fn is_whole(bytes: &[u8], tables: Option<&[u8]>) -> bool {
    let mut picture = Picture::default();
    if let Some(tables) = tables {
        // Only its tables are wanted; it has no pixels, nor always an end.
        picture.read(tables);
    }
    match picture.read(bytes) {
        Whole => true,
        Damaged => false,
        Unknown => reaches_its_end(bytes),
    }
}

/// Whether the markers lead to the end, with nothing among the pixels that no
/// encoder writes: all that can be said of a kind not read here.
fn reaches_its_end(bytes: &[u8]) -> bool {
    let mut i = 2;
    let mut in_pixels = false;
    while let Some(&byte) = bytes.get(i) {
        if byte != 0xFF {
            i += 1;
            continue;
        }
        let Some(&marker) = bytes.get(i + 1) else {
            return false;
        };
        match marker {
            0xD9 => return true,
            // Padding before a marker.
            0xFF => i += 1,
            // An FF that is a pixel's, a restart, or a marker that stands alone.
            0x00 | 0x01 | 0xD0..=0xD8 => i += 2,
            // Among the pixels only these come next: tables, another scan, the
            // number of lines, a comment or an application's own.
            0xC4 | 0xCC | 0xDA..=0xDD | 0xE0..=0xEF | 0xFE => {
                let Some(body) = segment(bytes, i) else {
                    return false;
                };
                in_pixels |= marker == 0xDA;
                i += 4 + body.len();
            }
            _ if in_pixels => return false,
            // The headers: the frame, and what this does not know.
            _ => {
                let Some(body) = segment(bytes, i) else {
                    return false;
                };
                i += 4 + body.len();
            }
        }
    }
    false
}

/// What the marker at `at` carries, after its length.
fn segment(bytes: &[u8], at: usize) -> Option<&[u8]> {
    let length = bytes.get(at + 2..at + 4)?;
    let length = usize::from(u16::from_be_bytes([length[0], length[1]])).max(2);
    bytes.get(at + 4..at + 2 + length)
}

/// A Huffman table: for each length of code, the first code past the last one
/// of that length, and where its values start.
#[derive(Clone)]
struct Codes {
    past: [u32; 17],
    start: [i32; 17],
    values: Vec<u8>,
}

impl Codes {
    fn new(counts: &[u8], values: &[u8]) -> Self {
        let mut codes = Codes {
            past: [0; 17],
            start: [0; 17],
            values: values.to_vec(),
        };
        let (mut code, mut taken) = (0u32, 0i32);
        for (length, count) in (1..=16).zip(counts) {
            codes.start[length] = taken - code as i32;
            code += u32::from(*count);
            taken += i32::from(*count);
            codes.past[length] = code;
            code <<= 1;
        }
        codes
    }
}

#[derive(Default, Clone, Copy)]
struct Component {
    id: u8,
    /// How many blocks of it, across and down, one unit of the picture has.
    across: usize,
    down: usize,
    /// Its blocks that hold a part of the picture, and those a row really
    /// takes once every unit is full.
    columns: usize,
    rows: usize,
    stride: usize,
    /// Where its blocks start among all of the picture's.
    first: usize,
}

#[derive(Default)]
struct Picture {
    dc: [Option<Codes>; 4],
    ac: [Option<Codes>; 4],
    restart: usize,
    progressive: bool,
    parts: Vec<Component>,
    units_across: usize,
    units_down: usize,
    /// For the progressive kind, the coefficients of each block that are not
    /// zero so far: how many bits a later scan has for it depends on them.
    known: Vec<u64>,
    /// Blocks that may still be gone through.
    left: usize,
}

/// One scan's choice: a component of it with its two tables.
struct Chosen {
    part: Component,
    dc: Option<Codes>,
    ac: Option<Codes>,
}

/// The coefficients a scan is about and which of their bits.
struct Band {
    from: usize,
    to: usize,
    again: bool,
}

/// Stops the reading of a scan, with what is then known.
type Read<T> = Result<T, Verdict>;

impl Picture {
    fn read(&mut self, bytes: &[u8]) -> Verdict {
        self.left = (4096 + bytes.len().saturating_mul(MAX_BLOCKS_PER_BYTE)).min(MAX_BLOCKS_READ);
        let mut i = 2;
        loop {
            // Bytes that belong to nothing before a marker are passed over, as
            // every decoder does.
            while bytes.get(i).is_some_and(|b| *b != 0xFF) {
                i += 1;
            }
            let Some(&marker) = bytes.get(i + 1) else {
                return Damaged;
            };
            match marker {
                0xD9 => return Whole,
                0xFF => i += 1,
                0x00 | 0x01 | 0xD0..=0xD8 => i += 2,
                _ => {
                    let Some(body) = segment(bytes, i) else {
                        return Damaged;
                    };
                    i += 4 + body.len();
                    let read = match marker {
                        0xC0..=0xC2 => self.frame(body, marker == 0xC2),
                        0xC4 => self.tables(body),
                        // The other ways of coding.
                        0xC3 | 0xC5..=0xCF => Err(Unknown),
                        0xDD => match body {
                            [a, b, ..] => {
                                self.restart = usize::from(u16::from_be_bytes([*a, *b]));
                                Ok(())
                            }
                            _ => Err(Unknown),
                        },
                        0xDA => self.scan(body, bytes, i).map(|end| i = end),
                        // Among the pixels of a whole picture nothing else
                        // comes but what carries no pixels.
                        _ => Ok(()),
                    };
                    if let Err(verdict) = read {
                        return verdict;
                    }
                }
            }
        }
    }

    fn tables(&mut self, mut body: &[u8]) -> Read<()> {
        while let Some((&which, rest)) = body.split_first() {
            let counts = rest.get(..16).ok_or(Unknown)?;
            let n = counts.iter().map(|c| usize::from(*c)).sum::<usize>();
            let values = rest.get(16..16 + n).ok_or(Unknown)?;
            let kind = if which >> 4 == 0 {
                &mut self.dc
            } else {
                &mut self.ac
            };
            *kind.get_mut(usize::from(which & 15)).ok_or(Unknown)? =
                Some(Codes::new(counts, values));
            body = &rest[16 + n..];
        }
        Ok(())
    }

    fn frame(&mut self, body: &[u8], progressive: bool) -> Read<()> {
        let [_, h1, h2, w1, w2, count, parts @ ..] = body else {
            return Err(Unknown);
        };
        let height = usize::from(u16::from_be_bytes([*h1, *h2]));
        let width = usize::from(u16::from_be_bytes([*w1, *w2]));
        let parts = parts.get(..3 * usize::from(*count)).ok_or(Unknown)?;
        let sizes = || {
            parts
                .as_chunks::<3>()
                .0
                .iter()
                .map(|p| (p[1] >> 4, p[1] & 15))
        };
        let widest = usize::from(sizes().map(|s| s.0).max().unwrap_or(0));
        let tallest = usize::from(sizes().map(|s| s.1).max().unwrap_or(0));
        // A height of 0 is told later, by a marker hardly anyone writes.
        if height == 0
            || width == 0
            || !self.parts.is_empty()
            || !sizes().all(|(a, d)| (1..=4).contains(&a) && (1..=4).contains(&d))
        {
            return Err(Unknown);
        }
        self.progressive = progressive;
        self.units_across = width.div_ceil(8 * widest);
        self.units_down = height.div_ceil(8 * tallest);
        let mut blocks = 0;
        for part in parts.as_chunks::<3>().0.iter() {
            let (across, down) = (usize::from(part[1] >> 4), usize::from(part[1] & 15));
            let stride = self.units_across * across;
            self.parts.push(Component {
                id: part[0],
                across,
                down,
                columns: (width * across).div_ceil(widest).div_ceil(8),
                rows: (height * down).div_ceil(tallest).div_ceil(8),
                stride,
                first: blocks,
            });
            blocks += stride * self.units_down * down;
        }
        if blocks > MAX_BLOCKS {
            return Err(Unknown);
        }
        if progressive {
            self.known = vec![0; blocks];
        }
        Ok(())
    }

    /// Reads one scan, whose data starts at `at`; where it ends.
    fn scan(&mut self, head: &[u8], bytes: &[u8], at: usize) -> Read<usize> {
        let (&count, rest) = head.split_first().ok_or(Unknown)?;
        let choices = rest.get(..2 * usize::from(count)).ok_or(Unknown)?;
        let [from, to, bits, ..] = rest[choices.len()..] else {
            return Err(Unknown);
        };
        let mut chosen = Vec::new();
        for choice in choices.as_chunks::<2>().0.iter() {
            let part = self.parts.iter().find(|p| p.id == choice[0]);
            let table = |of: &[Option<Codes>; 4], n: u8| of.get(usize::from(n)).cloned().flatten();
            chosen.push(Chosen {
                part: *part.ok_or(Unknown)?,
                dc: table(&self.dc, choice[1] >> 4),
                ac: table(&self.ac, choice[1] & 15),
            });
        }
        let band = if self.progressive {
            Band {
                from: from.into(),
                to: to.into(),
                again: bits >> 4 != 0,
            }
        } else {
            Band {
                from: 0,
                to: 63,
                again: false,
            }
        };
        if chosen.is_empty() || band.from > band.to || band.to > 63 {
            return Err(Unknown);
        }
        // Alone, a component is coded block by block, without those that only
        // fill up its last units; together, unit by unit.
        let alone = chosen.len() == 1;
        let (across, down) = if alone {
            (chosen[0].part.columns, chosen[0].part.rows)
        } else {
            (self.units_across, self.units_down)
        };
        let mut bits = Bits::new(bytes, at);
        let mut run = 0u32;
        let mut restarts = 0u8;
        for unit in 0..across * down {
            if self.restart > 0 && unit > 0 && unit % self.restart == 0 {
                if run != 0 {
                    return Err(Damaged);
                }
                bits.restart(restarts)?;
                restarts = (restarts + 1) % 8;
            }
            let (x, y) = (unit % across, unit / across);
            for one in &chosen {
                let part = one.part;
                let (wide, high) = if alone {
                    (1, 1)
                } else {
                    (part.across, part.down)
                };
                for down in 0..high {
                    for along in 0..wide {
                        self.left = self.left.checked_sub(1).ok_or(Unknown)?;
                        let block = part.first + (y * high + down) * part.stride + x * wide + along;
                        if self.progressive {
                            let known = self.known.get_mut(block).ok_or(Unknown)?;
                            progressive_block(&mut bits, one, &band, known, &mut run)?;
                        } else {
                            block_at_once(&mut bits, one)?;
                        }
                    }
                }
            }
        }
        if run != 0 {
            return Err(Damaged);
        }
        bits.finish()
    }
}

/// A block of the plain kind: how much it differs from the one before, then
/// its 63 other coefficients.
fn block_at_once(bits: &mut Bits, one: &Chosen) -> Read<()> {
    let size = bits.code(one.dc.as_ref())?;
    bits.take(size)?;
    let mut k = 1;
    while k < 64 {
        let code = bits.code(one.ac.as_ref())?;
        let (zeros, size) = (usize::from(code >> 4), code & 15);
        match (zeros, size) {
            (0, 0) => return Ok(()),
            (15, 0) => k += 16,
            (_, 0) => return Err(Damaged),
            _ => {
                k += zeros;
                if k > 63 {
                    return Err(Damaged);
                }
                bits.take(size)?;
                k += 1;
            }
        }
    }
    Ok(())
}

/// A block's part in one scan of the progressive kind.
fn progressive_block(
    bits: &mut Bits,
    one: &Chosen,
    band: &Band,
    known: &mut u64,
    run: &mut u32,
) -> Read<()> {
    if band.from == 0 {
        // The average alone: its high bits by a code, a lower one as it is.
        let size = if band.again {
            1
        } else {
            bits.code(one.dc.as_ref())?
        };
        bits.take(size)?;
        return Ok(());
    }
    let mut k = band.from;
    if *run == 0 {
        while k <= band.to {
            let code = bits.code(one.ac.as_ref())?;
            let (mut zeros, size) = (code >> 4, code & 15);
            if size == 0 && zeros < 15 {
                // Nothing more in this block, nor in the ones the run covers.
                *run = (1 << zeros) + bits.take(zeros)?;
                break;
            }
            if band.again && size > 1 {
                return Err(Damaged);
            }
            bits.take(size)?;
            // Zeros are passed over; what an earlier scan found has one more
            // bit here, and is not counted among them.
            while k <= band.to {
                if *known >> k & 1 == 1 && band.again {
                    bits.take(1)?;
                } else if zeros == 0 {
                    break;
                } else {
                    zeros -= 1;
                }
                k += 1;
            }
            if size > 0 {
                if k > band.to {
                    return Err(Damaged);
                }
                *known |= 1 << k;
            }
            k += 1;
        }
    }
    if *run > 0 {
        *run -= 1;
        if band.again {
            for k in k..=band.to {
                if *known >> k & 1 == 1 {
                    bits.take(1)?;
                }
            }
        }
    }
    Ok(())
}

/// The bits of a scan, up to its next marker.
struct Bits<'a> {
    bytes: &'a [u8],
    at: usize,
    held: u32,
    count: u8,
}

impl<'a> Bits<'a> {
    fn new(bytes: &'a [u8], at: usize) -> Self {
        Self {
            bytes,
            at,
            held: 0,
            count: 0,
        }
    }

    /// The next byte of the data; `None` where a marker stands.
    fn byte(&mut self) -> Option<u8> {
        let byte = *self.bytes.get(self.at)?;
        if byte == 0xFF {
            // An FF that is a pixel's has a 0 after it.
            if self.bytes.get(self.at + 1) != Some(&0) {
                return None;
            }
            self.at += 1;
        }
        self.at += 1;
        Some(byte)
    }

    fn bit(&mut self) -> Read<u32> {
        if self.count == 0 {
            // Blocks still to come and no data for them.
            self.held = self.byte().ok_or(Damaged)?.into();
            self.count = 8;
        }
        self.count -= 1;
        Ok(self.held >> self.count & 1)
    }

    fn take(&mut self, count: u8) -> Read<u32> {
        let mut value = 0;
        for _ in 0..count {
            value = value << 1 | self.bit()?;
        }
        Ok(value)
    }

    fn code(&mut self, codes: Option<&Codes>) -> Read<u8> {
        // Some cameras' films leave out the usual tables; not judged.
        let codes = codes.ok_or(Unknown)?;
        let mut code = 0u32;
        for length in 1..=16 {
            code = code << 1 | self.bit()?;
            if code < codes.past[length] {
                let at = codes.start[length] + code as i32;
                let value = usize::try_from(at).ok().and_then(|at| codes.values.get(at));
                return value.copied().ok_or(Damaged);
            }
        }
        Err(Damaged)
    }

    /// The end of the data, where a marker must stand; some writers put a
    /// zero or two before it.
    fn finish(&mut self) -> Read<usize> {
        self.count = 0;
        // No more than that: a stretch of the file written over with zeros
        // reads as blocks up to the last one, and the rest of it is left.
        for _ in 0..=MAX_FILLING {
            match self.byte() {
                None => return Ok(self.at),
                Some(0) => {}
                Some(_) => break,
            }
        }
        Err(Damaged)
    }

    /// The `number`th restart mark, and past it.
    fn restart(&mut self, number: u8) -> Read<()> {
        self.finish()?;
        while self.bytes.get(self.at + 1) == Some(&0xFF) {
            self.at += 1;
        }
        if self.bytes.get(self.at + 1) != Some(&(0xD0 + number)) {
            return Err(Damaged);
        }
        self.at += 2;
        Ok(())
    }
}
