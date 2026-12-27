/**
 * Native WebSocket client connection and event handling
 */
class SocketClient {
    constructor() {
        this.ws = null;
        this.connected = false;
        this.socketId = null;
        this.reconnectAttempts = 0;
        this.maxReconnectAttempts = 5;
        this.reconnectDelay = 1000;
        this.eventListeners = new Map(); // event -> Set of callbacks
        this.messageQueue = []; // Queue messages while disconnected
    }

    /**
     * Connect to server
     */
    connect() {
        // Already open or opening: a second socket would take over the first one's seat
        if (this.ws && this.ws.readyState <= WebSocket.OPEN) return this.ws;
        try {
            // Determine WebSocket URL
            const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
            const host = window.location.host;
            const wsUrl = `${protocol}//${host}/ws`;

            console.log(`🔌 Connecting to WebSocket: ${wsUrl}`);
            
            this.ws = new WebSocket(wsUrl);
            
            this.ws.onopen = () => {
                console.log('✅ WebSocket connected');
                this.connected = true;
                this.reconnectAttempts = 0;
                
                // Send queued messages
                while (this.messageQueue.length > 0) {
                    const message = this.messageQueue.shift();
                    this.send(message.event, message.data);
                }
            };

            this.ws.onmessage = (event) => {
                try {
                    // Relayed video arrives many times a second: too much to log
                    if (event.data.startsWith('{"event":"call-frame"')) {
                        this.handleMessage('call-frame', JSON.parse(event.data).data);
                        return;
                    }
                    console.log('event.data', event.data.slice(0, 500)); // keep it so can know what the event is
                    const message = JSON.parse(event.data);
                    console.log(`📥 Received: ${message.event}`, message.data);
                    this.handleMessage(message.event, message.data);
                } catch (error) {
                    console.error('❌ Error parsing WebSocket message:', error);
                }
            };

            this.ws.onerror = (error) => {
                console.error('❌ WebSocket error:', error);
                this.connected = false;
            };

            this.ws.onclose = (event) => {
                console.log('❌ WebSocket closed:', event.code, event.reason);
                this.connected = false;
                this.socketId = null;
                
                // Attempt to reconnect
                if (this.reconnectAttempts < this.maxReconnectAttempts) {
                    this.reconnectAttempts++;
                    console.log(`🔄 Attempting to reconnect (${this.reconnectAttempts}/${this.maxReconnectAttempts})...`);
                    setTimeout(() => {
                        this.connect();
                    }, this.reconnectDelay * this.reconnectAttempts);
                } else {
                    console.error('❌ Max reconnection attempts reached');
                    uiManager.toast(t('Connection lost. Refresh the page to continue.'), 'error', 10000);
                }
            };

            return this.ws;
        } catch (error) {
            console.error('❌ Failed to initialize WebSocket:', error);
            uiManager.toast(t('Could not reach the server. Refresh to try again.'), 'error', 10000);
            return null;
        }
    }

    /**
     * Handle incoming message
     */
    handleMessage(event, data) {
        const listeners = this.eventListeners.get(event);
        if (listeners) {
            listeners.forEach(callback => {
                try {
                    callback(data);
                } catch (error) {
                    console.error(`❌ Error in ${event} handler:`, error);
                }
            });
        }
    }

    /** Bytes still waiting to be uploaded */
    backlog() {
        return this.ws ? this.ws.bufferedAmount : 0;
    }

