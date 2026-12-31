package com.t3tools.tinyasr

import android.content.Context
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/** native/tinyasr/src/android.rs. */
internal object TinyAsrNative {
  /** Zero when the files are not the pinned model. */
  @JvmStatic external fun load(asr: String, vad: String, lid: String, threads: Int): Long

  @JvmStatic external fun free(engine: Long)

  @JvmStatic external fun transcribe(engine: Long, pcm: FloatArray, languages: String): String?
}

/**
 * Telegram's TinyASR on this device: downloads its model files and transcribes recordings with
 * them. Compiled into both mobile apps, which drive it from
 * packages/client-runtime/src/voice-input/nativeTinyAsr.ts. Everything that returns more than a
 * state blocks its thread.
 */
object TinyAsr {
  /** The loaded model holds about 100 MB. */
  private const val UNLOAD_AFTER_MINUTES = 5L
  private const val TIMEOUT_MILLIS = 30_000

  /** The library ships for 64-bit devices only. */
  val isSupported: Boolean by lazy {
    runCatching { System.loadLibrary("t3_tinyasr") }.isSuccess
  }

  @Volatile
  var downloadedBytes = 0L
    private set

  @Volatile private var cancelled = false

  @Volatile private var connection: HttpURLConnection? = null

  private val engineLock = Any()
  private var engine = 0L
  private var unload: ScheduledFuture<*>? = null
  private val timer = Executors.newSingleThreadScheduledExecutor {
    Thread(it, "tinyasr-unload").apply { isDaemon = true }
  }

  private fun directory(context: Context) = File(context.noBackupFilesDir, "tinyasr")

  /** The URL names the model's revision, so another revision is another file. */
  private fun file(context: Context, url: String) =
    File(directory(context), URL(url).path.replace('/', '_'))

  fun isInstalled(context: Context, urls: List<String>) =
    urls.all { file(context, it).exists() }

  fun cancelDownload() {
    cancelled = true
    // A stalled read would otherwise wait for its timeout.
    connection?.disconnect()
  }

  /** Files that arrived before a failure are kept for the next attempt. */
  fun download(context: Context, urls: List<String>) {
    cancelled = false
    downloadedBytes = 0
    directory(context).mkdirs()
    for (url in urls) {
      val target = file(context, url)
      if (target.exists()) downloadedBytes += target.length() else fetch(url, target)
    }
    checkNotCancelled()
    load(context, urls)
  }

  private fun checkNotCancelled() {
    if (cancelled) throw IOException("The download was cancelled.")
  }

  private fun fetch(url: String, target: File) {
    val partial = File(target.path + ".part")
    val connection = URL(url).openConnection() as HttpURLConnection
    this.connection = connection
    connection.connectTimeout = TIMEOUT_MILLIS
    connection.readTimeout = TIMEOUT_MILLIS
    // Otherwise the platform unpacks the files that the server labels as gzip.
    connection.setRequestProperty("Accept-Encoding", "identity")
    try {
      checkNotCancelled()
      if (connection.responseCode != HttpURLConnection.HTTP_OK) {
        throw IOException("$url: ${connection.responseCode}")
      }
      connection.inputStream.use { save(it, partial) }
      if (!partial.renameTo(target)) throw IOException("Could not store ${target.name}")
    } finally {
      partial.delete()
      this.connection = null
      connection.disconnect()
    }
  }

  private fun save(input: InputStream, partial: File) = partial.outputStream().use { output ->
    val buffer = ByteArray(64 * 1024)
    while (true) {
      checkNotCancelled()
      val count = input.read(buffer)
      if (count < 0) break
      output.write(buffer, 0, count)
      downloadedBytes += count
    }
  }

  fun remove(context: Context) = synchronized(engineLock) {
    unload()
    directory(context).deleteRecursively()
    Unit
  }

  fun load(context: Context, urls: List<String>) = withEngine(context, urls) { }

  /** [pcm] is 16 kHz mono signed 16-bit little-endian audio. */
  fun transcribe(context: Context, pcm: ByteArray, urls: List<String>, languages: String): String {
    val shorts = ByteBuffer.wrap(pcm).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
    val samples = FloatArray(shorts.remaining()) { shorts[it] / 32768f }
    return withEngine(context, urls) { TinyAsrNative.transcribe(it, samples, languages) }
      ?: throw IOException("TinyASR could not transcribe the recording.")
  }

  private fun <T> withEngine(context: Context, urls: List<String>, use: (Long) -> T): T =
    synchronized(engineLock) {
      check(isSupported)
      unload?.cancel(false)
      if (engine == 0L) {
        val files = urls.map { file(context, it) }
        val threads = (Runtime.getRuntime().availableProcessors() / 2).coerceIn(1, 4)
        engine = TinyAsrNative.load(files[0].path, files[1].path, files[2].path, threads)
        if (engine == 0L) {
          // Damaged files: only a new download helps.
          files.forEach { it.delete() }
          throw IOException("The TinyASR model is not usable.")
        }
      }
      try {
        use(engine)
      } finally {
        unload = timer.schedule(
          { synchronized(engineLock) { unload() } },
          UNLOAD_AFTER_MINUTES,
          TimeUnit.MINUTES,
        )
      }
    }

  private fun unload() {
    if (engine != 0L) TinyAsrNative.free(engine)
    engine = 0L
  }
}
