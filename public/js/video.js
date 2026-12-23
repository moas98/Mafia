/**
 * Video call: every browser connects directly to every other one (WebRTC), so no
 * paid video service is involved. The game socket only introduces players to each other.
 */
class VideoCall {
    constructor() {
        this.joined = false;
        this.joining = false;
        this.callId = null; // changes on every join
        this.members = []; // everyone in the call: { id, name, callId, mic, cam }
        this.peers = new Map(); // player id -> { pc, callId, queue, audio, video, ... }
        this.tiles = new Map(); // player id -> elements
        this.micTrack = null;
        this.camTrack = null;
        this.micOn = false;
        this.camOn = false;
        // Free STUN + free Open Relay TURN fallback so mobile phones on 4G/5G or strict NATs can connect
        this.iceServers = [
            { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
            {
                urls: [
                    'turn:openrelay.metered.ca:80',
                    'turn:openrelay.metered.ca:443',
                    'turn:openrelay.metered.ca:443?transport=tcp'
                ],
                username: 'openrelayproject',
                credential: 'openrelayproject'
            }
        ];

        // Resume remote audio/video on any tap if mobile autoplay paused it
        document.addEventListener('pointerdown', () => this.resumePlayback(), { passive: true });

        const on = (id, handler) => document.getElementById(id).addEventListener('click', handler);
        on('call-join', () => this.join());
        on('call-header-btn', () => this.join());
        on('call-leave', () => this.leave());
        on('call-mic', () => this.toggle('mic'));
        on('call-cam', () => this.toggle('cam'));
        on('call-size', () => {
            const large = document.getElementById('call-dock').classList.toggle('is-large');
            this.setButton('call-size', large, large ? 'close_fullscreen' : 'open_in_full', large ? 'Smaller video' : 'Larger video');
        });
        window.addEventListener('pagehide', () => this.stopMedia());
    }

    // ---------- Joining and leaving ----------

    async getMedia(kinds) {
        const constraints = {
            audio: kinds.includes('mic') && { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            video: kinds.includes('cam') && { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 360 }, frameRate: { ideal: 20, max: 24 } }
        };
        try {
            return await navigator.mediaDevices.getUserMedia(constraints);
        } catch (err) {
            if (err.name === 'OverconstrainedError' || err.name === 'ConstraintNotSatisfiedError' || err.name === 'TypeError') {
                return navigator.mediaDevices.getUserMedia({ audio: kinds.includes('mic'), video: kinds.includes('cam') });
            }
            throw err;
        }
    }

    async join() {
        if (this.joined || this.joining || !gameState.roomCode) return;
        const PeerConnection = window.RTCPeerConnection || window.webkitRTCPeerConnection || window.mozRTCPeerConnection;
        if (!PeerConnection || !navigator.mediaDevices?.getUserMedia) {
            uiManager.toast('This browser does not support video calls', 'error', 5000);
            return;
        }
        this.joining = true;
        this.refresh();
        const roomCode = gameState.roomCode;

        let stream = null;
        for (const kinds of [['mic', 'cam'], ['mic'], ['cam']]) {
            try {
                stream = await this.getMedia(kinds);
                break;
            } catch (error) { /* try with less */ }
        }
        this.joining = false;
        // Left the room, or the host closed the call, while the permission prompt was open
        if (gameState.roomCode !== roomCode || !roomSettings.current.video) {
            stream?.getTracks().forEach(track => track.stop());
            this.refresh();
            return;
        }
        this.setTrack('mic', stream?.getAudioTracks()[0]);
        this.setTrack('cam', stream?.getVideoTracks()[0]);
        if (!stream) uiManager.toast('No camera or microphone access. You can still watch and listen.', 'info', 6000);
        else if (!this.camOn) uiManager.toast('No camera available. You joined with sound only.', 'info', 5000);
        else if (!this.micOn) uiManager.toast('No microphone available. You joined with video only.', 'info', 5000);

        this.joined = true;
        socketClient.send('call-join', { roomCode, mic: this.micOn, cam: this.camOn });
        this.levelTimer = setInterval(() => this.updateSpeaking(), 250);
        this.refresh();
    }

    leave() {
        if (this.joined && gameState.roomCode) socketClient.send('call-leave', { roomCode: gameState.roomCode });
        this.end();
        if (!gameState.roomCode) this.members = [];
        this.refresh();
    }

    end() {
        this.joined = false;
        this.callId = null;
        clearInterval(this.levelTimer);
        this.closePeers();
        this.stopMedia();
    }

    /** The game socket came back: the server dropped us from the call, so join again */
    reconnect() {
        if (!this.joined) return;
        this.callId = null;
        this.closePeers();
        socketClient.send('call-join', { roomCode: gameState.roomCode, mic: this.micOn, cam: this.camOn });
    }

    stopMedia() {
        this.micTrack?.stop();
        this.camTrack?.stop();
        this.micTrack = this.camTrack = null;
        this.micOn = this.camOn = false;
    }

    setTrack(kind, track) {
        this[`${kind}Track`] = track || null;
        this[`${kind}On`] = !!track;
        // Unplugged, or taken over by a phone call
        if (track) track.onended = () => {
            if (this[`${kind}Track`] !== track) return;
            this.setTrack(kind, null);
            this.mediaChanged();
        };
    }

    async toggle(kind) {
        if (this[`${kind}Busy`]) return;
        const track = this[`${kind}Track`];
        if (kind === 'cam' && track) {
            // Stop it completely so the camera light goes off
            this.setTrack('cam', null);
            track.stop();
        } else if (track) {
            this.micOn = !this.micOn;
        } else {
            this[`${kind}Busy`] = true;
            try {
                const stream = await this.getMedia([kind]);
                if (!this.joined) return stream.getTracks().forEach(t => t.stop());
                this.setTrack(kind, stream.getTracks()[0]);
            } catch (error) {
                const device = kind === 'cam' ? 'camera' : 'microphone';
                uiManager.toast(error.name === 'NotAllowedError'
                    ? `Allow ${device} access in your browser settings first`
                    : `Could not start the ${device}`, 'error', 5000);
                return;
            } finally {
                this[`${kind}Busy`] = false;
            }
        }
        this.mediaChanged();
    }

    mediaChanged() {
        if (this.joined) socketClient.send('call-media', { roomCode: gameState.roomCode, mic: this.micOn, cam: this.camOn });
        this.refresh();
    }

    /** Voice messages borrow the open microphone */
    cloneMic() {
        if (!this.micTrack || this.micTrack.readyState !== 'live') return null;
        const track = this.micTrack.clone();
        track.enabled = true;
        return new MediaStream([track]);
    }

    // ---------- Who may be seen and heard ----------

    /** Same rules as the public chat, so a face or voice never gives the night away */
    blockedReason(playerId) {
        const inGame = uiManager.currentScreen === 'game' && (gameState.phase === 'night' || gameState.phase === 'day');
        if (!inGame) return '';
        const { nightChat, deadChat } = roomSettings.current;
        const player = gameState.players.find(p => p.id === playerId);
        if (player && !player.isAlive && !deadChat) return 'eliminated';
        if (gameState.phase === 'night' && !nightChat) return 'night';
        return '';
    }

    // ---------- Connections ----------

    onState(members) {
        this.members = Array.isArray(members) ? members : [];
        if (this.joined) {
            const me = this.members.find(m => m.id === gameState.playerId);
            // The first list after joining tells us our own call id
            if (me && !this.callId) this.callId = me.callId;
            if (!me && this.callId) {
                this.end();
                uiManager.toast('The video call ended');
            } else if (me && me.callId === this.callId) {
                for (const [id, peer] of this.peers) {
                    if (!this.members.some(m => m.id === id && m.callId === peer.callId)) this.closePeer(id);
                }
                for (const member of this.members) {
                    if (member.id !== me.id && !this.peers.has(member.id)) this.openPeer(member);
                }
            }
        }
        this.refresh();
    }

    openPeer(member) {
        const PeerConnection = window.RTCPeerConnection || window.webkitRTCPeerConnection || window.mozRTCPeerConnection;
        const pc = new PeerConnection({ iceServers: this.iceServers });
        const peer = { pc, id: member.id, callId: member.callId, queue: Promise.resolve(), stream: new MediaStream(), senders: {}, pendingIce: [], retries: 0 };
        this.peers.set(member.id, peer);

        pc.onicecandidate = ({ candidate }) => { if (candidate) this.signal(peer, { candidate }); };
        pc.ontrack = ({ track }) => {
            // Create a fresh MediaStream so iOS Safari / mobile Chrome always attach newly arrived tracks
            peer.stream = new MediaStream([...peer.stream.getTracks().filter(t => t.kind !== track.kind), track]);
            this.refresh();
        };
        const onStateChange = () => {
            if (this.peers.get(member.id) !== peer) return;
            const state = pc.connectionState || pc.iceConnectionState;
            const ice = pc.iceConnectionState;
            if (state === 'connected' || ice === 'connected' || ice === 'completed') {
                peer.connected = true;
                peer.retries = 0;
                peer.failed = false;
            } else if (state === 'failed' || ice === 'failed') {
                peer.connected = false;
                if (peer.caller && peer.retries < 3) {
                    peer.retries++;
                    this.offer(peer, { iceRestart: true });
                } else {
                    peer.failed = true;
                }
            }
            this.refresh();
        };
        pc.onconnectionstatechange = onStateChange;
        pc.oniceconnectionstatechange = onStateChange;

        // One fixed side calls, so two offers never collide. Both directions are set up
        // once; muting and night pauses then only swap tracks, with nothing to renegotiate.
        peer.caller = gameState.playerId < member.id;
        if (peer.caller) {
            const allowed = !this.blockedReason(gameState.playerId);
            const mic = allowed && this.micOn ? this.micTrack : null;
            const cam = allowed && this.camOn ? this.camTrack : null;
            peer.senders.mic = pc.addTransceiver(mic || 'audio', { direction: 'sendrecv' }).sender;
            peer.senders.cam = pc.addTransceiver(cam || 'video', { direction: 'sendrecv' }).sender;
            this.offer(peer);
        }
    }

    /** Run steps for one connection strictly in order */
    enqueue(peer, step) {
        peer.queue = peer.queue.then(async () => {
            if (this.peers.get(peer.id) === peer) await step();
        }).catch(error => console.warn('Video call step failed:', error.message));
    }

    offer(peer, options) {
        this.enqueue(peer, async () => {
            await peer.pc.setLocalDescription(await peer.pc.createOffer(options));
            this.signal(peer, { description: peer.pc.localDescription });
        });
    }

    signal(peer, content) {
        socketClient.send('call-signal', {
            roomCode: gameState.roomCode, to: peer.id, toCall: peer.callId, signal: JSON.stringify(content)
        });
    }

    onSignal({ from, fromCall, signal }) {
        const peer = this.peers.get(from);
        if (!peer || peer.callId !== fromCall) return;
        this.enqueue(peer, async () => {
            const { pc } = peer;
            const { description, candidate } = JSON.parse(signal);
            if (candidate) {
                if (pc.remoteDescription) return pc.addIceCandidate(candidate).catch(() => {});
                peer.pendingIce.push(candidate);
                return;
            }
            if (!description) return;
            await pc.setRemoteDescription(description);
            while (peer.pendingIce.length) {
                await pc.addIceCandidate(peer.pendingIce.shift()).catch(() => {});
            }
            if (description.type !== 'offer') return;
            for (const transceiver of pc.getTransceivers()) {
                transceiver.direction = 'sendrecv';
                peer.senders[transceiver.receiver.track.kind === 'audio' ? 'mic' : 'cam'] = transceiver.sender;
            }
            this.applyTracks();
            await pc.setLocalDescription(await pc.createAnswer());
            this.signal(peer, { description: pc.localDescription });
        });
    }

    closePeer(id) {
        const peer = this.peers.get(id);
        if (!peer) return;
        this.peers.delete(id);
        peer.pc.close();
    }

    closePeers() {
        [...this.peers.keys()].forEach(id => this.closePeer(id));
    }

    /** Send exactly what is switched on and allowed right now */
    applyTracks() {
        const allowed = !this.blockedReason(gameState.playerId);
        const mic = allowed && this.micOn ? this.micTrack : null;
        const cam = allowed && this.camOn ? this.camTrack : null;
        if (this.micTrack) this.micTrack.enabled = !!mic;
        if (this.camTrack) this.camTrack.enabled = !!cam;
        // Everyone uploads one copy per viewer, so shrink the picture as the call grows
        const viewers = this.peers.size;
        const [maxBitrate, scale] = viewers <= 3 ? [450000, 1] : viewers <= 5 ? [220000, 1.5] : [110000, 2];
        for (const peer of this.peers.values()) {
            const { senders } = peer;
            if (senders.mic && senders.mic.track !== mic) senders.mic.replaceTrack(mic).catch(() => {});
            if (senders.cam && senders.cam.track !== cam) senders.cam.replaceTrack(cam).catch(() => {});
            if (senders.cam && peer.maxBitrate !== maxBitrate && peer.pc.connectionState === 'connected') {
                const params = senders.cam.getParameters();
                if (params.encodings?.length) {
                    Object.assign(params.encodings[0], { maxBitrate, scaleResolutionDownBy: scale });
                    peer.maxBitrate = maxBitrate;
                    senders.cam.setParameters(params).catch(() => {});
                }
            }
        }
    }

    // ---------- Display ----------

    setButton(id, pressed, icon, label) {
        const button = document.getElementById(id);
        button.setAttribute('aria-pressed', String(pressed));
        button.setAttribute('aria-label', label);
        button.title = label;
        button.querySelector('.material-icons').textContent = icon;
    }

    createTile(id, name) {
        const el = document.createElement('div');
        el.className = 'call-tile';
        const video = document.createElement('video');
        video.autoplay = true;
        video.playsInline = true;
        video.setAttribute('autoplay', '');
        video.setAttribute('playsinline', '');
        video.setAttribute('webkit-playsinline', '');
        if (id === gameState.playerId) {
            el.classList.add('is-me');
            video.muted = true;
        }
        const label = document.createElement('div');
        label.className = 'call-tile-label';
        const text = document.createElement('span');
        const icon = document.createElement('span');
        icon.className = 'material-icons';
        icon.setAttribute('aria-hidden', 'true');
        label.append(text, icon);
        el.append(video, uiManager.createAvatar(name), label);
        return { el, video, text, icon };
    }

    refresh() {
        // Called from the first screen changes, before the settings module has loaded
        const settings = window.roomSettings?.current;
        const dock = document.getElementById('call-dock');
        const headerBtn = document.getElementById('call-header-btn');
        if (!settings || !dock) return;
        const available = settings.video && !!gameState.roomCode;
        if (!available && this.joined) this.end();

        const screen = uiManager.currentScreen;
        const slot = document.querySelector(`[data-call-slot="${screen}"]`);
        const { joined } = this;
        // In a game the header button does the job until you are in the call
        dock.classList.toggle('hidden', !available || !slot || (screen === 'game' && !joined));
        headerBtn.classList.toggle('hidden', !available || joined);
        headerBtn.classList.toggle('is-live', this.members.length > 0);
        headerBtn.disabled = this.joining;
        let moved = false;
        if (slot && dock.parentElement !== slot) {
            slot.appendChild(dock);
            moved = true;
        }

        const others = this.members.filter(m => m.id !== gameState.playerId).length;
        const blocked = joined ? this.blockedReason(gameState.playerId) : '';
        document.getElementById('call-status').textContent =
            blocked === 'night' ? 'Your camera and mic are paused until morning'
                : blocked === 'eliminated' ? 'You are eliminated: you can watch and listen'
                    : joined && !others ? 'Waiting for others to join the call' : '';
        const joinBtn = document.getElementById('call-join');
        joinBtn.classList.toggle('hidden', joined);
        joinBtn.disabled = this.joining;
        document.getElementById('call-join-text').textContent = this.joining ? 'Starting camera'
            : others ? `Join video call (${others} in call)` : 'Join video call';
        ['call-mic', 'call-cam', 'call-size', 'call-leave'].forEach(id => document.getElementById(id).classList.toggle('hidden', !joined));
        this.setButton('call-mic', this.micOn, this.micOn ? 'mic' : 'mic_off', this.micOn ? 'Mute microphone' : 'Unmute microphone');
        this.setButton('call-cam', this.camOn, this.camOn ? 'videocam' : 'videocam_off', this.camOn ? 'Turn camera off' : 'Turn camera on');

        this.applyTracks();
        this.renderTiles(moved);
    }

    renderTiles(moved) {
        const container = document.getElementById('call-tiles');
        const shown = this.joined ? this.members : [];
        for (const [id, tile] of this.tiles) {
            if (shown.some(m => m.id === id)) continue;
            tile.video.srcObject = null;
            tile.el.remove();
            this.tiles.delete(id);
        }
        for (const member of shown) {
            const isMe = member.id === gameState.playerId;
            const peer = this.peers.get(member.id);
            let tile = this.tiles.get(member.id);
            if (!tile) {
                tile = this.createTile(member.id, member.name);
                this.tiles.set(member.id, tile);
                if (isMe) container.prepend(tile.el);
                else container.appendChild(tile.el);
            }
            const blocked = this.blockedReason(member.id);
            const mic = isMe ? this.micOn : member.mic;
            const cam = isMe ? this.camOn : member.cam;
            const connected = isMe || peer?.connected || peer?.pc.connectionState === 'connected' || peer?.pc.iceConnectionState === 'connected' || peer?.pc.iceConnectionState === 'completed';

            if (isMe) {
                if (tile.track !== this.camTrack) {
                    tile.track = this.camTrack;
                    tile.video.srcObject = this.camTrack ? new MediaStream([this.camTrack]) : null;
                }
            } else {
                // Also enforced here, in case the other side is slow to pause
                tile.video.muted = !!blocked;
                if (peer && tile.video.srcObject !== peer.stream) tile.video.srcObject = peer.stream;
            }
            if ((moved || tile.video.paused) && tile.video.srcObject) tile.video.play().catch(() => {});

            tile.el.classList.toggle('has-video', cam && !blocked && connected);
            tile.text.textContent = isMe ? 'You' : connected ? member.name : peer?.failed ? `${member.name}: no connection` : 'Connecting';
            tile.icon.textContent = blocked === 'night' ? 'bedtime' : blocked ? 'visibility' : mic ? '' : 'mic_off';
            tile.el.title = member.name;
        }
    }

    resumePlayback() {
        for (const tile of this.tiles.values()) {
            if (tile.video.srcObject && tile.video.paused) tile.video.play().catch(() => {});
        }
    }

    updateSpeaking() {
        for (const [id, tile] of this.tiles) {
            const receiver = this.peers.get(id)?.pc.getReceivers().find(r => r.track.kind === 'audio');
            const level = receiver?.getSynchronizationSources?.()[0]?.audioLevel || 0;
            tile.el.classList.toggle('speaking', level > 0.02 && !tile.video.muted);
        }
    }
}

const videoCall = new VideoCall();
