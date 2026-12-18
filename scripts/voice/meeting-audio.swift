import Foundation
import ScreenCaptureKit
import CoreMedia
import CoreAudio

@available(macOS 13.0, *)
final class Output: NSObject, SCStreamOutput, SCStreamDelegate {
    private var ready = false

    func started() {
        FileHandle.standardOutput.write(Data("ready".utf8))
        ready = true
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        exit(1)
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer,
                of type: SCStreamOutputType) {
        guard ready, type == .audio, sample.isValid, sample.numSamples > 0 else { return }
        guard let format = sample.formatDescription?.audioStreamBasicDescription,
              format.mFormatID == kAudioFormatLinearPCM,
              format.mFormatFlags & kAudioFormatFlagIsFloat != 0,
              format.mBitsPerChannel == 32, format.mChannelsPerFrame == 1,
              format.mSampleRate == 16000, let block = sample.dataBuffer else { exit(1) }
        let count = sample.numSamples * MemoryLayout<Float>.size
        var data = Data(count: count)
        let result = data.withUnsafeMutableBytes { bytes in
            CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: count, destination: bytes.baseAddress!)
        }
        guard result == noErr else { exit(1) }
        FileHandle.standardOutput.write(data)
    }
}

@main
struct MeetingAudio {
    static func main() async throws {
        guard #available(macOS 13.0, *) else { exit(1) }
        DispatchQueue.global().async {
            // The parent owns the pipe. Never outlive the recording window.
            _ = FileHandle.standardInput.readDataToEndOfFile()
            exit(0)
        }
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        guard let display = content.displays.first else { exit(1) }
        let filter = SCContentFilter(display: display, excludingWindows: [])
        let config = SCStreamConfiguration()
        config.capturesAudio = true
        config.excludesCurrentProcessAudio = true
        config.sampleRate = 16000
        config.channelCount = 1
        let output = Output()
        let stream = SCStream(filter: filter, configuration: config, delegate: output)
        let queue = DispatchQueue(label: "meeting.audio")
        try stream.addStreamOutput(output, type: .audio, sampleHandlerQueue: queue)
        try await stream.startCapture()
        queue.sync { output.started() }
        defer { withExtendedLifetime((stream, output)) {} }
        while true { try await Task.sleep(nanoseconds: 60_000_000_000) }
    }
}
