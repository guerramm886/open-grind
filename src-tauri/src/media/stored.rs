//! Saved received media served straight from the app's own store
//! (`ogmedia://localhost/s<file name>`), so the page shows a saved photo
//! without copying its bytes through the bridge as base64 first. Read-only:
//! only plain file names inside the store are answered.

use std::fs;
use std::io::{Read as _, Seek as _, SeekFrom};
use std::path::PathBuf;

use tauri::http::{header, HeaderValue, Response, StatusCode};
use tauri::{AppHandle, Manager, Runtime};

use super::response::{refused, RANGE_WINDOW_BYTES};

/// Whole answers above this are cut to a window (a video asks in pieces).
const MAX_WHOLE: u64 = 24 * 1024 * 1024;

pub fn stored_name(path: &str) -> Option<&str> {
	let name = path.strip_prefix("/s")?;
	crate::archive_store::checked_name(name).ok()
}

fn path_of<R: Runtime>(app: &AppHandle<R>, name: &str) -> Option<PathBuf> {
	let dir = app.path().app_data_dir().ok()?;
	Some(dir.join(crate::archive_store::DIRECTORY).join(name))
}

fn sniff(head: &[u8]) -> &'static str {
	match head {
		[0xFF, 0xD8, ..] => "image/jpeg",
		[0x89, b'P', b'N', b'G', ..] => "image/png",
		[b'G', b'I', b'F', ..] => "image/gif",
		[b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "image/webp",
		[_, _, _, _, b'f', b't', b'y', b'p', b'h', b'e', b'i', b'c', ..] => "image/heic",
		[_, _, _, _, b'f', b't', b'y', b'p', b'q', b't', ..] => "video/quicktime",
		[_, _, _, _, b'f', b't', b'y', b'p', ..] => "video/mp4",
		[0x1A, 0x45, 0xDF, 0xA3, ..] => "video/webm",
		_ => "application/octet-stream",
	}
}

/// `bytes=a-b`, `bytes=a-` or `bytes=-n` against a file of `size` bytes.
fn wanted(range: Option<&str>, size: u64) -> Option<(u64, u64)> {
	let spec = range?.strip_prefix("bytes=")?;
	let (start, end) = spec.split_once('-')?;
	let (from, to) = if start.is_empty() {
		let suffix: u64 = end.parse().ok()?;
		(size.saturating_sub(suffix), size.saturating_sub(1))
	} else {
		let from: u64 = start.parse().ok()?;
		let to = if end.is_empty() {
			size.saturating_sub(1)
		} else {
			end.parse::<u64>().ok()?.min(size.saturating_sub(1))
		};
		(from, to)
	};
	(from <= to && from < size).then_some((from, to))
}

/// The saved file itself, read from its first byte. The Android WebView
/// skips to the request's `Range` start on whatever body it is handed, so a
/// body that already starts there loses that many bytes again: a video then
/// plays its first seconds and breaks. Handing it the whole file to skip in
/// is what it expects.
#[cfg(any(target_os = "android", test))]
struct WholeFile {
	file: fs::File,
	size: u64,
	pos: u64,
}

#[cfg(any(target_os = "android", test))]
impl super::registry::ResponseStream for WholeFile {
	fn available(&mut self) -> std::io::Result<u64> {
		Ok(self.size.saturating_sub(self.pos))
	}

	fn skip(&mut self, n: u64) -> std::io::Result<u64> {
		let step = n.min(self.size.saturating_sub(self.pos));
		self.pos = self.file.seek(SeekFrom::Start(self.pos + step))?;
		Ok(step)
	}

	fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
		let got = self.file.read(buf)?;
		self.pos += got as u64;
		Ok(got)
	}

	fn close(&mut self) {}
}

/// A ranged request answered with the whole file as a stream (see
/// [`WholeFile`]); `None` when the request is not a satisfiable range.
#[cfg(target_os = "android")]
fn streamed(path: &PathBuf, range: Option<&str>) -> Option<Response<Vec<u8>>> {
	let mut file = fs::File::open(path).ok()?;
	let size = file.metadata().ok()?.len();
	let (from, to) = wanted(range, size)?;
	let mut head = [0u8; 16];
	let got = file.read(&mut head).ok()?;
	let content_type = sniff(&head[..got]);
	file.seek(SeekFrom::Start(0)).ok()?;
	let id = super::registry::register_stream(Box::new(WholeFile {
		file,
		size,
		pos: 0,
	}));
	Response::builder()
		.status(StatusCode::PARTIAL_CONTENT)
		.header(header::CONTENT_TYPE, content_type)
		.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
		.header(header::ACCEPT_RANGES, "bytes")
		.header(header::CACHE_CONTROL, "no-store")
		.header(
			header::CONTENT_RANGE,
			HeaderValue::from_str(&format!("bytes {from}-{to}/{size}")).ok()?,
		)
		.header(super::registry::STREAM_HEADER, id)
		.body(Vec::new())
		.ok()
}

