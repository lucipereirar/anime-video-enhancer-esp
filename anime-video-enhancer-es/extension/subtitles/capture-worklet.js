// AudioWorklet: mezcla a mono y envía bloques de muestras al documento offscreen.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 2048;
    this.buf = new Float32Array(this.size);
    this.n = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (input && input.length) {
      const left = input[0];
      const right = input[1];
      for (let i = 0; i < left.length; i++) {
        this.buf[this.n++] = right ? (left[i] + right[i]) / 2 : left[i];
        if (this.n === this.size) {
          this.port.postMessage(this.buf, [this.buf.buffer]);
          this.buf = new Float32Array(this.size);
          this.n = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('capture-processor', CaptureProcessor);
