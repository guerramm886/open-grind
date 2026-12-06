//! Phone to phone on the same Wi-Fi, without Home Assistant.
//!
//! The phone that shares opens a tiny HTTP server on the local network and
//! shows a QR with its address and a fresh random key. The key never travels
//! over the network: the other phone reads it from the screen. Every answer
//! is sealed with ChaCha20-Poly1305 under that key (bound to the path asked
//! for), and requests carry only a hash of the key, so someone else on the
//! same Wi-Fi sees nothing they can open. Only the files listed in the shared
//! manifest can be asked for, and nothing can be written or deleted.

use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, UdpSocket};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use sha2::{Digest, Sha256};
use tauri::AppHandle;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const AUTH_HEADER: &str = "x-og-peer";
const NONCE_LEN: usize = 12;
/// Nobody asking for a while: stop sharing by itself.
const IDLE_STOP: Duration = Duration::from_secs(30 * 60);

fn text(error: impl ToString) -> String {
	error.to_string()
}

fn hex(bytes: &[u8]) -> String {
	bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
	if text.len() % 2 != 0 {
		return None;
	}
	(0..text.len())
		.step_by(2)
		.map(|i| u8::from_str_radix(text.get(i..i + 2)?, 16).ok())
		.collect()
}

fn key_from_hex(text: &str) -> Result<[u8; 32], String> {
	unhex(text)
		.and_then(|bytes| bytes.try_into().ok())
		.ok_or_else(|| "la llave del QR no es válida".to_owned())
}

/// What requests carry instead of the key itself.
fn auth_token(key: &[u8; 32]) -> String {
	let mut hasher = Sha256::new();
	hasher.update(b"open-grind peer v1");
	hasher.update(key);
	hex(&hasher.finalize())
}

fn seal(key: &[u8; 32], path: &str, body: &[u8]) -> Result<Vec<u8>, String> {
	let mut nonce = [0u8; NONCE_LEN];
	getrandom::fill(&mut nonce).map_err(text)?;
	let cipher = ChaCha20Poly1305::new(Key::from_slice(key));
	let sealed = cipher
		.encrypt(
			Nonce::from_slice(&nonce),
			Payload {
				msg: body,
				aad: path.as_bytes(),
			},
		)
		.map_err(|_| "no se pudo cifrar".to_owned())?;
	let mut out = Vec::with_capacity(NONCE_LEN + sealed.len());
	out.extend_from_slice(&nonce);
	out.extend_from_slice(&sealed);
	Ok(out)
}

fn open(key: &[u8; 32], path: &str, sealed: &[u8]) -> Result<Vec<u8>, String> {
	if sealed.len() < NONCE_LEN {
		return Err("la respuesta llegó incompleta".to_owned());
	}
	let (nonce, body) = sealed.split_at(NONCE_LEN);
	ChaCha20Poly1305::new(Key::from_slice(key))
		.decrypt(
			Nonce::from_slice(nonce),
			Payload {
				msg: body,
				aad: path.as_bytes(),
			},
		)
		.map_err(|_| "la respuesta no se pudo abrir (¿QR viejo?)".to_owned())
}

fn encode(value: &str) -> String {
	value
		.bytes()
		.map(|b| match b {
			b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
				(b as char).to_string()
			}
			_ => format!("%{b:02X}"),
		})
		.collect()
}

fn decode(value: &str) -> Option<String> {
	let bytes = value.as_bytes();
	let mut out = Vec::with_capacity(bytes.len());
	let mut index = 0;
	while index < bytes.len() {
		if bytes[index] == b'%' {
			let pair = value.get(index + 1..index + 3)?;
			out.push(u8::from_str_radix(pair, 16).ok()?);
			index += 3;
		} else {
			out.push(bytes[index]);
			index += 1;
		}
	}
	String::from_utf8(out).ok()
}

/// The address the phone would use by default (no packet is sent).
fn default_route_ip() -> Option<Ipv4Addr> {
	let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
	socket.connect("10.254.254.254:1").ok()?;
	match socket.local_addr().ok()?.ip() {
		IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_unspecified() => Some(ip),
		_ => None,
	}
}

