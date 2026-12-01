//! What a Bambu 3MF says about its print, read from the file's own metadata: the slice's time, grams, and filament
//! slots from `Metadata/slice_info.config`, and the printer, filament presets, and layer height from
//! `Metadata/project_settings.config`.

use std::fs::File;
use std::io::Read;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::bambu::preset_name;

/// The print a 3MF holds, for the print files bar. A field the file does not hold stays empty.
#[derive(Debug, Default, Clone, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct PrintInfo {
    /// The printer model without the maker's name, as in `P2S`.
    #[serde(skip_serializing_if = "Option::is_none")]
    printer: Option<String>,
    /// The filament presets the slice used, without the maker's name or the printer, as in `PETG Basic`.
    filaments: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    layer_height_mm: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    print_seconds: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    filament_grams: Option<f64>,
}

/// A number the file holds. `NaN` and `inf` parse as floats but are no measure, and JSON would carry them as `null`.
fn measure(text: &str) -> Option<f64> {
    text.parse::<f64>().ok().and_then(finite)
}

fn finite(value: f64) -> Option<f64> {
    Some(value).filter(|value| value.is_finite())
}

/// The print time of every plate together. The plates add up in u128, so no file can overflow the sum. A total no
/// u64 holds is no measure, and neither is a file that names no plate time.
fn total_seconds(plates: &[u64]) -> Option<u64> {
    if plates.is_empty() {
        return None;
    }
    u64::try_from(plates.iter().map(|&plate| u128::from(plate)).sum::<u128>()).ok()
}

/// The grams every filament used together, or nothing when no filament names its grams or the sum is not finite.
fn total_grams(grams: &[f64]) -> Option<f64> {
    if grams.is_empty() {
        return None;
    }
    finite(grams.iter().fold(0.0, |total, used| total + used))
}

/// The preset of a 1-based filament slot. Slot 0 and a slot past the list have none.
fn slot_preset<T>(presets: &[T], slot: usize) -> Option<&T> {
    presets.get(slot.checked_sub(1)?)
}

/// What `Metadata/slice_info.config` reports across every plate.
pub(super) struct SliceInfo {
    /// The objects Bambu did not skip.
    pub(super) parts: usize,
    pub(super) print_seconds: Option<u64>,
    pub(super) filament_grams: Option<f64>,
    /// The 1-based filament slots that some plate used filament from, in the order first seen.
    filament_slots: Vec<usize>,
}

/// Reads every plate's `<metadata key="prediction">`, every `<object>` Bambu did not skip, and each `<filament>`:
///
/// ```xml
/// <config><plate>
///   <metadata key="prediction" value="631"/>
///   <object identify_id="7" name="part.stl" skipped="false"/>
///   <filament id="1" type="PETG" used_m="1.29" used_g="3.85"/>
/// </plate></config>
/// ```
pub(super) fn parse_slice_info(xml: &str) -> Result<SliceInfo, String> {
    use quick_xml::events::Event;

    let mut info = SliceInfo { parts: 0, print_seconds: None, filament_grams: None, filament_slots: Vec::new() };
    let mut seen_slots = std::collections::HashSet::new();
    let mut plate_seconds = Vec::new();
    let mut grams_used = Vec::new();
    let mut reader = quick_xml::Reader::from_str(xml);
    loop {
        match reader.read_event().map_err(|e| format!("slice_info.config: {e}"))? {
            Event::Empty(tag) | Event::Start(tag) => {
                let attr = |name: &[u8]| {
                    tag.attributes().flatten().find(|a| a.key.as_ref() == name).map(|a| String::from_utf8_lossy(&a.value).into_owned())
                };
                match tag.name().as_ref() {
                    b"metadata" if attr(b"key").as_deref() == Some("prediction") => {
                        if let Some(plate) = attr(b"value").and_then(|v| v.parse::<u64>().ok()) {
                            plate_seconds.push(plate);
                        }
                    }
                    b"object" if attr(b"skipped").as_deref() != Some("true") => info.parts += 1,
                    b"filament" => {
                        let Some(grams) = attr(b"used_g").as_deref().and_then(measure) else { continue };
                        grams_used.push(grams);
                        let slot = attr(b"id").and_then(|v| v.parse::<usize>().ok());
                        if let Some(slot) = slot.filter(|slot| grams > 0.0 && seen_slots.insert(*slot)) {
                            info.filament_slots.push(slot);
                        }
                    }
                    _ => {}
                }
            }
            Event::Eof => {
                info.print_seconds = total_seconds(&plate_seconds);
                info.filament_grams = total_grams(&grams_used);
                return Ok(info);
            }
            _ => {}
        }
    }
}

