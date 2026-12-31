import AudioToolbox
import ExpoModulesCore
import Foundation

public class T3VoiceTranscriptionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("T3VoiceTranscription")

    Function("isAppleSpeechAvailable") {
      if #available(iOS 26, *) { return AppleSpeechEngine.isAvailable }
      return false
    }

    AsyncFunction("prepareAppleSpeech") { (locale: String) async throws -> String? in
      guard #available(iOS 26, *) else { throw CocoaError(.featureUnsupported) }
      do {
        return try await AppleSpeechEngine.prepare(locale)
      } catch AppleSpeechEngine.Failure.unsupportedLocale {
        return nil
      }
    }

    AsyncFunction("transcribeWithAppleSpeech") { (uri: URL, locale: String) async throws -> String in
      guard #available(iOS 26, *) else { throw CocoaError(.featureUnsupported) }
      return try await AppleSpeechEngine.transcribe(locale, file: uri)
    }

    AsyncFunction("decodeRecording") { (uri: URL) throws -> Data in try decodeRecording(uri) }

    Function("isTinyAsrSupported") { true }
    Function("isTinyAsrInstalled") { (urls: [String]) in TinyAsr.shared.isInstalled(urls) }
    Function("tinyAsrDownloadedBytes") { Double(TinyAsr.shared.downloadedBytes) }
    Function("cancelTinyAsrDownload") { TinyAsr.shared.cancelDownload() }
    AsyncFunction("downloadTinyAsr") { (urls: [String]) async throws in
      try await TinyAsr.shared.download(urls)
    }
    AsyncFunction("removeTinyAsr") { () async throws in try await TinyAsr.shared.remove() }
    AsyncFunction("loadTinyAsr") { (urls: [String]) async throws in
      try await TinyAsr.shared.load(urls)
    }
    AsyncFunction("transcribeWithTinyAsr") { (uri: URL, urls: [String], languages: String) async throws -> String in
      try await TinyAsr.shared.transcribe(
        try decodeRecording(uri), urls: urls, languages: languages)
    }
  }
}

/// 16 kHz mono signed 16-bit audio.
private func decodeRecording(_ uri: URL) throws -> Data {
  guard uri.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
  var opened: ExtAudioFileRef?
  try check(ExtAudioFileOpenURL(uri as CFURL, &opened))
  guard let file = opened else { throw CocoaError(.fileReadCorruptFile) }
  defer { ExtAudioFileDispose(file) }
  var format = AudioStreamBasicDescription(
    mSampleRate: 16_000, mFormatID: kAudioFormatLinearPCM,
    mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
    mBytesPerPacket: 2, mFramesPerPacket: 1, mBytesPerFrame: 2,
    mChannelsPerFrame: 1, mBitsPerChannel: 16, mReserved: 0)
  let formatSize = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
  try check(ExtAudioFileSetProperty(file, kExtAudioFileProperty_ClientDataFormat, formatSize, &format))
  var pcm = Data()
  var chunk = [Int16](repeating: 0, count: 8192)
  try chunk.withUnsafeMutableBytes { bytes in
    while true {
      var frames = UInt32(bytes.count / 2)
      var buffers = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(
        mNumberChannels: 1, mDataByteSize: UInt32(bytes.count), mData: bytes.baseAddress))
      try check(ExtAudioFileRead(file, &frames, &buffers))
      if frames == 0 { break }
      let count = Int(frames) * 2
      pcm.append(contentsOf: bytes.prefix(count))
    }
  }
  guard !pcm.isEmpty else { throw CocoaError(.fileReadCorruptFile) }
  return pcm
}

private func check(_ status: OSStatus) throws {
  guard status == noErr else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
}
