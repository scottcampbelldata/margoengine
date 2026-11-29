//! KB-DECODERS-ILOCMEM1: an iloc entry whose extent fields are all zero bytes wide costs the input six bytes, yet once
//! held 65,535 extent tuples (1.5 MiB). Measured with a counting allocator, the one test in this binary.
use margoengine_avif::container::File;
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

struct Counting;
static NOW: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let now = NOW.fetch_add(layout.size(), Relaxed) + layout.size();
        PEAK.fetch_max(now, Relaxed);
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        NOW.fetch_sub(layout.size(), Relaxed);
        unsafe { System.dealloc(pointer, layout) }
    }
}
#[global_allocator]
static ALLOCATOR: Counting = Counting;

fn bx(kind: &[u8; 4], bytes: &[u8]) -> Vec<u8> {
    let mut out = ((bytes.len() + 8) as u32).to_be_bytes().to_vec();
    out.extend(kind);
    out.extend(bytes);
    out
}
fn full(kind: &[u8; 4], version: u8, bytes: &[u8]) -> Vec<u8> {
    let mut out = vec![version, 0, 0, 0];
    out.extend(bytes);
    bx(kind, &out)
}

#[test]
fn zero_width_iloc_extents_do_not_allocate_per_extent() {
    const ITEMS: u16 = 64;
    let mut info = ITEMS.to_be_bytes().to_vec();
    // ISO/IEC 14496-12 iloc version 0 with offset, length and base sizes of 0: each entry is item_ID, reference index
    // and extent_count, so 65,535 extents take no further bytes.
    let mut iloc = [vec![0, 0], ITEMS.to_be_bytes().to_vec()].concat();
    for id in 1..=ITEMS {
        let mut entry = id.to_be_bytes().to_vec();
        entry.extend([0, 0]);
        entry.extend(b"av01");
        entry.push(0);
        info.extend(full(b"infe", 2, &entry));
        iloc.extend(id.to_be_bytes());
        iloc.extend([0, 0, 0xff, 0xff]);
    }
    let mut meta = full(b"hdlr", 0, &[0, 0, 0, 0, b'p', b'i', b'c', b't', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    meta.extend(full(b"pitm", 0, &[0, 1]));
    meta.extend(full(b"iinf", 0, &info));
    meta.extend(full(b"iloc", 0, &iloc));
    meta.extend(bx(b"iprp", &[bx(b"ipco", &[]), full(b"ipma", 0, &0u32.to_be_bytes())].concat()));
    let mut file = bx(b"ftyp", b"avif\0\0\0\0avifmif1");
    file.extend(full(b"meta", 0, &meta));
    assert!(file.len() < 4096);

    let before = NOW.load(Relaxed);
    PEAK.store(before, Relaxed);
    let parsed = File::parse(&file);
    let peak = PEAK.load(Relaxed) - before;
    // 64 items x 65,535 extents x 24 bytes held 100 MiB before the fix; the parse itself needs a few KiB.
    assert!(peak < 1 << 20, "parsing a {} byte file peaked at {peak} bytes", file.len());
    // Every extent is the whole file: the item's data is the file 65,535 times, which the 1 MiB budget refuses.
    let parsed = parsed.ok().unwrap();
    assert_eq!(parsed.item_data(1, 1 << 20).err(), Some(margoengine_avif::Error::Limit));
}
