import Foundation
import TinyAsrC

/// Telegram's TinyASR on this device: downloads its model files and transcribes recordings with
/// them. Compiled into both mobile apps, which drive it from
/// packages/client-runtime/src/voice-input/nativeTinyAsr.ts.
final class TinyAsr: @unchecked Sendable {
  static let shared = TinyAsr()

  /// The loaded model holds about 100 MB.
  private static let unloadAfter: TimeInterval = 5 * 60

  /// Guards `task`, `cancelled` and `finishedBytes`.
  private let lock = NSLock()
  private var task: URLSessionDownloadTask?
  private var cancelled = false
  private var finishedBytes: Int64 = 0

  /// Runs one step at a time and owns `engine` and `uses`.
  private let queue = DispatchQueue(label: "com.t3tools.tinyasr", qos: .userInitiated)
  private var engine: OpaquePointer?
  private var uses = 0

  private var directory: URL {
    URL.applicationSupportDirectory.appending(path: "tinyasr", directoryHint: .isDirectory)
  }

  /// The URL names the model's revision, so another revision is another file.
  private func file(_ url: String) -> URL {
    directory.appending(path: (URL(string: url)?.path() ?? url).replacing("/", with: "_"))
  }

  func isInstalled(_ urls: [String]) -> Bool {
    urls.allSatisfy { FileManager.default.fileExists(atPath: file($0).path) }
  }

  var downloadedBytes: Int64 {
    lock.withLock { finishedBytes + (task?.countOfBytesReceived ?? 0) }
  }

  func cancelDownload() {
    lock.withLock {
      cancelled = true
      task?.cancel()
    }
  }

  /// Files that arrived before a failure are kept for the next attempt.
  func download(_ urls: [String]) async throws {
    lock.withLock {
      task = nil
      cancelled = false
      finishedBytes = 0
    }
    var folder = directory
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try folder.setResourceValues(values)
    for url in urls {
      let target = file(url)
      if !FileManager.default.fileExists(atPath: target.path) { try await fetch(url, to: target) }
      let size = try target.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
      lock.withLock {
        task = nil
        finishedBytes += Int64(size)
      }
    }
    if lock.withLock({ cancelled }) { throw CancellationError() }
    try await load(urls)
  }

  private func fetch(_ address: String, to target: URL) async throws {
    guard let url = URL(string: address) else { throw URLError(.badURL) }
    try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
      let task = URLSession.shared.downloadTask(with: url) { arrived, response, error in
        done.resume(with: Result {
          guard let arrived, (response as? HTTPURLResponse)?.statusCode == 200 else {
            throw error ?? URLError(.badServerResponse)
          }
          // The arrived file is gone once this handler returns.
          try FileManager.default.moveItem(at: arrived, to: target)
        })
      }
      lock.withLock {
        self.task = task
        task.resume()
        if cancelled { task.cancel() }
      }
    }
  }

  func remove() async throws {
    try await run {
      self.unload()
      if FileManager.default.fileExists(atPath: self.directory.path) {
        try FileManager.default.removeItem(at: self.directory)
      }
    }
  }

  func load(_ urls: [String]) async throws {
    try await run {
      _ = try self.loaded(urls)
      self.scheduleUnload()
    }
  }

  /// `pcm` is 16 kHz mono signed 16-bit audio.
  func transcribe(_ pcm: Data, urls: [String], languages: String) async throws -> String {
    try await run {
      let engine = try self.loaded(urls)
      defer { self.scheduleUnload() }
      let samples = pcm.withUnsafeBytes { bytes in
        bytes.bindMemory(to: Int16.self).map { Float($0) / 32768 }
      }
      guard let text = t3_tinyasr_transcribe(engine, samples, samples.count, languages, "") else {
        throw CocoaError(.coderInvalidValue)
      }
      defer { t3_tinyasr_text_free(text) }
      return String(cString: text)
    }
  }

  private func run<T>(_ work: @escaping () throws -> T) async throws -> T {
    try await withCheckedThrowingContinuation { done in
      queue.async { done.resume(with: Result(catching: work)) }
    }
  }

  private func loaded(_ urls: [String]) throws -> OpaquePointer {
    if let engine { return engine }
    let files = try urls.map { try Data(contentsOf: file($0), options: .mappedIfSafe) }
    let threads = UInt32(min(4, max(1, ProcessInfo.processInfo.activeProcessorCount / 2)))
    engine = files[0].withUnsafeBytes { asr in
      files[1].withUnsafeBytes { vad in
        files[2].withUnsafeBytes { lid in
          t3_tinyasr_load(
            asr.bindMemory(to: UInt8.self).baseAddress, asr.count,
            vad.bindMemory(to: UInt8.self).baseAddress, vad.count,
            lid.bindMemory(to: UInt8.self).baseAddress, lid.count, threads)
        }
      }
    }
    guard let engine else {
      // Damaged files: only a new download helps.
      for url in urls { try? FileManager.default.removeItem(at: file(url)) }
      throw CocoaError(.fileReadCorruptFile)
    }
    return engine
  }

  private func unload() {
    if let engine { t3_tinyasr_free(engine) }
    engine = nil
  }

  private func scheduleUnload() {
    uses += 1
    let use = uses
    queue.asyncAfter(deadline: .now() + Self.unloadAfter) {
      if self.uses == use { self.unload() }
    }
  }
}
