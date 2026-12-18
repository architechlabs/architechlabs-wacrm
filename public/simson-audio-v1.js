// simson.pcm.v1: 160 signed little-endian samples per 20 ms.
// Keep the fractional sample position between render quanta (including 44.1 kHz).
class SimsonAudio extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new DataView(new ArrayBuffer(320));
    this.index = this.sum = this.phase = 0;
    this.ring = new Float32Array(160 * 6);
    this.head = this.count = this.cursor = 0;
    // Prime with 60 ms on startup to absorb the first uneven packets.
    // Recover later gaps with only 40 ms of audio.
    this.prime = 480;
    this.playing = false;
    this.catchUp = false;
    this.port.onmessage = ({ data }) => {
      if (data.byteLength !== 320) return;
      const pcm = new DataView(data);
      const size = this.ring.length;
      // A delayed TCP burst must never turn into seconds of delayed speech.
      if (this.count + 160 > size) {
        this.head = (this.head + this.count - 320) % size;
        this.count = 320;
        this.cursor = 0;
      }
      for (let i = 0; i < 160; i++) {
        this.ring[(this.head + this.count++) % size] =
          pcm.getInt16(2 * i, true) / 32768;
      }
    };
  }

  process(inputs, outputs) {
    const input = inputs[0][0];
    const output = outputs[0][0];
    if (!this.playing && this.count >= this.prime) {
      this.playing = true;
      this.prime = 320;
    }
    // A burst can leave playback permanently behind even if the queue
    // never overflows. Gently drain excess lead, preserving the mic clock.
    if (this.count > 480) this.catchUp = true;
    if (this.count <= 320) this.catchUp = false;
    const playbackRate = this.catchUp ? 8160 : 8000;
    for (let i = 0; i < output.length; i++) {
      const x = input ? input[i] : 0;
      const weight = Math.min(8000, sampleRate - this.phase);
      this.sum += weight * x;
      this.phase += 8000;
      if (this.phase >= sampleRate) {
        const value = Math.round((this.sum * 32768) / sampleRate);
        this.frame.setInt16(
          2 * this.index++,
          Math.max(-32768, Math.min(32767, value)),
          true
        );
        this.phase -= sampleRate;
        this.sum = this.phase * x;
        if (this.index === 160) {
          const pcm = this.frame.buffer;
          this.port.postMessage({ pcm, time: currentTime + i / sampleRate }, [
            pcm,
          ]);
          this.frame = new DataView(new ArrayBuffer(320));
          this.index = 0;
        }
      }
      if (!this.playing) continue;
      const next = (this.head + 1) % this.ring.length;
      const first = this.ring[this.head];
      output[i] =
        first + ((this.ring[next] - first) * this.cursor) / sampleRate;
      this.cursor += playbackRate;
      if (this.cursor >= sampleRate) {
        this.cursor -= sampleRate;
        this.head = next;
        if (--this.count < 2) this.playing = false;
      }
    }
    return true;
  }
}
registerProcessor('simson-audio', SimsonAudio);