pub async fn serve_stored<R: Runtime>(
	app: &AppHandle<R>,
	name: &str,
	range: Option<String>,
	is_head: bool,
) -> Response<Vec<u8>> {
	let Some(path) = path_of(app, name) else {
		return refused(StatusCode::NOT_FOUND);
	};
	let answer = tauri::async_runtime::spawn_blocking(move || {
		#[cfg(target_os = "android")]
		{
			if !is_head && range.is_some() {
				if let Some(response) = streamed(&path, range.as_deref()) {
					return Some(response);
				}
			}
		}
		read(&path, range.as_deref(), is_head)
	})
	.await;
	match answer {
		Ok(Some(response)) => response,
		_ => refused(StatusCode::NOT_FOUND),
	}
}

fn read(path: &PathBuf, range: Option<&str>, is_head: bool) -> Option<Response<Vec<u8>>> {
	let mut file = fs::File::open(path).ok()?;
	let size = file.metadata().ok()?.len();
	if size == 0 {
		return None;
	}
	let mut head = [0u8; 16];
	let got = file.read(&mut head).ok()?;
	let content_type = sniff(&head[..got]);

	let asked = wanted(range, size);
	let (from, to, partial) = match asked {
		Some((from, to)) => (from, to.min(from + RANGE_WINDOW_BYTES - 1), true),
		None if size > MAX_WHOLE => (0, RANGE_WINDOW_BYTES - 1, true),
		None => (0, size - 1, false),
	};
	let length = to - from + 1;
	let mut body = Vec::new();
	if !is_head {
		file.seek(SeekFrom::Start(from)).ok()?;
		file.take(length).read_to_end(&mut body).ok()?;
	}
	let mut builder = Response::builder()
		.status(if partial {
			StatusCode::PARTIAL_CONTENT
		} else {
			StatusCode::OK
		})
		.header(header::CONTENT_TYPE, content_type)
		.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
		.header(header::ACCEPT_RANGES, "bytes")
		.header(header::CONTENT_LENGTH, length.to_string())
		// The same name always holds the same file.
		.header(header::CACHE_CONTROL, "private, max-age=31536000, immutable");
	if partial {
		builder = builder.header(
			header::CONTENT_RANGE,
			HeaderValue::from_str(&format!("bytes {from}-{to}/{size}")).ok()?,
		);
	}
	builder.body(body).ok()
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn only_plain_store_names_are_served() {
		assert_eq!(stored_name("/sabc_1.jpg"), Some("abc_1.jpg"));
		assert!(stored_name("/s../etc").is_none());
		assert!(stored_name("/s.hidden").is_none());
		assert!(stored_name("/sa/b").is_none());
		assert!(stored_name("/iabc").is_none());
		assert!(stored_name("/s").is_none());
	}

	#[test]
	fn ranges_are_read_against_the_size() {
		assert_eq!(wanted(Some("bytes=0-1"), 5), Some((0, 1)));
		assert_eq!(wanted(Some("bytes=2-"), 5), Some((2, 4)));
		assert_eq!(wanted(Some("bytes=-2"), 5), Some((3, 4)));
		assert_eq!(wanted(Some("bytes=9-"), 5), None);
		assert_eq!(wanted(None, 5), None);
	}

	#[test]
	fn the_whole_file_is_skipped_into_from_its_first_byte() {
		use super::super::registry::ResponseStream as _;
		use std::io::Write as _;

		let path = std::env::temp_dir()
			.join(format!("og-whole-file-{}", std::process::id()));
		fs::File::create(&path).unwrap().write_all(b"0123456789").unwrap();
		let mut stream = WholeFile {
			file: fs::File::open(&path).unwrap(),
			size: 10,
			pos: 0,
		};

		assert_eq!(stream.available().unwrap(), 10);
		assert_eq!(stream.skip(6).unwrap(), 6);
		let mut buf = [0u8; 8];
		let got = stream.read(&mut buf).unwrap();
		assert_eq!(&buf[..got], b"6789");
		assert_eq!(stream.skip(5).unwrap(), 0);
		assert_eq!(stream.read(&mut buf).unwrap(), 0);
		let _ = fs::remove_file(&path);
	}

	#[test]
	fn common_types_are_recognised() {
		assert_eq!(sniff(&[0xFF, 0xD8, 0xFF]), "image/jpeg");
		assert_eq!(sniff(b"\0\0\0\x18ftypmp42"), "video/mp4");
		assert_eq!(sniff(b"RIFF\0\0\0\0WEBPVP8 "), "image/webp");
	}
}
