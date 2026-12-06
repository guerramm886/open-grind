//! Saves what people send (chat photos and videos, shared albums) 24 hours a
//! day, with no page open: albums get locked or expire before anyone opens the
//! app, so the server keeps a copy as soon as they arrive.
//!
//! - Every 2 minutes, and right after a chat event, it reads the inbox and
//!   looks into every chat whose last activity moved since last time.
//! - What the other person sent goes to the same working copy the web version
//!   uses (`received-archive`), to the durable list (`phone-sync/entries.json`)
//!   and to Media › Martins Grindr › persona. Phones bring it with their sync.
//! - Nothing is ever replaced or deleted here. People crossed out (and items
//!   deleted on purpose) in the web version are left alone.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write as _;
use std::time::Duration;

use serde_json::{json, Map, Value};
use tokio::sync::Notify;

use crate::App;

const EVERY: Duration = Duration::from_secs(120);
const FIRST_DELAY: Duration = Duration::from_secs(45);
const STATE: &str = "autosave-state.json";
const MAX_INBOX_PAGES: u32 = 60;
const MAX_MESSAGE_PAGES: u32 = 40;
const PAUSE: Duration = Duration::from_millis(400);

fn wake() -> &'static Notify {
	static WAKE: std::sync::OnceLock<Notify> = std::sync::OnceLock::new();
	WAKE.get_or_init(Notify::new)
}

/// A chat event arrived: look now instead of waiting for the next round.
pub fn nudge() {
	wake().notify_one();
}

pub async fn run(app: App) {
	tokio::time::sleep(FIRST_DELAY).await;
	loop {
		if let Err(error) = pass(&app).await {
			tracing::warn!("[autosave] {error}");
		}
		tokio::select! {
			() = tokio::time::sleep(EVERY) => {}
			() = wake().notified() => {
				// Let the message settle (an album arrives in more than one event).
				tokio::time::sleep(Duration::from_secs(5)).await;
			}
		}
	}
}

pub fn our_profile_id(app: &App) -> Option<u64> {
	app.client
		.session_receiver()
		.borrow()
		.as_ref()?
		.credentials
		.profile_id
		.as_ref()?
		.parse()
		.ok()
}

async fn get_json(app: &App, method: grindr::Method, path: &str) -> Result<Value, String> {
	let raw = app
		.client
		.request(method, path)
		.send()
		.await
		.map_err(|e| e.to_string())?;
	if !(200..300).contains(&raw.status) {
		return Err(format!("{path}: {}", raw.status));
	}
	serde_json::from_slice(&raw.body).map_err(|e| format!("{path}: {e}"))
}

// ------------------------------------------------------------------ state

/// Per chat, the last activity already looked at.
fn read_state(app: &App) -> HashMap<String, u64> {
	fs::read_to_string(app.data_dir.join(STATE))
		.ok()
		.and_then(|text| serde_json::from_str(&text).ok())
		.unwrap_or_default()
}

fn write_state(app: &App, state: &HashMap<String, u64>) {
	let path = app.data_dir.join(STATE);
	let partial = app.data_dir.join(format!("{STATE}.partial"));
	let result = serde_json::to_string(state)
		.map_err(|e| e.to_string())
		.and_then(|text| fs::write(&partial, text).map_err(|e| e.to_string()))
		.and_then(|()| fs::rename(&partial, &path).map_err(|e| e.to_string()));
	if let Err(error) = result {
		tracing::warn!("[autosave] state not saved: {error}");
	}
}

/// What the web version keeps as a JSON value under `key`, if any.
fn web_value(app: &App, key: &str) -> Option<Value> {
	serde_json::from_str(&app.store.read_app_data(key)?).ok()
}

fn crossed(app: &App) -> HashSet<u64> {
	match web_value(app, "crossed-profiles-v1") {
		Some(Value::Object(map)) => map
			.iter()
			// `true` (older saves) or the time it was crossed (since 2.56).
			.filter(|(_, v)| v.as_bool() == Some(true) || v.is_number())
			.filter_map(|(k, _)| k.parse().ok())
			.collect(),
		_ => HashSet::new(),
	}
}

fn deleted_on_purpose(app: &App) -> HashSet<String> {
	match web_value(app, "received-deleted-here-v1") {
		Some(Value::Array(list)) => list
			.into_iter()
			.filter_map(|v| v.as_str().map(str::to_owned))
			.collect(),
		_ => HashSet::new(),
	}
}

