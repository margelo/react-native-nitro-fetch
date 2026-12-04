package com.margelo.nitro.nitrofetch

import android.app.Application
import android.content.Context
import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.NitroModules
import com.margelo.nitro.core.Promise
import org.chromium.net.CronetEngine
import org.chromium.net.CronetProvider
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionException
import java.util.concurrent.Executor
import java.util.concurrent.Executors

@DoNotStrip
@Keep
class HybridNitroFetch : HybridNitroFetchSpec() {
  // Generated base may expect env-less createClient.
  override fun createClient(): HybridNitroFetchClient {
    return HybridNitroFetchClient(getEngine(), ioExecutor)
  }

  override fun saveAutoPrefetchEntry(entryJson: String): Promise<Unit> =
    onPrefetchQueue { AutoPrefetcher.saveAutoPrefetchEntry(it, entryJson) }

  override fun removeFromAutoPrefetch(prefetchKey: String): Promise<Unit> =
    onPrefetchQueue { AutoPrefetcher.removeFromAutoPrefetch(it, prefetchKey) }

  override fun removeAllFromAutoprefetch(): Promise<Unit> =
    onPrefetchQueue { AutoPrefetcher.removeAllFromAutoprefetch(it) }

  override fun readAutoPrefetchQueue(): Promise<String> =
    onPrefetchQueue { AutoPrefetcher.readAutoPrefetchQueue(it) }

  private fun <T> onPrefetchQueue(task: (Context) -> CompletableFuture<T>): Promise<T> {
    val context = NitroModules.applicationContext
      ?: throw IllegalStateException("Cannot access startup prefetches - no Android Context")
    val promise = Promise<T>()
    task(context).whenComplete { result, error ->
      if (error == null) promise.resolve(result) else promise.reject((error as? CompletionException)?.cause ?: error)
    }
    return promise
  }

  companion object {
    @Volatile private var engineRef: CronetEngine? = null

    // Simpler & safer for callbacks than a pool (avoid reentrancy races in glue code).
    val ioExecutor: Executor by lazy {
      val cores = Runtime.getRuntime().availableProcessors().coerceAtLeast(2)
      Executors.newFixedThreadPool(cores) { r ->
        Thread(r, "NitroCronet-io").apply {
          isDaemon = true
          priority = Thread.NORM_PRIORITY
        }
      }
    }

    fun getEngine(): CronetEngine {
      engineRef?.let { return it }
      synchronized(this) {
        engineRef?.let { return it }

        val app = currentApplication() ?: initialApplication()
        ?: throw IllegalStateException("NitroFetch: Application not available")

        // Log available providers and prefer the Native one (avoids Play-Services DNS quirks)
        // Cronet 500+ also lists HttpEngine-Native-Provider on devices without android.net.http.HttpEngine.
        // It's disabled there and both getVersion() and createBuilder() throw, so skip disabled providers.
        val providers = CronetProvider.getAllProviders(app)
        providers.forEach { NitroLogger.i("NitroFetch", "Cronet provider: ${it.name} enabled=${it.isEnabled} v=${if (it.isEnabled) it.version else "-"}") }
        val nativeProvider = providers.firstOrNull { it.isEnabled && it.name.contains("Native", ignoreCase = true) }

        val cacheDir = File(app.cacheDir, "nitrofetch_cronet_cache").apply { mkdirs() }
        val builder = (nativeProvider?.createBuilder() ?: CronetEngine.Builder(app))
          .enableHttp2(true)
          .enableQuic(true)
          .enableBrotli(true)
          .setStoragePath(cacheDir.absolutePath)
          .enableConfiguredHttpCache()
          .setUserAgent("NitroFetch/1.0")


        // --- Optional debugging knobs (uncomment temporarily) ---
        // Enable NetLog-like tracing in NetworkService:
        // builder.setExperimentalOptions("""{"NetworkService":{"enable_network_logging":true}}""")
        //
        // Prove DNS issues by mapping a host (TESTING ONLY, remove in prod):
        // builder.setExperimentalOptions("""{"HostResolverRules":{"host_resolver_rules":"MAP httpbin.org 54.167.17.38"}}""")

        CertificatePinning.apply(builder, app)

        val engine = builder.build()
        NitroLogger.i("NitroFetch", "CronetEngine initialized. Provider=${nativeProvider?.name ?: "Default"} Cache=${cacheDir.absolutePath}")
        engineRef = engine
        return engine
      }
    }

    /**
     * Builds the engine on a background thread so the first request doesn't pay for it. [getEngine]
     * is synchronized, so a request that arrives mid-build waits for this build instead of starting
     * another. Best-effort: on failure the next [getEngine] call builds the engine and surfaces the error.
     */
    fun prewarmEngine() {
      if (engineRef != null) return
      Thread({
        try {
          getEngine()
        } catch (t: Throwable) {
          NitroLogger.w("NitroFetch", "Cronet prewarm failed", t)
        }
      }, "NitroFetch-prewarm").apply { isDaemon = true }.start()
    }

    fun shutdown() {
      synchronized(this) {
        try {
          engineRef?.shutdown()
        } catch (_: Throwable) {
          // ignore – shutdown is best-effort
        } finally {
          engineRef = null
        }
      }
    }

    private fun currentApplication(): Application? = try {
      val cls = Class.forName("android.app.ActivityThread")
      val m = cls.getMethod("currentApplication")
      m.invoke(null) as? Application
    } catch (_: Throwable) { null }

    private fun initialApplication(): Application? = try {
      val cls = Class.forName("android.app.AppGlobals")
      val m = cls.getMethod("getInitialApplication")
      m.invoke(null) as? Application
    } catch (_: Throwable) { null }
  }
}
