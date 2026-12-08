import Foundation
import UniformTypeIdentifiers

/// Sequentially reads clipboard representations for a single gesture. Releases any pending providers, coordinators, and file handles on cancellation.
final class TerminalPasteReader: @unchecked Sendable {
  typealias Payload = [String: String]
  static let timeout: TimeInterval = 12
  private static let maxBytes = 8 * 1024 * 1024
  private static let formats: [UTType] = [.png, .jpeg, .gif, .webP]

  private enum Candidate {
    case bytes(NSItemProvider, UTType)
    case file(NSItemProvider)
    case text(NSItemProvider)
  }

  private let queue = DispatchQueue(label: "sh.sigo.terminal-paste", qos: .userInitiated)
  private let lock = NSLock()
  private var canceled = false
  private var resources: [UUID: () -> Void] = [:]

  private var isCanceled: Bool {
    lock.withLock { canceled }
  }

  func cancel() {
    let pending = lock.withLock {
      canceled = true
      let pending = resources
      resources.removeAll()
      return pending
    }
    // Provider cancellation may cross process boundaries. Invalidate the gesture synchronously first, then release resources outside the read task.
    if !pending.isEmpty {
      DispatchQueue.global(qos: .userInitiated).async {
        for release in pending.values { release() }
      }
    }
  }

  private func track(_ key: UUID, _ release: @escaping () -> Void) -> Bool {
    let tracked = lock.withLock {
      if canceled { return false }
      resources[key] = release
      return true
    }
    if !tracked { release() }
    return tracked
  }

  private func untrack(_ key: UUID) -> Bool {
    lock.withLock { resources.removeValue(forKey: key) != nil }
  }

  func read(_ providers: [NSItemProvider], finish: @escaping (Payload) -> Void) {
    let images: [Candidate] = providers.flatMap { provider in
      var candidates = Self.formats.compactMap { format -> Candidate? in
        provider.hasItemConformingToTypeIdentifier(format.identifier)
          ? .bytes(provider, format) : nil
      }
      if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
        candidates.append(.file(provider))
      }
      return candidates
    }
    let texts: [Candidate] = providers.compactMap { provider in
      provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier)
        && provider.canLoadObject(ofClass: String.self) ? .text(provider) : nil
    }
    let candidates = images + texts
    queue.async {
      self.readNext(candidates[...], failure: providers.isEmpty ? "empty" : "unsupported", finish: finish)
    }
  }

  private func readNext(
    _ remaining: ArraySlice<Candidate>,
    failure: String,
    finish: @escaping (Payload) -> Void
  ) {
    guard !isCanceled else { return }
    guard let candidate = remaining.first else {
      finish(["kind": failure])
      return
    }
    let key = UUID()
    func completed(_ payload: Payload) {
      queue.async {
        _ = self.untrack(key)
        guard !self.isCanceled else { return }
        let kind = payload["kind"] ?? "failed"
        if kind == "image" || kind == "text" {
          finish(payload)
        } else {
          let next = failure == "too-large" || kind == "unsupported" ? failure : kind
          self.readNext(remaining.dropFirst(), failure: next, finish: finish)
        }
      }
    }

    let progress: Progress
    switch candidate {
    case .bytes(let provider, let type):
      progress = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { [weak self] url, _ in
        // The system keeps this temporary file only for the duration of the callback.
        guard let self, !self.isCanceled else { return }
        completed(url.map { self.readFile($0, type: type) } ?? ["kind": "failed"])
      }
    case .file(let provider):
      progress = provider.loadObject(ofClass: URL.self) { [weak self] url, _ in
        guard let self, !self.isCanceled else { return }
        guard let url, url.isFileURL else {
          completed(["kind": "unsupported"])
          return
        }
        completed(self.readCoordinatedFile(url))
      }
    case .text(let provider):
      progress = provider.loadObject(ofClass: String.self) { value, _ in
        guard let value, !value.isEmpty else {
          completed(["kind": "failed"])
          return
        }
        completed(value.utf8.count <= Self.maxBytes
          ? ["kind": "text", "text": value]
          : ["kind": "too-large"])
      }
    }
    _ = track(key) { progress.cancel() }
  }

  private func readCoordinatedFile(_ url: URL) -> Payload {
    let scoped = url.startAccessingSecurityScopedResource()
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }

    let coordinator = NSFileCoordinator(filePresenter: nil)
    let key = UUID()
    guard track(key, { coordinator.cancel() }) else { return ["kind": "failed"] }
    defer { _ = untrack(key) }

    var error: NSError?
    var payload: Payload = ["kind": "failed"]
    coordinator.coordinate(readingItemAt: url, options: .withoutChanges, error: &error) { coordinated in
      payload = readFile(coordinated, type: nil)
    }
    guard error != nil else { return payload }
    // Plain readable file URLs may lack a coordination service. Keep the direct read fallback, while security-scoped URLs still require coordination.
    return scoped ? ["kind": "failed"] : readFile(url, type: nil)
  }

  private func readFile(_ url: URL, type: UTType?) -> Payload {
    guard !isCanceled else { return ["kind": "failed"] }
    do {
      let metadata = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
      guard metadata.isRegularFile == true else { return ["kind": "failed"] }
      if let size = metadata.fileSize, size > Self.maxBytes { return ["kind": "too-large"] }

      let handle = try FileHandle(forReadingFrom: url)
      let key = UUID()
      guard track(key, { try? handle.close() }) else { return ["kind": "failed"] }
      defer { if untrack(key) { try? handle.close() } }

      var data = Data()
      while !isCanceled {
        let count = min(32 * 1024, Self.maxBytes + 1 - data.count)
        guard let block = try handle.read(upToCount: count), !block.isEmpty else { break }
        data.append(block)
        if data.count > Self.maxBytes { return ["kind": "too-large"] }
      }
      guard !isCanceled else { return ["kind": "failed"] }
      let detected = Self.formats.first { Self.hasImageHeader(data, type: $0) }
      guard let detected, let mime = detected.preferredMIMEType else {
        return ["kind": type == nil ? "unsupported" : "failed"]
      }
      if let type, type != detected { return ["kind": "failed"] }
      return ["kind": "image", "type": mime, "data": data.base64EncodedString()]
    } catch {
      return ["kind": "failed"]
    }
  }

  private static func hasImageHeader(_ data: Data, type: UTType) -> Bool {
    switch type {
    case .png: return data.starts(with: [137, 80, 78, 71, 13, 10, 26, 10])
    case .jpeg: return data.starts(with: [255, 216, 255])
    case .gif: return data.starts(with: "GIF87a".utf8) || data.starts(with: "GIF89a".utf8)
    case .webP: return data.starts(with: "RIFF".utf8) && data.dropFirst(8).starts(with: "WEBP".utf8)
    default: return false
    }
  }
}
