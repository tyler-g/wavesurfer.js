/**
 * PIN (wavvy WVY-2018): the recorder's FIRST draw frame never re-seats a
 * PLAYING player. The host already started that player on its transport
 * clock (setTime(anchor) + playAt(playWhen), or the rolling line on a
 * punch-in). The WebAudioPlayer currentTime setter restarts a playing player
 * at the context's NOW, so a first-frame setTime inside the transport start
 * lead threw away the future playAt(when) and ran the recording track's
 * cursor one lead ahead of the ruler for the whole take (and after Stop).
 *
 * A PAUSED player (upstream standalone continuous mode) is still seated at
 * punch-in + elapsed, and the later frames' updatePeaks cursor write is
 * unchanged.
 */
import RecordPlugin from '../plugins/record.js'

const ANCHOR = 0.09
const PUNCH = 8

function makeCtx(start: number) {
  let now = start
  const node = () => ({ connect: jest.fn(), disconnect: jest.fn() })
  return {
    sampleRate: 1000,
    get currentTime() {
      return now
    },
    set(t: number) {
      now = t
    },
    createMediaStreamSource: () => node(),
    createAnalyser: () => ({
      ...node(),
      fftSize: 2048,
      frequencyBinCount: 16,
      getFloatTimeDomainData: jest.fn(),
    }),
  }
}

function makeWs(playing: boolean, minPxPerSec = 100) {
  return {
    options: { projectDuration: 60, minPxPerSec } as any,
    isPlaying: jest.fn(() => playing),
    load: jest.fn(() => Promise.resolve()),
    setTime: jest.fn(),
    setOptions: jest.fn(),
    updatePeaks: jest.fn(),
    getWidth: () => 1000,
    getDuration: () => 60,
    getDecodedData: () => null,
  }
}

const flush = async () => {
  await Promise.resolve()
  await Promise.resolve()
}

let mics: { onDestroy: () => void }[] = []

function setup(o: { playing: boolean; ctxAt: number; minPxPerSec?: number }) {
  const ctx = makeCtx(o.ctxAt)
  const ws = makeWs(o.playing, o.minPxPerSec)
  const plugin = RecordPlugin.create({
    continuousWaveform: true,
    continuousWaveformDuration: 60,
    clipMode: true,
    expectCaptureAnchor: true,
    audioContext: ctx as any,
  })
  ;(plugin as any).wavesurfer = ws
  plugin.setPunchInPosition(PUNCH)
  plugin.setCaptureAnchor(ANCHOR)
  const mic = plugin.renderMicStream({} as MediaStream)
  mics.push(mic)
  return { ctx, ws, plugin }
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
})

afterEach(() => {
  mics.forEach((m) => m.onDestroy())
  mics = []
  jest.useRealTimers()
})

describe('RecordPlugin first draw frame (wavvy WVY-2018)', () => {
  it('never re-seats a PLAYING player inside the start lead (take from Stop / count-in)', async () => {
    const { ws } = setup({ playing: true, ctxAt: 0.02 })
    jest.advanceTimersByTime(10)
    await flush()
    expect(ws.load).toHaveBeenCalledTimes(1)
    expect(ws.setTime).not.toHaveBeenCalled()
  })

  it('never re-seats a PLAYING player past the anchor either (punch-in shape)', async () => {
    const { ws } = setup({ playing: true, ctxAt: 0.2 })
    jest.advanceTimersByTime(10)
    await flush()
    expect(ws.load).toHaveBeenCalledTimes(1)
    expect(ws.setTime).not.toHaveBeenCalled()
  })

  it('a PAUSED player is still seated at punch-in + elapsed (upstream continuous mode)', async () => {
    const a = setup({ playing: false, ctxAt: 0.02 })
    jest.advanceTimersByTime(10)
    await flush()
    expect(a.ws.setTime).toHaveBeenCalledTimes(1)
    expect(a.ws.setTime).toHaveBeenCalledWith(PUNCH)

    const b = setup({ playing: false, ctxAt: 0.14 })
    jest.advanceTimersByTime(10)
    await flush()
    expect(b.ws.setTime).toHaveBeenCalledTimes(1)
    expect(b.ws.setTime.mock.calls[0][0]).toBeCloseTo(PUNCH + 0.05, 9)
  })

  it('still derives minPxPerSec on the first frame while playing', async () => {
    const { ws } = setup({ playing: true, ctxAt: 0.02, minPxPerSec: 0 })
    jest.advanceTimersByTime(10)
    await flush()
    expect(ws.setTime).not.toHaveBeenCalled()
    expect(ws.setOptions).toHaveBeenCalledWith({ minPxPerSec: 1000 / 60 })
  })

  it('later frames keep the recorder cursor write (punch-in + anchored elapsed)', async () => {
    const { ws, ctx } = setup({ playing: true, ctxAt: 0.02 })
    jest.advanceTimersByTime(10)
    await flush()
    expect(ws.updatePeaks).not.toHaveBeenCalled()

    ctx.set(0.03) // still inside the lead: held at the punch-in
    jest.advanceTimersByTime(10)
    expect(ws.updatePeaks).toHaveBeenCalledTimes(1)
    expect(ws.updatePeaks.mock.calls[0][2]).toBe(PUNCH)

    ctx.set(0.2) // past the anchor: punch-in + (ctx − anchor)
    jest.advanceTimersByTime(10)
    expect(ws.updatePeaks).toHaveBeenCalledTimes(2)
    expect(ws.updatePeaks.mock.calls[1][2]).toBeCloseTo(PUNCH + 0.2 - ANCHOR, 9)
  })
})
