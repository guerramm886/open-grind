package org.opengrind.videoshrink

import android.app.Activity
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

@InvokeArg
internal class ShrinkArgs {
    lateinit var uri: String
    lateinit var output: String
    var maxShortSide: Int = 1080
    var maxBytes: Long = 0
}

/**
 * Makes a video small enough to send: at most 1080p (a phone screen shows no
 * more) and, when it is long, a bitrate that keeps it under the size Grindr
 * accepts. The whole video is kept, never cut. The original is not touched.
 */
@TauriPlugin
@OptIn(UnstableApi::class)
class VideoShrinkPlugin(private val activity: Activity) : Plugin(activity) {

    @Command
    fun shrink(invoke: Invoke) {
        val args = invoke.parseArgs(ShrinkArgs::class.java)
        val context = activity.applicationContext
        val uri = if (args.uri.startsWith("/")) Uri.fromFile(File(args.uri)) else Uri.parse(args.uri)
        var width: Int
        var height: Int
        val durationMs: Long
        try {
            val retriever = MediaMetadataRetriever()
            try {
                retriever.setDataSource(context, uri)
                width = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
                height = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
                val rotation = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull() ?: 0
                if (rotation == 90 || rotation == 270) {
                    val swap = width
                    width = height
                    height = swap
                }
                durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0
            } finally {
                retriever.release()
            }
        } catch (e: Exception) {
            invoke.reject("No se pudo leer el video: ${e.message}")
            return
        }
        if (width <= 0 || height <= 0) {
            invoke.reject("No se pudo leer el tamaño del video")
            return
        }

        val scale = min(1.0, args.maxShortSide.toDouble() / min(width, height))
        val outWidth = even(width * scale)
        val outHeight = even(height * scale)
        // About 5 Mbps for 1080p, less for smaller pictures.
        val pixels = outWidth.toLong() * outHeight
        var bitrate = (5_000_000.0 * pixels / (1920.0 * 1080.0)).toInt().coerceIn(1_000_000, 6_000_000)
        if (args.maxBytes > 0 && durationMs > 0) {
            val seconds = durationMs / 1000.0
            val fits = (args.maxBytes * 8 * 0.9 / seconds - 160_000).toInt()
            bitrate = min(bitrate, max(fits, 300_000))
        }

        val output = File(args.output)
        output.delete()
        Handler(Looper.getMainLooper()).post {
            try {
                val effects = Effects(
                    listOf(),
                    listOf(Presentation.createForWidthAndHeight(outWidth, outHeight, Presentation.LAYOUT_SCALE_TO_FIT)),
                )
                val item = EditedMediaItem.Builder(MediaItem.fromUri(uri)).setEffects(effects).build()
                val encoders = DefaultEncoderFactory.Builder(context)
                    .setRequestedVideoEncoderSettings(
                        VideoEncoderSettings.Builder().setBitrate(bitrate).build(),
                    )
                    .build()
                val transformer = Transformer.Builder(context)
                    .setVideoMimeType(MimeTypes.VIDEO_H264)
                    .setAudioMimeType(MimeTypes.AUDIO_AAC)
                    .setEncoderFactory(encoders)
                    .addListener(object : Transformer.Listener {
                        override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                            invoke.resolve(JSObject().apply {
                                put("size", output.length())
                                put("width", outWidth)
                                put("height", outHeight)
                            })
                        }

                        override fun onError(
                            composition: Composition,
                            exportResult: ExportResult,
                            exportException: ExportException,
                        ) {
                            output.delete()
                            invoke.reject("No se pudo achicar el video: ${exportException.message}")
                        }
                    })
                    .build()
                transformer.start(item, output.absolutePath)
            } catch (e: Exception) {
                output.delete()
                invoke.reject("No se pudo achicar el video: ${e.message}")
            }
        }
    }

    private fun even(value: Double): Int = max(2, (value / 2).roundToInt() * 2)
}
