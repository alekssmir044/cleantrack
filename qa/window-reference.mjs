import { strict as assert } from "node:assert";
const sr = 44100, wnd = 343980, overlap = 85995, hop = wnd - overlap;
function verify(n) {
  const x = Float32Array.from({ length:n },(_,i)=>Math.sin(i*.039)+.4*Math.cos(i*.003));
  const recovered = new Float32Array(n), sum = new Float32Array(n);
  let count = 0;
  for(let start = 0;start<n;start+=hop) {
    ++count;
    const valid = Math.min(wnd,n-start), last = start+valid===n;
    for(let i=0;i<valid;i++){
      const left = start>0 ? Math.min(1, i / overlap) : 1;
      const right = last ? 1 : Math.min(1, (wnd-i) / overlap);
      const w = Math.min(left,right);
      recovered[start+i] += x[start+i]*w;
      sum[start+i]+=w;
    }
    if(last) break;
  }
  let maxErr=0, minWeight=2;
  for(let i=0;i<n;++i){
    assert(sum[i]>0);
    minWeight=Math.min(minWeight,sum[i]);
    maxErr=Math.max(maxErr, Math.abs(x[i]-recovered[i]/sum[i]));
  }
  assert(maxErr<1e-6);
  assert.equal(count,1+Math.ceil(Math.max(0,n-wnd)/hop));
  console.log({n, count, maxErr, minWeight});
}
for(const n of [1,2, 88200, hop, wnd-1,wnd,wnd+1, 2*hop, wnd+hop+1, sr*12, sr*240]) verify(n);
