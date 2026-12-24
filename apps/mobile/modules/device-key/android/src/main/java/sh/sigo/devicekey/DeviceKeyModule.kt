package sh.sigo.devicekey

import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec

// Device key: P-256 private key is generated and signs inside Android Keystore (StrongBox when available, otherwise TEE);
// private key material never enters the app process. Each alias maps 1:1 to a scoped alias on the JS side.

internal class DeviceKeyException(message: String, cause: Throwable? = null) :
  CodedException("Device key operation failed: $message", cause)

class DeviceKeyModule : Module() {
  /** Serialize "find or create" so concurrent calls with the same alias never generate two keys. */
  private val lock = Any()

  private val keyStore: KeyStore by lazy { KeyStore.getInstance(PROVIDER).apply { load(null) } }

  override fun definition() = ModuleDefinition {
    Name("SigoDeviceKey")

    AsyncFunction("getKey") { alias: String ->
      synchronized(lock) { find(alias)?.let(::describe) }
    }

    AsyncFunction("getOrCreateKey") { alias: String ->
      synchronized(lock) { describe(find(alias) ?: create(alias)) }
    }

    AsyncFunction("deleteKey") { alias: String ->
      synchronized(lock) { keyStore.deleteEntry(alias) }
    }

    AsyncFunction("sign") { alias: String, message: String ->
      val entry = synchronized(lock) { find(alias) } ?: throw DeviceKeyException("missing key")
      val bytes = try {
        Base64.decode(message, Base64.DEFAULT)
      } catch (error: IllegalArgumentException) {
        throw DeviceKeyException("invalid message", error)
      }
      val signature = Signature.getInstance("SHA256withECDSA").run {
        initSign(entry.privateKey)
        update(bytes)
        sign()
      }
      Base64.encodeToString(signature, Base64.NO_WRAP)
    }
  }

  private fun find(alias: String): KeyStore.PrivateKeyEntry? =
    keyStore.getEntry(alias, null) as? KeyStore.PrivateKeyEntry

  private fun create(alias: String): KeyStore.PrivateKeyEntry {
    val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
    val strongBox = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
      context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
    try {
      generate(alias, strongBox)
    } catch (error: StrongBoxUnavailableException) {
      // StrongBox was advertised but allocation failed this time: fall back to TEE, still a non-exportable Keystore key.
      generate(alias, false)
    }
    return find(alias) ?: throw DeviceKeyException("key was not stored")
  }

  private fun generate(alias: String, strongBox: Boolean) {
    val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
      .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
      .setDigests(KeyProperties.DIGEST_SHA256)
      .apply { if (strongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) setIsStrongBoxBacked(true) }
      .build()
    KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, PROVIDER).run {
      initialize(spec)
      generateKeyPair()
    }
  }

  /** Public key (uncompressed point), protection level, and whether the private key can be extracted in encoded form. */
  private fun describe(entry: KeyStore.PrivateKeyEntry): Map<String, Any> {
    val publicKey = entry.certificate.publicKey as? ECPublicKey
      ?: throw DeviceKeyException("not an EC key")
    val point = byteArrayOf(0x04) + fixed(publicKey.w.affineX) + fixed(publicKey.w.affineY)
    return mapOf(
      "publicKey" to Base64.encodeToString(point, Base64.NO_WRAP),
      "level" to level(entry),
      "privateKeyExportable" to (entry.privateKey.encoded != null),
    )
  }

  private fun level(entry: KeyStore.PrivateKeyEntry): String {
    val info = KeyFactory.getInstance(entry.privateKey.algorithm, PROVIDER)
      .getKeySpec(entry.privateKey, KeyInfo::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      return when (info.securityLevel) {
        KeyProperties.SECURITY_LEVEL_STRONGBOX -> "strongBox"
        KeyProperties.SECURITY_LEVEL_SOFTWARE -> "software"
        else -> "trustedEnvironment"
      }
    }
    @Suppress("DEPRECATION")
    return if (info.isInsideSecureHardware) "trustedEnvironment" else "software"
  }

  private fun fixed(value: BigInteger): ByteArray {
    val bytes = value.toByteArray().dropWhile { it == 0.toByte() }.toByteArray()
    if (bytes.size > 32) throw DeviceKeyException("invalid public key")
    return ByteArray(32 - bytes.size) + bytes
  }

  private companion object {
    const val PROVIDER = "AndroidKeyStore"
  }
}
