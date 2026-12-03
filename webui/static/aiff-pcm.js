/* Read uncompressed AIFF PCM for browser playback without transcoding. */
(function (root) {
    'use strict';

    function parse(buffer) {
        const view = new DataView(buffer);
        const text = (offset, length) => String.fromCharCode(...new Uint8Array(buffer, offset, length));
        if (view.byteLength >= 12 && text(0, 4) === 'RIFF' && text(8, 4) === 'WAVE') return parseWave(buffer);
        if (view.byteLength < 12 || text(0, 4) !== 'FORM' || !['AIFF', 'AIFC'].includes(text(8, 4))) {
            throw new Error('Unsupported AIFF container');
        }
        const compressedContainer = text(8, 4) === 'AIFC';
        const end = view.getUint32(4) + 8;
        if (end > view.byteLength) throw new Error('Truncated AIFF container');
        let info = null, sound = null;
        for (let offset = 12; offset + 8 <= end;) {
            const id = text(offset, 4), size = view.getUint32(offset + 4), start = offset + 8;
            if (start + size > end) throw new Error('Truncated AIFF chunk');
            if (id === 'COMM') {
                if (size < 18) throw new Error('Invalid AIFF COMM chunk');
                const exponent = view.getUint16(start + 8);
                const mantissa = view.getUint32(start + 10) * 2 ** 32 + view.getUint32(start + 14);
                const rate = (exponent & 0x8000 ? -1 : 1) * mantissa * 2 ** ((exponent & 0x7fff) - 16383 - 63);
                if (compressedContainer && size < 22) throw new Error('Invalid AIFF-C COMM chunk');
                const encoding = compressedContainer ? text(start + 18, 4) : 'NONE';
                if (!['NONE', 'twos', 'sowt'].includes(encoding)) throw new Error('Unsupported AIFF-C encoding');
                info = { channels: view.getUint16(start), frames: view.getUint32(start + 2), bits: view.getUint16(start + 6), rate, littleEndian: encoding === 'sowt' };
            } else if (id === 'SSND') {
                if (size < 8) throw new Error('Invalid AIFF SSND chunk');
                const skip = view.getUint32(start);
                if (skip > size - 8) throw new Error('Invalid AIFF sound offset');
                sound = { offset: start + 8 + skip, length: size - 8 - skip };
            }
            offset = start + size + (size & 1);
        }
        if (!info || !sound || ![8, 16, 24, 32].includes(info.bits) || info.channels < 1 || info.channels > 8 || !Number.isFinite(info.rate) || info.rate < 3000 || info.rate > 192000) {
            throw new Error('Unsupported AIFF PCM format');
        }
        const bytes = info.bits / 8, required = info.frames * info.channels * bytes;
        if (required > sound.length) throw new Error('Truncated AIFF audio');
        return { ...info, ...sound, bytes };
    }

    function parseWave(buffer) {
        const view = new DataView(buffer);
        const text = (offset, length) => String.fromCharCode(...new Uint8Array(buffer, offset, length));
        const end = view.getUint32(4, true) + 8;
        if (end > view.byteLength) throw new Error('Truncated WAV container');
        let info = null, sound = null;
        for (let offset = 12; offset + 8 <= end;) {
            const id = text(offset, 4), size = view.getUint32(offset + 4, true), start = offset + 8;
            if (start + size > end) throw new Error('Truncated WAV chunk');
            if (id === 'fmt ') {
                if (size < 16) throw new Error('Invalid WAV format chunk');
                let encoding = view.getUint16(start, true);
                if (encoding === 0xfffe) {
                    if (size < 40 || view.getUint16(start + 16, true) < 22 ||
                        view.getUint16(start + 26, true) !== 0 || view.getUint32(start + 28, true) !== 0x00100000 ||
                        view.getUint32(start + 32, true) !== 0xaa000080 || view.getUint32(start + 36, true) !== 0x719b3800) {
                        throw new Error('Unsupported WAV extensible format');
                    }
                    encoding = view.getUint16(start + 24, true);
                }
                info = { channels: view.getUint16(start + 2, true), rate: view.getUint32(start + 4, true),
                    blockAlign: view.getUint16(start + 12, true), bits: view.getUint16(start + 14, true),
                    littleEndian: true, unsigned8: encoding === 1, floating: encoding === 3 };
                if (![1, 3].includes(encoding)) throw new Error('Unsupported WAV encoding');
            } else if (id === 'data' && !sound) sound = { offset: start, length: size };
            offset = start + size + (size & 1);
        }
        if (!info || !sound || info.channels < 1 || info.channels > 8 || info.rate < 3000 || info.rate > 192000 ||
            !(info.floating ? [32, 64] : [8, 16, 24, 32]).includes(info.bits)) throw new Error('Unsupported WAV PCM format');
        const bytes = info.bits / 8;
        if (info.blockAlign !== info.channels * bytes || sound.length % info.blockAlign) throw new Error('Invalid WAV sample alignment');
        return { ...info, ...sound, bytes, frames: sound.length / info.blockAlign };
    }

    function decode(buffer, info, audioContext) {
        const result = audioContext.createBuffer(info.channels, info.frames, info.rate);
        const view = new DataView(buffer), channels = Array.from({length: info.channels}, (_, i) => result.getChannelData(i));
        let offset = info.offset;
        for (let frame = 0; frame < info.frames; frame++) {
            for (let channel = 0; channel < info.channels; channel++) {
                let sample;
                if (info.floating) sample = info.bits === 32 ? view.getFloat32(offset, true) : view.getFloat64(offset, true);
                else if (info.bits === 8) sample = info.unsigned8 ? view.getUint8(offset) - 128 : view.getInt8(offset);
                else if (info.bits === 16) sample = view.getInt16(offset, info.littleEndian);
                else if (info.bits === 24) { const a = view.getUint8(offset), b = view.getUint8(offset + 1), c = view.getUint8(offset + 2); sample = info.littleEndian ? (c << 16) | (b << 8) | a : (a << 16) | (b << 8) | c; if (sample & 0x800000) sample -= 0x1000000; }
                else sample = view.getInt32(offset, info.littleEndian);
                channels[channel][frame] = info.floating ? (Number.isFinite(sample) ? sample : 0) : sample / 2 ** (info.bits - 1);
                offset += info.bytes;
            }
        }
        return result;
    }
    class Player extends EventTarget {
        constructor(context, destination) {
            super();
            this.context = context;
            this.gain = context.createGain();
            this.gain.connect(destination || context.destination);
            this._volume = 1;
            this._time = 0;
            this._src = '';
            this._generation = 0;
            this._playToken = 0;
            this._rate = 1;
            this.paused = true;
            this.ended = false;
            this.loop = false;
            this.readyState = 0;
            this.error = null;
        }
        get src() { return this._src; }
        set src(value) {
            this.pause();
            this._generation++;
            if (this._abort) this._abort.abort();
            this._src = value;
            this.buffer = null;
            this.readyState = 0;
            this._time = 0;
            this.ended = false;
            this.error = null;
        }
        get duration() { return this.buffer ? this.buffer.duration : NaN; }
        get volume() { return this._volume; }
        set volume(value) { this._volume = Math.max(0, Math.min(1, value)); this.gain.gain.value = this._volume; }
        get playbackRate() { return this._rate; }
        set playbackRate(value) {
            if (!Number.isFinite(value) || value <= 0) return;
            if (!this.paused) { this._time = this.currentTime; this._started = this.context.currentTime; this.source.playbackRate.value = value; }
            this._rate = value;
        }
        get currentTime() {
            return this.paused ? this._time : Math.min(this.duration, this._time + (this.context.currentTime - this._started) * this._rate);
        }
        set currentTime(value) {
            const playing = !this.paused;
            this.pause();
            this._time = Math.max(0, Math.min(Number(value) || 0, this.duration || 0));
            this.ended = false;
            this.dispatchEvent(new Event('timeupdate'));
            if (playing) this.play();
        }
        fastSeek(value) { this.currentTime = value; }
        async load() {
            const generation = ++this._generation;
            const controller = this._abort = new AbortController();
            this.dispatchEvent(new Event('loadstart'));
            try {
                const response = await fetch(this._src, {signal: controller.signal});
                if (!response.ok) throw new Error(`Audio request failed (${response.status})`);
                const input = await response.arrayBuffer();
                if (generation !== this._generation) return;
                this.buffer = decode(input, parse(input), this.context);
                this.readyState = 4;
                this.dispatchEvent(new Event('loadedmetadata'));
                this.dispatchEvent(new Event('canplay'));
            } catch (error) {
                if (generation !== this._generation || error.name === 'AbortError') return;
                this.error = {code: 3, message: error.message};
                this.dispatchEvent(new Event('error'));
            }
        }
        async play() {
            if (!this.buffer) throw new Error('Audio is not ready');
            if (!this.paused) return;
            const token = ++this._playToken;
            await this.context.resume();
            if (token !== this._playToken || !this.buffer) return;
            if (this._time >= this.duration) this._time = 0;
            const source = this.context.createBufferSource();
            source.buffer = this.buffer;
            source.playbackRate.value = this._rate;
            source.connect(this.gain);
            this.source = source;
            this._started = this.context.currentTime;
            this.paused = false;
            this.ended = false;
            source.onended = () => {
                if (this.source !== source) return;
                this.source = null;
                source.disconnect();
                this.paused = true;
                clearInterval(this._timer);
                if (this.loop) { this._time = 0; this.play(); return; }
                this._time = this.duration;
                this.ended = true;
                this.dispatchEvent(new Event('timeupdate'));
                this.dispatchEvent(new Event('ended'));
            };
            source.start(0, this._time);
            this._timer = setInterval(() => this.dispatchEvent(new Event('timeupdate')), 250);
            this.dispatchEvent(new Event('play'));
            this.dispatchEvent(new Event('playing'));
        }
        pause() {
            this._playToken++;
            if (this.paused) return;
            this._time = this.currentTime;
            this.paused = true;
            clearInterval(this._timer);
            const source = this.source;
            this.source = null;
            if (source) { source.onended = null; source.stop(); source.disconnect(); }
            this.dispatchEvent(new Event('pause'));
        }
        dispose() { this.src = ''; this.gain.disconnect(); }
    }
    root.SoulSyncAiff = { parse, decode, Player };
})(globalThis);