/// Bambu writes each value as a string, or a list with one string per filament slot.
#[derive(Deserialize)]
struct ProjectSettings {
    printer_model: Option<String>,
    layer_height: Option<String>,
    #[serde(default)]
    filament_settings_id: Vec<String>,
}

/// The most a metadata entry may hold once decompressed. Bambu's run to tens of kilobytes, and any 3MF in the
/// project is read on each listing, a person's own attachments too.
const ENTRY_LIMIT: u64 = 4 * 1024 * 1024;

fn entry(archive: &mut zip::ZipArchive<File>, name: &str) -> Option<String> {
    let file = archive.by_name(name).ok()?;
    read_entry(file.size(), file)
}

/// The text `reader` holds, for an entry whose zip header names `named` bytes, when it is whole and within the limit.
fn read_entry(named: u64, reader: impl Read) -> Option<String> {
    within_limit(named, |cap| {
        let mut text = String::new();
        reader.take(cap).read_to_string(&mut text).ok()?;
        let bytes = text.len() as u64;
        Some((text, bytes))
    })
}

/// An entry whose zip header names `named` bytes, when it is whole and within `ENTRY_LIMIT`. `read` reads at most the
/// bytes it is given and returns what it read with its length. The size a zip names can lie, so the read stops one
/// byte past the limit too.
fn within_limit<T>(named: u64, read: impl FnOnce(u64) -> Option<(T, u64)>) -> Option<T> {
    if named > ENTRY_LIMIT {
        return None;
    }
    let (entry, bytes) = read(ENTRY_LIMIT + 1)?;
    (bytes <= ENTRY_LIMIT).then_some(entry)
}

/// What the 3MF at `path` says about its print. A file that is not a readable 3MF holds nothing the bar can show.
pub(super) fn read(path: &Path) -> PrintInfo {
    let Some(mut archive) = File::open(path).ok().and_then(|file| zip::ZipArchive::new(file).ok()) else {
        return PrintInfo::default();
    };
    let slice = entry(&mut archive, "Metadata/slice_info.config");
    let settings = entry(&mut archive, "Metadata/project_settings.config");
    parse(slice.as_deref(), settings.as_deref())
}

