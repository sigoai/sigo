import ExpoModulesCore
import Foundation
import Security

// Device key: P-256 private key is generated and signs inside the Secure Enclave; the Keychain stores only a reference to it, and the private key never leaves hardware.
// The iOS simulator lacks a Secure Enclave, so only on the simulator does it fall back to a software key in the Keychain (level = simulatorKeychain);
// on physical devices, fail immediately if the Secure Enclave is unavailable without downgrading.

internal final class DeviceKeyException: GenericException<String> {
  override var reason: String {
    "Device key operation failed: \(param)"
  }
}

public final class DeviceKeyModule: Module {
  /// Serialize "find or create" so concurrent calls with the same alias never leave two keys with the same tag in the Keychain.
  private let lock = NSLock()

  public func definition() -> ModuleDefinition {
    Name("SigoDeviceKey")

    AsyncFunction("getKey") { (alias: String) -> [String: Any]? in
      guard let key = try findPrivateKey(alias) else { return nil }
      return try describe(key)
    }

    AsyncFunction("getOrCreateKey") { (alias: String) -> [String: Any] in
      lock.lock()
      defer { lock.unlock() }
      return try describe(try findPrivateKey(alias) ?? createPrivateKey(alias))
    }

    AsyncFunction("deleteKey") { (alias: String) in
      lock.lock()
      defer { lock.unlock() }
      let query: [String: Any] = [
        kSecClass as String: kSecClassKey,
        kSecAttrApplicationTag as String: tag(alias),
        kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      ]
      let status = SecItemDelete(query as CFDictionary)
      guard status == errSecSuccess || status == errSecItemNotFound else {
        throw DeviceKeyException("keychain status \(status)")
      }
    }

    AsyncFunction("sign") { (alias: String, message: String) -> String in
      guard let data = Data(base64Encoded: message) else {
        throw DeviceKeyException("invalid message")
      }
      guard let key = try findPrivateKey(alias) else {
        throw DeviceKeyException("missing key")
      }
      var error: Unmanaged<CFError>?
      guard
        let signature = SecKeyCreateSignature(
          key, .ecdsaSignatureMessageX962SHA256, data as CFData, &error)
      else {
        throw DeviceKeyException(describe(error))
      }
      return (signature as Data).base64EncodedString()
    }
  }

  private func tag(_ alias: String) -> Data {
    Data(alias.utf8)
  }

  private func findPrivateKey(_ alias: String) throws -> SecKey? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassKey,
      kSecAttrApplicationTag as String: tag(alias),
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
      kSecReturnRef as String: true,
    ]
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let item else {
      throw DeviceKeyException("keychain status \(status)")
    }
    // kSecReturnRef always returns a SecKey for kSecClassKey.
    return (item as! SecKey)
  }

  private func createPrivateKey(_ alias: String) throws -> SecKey {
    do {
      return try createSecureEnclaveKey(alias)
    } catch {
      #if targetEnvironment(simulator)
        return try createSimulatorKey(alias)
      #else
        throw error
      #endif
    }
  }

  private func createSecureEnclaveKey(_ alias: String) throws -> SecKey {
    var error: Unmanaged<CFError>?
    guard
      let access = SecAccessControlCreateWithFlags(
        nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .privateKeyUsage, &error)
    else {
      throw DeviceKeyException(describe(error))
    }
    let attributes: [String: Any] = [
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeySizeInBits as String: 256,
      kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
      kSecPrivateKeyAttrs as String: [
        kSecAttrIsPermanent as String: true,
        kSecAttrApplicationTag as String: tag(alias),
        kSecAttrAccessControl as String: access,
      ],
    ]
    guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
      throw DeviceKeyException(describe(error))
    }
    return key
  }

  #if targetEnvironment(simulator)
    private func createSimulatorKey(_ alias: String) throws -> SecKey {
      var error: Unmanaged<CFError>?
      let attributes: [String: Any] = [
        kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
        kSecAttrKeySizeInBits as String: 256,
        kSecPrivateKeyAttrs as String: [
          kSecAttrIsPermanent as String: true,
          kSecAttrApplicationTag as String: tag(alias),
          kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ],
      ]
      guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
        throw DeviceKeyException(describe(error))
      }
      return key
    }
  #endif

  /// Public key, protection level, and result of actually attempting to export the private key.
  private func describe(_ privateKey: SecKey) throws -> [String: Any] {
    guard let publicKey = SecKeyCopyPublicKey(privateKey) else {
      throw DeviceKeyException("missing public key")
    }
    var error: Unmanaged<CFError>?
    guard let publicBytes = SecKeyCopyExternalRepresentation(publicKey, &error) else {
      throw DeviceKeyException(describe(error))
    }
    let attributes = SecKeyCopyAttributes(privateKey) as? [String: Any]
    let token = attributes?[kSecAttrTokenID as String] as? String
    let inSecureEnclave = token == (kSecAttrTokenIDSecureEnclave as String)
    let exportable = SecKeyCopyExternalRepresentation(privateKey, nil) != nil
    #if targetEnvironment(simulator)
      let fallback = "simulatorKeychain"
    #else
      let fallback = "software"
    #endif
    return [
      "publicKey": (publicBytes as Data).base64EncodedString(),
      "level": inSecureEnclave ? "secureEnclave" : fallback,
      "privateKeyExportable": exportable,
    ]
  }

  private func describe(_ error: Unmanaged<CFError>?) -> String {
    guard let error = error?.takeRetainedValue() else { return "unknown error" }
    return CFErrorCopyDescription(error) as String
  }
}
