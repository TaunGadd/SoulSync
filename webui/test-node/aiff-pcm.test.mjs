import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../static/aiff-pcm.js';

function fixture(bits, samples) {
    const bytes = bits / 8, size = 54 + samples.length * bytes;
    const b = new ArrayBuffer(size), v = new DataView(b);
    const put = (at, s) => [...s].forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)));
    put(0, 'FORM'); v.setUint32(4, size - 8); put(8, 'AIFF');
    put(12, 'COMM'); v.setUint32(16, 18); v.setUint16(20, 1); v.setUint32(22, samples.length); v.setUint16(26, bits);
    v.setUint16(28, 16398); v.setUint32(30, 0xac440000); v.setUint32(34, 0);
    put(38, 'SSND'); v.setUint32(42, 8 + samples.length * bytes);
    for (let i = 0; i < samples.length; i++) {
        let n = samples[i] >>> 0;
        for (let j = bytes - 1; j >= 0; j--) { v.setUint8(54 + i * bytes + j, n & 255); n >>>= 8; }
    }
    return b;
}

for (const bits of [8, 16, 24, 32]) {
    test(`decodes signed ${bits}-bit PCM`, () => {
        const samples = [-(2 ** (bits - 1)), 0, 2 ** (bits - 1) - 1];
        const input = fixture(bits, samples), info = globalThis.SoulSyncAiff.parse(input);
        assert.equal(info.rate, 44100);
        const context = { createBuffer: (_, frames) => { const data = new Float32Array(frames); return { data, getChannelData: () => data }; } };
        const out = globalThis.SoulSyncAiff.decode(input, info, context).data;
        assert.equal(out[0], -1); assert.equal(out[1], 0); assert.ok(out[2] > 0.99);
    });
}

test('rejects truncated audio', () => {
    const input = fixture(16, [1, 2]);
    new DataView(input).setUint32(22, 3);
    assert.throws(() => globalThis.SoulSyncAiff.parse(input), /Truncated AIFF audio/);
});

test('decodes little-endian AIFF-C PCM', () => {
    const b = new ArrayBuffer(60), v = new DataView(b);
    const put = (at, s) => [...s].forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)));
    put(0, 'FORM'); v.setUint32(4, 52); put(8, 'AIFC'); put(12, 'COMM'); v.setUint32(16, 22);
    v.setUint16(20, 1); v.setUint32(22, 1); v.setUint16(26, 16); v.setUint16(28, 16398); v.setUint32(30, 0xac440000);
    put(38, 'sowt'); put(42, 'SSND'); v.setUint32(46, 10); v.setUint16(58, 0x8000, true);
    const info = globalThis.SoulSyncAiff.parse(b);
    const context = { createBuffer: () => { const data = new Float32Array(1); return { data, getChannelData: () => data }; } };
    assert.equal(globalThis.SoulSyncAiff.decode(b, info, context).data[0], -1);
});

test('decodes unsigned 8-bit WAV samples', () => {
    const b = new ArrayBuffer(48), v = new DataView(b);
    const put = (at, s) => [...s].forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)));
    put(0, 'RIFF'); v.setUint32(4, 40, true); put(8, 'WAVE'); put(12, 'fmt '); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 44100, true); v.setUint32(28, 44100, true);
    v.setUint16(32, 1, true); v.setUint16(34, 8, true); put(36, 'data'); v.setUint32(40, 4, true);
    [0, 128, 255, 128].forEach((n, i) => v.setUint8(44 + i, n));
    const context = { createBuffer: (_, frames) => { const data = new Float32Array(frames); return { data, getChannelData: () => data }; } };
    const out = globalThis.SoulSyncAiff.decode(b, globalThis.SoulSyncAiff.parse(b), context).data;
    assert.deepEqual([...out], [-1, 0, 127 / 128, 0]);
});

test('decodes floating point WAV samples', () => {
    const b = new ArrayBuffer(48), v = new DataView(b);
    const put = (at, s) => [...s].forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)));
    put(0, 'RIFF'); v.setUint32(4, 40, true); put(8, 'WAVE'); put(12, 'fmt '); v.setUint32(16, 16, true);
    v.setUint16(20, 3, true); v.setUint16(22, 1, true); v.setUint32(24, 44100, true); v.setUint32(28, 176400, true);
    v.setUint16(32, 4, true); v.setUint16(34, 32, true); put(36, 'data'); v.setUint32(40, 4, true); v.setFloat32(44, -0.5, true);
    const context = { createBuffer: () => { const data = new Float32Array(1); return { data, getChannelData: () => data }; } };
    assert.equal(globalThis.SoulSyncAiff.decode(b, globalThis.SoulSyncAiff.parse(b), context).data[0], -0.5);
});

test('player pause, seek and speed preserve position', async () => {
    const sources = [];
    const context = {
        currentTime: 0, destination: {}, resume: async () => {},
        createGain: () => ({gain: {value: 1}, connect() {}, disconnect() {}}),
        createBufferSource: () => {
            const s = {playbackRate: {value: 1}, connect() {}, disconnect() {}, start() {}, stop() {}};
            sources.push(s); return s;
        },
    };
    const p = new globalThis.SoulSyncAiff.Player(context);
    p.buffer = {duration: 30};
    await p.play(); context.currentTime = 2;
    assert.equal(p.currentTime, 2);
    p.playbackRate = 2; context.currentTime = 3;
    assert.equal(p.currentTime, 4);
    p.pause(); context.currentTime = 5;
    assert.equal(p.currentTime, 4);
    p.currentTime = 12;
    await p.play(); context.currentTime = 6;
    assert.equal(p.currentTime, 14);
    assert.equal(sources.at(-1).playbackRate.value, 2);
    p.dispose();
});

test('pause cancels a pending context resume', async () => {
    let resume;
    const context = { destination: {}, resume: () => new Promise(r => { resume = r; }),
        createGain: () => ({gain: {value: 1}, connect() {}, disconnect() {}}),
        createBufferSource: () => { throw new Error('must not start'); } };
    const p = new globalThis.SoulSyncAiff.Player(context);
    p.buffer = {duration: 2};
    const pending = p.play(); p.pause(); resume(); await pending;
    assert.equal(p.paused, true);
    p.dispose();
});

test('a replaced source cannot finish loading into the new player', async () => {
    let finish;
    const originalFetch = globalThis.fetch;
    const context = { destination: {}, createGain: () => ({gain: {value: 1}, connect() {}, disconnect() {}}) };
    const p = new globalThis.SoulSyncAiff.Player(context);
    try {
        globalThis.fetch = () => new Promise(resolve => { finish = resolve; });
        p.src = '/first.aiff';
        const pending = p.load();
        p.src = '/second.aiff';
        finish({ok: true, arrayBuffer: async () => fixture(16, [1])});
        await pending;
        assert.equal(p.src, '/second.aiff');
        assert.equal(p.buffer, null);
        assert.equal(p.readyState, 0);
    } finally { globalThis.fetch = originalFetch; p.dispose(); }
});
