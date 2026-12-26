//! The one computer this device is paired with. The Keychain holds it, so a relaunch needs no new pairing.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::Url;

use crate::drafts::{self, Drafts, Folder};
use crate::events::Watcher;

/// Not the bundle id. Renaming either loses the pairing.
const SERVICE: &str = "com.materialize3d.mobile";
const ACCOUNT: &str = "paired-computer";

/// What the Keychain holds. The token is the computer's grant to this device and never leaves Rust.
#[derive(Clone, Serialize, Deserialize)]
pub struct Pairing {
    pub origin: Url,
    pub name: String,
    pub token: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub computer: Option<String>,
    /// This pairing is older than its computer's id, so a send that names no sender is its own.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub learned: bool,
}

impl Pairing {
    pub fn id(&self) -> PairingId {
        PairingId::of(&self.token)
    }

    /// Keep the old credential until its folder has moved. A launch can then find both names.
    fn identify(&mut self, id: String, keychain: &keyring::Entry, drafts: &Drafts) -> Result<(), Error> {
        let identified = Self { computer: Some(id), learned: true, ..self.clone() };
        keychain.set_password(&serde_json::to_string(&identified)?)?;
        *self = identified;
        drafts.migrate(&Folder::for_pairing(self))?;
        Ok(())
    }
}

/// Names one pairing: the first 16 characters of the lowercase hex SHA-256 of its token. Each pairing gets a new token,
/// so a new pairing, even with the same computer, gets a new id, and the token cannot be read back from it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct PairingId(String);

