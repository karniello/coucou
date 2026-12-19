// TrincaPanca (fork do Coucou) — Telegram: pill do seu próprio bot do @BotFather.
// Autor: Ápio Carniello e Silva
// Empresa: Marion
// Projeto original: Coucou, de Louis Raillé (Louis-CFM/coucou) — licença MIT.
// The Mac's "Mochis → Telegram" as this fork's own pill: you paste the token
// of a bot you made with @BotFather (it lives in the Credential Manager, never
// on disk), Coucou long-polls getUpdates — one connection, no port open on this
// machine — and only ever answers one chat: the one that sends /start <code>
// with the six digits the card shows. Every other chat is ignored, as on the
// Mac. Network calls go to api.telegram.org only, and only while the pill is
// switched on (integrations::spawn checks that before every tick).
//
// Nothing about a conversation is written to disk: the pairing (chat, owner,
// read offset) lives in telegram.json next to settings.json, and the messages
// the card shows live in memory for as long as Coucou runs.

use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::AppHandle;

use crate::integrations::{emit, IntegrationEvent, IntegrationUpdate};
use crate::secrets;

const ID: &str = "integration_telegram";

/// How long getUpdates waits for a message. The 30 s ticker sleeps inside this
/// request, so one connection covers a tick and no message sent between two
/// ticks is missed.
const LONG_POLL: u64 = 25;

/// The last messages the card shows — the last thing said, not a conversation.
const KEEP: usize = 5;

/// What the card shows, in memory only.
#[derive(Default)]
struct Live {
    /// The bot's own username, from getMe.
    bot: Option<String>,
    /// Six digits, new at each launch, never stored (as on the Mac).
    code: String,
    /// The one chat allowed to talk to the Mochis.
    chat: Option<i64>,
    owner: Option<String>,
    /// getUpdates' offset: everything below it has already been read.
    offset: i64,
    messages: Vec<Value>,
}

/// The pairing, in telegram.json next to settings.json. Never the token, and
/// never a message, a name or a number beyond the chat's own owner.
#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
struct Stored {
    chat: Option<i64>,
    owner: Option<String>,
    offset: i64,
}

fn path() -> PathBuf {
    crate::platform::config_dir().join("telegram.json")
}

fn load() -> Stored {
    std::fs::read(path())
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Stored>(&bytes).ok())
        .unwrap_or_default()
}

fn save(stored: &Stored) {
    let path = path();
    let Some(dir) = path.parent() else { return };
    let temp = path.with_extension(format!("json.coucou-{}", std::process::id()));
    let written = crate::platform::ensure_private_dir(dir)
        .and_then(|()| serde_json::to_vec_pretty(stored).map_err(std::io::Error::other))
        .and_then(|json| std::fs::write(&temp, json))
        .and_then(|()| std::fs::rename(&temp, &path));
    if let Err(err) = written {
        let _ = std::fs::remove_file(&temp);
        crate::log::line(format!("telegram: could not save telegram.json: {err}"));
    }
}

/// Six digits from the clock: no new crate for a pairing code that lives one
/// launch.
fn fresh_code() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{:06}", nanos % 1_000_000)
}

/// The card's state, seeded from the pairing of the previous launch.
static LIVE: LazyLock<Mutex<Live>> = LazyLock::new(|| {
    let stored = load();
    Mutex::new(Live {
        code: fresh_code(),
        chat: stored.chat,
        owner: stored.owner,
        offset: stored.offset,
        ..Live::default()
    })
});

fn fail(app: &AppHandle, error: String) {
    emit(
        app,
        IntegrationUpdate {
            id: ID,
            data: json!({}),
            error: Some(error),
            event: None,
        },
    );
}

