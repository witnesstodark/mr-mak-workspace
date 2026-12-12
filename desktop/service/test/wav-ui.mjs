// The recorder's WAV copy for Handy, in the desktop's browser engine: a WebM/Opus recording
// of a stereo 48 kHz tone becomes 16 kHz mono 16-bit PCM of the same length and loudness.
// MRMAK_HANDY_AUDIO names a speech WAV to record instead; MRMAK_HANDY_OUT saves the result.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { launchBrowser } from './browser.mjs';

const source = stripTypeScriptTypes(await readFile(new URL('../../../src/mobile/wav.ts', import.meta.url), 'utf8')).replace('export async function', 'window.wav16k = async function');
const speech = process.env.MRMAK_HANDY_AUDIO ? (await readFile(process.env.MRMAK_HANDY_AUDIO)).toString('base64') : null;
const browser = await launchBrowser({ args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage();
  await page.setContent('<!doctype html><title>wav</title>');
  await page.addScriptTag({ content: source });
  const result = await page.evaluate(async speech => {
    const context = new AudioContext({ sampleRate: 48000 }), destination = context.createMediaStreamDestination()
    let input
    if (speech) input = await context.decodeAudioData(Uint8Array.from(atob(speech), c => c.charCodeAt(0)).buffer)
    else {
      input = context.createBuffer(2, 48000 * 1.5, 48000)
      for (let channel = 0; channel < 2; channel++) input.getChannelData(channel).forEach((_, index, data) => { data[index] = 0.5 * Math.sin(2 * Math.PI * 440 * index / 48000) })
    }
    await context.resume()
    const recorder = new MediaRecorder(destination.stream, { mimeType: 'audio/webm;codecs=opus' }), chunks = []
    recorder.ondataavailable = event => chunks.push(event.data)
    const stopped = new Promise(resolve => { recorder.onstop = resolve })
    const player = context.createBufferSource(); player.buffer = input; player.connect(destination)
    recorder.start(250); player.start()
    await new Promise(resolve => { player.onended = resolve })
    recorder.stop(); await stopped
    const recorded = new Blob(chunks, { type: recorder.mimeType })
    const wav = await window.wav16k(recorded), view = new DataView(await wav.arrayBuffer())
    const text = (at, length) => String.fromCharCode(...new Uint8Array(view.buffer, at, length))
    let sum = 0; const count = (view.byteLength - 44) / 2
    for (let index = 0; index < count; index++) sum += (view.getInt16(44 + index * 2, true) / 0x7fff) ** 2
    const bytes = new Uint8Array(view.buffer); let binary = ''
    for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
    return { recordedType: recorded.type, type: wav.type, riff: text(0, 4), wave: text(8, 4), data: text(36, 4), format: view.getUint16(20, true), channels: view.getUint16(22, true), rate: view.getUint32(24, true), bits: view.getUint16(34, true), seconds: count / 16000, expected: input.duration, rms: Math.sqrt(sum / count), base64: btoa(binary) }
  }, speech);
  assert.match(result.recordedType, /^audio\/webm/);
  assert.deepEqual([result.type, result.riff, result.wave, result.data, result.format, result.channels, result.rate, result.bits], ['audio/wav', 'RIFF', 'WAVE', 'data', 1, 1, 16000, 16]);
  assert.ok(Math.abs(result.seconds - result.expected) < 0.5, `${result.seconds}s of ${result.expected}s`);
  assert.ok(result.rms > (speech ? 0.01 : 0.2), `rms ${result.rms}`);
  if (process.env.MRMAK_HANDY_OUT) await writeFile(process.env.MRMAK_HANDY_OUT, Buffer.from(result.base64, 'base64'));
  console.log('WAV conversion check passed:', JSON.stringify({ seconds: +result.seconds.toFixed(2), rms: +result.rms.toFixed(3) }));
} finally { await browser.close(); }
