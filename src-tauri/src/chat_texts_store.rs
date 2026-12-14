//! The text of the chats (what the in-chat search reads): one line of JSON
//! per chat, in a file in the app's own data directory. The webview's storage
//! can be cleared by Android to free up space; this file only goes away when
//! the app is uninstalled or its data is cleared by hand.
//!
//! Only text, kept on this device. It never touches a saved photo or video.

use std::fs;
use std::io::Write as _;
use std::path::PathBuf;

use tauri::{AppHandle, Manager};

const FILE: &str = "chat-texts.jsonl";
const MAX_BYTES: usize = 128 * 1024 * 1024;

fn text_error(error: impl ToString) -> String {
	error.to_string()
}

fn file_path(app: &AppHandle) -> Result<PathBuf, String> {
	let dir = app.path().app_data_dir().map_err(text_error)?;
	fs::create_dir_all(&dir).map_err(text_error)?;
	Ok(dir.join(FILE))
}

/// Every saved line ("" when there is no file yet).
#[tauri::command]
pub async fn chat_texts_read(app: AppHandle) -> Result<String, String> {
	tauri::async_runtime::spawn_blocking(move || {
		let path = file_path(&app)?;
		if !path.exists() {
			return Ok(String::new());
		}
		let bytes = fs::read(path).map_err(text_error)?;
		Ok(String::from_utf8_lossy(&bytes).into_owned())
	})
	.await
	.map_err(text_error)?
}

/// Add lines at the end of the file (a chat written again replaces its
/// earlier line when the file is read).
#[tauri::command]
pub async fn chat_texts_append(app: AppHandle, lines: String) -> Result<(), String> {
	tauri::async_runtime::spawn_blocking(move || {
		if lines.len() > MAX_BYTES {
			return Err("demasiado texto".to_owned());
		}
		let mut file = fs::OpenOptions::new()
			.create(true)
			.append(true)
			.open(file_path(&app)?)
			.map_err(text_error)?;
		file.write_all(lines.as_bytes()).map_err(text_error)?;
		file.sync_all().map_err(text_error)
	})
	.await
	.map_err(text_error)?
}

/// Write the whole file again (to drop repeated lines). The new content is
/// written next to it first, so a failure halfway leaves the old file whole.
#[tauri::command]
pub async fn chat_texts_replace(app: AppHandle, content: String) -> Result<(), String> {
	tauri::async_runtime::spawn_blocking(move || {
		if content.len() > MAX_BYTES {
			return Err("demasiado texto".to_owned());
		}
		let path = file_path(&app)?;
		let fresh = path.with_extension("jsonl.new");
		{
			let mut file = fs::File::create(&fresh).map_err(text_error)?;
			file.write_all(content.as_bytes()).map_err(text_error)?;
			file.sync_all().map_err(text_error)?;
		}
		fs::rename(&fresh, &path).map_err(text_error)
	})
	.await
	.map_err(text_error)?
}
