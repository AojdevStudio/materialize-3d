//! Finds the validated Bambu Studio build and the profiles it ships.

use std::env;
use std::fmt;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::{io_err, BambuError, Result};

/// Bambu Studio builds whose CLI slicing has been proven end to end, newest first.
pub const VALIDATED_VERSIONS: &[&str] = &["02.09.02.65", "02.08.02.61"];

/// Version string reported by `BambuStudio --help`, e.g. `02.08.02.61`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct BambuVersion(pub(super) String);

impl BambuVersion {
    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn is_validated(&self) -> bool {
        self.rank().is_some()
    }

    /// Its place in `VALIDATED_VERSIONS`, 0 for the newest, or none when it is not validated.
    fn rank(&self) -> Option<usize> {
        VALIDATED_VERSIONS.iter().position(|validated| *validated == self.0)
    }

    /// The version in the banner of `--help`: the text after `BambuStudio-` up to a colon or a space.
    fn from_help(output: &str) -> Option<Self> {
        let (_, rest) = output.split_once("BambuStudio-")?;
        let end = rest
            .find(|c: char| c == ':' || c.is_whitespace())
            .unwrap_or(rest.len());
        (end > 0).then(|| Self(rest[..end].to_owned()))
    }
}

impl fmt::Display for BambuVersion {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// A located Bambu Studio executable and the `BBL` vendor profile directory it ships.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BambuStudio {
    pub exe: PathBuf,
    pub profiles_dir: PathBuf,
    pub version: BambuVersion,
}

/// A Bambu Studio executable and the version it reported, if any.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FoundBuild {
    pub path: PathBuf,
    pub version: Option<BambuVersion>,
}

impl fmt::Display for FoundBuild {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let version = self
            .version
            .as_ref()
            .map_or("unknown version", BambuVersion::as_str);
        write!(f, "{} ({version})", self.path.display())
    }
}

/// An executable found on disk, before its version is known.
struct Candidate {
    exe: PathBuf,
    profiles_dir: Option<PathBuf>,
}

/// An executable whose `--help` has been read.
struct Probed {
    exe: PathBuf,
    profiles_dir: Option<PathBuf>,
    version: Result<Option<BambuVersion>>,
}

impl Probed {
    fn of(candidate: Candidate) -> Self {
        Self {
            version: detect_version(&candidate.exe),
            exe: candidate.exe,
            profiles_dir: candidate.profiles_dir,
        }
    }
}

/// Where Bambu Studio can come from, strongest first. The env var is the only candidate
/// when set; discovery runs only when it is not.
struct Sources {
    env_cli: Option<PathBuf>,
    env_profiles: Option<PathBuf>,
}

impl Sources {
    fn new() -> Self {
        Self {
            env_cli: env::var_os("BAMBU_STUDIO_CLI").map(PathBuf::from),
            env_profiles: env::var_os("BAMBU_STUDIO_PROFILES").map(PathBuf::from),
        }
    }

    fn locate(&self, discover: impl FnOnce() -> Vec<Candidate>) -> Result<BambuStudio> {
        if let Some(exe) = &self.env_cli {
            if !exe.is_file() {
                return Err(BambuError::StudioNotFound {
                    searched: vec![exe.clone()],
                });
            }
            let candidate = Candidate {
                exe: exe.clone(),
                profiles_dir: self.env_profiles.clone(),
            };
            return select(vec![Probed::of(candidate)]);
        }
        let candidates = discover();
        if candidates.is_empty() {
            return Err(BambuError::StudioNotFound {
                searched: installs().into_iter().map(|(place, _)| place).collect(),
            });
        }
        select(candidates.into_iter().map(Probed::of).collect())
    }
}

impl BambuStudio {
    /// Finds a validated Bambu Studio.
    ///
    /// `BAMBU_STUDIO_CLI` (with optional `BAMBU_STUDIO_PROFILES`) comes first and is the only
    /// candidate when set. Otherwise the platform install locations are searched in order, the
    /// newest validated build that has its profiles wins, and among equals the first found. There
    /// is no fallback to an unvalidated build.
    pub fn locate() -> Result<Self> {
        Sources::new().locate(discover_candidates)
    }
}

/// Runs `exe --help` in a private scratch directory, because Bambu Studio writes
/// `result.json` into its working directory even for `--help`.
fn detect_version(exe: &Path) -> Result<Option<BambuVersion>> {
    detect_version_with_timeout(exe, Duration::from_secs(15))
}

