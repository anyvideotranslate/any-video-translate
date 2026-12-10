package expo.modules.sharedelivery

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.provider.MediaStore
import android.content.ContentValues
import android.os.Environment
import java.io.File
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.ArrayDeque

/**
 * Capture at the Activity boundary, before expo-sharing rewrites the cold-start
 * intent or replaces its own singleton. Only URI strings are retained, never file bytes.
 */
object ShareDeliveryStore {
  private const val CAPACITY = 32
  private val pending = ArrayDeque<Map<String, Any>>()
  private var nextId = 0L
  private var dropped = 0
  private var notify: (() -> Unit)? = null

  @Synchronized
  fun capture(context: Context, intent: Intent?) {
    if (intent?.action != Intent.ACTION_SEND && intent?.action != Intent.ACTION_SEND_MULTIPLE) return
    val type = intent.type ?: return
    val uris = if (intent.action == Intent.ACTION_SEND) {
      listOfNotNull(stream(intent))
    } else {
      streams(intent)
    }
    val payloads = uris.map { uri ->
      val mime = try {
        context.contentResolver.getType(uri) ?: type
      } catch (_: Exception) {
        type
      }
      val displayName = try {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
          if (cursor.moveToFirst()) {
            val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (index >= 0 && !cursor.isNull(index)) cursor.getString(index) else null
          } else null
        }
      } catch (_: Exception) {
        null
      }
      mapOf(
        "value" to uri.toString(),
        "mimeType" to mime,
        "shareType" to mime.substringBefore('/'),
        "displayName" to (displayName ?: "")
      )
    }
    // Even an empty or unsupported delivery must be counted, not confused with
    // another share of the same URI.
    if (pending.size == CAPACITY) {
      pending.removeFirst()
      dropped++
    }
    pending.addLast(mapOf("id" to (++nextId).toString(), "payloads" to payloads))
    notify?.invoke()
  }

  @Suppress("DEPRECATION")
  private fun stream(intent: Intent): Uri? =
    if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
    else intent.getParcelableExtra(Intent.EXTRA_STREAM)

  @Suppress("DEPRECATION")
  private fun streams(intent: Intent): List<Uri> =
    if (Build.VERSION.SDK_INT >= 33) intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java) ?: emptyList()
    else intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM) ?: emptyList()

  @Synchronized
  fun subscribe(callback: (() -> Unit)?) {
    notify = callback
  }

  @Synchronized
  fun drain(): Map<String, Any> {
    val deliveries = pending.toList()
    pending.clear()
    val overflow = dropped
    dropped = 0
    return mapOf("deliveries" to deliveries, "dropped" to overflow)
  }
}

class ShareDeliveryModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ShareDelivery")
    Events("shareReceived")

    OnCreate {
      ShareDeliveryStore.subscribe { sendEvent("shareReceived", emptyMap<String, String>()) }
    }
    OnDestroy {
      ShareDeliveryStore.subscribe(null)
    }
    Function("drain") { ShareDeliveryStore.drain() }
    AsyncFunction("saveFile") { source: String, name: String, mime: String ->
      val context = appContext.reactContext ?: throw IllegalStateException("App is not ready")
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
        throw IllegalStateException("Direct saving requires Android 10 or later. Your translation is still available.")
      }
      val input = File(Uri.parse(source).path ?: throw IllegalArgumentException("Invalid file"))
      val cache = context.cacheDir.canonicalPath + File.separator
      require(input.canonicalPath.startsWith(cache) && input.isFile && input.length() > 0) { "Invalid download" }
      val video = mime.startsWith("video/")
      val collection = if (video) MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        else MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
      val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, name.replace(Regex("[/\\\\\\u0000-\\u001f]"), "_"))
        put(MediaStore.MediaColumns.MIME_TYPE, mime)
        put(MediaStore.MediaColumns.RELATIVE_PATH,
          if (video) Environment.DIRECTORY_MOVIES + "/Any Video Translate" else Environment.DIRECTORY_DOWNLOADS)
        put(MediaStore.MediaColumns.IS_PENDING, 1)
      }
      val resolver = context.contentResolver
      val uri = resolver.insert(collection, values) ?: throw IllegalStateException("Cannot create saved file")
      try {
        resolver.openOutputStream(uri, "w")?.use { output ->
          input.inputStream().use { stream ->
            val written = stream.copyTo(output)
            check(written == input.length()) { "Incomplete save" }
          }
          output.flush()
        } ?: throw IllegalStateException("Cannot write saved file")
        val published = resolver.update(uri, ContentValues().apply {
          put(MediaStore.MediaColumns.IS_PENDING, 0)
        }, null, null)
        check(published == 1) { "Cannot finish saving" }
      } catch (error: Exception) {
        resolver.delete(uri, null, null)
        throw error
      }
      if (video) "Saved to Gallery" else "Saved to Downloads"
    }
  }
}