/// Every IPv4 address of the phone, with its interface name.
#[cfg(target_os = "android")]
fn interface_ips() -> Vec<(String, Ipv4Addr)> {
	let mut out = Vec::new();
	// SAFETY: getifaddrs/freeifaddrs as documented; the list is only read
	// between the two calls.
	unsafe {
		let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
		if libc::getifaddrs(&mut head) != 0 {
			return out;
		}
		let mut current = head;
		while !current.is_null() {
			let entry = &*current;
			if !entry.ifa_addr.is_null()
				&& i32::from((*entry.ifa_addr).sa_family) == libc::AF_INET
			{
				let address = &*(entry.ifa_addr as *const libc::sockaddr_in);
				let ip = Ipv4Addr::from(u32::from_be(address.sin_addr.s_addr));
				let name = std::ffi::CStr::from_ptr(entry.ifa_name)
					.to_string_lossy()
					.into_owned();
				out.push((name, ip));
			}
			current = entry.ifa_next;
		}
		libc::freeifaddrs(head);
	}
	out
}

#[cfg(not(target_os = "android"))]
fn interface_ips() -> Vec<(String, Ipv4Addr)> {
	Vec::new()
}

/// Lower is tried first: Wi-Fi, then a hotspot this phone shares, then the
/// rest; mobile data and VPNs last (the other phone can rarely reach those).
fn interface_rank(name: &str) -> u8 {
	let name = name.to_ascii_lowercase();
	if name.starts_with("wlan") {
		0
	} else if name.starts_with("swlan") || name.starts_with("ap") || name.contains("softap") {
		1
	} else if name.starts_with("eth") || name.starts_with("rndis") || name.starts_with("usb") {
		2
	} else if name.starts_with("rmnet") || name.starts_with("ccmni") || name.starts_with("tun") || name.starts_with("ppp") {
		4
	} else {
		3
	}
}

/// Addresses to put in the QR, best first.
fn candidate_ips() -> Vec<Ipv4Addr> {
	let mut ranked: Vec<(u8, Ipv4Addr)> = interface_ips()
		.into_iter()
		.filter(|(_, ip)| !ip.is_loopback() && !ip.is_unspecified() && !ip.is_link_local())
		.map(|(name, ip)| (interface_rank(&name), ip))
		.collect();
	if let Some(ip) = default_route_ip() {
		if !ranked.iter().any(|(_, known)| *known == ip) {
			ranked.push((3, ip));
		}
	}
	ranked.sort_by_key(|(rank, ip)| (*rank, !ip.is_private()));
	let mut out: Vec<Ipv4Addr> = Vec::new();
	for (_, ip) in ranked {
		if !out.contains(&ip) {
			out.push(ip);
		}
	}
	out.truncate(4);
	out
}

// ------------------------------------------------------------ sharing side

struct Share {
	key: [u8; 32],
	token: String,
	manifest: Vec<u8>,
	files: HashSet<String>,
	last_seen: Mutex<std::time::Instant>,
}

static RUNNING: Mutex<Option<tauri::async_runtime::JoinHandle<()>>> = Mutex::new(None);

fn stop_running() {
	if let Some(task) = RUNNING.lock().unwrap_or_else(|e| e.into_inner()).take() {
		task.abort();
	}
}

/// Start sharing the given manifest (`{"entries":[…]}`). Returns the QR text.
#[tauri::command]
pub async fn peer_share_start(app: AppHandle, manifest: String) -> Result<String, String> {
	stop_running();
	let parsed: serde_json::Value = serde_json::from_str(&manifest).map_err(text)?;
	let files: HashSet<String> = parsed
		.get("entries")
		.and_then(|entries| entries.as_array())
		.map(|entries| {
			entries
				.iter()
				.filter_map(|entry| entry.get("fileName")?.as_str().map(str::to_owned))
				.collect()
		})
		.unwrap_or_default();
	let ips = candidate_ips();
	if ips.is_empty() {
		return Err("no se encontró la red Wi-Fi: conectá el celular a un Wi-Fi".to_owned());
	}
	let listener = TcpListener::bind("0.0.0.0:0").await.map_err(text)?;
	let port = listener.local_addr().map_err(text)?.port();
	let mut key = [0u8; 32];
	getrandom::fill(&mut key).map_err(text)?;
	let share = Arc::new(Share {
		key,
		token: auth_token(&key),
		manifest: manifest.into_bytes(),
		files,
		last_seen: Mutex::new(std::time::Instant::now()),
	});
	let urls: Vec<String> = ips.iter().map(|ip| format!("http://{ip}:{port}")).collect();
	let qr = serde_json::json!({
		"og": "baul",
		"t": "cel",
		"u": urls[0],
		"a": &urls[1..],
		"k": hex(&key),
	})
	.to_string();

	let task = tauri::async_runtime::spawn(async move {
		loop {
			let idle = share
				.last_seen
				.lock()
				.map(|seen| seen.elapsed())
				.unwrap_or_default();
			if idle >= IDLE_STOP {
				break;
			}
			let accepted =
				tokio::time::timeout(Duration::from_secs(60), listener.accept()).await;
			let Ok(Ok((stream, _))) = accepted else {
				continue;
			};
			let app = app.clone();
			let share = share.clone();
			tauri::async_runtime::spawn(async move {
				let _ = tokio::time::timeout(
					Duration::from_secs(600),
					serve(stream, &app, &share),
				)
				.await;
			});
		}
	});
	*RUNNING.lock().unwrap_or_else(|e| e.into_inner()) = Some(task);
	Ok(qr)
}