fn parse(slice_info: Option<&str>, project_settings: Option<&str>) -> PrintInfo {
    let slice = slice_info.and_then(|xml| parse_slice_info(xml).ok());
    let settings = project_settings.and_then(|json| serde_json::from_str::<ProjectSettings>(json).ok());
    let mut filaments: Vec<String> = Vec::new();
    if let (Some(slice), Some(settings)) = (&slice, &settings) {
        for preset in slice.filament_slots.iter().filter_map(|&slot| slot_preset(&settings.filament_settings_id, slot)) {
            let name = preset_name::filament(preset);
            if !filaments.iter().any(|known| known == name) {
                filaments.push(name.to_owned());
            }
        }
    }
    PrintInfo {
        printer: settings.as_ref().and_then(|s| s.printer_model.as_deref()).map(|model| preset_name::model(model).to_owned()),
        filaments,
        layer_height_mm: settings.as_ref().and_then(|s| measure(s.layer_height.as_deref()?)),
        print_seconds: slice.as_ref().and_then(|s| s.print_seconds),
        filament_grams: slice.as_ref().and_then(|s| s.filament_grams),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sliced_bambu_3mf_names_its_printer_filament_layer_height_time_and_grams() {
        let cube = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/bambu/cube-p2s-petg.3mf");
        assert_eq!(
            read(&cube),
            PrintInfo {
                printer: Some("P2S".to_owned()),
                filaments: vec!["PETG Basic".to_owned()],
                layer_height_mm: Some(0.2),
                print_seconds: Some(1710),
                filament_grams: Some(3.61),
            }
        );
    }

    #[test]
    fn a_3mf_without_the_settings_shows_nothing_for_them() {
        let dir = tempfile::tempdir().expect("tempdir");
        let bare = dir.path().join("bare.3mf");
        let mut zip = zip::ZipWriter::new(File::create(&bare).expect("3mf"));
        zip.start_file("3D/3dmodel.model", zip::write::SimpleFileOptions::default()).expect("entry");
        std::io::Write::write_all(&mut zip, b"<model/>").expect("write");
        zip.finish().expect("zip");
        assert_eq!(read(&bare), PrintInfo::default());

        let broken = dir.path().join("broken.3mf");
        std::fs::write(&broken, b"not a zip").expect("write");
        assert_eq!(read(&broken), PrintInfo::default());

        let unsliced = parse(None, Some(r#"{"printer_model": "Bambu Lab X1 Carbon", "filament_settings_id": ["Bambu PLA Basic @BBL X1C"]}"#));
        assert_eq!(unsliced, PrintInfo { printer: Some("X1 Carbon".to_owned()), ..PrintInfo::default() });

        let not_numbers = parse(Some(r#"<config><plate><filament id="1" used_g="NaN"/></plate></config>"#), Some(r#"{"layer_height": "inf"}"#));
        assert_eq!(not_numbers, PrintInfo::default());

        let max = u64::MAX;
        let huge = parse(
            Some(&format!(
                r#"<config><plate><metadata key="prediction" value="{max}"/><filament used_g="1e308"/></plate><plate><metadata key="prediction" value="{max}"/><filament used_g="1e308"/></plate></config>"#
            )),
            None,
        );
        assert_eq!(huge, PrintInfo::default());
    }

    #[test]
    fn preset_and_printer_names_shorten_as_the_print_files_bar_shows_them() {
        let slice = r#"<config><plate><filament id="1" used_g="1.0"/></plate></config>"#;
        let filament = |preset: &str| parse(Some(slice), Some(&serde_json::json!({ "filament_settings_id": [preset] }).to_string())).filaments;
        for (preset, shown) in [
            ("Bambu PETG Basic @BBL P2S", "PETG Basic"),
            ("Bambu PETG Basic @BBL P2S 0.4 nozzle", "PETG Basic"),
            ("Bambu PLA Basic @BBL P2S - SuperTack 45C", "PLA Basic"),
            ("Generic PLA @BBL P2S", "Generic PLA"),
            ("My PETG", "My PETG"),
            ("0.20mm Standard @BBL P2S", "0.20mm Standard"),
            ("Bambu Lab P2S 0.4 nozzle", "Lab P2S 0.4 nozzle"),
        ] {
            assert_eq!(filament(preset), [shown], "{preset}");
        }
        let printer = |model: &str| parse(None, Some(&serde_json::json!({ "printer_model": model }).to_string())).printer;
        for (model, shown) in [("Bambu Lab P2S", "P2S"), ("Bambu Lab A1 mini", "A1 mini"), ("Bambu Lab P2S 0.4 nozzle", "P2S 0.4 nozzle"), ("Prusa MK3S", "Prusa MK3S")] {
            assert_eq!(printer(model).as_deref(), Some(shown), "{model}");
        }
    }

    #[test]
    fn a_metadata_entry_past_the_size_limit_is_not_read() {
        let dir = tempfile::tempdir().expect("tempdir");
        let bomb = dir.path().join("bomb.3mf");
        let mut zip = zip::ZipWriter::new(File::create(&bomb).expect("3mf"));
        let deflate = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        zip.start_file("Metadata/project_settings.config", deflate).expect("entry");
        let padding = vec![b' '; ENTRY_LIMIT as usize + 1];
        std::io::Write::write_all(&mut zip, b"{\"printer_model\": \"Bambu Lab P2S\"").expect("write");
        std::io::Write::write_all(&mut zip, &padding).expect("write");
        std::io::Write::write_all(&mut zip, b"}").expect("write");
        zip.finish().expect("zip");
        assert!(std::fs::metadata(&bomb).expect("size").len() < ENTRY_LIMIT / 100, "the file is small on disk");
        assert_eq!(read(&bomb), PrintInfo::default());
    }

    #[test]
    fn a_zip_header_that_names_too_little_still_stops_the_read_one_byte_past_the_limit() {
        /// A reader that counts the bytes it hands out.
        struct Counted<R> {
            inner: R,
            bytes: u64,
        }
        impl<R: Read> Read for Counted<R> {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                let read = self.inner.read(buf)?;
                self.bytes += read as u64;
                Ok(read)
            }
        }
        let spaces = |bytes: u64| Counted { inner: std::io::repeat(b' ').take(bytes), bytes: 0 };

        let mut at_limit = spaces(ENTRY_LIMIT);
        assert_eq!(read_entry(0, &mut at_limit).map(|text| text.len() as u64), Some(ENTRY_LIMIT), "a whole entry at the limit was refused");

        let mut past_limit = spaces(2 * ENTRY_LIMIT);
        assert_eq!(read_entry(0, &mut past_limit), None, "an entry past the limit was kept");
        assert_eq!(past_limit.bytes, ENTRY_LIMIT + 1, "the read did not stop one byte past the limit");
    }

    #[test]
    fn slice_info_counts_the_parts_bambu_kept_and_sums_every_plate() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<config>
  <plate>
    <metadata key="prediction" value="631"/>
    <metadata key="weight" value="3.85"/>
    <object identify_id="7" name="a.stl" skipped="false"/>
    <object identify_id="8" name="b.stl" skipped="true"/>
    <filament id="1" type="PETG" used_m="1.29" used_g="3.85"/>
    <filament id="2" type="PETG" used_m="0.87" used_g="0.00"/>
  </plate>
  <plate>
    <metadata key="prediction" value="100"/>
    <object identify_id="9" name="c.stl" skipped="false"/>
    <filament id="3" type="PLA" used_m="0.50" used_g="1.15"/>
    <filament id="1" type="PETG" used_m="0.10" used_g="0.30"/>
  </plate>
</config>"#;
        let info = parse_slice_info(xml).expect("parses");
        assert_eq!((info.parts, info.print_seconds, info.filament_slots), (2, Some(731), vec![1, 3]));
        assert!((info.filament_grams.expect("grams") - 5.3).abs() < 0.001, "{:?}", info.filament_grams);
    }
}

/// Kani proofs of the helpers above, each within the bounds it states. They check what the file reports, not the real
/// print. Kani also fails a proof on any panic, overflow, or out-of-bounds index it can reach.
/// `.agents/skills/formal-verify-materialize-3d/SKILL.md` ("Kani proofs of the 3MF print info helpers") says how to
/// run them and what each bound covers.
#[cfg(kani)]
mod proofs {
    use super::*;

    /// A zip header that names any size, honest or not, and an entry that really holds any number of bytes.
    #[kani::proof]
    fn no_entry_past_the_limit_is_read() {
        let named: u64 = kani::any();
        let held: u64 = kani::any();
        let fails: bool = kani::any();
        let mut asked = None;
        // `Read::take(cap)` gives back at most `cap` bytes. A read can also fail.
        let kept = within_limit(named, |cap| {
            asked = Some(cap);
            (!fails).then_some(((), held.min(cap)))
        })
        .is_some();
        if kept {
            assert!(held <= ENTRY_LIMIT, "an entry past the limit was kept");
        }
        if named > ENTRY_LIMIT {
            assert!(asked.is_none(), "an entry whose header names too much was read");
        } else {
            assert_eq!(asked, Some(ENTRY_LIMIT + 1), "the read did not stop one byte past the limit");
        }
        if named == held && held <= ENTRY_LIMIT && !fails {
            assert!(kept, "an honest entry within the limit was refused");
        }
    }

    /// The bound on plates is the most a loop unwinds. Two plates already reach a sum past u64. Each further plate is
    /// the same widening add, and u128 cannot overflow below 2^64 plates, far more than a 4 MiB entry holds.
    const PLATES: usize = 4;

    #[kani::proof]
    #[kani::unwind(6)]
    fn plate_seconds_sum_exactly_or_not_at_all() {
        let plates: [u64; PLATES] = kani::any();
        let count = kani::any_where(|&count: &usize| count <= PLATES);
        let plates = &plates[..count];
        // The exact sum: a running total of non-negative plates only grows, so the first u64 overflow means the sum
        // is past u64::MAX.
        let exact = plates.iter().try_fold(0u64, |total, &plate| total.checked_add(plate));
        assert_eq!(total_seconds(plates), if count == 0 { None } else { exact });
    }

    /// The bound on filaments is the most a loop unwinds. Two finite grams already overflow to infinity. A longer
    /// list can overflow first on a later add, but `total_grams` has no step per filament that could catch it, only
    /// the one `finite` check on the whole sum, which this proof reaches with every non-finite total.
    const FILAMENTS: usize = 4;

    /// Each filament's text may parse to any f64, `NaN` and both infinities too. `parse_slice_info` sums only the
    /// grams `measure` keeps, so they pass through `finite` here as there.
    #[kani::proof]
    #[kani::unwind(6)]
    fn grams_are_finite_or_absent() {
        let parsed: [f64; FILAMENTS] = kani::any();
        let count = kani::any_where(|&count: &usize| count <= FILAMENTS);
        let grams: Vec<f64> = parsed[..count].iter().filter_map(|&used| finite(used)).collect();
        let total = total_grams(&grams);
        if let Some(total) = total {
            assert!(total.is_finite(), "a non-finite gram total was kept");
        }
        if grams.is_empty() {
            assert!(total.is_none());
        }
    }

    /// `total_grams` is the sum in file order from +0.0, kept only when finite. `parse_slice_info` sums only grams
    /// that `finite` kept, so a list of N summed grams is N free finite values, and an input that `finite` drops
    /// belongs to the proof one length shorter. Each length is its own proof, and the solver must show two float sums
    /// equal bit for bit, which grows fast with each add: one gram takes about a second, two about a minute, three
    /// five to eight minutes. Two grams reach both outcomes, a finite sum and one that overflows. The order of adds
    /// shows only from three grams, so that order rests on reading the fold, not on this proof.
    fn is_the_finite_sum<const N: usize>(sum: impl FnOnce([f64; N]) -> f64) {
        let parsed: [f64; N] = kani::any();
        let mut grams = [0.0; N];
        for (kept, used) in grams.iter_mut().zip(parsed) {
            let Some(used) = finite(used) else { return };
            *kept = used;
        }
        let expected = Some(sum(grams)).filter(|sum| sum.is_finite());
        assert_eq!(total_grams(&grams).map(f64::to_bits), expected.map(f64::to_bits), "the gram total is not the finite sum");
    }

    #[kani::proof]
    fn one_gram_total_is_the_finite_sum() {
        is_the_finite_sum(|[a]| 0.0 + a);
    }

    #[kani::proof]
    fn two_gram_total_is_the_finite_sum() {
        is_the_finite_sum(|[a, b]| 0.0 + a + b);
    }

    /// Every number `measure` keeps, layer height and each filament's grams, passes through `finite`. This covers
    /// every f64 that `str::parse` can return.
    #[kani::proof]
    fn only_finite_numbers_are_measures() {
        let value: f64 = kani::any();
        match finite(value) {
            Some(kept) => assert!(kept.is_finite() && kept.to_bits() == value.to_bits()),
            None => assert!(!value.is_finite()),
        }
    }

    /// The bound on presets is the most a list holds here. The lookup does one subtraction and one bounds check,
    /// whatever the list's length, so a longer list adds no new case.
    const PRESETS: usize = 4;

    #[kani::proof]
    fn any_slot_finds_its_preset_or_none() {
        let presets: [u8; PRESETS] = kani::any();
        let count = kani::any_where(|&count: &usize| count <= PRESETS);
        let presets = &presets[..count];
        let slot: usize = kani::any();
        match slot_preset(presets, slot) {
            Some(preset) => assert!((1..=count).contains(&slot) && std::ptr::eq(preset, &presets[slot - 1])),
            None => assert!(slot == 0 || slot > count),
        }
    }
}
