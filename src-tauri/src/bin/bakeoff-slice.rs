//! The bake-off's slicer: the app's own slice step, run on a project folder the harness names, with no app around
//! it. It reads one JSON request on stdin and prints one JSON answer on stdout. Nothing here slices differently from
//! the app: it calls `studio::slice::slice_in` with the validated Bambu Studio that `BambuStudio::locate` finds.
//!
//! Request: `{"dir": <project folder>, "cache": <preset cache folder>, "inputs": [...], "output": "...", "printer": {...}}`
//! Answer: `{"ok": true, "studio": <version>, "sliced": {...}}` or `{"ok": false, "studio": <version or null>, "error": "..."}`.
//! With `--check`, only `printer` and `cache` are read, and the answer has no `sliced`.

use std::io::Read;
use std::path::PathBuf;

use materialize_3d_lib::bambu::BambuStudio;
use materialize_3d_lib::studio::slice::{check, slice_in, Printer};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
struct SliceRequest {
    dir: PathBuf,
    cache: PathBuf,
    inputs: Vec<String>,
    output: String,
    printer: Printer,
}

#[derive(Deserialize)]
struct CheckRequest {
    cache: PathBuf,
    printer: Printer,
}

fn answer(check_only: bool, input: &str) -> Value {
    let studio = match BambuStudio::locate() {
        Ok(studio) => studio,
        Err(error) => return json!({ "ok": false, "studio": null, "error": error.to_string() }),
    };
    let version = studio.version.as_str().to_owned();
    if check_only {
        let request: CheckRequest = match serde_json::from_str(input) {
            Ok(request) => request,
            Err(error) => return json!({ "ok": false, "studio": version, "error": format!("bad request: {error}") }),
        };
        return match check(&request.printer, &request.cache) {
            Ok(()) => json!({ "ok": true, "studio": version }),
            Err(error) => json!({ "ok": false, "studio": version, "error": error }),
        };
    }
    let request: SliceRequest = match serde_json::from_str(input) {
        Ok(request) => request,
        Err(error) => return json!({ "ok": false, "studio": version, "error": format!("bad request: {error}") }),
    };
    match slice_in(&studio, &request.dir, &request.inputs, &request.output, &request.printer, &request.cache) {
        Ok(sliced) => json!({ "ok": true, "studio": version, "sliced": sliced }),
        Err(error) => json!({ "ok": false, "studio": version, "error": error }),
    }
}

fn main() {
    let check_only = std::env::args().skip(1).any(|arg| arg == "--check");
    let mut input = String::new();
    if let Err(error) = std::io::stdin().read_to_string(&mut input) {
        eprintln!("reading the request: {error}");
        std::process::exit(2);
    }
    println!("{}", answer(check_only, &input));
}