#[tauri::command]
pub fn peer_share_stop() {
	stop_running();
}

async fn reply(stream: &mut TcpStream, status: &str, body: &[u8]) -> std::io::Result<()> {
	let head = format!(
		"HTTP/1.1 {status}\r\ncontent-type: application/octet-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
		body.len()
	);
	stream.write_all(head.as_bytes()).await?;
	stream.write_all(body).await?;
	stream.flush().await
}

async fn serve(mut stream: TcpStream, app: &AppHandle, share: &Share) -> std::io::Result<()> {
	let mut head = Vec::new();
	let mut buffer = [0u8; 2048];
	loop {
		let read = stream.read(&mut buffer).await?;
		if read == 0 {
			return Ok(());
		}
		head.extend_from_slice(&buffer[..read]);
		if head.windows(4).any(|window| window == b"\r\n\r\n") {
			break;
		}
		if head.len() > 16 * 1024 {
			return Ok(());
		}
	}
	let text = String::from_utf8_lossy(&head).into_owned();
	let mut lines = text.split("\r\n");
	let mut request = lines.next().unwrap_or_default().split(' ');
	let method = request.next().unwrap_or_default();
	let path = request.next().unwrap_or_default().to_owned();
	let token = lines.take_while(|line| !line.is_empty()).find_map(|line| {
		let (name, value) = line.split_once(':')?;
		name.trim()
			.eq_ignore_ascii_case(AUTH_HEADER)
			.then(|| value.trim().to_owned())
	});

	if method != "GET" {
		return reply(&mut stream, "405 Method Not Allowed", b"").await;
	}
	let allowed = token.is_some_and(|token| {
		token.len() == share.token.len()
			&& token
				.bytes()
				.zip(share.token.bytes())
				.fold(0u8, |acc, (a, b)| acc | (a ^ b))
				== 0
	});
	if !allowed {
		tokio::time::sleep(Duration::from_secs(1)).await;
		return reply(&mut stream, "401 Unauthorized", b"").await;
	}
	if let Ok(mut seen) = share.last_seen.lock() {
		*seen = std::time::Instant::now();
	}

	let body = if path == "/h" {
		b"ok".to_vec()
	} else if path == "/m" {
		share.manifest.clone()
	} else if let Some(name) = path.strip_prefix("/i/").and_then(decode) {
		if !share.files.contains(&name) {
			return reply(&mut stream, "404 Not Found", b"").await;
		}
		let Ok(file) = crate::archive_store::stored_file(app, &name) else {
			return reply(&mut stream, "404 Not Found", b"").await;
		};
		match tauri::async_runtime::spawn_blocking(move || std::fs::read(file)).await {
			Ok(Ok(bytes)) => bytes,
			_ => return reply(&mut stream, "404 Not Found", b"").await,
		}
	} else {
		return reply(&mut stream, "404 Not Found", b"").await;
	};
	match seal(&share.key, &path, &body) {
		Ok(sealed) => reply(&mut stream, "200 OK", &sealed).await,
		Err(_) => reply(&mut stream, "500 Internal Server Error", b"").await,
	}
}

// ---------------------------------------------------------- receiving side

fn client() -> Result<wreq::Client, String> {
	client_with(Duration::from_secs(10))
}

fn client_with(connect: Duration) -> Result<wreq::Client, String> {
	wreq::Client::builder()
		.no_proxy()
		.connect_timeout(connect)
		.read_timeout(Duration::from_secs(120))
		.build()
		.map_err(text)
}

