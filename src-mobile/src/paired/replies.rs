use std::fs;
use std::path::PathBuf;
use std::time::{Duration, SystemTime};

use serde_json::{json, Value};

use super::*;

const ORIGIN: &str = "https://studio.example.ts.net:47380/";
const MAC: &str = "../studio/主";

fn hash(id: &str) -> String {
    Sha256::digest(id).iter().map(|byte| format!("{byte:02x}")).collect()
}

fn reply(text: &str) -> Value {
    json!({"text": text, "pictures": [{"name": "clip.jpg", "data": "anBn"}], "sent": null})
}

/// Each launch gets fresh memory, the same Keychain item and the same files.
struct Phone {
    dir: PathBuf,
    keychain: keyring::Entry,
    paired: Paired,
    drafts: Drafts,
}

impl Phone {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("m3d-replies-{name}-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        Self {
            drafts: Drafts::new(dir.clone()),
            dir,
            keychain: keyring::Entry::new_with_credential(Box::new(keyring::mock::MockCredential::default())),
            paired: Paired::default(),
        }
    }

    fn launch(&mut self) {
        self.paired = Paired::default();
        restore(&self.paired, &self.drafts, &self.keychain).unwrap();
    }

    fn key(&self) -> Value {
        serde_json::from_str(&self.keychain.get_password().unwrap()).unwrap()
    }

    fn install(&mut self) {
        let old = json!({"name": "Studio", "origin": ORIGIN, "token": "first"});
        self.keychain.set_password(&old.to_string()).unwrap();
        self.launch();
    }

    fn old_folder(&self) -> PathBuf {
        self.dir.join(PairingId::of("first").as_str())
    }

    fn mac_folder(&self) -> PathBuf {
        self.dir.join(hash(MAC))
    }

    fn pair(&self, generation: u64, origin: &str, mac: &str, grant: &str) -> Result<Computer, Error> {
        let grant = serde_json::from_value(json!({"token": grant, "computer": {"id": mac, "name": "Studio", "version": "1"}})).unwrap();
        accept(&self.paired, &self.drafts, &self.keychain, generation, Url::parse(origin).unwrap(), grant)
    }

    fn save(&self, chat: &str, message: Value) {
        self.paired.with_folder(|folder| self.drafts.save(folder, chat, serde_json::from_value(message).unwrap())).unwrap();
    }

    fn load(&self, chat: &str) -> Value {
        serde_json::to_value(self.paired.with_folder(|folder| self.drafts.load(folder, chat)).unwrap()).unwrap()
    }
}

impl Drop for Phone {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.dir).unwrap();
    }
}

#[test]
fn the_same_mac_keeps_every_chat_even_at_a_new_address() {
    let mut phone = Phone::new("same");
    phone.pair(0, ORIGIN, MAC, "first").unwrap();
    phone.save("clip", reply("Wider"));
    phone.save("hook", reply("Shorter"));
    phone.pair(1, "https://moved.example.ts.net/", MAC, "second").unwrap();
    assert_eq!(phone.load("clip"), reply("Wider"));
    phone.launch();
    assert_eq!(phone.load("hook"), reply("Shorter"));
}

#[test]
fn the_mac_id_never_names_a_path_and_the_installed_app_can_read_the_pairing() {
    #[derive(Deserialize)]
    struct Installed {
        origin: Url,
        name: String,
        token: String,
    }

    let phone = Phone::new("path");
    phone.pair(0, ORIGIN, MAC, "first").unwrap();
    phone.save("clip", reply("Wider"));
    let old: Installed = serde_json::from_str(&phone.keychain.get_password().unwrap()).unwrap();
    assert_eq!((old.origin.as_str(), old.name.as_str()), (ORIGIN, "Studio"));
    assert!(old.token == "first");
    assert!(phone.mac_folder().join(format!("{}.json", hash("clip"))).is_file());
    assert_eq!(phone.key()["computer"], MAC);
}

#[test]
fn only_the_same_origin_inherits_a_pairing_that_never_learned_its_mac() {
    for origin in ["https://other.example.ts.net:47380/", "https://studio.example.ts.net/", "http://studio.example.ts.net:47380/", ORIGIN] {
        let mut phone = Phone::new("origins");
        phone.install();
        phone.save("clip", reply("Thicker"));
        phone.pair(0, origin, MAC, "second").unwrap();
        phone.launch();
        assert_eq!(phone.load("clip"), if origin == ORIGIN { reply("Thicker") } else { Value::Null });
        assert!(!phone.old_folder().exists());
    }
}

