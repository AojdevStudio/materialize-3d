//! The phone keeps one draft per chat on the paired computer. Only the device that sent a revision can settle it.
//! Pairing that computer again keeps the words and pictures but gives the phone a new device.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::paired::{Paired, Pairing, PairingId};

fn hash(id: &str) -> String {
    Sha256::digest(id.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// An older pairing has only its own folder until the computer tells us its id.
pub struct Folder {
    pairing: PairingId,
    computer: Option<String>,
    /// Whether a send that names no sender is this pairing's own.
    unnamed: bool,
}

impl Folder {
    pub fn for_pairing(pairing: &Pairing) -> Self {
        Self {
            pairing: pairing.id(),
            computer: pairing.computer.as_deref().map(hash),
            unnamed: pairing.learned || pairing.computer.is_none(),
        }
    }

    fn name(&self) -> &str {
        self.computer.as_deref().unwrap_or_else(|| self.pairing.as_str())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Picture {
    pub name: String,
    /// The picture's bytes, base64, as the computer's draft route takes them.
    pub data: String,
}

/// A send that went out as revision `rev` of the computer's copy of this draft.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Sent {
    pub rev: u64,
    /// A refused start keeps its revision but waits for another tap before trying it again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub retry: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pairing: Option<PairingId>,
    /// The last chat entry the window showed at the tap, or -1 for a chat with none. Absent when the chat was not read
    /// yet, and in files written by an older app.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Draft {
    pub text: String,
    pub pictures: Vec<Picture>,
    pub sent: Option<Sent>,
    #[serde(default, rename = "mayHaveArrived", skip_serializing_if = "std::ops::Not::not")]
    pub may_have_arrived: bool,
}

impl Draft {
    fn is_empty(&self) -> bool {
        self.text.is_empty() && self.pictures.is_empty() && self.sent.is_none()
    }
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0} is not a chat this device can keep a draft for.")]
    Project(String),
    #[error("This device is not paired with a computer, so it keeps no draft.")]
    Unpaired,
    #[error("This device could not keep the draft. {0}")]
    Io(#[from] std::io::Error),
    #[error("The saved draft is damaged. {0}")]
    Damaged(#[from] serde_json::Error),
}

impl Serialize for Error {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

/// The app's drafts folder, under its data folder.
pub struct Drafts {
    dir: PathBuf,
}

impl Drafts {
    pub fn new(dir: PathBuf) -> Self {
        Drafts { dir }
    }

    /// The Keychain already names both folders. After a crash or an I/O error, finish the move before a read,
    /// a write or a sweep. A rename on this volume replaces a file in one step, even with no space for a copy.
    pub fn migrate(&self, folder: &Folder) -> std::io::Result<()> {
        let Some(computer) = &folder.computer else { return Ok(()) };
        let old = self.dir.join(folder.pairing.as_str());
        if !old.try_exists()? {
            return Ok(());
        }
        let dest = self.dir.join(computer);
        if !dest.try_exists()? {
            return fs::rename(old, dest);
        }
        for entry in fs::read_dir(&old)? {
            let entry = entry?;
            let target = dest.join(entry.file_name());
            if target.try_exists()? {
                let kept = fs::metadata(&target)?;
                if kept.is_file() && kept.modified()? >= entry.metadata()?.modified()? {
                    continue;
                }
            }
            fs::rename(entry.path(), target)?;
        }
        fs::remove_dir_all(old)
    }

    /// A failed cleanup after Forget must not give an old draft back to a fresh pairing.
    pub fn clear(&self, folder: &Folder) -> std::io::Result<()> {
        match fs::remove_dir_all(self.dir.join(folder.name())) {
            Err(err) if err.kind() != ErrorKind::NotFound => Err(err),
            _ => Ok(()),
        }
    }

    fn file(&self, folder: &Folder, project: &str) -> Result<PathBuf, Error> {
        if project.is_empty() {
            return Err(Error::Project(project.into()));
        }
        self.migrate(folder)?;
        Ok(self.dir.join(folder.name()).join(format!("{}.json", hash(project))))
    }

    pub fn load(&self, folder: &Folder, project: &str) -> Result<Option<Draft>, Error> {
        let bytes = match fs::read(self.file(folder, project)?) {
            Ok(bytes) => bytes,
            Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
            Err(err) => return Err(err.into()),
        };
        let mut draft: Draft = serde_json::from_slice(&bytes)?;
        if let Some(sent) = &mut draft.sent {
            let ours = sent.pairing.take().map_or(folder.unnamed, |sender| sender == folder.pairing);
            if !ours {
                draft.sent = None;
                draft.may_have_arrived = true;
            }
        }
        Ok(Some(draft))
    }

    /// Write through a temporary file so a crash leaves the old draft or the new one.
    pub fn save(&self, folder: &Folder, project: &str, mut draft: Draft) -> Result<(), Error> {
        let file = self.file(folder, project)?;
        if draft.is_empty() {
            return remove(&file);
        }
        if let Some(sent) = &mut draft.sent {
            sent.pairing = Some(folder.pairing.clone());
        }
        fs::create_dir_all(self.dir.join(folder.name()))?;
        let temp = file.with_extension("json.tmp");
        fs::write(&temp, serde_json::to_vec(&draft)?)?;
        fs::rename(&temp, &file)?;
        Ok(())
    }

    /// An entry that could not be removed when the pairing changed or was forgotten waits for the next launch.
    pub fn sweep(&self, keep: Option<&Folder>) {
        // No folder yet means nothing to sweep.
        let Ok(entries) = fs::read_dir(&self.dir) else { return };
        for entry in entries.flatten() {
            if keep.is_some_and(|keep| entry.file_name() == keep.name()) {
                continue;
            }
            let path = entry.path();
            let _ = if entry.file_type().is_ok_and(|kind| kind.is_dir()) { fs::remove_dir_all(path) } else { fs::remove_file(path) };
        }
    }
}

fn remove(file: &Path) -> Result<(), Error> {
    match fs::remove_file(file) {
        Err(err) if err.kind() != ErrorKind::NotFound => Err(err.into()),
        _ => Ok(()),
    }
}

#[tauri::command]
pub fn draft_load(project: String, drafts: tauri::State<'_, Drafts>, paired: tauri::State<'_, Paired>) -> Result<Option<Draft>, Error> {
    paired.with_folder(|folder| drafts.load(folder, &project))
}

#[tauri::command]
pub fn draft_save(project: String, draft: Draft, drafts: tauri::State<'_, Drafts>, paired: tauri::State<'_, Paired>) -> Result<(), Error> {
    paired.with_folder(|folder| drafts.save(folder, &project, draft))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn drafts(name: &str) -> Drafts {
        let dir = std::env::temp_dir().join(format!("m3d-drafts-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        Drafts::new(dir)
    }

    fn photo() -> Draft {
        Draft {
            text: "Make it 2 mm thicker".into(),
            pictures: vec![Picture { name: "clip.jpg".into(), data: "/9j/4AAQ".into() }],
            sent: Some(Sent { rev: 41, pairing: None, after: None, retry: false }),
            may_have_arrived: false,
        }
    }

    fn a() -> Folder {
        Folder { computer: None, unnamed: true, pairing: PairingId::of("token-a") }
    }

    fn b() -> Folder {
        Folder { computer: None, unnamed: true, pairing: PairingId::of("token-b") }
    }

    #[test]
    fn a_saved_draft_reads_back_whole() {
        let drafts = drafts("round-trip");
        assert_eq!(drafts.load(&a(), "2026-11-24-desk-clip").expect("a load"), None);
        drafts.save(&a(), "2026-11-24-desk-clip", photo()).expect("a save");
        assert_eq!(drafts.load(&a(), "2026-11-24-desk-clip").expect("a load"), Some(photo()));
        // The temporary file the save wrote first is gone.
        assert_eq!(fs::read_dir(drafts.dir.join(a().name())).expect("the folder").count(), 1);
    }

    /// The window matches the computer's copy of an unconfirmed send by the last chat entry it showed at the tap.
    #[test]
    fn an_unconfirmed_send_keeps_the_last_entry_seen_at_its_tap() {
        let drafts = drafts("after");
        for sent in [serde_json::json!({ "rev": 7, "after": -1 }), serde_json::json!({ "rev": 7 }), serde_json::json!({ "rev": 7, "retry": true })] {
            let kept = serde_json::json!({ "text": "Once more", "pictures": [], "sent": sent });
            drafts.save(&a(), "desk-clip", serde_json::from_value(kept.clone()).expect("a draft")).expect("a save");
            let read = drafts.load(&a(), "desk-clip").expect("a load");
            assert_eq!(serde_json::to_value(read).expect("json"), kept);
        }
    }

    #[test]
    fn an_empty_draft_with_no_send_removes_the_file() {
        let drafts = drafts("empty");
        drafts.save(&a(), "desk-clip", photo()).expect("a save");
        let empty = Draft { text: String::new(), pictures: vec![], sent: None, may_have_arrived: false };
        drafts.save(&a(), "desk-clip", empty.clone()).expect("a save");
        assert_eq!(fs::read_dir(drafts.dir.join(a().name())).expect("the folder").count(), 0);
        assert_eq!(drafts.load(&a(), "desk-clip").expect("a load"), None);
        // An empty draft that still waits on a send's answer is kept.
        let unconfirmed = Draft { sent: Some(Sent { rev: 7, pairing: None, after: None, retry: false }), ..empty };
        drafts.save(&a(), "desk-clip", unconfirmed.clone()).expect("a save");
        assert_eq!(drafts.load(&a(), "desk-clip").expect("a load"), Some(unconfirmed));
    }

    #[test]
    fn any_project_id_keeps_its_draft_in_the_folder() {
        let drafts = drafts("ids");
        let long = "p".repeat(124);
        for project in ["Desk Clip", "../escape", "a/b", "..", "-flag", "x.json", "Ünïcode clip", &long] {
            drafts.save(&a(), project, photo()).expect(project);
            assert_eq!(drafts.load(&a(), project).expect(project), Some(photo()), "{project}");
        }
        assert_eq!(drafts.load(&a(), "desk clip").expect("a load"), None);
        let folder = drafts.dir.join(a().name());
        let names: Vec<_> = fs::read_dir(&folder).expect("the folder").map(|entry| entry.expect("an entry").file_name()).collect();
        assert_eq!(names.len(), 8);
        assert!(folder.join("31a548c4ae36a1ac97c5c1033ef6128947b6a47c20bb96d3cd24dc6753c58a87.json").exists());
        assert!(folder.join("1ba7343c47dc442de7dec43a995deb9a7b62234ecca16d7c6f597b5155bd85b1.json").exists());
        assert!(!folder.parent().expect("a parent").join("escape.json").exists());
    }

    #[test]
    fn an_empty_project_id_names_no_file() {
        let drafts = drafts("refused");
        assert!(matches!(drafts.save(&a(), "", photo()), Err(Error::Project(_))));
        assert!(matches!(drafts.load(&a(), ""), Err(Error::Project(_))));
    }

    #[test]
    fn the_same_chat_id_on_two_computers_keeps_two_drafts() {
        let drafts = drafts("pairings");
        drafts.save(&a(), "desk-clip", photo()).expect("a save");
        assert_eq!(drafts.load(&b(), "desk-clip").expect("a load"), None);
        let other = Draft { text: "Make it blue".into(), pictures: vec![], sent: None, may_have_arrived: false };
        drafts.save(&b(), "desk-clip", other.clone()).expect("a save");
        assert_eq!((drafts.load(&a(), "desk-clip").expect("a load"), drafts.load(&b(), "desk-clip").expect("a load")), (Some(photo()), Some(other)));
    }

    #[test]
    fn remove_takes_one_pairing_and_leaves_the_other() {
        let drafts = drafts("remove");
        drafts.save(&a(), "desk-clip", photo()).expect("a save");
        drafts.save(&b(), "desk-clip", photo()).expect("a save");
        drafts.clear(&a()).expect("remove");
        assert_eq!((drafts.load(&a(), "desk-clip").expect("a load"), drafts.load(&b(), "desk-clip").expect("a load")), (None, Some(photo())));
        drafts.clear(&a()).expect("remove");
    }

    #[test]
    fn a_sweep_keeps_only_the_current_pairing() {
        let drafts = drafts("sweep");
        // Nothing saved yet, so there is no folder to sweep.
        drafts.sweep(Some(&a()));
        drafts.save(&a(), "desk-clip", photo()).expect("a save");
        drafts.save(&b(), "desk-clip", photo()).expect("a save");
        // A draft file from before drafts belonged to a pairing.
        fs::write(drafts.dir.join("31a548c4ae36a1ac97c5c1033ef6128947b6a47c20bb96d3cd24dc6753c58a87.json"), b"{}").expect("a loose file");

        drafts.sweep(Some(&b()));
        let names: Vec<_> = fs::read_dir(&drafts.dir).expect("the folder").map(|entry| entry.expect("an entry").file_name()).collect();
        assert_eq!(names, vec![std::ffi::OsString::from(b().name())]);
        assert_eq!(drafts.load(&b(), "desk-clip").expect("a load"), Some(photo()));

        drafts.sweep(None);
        assert_eq!(fs::read_dir(&drafts.dir).expect("the folder").count(), 0);
    }
}
