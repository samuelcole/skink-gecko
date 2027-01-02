/* global AudioWorkletProcessor, registerProcessor */

// This processor runs only on the composer's microphone graph, never a page's.
// Send a copy: WebAudio owns the input and reuses it on the next quantum.
class DictationCapture extends AudioWorkletProcessor {
  process(inputs) {
    const mono = inputs[0]?.[0];
    if (mono?.length) {
      const pcm = mono.slice();
      this.port.postMessage(pcm, [pcm.buffer]);
    }
    return true;
  }
}
registerProcessor("skink-dictation", DictationCapture);
