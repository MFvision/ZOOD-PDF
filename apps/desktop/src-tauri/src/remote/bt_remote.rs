/// Opens a phone's connection up to its hello, with `code` (a new phone), and gives back the socket.
async fn bt_hello(url: &str, name: &str, was: Option<&str>) -> (Socket, SealKey, String) {
    use futures_util::SinkExt;
    use tokio_tungstenite::tungstenite::Message;
    let (address, code) = url.split_once("/#k=").unwrap();
    let code: SealKey = base64::Engine::decode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, code).unwrap().try_into().unwrap();
    let host = address.trim_start_matches("http://");
    let stream = tokio::net::TcpStream::connect(host).await.unwrap();
    let (mut socket, _) = tokio_tungstenite::client_async(format!("ws://{host}/"), stream).await.unwrap();
    let Message::Text(challenge) = next(&mut socket).await else { panic!("no challenge") };
    let challenge: Value = serde_json::from_str(challenge.as_str()).unwrap();
    let challenge = challenge["c"].as_str().unwrap().to_string();
    let inside = serde_json::json!({ "c": challenge, "name": name, "id": "this-scan", "was": was }).to_string();
    let hello = serde_json::json!({ "t": "hello", "device": null, "box": seal::to_base64(&seal::seal(&code, inside.as_bytes())) });
    socket.send(Message::Text(hello.to_string().into())).await.unwrap();
    (socket, code, challenge)
}

/// H1: exactly what the phone page sends for the letter "a" (link.ts puts the message's number in `s`, over the letters).
#[test]
fn bt_a_letter_typed_on_the_phone_is_text_for_the_pc() {
    let key: SealKey = [5; 32];
    // PR 157: the letters travel in `text`, numbered by the page's own run (`from`, `n`).
    let wire = serde_json::json!({ "t": "pc", "k": "text", "text": "a", "from": "run", "n": 1, "s": 1, "d": "p" });
    let mut last = 0;
    let message = server::opened_in(&key, &mut last, &seal::seal(&key, wire.to_string().as_bytes())).expect("read");
    assert_eq!(input::parse(&message), Some(input::Act::Text("a".into())), "the PC was left with {message}");
}