#[test]
fn another_mac_at_the_same_address_sees_nothing_and_a_late_pair_changes_nothing() {
    let mut phone = Phone::new("switch");
    phone.pair(0, ORIGIN, MAC, "first").unwrap();
    phone.save("clip", reply("Thicker"));
    phone.pair(1, ORIGIN, "another", "second").unwrap();
    assert_eq!(phone.load("clip"), Value::Null);
    assert!(!phone.mac_folder().exists());
    phone.save("clip", reply("Blue"));
    assert!(matches!(phone.pair(1, ORIGIN, MAC, "late"), Err(Error::Superseded)));
    phone.launch();
    assert_eq!(phone.load("clip"), reply("Blue"));
    assert_eq!(phone.key()["computer"], "another");
}

#[test]
fn only_the_sending_pairing_can_settle_a_revision() {
    let mut phone = Phone::new("unconfirmed");
    phone.pair(0, ORIGIN, MAC, "first").unwrap();
    let mut sent = reply("Wider");
    sent["sent"] = json!({"rev": 41});
    phone.save("clip", sent);
    phone.launch();
    assert_eq!(phone.load("clip")["sent"]["rev"], 41);
    phone.pair(0, ORIGIN, MAC, "second").unwrap();
    let mut kept = reply("Wider");
    kept["mayHaveArrived"] = json!(true);
    assert_eq!(phone.load("clip"), kept);
    phone.save("clip", phone.load("clip"));
    phone.launch();
    assert_eq!(phone.load("clip"), kept);
}

#[test]
fn a_phone_that_learns_its_mac_can_still_settle_what_it_sent_before_the_update() {
    let mut phone = Phone::new("learned-sender");
    phone.install();
    let mut sent = reply("Wider");
    sent["sent"] = json!({"rev": 41});
    fs::create_dir_all(phone.old_folder()).unwrap();
    fs::write(phone.old_folder().join(format!("{}.json", hash("clip"))), sent.to_string()).unwrap();
    phone.paired.learn(0, MAC.into(), &phone.keychain, &phone.drafts).unwrap();
    assert_eq!(phone.load("clip"), sent);
    phone.launch();
    assert_eq!(phone.load("clip"), sent);
    phone.pair(0, ORIGIN, MAC, "second").unwrap();
    let mut kept = reply("Wider");
    kept["mayHaveArrived"] = json!(true);
    assert_eq!(phone.load("clip"), kept);
    phone.launch();
    assert_eq!(phone.load("clip"), kept);
}

#[test]
fn a_damaged_pairing_that_still_names_its_mac_keeps_that_mac_s_drafts() {
    // The app can stop after it saved the Mac's id and before it moved the old folder.
    let cases = [(json!(MAC), true), (json!("another"), false), (json!(""), false), (json!(null), false)];
    for ((computer, kept), moved) in cases.iter().cloned().flat_map(|case| [(case.clone(), true), (case, false)]) {
        let mut phone = Phone::new("damaged");
        phone.pair(0, ORIGIN, MAC, "first").unwrap();
        phone.save("clip", reply("Wider"));
        if !moved {
            fs::rename(phone.mac_folder(), phone.old_folder()).unwrap();
        }
        let mut key = phone.key();
        key["origin"] = json!("not an address");
        key["computer"] = computer;
        phone.keychain.set_password(&key.to_string()).unwrap();
        phone.paired = Paired::default();
        assert!(matches!(restore(&phone.paired, &phone.drafts, &phone.keychain), Err(Error::Damaged(_))));
        phone.pair(0, ORIGIN, MAC, "second").unwrap();
        assert_eq!(phone.load("clip"), if kept { reply("Wider") } else { Value::Null }, "moved: {moved}");
        assert!(!phone.old_folder().exists());
    }
}

#[test]
fn a_launch_finishes_each_interrupted_move_before_it_sweeps() {
    for step in 0..=3 {
        let mut phone = Phone::new("move");
        phone.install();
        let old = phone.old_folder();
        let mac = phone.mac_folder();
        fs::create_dir_all(&old).unwrap();
        let mut sent = reply("Wider");
        sent["sent"] = json!({"rev": 41});
        let file = |chat: &str| format!("{}.json", hash(chat));
        fs::write(old.join(file("clip")), sent.to_string()).unwrap();
        fs::write(old.join(file("hook")), reply("Shorter").to_string()).unwrap();
        if step >= 1 {
            let mut key = phone.key();
            key["computer"] = json!(MAC);
            key["learned"] = json!(true);
            phone.keychain.set_password(&key.to_string()).unwrap();
        }
        if step >= 2 {
            fs::rename(&old, &mac).unwrap();
        }
        if step >= 3 {
            phone.launch();
            phone.pair(0, ORIGIN, MAC, "second").unwrap();
        }
        phone.launch();
        phone.launch();
        assert_eq!(phone.load("hook"), reply("Shorter"));
        let mut kept = reply("Wider");
        kept["mayHaveArrived"] = json!(true);
        assert_eq!(phone.load("clip"), if step < 3 { sent } else { kept });
        assert_eq!(old.exists(), step == 0);
    }
}

