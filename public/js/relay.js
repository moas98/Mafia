/**
 * Fallback for the video call. Many phone networks block direct links between two
 * browsers. When that happens the picture (small JPEGs) and sound travel through the
 * game socket instead, which works wherever the game itself works.
 */
const RELAY_RATE = 24000; // samples per second; every browser can play this rate
const RELAY_CHUNK = 3840; // 160 ms of sound per message
const RELAY_FRAME_MS = 200;

class MediaRelay {
    /** source() returns what may be sent right now: { mic, cam, video } */
    constructor(source) {
        this.source = source;
        this.ctx = null;
        this.sending = false;
        this.samples = [];
        this.canvas = document.createElement('canvas');
    }

    /** Must run inside a tap: phones only allow sound that starts that way */
    unlock() {
        const Context = window.AudioContext || window.webkitAudioContext;
        if (!this.ctx && Context) this.ctx = new Context();
        // "interrupted" is what iPhones report after a phone call
        if (this.ctx && this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
    }

    /** Phones suspend sound when the microphone opens or a call comes in: keep asking for it back */
    wake() {
        if (!this.ctx || this.ctx.state === 'running' || Date.now() - (this.wokeAt || 0) < 1000) return;
        this.wokeAt = Date.now();
        this.ctx.resume().catch(() => {});
    }

    close() {
        this.setSending(false);
        this.ctx?.close().catch(() => {});
        this.ctx = null;
    }

    // ---------- Sending ----------

    setSending(on) {
        if (on === this.sending) return;
        this.sending = on;
        clearInterval(this.timer);
        if (on) this.timer = setInterval(() => this.tick(), RELAY_FRAME_MS);
        else this.stopMic();
    }

    tick() {
        const { mic, cam, video } = this.source();
        if (mic !== this.micTrack) {
            this.stopMic();
            if (mic) this.startMic(mic);
        }
        // A slow upload skips pictures so that sound stays on time
        if (cam && video?.videoWidth && video.readyState >= 2 && socketClient.backlog() < 40000) this.sendPicture(video);
    }

    sendPicture(video) {
        const scale = Math.min(1, 320 / Math.max(video.videoWidth, video.videoHeight));
        const width = Math.round(video.videoWidth * scale);
        const height = Math.round(video.videoHeight * scale);
        if (this.canvas.width !== width) this.canvas.width = width;
        if (this.canvas.height !== height) this.canvas.height = height;
        this.canvas.getContext('2d').drawImage(video, 0, 0, width, height);
        const [, data] = this.canvas.toDataURL('image/jpeg', 0.5).split(',');
        socketClient.sendMedia({ kind: 'video', data });
    }

    startMic(track) {
        if (!this.ctx) return;
        this.micTrack = track;
        this.input = this.ctx.createMediaStreamSource(new MediaStream([track]));
        // Older API, but the only one available in every phone browser
        this.processor = this.ctx.createScriptProcessor(4096, 1, 1);
        this.processor.onaudioprocess = (e) => this.onSound(e.inputBuffer.getChannelData(0));
        this.input.connect(this.processor);
        this.processor.connect(this.ctx.destination);
    }

    stopMic() {
        this.input?.disconnect();
        this.processor?.disconnect();
        if (this.processor) this.processor.onaudioprocess = null;
        this.input = this.processor = this.micTrack = null;
        this.samples = [];
    }

    onSound(input) {
        const step = this.ctx.sampleRate / RELAY_RATE;
        let energy = 0;
        for (let i = 0; i < input.length; i++) energy += input[i] * input[i];
        if (Math.sqrt(energy / input.length) > 0.002) this.lastVoice = Date.now();
        // Silence costs nothing
        if (Date.now() - (this.lastVoice || 0) > 800) {
            this.samples = [];
            return;
        }
        for (let at = 0; at < input.length; at += step) {
            const from = Math.floor(at);
            const to = Math.max(from + 1, Math.min(input.length, Math.floor(at + step)));
            let sum = 0;
            for (let i = from; i < to; i++) sum += input[i];
            this.samples.push(sum / (to - from));
        }
        while (this.samples.length >= RELAY_CHUNK) {
            const chunk = this.samples.splice(0, RELAY_CHUNK);
            if (socketClient.backlog() < 120000) socketClient.sendMedia({ kind: 'audio', data: MediaRelay.encode(chunk) });
        }
    }

    // ---------- Receiving ----------

    /** Queue one chunk of sound for a player; returns its loudness */
    play(peer, data) {
        const samples = MediaRelay.decode(data);
        let energy = 0;
        for (let i = 0; i < samples.length; i++) energy += samples[i] * samples[i];
        if (this.ctx && this.ctx.state === 'running') {
            const now = this.ctx.currentTime;
            if (!(peer.playAt > now)) peer.playAt = now + 0.15; // small cushion against uneven arrival
            // Too far behind after a stall: skip ahead instead of talking late forever
            if (peer.playAt < now + 1) {
                const buffer = this.ctx.createBuffer(1, samples.length, RELAY_RATE);
                buffer.getChannelData(0).set(samples);
                const node = this.ctx.createBufferSource();
                node.buffer = buffer;
                node.connect(this.ctx.destination);
                node.start(peer.playAt);
                peer.playAt += buffer.duration;
            }
        }
        return Math.sqrt(energy / samples.length);
    }

    // ---------- 8-bit mu-law, the telephone format: half the size of raw sound ----------

    static encode(samples) {
        let text = '';
        for (const value of samples) {
            const x = Math.max(-1, Math.min(1, value));
            const y = Math.sign(x) * Math.log(1 + 255 * Math.abs(x)) / Math.log(256);
            text += String.fromCharCode(Math.round((y + 1) * 127.5));
        }
        return btoa(text);
    }

    static decode(data) {
        const text = atob(data);
        const samples = new Float32Array(text.length);
        for (let i = 0; i < text.length; i++) {
            const y = text.charCodeAt(i) / 127.5 - 1;
            samples[i] = Math.sign(y) * (Math.pow(256, Math.abs(y)) - 1) / 255;
        }
        return samples;
    }
}
