// Runs in the QA audio rendering thread. The production player has no tap.
class OutputObserver extends AudioWorkletProcessor {
  constructor() {
    super()
    this.data=new Float32Array(2*1024)
    this.offset=0
    this.expected=-1
  }
  process(inputs,outputs) {
    const [left,right]=inputs[0]
    const len=outputs[0][0].length
    if (this.expected!==-1 && this.expected!==currentFrame) this.port.postMessage({skip:currentFrame-this.expected,frame:currentFrame})
    this.expected=currentFrame+len
    for(let i=0;i<len;i++) {
      this.data[this.offset++]=left?.[i]??0
      this.data[this.offset++]=right?.[i]??0
      if(this.offset===this.data.length) {
        this.port.postMessage({samples:this.data,frame:currentFrame},[this.data.buffer])
        this.data=new Float32Array(2*1024)
        this.offset=0
      }
    }
    return true
  }
}
registerProcessor('output-observer',OutputObserver)