// ------------------------------------------------------------------ inbox

struct Chat {
	conversation_id: String,
	profile_id: u64,
	name: String,
	activity: u64,
}

async fn changed_chats(app: &App, state: &HashMap<String, u64>) -> Result<Vec<Chat>, String> {
	let mut chats = Vec::new();
	for page in 1..=MAX_INBOX_PAGES {
		let inbox = get_json(app, grindr::Method::POST, &format!("/v4/inbox?page={page}")).await?;
		let entries = inbox.get("entries").and_then(Value::as_array).cloned().unwrap_or_default();
		let mut any_changed = false;
		for entry in entries {
			let Some(data) = entry.get("data") else { continue };
			let Some(conversation_id) = data.get("conversationId").and_then(Value::as_str) else {
				continue;
			};
			let Some(profile_id) = data
				.get("participants")
				.and_then(Value::as_array)
				.and_then(|list| list.first())
				.and_then(|p| p.get("profileId"))
				.and_then(Value::as_u64)
			else {
				continue;
			};
			let activity = data.get("lastActivityTimestamp").and_then(Value::as_u64).unwrap_or(0);
			if state.get(conversation_id).is_some_and(|&seen| seen >= activity) {
				continue;
			}
			any_changed = true;
			chats.push(Chat {
				conversation_id: conversation_id.to_owned(),
				profile_id,
				name: data.get("name").and_then(Value::as_str).unwrap_or("").to_owned(),
				activity,
			});
		}
		let next = inbox.get("nextPage").is_some_and(|v| !v.is_null());
		// The inbox comes newest first: once a whole page is already seen
		// (after the first complete round), older pages are too.
		if !next || (!any_changed && !state.is_empty()) {
			break;
		}
		tokio::time::sleep(PAUSE).await;
	}
	Ok(chats)
}

// ------------------------------------------------------------------ one chat

struct Item {
	id: String,
	url: String,
	kind: &'static str,
	content_type: String,
	album_id: Option<u64>,
	album_name: Option<String>,
	sent_at: u64,
}

fn file_name_for(id: &str) -> String {
	id.chars()
		.map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '_' })
		.collect()
}

async fn album_items(app: &App, album_id: u64, sent_at: u64) -> Vec<Item> {
	let Ok(album) = get_json(app, grindr::Method::GET, &format!("/v2/albums/{album_id}")).await else {
		return Vec::new();
	};
	let name = album.get("albumName").and_then(Value::as_str).map(str::to_owned);
	let content = album.get("content").and_then(Value::as_array).cloned().unwrap_or_default();
	content
		.into_iter()
		.filter(|c| c.get("processing").and_then(Value::as_bool) != Some(true))
		.filter_map(|c| {
			let content_id = c.get("contentId")?.as_u64()?;
			let content_type = c.get("contentType").and_then(Value::as_str).unwrap_or("").to_owned();
			let is_video = content_type.starts_with("video/");
			let url = c.get("url").and_then(Value::as_str).filter(|u| !u.is_empty());
			let still = c
				.get("coverUrl")
				.and_then(Value::as_str)
				.or_else(|| c.get("thumbUrl").and_then(Value::as_str));
			// A video without its own URL can't be kept; a photo falls back to
			// its full-size still.
			let url = match (url, is_video) {
				(Some(url), _) => url,
				(None, false) => still?,
				(None, true) => return None,
			};
			Some(Item {
				id: format!("album:{album_id}:{content_id}"),
				url: url.to_owned(),
				kind: if is_video { "video" } else { "image" },
				content_type,
				album_id: Some(album_id),
				album_name: name.clone(),
				sent_at,
			})
		})
		.collect()
}