impl PairingId {
    pub fn of(token: &str) -> Self {
        PairingId(Sha256::digest(token.as_bytes()).iter().take(8).map(|byte| format!("{byte:02x}")).collect())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// What the window may know of the paired computer.
#[derive(Serialize)]
pub struct Computer {
    id: PairingId,
    name: String,
    origin: String,
}

impl From<&Pairing> for Computer {
    fn from(pairing: &Pairing) -> Self {
        Computer { id: pairing.id(), name: pairing.name.clone(), origin: pairing.origin.to_string() }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("This is not a Materialize pairing code.")]
    NotAPairingCode,
    #[error("The computer did not answer. Check that Tailscale is on. {0}")]
    Unreachable(#[from] reqwest::Error),
    #[error("Materialize 3D is not open on the computer.")]
    AppClosed,
    #[error("This code is wrong, expired, or already used. Show a new code on the computer and scan again.")]
    CodeRefused,
    #[error("The computer refused to pair ({0}).")]
    Refused(u16),
    // A 200 means the computer took the code, so it has this device on its list.
    #[error("Your Mac answered, but the answer could not be read. Your Mac may list this device: in Settings, under Phone and tablet, choose Forget beside it, then New code.")]
    Unreadable(#[source] reqwest::Error),
    #[error("The Keychain refused the pairing. {0}")]
    Keychain(#[from] keyring::Error),
    #[error("The saved pairing is damaged. Pair again. {0}")]
    Damaged(#[from] serde_json::Error),
    #[error("This device could not keep the draft. {0}")]
    Drafts(#[from] std::io::Error),
    #[error("A newer pairing or a Forget took this pairing's place, so it changed nothing.")]
    Superseded,
}

impl Serialize for Error {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let kind = match self {
            Error::NotAPairingCode => "invalid",
            Error::CodeRefused => "codeRefused",
            Error::Unreachable(_) | Error::AppClosed => "unreachable",
            Error::Keychain(_) => "keychain",
            _ => "other",
        };
        serde_json::json!({ "kind": kind, "message": self.to_string() }).serialize(serializer)
    }
}

/// What Cancel found: the computer if the save had already won, and whether the attempt's code had left this device.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cancelled {
    computer: Option<Computer>,
    code_sent: bool,
}

/// One try at pairing. The window holds its number, which `pair` and `cancel_pair` take.
#[derive(Clone, Copy)]
struct Attempt {
    /// The pairing generation it started at.
    generation: u64,
    /// Whether its code has left this device.
    code_sent: bool,
}

/// The pairing in memory, its generation (a save, Cancel or Forget advances it), and every attempt, by its number.
/// `paired_computer`, which the window calls first, reads the pairing from the Keychain.
#[derive(Default)]
pub struct Paired(Mutex<Option<Pairing>>, AtomicU64, Mutex<Vec<Attempt>>);

impl Paired {
    pub fn current(&self) -> Option<Pairing> {
        self.0.lock().expect("pairing lock").clone()
    }

    /// Keep the lock through the file operation. A writer must not recreate a folder after a move or Forget.
    pub fn with_folder<T>(&self, work: impl FnOnce(&Folder) -> Result<T, drafts::Error>) -> Result<T, drafts::Error> {
        let current = self.0.lock().expect("pairing lock");
        let pairing = current.as_ref().ok_or(drafts::Error::Unpaired)?;
        work(&Folder::for_pairing(pairing))
    }

    pub fn learn(&self, generation: u64, id: String, keychain: &keyring::Entry, drafts: &Drafts) -> Result<(), Error> {
        let mut current = self.0.lock().expect("pairing lock");
        let pairing = current.as_mut().ok_or(Error::Superseded)?;
        if self.generation() != generation || pairing.computer.is_some() {
            return Err(Error::Superseded);
        }
        pairing.identify(id, keychain, drafts)
    }

    /// The generation a pairing attempt starts from.
    pub fn generation(&self) -> u64 {
        self.1.load(Ordering::SeqCst)
    }

    /// Cancel and save take the same lock. If the save already won, show the computer we actually kept.
    fn cancel(&self, attempt: usize) -> Cancelled {
        let current = self.0.lock().expect("pairing lock");
        let Attempt { generation, code_sent } = self.2.lock().expect("attempts lock")[attempt];
        if self.generation() != generation {
            return Cancelled { computer: current.as_ref().map(Computer::from), code_sent };
        }
        self.1.fetch_add(1, Ordering::SeqCst);
        Cancelled { computer: None, code_sent }
    }

    /// Starts an attempt, which has sent nothing yet.
    fn begin(&self) -> usize {
        let mut attempts = self.2.lock().expect("attempts lock");
        attempts.push(Attempt { generation: self.generation(), code_sent: false });
        attempts.len() - 1
    }

    /// The last step before a code leaves this device. Cancel takes the same lock, so it knows whether this one did.
    /// Answers the generation the pairing must still have when it lands.
    fn sending(&self, attempt: usize) -> Result<u64, Error> {
        let _current = self.0.lock().expect("pairing lock");
        let attempt = &mut self.2.lock().expect("attempts lock")[attempt];
        if self.generation() != attempt.generation {
            return Err(Error::Superseded);
        }
        attempt.code_sent = true;
        Ok(attempt.generation)
    }

    /// Lands a pairing that started at `generation`. Under the pairing lock, `save` keeps it, and it becomes the current
    /// pairing. A save, Cancel or Forget since the attempt started supersedes it, and then
    /// nothing changes, so a pairing that finishes late never sweeps away the drafts of the one that took its place. An
    /// attempt that was refused supersedes nothing, so a second scan of a spent code leaves the first to land.
    fn land(&self, generation: u64, pairing: Pairing, save: impl FnOnce(&mut Option<Pairing>, &Pairing) -> Result<(), Error>) -> Result<(), Error> {
        let mut current = self.0.lock().expect("pairing lock");
        if self.generation() != generation {
            return Err(Error::Superseded);
        }
        save(&mut current, &pairing)?;
        self.1.fetch_add(1, Ordering::SeqCst);
        *current = Some(pairing);
        Ok(())
    }

    /// Forgets the pairing once `delete` takes it out of the Keychain, and answers it. A `delete` that fails changes
    /// nothing. One that succeeds supersedes every pairing still on its way.
    fn forget(&self, delete: impl FnOnce() -> Result<(), Error>) -> Result<Option<Pairing>, Error> {
        let mut current = self.0.lock().expect("pairing lock");
        delete()?;
        self.1.fetch_add(1, Ordering::SeqCst);
        Ok(current.take())
    }
}

pub fn entry() -> keyring::Result<keyring::Entry> {
    keyring::Entry::new(SERVICE, ACCOUNT)
}

fn saved(keychain: &keyring::Entry) -> Result<Option<String>, Error> {
    match keychain.get_password() {
        Ok(json) => Ok(Some(json)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(err) => Err(err.into()),
    }
}

/// The pairing a damaged record still tells of, when it names the computer that pairs again. Its token names the folder
/// of a move that never finished.
fn recovered(json: &str, next: &Pairing) -> Option<Pairing> {
    let record: serde_json::Value = serde_json::from_str(json).ok()?;
    let token = record["token"].as_str().unwrap_or_default().to_owned();
    (record["computer"].as_str() == next.computer.as_deref()).then(|| Pairing { token, ..next.clone() })
}

/// The reply to a redeemed pairing code, as `POST /api/v1/pair` answers it.
#[derive(Deserialize)]
struct Grant {
    token: String,
    computer: Identity,
}

#[derive(Deserialize)]
pub struct Identity {
    #[serde(deserialize_with = "mac_id")]
    pub id: String,
    name: String,
}

/// Replies belong to the Mac with this id, so an id that names no Mac would let two of them share replies. The Keychain
/// also holds it, so it stays short.
fn mac_id<'de, D: serde::Deserializer<'de>>(answer: D) -> Result<String, D::Error> {
    let id = String::deserialize(answer)?;
    if id.trim().is_empty() || id.len() > 256 {
        return Err(serde::de::Error::custom("the computer gave no usable id"));
    }
    Ok(id)
}

/// The computer's origin and the code from the link in its QR image, `https://<host>.<tailnet>.ts.net[:port]/pair?code=<code>`
/// and nothing more. Only a Tailscale Serve address on the person's tailnet can pair this device.
fn parse_link(link: &str) -> Result<(Url, String), Error> {
    let link = Url::parse(link).map_err(|_| Error::NotAPairingCode)?;
    let serve = link.scheme() == "https"
        && link.host_str().is_some_and(|host| host.ends_with(".ts.net"))
        && link.username().is_empty()
        && link.password().is_none()
        && link.path() == "/pair"
        && link.fragment().is_none();
    let mut query = link.query_pairs();
    let code = match (query.next(), query.next()) {
        (Some((key, code)), None) if key == "code" && !code.is_empty() && code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') => code.into_owned(),
        _ => return Err(Error::NotAPairingCode),
    };
    if !serve {
        return Err(Error::NotAPairingCode);
    }
    let origin = Url::parse(&link.origin().ascii_serialization()).map_err(|_| Error::NotAPairingCode)?;
    Ok((origin, code))
}

/// Reads the body of the computer's yes.
async fn read_grant(reply: reqwest::Response) -> Result<Grant, Error> {
    reply.json().await.map_err(Error::Unreadable)
}

/// Give the window its attempt before it submits the code. Cancel can reach Rust before the async pair task starts.
#[tauri::command]
pub fn pairing_attempt(paired: tauri::State<'_, Paired>) -> usize {
    paired.begin()
}

#[tauri::command]
pub fn cancel_pair(attempt: usize, paired: tauri::State<'_, Paired>) -> Cancelled {
    paired.cancel(attempt)
}

/// Reads the saved pairing, and sweeps away the drafts of every other. A Keychain that refuses, or a damaged item,
/// reaches the window, which offers to pair again.
#[tauri::command]
pub fn paired_computer(paired: tauri::State<'_, Paired>, drafts: tauri::State<'_, Drafts>) -> Result<Option<Computer>, Error> {
    restore(&paired, &drafts, &entry()?)
}

fn restore(paired: &Paired, drafts: &Drafts, keychain: &keyring::Entry) -> Result<Option<Computer>, Error> {
    let mut current = paired.0.lock().expect("pairing lock");
    *current = saved(keychain)?.map(|json| serde_json::from_str(&json)).transpose()?;
    let keep = current.as_ref().map(Folder::for_pairing);
    if let Some(folder) = &keep {
        drafts.migrate(folder)?;
    }
    drafts.sweep(keep.as_ref());
    Ok(current.as_ref().map(Computer::from))
}

fn refusal(status: StatusCode) -> Error {
    match status {
        StatusCode::FORBIDDEN => Error::CodeRefused,
        // Tailscale answers for the Mac when nothing listens behind it.
        StatusCode::BAD_GATEWAY => Error::AppClosed,
        status => Error::Refused(status.as_u16()),
    }
}

/// Redeems a code and keeps the drafts only when pairing the same computer.
#[tauri::command]
pub async fn pair(link: String, device: String, attempt: usize, paired: tauri::State<'_, Paired>, drafts: tauri::State<'_, Drafts>) -> Result<Computer, Error> {
    let (origin, code) = parse_link(&link)?;
    let generation = paired.sending(attempt)?;
    let reply = crate::remote::client()
        .post(crate::remote::url(&origin, "/api/v1/pair", None))
        .json(&serde_json::json!({ "code": code, "name": device }))
        .send()
        .await?;
    let grant = match reply.status() {
        status if status.is_success() => read_grant(reply).await?,
        status => return Err(refusal(status)),
    };
    accept(&paired, &drafts, &entry()?, generation, origin, grant)
}

fn accept(paired: &Paired, drafts: &Drafts, keychain: &keyring::Entry, generation: u64, origin: Url, grant: Grant) -> Result<Computer, Error> {
    let Identity { id, name } = grant.computer;
    let pairing = Pairing { origin, name, token: grant.token, computer: Some(id.clone()), learned: false };
    let computer = Computer::from(&pairing);
    // The Keychain and memory change together, so two scans that finish out of order leave one pairing in both.
    paired.land(generation, pairing, |previous, next| {
        // The pairing screen also opens when the Keychain refused a read at launch.
        let mut damaged = None;
        if previous.is_none() {
            if let Some(json) = saved(keychain)? {
                *previous = serde_json::from_str(&json).ok();
                damaged = recovered(&json, next);
            }
        }
        let folder = Folder::for_pairing(next);
        match previous.as_mut().or(damaged.as_mut()) {
            Some(old) if old.computer.is_none() && old.origin.origin() == next.origin.origin() => {
                old.identify(id, keychain, drafts)?;
            }
            Some(old) if old.computer == next.computer => drafts.migrate(&Folder::for_pairing(old))?,
            _ => drafts.clear(&folder)?,
        }
        keychain.set_password(&serde_json::to_string(next)?)?;
        drafts.sweep(Some(&folder));
        Ok(())
    })?;
    Ok(computer)
}

/// Forgets the computer: its credential, its link, and every draft written for its chats.
#[tauri::command]
pub fn forget(paired: tauri::State<'_, Paired>, drafts: tauri::State<'_, Drafts>, watcher: tauri::State<'_, Watcher>) -> Result<(), Error> {
    forget_computer(&paired, &drafts, &watcher, &entry()?)
}

fn forget_computer(paired: &Paired, drafts: &Drafts, watcher: &Watcher, keychain: &keyring::Entry) -> Result<(), Error> {
    // The credential goes first, so an error leaves the pairing and its drafts as they were, and the window goes on with them.
    paired.forget(|| {
        match keychain.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(err) => return Err(err.into()),
        }
        watcher.stop();
        drafts.sweep(None);
        Ok(())
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pairing(token: &str) -> Pairing {
        Pairing { computer: None, learned: false, origin: Url::parse("https://studio.tail1234.ts.net:47380/").expect("an origin"), name: "Studio Mac".into(), token: token.into() }
    }

    fn token(paired: &Paired) -> Option<String> {
        paired.current().map(|pairing| pairing.token)
    }

    #[test]
    fn a_pairing_that_finishes_after_a_newer_one_landed_changes_nothing() {
        let paired = Paired::default();
        let first = paired.generation();
        let second = paired.generation();
        paired.land(second, pairing("token-b"), |_, _| Ok(())).expect("the newer pairing lands");
        let mut saved = false;
        let late = paired.land(first, pairing("token-a"), |_, _| {
            saved = true;
            Ok(())
        });
        assert!(matches!(late, Err(Error::Superseded)));
        assert!(!saved, "the late pairing reached the Keychain and the drafts");
        assert_eq!(token(&paired), Some("token-b".into()));
    }

    #[test]
    fn a_refused_second_scan_leaves_the_first_pairing_to_land() {
        let paired = Paired::default();
        let first = paired.generation();
        // A second scan of the same code starts, and the computer refuses it, so it never lands.
        let _second = paired.generation();
        paired.land(first, pairing("token-a"), |_, _| Ok(())).expect("the first pairing lands");
        assert_eq!(token(&paired), Some("token-a".into()));
    }

    #[test]
    fn a_pairing_on_its_way_when_forget_succeeds_changes_nothing() {
        let paired = Paired::default();
        paired.land(paired.generation(), pairing("token-a"), |_, _| Ok(())).expect("a pairing");
        let on_its_way = paired.generation();
        let forgotten = paired.forget(|| Ok(())).expect("a forget");
        assert_eq!(forgotten.map(|pairing| pairing.token), Some("token-a".into()));
        assert!(matches!(paired.land(on_its_way, pairing("token-b"), |_, _| Ok(())), Err(Error::Superseded)));
        assert_eq!(token(&paired), None);
    }

    #[test]
    fn a_forget_whose_keychain_delete_fails_changes_nothing() {
        let paired = Paired::default();
        paired.land(paired.generation(), pairing("token-a"), |_, _| Ok(())).expect("a pairing");
        let on_its_way = paired.generation();
        assert!(paired.forget(|| Err(Error::Superseded)).is_err());
        assert_eq!(token(&paired), Some("token-a".into()));
        // Nothing was forgotten, so a pairing on its way still lands.
        paired.land(on_its_way, pairing("token-b"), |_, _| Ok(())).expect("the pairing lands");
    }

    #[test]
    fn the_window_gets_the_pairing_id_and_never_the_token() {
        let pairing = Pairing { computer: None, learned: false, origin: Url::parse("https://studio.tail1234.ts.net:47380/").expect("an origin"), name: "Studio Mac".into(), token: "token-a".into() };
        let shown = serde_json::to_value(Computer::from(&pairing)).expect("a computer");
        // The first 16 hex characters of the SHA-256 of "token-a".
        assert_eq!(shown, serde_json::json!({ "id": "a70bf50e531ce1a8", "name": "Studio Mac", "origin": "https://studio.tail1234.ts.net:47380/" }));
        assert_eq!(pairing.id(), Pairing { token: "token-a".into(), ..pairing.clone() }.id());
        assert_ne!(pairing.id(), Pairing { token: "token-b".into(), ..pairing }.id());
    }

    #[test]
    fn cancel_stops_a_late_grant_before_the_keychain_and_drafts_change() {
        let paired = Paired::default();
        let first = paired.begin();
        let started = paired.generation();
        assert!(paired.cancel(first).computer.is_none());
        let late = paired.land(started, pairing("late"), |_, _| panic!("saved a cancelled pairing"));
        assert!(matches!(late, Err(Error::Superseded)));
        assert_eq!(token(&paired), None);

        let retry = paired.begin();
        paired.land(paired.generation(), pairing("retry"), |_, _| Ok(())).expect("the next code works");
        // If the save won the race, the window must show that pairing.
        assert_eq!(paired.cancel(retry).computer.unwrap().id, PairingId::of("retry"));
        assert_eq!(token(&paired).as_deref(), Some("retry"));
    }

    #[test]
    fn cancel_says_whether_the_code_left_this_device() {
        let paired = Paired::default();
        let early = paired.begin();
        assert!(!paired.cancel(early).code_sent);
        assert!(matches!(paired.sending(early), Err(Error::Superseded)), "a cancelled code still went out");

        let out = paired.begin();
        paired.sending(out).expect("the code goes out");
        assert!(paired.cancel(out).code_sent);

        // A try that failed leaves the generation where it was, and the next try has sent nothing yet.
        let failed = paired.begin();
        paired.sending(failed).expect("the code goes out");
        assert!(!paired.cancel(paired.begin()).code_sent);
    }

    #[test]
    fn a_new_attempt_leaves_an_earlier_ones_code_sent_mark() {
        let paired = Paired::default();
        let first = paired.begin();
        paired.sending(first).expect("the code goes out");
        let _second = paired.begin();
        assert!(paired.cancel(first).code_sent, "a later attempt cleared the mark, so nobody hears the Mac may list this device");
    }

    #[test]
    fn a_200_answer_that_cannot_be_read_does_not_blame_tailscale() {
        let reply = reqwest::Response::from(tauri::http::Response::new("<html>"));
        let error = tauri::async_runtime::block_on(read_grant(reply)).err().expect("an unreadable answer");
        let shown = serde_json::to_value(&error).expect("an error");
        assert_eq!(shown["kind"], "other");
        let message = shown["message"].as_str().expect("words");
        assert!(!message.contains("Tailscale"), "{message}");
        assert!(message.contains("may list this device"), "{message}");
    }

    #[test]
    fn pairing_failures_give_the_window_a_kind_and_the_original_words() {
        for (error, kind) in [
            (Error::NotAPairingCode, "invalid"),
            (Error::CodeRefused, "codeRefused"),
            (Error::Keychain(keyring::Error::NoEntry), "keychain"),
            (Error::Refused(500), "other"),
        ] {
            assert_eq!(serde_json::to_value(&error).unwrap(), serde_json::json!({ "kind": kind, "message": error.to_string() }));
        }
    }

    #[test]
    fn a_mac_whose_app_is_closed_counts_as_out_of_reach() {
        let kind = |status| serde_json::to_value(refusal(status)).expect("an error")["kind"].clone();
        assert_eq!(kind(StatusCode::BAD_GATEWAY), "unreachable");
        assert_eq!(kind(StatusCode::FORBIDDEN), "codeRefused");
        assert_eq!(kind(StatusCode::INTERNAL_SERVER_ERROR), "other");
    }

    #[test]
    fn a_pairing_link_gives_the_origin_with_its_port_and_the_code() {
        let (origin, code) = parse_link("https://studio.tail1234.ts.net:47380/pair?code=K7Q2").expect("a pairing link");
        assert_eq!(origin.as_str(), "https://studio.tail1234.ts.net:47380/");
        assert_eq!(code, "K7Q2");
    }

    #[test]
    fn a_serve_address_on_443_has_no_port() {
        let (origin, _) = parse_link("https://studio.tail1234.ts.net/pair?code=K7Q2").expect("a pairing link");
        assert_eq!(origin.as_str(), "https://studio.tail1234.ts.net/");
    }

    #[test]
    fn any_other_text_is_not_a_pairing_code() {
        for text in [
            "hello",
            "http://studio.tail1234.ts.net:47380/pair?code=K7Q2",
            "https://studio.example.com:47380/pair?code=K7Q2",
            "https://studio.tail1234.ts.net:47380/other?code=K7Q2",
            "https://studio.tail1234.ts.net:47380/pair",
            "https://studio.tail1234.ts.net:47380/pair?code=",
            "https://studio.tail1234.ts.net:47380/pair?code=K7Q2&code=OTHER",
            "https://studio.tail1234.ts.net:47380/pair?code=K7Q2&next=x",
            "https://studio.tail1234.ts.net:47380/pair?code=K7Q2#x",
            "https://me@studio.tail1234.ts.net:47380/pair?code=K7Q2",
            "https://studio.tail1234.ts.net:47380/pair?code=K7%2FQ2",
        ] {
            assert!(matches!(parse_link(text), Err(Error::NotAPairingCode)), "{text}");
        }
    }
}

#[cfg(test)]
mod replies;
