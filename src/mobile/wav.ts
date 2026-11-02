// Handy reads 16 kHz mono 16-bit PCM WAV only. The browser decodes the recording (WebM, MP4
// or Ogg) and renders it at that rate into one channel, then it is written as a WAV file.
export async function wav16k(audio: Blob): Promise<Blob> {
  const context = new AudioContext()
  let decoded: AudioBuffer
  try { decoded = await context.decodeAudioData(await audio.arrayBuffer()) } finally { void context.close() }
  const rate = 16000, offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate)
  const source = offline.createBufferSource()
  source.buffer = decoded; source.connect(offline.destination); source.start()
  const samples = (await offline.startRendering()).getChannelData(0)
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2))
  const ascii = (at: number, value: string) => { for (let index = 0; index < value.length; index++) view.setUint8(at + index, value.charCodeAt(index)) }
  ascii(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); ascii(8, 'WAVE')
  ascii(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  ascii(36, 'data'); view.setUint32(40, samples.length * 2, true)
  for (let index = 0; index < samples.length; index++) view.setInt16(44 + index * 2, Math.max(-1, Math.min(1, samples[index])) * 0x7fff, true)
  return new Blob([view.buffer], { type: 'audio/wav' })
}