/// Everything the other person sent in this chat that can still be fetched.
async fn chat_items(app: &App, chat: &Chat, us: u64, since: u64) -> Result<Vec<Item>, String> {
	let mut items = Vec::new();
	let mut albums: HashSet<u64> = HashSet::new();
	let mut page_key: Option<String> = None;
	for _ in 0..MAX_MESSAGE_PAGES {
		let mut path = format!("/v5/chat/conversation/{}/message?profile=true", chat.conversation_id);
		if let Some(key) = &page_key {
			path.push_str(&format!("&pageKey={key}"));
		}
		let page = get_json(app, grindr::Method::GET, &path).await?;
		let messages = page.get("messages").and_then(Value::as_array).cloned().unwrap_or_default();
		let mut oldest = u64::MAX;
		for message in &messages {
			let at = message.get("timestamp").and_then(Value::as_u64).unwrap_or(0);
			oldest = oldest.min(at);
			if message.get("senderId").and_then(Value::as_u64) == Some(us)
				|| message.get("unsent").and_then(Value::as_bool) == Some(true)
			{
				continue;
			}
			let kind = message.get("type").and_then(Value::as_str).unwrap_or("");
			let Some(body) = message.get("body") else { continue };
			let url = body.get("url").and_then(Value::as_str).filter(|u| !u.is_empty());
			match kind {
				"Image" | "ExpiringImage" => {
					let (Some(url), Some(media_id)) = (url, body.get("mediaId")) else { continue };
					items.push(Item {
						id: format!("img:{}", id_text(media_id)),
						url: url.to_owned(),
						kind: "image",
						content_type: "image/jpeg".to_owned(),
						album_id: None,
						album_name: None,
						sent_at: at,
					});
				}
				"Video" | "PrivateVideo" => {
					let Some(url) = url else { continue };
					let media_id = body
						.get("mediaId")
						.map(id_text)
						.or_else(|| message.get("messageId").map(id_text))
						.unwrap_or_default();
					items.push(Item {
						id: format!("vid:{media_id}"),
						url: url.to_owned(),
						kind: "video",
						content_type: body
							.get("contentType")
							.and_then(Value::as_str)
							.unwrap_or("video/mp4")
							.to_owned(),
						album_id: None,
						album_name: None,
						sent_at: at,
					});
				}
				"Album" | "ExpiringAlbum" | "ExpiringAlbumV2" => {
					let Some(album_id) = body.get("albumId").and_then(Value::as_u64) else { continue };
					if body.get("isViewable").and_then(Value::as_bool) != Some(true)
						|| !albums.insert(album_id)
					{
						continue;
					}
					items.extend(album_items(app, album_id, at).await);
				}
				_ => {}
			}
		}
		// Older pages only while they may hold something new.
		let next = messages
			.last()
			.and_then(|m| m.get("messageId"))
			.and_then(Value::as_str)
			.map(str::to_owned);
		if next.is_none() || next == page_key || oldest <= since {
			break;
		}
		page_key = next;
		tokio::time::sleep(PAUSE).await;
	}

	// Albums they share with us whose message is far back or out of date.
	let path = format!("/v2/albums/shares/{}", chat.profile_id);
	if let Ok(shared) = get_json(app, grindr::Method::GET, &path).await {
		for album in shared.get("albums").and_then(Value::as_array).cloned().unwrap_or_default() {
			let Some(album_id) = album.get("albumId").and_then(Value::as_u64) else { continue };
			if album.get("albumViewable").and_then(Value::as_bool) == Some(true) && albums.insert(album_id) {
				items.extend(album_items(app, album_id, 0).await);
			}
		}
	}
	Ok(items)
}

fn id_text(value: &Value) -> String {
	match value {
		Value::String(text) => text.clone(),
		other => other.to_string(),
	}
}

fn last_chars(text: &str, count: usize) -> String {
	let chars: Vec<char> = text.chars().collect();
	chars[chars.len().saturating_sub(count)..].iter().collect()
}

fn gallery_part(text: &str, fallback: &str) -> String {
	let mut out = String::new();
	let mut last_underscore = false;
	for c in text.chars() {
		if c.is_ascii_alphanumeric() || c == '-' {
			out.push(c);
			last_underscore = false;
		} else if !last_underscore {
			out.push('_');
			last_underscore = true;
		}
	}
	let trimmed: String = out.trim_matches('_').chars().take(40).collect();
	if trimmed.is_empty() { fallback.to_owned() } else { trimmed }
}

