import { expect, test } from 'vitest';
import { FrameGate } from '../src/helix/frame-gate.ts';

test('60/120/180 targets retain their average rate on 180Hz callbacks', () => {
  for (const fps of [60,120,180]) {
    const gate = new FrameGate(); gate.setFps(fps);
    const times = Array.from({length:1800}, (_, i) => i * 1000 / 180).filter(time => gate.consume(time));
    expect(times.length).toBe(fps * 10);
    expect(times.every((time, i) => i === 0 || time > times[i-1]!)).toBe(true);
  }
});

test('callbacks cap high targets and stalls never cause catch-up bursts', () => {
  const gate = new FrameGate(); gate.setFps(240);
  expect(Array.from({length:600}, (_,i) => i*1000/60).filter(t=>gate.consume(t))).toHaveLength(600);
  expect(gate.consume(30000)).toBe(true);
  expect(gate.consume(30000)).toBe(false);
  expect(gate.consume(30000.1)).toBe(false);
  gate.reset(); expect(gate.consume(31000)).toBe(true);
});

test('a live lower ceiling starts a fresh phase without banking the old budget', () => {
  const gate = new FrameGate(); gate.setFps(180);
  expect(gate.consume(0)).toBe(true);
  gate.setFps(30);
  const draws = Array.from({length:180},(_,i)=>(i+1)*1000/180).filter(t=>gate.consume(t));
  expect(draws).toHaveLength(30);
});