fn detect_version_with_timeout(exe: &Path, timeout: Duration) -> Result<Option<BambuVersion>> {
    detect_version_with_clock(exe, timeout, std::convert::identity)
}

fn detect_version_with_clock(
    exe: &Path,
    timeout: Duration,
    start_clock: impl FnOnce(Instant) -> Instant,
) -> Result<Option<BambuVersion>> {
    let Ok(exe) = std::path::absolute(exe) else {
        return Ok(None);
    };
    let Ok(scratch) = tempfile::tempdir() else {
        return Ok(None);
    };
    // Files cannot fill a pipe or wait for EOF on a descriptor a descendant inherited.
    let stdout = scratch.path().join("stdout");
    let stderr = scratch.path().join("stderr");
    let output = File::create(&stdout).map_err(io_err(&stdout))?;
    let errors = File::create(&stderr).map_err(io_err(&stderr))?;
    let start = Instant::now();
    let Ok(mut child) = Command::new(&exe)
        .arg("--help")
        .current_dir(scratch.path())
        .stdin(Stdio::null())
        .stdout(output)
        .stderr(errors)
        .spawn()
    else {
        return Ok(None);
    };
    let start = start_clock(start);
    let outcome = loop {
        match child.try_wait() {
            Ok(Some(_)) => break Ok(()),
            Ok(None) if start.elapsed() >= timeout => {
                log::warn!(
                    "bambu: version check timed out after {} ms for {}",
                    timeout.as_millis(),
                    exe.display()
                );
                break Err(BambuError::VersionCheckTimedOut { exe: exe.clone() });
            }
            Ok(None) => std::thread::sleep(
                Duration::from_millis(10).min(timeout.saturating_sub(start.elapsed())),
            ),
            Err(source) => {
                break Err(BambuError::Io {
                    path: exe.clone(),
                    source,
                })
            }
        }
    };
    if outcome.is_err() {
        let killed = child.kill();
        let reaped = child.wait();
        killed.map_err(io_err(&exe))?;
        reaped.map_err(io_err(&exe))?;
    }
    outcome?;
    for path in [stdout, stderr] {
        let mut output = Vec::new();
        File::open(&path)
            .map_err(io_err(&path))?
            .take(1024 * 1024)
            .read_to_end(&mut output)
            .map_err(io_err(&path))?;
        if let Some(version) = BambuVersion::from_help(&String::from_utf8_lossy(&output)) {
            return Ok(Some(version));
        }
    }
    Ok(None)
}

/// Picks the newest validated candidate that can slice, the first of equals, or explains what was found instead.
fn select(mut probed: Vec<Probed>) -> Result<BambuStudio> {
    let chosen = probed
        .iter()
        .enumerate()
        .filter_map(|(index, p)| match &p.version {
            Ok(Some(version)) => {
                // A build with no profiles cannot slice, so it never stands ahead of one that has them.
                let bare = p.profiles_dir.is_none() && derive_profiles_dir(&p.exe).is_none();
                Some((bare, version.rank()?, index))
            }
            _ => None,
        })
        .min()
        .map(|(.., index)| index);
    let Some(index) = chosen else {
        let found = probed
            .into_iter()
            .map(|p| {
                Ok(FoundBuild {
                    path: p.exe,
                    version: p.version?,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        return Err(BambuError::UnvalidatedStudio { found });
    };
    let Probed {
        exe,
        profiles_dir,
        version,
    } = probed.swap_remove(index);
    let version = version?.ok_or(BambuError::VersionUndetected { exe: exe.clone() })?;
    let profiles_dir = match profiles_dir {
        Some(dir) => dir,
        None => derive_profiles_dir(&exe)
            .ok_or_else(|| BambuError::ProfilesNotFound { exe: exe.clone() })?,
    };
    Ok(BambuStudio {
        exe,
        profiles_dir,
        version,
    })
}

/// Where Bambu Studio installs on this platform, in the order discovery tries them: each place, and the executables
/// inside it, or none when the place is the executable. A folder name that ends in `*` stands for each folder whose
/// name starts with the rest. The not-found error names these places.
fn installs() -> Vec<(PathBuf, &'static [&'static str])> {
    let home = dirs::home_dir().unwrap_or_default();
    if cfg!(target_os = "macos") {
        const APP: &[&str] = &["Contents/MacOS/BambuStudio"];
        vec![
            (PathBuf::from("/Applications/BambuStudio.app"), APP),
            (home.join("Applications/BambuStudio.app"), APP),
            (home.join("Applications/*/BambuStudio.app"), APP),
        ]
    } else {
        vec![
            (PathBuf::from("/usr/bin/bambu-studio"), &[]),
            (PathBuf::from("/opt/bambu-studio*"), &["squashfs-root/AppRun", "AppRun", "bin/bambu-studio"]),
            (home.join("opt/bambu-studio*/squashfs-root/AppRun"), &[]),
        ]
    }
}

/// Each path `place` names, with a folder name that ends in `*` standing for each folder whose name starts with the rest.
fn expand(place: &Path) -> Vec<PathBuf> {
    place.components().fold(vec![PathBuf::new()], |found, part| {
        match part.as_os_str().to_str().and_then(|name| name.strip_suffix('*')) {
            Some(start) => found.iter().flat_map(|dir| prefixed_subdirs(dir, start)).collect(),
            None => found.into_iter().map(|dir| dir.join(part)).collect(),
        }
    })
}

fn discover_candidates() -> Vec<Candidate> {
    installs()
        .into_iter()
        .flat_map(|(place, exes)| {
            expand(&place).into_iter().flat_map(move |found| match exes {
                [] => vec![found],
                exes => exes.iter().map(|exe| found.join(exe)).collect(),
            })
        })
        .filter(|exe| exe.is_file())
        .map(|exe| Candidate {
            exe,
            profiles_dir: None,
        })
        .collect()
}

/// Immediate subdirectories, sorted so discovery order is stable.
fn subdirs(dir: &Path) -> impl Iterator<Item = PathBuf> {
    let mut found: Vec<PathBuf> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect();
    found.sort();
    found.into_iter()
}

fn prefixed_subdirs<'a>(dir: &Path, prefix: &'a str) -> impl Iterator<Item = PathBuf> + 'a {
    subdirs(dir).filter(move |path| {
        path.file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with(prefix))
    })
}

