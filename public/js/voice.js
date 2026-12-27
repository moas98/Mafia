/**
 * Voice messages: record in either chat, send over the game socket, play in a bubble.
 */
class VoiceMessages {
    constructor() {
        this.maxSeconds = 30;
        this.session = null; // the recording in progress
        this.playing = null; // only one message plays at a time

        document.querySelectorAll('.chat-input-container').forEach(bar => {
            const chatType = bar.dataset.chat;
            bar.querySelector('.btn-mic').addEventListener('click', () => this.start(bar, chatType));
            bar.querySelector('.rec-cancel').addEventListener('click', () => this.stop(false));
            bar.querySelector('.rec-send').addEventListener('click', () => this.stop(true));
        });
        // A locked phone or hidden tab should never keep the microphone open
        document.addEventListener('visibilitychange', () => { if (document.hidden) this.stop(false); });
    }

    get supported() {
        return !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
    }

    /** MP4 first: every current browser, including older iPhones, can play it */
    pickType() {
        return ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg']
            .find(type => MediaRecorder.isTypeSupported(type)) || '';
    }

    async start(bar, chatType) {
        if (this.session) return;
        if (!this.supported) {
            uiManager.toast(t('This browser cannot record voice messages'), 'error');
            return;
        }
        const session = { bar, chatType, chunks: [], cancelled: false };
        this.session = session;
        this.pause();

        try {
            // In a call, reuse its microphone: iPhones silence the call if it is opened twice
            session.stream = videoCall.cloneMic() || await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true }
            });
        } catch (error) {
            this.session = null;
            uiManager.toast(error.name === 'NotAllowedError'
                ? t('Allow microphone access in your browser to send voice messages')
                : t('No microphone found'), 'error', 5000);
            return;
        }
        // Chat may have closed while the permission prompt was open
        if (session.cancelled) {
            session.stream.getTracks().forEach(track => track.stop());
            return;
        }

        try {
            const mimeType = this.pickType();
            try {
                session.recorder = new MediaRecorder(session.stream, { ...(mimeType && { mimeType }), audioBitsPerSecond: 32000 });
            } catch (e) {
                session.recorder = new MediaRecorder(session.stream);
            }
            session.recorder.ondataavailable = (e) => { if (e.data.size) session.chunks.push(e.data); };
            session.recorder.onstop = () => this.finish(session);
            session.recorder.start();
        } catch (error) {
            session.stream.getTracks().forEach(track => track.stop());
            this.session = null;
            uiManager.toast(t('Could not start recording'), 'error');
            return;
        }

        session.startedAt = performance.now();
        bar.classList.add('recording');
        bar.querySelector('.rec-send').focus({ preventScroll: true });
        const time = bar.querySelector('.rec-time');
        const tick = () => {
            const seconds = (performance.now() - session.startedAt) / 1000;
            time.textContent = `${this.format(seconds)} / ${this.format(this.maxSeconds)}`;
            if (seconds >= this.maxSeconds) this.stop(true);
        };
        tick();
        session.timer = setInterval(tick, 200);
    }

    stop(send) {
        const session = this.session;
        if (!session) return;
        this.session = null;
        session.cancelled = !send;
        clearInterval(session.timer);
        session.bar.classList.remove('recording');
        if (!session.recorder) return; // still waiting for permission
        session.seconds = Math.min(this.maxSeconds, (performance.now() - session.startedAt) / 1000);
        if (session.recorder.state !== 'inactive') session.recorder.stop();
    }

    finish(session) {
        session.stream.getTracks().forEach(track => track.stop());
        if (this.session === session) this.stop(false); // microphone was unplugged
        if (session.cancelled) return;
        if (session.seconds < 0.7) {
            uiManager.toast(t('Too short. Tap the mic, speak, then tap send.'));
            return;
        }
        const type = (session.recorder.mimeType || 'audio/webm').split(';')[0];
        const reader = new FileReader();
        reader.onload = () => {
            if (!socketClient.connected || !gameState.roomCode) {
                uiManager.toast(t('Not connected. Voice message was not sent.'), 'error');
                return;
            }
            socketClient.send('chat-message', {
                roomCode: gameState.roomCode,
                chatType: session.chatType,
                audio: reader.result,
                duration: Math.round(session.seconds * 10) / 10
            });
        };
        reader.readAsDataURL(new Blob(session.chunks, { type }));
    }

    format(seconds) {
        const s = Math.max(0, Math.floor(seconds));
        return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }

    pause() {
        if (this.playing) this.playing.pause();
    }

    createPlayer(src, duration, authorName) {
        const el = document.createElement('div');
        el.className = 'voice';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'voice-play';
        const icon = document.createElement('span');
        icon.className = 'material-icons';
        icon.setAttribute('aria-hidden', 'true');
        button.appendChild(icon);
        const track = document.createElement('div');
        track.className = 'voice-track';
        const fill = document.createElement('div');
        fill.className = 'voice-fill';
        track.appendChild(fill);
        const time = document.createElement('span');
        time.className = 'voice-time';
        el.append(button, track, time);

        const audio = new Audio();
        audio.preload = 'metadata';
        audio.src = src;
        const update = () => {
            const active = !audio.paused || audio.currentTime > 0;
            // Recorded files often report no duration, so use the one sent with the message
            fill.style.transform = `scaleX(${duration ? Math.min(1, audio.currentTime / duration) : 0})`;
            time.textContent = this.format(active ? audio.currentTime : Math.max(1, duration));
            icon.textContent = audio.paused ? 'play_arrow' : 'pause';
            button.setAttribute('aria-label', audio.paused
                ? t('Play voice message from {name}', { name: authorName })
                : t('Pause voice message from {name}', { name: authorName }));
        };
        button.addEventListener('click', () => {
            if (!audio.paused) return audio.pause();
            this.pause();
            this.playing = audio;
            audio.play().catch(() => uiManager.toast(t('This browser cannot play that voice message'), 'error'));
        });
        ['play', 'pause', 'timeupdate'].forEach(event => audio.addEventListener(event, update));
        audio.addEventListener('ended', () => { audio.currentTime = 0; update(); });
        update();
        return el;
    }
}

const voiceMessages = new VoiceMessages();
