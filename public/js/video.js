/**
 * Video call: every browser connects directly to every other one (WebRTC), so no
 * paid video service is involved. The game socket introduces players to each other, and
 * carries the call itself only for pairs whose networks block a direct link (relay.js).
 */
const STALL_MS = 4000; // a "connected" link that delivers nothing for this long is not trusted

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
        // Free public servers that tell a browser its own public address
        this.iceServers = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
        this.relay = new MediaRelay(() => {
            const allowed = this.joined && !this.blockedReason(gameState.playerId);
            return {
                mic: allowed && this.micOn ? this.micTrack : null,
                cam: allowed && this.camOn ? this.camTrack : null,
                video: this.tiles.get(gameState.playerId)?.video
            };
        });

        // Phones can pause sound and video until the next tap
        document.addEventListener('click', () => this.resumePlayback());
        document.addEventListener('touchend', () => this.resumePlayback(), { passive: true });

        const on = (id, handler) => document.getElementById(id).addEventListener('click', handler);
        on('call-join', () => this.join());
        on('call-header-btn', () => this.join());
        on('call-leave', () => this.leave());
        on('call-mic', () => this.toggle('mic'));
        on('call-cam', () => this.toggle('cam'));
        on('call-size', () => {
            const large = document.getElementById('call-dock').classList.toggle('is-large');
            this.setButton('call-size', large, large ? 'close_fullscreen' : 'open_in_full', large ? t('Smaller video') : t('Larger video'));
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
            // Browsers hide the camera completely on plain http addresses
            uiManager.toast(window.isSecureContext
                ? t('This browser does not support video calls')
                : t('Video calls need a secure (https) address'), 'error', 5000);
            return;
        }
        this.joining = true;
        this.relay.unlock(); // before anything async, while this still counts as a tap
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
            this.relay.close();
            this.refresh();
            return;
        }
        this.setTrack('mic', stream?.getAudioTracks()[0]);
        this.setTrack('cam', stream?.getVideoTracks()[0]);
        if (!stream) uiManager.toast(t('No camera or microphone access. You can still watch and listen.'), 'info', 6000);
        else if (!this.camOn) uiManager.toast(t('No camera available. You joined with sound only.'), 'info', 5000);
        else if (!this.micOn) uiManager.toast(t('No microphone available. You joined with video only.'), 'info', 5000);

        this.joined = true;
        socketClient.send('call-join', { roomCode, mic: this.micOn, cam: this.camOn });
        this.levelTimer = setInterval(() => {
            this.relay.wake();
            this.updateSpeaking();
        }, 250);
        this.flowTimer = setInterval(() => this.checkFlow(), 1000);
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
        clearInterval(this.flowTimer);
        this.relay.close();
        this.closePeers();
        this.stopMedia();
    }

    /** The game socket came back: the server dropped us from the call, so join again */
    reconnect() {
        if (!this.joined) return;
        this.callId = null;
        this.relay.setSending(false);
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
                const denied = error.name === 'NotAllowedError';
                uiManager.toast(kind === 'cam'
                    ? (denied ? t('Allow camera access in your browser settings first') : t('Could not start the camera'))
                    : (denied ? t('Allow microphone access in your browser settings first') : t('Could not start the microphone')), 'error', 5000);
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
                uiManager.toast(t('The video call ended'));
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
        const peer = { pc, id: member.id, callId: member.callId, queue: Promise.resolve(), stream: new MediaStream(), senders: {}, pendingIce: [], retries: 0, flow: {} };
        this.peers.set(member.id, peer);

        pc.onicecandidate = ({ candidate }) => { if (candidate) this.signal(peer, { candidate }); };
        pc.ontrack = ({ track }) => {
            // Create a fresh MediaStream so iOS Safari / mobile Chrome always attach newly arrived tracks
            peer.stream = new MediaStream([...peer.stream.getTracks().filter(t => t.kind !== track.kind), track]);
            this.refresh();
        };
        const onStateChange = () => {
            if (this.peers.get(member.id) !== peer) return;
            const state = pc.connectionState || pc.iceConnectionState; // older browsers only have the second
            if (state === peer.state) return;
            peer.state = state;
            peer.connected = state === 'connected' || state === 'completed';
            clearTimeout(peer.relayTimer);
            if (peer.connected) {
                peer.retries = 0;
                this.setRelay(peer, !!peer.stalled);
            } else {
                // Give the direct link a moment, then go through the server while it keeps trying
                peer.relayTimer = setTimeout(() => this.setRelay(peer, true), state === 'failed' ? 0 : 4000);
                if (state === 'failed' && peer.caller && peer.retries < 3) {
                    peer.retries++;
                    this.offer(peer, { iceRestart: true });
                }
            }
            this.refresh();
        };
        pc.onconnectionstatechange = onStateChange;
        pc.oniceconnectionstatechange = onStateChange;
        peer.relayTimer = setTimeout(() => this.setRelay(peer, true), 4000);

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

    /**
     * A link can report "connected" while the other side's camera or microphone never arrives.
     * Trust what is actually received: use the server while it is missing, go back once it flows.
     */
    async checkFlow() {
        const now = Date.now();
        for (const peer of [...this.peers.values()]) {
            const member = this.members.find(m => m.id === peer.id);
            if (!member || !peer.connected || document.hidden || this.blockedReason(peer.id)) {
                peer.flow = {};
                continue;
            }
            const counts = { audio: 0, video: 0 };
            try {
                (await peer.pc.getStats()).forEach(report => {
                    if (report.type !== 'inbound-rtp') return;
                    const kind = report.kind || report.mediaType;
                    counts[kind] += (kind === 'video' ? report.framesDecoded : report.bytesReceived) || 0;
                });
            } catch (error) { continue; }
            if (this.peers.get(peer.id) !== peer || !peer.connected) continue;

            let missing = false;
            let flowing = true;
            for (const [kind, expected] of [['audio', member.mic], ['video', member.cam]]) {
                const last = peer.flow[kind];
                if (!expected) {
                    peer.flow[kind] = null;
                } else if (!last || counts[kind] !== last.count) {
                    // The first look only starts the clock; it proves nothing yet
                    if (!last) flowing = false;
                    peer.flow[kind] = { count: counts[kind], at: now };
                } else {
                    flowing = false;
                    if (now - last.at >= STALL_MS) missing = true;
                }
            }
            if (missing && !peer.stalled) {
                console.warn(`Direct link to ${member.name} is connected but silent, using the server`);
                peer.stalled = true;
                this.setRelay(peer, true);
            } else if (flowing && peer.stalled) {
                peer.stalled = false;
                this.setRelay(peer, false);
            }
        }
    }

    /** Ask the server to pass on (or stop passing on) this player's picture and sound */
    setRelay(peer, on) {
        if (!!peer.relayed === on || this.peers.get(peer.id) !== peer) return;
        peer.relayed = on;
        peer.received = 0;
        peer.picture = null;
        socketClient.send('call-relay', { roomCode: gameState.roomCode, to: peer.id, toCall: peer.callId, on });
        this.refresh();
    }

    onFrame({ from, fromCall, kind, data }) {
        const peer = this.peers.get(from);
        const tile = this.tiles.get(from);
        if (!peer?.relayed || !tile || peer.callId !== fromCall) return;
        // Tells the server how far behind we are, so a slow phone gets fewer pictures
        if (++peer.received % 10 === 0) {
            socketClient.send('call-got', { roomCode: gameState.roomCode, to: from, count: peer.received });
        }
        if (this.blockedReason(from)) return;
        if (kind === 'audio') {
            peer.level = this.relay.play(peer, data);
            peer.levelAt = Date.now();
            return;
        }
        const first = !peer.picture;
        peer.picture = data;
        tile.image.src = `data:image/jpeg;base64,${data}`;
        if (first) this.refresh();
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
            // Attach camera and mic before answering, or some phones answer with nothing to send
            await Promise.all(this.applyTracks());
            await pc.setLocalDescription(await pc.createAnswer());
            this.signal(peer, { description: pc.localDescription });
        });
    }

    closePeer(id) {
        const peer = this.peers.get(id);
        if (!peer) return;
        this.peers.delete(id);
        clearTimeout(peer.relayTimer);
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
        const pending = [];
        const swap = (sender, track) => {
            if (!sender || sender.track === track) return;
            pending.push(sender.replaceTrack(track).catch(error => console.warn('Could not switch track:', error.message)));
        };
        for (const peer of this.peers.values()) {
            const { senders } = peer;
            swap(senders.mic, mic);
            swap(senders.cam, cam);
            if (senders.cam && peer.maxBitrate !== maxBitrate && peer.connected) {
                const params = senders.cam.getParameters();
                if (params.encodings?.length) {
                    Object.assign(params.encodings[0], { maxBitrate, scaleResolutionDownBy: scale });
                    peer.maxBitrate = maxBitrate;
                    senders.cam.setParameters(params).catch(() => {});
                }
            }
        }
        return pending;
    }

    // ---------- Display ----------

    translate() {
        const large = document.getElementById('call-dock').classList.contains('is-large');
        this.setButton('call-size', large, large ? 'close_fullscreen' : 'open_in_full', large ? t('Smaller video') : t('Larger video'));
        this.refresh();
    }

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
        const image = document.createElement('img');
        image.alt = '';
        const label = document.createElement('div');
        label.className = 'call-tile-label';
        const text = document.createElement('span');
        const icon = document.createElement('span');
        icon.className = 'material-icons';
        icon.setAttribute('aria-hidden', 'true');
        label.append(text, icon);
        el.append(video, image, uiManager.createAvatar(name), label);
        return { el, video, image, text, icon };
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
            blocked === 'night' ? t('Your camera and mic are paused until morning')
                : blocked === 'eliminated' ? t('You are eliminated: you can watch and listen')
                    : joined && !others ? t('Waiting for others to join the call') : '';
        const joinBtn = document.getElementById('call-join');
        joinBtn.classList.toggle('hidden', joined);
        joinBtn.disabled = this.joining;
        document.getElementById('call-join-text').textContent = this.joining ? t('Starting camera')
            : others ? t('Join video call ({n} in call)', { n: others }) : t('Join video call');
        ['call-mic', 'call-cam', 'call-size', 'call-leave'].forEach(id => document.getElementById(id).classList.toggle('hidden', !joined));
        this.setButton('call-mic', this.micOn, this.micOn ? 'mic' : 'mic_off', this.micOn ? t('Mute microphone') : t('Unmute microphone'));
        this.setButton('call-cam', this.camOn, this.camOn ? 'videocam' : 'videocam_off', this.camOn ? t('Turn camera off') : t('Turn camera on'));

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
            const relayed = !isMe && !!peer?.relayed;
            const showing = isMe || peer?.connected || (relayed && !!peer.picture);
            // Switching the camera off must not leave the last picture behind
            if (relayed && (!cam || blocked)) peer.picture = null;

            if (isMe) {
                if (tile.track !== this.camTrack) {
                    tile.track = this.camTrack;
                    tile.video.srcObject = this.camTrack ? new MediaStream([this.camTrack]) : null;
                }
            } else {
                // Also enforced here, in case the other side is slow to pause
                // Relayed sound plays separately; both at once would echo
                tile.video.muted = !!blocked || relayed;
                if (peer && tile.video.srcObject !== peer.stream) tile.video.srcObject = peer.stream;
            }
            if ((moved || tile.video.paused) && tile.video.srcObject) tile.video.play().catch(() => {});

            tile.el.classList.toggle('has-video', cam && !blocked && showing);
            tile.el.classList.toggle('is-relayed', relayed);
            tile.text.textContent = isMe ? t('You') : peer?.connected || relayed ? member.name : t('Connecting');
            tile.icon.textContent = blocked === 'night' ? 'bedtime' : blocked ? 'visibility' : mic ? '' : 'mic_off';
            tile.el.title = member.name;
        }
    }

    resumePlayback() {
        if (!this.joined) return;
        this.relay.unlock();
        for (const tile of this.tiles.values()) {
            if (tile.video.srcObject && tile.video.paused) tile.video.play().catch(() => {});
        }
    }

    updateSpeaking() {
        for (const [id, tile] of this.tiles) {
            const peer = this.peers.get(id);
            const receiver = peer?.pc.getReceivers().find(r => r.track.kind === 'audio');
            const level = peer?.relayed
                ? (Date.now() - (peer.levelAt || 0) < 400 ? peer.level : 0)
                : receiver?.getSynchronizationSources?.()[0]?.audioLevel || 0;
            tile.el.classList.toggle('speaking', level > 0.02 && !this.blockedReason(id));
        }
    }
}

const videoCall = new VideoCall();
