package sh.sigo.terminalpaste

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentResolver
import android.content.Context
import android.content.res.AssetFileDescriptor
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.OperationCanceledException
import android.util.Base64
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.FutureTask
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class TerminalPasteModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private val worker = ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, ArrayBlockingQueue(1))
  private val active = AtomicReference<Read?>()

  override fun definition() = ModuleDefinition {
    Name("SigoTerminalPaste")
    Function("prepare") { id: String ->
      val read = Read(id)
      active.getAndSet(read)?.cancel()
      main.postDelayed(read.deadline, READ_TIMEOUT_MS)
      if (active.get() !== read) main.removeCallbacks(read.deadline)
    }
    Function("cancel") { id: String ->
      active.get()?.takeIf { it.id == id }?.cancel()
    }
    AsyncFunction("read") { id: String, promise: Promise ->
      val read = active.get()?.takeIf { it.id == id }
      if (read == null) promise.resolve(null)
      else read.start(promise)
    }.runOnQueue(Queues.MAIN)
    OnActivityEntersBackground { active.get()?.cancel() }
    OnDestroy {
      active.get()?.cancel()
      worker.shutdownNow()
    }
  }

  private inner class Read(val id: String) {
    val signal = CancellationSignal()
    val stream = AtomicReference<InputStream?>()
    val deadline = Runnable { cancel(result("failed")) }
    private var completion: Promise? = null
    private var work: FutureTask<Unit>? = null
    private var ended = false

    @Synchronized
    fun start(promise: Promise) {
      if (ended || completion != null) {
        promise.resolve(null)
        return
      }
      completion = promise
      val activity = appContext.currentActivity
      val clipboard = activity?.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
      val clip = try {
        clipboard?.primaryClip
      } catch (_: SecurityException) {
        finish(result("failed"))
        return
      }
      if (activity == null || clip == null) {
        finish(result("empty"))
        return
      }
      val resolver = activity.contentResolver
      val task = FutureTask {
        val payload = try {
          readClip(resolver, clip, this)
        } catch (_: OperationCanceledException) {
          null
        } catch (_: RuntimeException) {
          result("failed")
        }
        finish(payload)
      }
      work = task
      try {
        worker.execute(task)
      } catch (_: RejectedExecutionException) {
        finish(result("failed"))
      }
    }

    private fun finish(payload: Map<String, String>?, canceled: Boolean = false) {
      val (promise, task) = synchronized(this) {
        if (ended) return
        ended = true
        val pending = completion to work
        completion = null
        work = null
        pending
      }
      active.compareAndSet(this, null)
      main.removeCallbacks(deadline)
      if (canceled) {
        task?.cancel(true)
        if (task != null) worker.remove(task)
        runCatching { stream.getAndSet(null)?.close() }
        signal.cancel()
      }
      promise?.resolve(payload)
    }

    fun cancel(payload: Map<String, String>? = null) = finish(payload, canceled = true)
  }

  private fun readClip(resolver: ContentResolver, clip: ClipData, read: Read): Map<String, String> {
    var failure = "unsupported"
    for (index in 0 until clip.itemCount) {
      read.signal.throwIfCanceled()
      val uri = clip.getItemAt(index).uri ?: continue
      if (uri.scheme != ContentResolver.SCHEME_CONTENT) continue
      val direct = runCatching { resolver.getType(uri) }.getOrNull()
      read.signal.throwIfCanceled()
      if (direct in formats) {
        val candidate = readImage(requireNotNull(direct), read) {
          resolver.openAssetFileDescriptor(uri, "r", read.signal)
        }
        if (candidate["kind"] == "image") return candidate
        failure = preferredFailure(failure, candidate.getValue("kind"))
      }

      // The same provider may declare the original file as a generic type while exposing an authorized image representation separately.
      val typed = runCatching { resolver.getStreamTypes(uri, "image/*") }.getOrNull().orEmpty()
      for (type in typed.distinct()) {
        if (type !in formats) continue
        val candidate = readImage(type, read) {
          resolver.openTypedAssetFileDescriptor(uri, type, null, read.signal)
        }
        if (candidate["kind"] == "image") return candidate
        failure = preferredFailure(failure, candidate.getValue("kind"))
      }
      if (direct == null && typed.isEmpty()) {
        val hint = clip.description.filterMimeTypes("image/*")?.singleOrNull()
        if (hint !in formats) continue
        val candidate = readImage(requireNotNull(hint), read) {
          resolver.openAssetFileDescriptor(uri, "r", read.signal)
        }
        if (candidate["kind"] == "image") return candidate
        failure = preferredFailure(failure, candidate.getValue("kind"))
      }
    }

    for (index in 0 until clip.itemCount) {
      read.signal.throwIfCanceled()
      val text = clip.getItemAt(index).text ?: continue
      if (text.length > MAX_BYTES / 4) failure = "too-large"
      else if (text.isNotEmpty()) return mapOf("kind" to "text", "text" to text.toString())
    }
    return result(failure)
  }

  private fun readImage(
    type: String,
    read: Read,
    open: () -> AssetFileDescriptor?,
  ): Map<String, String> {
    read.signal.throwIfCanceled()
    return try {
      val source = open() ?: return result("failed")
      val stream = try {
        if (source.declaredLength > MAX_BYTES) {
          source.close()
          return result("too-large")
        }
        source.createInputStream()
      } catch (error: IOException) {
        runCatching { source.close() }
        throw error
      }
      read.stream.set(stream)
      try {
        val bytes = ByteArrayOutputStream()
        val block = ByteArray(32 * 1024)
        while (true) {
          read.signal.throwIfCanceled()
          // Read one extra byte past the limit to distinguish reaching the limit exactly from exceeding it.
          val count = stream.read(block, 0, minOf(block.size, MAX_BYTES + 1 - bytes.size()))
          if (count == -1) break
          if (bytes.size() + count > MAX_BYTES) return result("too-large")
          bytes.write(block, 0, count)
        }
        read.signal.throwIfCanceled()
        val data = bytes.toByteArray()
        if (!hasImageHeader(type, data)) return result("failed")
        mapOf("kind" to "image", "type" to type, "data" to Base64.encodeToString(data, Base64.NO_WRAP))
      } finally {
        if (read.stream.compareAndSet(stream, null)) stream.close()
      }
    } catch (_: IOException) {
      result("failed")
    } catch (_: SecurityException) {
      result("failed")
    } catch (_: IllegalArgumentException) {
      result("failed")
    }
  }

  private fun hasImageHeader(type: String, bytes: ByteArray): Boolean {
    fun matches(offset: Int, signature: ByteArray) =
      bytes.size >= offset + signature.size && signature.indices.all { bytes[offset + it] == signature[it] }
    return when (type) {
      "image/png" -> matches(0, byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10))
      "image/jpeg" -> matches(0, byteArrayOf(-1, -40, -1))
      "image/gif" -> matches(0, "GIF87a".toByteArray()) || matches(0, "GIF89a".toByteArray())
      "image/webp" -> matches(0, "RIFF".toByteArray()) && matches(8, "WEBP".toByteArray())
      else -> false
    }
  }

  private fun preferredFailure(previous: String, next: String) =
    if (previous == "too-large") previous else next

  private fun result(kind: String) = mapOf("kind" to kind)

  companion object {
    private const val MAX_BYTES = 8 * 1024 * 1024
    private const val READ_TIMEOUT_MS = 12_000L
    private val formats = setOf("image/png", "image/jpeg", "image/gif", "image/webp")
  }
}