#[test]
fn a_partial_merge_keeps_each_newer_file_and_both_unique_chats() {
    let mut phone = Phone::new("merge");
    phone.install();
    let mut key = phone.key();
    key["computer"] = json!(MAC);
    phone.keychain.set_password(&key.to_string()).unwrap();
    let write = |folder: PathBuf, chat: &str, age: u64| {
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join(format!("{}.json", hash(chat)));
        fs::write(&path, reply(if age == 0 { "New" } else { "Old" }).to_string()).unwrap();
        fs::File::open(path).unwrap().set_modified(SystemTime::now() - Duration::from_secs(age)).unwrap();
    };
    write(phone.old_folder(), "hook", 0);
    write(phone.mac_folder(), "clip", 0);
    write(phone.old_folder(), "red", 30);
    write(phone.mac_folder(), "red", 0);
    write(phone.old_folder(), "blue", 0);
    write(phone.mac_folder(), "blue", 30);
    phone.launch();
    phone.launch();
    for chat in ["hook", "clip", "red", "blue"] {
        assert_eq!(phone.load(chat), reply("New"), "{chat}");
    }
    assert!(!phone.old_folder().exists());
}

#[test]
fn forget_removes_both_folders_even_if_stopped_after_the_keychain_delete() {
    for interrupted in [true, false] {
        let mut phone = Phone::new("forget");
        phone.pair(0, ORIGIN, MAC, "first").unwrap();
        phone.save("clip", reply("Wider"));
        for dir in [phone.old_folder(), phone.mac_folder()] {
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("leftover.json"), b"{}").unwrap();
        }
        if interrupted {
            phone.keychain.delete_credential().unwrap();
            phone.launch();
        } else {
            forget_computer(&phone.paired, &phone.drafts, &Watcher::default(), &phone.keychain).unwrap();
        }
        assert!(phone.paired.current().is_none());
        assert_eq!(fs::read_dir(&phone.dir).unwrap().count(), 0);
        phone.launch();
        phone.pair(0, ORIGIN, MAC, "second").unwrap();
        assert_eq!(phone.load("clip"), Value::Null);
    }
}

