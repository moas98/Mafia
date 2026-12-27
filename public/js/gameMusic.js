class GameMusic {
    constructor() {
        this.button = document.getElementById('lobby-music-toggle');
        this.enabled = true;
        this.unlocked = false;
        this.currentPhase = null;
        this.currentAudio = null;
        this.fadeTimers = new Map();
        this.volumeByPhase = { lobby: 0.2, day: 0.14, night: 0.18, end: 0.22 };
        this.tracks = new Map([
            ['lobby', this.createTrack('/audio/lobby.mp3', true)],
            ['day', this.createTrack('/audio/day.mp3', true)],
            ['night', this.createTrack('/audio/night.mp3', true)],
            ['end', this.createTrack('/audio/reveal.mp3', false)]
        ]);

        try {
            const preference = localStorage.getItem('mafia_lobby_music');
            if (preference !== null) this.enabled = preference !== 'false';
        } catch (error) {
            // Music still works when browser storage is unavailable.
        }

        this.renderButton();
        this.activationHandler = () => this.unlock();
        window.addEventListener('pointerdown', this.activationHandler, { passive: true });
        window.addEventListener('keydown', this.activationHandler);
        this.button?.addEventListener('click', () => this.toggle());
    }

    createTrack(source, loop) {
        const audio = new Audio(source);
        audio.preload = 'none';
        audio.loop = loop;
        audio.volume = 0;
        audio.addEventListener('error', () => {
            console.warn(`Music track could not be loaded: ${source}`);
        });
        audio.addEventListener('ended', () => {
            if (this.currentAudio === audio) this.currentAudio = null;
        });
        return audio;
    }

    renderButton() {
        if (!this.button) return;
        const icon = this.button.querySelector('.material-icons');
        const label = document.getElementById('lobby-music-label');
        this.button.setAttribute('aria-pressed', String(this.enabled));
        const action = this.enabled ? t('Turn music off') : t('Turn music on');
        this.button.setAttribute('aria-label', action);
        this.button.title = action;
        if (icon) icon.textContent = this.enabled ? 'music_note' : 'music_off';
        if (label) label.textContent = this.enabled ? t('Music on') : t('Music off');
    }

    placeControl(inGame) {
        const target = document.getElementById(inGame ? 'game-header-actions' : 'online-header-actions');
        if (target && this.button && this.button.parentElement !== target) {
            target.prepend(this.button);
        }
    }

    toggle() {
        this.enabled = !this.enabled;
        try {
            localStorage.setItem('mafia_lobby_music', String(this.enabled));
        } catch (error) {
            // Keep the in-session preference even when it cannot be saved.
        }
        this.renderButton();
        if (this.enabled) {
            if (this.currentPhase) this.playPhase(this.currentPhase);
        } else {
            this.stopCurrent();
        }
    }

    unlock() {
        this.unlocked = true;
        if (this.enabled && this.currentPhase && (!this.currentAudio || this.currentAudio.paused)) {
            this.playPhase(this.currentPhase);
        }
    }

    setPhase(phase) {
        this.currentPhase = this.tracks.has(phase) ? phase : null;
        if (!this.enabled || !this.currentPhase || !this.unlocked) {
            this.stopCurrent();
            return;
        }
        this.playPhase(this.currentPhase);
    }

    playPhase(phase) {
        const nextAudio = this.tracks.get(phase);
        if (!nextAudio || !this.enabled || !this.unlocked) return;
        if (this.currentAudio === nextAudio && !nextAudio.paused) return;

        const previousAudio = this.currentAudio;
        this.currentAudio = nextAudio;
        this.clearFade(nextAudio);
        nextAudio.currentTime = 0;
        nextAudio.volume = 0;

        if (previousAudio && previousAudio !== nextAudio) {
            this.fade(previousAudio, 0, 650, () => {
                previousAudio.pause();
                previousAudio.currentTime = 0;
            });
        }

        nextAudio.play().then(() => {
            if (this.currentAudio === nextAudio && this.enabled) {
                this.fade(nextAudio, this.volumeByPhase[phase], 650);
            }
        }).catch(() => {
            if (this.currentAudio === nextAudio) this.currentAudio = null;
        });
    }

    fade(audio, targetVolume, duration, onComplete) {
        this.clearFade(audio);
        const initialVolume = audio.volume;
        const startedAt = performance.now();
        const timer = window.setInterval(() => {
            const progress = Math.min(1, (performance.now() - startedAt) / duration);
            audio.volume = initialVolume + (targetVolume - initialVolume) * progress;
            if (progress === 1) {
                this.clearFade(audio);
                onComplete?.();
            }
        }, 25);
        this.fadeTimers.set(audio, timer);
    }

    clearFade(audio) {
        const timer = this.fadeTimers.get(audio);
        if (timer !== undefined) {
            window.clearInterval(timer);
            this.fadeTimers.delete(audio);
        }
    }

    stopCurrent() {
        const audio = this.currentAudio;
        if (!audio) return;
        this.currentAudio = null;
        this.fade(audio, 0, 450, () => {
            audio.pause();
            audio.currentTime = 0;
        });
    }
}