    /** Relayed video or sound: worthless when late, so it is never queued or logged */
    sendMedia(frame) {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !gameState.roomCode) return;
        this.ws.send('call-frame@@@' + JSON.stringify({ roomCode: gameState.roomCode, ...frame }));
    }

    /**
     * Send message to server
     */
    send(event, data) {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
            console.warn(`⚠️ WebSocket not connected, queueing message: ${event}`);
            this.messageQueue.push({ event, data });
            
            // Try to reconnect if not already attempting
            if (!this.connected && this.reconnectAttempts === 0) {
                this.connect();
            }
            return;
        }

        // Format: "event@@@{\"key\":\"value\"}" — @@@ won't be stripped by proxies
        const dataObj = data !== undefined && data !== null ? data : {};
        let dataStr;
        try {
            dataStr = JSON.stringify(dataObj);
        } catch (e) {
            console.error(`❌ JSON.stringify failed for ${event}:`, e);
            return;
        }
        const text = event + '@@@' + dataStr;
        try {
            this.ws.send(text);
            console.log(`📤 Sent: ${event}`, dataObj);
        } catch (error) {
            console.error(`❌ Error sending message:`, error);
        }
    }

    /**
     * Register event listener
     */
    on(event, callback) {
        if (!this.eventListeners.has(event)) {
            this.eventListeners.set(event, new Set());
        }
        this.eventListeners.get(event).add(callback);
        console.log(`👂 Registered listener for: ${event}`);
    }

    /**
     * Remove event listener
     */
    off(event, callback) {
        const listeners = this.eventListeners.get(event);
        if (listeners) {
            listeners.delete(callback);
            if (listeners.size === 0) {
                this.eventListeners.delete(event);
            }
        }
    }

    /**
     * Register one-time event listener
     */
    once(event, callback) {
        const onceCallback = (data) => {
            callback(data);
            this.off(event, onceCallback);
        };
        this.on(event, onceCallback);
    }

    /**
     * Get socket ID
     */
    getId() {
        return this.socketId;
    }

    /**
     * Persistent browser id so banned players cannot rejoin with a different name
     */
    getClientId() {
        try {
            let id = localStorage.getItem('mafia_clientId');
            if (!id) {
                id = (typeof crypto !== 'undefined' && crypto.randomUUID)
                    ? crypto.randomUUID()
                    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
                localStorage.setItem('mafia_clientId', id);
            }
            return id;
        } catch (e) {
            return null;
        }
    }

    /**
     * Create a room
     */
    createRoom(roomCode, playerName, isPrivate = false) {
        const clientId = this.getClientId();
        if (!this.connected) {
            console.warn('⚠️ WebSocket not connected, connecting...');
            this.connect();
            // Wait for connection
            this.ws.onopen = () => {
                this.send('create-room', { roomCode, playerName, isPrivate, clientId });
            };
        } else {
            this.send('create-room', { roomCode, playerName, isPrivate, clientId });
        }
    }

    /**
     * Join a room
     */
    joinRoom(roomCode, playerName) {
        const clientId = this.getClientId();
        if (!this.connected) {
            console.warn('⚠️ WebSocket not connected, connecting...');
            this.connect();
            // Wait for connection
            this.ws.onopen = () => {
                this.send('join-room', { roomCode, playerName, clientId });
            };
        } else {
            this.send('join-room', { roomCode, playerName, clientId });
        }
    }

    /**
     * Start game
     */
    startGame(roomCode) {
        this.send('start-game', { roomCode });
    }

    /**
     * Send night action
     */
    sendNightAction(roomCode, action, target) {
        this.send('night-action', { roomCode, action, target });
    }

    /**
     * Send vote
     */
    sendVote(roomCode, targetId) {
        this.send('vote', { roomCode, targetId });
    }

    /**
     * Send chat message
     */
    sendChatMessage(roomCode, message, chatType = 'public') {
        this.send('chat-message', { roomCode, message, chatType });
    }

    /**
     * Get available rooms
     */
    getRooms() {
        if (!this.connected) {
            if (this.ws) {
                this.ws.onopen = () => {
                    this.send('get-rooms', {});
                };
            }
            return;
        }
        this.send('get-rooms', {});
    }

    /**
     * Check room status
     */
    checkRoom(roomCode) {
        if (!this.connected) {
            if (this.ws) {
                this.ws.onopen = () => {
                    this.send('check-room', { roomCode });
                };
            }
            return;
        }
        this.send('check-room', { roomCode });
    }

    /**
     * Leave room (voluntary; server will remove player from room)
     */
    leaveRoom(roomCode) {
        this.send('leave-room', { roomCode });
    }

    /**
     * Kick a player from the room (room creator only, lobby only)
     */
    kickPlayer(roomCode, targetPlayerId) {
        this.send('kick-player', { roomCode, targetPlayerId });
    }

    /**
     * Ban a player from the room (room creator only)
     */
    banPlayer(roomCode, targetPlayerId) {
        this.send('ban-player', { roomCode, targetPlayerId });
    }

    /**
     * Remove a player from the room's ban list (room creator only)
     */
    unbanPlayer(roomCode, banId) {
        this.send('unban-player', { roomCode, banId });
    }

    /**
     * Finish night early (when all roles have acted)
     */
    sendFinishNight(roomCode) {
        this.send('finish-night', { roomCode });
    }

    /**
     * Request current room state
     */
    requestRoomState(roomCode) {
        if (!this.connected) {
            console.warn('⚠️ WebSocket not connected, cannot request room state');
            return;
        }
        console.log('📤 Requesting room state for:', roomCode);
        this.send('request-room-state', { roomCode });
    }
}

// Export singleton instance
const socketClient = new SocketClient();

// Phones close the socket while locked: reconnect as soon as the player looks again
const reconnectNow = () => {
    if (document.hidden || !socketClient.ws || socketClient.ws.readyState <= WebSocket.OPEN) return;
    socketClient.reconnectAttempts = 0;
    socketClient.connect();
};
document.addEventListener('visibilitychange', reconnectNow);
window.addEventListener('online', reconnectNow);