/// Keep one item: file, list entry and visible copy. Never replaces anything.
async fn keep(app: &App, chat: &Chat, item: &Item) -> Result<bool, String> {
	let file_name = file_name_for(&item.id);
	let target = crate::archive::stored_path(app, &file_name)?;
	if fs::metadata(&target).is_ok_and(|m| m.is_file() && m.len() > 0) {
		return Ok(false);
	}
	let (bytes, sniffed) = crate::media::fetch_bytes(app, &item.url, item.kind == "video").await?;
	if bytes.is_empty() {
		return Err("vacío".to_owned());
	}
	let content_type = if item.content_type.is_empty() { sniffed.to_owned() } else { item.content_type.clone() };
	let now = std::time::SystemTime::now()
		.duration_since(std::time::UNIX_EPOCH)
		.map(|d| d.as_millis() as u64)
		.unwrap_or(0);
	let base = format!(
		"{}_{}/{}_{}",
		gallery_part(&chat.name, "Sin_nombre"),
		chat.profile_id,
		crate::phone::stamp_at(if item.sent_at > 0 { item.sent_at } else { now }),
		gallery_part(&last_chars(&item.id, 10), "x"),
	);
	let app2 = app.clone();
	let target2 = target.clone();
	let ext = crate::archive::ext_for(Some(&content_type), item.kind == "video");
	tokio::task::spawn_blocking(move || -> Result<(), String> {
		let incoming = target2.with_file_name(format!(
			"{}.incoming",
			target2.file_name().unwrap_or_default().to_string_lossy()
		));
		{
			let mut file = fs::File::create(&incoming).map_err(|e| e.to_string())?;
			file.write_all(&bytes).map_err(|e| e.to_string())?;
			file.sync_all().map_err(|e| e.to_string())?;
		}
		fs::rename(&incoming, &target2).map_err(|e| e.to_string())?;
		if let Ok(base) = crate::archive::clean_base(&base) {
			if let Err(error) = crate::archive::copy_to_gallery(&app2, &base, ext, &target2) {
				tracing::warn!("[autosave] gallery copy failed: {error}");
			}
		}
		Ok(())
	})
	.await
	.map_err(|e| e.to_string())??;

	let mut entry = Map::new();
	entry.insert("id".into(), json!(item.id));
	entry.insert("conversationId".into(), json!(chat.conversation_id));
	entry.insert("profileId".into(), json!(chat.profile_id));
	entry.insert("kind".into(), json!(item.kind));
	entry.insert("contentType".into(), json!(content_type));
	entry.insert("name".into(), json!(item.album_name));
	entry.insert("albumId".into(), json!(item.album_id));
	entry.insert("savedAt".into(), json!(now));
	if item.sent_at > 0 {
		entry.insert("sentAt".into(), json!(item.sent_at));
	}
	entry.insert("fileName".into(), json!(file_name));
	entry.insert("inGallery".into(), json!(true));
	let mut set = Map::new();
	set.insert(item.id.clone(), Value::Object(entry));
	crate::phone::merge_entries(app, set, &[])?;
	Ok(true)
}

// ------------------------------------------------------------------ a round

async fn pass(app: &App) -> Result<(), String> {
	let Some(us) = our_profile_id(app) else {
		return Ok(()); // not signed in
	};
	let mut state = read_state(app);
	let chats = changed_chats(app, &state).await?;
	if chats.is_empty() {
		return Ok(());
	}
	let crossed = crossed(app);
	let deleted = deleted_on_purpose(app);
	let mut saved = 0usize;
	for chat in chats {
		if crossed.contains(&chat.profile_id) {
			state.insert(chat.conversation_id.clone(), chat.activity);
			continue;
		}
		let since = state.get(&chat.conversation_id).copied().unwrap_or(0);
		match chat_items(app, &chat, us, since).await {
			Ok(items) => {
				let mut all_ok = true;
				for item in items.iter().filter(|item| !deleted.contains(&item.id)) {
					match keep(app, &chat, item).await {
						Ok(true) => saved += 1,
						Ok(false) => {}
						Err(error) => {
							all_ok = false;
							tracing::warn!("[autosave] {}: {error}", item.id);
						}
					}
				}
				// Only marked as seen when everything was kept, so a failed
				// download is tried again next round.
				if all_ok {
					state.insert(chat.conversation_id.clone(), chat.activity);
					write_state(app, &state);
				}
			}
			Err(error) => tracing::warn!("[autosave] chat {}: {error}", chat.conversation_id),
		}
		tokio::time::sleep(PAUSE).await;
	}
	write_state(app, &state);
	if saved > 0 {
		tracing::info!("[autosave] {saved} new photos/videos kept");
	}
	Ok(())
}
