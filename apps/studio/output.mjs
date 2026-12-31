import { Ring } from "./adapter.mjs";
class Output extends AudioWorkletProcessor {
  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (data === "stop") {
        this.ring?.stop();
        this.done = true;
        return;
      }
      this.ring = new Ring(data);
      data.onmessage = (e) => this.ring.push(e.data);
    };
  }
  process(inputs, outputs) {
    const pair = outputs[0];
    if (this.ring && pair.length === 2) this.ring.play(pair[0], pair[1]);
    return !this.done;
  }
}
registerProcessor("mado-output", Output);