#[test]
fn a_connection_can_learn_the_mac_after_a_failed_lookup_without_changing_the_pairing() {
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://{}/", server.local_addr().unwrap());
    let answer = std::thread::spawn(move || {
        for status in ["503 Unavailable", "200 OK"] {
            let (mut stream, _) = server.accept().unwrap();
            let asked: Vec<String> = BufReader::new(&stream).lines().map(Result::unwrap).take_while(|line| !line.is_empty()).collect();
            assert!(asked[0].starts_with("GET /api/v1/computer "));
            assert!(asked.iter().any(|line| line.to_ascii_lowercase().starts_with("authorization: bearer ")));
            let body = json!({"id": MAC, "name": "Studio", "version": "1", "device": {"id": "phone"}});
            // In one write: the phone hangs up at the headers of a refusal, and a body written after them would find nobody.
            let answer = format!("HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.to_string().len());
            stream.write_all(answer.as_bytes()).unwrap();
        }
    });
    let mut phone = Phone::new("learn");
    phone.install();
    let mut key = phone.key();
    key["origin"] = json!(origin);
    phone.keychain.set_password(&key.to_string()).unwrap();
    phone.launch();
    phone.save("clip", reply("Wider"));
    let current = phone.paired.current().unwrap();
    let lookup = || tauri::async_runtime::block_on(crate::events::computer_id(&current));
    assert!(lookup().is_none());
    assert_eq!(phone.load("clip"), reply("Wider"));
    let id = lookup().unwrap();
    answer.join().unwrap();
    phone.paired.learn(0, id, &phone.keychain, &phone.drafts).unwrap();
    assert_eq!(phone.key()["computer"], MAC);
    assert!(!phone.old_folder().exists());
    phone.launch();
    assert_eq!(phone.paired.current().unwrap().id(), current.id());
    assert_eq!(phone.load("clip"), reply("Wider"));
}

#[test]
fn a_failed_move_leaves_both_names_in_the_keychain_for_the_next_launch() {
    for learn in [true, false] {
        let mut phone = Phone::new("retry");
        phone.install();
        phone.save("hook", reply("Shorter"));
        fs::write(phone.mac_folder(), b"not a folder").unwrap();
        let result = if learn {
            phone.paired.learn(0, MAC.into(), &phone.keychain, &phone.drafts)
        } else {
            phone.pair(0, ORIGIN, MAC, "second").map(|_| ())
        };
        assert!(matches!(result, Err(Error::Drafts(_))));
        assert!(phone.key()["token"] == "first");
        assert_eq!(phone.key()["computer"], MAC);
        assert!(phone.old_folder().exists());
        fs::remove_file(phone.mac_folder()).unwrap();
        phone.launch();
        assert_eq!(phone.load("hook"), reply("Shorter"));
        assert!(!phone.old_folder().exists());
    }
}

#[test]
fn a_failed_keychain_write_and_a_late_lookup_leave_the_files_alone() {
    let mut phone = Phone::new("late");
    phone.install();
    phone.save("clip", reply("Thicker"));
    let item: &keyring::mock::MockCredential = phone.keychain.get_credential().downcast_ref().unwrap();
    item.set_error(keyring::Error::NoEntry);
    assert!(phone.paired.learn(0, MAC.into(), &phone.keychain, &phone.drafts).is_err());
    assert!(phone.old_folder().exists());
    assert!(!phone.mac_folder().exists());
    phone.launch();
    assert_eq!(phone.load("clip"), reply("Thicker"));
    phone.pair(0, ORIGIN, MAC, "second").unwrap();
    assert!(matches!(phone.paired.learn(0, "late".into(), &phone.keychain, &phone.drafts), Err(Error::Superseded)));
    phone.launch();
    assert_eq!(phone.key()["computer"], MAC);
    assert_eq!(phone.load("clip"), reply("Thicker"));
}

#[test]
fn a_scan_after_a_temporary_keychain_read_error_keeps_the_saved_pairing_s_drafts() {
    let mut phone = Phone::new("read-error");
    phone.install();
    phone.save("clip", reply("Wider"));
    phone.paired = Paired::default();
    let item: &keyring::mock::MockCredential = phone.keychain.get_credential().downcast_ref().unwrap();
    item.set_error(keyring::Error::Invalid("test".into(), "read failed".into()));
    assert!(restore(&phone.paired, &phone.drafts, &phone.keychain).is_err());
    phone.pair(0, ORIGIN, MAC, "second").unwrap();
    assert_eq!(phone.load("clip"), reply("Wider"));
}

#[test]
fn a_switch_interrupted_after_the_new_grant_cannot_expose_the_previous_reply() {
    let mut phone = Phone::new("switch-crash");
    phone.pair(0, ORIGIN, MAC, "first").unwrap();
    phone.save("clip", reply("Wider"));
    let next = json!({"name": "Studio", "origin": ORIGIN, "token": "second", "computer": "another"});
    phone.keychain.set_password(&next.to_string()).unwrap();
    phone.launch();
    assert_eq!(phone.load("clip"), Value::Null);
    assert_eq!(fs::read_dir(&phone.dir).unwrap().count(), 0);
    phone.pair(0, ORIGIN, MAC, "third").unwrap();
    assert_eq!(phone.load("clip"), Value::Null);
}

#[test]
fn a_folder_left_by_a_failed_forget_cleanup_never_comes_back() {
    let phone = Phone::new("leftover");
    fs::create_dir_all(phone.mac_folder()).unwrap();
    fs::write(phone.mac_folder().join(format!("{}.json", hash("clip"))), reply("Wider").to_string()).unwrap();
    phone.pair(0, ORIGIN, MAC, "second").unwrap();
    assert_eq!(phone.load("clip"), Value::Null);
}

#[test]
fn a_blank_or_huge_mac_id_is_refused_so_two_macs_never_share_replies() {
    for id in ["", "  ", &"a".repeat(257)] {
        let grant = serde_json::from_value::<Grant>(json!({"token": "second", "computer": {"id": id, "name": "Studio"}}));
        assert!(grant.is_err(), "{} characters", id.len());
    }
    let grant = serde_json::from_value::<Grant>(json!({"token": "second", "computer": {"id": MAC, "name": "Studio"}}));
    assert_eq!(grant.unwrap().computer.id, MAC);
}