/// Maps an executable to its bundled `profiles/BBL` directory across the known layouts:
/// AppImage (`AppRun` beside `resources/`), macOS bundle (`MacOS/` beside `Resources/`),
/// and FHS installs (`bin/` beside `share/bambu-studio/`).
fn derive_profiles_dir(exe: &Path) -> Option<PathBuf> {
    let exe_dir = exe.parent()?;
    let up = exe_dir.parent();
    [
        Some(exe_dir.join("resources/profiles/BBL")),
        up.map(|d| d.join("Resources/profiles/BBL")),
        up.map(|d| d.join("resources/profiles/BBL")),
        up.map(|d| d.join("share/bambu-studio/resources/profiles/BBL")),
    ]
    .into_iter()
    .flatten()
    .find(|dir| dir.is_dir())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn a_hung_version_probe_times_out_and_reaps_its_process() {
        let root = tempfile::tempdir().expect("tempdir");
        let exe = root.path().join("BambuStudio");
        let ready = exe.with_extension("ready");
        let pid_file = exe.with_extension("pid");
        crate::write_test_script(
            &exe,
            "#!/bin/sh\nset -e\necho $$ > \"$0.pid\"\n: > \"$0.ready\"\nexec sleep 86400\n",
        );
        let (started, start) = std::sync::mpsc::channel();
        let (send, receive) = std::sync::mpsc::channel();
        let expected_exe = exe.clone();
        // Start both limits once the script runs, so a slow start of the script counts against neither.
        let probe = std::thread::spawn(move || {
            let result = detect_version_with_clock(&exe, Duration::from_secs(1), |start| {
                let ready_at = crate::wait_for_test_marker(&ready);
                started.send(ready_at).expect("probe start");
                ready_at.unwrap_or(start)
            });
            send.send(result).expect("probe result");
        });
        let ready_at = start.recv().expect("probe thread").expect("the probe never started");
        let result = receive.recv_timeout(Duration::from_secs(5));
        let elapsed = ready_at.elapsed();
        let pid = std::fs::read_to_string(&pid_file).expect("probe pid");
        if result.is_err() {
            Command::new("kill")
                .arg(pid.trim())
                .status()
                .expect("stop the unbounded probe");
        }
        probe.join().expect("probe thread");
        assert!(
            result.is_ok(),
            "version check exceeded the outer 5 s limit with a 1 s probe limit"
        );
        let error = result
            .expect("bounded result")
            .expect_err("the timeout has its own error");
        assert!(
            matches!(error, BambuError::VersionCheckTimedOut { .. }),
            "{error}"
        );
        let message = error.to_string();
        assert!(
            message.contains(&format!(
                "Bambu Studio at {} did not answer",
                expected_exe.display()
            )),
            "{message}"
        );
        for guidance in [
            "did not answer its version check",
            "macOS",
            "Applications",
            "try again",
        ] {
            assert!(message.contains(guidance), "{message}");
        }
        assert!(elapsed < Duration::from_secs(3), "probe took {elapsed:?}");
        assert!(
            !Command::new("kill")
                .args(["-0", pid.trim()])
                .status()
                .expect("check probe pid")
                .success(),
            "the probe is gone and reaped"
        );
    }

    #[cfg(unix)]
    #[test]
    fn help_output_cannot_hold_the_probe_open() {
        let root = tempfile::tempdir().expect("tempdir");
        for (name, body) in [
            (
                "BambuStudio-flood",
                "dd if=/dev/zero bs=65536 count=32 2>/dev/null\necho 'BambuStudio-02.08.02.61:' >&2",
            ),
            (
                "BambuStudio-hold",
                "sleep 30 &\necho $! > \"$0.holder\"\necho 'BambuStudio-02.08.02.61:'",
            ),
        ] {
            let exe = root.path().join(name);
            let ready = exe.with_extension("ready");
            let holder_pid = exe.with_extension("holder");
            // Start the test clock once the script has written the output the probe must handle.
            crate::write_test_script(&exe, &format!("#!/bin/sh\nset -e\n{body}\n: > \"$0.ready\"\n"));
            let mut ready_at = None;
            let result = detect_version_with_clock(&exe, Duration::from_secs(1), |start| {
                ready_at = crate::wait_for_test_marker(&ready);
                ready_at.unwrap_or(start)
            });
            let elapsed = ready_at.map(|at| at.elapsed());
            if name == "BambuStudio-hold" && (ready_at.is_some() || holder_pid.is_file()) {
                let pid = std::fs::read_to_string(holder_pid).expect("holder pid");
                assert!(Command::new("kill")
                    .arg(pid.trim())
                    .status()
                    .expect("stop descriptor holder")
                    .success());
            }
            let elapsed = elapsed.expect("the fixture never finished writing its help output");
            assert!(
                elapsed < Duration::from_secs(3),
                "output held the probe open for {elapsed:?}"
            );
            assert_eq!(
                result.expect("probe").expect("version").as_str(),
                "02.08.02.61"
            );
        }
    }

    #[test]
    fn discovery_surfaces_a_timeout_unless_a_validated_candidate_is_available() {
        let timed_out = || Probed {
            exe: PathBuf::from("/held/BambuStudio"),
            profiles_dir: None,
            version: Err(BambuError::VersionCheckTimedOut {
                exe: PathBuf::from("/held/BambuStudio"),
            }),
        };
        let error = select(vec![
            probed("/unknown", None, Path::new("/profiles")),
            timed_out(),
        ])
        .expect_err("timeout is kept");
        assert!(
            matches!(error, BambuError::VersionCheckTimedOut { .. }),
            "{error}"
        );
        let studio = select(vec![
            timed_out(),
            probed("/validated", Some("02.08.02.61"), Path::new("/profiles")),
        ])
        .expect("later validated build");
        assert_eq!(studio.exe, Path::new("/validated"));
    }

    fn probed(exe: &str, version: Option<&str>, profiles: &Path) -> Probed {
        Probed {
            exe: PathBuf::from(exe),
            profiles_dir: Some(profiles.to_path_buf()),
            version: Ok(version.map(|v| BambuVersion(v.to_owned()))),
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_star_stands_for_each_folder_whose_name_starts_with_the_rest() {
        let root = tempfile::tempdir().expect("tempdir");
        for dir in ["bambu-studio-2", "bambu-studio-1/squashfs-root", "orca", "bambu-studio-file"] {
            std::fs::create_dir_all(root.path().join(dir)).expect("dir");
        }
        std::fs::remove_dir(root.path().join("bambu-studio-file")).expect("rmdir");
        std::fs::write(root.path().join("bambu-studio-file"), "").expect("a file, not a folder");
        let found = |place: &str| expand(&root.path().join(place));
        assert_eq!(found("bambu-studio*"), [root.path().join("bambu-studio-1"), root.path().join("bambu-studio-2")]);
        assert_eq!(found("bambu-studio*/squashfs-root/AppRun"), [
            root.path().join("bambu-studio-1/squashfs-root/AppRun"),
            root.path().join("bambu-studio-2/squashfs-root/AppRun"),
        ]);
        assert_eq!(found("*"), ["bambu-studio-1", "bambu-studio-2", "orca"].map(|dir| root.path().join(dir)));
        assert_eq!(found("orca/x"), [root.path().join("orca/x")], "a place with no star is itself");
    }

    #[test]
    fn parses_version_from_help_banner() {
        let help = "BambuStudio-02.08.02.61:\nUsage: bambu-studio [ OPTIONS ] [ file.3mf ]";
        assert_eq!(
            BambuVersion::from_help(help).map(|v| v.0).as_deref(),
            Some("02.08.02.61")
        );
        assert!(BambuVersion::from_help("Usage: slicer").is_none());
    }

    #[test]
    fn prefers_a_later_validated_candidate_over_an_earlier_unvalidated_one() {
        let profiles = Path::new("/profiles");
        let studio = select(vec![
            probed(
                "/Applications/BambuStudio.app/x",
                Some("02.07.01.62"),
                profiles,
            ),
            probed("/Users/o/Applications/B/x", Some("02.08.02.61"), profiles),
        ])
        .expect("validated candidate selected");
        assert_eq!(studio.exe, PathBuf::from("/Users/o/Applications/B/x"));
        assert!(studio.version.is_validated());
    }

    #[test]
    fn takes_the_newest_validated_build_and_still_accepts_the_older_one() {
        let profiles = Path::new("/profiles");
        let older = || probed("/older", Some("02.08.02.61"), profiles);
        let newer = || probed("/newer", Some("02.09.02.65"), profiles);
        for found in [vec![older(), newer()], vec![newer(), older()]] {
            assert_eq!(select(found).expect("validated").exe, Path::new("/newer"));
        }
        assert_eq!(select(vec![older()]).expect("validated").exe, Path::new("/older"));
        let first = select(vec![newer(), probed("/second", Some("02.09.02.65"), profiles)]).expect("validated");
        assert_eq!(first.exe, Path::new("/newer"), "the first of equals");
    }

    #[cfg(unix)]
    #[test]
    fn a_newer_build_without_its_profiles_does_not_hide_a_working_one() {
        let root = tempfile::tempdir().expect("tempdir");
        let whole = fake_app(root.path(), "Whole.app", "02.08.02.61");
        let bare = fake_app(root.path(), "Bare.app", "02.09.02.65");
        std::fs::remove_dir_all(bare.join("Contents/Resources")).expect("no profiles");
        let found = || Sources { env_cli: None, env_profiles: None };
        let studio = found()
            .locate(|| [&bare, &whole].map(|app| Candidate { exe: exe_of(app), profiles_dir: None }).into())
            .expect("the build that can slice");
        assert_eq!(studio.exe, exe_of(&whole));
        let error = found().locate(discovers(&bare)).expect_err("nothing else to use");
        assert!(matches!(error, BambuError::ProfilesNotFound { .. }), "{error}");
    }

    #[test]
    fn refuses_unvalidated_builds_and_names_their_versions() {
        let profiles = Path::new("/profiles");
        let err = select(vec![
            probed("/a", Some("02.07.01.62"), profiles),
            probed("/b", None, profiles),
        ])
        .expect_err("no validated build");
        let message = err.to_string();
        assert!(message.contains("/a (02.07.01.62)"), "{message}");
        assert!(message.contains("/b (unknown version)"), "{message}");
        assert!(message.contains("02.09.02.65, 02.08.02.61"), "{message}");
    }

    /// A macOS-style bundle whose executable prints `version` the way `--help` does.
    #[cfg(unix)]
    fn fake_app(root: &Path, name: &str, version: &str) -> PathBuf {
        let app = root.join(name);
        std::fs::create_dir_all(app.join("Contents/MacOS")).expect("MacOS dir");
        std::fs::create_dir_all(app.join("Contents/Resources/profiles/BBL")).expect("profiles dir");
        crate::write_test_script(
            &app.join("Contents/MacOS/BambuStudio"),
            &format!("#!/bin/sh\necho 'BambuStudio-{version}:'\n"),
        );
        app
    }

    #[cfg(unix)]
    fn exe_of(app: &Path) -> PathBuf {
        app.join("Contents/MacOS/BambuStudio")
    }

    #[cfg(unix)]
    fn discovers(app: &Path) -> impl FnOnce() -> Vec<Candidate> + '_ {
        move || {
            vec![Candidate {
                exe: exe_of(app),
                profiles_dir: None,
            }]
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_env_var_wins_over_discovery() {
        let root = tempfile::tempdir().expect("tempdir");
        let discovered = fake_app(root.path(), "Discovered.app", "02.08.02.61");
        let env = fake_app(root.path(), "Env.app", "02.08.02.61");

        let from_env = Sources {
            env_cli: Some(exe_of(&env)),
            env_profiles: None,
        }
        .locate(discovers(&discovered))
        .expect("env app");
        assert_eq!(from_env.exe, exe_of(&env));

        let from_discovery = Sources {
            env_cli: None,
            env_profiles: None,
        }
        .locate(discovers(&discovered))
        .expect("discovered app");
        assert_eq!(from_discovery.exe, exe_of(&discovered));
        assert_eq!(
            from_discovery.profiles_dir,
            discovered.join("Contents/Resources/profiles/BBL")
        );
    }

    /// Child half of the probe test. It runs only when the parent sets `M3D_PROBE_EXE`,
    /// in a process whose working directory the parent chose.
    #[cfg(unix)]
    #[test]
    fn probe_child() {
        if let Some(exe) = env::var_os("M3D_PROBE_EXE") {
            let version = detect_version(Path::new(&exe)).expect("probe completes");
            println!(
                "probe-version={}",
                version.as_ref().map_or("none", BambuVersion::as_str)
            );
        }
    }

    #[cfg(unix)]
    fn files_in(dir: &Path) -> std::collections::BTreeMap<std::ffi::OsString, Vec<u8>> {
        std::fs::read_dir(dir)
            .expect("read dir")
            .map(|entry| {
                let entry = entry.expect("dir entry");
                let bytes = std::fs::read(entry.path()).expect("read file");
                (entry.file_name(), bytes)
            })
            .collect()
    }

    /// Real Bambu Studio writes `result.json` into its working directory even for `--help`.
    #[cfg(unix)]
    #[test]
    fn version_probe_leaves_the_callers_directory_alone() {
        let root = tempfile::tempdir().expect("tempdir");
        let bin = root.path().join("bin");
        let scratch_root = root.path().join("tmp");
        let kept = root.path().join("kept");
        let fresh = root.path().join("fresh");
        for dir in [&bin, &scratch_root, &kept, &fresh] {
            std::fs::create_dir(dir).expect("dir");
        }
        std::fs::write(kept.join("result.json"), b"{\"mine\":true}\n").expect("result.json");
        std::fs::write(kept.join("notes.txt"), b"keep me").expect("notes");
        std::fs::write(fresh.join("notes.txt"), b"keep me too").expect("notes");
        for (name, banner) in [
            ("studio", "BambuStudio-02.08.02.61:"),
            ("garbled", "Usage: slicer"),
        ] {
            crate::write_test_script(
                &bin.join(name),
                &format!(
                    "#!/bin/sh\necho '{banner}'\nprintf '{{\"return_code\":0}}' > result.json\n"
                ),
            );
        }

        let test_name = format!(
            "{}::probe_child",
            module_path!().split_once("::").expect("crate").1
        );
        let probe = |cwd: &Path, exe: &str| {
            let before = files_in(cwd);
            let output = Command::new(env::current_exe().expect("test binary"))
                .args(["--exact", &test_name, "--nocapture", "--test-threads=1"])
                .current_dir(cwd)
                .env("M3D_PROBE_EXE", exe)
                .env("TMPDIR", &scratch_root)
                .output()
                .expect("child test");
            let stdout = String::from_utf8_lossy(&output.stdout);
            assert!(
                output.status.success(),
                "{stdout}{}",
                String::from_utf8_lossy(&output.stderr)
            );
            assert_eq!(files_in(cwd), before, "{exe} changed {}", cwd.display());
            assert!(
                std::fs::read_dir(&scratch_root)
                    .expect("read scratch root")
                    .next()
                    .is_none(),
                "{exe} left scratch behind"
            );
            stdout
                .lines()
                .find_map(|line| {
                    line.split_once("probe-version=")
                        .map(|(_, version)| version)
                })
                .expect("probe output")
                .to_owned()
        };

        assert_eq!(probe(&kept, "../bin/studio"), "02.08.02.61");
        assert_eq!(probe(&fresh, "../bin/studio"), "02.08.02.61");
        assert_eq!(probe(&fresh, "../bin/garbled"), "none");
        assert_eq!(probe(&fresh, "../bin/missing"), "none");
    }
}