fn base(url: &str) -> Result<String, String> {
	let url = url.trim().trim_end_matches('/');
	if url.starts_with("http://") {
		Ok(url.to_owned())
	} else {
		Err("la dirección del otro celular no es válida".to_owned())
	}
}

async fn fetch(url: &str, key: &[u8; 32], path: &str) -> Result<Vec<u8>, String> {
	fetch_with(&client()?, url, key, path).await
}

async fn fetch_with(
	client: &wreq::Client,
	url: &str,
	key: &[u8; 32],
	path: &str,
) -> Result<Vec<u8>, String> {
	let response = client
		.get(format!("{}{path}", base(url)?))
		.header(AUTH_HEADER, auth_token(key))
		.send()
		.await
		.map_err(|error| {
			format!(
				"no se pudo conectar con el otro celular ({url}): ¿están en el mismo Wi-Fi y sigue mostrando el QR? [{error}]"
			)
		})?;
	let status = response.status();
	if !status.is_success() {
		return Err(match status.as_u16() {
			401 => "el QR ya no sirve: mostrá uno nuevo en el otro celular".to_owned(),
			404 => "ese archivo ya no está en el otro celular".to_owned(),
			code => format!("el otro celular respondió {code}"),
		});
	}
	let sealed = response.bytes().await.map_err(text)?;
	open(key, path, &sealed)
}

/// Of the addresses in the QR, the first one that answers.
#[tauri::command]
pub async fn peer_pick(urls: Vec<String>, key: String) -> Result<String, String> {
	let key = key_from_hex(&key)?;
	let client = client_with(Duration::from_secs(4))?;
	let mut problems = Vec::new();
	for url in urls.iter().take(6) {
		match fetch_with(&client, url, &key, "/h").await {
			Ok(body) if body == b"ok" => return Ok(url.clone()),
			Ok(_) => problems.push(format!("{url}: respuesta rara")),
			Err(error) => problems.push(error),
		}
	}
	Err(if problems.is_empty() {
		"el QR no trae ninguna dirección".to_owned()
	} else {
		problems.join("\n")
	})
}

/// The other phone's manifest (`{"entries":[…]}`), as JSON text.
#[tauri::command]
pub async fn peer_manifest(url: String, key: String) -> Result<String, String> {
	let key = key_from_hex(&key)?;
	let bytes = fetch(&url, &key, "/m").await?;
	String::from_utf8(bytes).map_err(text)
}

/// Bring one file from the other phone into this app's store; returns its size.
#[tauri::command]
pub async fn peer_get_item(
	app: AppHandle,
	url: String,
	key: String,
	file_name: String,
) -> Result<u64, String> {
	let key = key_from_hex(&key)?;
	let target_path = crate::archive_store::stored_file(&app, &file_name)?;
	// Never replace a file this phone already has.
	if let Ok(metadata) = std::fs::metadata(&target_path) {
		if metadata.is_file() && metadata.len() > 0 {
			return Ok(metadata.len());
		}
	}
	let bytes = fetch(&url, &key, &format!("/i/{}", encode(&file_name))).await?;
	if bytes.is_empty() {
		return Err("el archivo llegó vacío".to_owned());
	}
	let size = bytes.len() as u64;
	tauri::async_runtime::spawn_blocking(move || {
		use std::io::Write as _;
		let mut name = target_path.file_name().unwrap_or_default().to_os_string();
		name.push(".incoming");
		let partial = target_path.with_file_name(name);
		{
			let mut file = std::fs::File::create(&partial)?;
			file.write_all(&bytes)?;
			file.sync_all()?;
		}
		std::fs::rename(&partial, &target_path)
	})
	.await
	.map_err(text)?
	.map_err(text)?;
	Ok(size)
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn sealed_answers_open_only_with_the_same_key_and_path() {
		let key = [7u8; 32];
		let sealed = seal(&key, "/i/a.jpg", b"foto").unwrap();
		assert_eq!(open(&key, "/i/a.jpg", &sealed).unwrap(), b"foto");
		assert!(open(&[8u8; 32], "/i/a.jpg", &sealed).is_err());
		assert!(open(&key, "/i/b.jpg", &sealed).is_err());
	}

	#[test]
	fn names_survive_the_trip() {
		let name = "album_1_2 ñ.jpg";
		assert_eq!(decode(&encode(name)).as_deref(), Some(name));
		assert_eq!(key_from_hex(&hex(&[1u8; 32])).unwrap(), [1u8; 32]);
		assert!(key_from_hex("zz").is_err());
	}
}