/// A letter whose emoji was cut in half ends the phone's connection.
#[test]
fn bt_half_an_emoji_does_not_drop_the_connection() {
    use futures_util::SinkExt;
    let (_shared, url, told, _stop) = serve(false);
    tauri::async_runtime::block_on(async {
        let (mut socket, session, _first) = pair(&url).await;
        let raw = r#"{"t":"pc","k":"text","text":"\ude01","s":1,"d":"p"}"#;
        socket.send(tokio_tungstenite::tungstenite::Message::Binary(seal::seal(&session, raw.as_bytes()).into())).await.unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        // Still connected? A plain message after it must arrive.
        let _ = socket.send(tokio_tungstenite::tungstenite::Message::Binary(seal::seal(&session, br#"{"t":"next","s":2,"d":"p"}"#).into())).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
    });
    let kinds: Vec<String> = told.try_iter().map(|e| e["message"]["t"].as_str().unwrap_or("").to_string()).collect();
    assert!(kinds.contains(&"next".to_string()), "the connection was closed by half an emoji: {kinds:?}");
}

/// A phone that goes away while the person is being asked must not be remembered when they press Allow.
#[test]
fn bt_a_phone_that_left_before_allow_is_not_remembered() {
    let (shared, url, _told, _stop) = serve(false);
    tauri::async_runtime::block_on(async {
        let (mut socket, _, _) = bt_hello(&url, "Slow", None).await; // the test host allows "Slow" after 1.5 s
        let _ = next(&mut socket).await;
        drop(socket); // locked, or its Wi-Fi went
        tokio::time::sleep(Duration::from_millis(2500)).await;
    });
    let names: Vec<String> = shared.phones.lock().unwrap().list().iter().map(|p| p.name.clone()).collect();
    assert!(names.is_empty(), "remembered though it never got its key: {names:?}");
}

/// The same phone, back a moment later with the same code while the question is still on screen, is not told the code was used.
#[test]
fn bt_a_phone_back_while_the_question_is_open_is_not_refused() {
    let (_shared, url, _told, _stop) = serve(false);
    let said = tauri::async_runtime::block_on(async {
        let (mut socket, _, _) = bt_hello(&url, "Slow", None).await;
        let _ = next(&mut socket).await;
        drop(socket);
        tokio::time::sleep(Duration::from_millis(400)).await;
        let (mut again, _, _) = bt_hello(&url, "Slow", None).await;
        next(&mut again).await.to_string()
    });
    assert!(!said.contains("refused"), "{said}");
}

/// One phone paired again and again must not push the other phones (and the paired computer) out of the list of eight.
#[test]
fn bt_pairing_one_phone_again_does_not_forget_the_others() {
    let (shared, url, _told, _stop) = serve(false);
    {
        let mut phones = shared.phones.lock().unwrap();
        phones.add_pc("desk".into(), "Desk PC", &[1; 32]).unwrap();
        phones.add("wife".into(), "Second phone", &[2; 32]).unwrap();
    }
    std::thread::sleep(Duration::from_millis(1100));
    let mut url = url;
    tauri::async_runtime::block_on(async {
        let mut was: Option<String> = None;
        for _ in 0..8 {
            // As the page does (link.ts): a new scan says who it was the last time.
            let (mut socket, code, challenge) = bt_hello(&url, "iPhone", was.as_deref()).await;
            let session = seal::session_key(&code, &challenge);
            let device = loop {
                if let tokio_tungstenite::tungstenite::Message::Binary(s) = next(&mut socket).await {
                    let m: Value = serde_json::from_slice(&seal::open(&session, &s).unwrap()).unwrap();
                    break m["device"].as_str().unwrap().to_string();
                }
            };
            was = Some(device);
            drop(socket);
            tokio::time::sleep(Duration::from_millis(50)).await;
            shared.new_code();
            url = shared.status().url.unwrap();
        }
    });
    let names: Vec<String> = shared.phones.lock().unwrap().list().iter().map(|p| p.name.clone()).collect();
    assert!(names.contains(&"Desk PC".to_string()) && names.contains(&"Second phone".to_string()), "{names:?}");
    assert_eq!(names.len(), 3, "{names:?}");
}

/// A damaged phone list is set aside, not written over by the next pairing.
#[test]
fn bt_a_damaged_phone_list_is_kept_aside() {
    let dir = std::env::temp_dir().join(format!("zood-bt-{}", seal::random_id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("remote-phones.json");
    let good = r#"[{"id":"a","name":"iPhone","key":"AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=","seen":1}, {"id":"b","name":"iPad","key""#;
    std::fs::write(&file, good).unwrap();
    let mut phones = Phones::load(&file);
    phones.add("c".into(), "New", &[3; 32]).unwrap();
    let kept = std::fs::read_dir(&dir).unwrap().filter_map(|e| std::fs::read_to_string(e.unwrap().path()).ok()).any(|t| t.contains("iPad"));
    let _ = std::fs::remove_dir_all(&dir);
    assert!(kept, "the old list is gone for good");
}

/// Two phones: a file for "the phone" reaches both, and one leaving in the middle does not stop the other.
#[test]
fn bt_two_phones_get_the_file_even_when_one_leaves() {
    let (shared, url, _told, _stop) = serve(false);
    let got = tauri::async_runtime::block_on(async {
        let (mut a, ka, _) = pair(&url).await;
        shared.new_code();
        let url2 = shared.status().url.unwrap();
        let (b, _kb, _) = pair(&url2).await;
        assert!(give_to_all(&shared, stream::Source::Bytes(Arc::new(vec![1u8; stream::PART * 6])), "x.bin", "a/b"));
        drop(b);
        let mut seq = 0;
        let mut parts = 0;
        loop {
            if let tokio_tungstenite::tungstenite::Message::Binary(s) = next(&mut a).await {
                let m: Value = serde_json::from_slice(&seal::open(&ka, &s).unwrap()).unwrap();
                match m["t"].as_str().unwrap() {
                    "givePart" => { parts += 1; seq += 1; say(&mut a, &ka, seq, serde_json::json!({"t":"giveGot","id":m["id"],"n":m["n"]})).await; }
                    "giveEnd" => break parts,
                    _ => {}
                }
            }
        }
    });
    assert_eq!(got, 6);
}

/// 300 small messages in one second (a fast finger, a paste): the ones over the limit vanish. A key among them is lost.
#[test]
fn bt_a_burst_does_not_lose_the_last_message() {
    let (_shared, url, told, _stop) = serve(false);
    tauri::async_runtime::block_on(async {
        let (mut socket, session, _first) = pair(&url).await;
        for n in 1..=300u64 { say(&mut socket, &session, n, serde_json::json!({ "t": "laser", "at": [0.5, 0.5] })).await; }
        say(&mut socket, &session, 301, serde_json::json!({ "t": "laser", "at": null })).await;
        tokio::time::sleep(Duration::from_millis(1800)).await;
    });
    let last = told.try_iter().filter(|e| e["message"]["t"] == "laser").last().unwrap();
    assert!(last["message"]["at"].is_null(), "the laser's end was dropped: the dot stays on the slide");
}

/// Serves on for the browser half (bt-real.mjs): prints the address, then runs until a file says stop.
#[test]
#[ignore]
fn bt_serve_for_the_browser() {
    let (shared, url, told, _stop) = serve(true);
    println!("URL {url}");
    let out = std::env::var("BT_OUT").unwrap();
    std::fs::write(format!("{out}/url"), &url).unwrap();
    let _keep = shared.clone();
    let end = Instant::now() + Duration::from_secs(90);
    let mut heard = Vec::new();
    while Instant::now() < end && !std::path::Path::new(&format!("{out}/stop")).exists() {
        while let Ok(m) = told.try_recv() { heard.push(m); }
        std::thread::sleep(Duration::from_millis(50));
    }
    std::fs::write(format!("{out}/heard.json"), serde_json::to_vec(&heard).unwrap()).unwrap();
}

/// The first letter of a run is one of the messages dropped over the limit (240 a second): it is sent again and must still be typed.
#[test]
fn bt_the_first_letter_dropped_over_the_limit_is_typed_when_sent_again() {
    let (shared, url, _told, _stop) = serve(true);
    tauri::async_runtime::block_on(async {
        let (mut socket, session, _first) = pair(&url).await;
        let letter = |t: &str, n: u64| serde_json::json!({ "t": "pc", "k": "text", "text": t, "from": "run", "n": n });
        for s in 1..=260u64 { say(&mut socket, &session, s, serde_json::json!({ "t": "laser", "at": [0.5, 0.5] })).await; }
        say(&mut socket, &session, 261, letter("a", 1)).await;
        tokio::time::sleep(Duration::from_millis(1100)).await;
        say(&mut socket, &session, 262, letter("b", 2)).await;
        // No answer to 1 for 2 s: the phone sends from the first unanswered again (typing.ts `tick`).
        say(&mut socket, &session, 263, letter("a", 1)).await;
        say(&mut socket, &session, 264, letter("b", 2)).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
    });
    let typed: String = shared.host.typed().iter().filter_map(|l| l["text"].as_str().map(str::to_string)).collect();
    assert_eq!(typed, "ab", "the first letter is answered as typed, and never was");
}
