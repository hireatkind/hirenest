import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitCharge, splitCommercial, validateCommercial, readCommercial } from '../src/lib/vendorCommercials.ts';
const config = (extra={}) => ({version:1,mode:'percentage',charge:'8.33',vendorPercent:'50',gstPercent:'18',tax:'exclusive',...extra});
test('8.33 percent retains 4.165 percent shares', () => {
  assert.deepEqual(splitCharge(config()), {vendor:'4.165',hirenest:'4.165'});
  assert.deepEqual(splitCommercial(config(), '1000000'), {net:8330000n,gst:1499400n,gross:9829400n,vendor:4165000n,hirenest:4165000n});
});
test('16000 fixed splits to 8000 and GST reconciles', () => {
  const result=splitCommercial(config({mode:'fixed',charge:'16000'}));
  assert.equal(result.vendor,800000n); assert.equal(result.hirenest,800000n);
  assert.equal(result.gst,288000n); assert.equal(result.gross,1888000n);
});
test('GST inclusive revenue is net of tax and rounding reconciles', () => {
  for (const charge of ['16000','8000','0.01','0.03']) {
    const result=splitCommercial(config({mode:'fixed',charge,tax:'inclusive'}));
    assert.equal(result.vendor+result.hirenest,result.net);
    assert.equal(result.net+result.gst,result.gross);
    assert.equal(result.gross,BigInt(Math.round(Number(charge)*100)));
  }
});
test('malformed commercial amounts are rejected', () => {
  for (const charge of ['-1','NaN','Infinity','1e3','']) assert.throws(()=>validateCommercial(config({charge})));
  assert.throws(()=>validateCommercial(config({charge:'101'})));
  assert.throws(()=>validateCommercial(config({mode:'fixed',charge:'8.001'})));
  assert.equal(readCommercial('not json'),null);
  assert.equal(readCommercial(null),null);
});
test('saved quotation snapshot is unaffected by later configuration changes', () => {
  const original=config({mode:'fixed',charge:'16000'});
  const snapshot=JSON.stringify(original);
  original.charge='8000';
  assert.equal(splitCommercial(readCommercial(snapshot)).vendor,800000n);
});
