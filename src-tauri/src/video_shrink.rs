// Shrinks a big video (4K, or too heavy for Grindr's limit) to 1080p before
// it is sent, on the phone itself (see VideoShrinkPlugin.kt). The result is
// a staged file, uploaded like any other and deleted after.

#[cfg(target_os = "android")]
use serde::Serialize;
#[cfg(target_os = "android")]
use tauri::plugin::PluginHandle;
use tauri::plugin::{Builder, TauriPlugin};
#[cfg(target_os = "android")]
use tauri::Manager;
use tauri::{AppHandle, Wry};

use crate::error::AppError;

#[cfg(target_os = "android")]
struct AndroidVideoShrink {
	handle: PluginHandle<Wry>,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ShrinkRequest {
	uri: String,
	output: String,
	max_short_side: u32,
	max_bytes: u64,
}

pub fn plugin() -> TauriPlugin<Wry> {
	Builder::new("video-shrink")
		.setup(|_app, _api| {
			#[cfg(target_os = "android")]
			{
				let handle = _api.register_android_plugin(
					"org.opengrind.videoshrink",
					"VideoShrinkPlugin",
				)?;
				_app.manage(AndroidVideoShrink { handle });
			}
			Ok(())
		})
		.build()
}

/// Make the video at `uri` (an Android content uri) at most 1080p and under
/// `max_bytes`; returns the id of the staged copy.
#[tauri::command]
pub async fn shrink_video(
	app: AppHandle,
	uri: String,
	max_bytes: u64,
) -> Result<String, AppError> {
	#[cfg(target_os = "android")]
	{
		use crate::upload::staged::StagedMedia;

		let staged = StagedMedia::of(&app)
			.map_err(|error| AppError::Media(error.to_string()))?;
		let id = staged
			.create()
			.map_err(|error| AppError::Media(error.to_string()))?;
		let output = staged
			.path(&id)
			.map_err(|error| AppError::Media(error.to_string()))?;
		let handle = app.state::<AndroidVideoShrink>().handle.clone();
		let result = handle
			.run_mobile_plugin_async::<serde_json::Value>(
				"shrink",
				ShrinkRequest {
					uri,
					output: output.to_string_lossy().into_owned(),
					max_short_side: 1080,
					max_bytes,
				},
			)
			.await;
		if let Err(error) = result {
			let _ = staged.discard(&id);
			return Err(AppError::Media(error.to_string()));
		}
		Ok(id)
	}
	#[cfg(not(target_os = "android"))]
	{
		let _ = (&app, &uri, max_bytes);
		Err(AppError::Media(
			"Achicar videos solo funciona en el celular".to_owned(),
		))
	}
}