/// One getUpdates round: know the bot, pair a chat, read what the paired chat
/// says and put it on the island. Nothing happens until a token exists.
pub async fn poll(app: AppHandle) {
    let Some(token) = secrets::get("telegram-bot-token") else { return };
    let base = format!("https://api.telegram.org/bot{token}");
    // The long poll holds this request open past the 10 s every other poller
    // uses: it is the tick, not a wait after one.
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(LONG_POLL + 15))
        .build()
        .unwrap_or_default();

    // getMe first: the card shows the bot's own name, and a token Telegram
    // refuses (bot deleted, token revoked) has to say so at once instead of
    // letting every later call fail the same way.
    if LIVE.lock().unwrap().bot.is_none() {
        let got = client.get(format!("{base}/getMe")).send().await;
        let body = match got {
            Ok(response) if response.status().is_success() => response.json().await.unwrap_or(json!({})),
            Ok(response) => {
                let code = response.status().as_u16();
                let error = if code == 401 {
                    crate::i18n::t("Invalid API key (401)")
                } else {
                    crate::i18n::tf("API error {code}", &[("code", &code.to_string())])
                };
                fail(&app, error);
                return;
            }
            Err(err) => {
                fail(&app, crate::i18n::tf("No connection: {error}", &[("error", &err.to_string())]));
                return;
            }
        };
        match body.pointer("/result/username").and_then(Value::as_str) {
            Some(username) => LIVE.lock().unwrap().bot = Some(username.to_string()),
            None => {
                fail(&app, crate::i18n::t("Invalid API key (401)"));
                return;
            }
        }
    }

    let offset = LIVE.lock().unwrap().offset;
    let response = client
        .get(format!("{base}/getUpdates"))
        .query(&[
            ("timeout", LONG_POLL.to_string()),
            ("offset", offset.to_string()),
            // Only messages: the pairing and the conversation are all this
            // card ever looks at.
            ("allowed_updates", "[\"message\"]".to_string()),
        ])
        .send()
        .await;
    let response = match response {
        Ok(response) => response,
        Err(err) => {
            fail(&app, crate::i18n::tf("No connection: {error}", &[("error", &err.to_string())]));
            return;
        }
    };
    let status = response.status().as_u16();
    let body: Value = response.json().await.unwrap_or(json!({}));
    if body.get("ok").and_then(Value::as_bool) != Some(true) {
        let error = if status == 401 {
            crate::i18n::t("Invalid API key (401)")
        } else {
            crate::i18n::tf("API error {code}", &[("code", &status.to_string())])
        };
        fail(&app, error);
        return;
    }

    let updates = body
        .get("updates")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut event: Option<IntegrationEvent> = None;
    let mut highest = offset;
    for update in &updates {
        let id = update.get("update_id").and_then(Value::as_i64).unwrap_or(0);
        highest = highest.max(id + 1);
        let Some(message) = update.get("message") else { continue };
        let Some(text) = message.get("text").and_then(Value::as_str) else { continue };
        let from = message.pointer("/from/first_name").and_then(Value::as_str).unwrap_or("");
        let chat = message.pointer("/chat/id").and_then(Value::as_i64);

        let mut live = LIVE.lock().unwrap();
        if let Some(code) = text.strip_prefix("/start").map(str::trim) {
            // Pairing: only until a chat is paired, only with this launch's
            // code, and whatever else sends /start stays ignored.
            if live.chat.is_none() && !code.is_empty() && code == live.code {
                live.chat = chat;
                live.owner = Some(from.to_string());
                save(&Stored { chat, owner: Some(from.to_string()), offset: highest });
                event = Some(IntegrationEvent {
                    success: true,
                    label: crate::i18n::t("Connected"),
                    detail: Some(from.to_string()),
                });
            }
            continue;
        }
        if chat.is_some() && chat == live.chat {
            // Cut on a char boundary: a card is not a log.
            let shown: String = text.chars().take(80).collect();
            live.messages.push(json!({ "from": from, "text": shown }));
            if live.messages.len() > KEEP {
                live.messages.remove(0);
            }
            event = Some(IntegrationEvent {
                success: true,
                label: from.to_string(),
                detail: Some(shown),
            });
        }
        // Any other chat: ignored, as on the Mac.
    }

    if highest > offset {
        let mut live = LIVE.lock().unwrap();
        live.offset = highest;
        save(&Stored { chat: live.chat, owner: live.owner.clone(), offset: highest });
    }

    let live = LIVE.lock().unwrap();
    emit(
        &app,
        IntegrationUpdate {
            id: ID,
            data: json!({
                "bot": live.bot,
                "paired": live.chat.is_some(),
                "owner": live.owner,
                "code": live.code,
                "messages": live.messages,
            }),
            error: None,
            event,
        },
    );
}

/// What the card shows, as one update's data (the pairing, the bot, the last
/// messages) — also what an error keeps on screen until the next tick.
fn snapshot() -> Value {
    let live = LIVE.lock().unwrap();
    json!({
        "bot": live.bot,
        "paired": live.chat.is_some(),
        "owner": live.owner,
        "code": live.code,
        "messages": live.messages,
    })
}

/// The card's Send button: one message to the paired chat, so the pairing is
/// proven end to end. A failure is put on the card, not only in the log: the
/// next tick in 30 s clears it with fresh data.
#[tauri::command]
pub async fn telegram_send_test(app: AppHandle) -> Result<(), String> {
    let result = send_now().await;
    if let Err(error) = &result {
        emit(
            &app,
            IntegrationUpdate {
                id: ID,
                data: snapshot(),
                error: Some(error.clone()),
                event: None,
            },
        );
    }
    result
}

async fn send_now() -> Result<(), String> {
    let chat = LIVE.lock().unwrap().chat.ok_or_else(|| crate::i18n::t("Not paired"))?;
    let Some(token) = secrets::get("telegram-bot-token") else {
        return Err(crate::i18n::t("Not paired"));
    };
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap_or_default();
    let response = client
        .post(format!("https://api.telegram.org/bot{token}/sendMessage"))
        .json(&json!({ "chat_id": chat, "text": "TrincaPanca ✓" }))
        .send()
        .await;
    match response {
        Ok(response) if response.status().is_success() => Ok(()),
        Ok(response) if response.status().as_u16() == 401 => Err(crate::i18n::t("Invalid API key (401)")),
        Ok(response) => {
            let code = response.status().as_u16();
            Err(crate::i18n::tf("API error {code}", &[("code", &code.to_string())]))
        }
        Err(err) => Err(crate::i18n::tf("No connection: {error}", &[("error", &err.to_string())])),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_pairing_file_holds_the_chat_and_never_a_message() {
        let stored: Stored = serde_json::from_str("{}").unwrap();
        assert_eq!((stored.chat, stored.offset), (None, 0));
        let json = serde_json::to_string(&Stored { chat: Some(42), owner: Some("Apio".into()), offset: 7 }).unwrap();
        assert!(json.contains("\"chat\":42") && json.contains("\"offset\":7"));
        assert!(!json.contains("message"));
    }

    #[test]
    fn the_pairing_code_is_six_digits() {
        let code = fresh_code();
        assert_eq!(code.len(), 6, "{code}");
        assert!(code.chars().all(|c| c.is_ascii_digit()), "{code}");
    }
}
