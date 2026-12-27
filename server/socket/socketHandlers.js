/**
 * WebSocket event handlers using ws library
 */
const GameManager = require('../game/GameManager');
const RoleManager = require('../game/RoleManager');
const WinCondition = require('../game/WinCondition');
const CallHandlers = require('./callHandlers');
const { v4: uuidv4 } = require('uuid');
// About 30 seconds of speech, base64 encoded, with headroom (same limits as src/index.js)
const MAX_AUDIO_CHARS = 700000;
const AUDIO_PATTERN = /^data:audio\/(mp4|webm|ogg|aac|mpeg|wav|3gpp|x-m4a)(;[^;,]+)*;base64,[A-Za-z0-9+/]+={0,2}$/;
const DISCONNECT_GRACE_MS = 30000;

/**
 * Normalize any ws message payload to a UTF-8 string.
 * Handles: string, Buffer, ArrayBuffer, Buffer[], TypedArray.
 */
function messageToRawString(message) {
  if (typeof message === 'string') return message;
  if (Buffer.isBuffer(message)) return message.toString('utf8');
  if (Array.isArray(message)) {
    const buf = Buffer.concat(message.map(chunk => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))));
    return buf.toString('utf8');
  }
  if (message instanceof ArrayBuffer || ArrayBuffer.isView(message)) {
    return Buffer.from(message).toString('utf8');
  }
  if (message && typeof message.toString === 'function') return message.toString('utf8');
  return String(message);
}

/**
 * Parse incoming message. Try in order:
 * 1. "event@@@json" (delimiter @@@)
 * 2. "event\tjson" (tab)
 * 3. "event\njson" (newline)
 * 4. Legacy: single JSON { event, data }
 */
function parseClientMessage(raw) {
  let s = raw.trim();
  if (s.length > 0 && s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
  if (!s) return { event: null, data: null };

  const delimiters = ['@@@', '\t', '\n'];
  for (const sep of delimiters) {
    const idx = s.indexOf(sep);
    if (idx >= 0) {
      const event = s.slice(0, idx).trim();
      const dataStr = s.slice(idx + sep.length).trim();
      if (!event) continue;
      let data = {};
      try {
        data = dataStr ? JSON.parse(dataStr) : {};
      } catch (e) {
        try {
          data = dataStr ? JSON.parse(dataStr.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')) : {};
        } catch (e2) {
          continue;
        }
      }
      return { event, data };
    }
  }

  // Legacy: single JSON { event, data }
  let parsed = null;
  try {
    parsed = JSON.parse(s);
  } catch (e1) {
    const cleaned = s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
    try {
      parsed = JSON.parse(cleaned);
    } catch (e2) {
      const firstBrace = s.indexOf('{');
      if (firstBrace !== -1) {
        let depth = 0;
        for (let i = firstBrace; i < s.length; i++) {
          const ch = s[i];
          if (ch === '{') depth++;
          else if (ch === '}') { depth--; if (depth === 0) { try { parsed = JSON.parse(s.slice(firstBrace, i + 1)); } catch (e3) {} break; } }
        }
      }
    }
  }
  if (!parsed || typeof parsed.event !== 'string') return { event: null, data: null };
  return { event: parsed.event, data: parsed.data !== undefined ? parsed.data : {} };
}

class SocketHandlers {
  constructor(wss) {
    this.wss = wss;
    this.gameManager = new GameManager();
    this.calls = new CallHandlers(this);
    this.phaseTimers = new Map(); // roomCode -> timer
    this.disconnectTimers = new Map(); // player record -> reconnect grace timer
    this.onlinePlayers = new Map(); // socket -> socketId
    this.socketRooms = new Map(); // socketId -> Set of roomCodes
    this.roomSockets = new Map(); // roomCode -> Set of sockets
  }

  /**
   * Setup WebSocket connection handlers
   */
  setupHandlers() {
    this.wss.on('connection', (ws, req) => {
      // Generate unique socket ID
      const socketId = uuidv4();
      ws.socketId = socketId;
      ws.isAlive = true;
      
      console.log(`✅ Player connected: ${socketId}`);
      
      // Track online player
      this.onlinePlayers.set(ws, socketId);
      
      // Get accurate count
      const onlineCount = this.wss.clients.size;
      
      // Broadcast updated count to all clients
      this.broadcastOnlineCount();
      
      // Send connection confirmation with online count
      this.send(ws, 'connected', {
        message: 'Connected to Mafia server',
        socketId: socketId,
        onlineCount: onlineCount
      });

      // Handle pong for keepalive
      ws.on('pong', () => {
        ws.isAlive = true;
      });

      // Handle incoming messages: tab-separated "event\t{...}" or legacy JSON
      ws.on('message', (message) => {
        try {
          const raw = messageToRawString(message);
          const { event, data: eventData } = parseClientMessage(raw);
          if (!event) {
            if (!raw || !raw.trim()) {
              this.send(ws, 'error', { message: 'Invalid message format (empty)' });
            } else {
              const codes = Array.from(raw.slice(0, 40)).map((c, i) => raw.charCodeAt(i)).join(',');
              console.error(`❌ [${socketId}] Bad payload. len=${raw.length} first40codes=[${codes}] raw="${raw.slice(0, 80)}"`);
              this.send(ws, 'error', { message: 'Invalid message format' });
            }
            return;
          }
          if (event.startsWith('call-')) {
            // Many a second during a call: too much to log
            this.calls.handle(ws, socketId, event, eventData || {});
            return;
          }
          console.log(`📥 [${socketId}] Received:`, event, eventData?.audio ? '(voice message)' : eventData);
          this.handleMessage(ws, socketId, { event, data: eventData || {} });
        } catch (err) {
          console.error(`❌ [${socketId}] Message handler error:`, err.message);
          try {
            this.send(ws, 'error', { message: 'Invalid message format' });
          } catch (e) { /* ignore */ }
        }
      });

      // Handle disconnect (wrap so handler errors don't crash process)
      ws.on('close', () => {
        try {
          this.handleDisconnect(ws, socketId);
        } catch (err) {
          console.error(`❌ [${socketId}] Disconnect handler error:`, err.message);
        }
      });

      ws.on('error', (error) => {
        console.error(`❌ [${socketId}] WebSocket error:`, error);
      });
    });

    // Keepalive ping every 30 seconds
    this.keepaliveTimer = setInterval(() => {
      this.wss.clients.forEach((ws) => {
        if (!ws.isAlive) {
          return ws.terminate();
        }
        ws.isAlive = false;
        ws.ping();
      });
    }, 30000);
    this.keepaliveTimer.unref();
  }

  /**
   * Handle incoming message
   */
  handleMessage(ws, socketId, data) {
    const { event, data: eventData } = data;

    switch (event) {
      case 'create-room':
        this.handleCreateRoom(ws, socketId, eventData);
        break;
      case 'join-room':
        this.handleJoinRoom(ws, socketId, eventData);
        break;
      case 'update-settings':
        this.handleUpdateSettings(ws, socketId, eventData);
        break;
      case 'start-game':
        this.handleStartGame(ws, socketId, eventData);
        break;
      case 'play-again':
        this.handleReturnToLobby(ws, socketId, eventData);
        break;
      case 'rematch':
        this.handleRematch(ws, socketId, eventData);
        break;
      case 'night-action':
        this.handleNightAction(ws, socketId, eventData);
        break;
      case 'vote':
        this.handleVote(ws, socketId, eventData);
        break;
      case 'chat-message':
        this.handleChatMessage(ws, socketId, eventData);
        break;
      case 'get-rooms':
        this.handleGetRooms(ws, socketId);
        break;
      case 'check-room':
        this.handleCheckRoom(ws, socketId, eventData);
        break;
      case 'request-room-state':
        this.handleRequestRoomState(ws, socketId, eventData);
        break;
      case 'leave-room':
        this.handleLeaveRoom(ws, socketId, eventData);
        break;
      case 'kick-player':
        this.handleKickPlayer(ws, socketId, eventData);
        break;
      case 'finish-night':
        this.handleFinishNight(ws, socketId, eventData);
        break;
      default:
        console.warn(`⚠️ [${socketId}] Unknown event: ${event}`);
    }
  }

  /**
   * Send message to WebSocket
   */
  send(ws, event, data) {
    if (ws.readyState === 1) { // WebSocket.OPEN
      try {
        ws.send(JSON.stringify({ event, data }));
        if (!event.startsWith('call-')) console.log(`📤 [${ws.socketId || 'unknown'}] Emitting: ${event}`);
      } catch (error) {
        console.error(`❌ Error sending message to ${ws.socketId}:`, error);
      }
    }
  }

  /**
   * Broadcast to all clients
   */
  broadcast(event, data) {
    this.wss.clients.forEach((ws) => {
      this.send(ws, event, data);
    });
  }

  /**
   * Broadcast to room
   */
  broadcastToRoom(roomCode, event, data) {
    const socketsInRoom = this.roomSockets.get(roomCode);
    if (socketsInRoom) {
      socketsInRoom.forEach((ws) => {
        if (ws.readyState === 1) {
          this.send(ws, event, data);
        }
      });
    }
  }

  /**
   * Broadcast to mafia only in room (for kill votes, etc.)
   */
  broadcastToMafiaInRoom(roomCode, event, data) {
    const gameState = this.gameManager.getRoom(roomCode);
    if (!gameState) return;
    const mafiaIds = new Set(
      gameState.players.filter(p => p.role === 'mafia' && p.isAlive).map(p => p.id)
    );
    const socketsInRoom = this.roomSockets.get(roomCode);
    if (socketsInRoom) {
      socketsInRoom.forEach((ws) => {
        if (ws.readyState === 1) {
          const socketId = this.onlinePlayers.get(ws);
          if (socketId && mafiaIds.has(socketId)) {
            this.send(ws, event, data);
          }
        }
      });
    }
  }

  /**
   * Add socket to room
   */
  addSocketToRoom(ws, socketId, roomCode) {
    if (!this.socketRooms.has(socketId)) {
      this.socketRooms.set(socketId, new Set());
    }
    this.socketRooms.get(socketId).add(roomCode);

    if (!this.roomSockets.has(roomCode)) {
      this.roomSockets.set(roomCode, new Set());
    }
    this.roomSockets.get(roomCode).add(ws);
  }

  /**
   * Remove socket from room
   */
  removeSocketFromRoom(ws, socketId, roomCode) {
    const socketRooms = this.socketRooms.get(socketId);
    if (socketRooms) {
      socketRooms.delete(roomCode);
      if (socketRooms.size === 0) {
        this.socketRooms.delete(socketId);
      }
    }

    const roomSockets = this.roomSockets.get(roomCode);
    if (roomSockets) {
      roomSockets.delete(ws);
      if (roomSockets.size === 0) {
        this.roomSockets.delete(roomCode);
      }
    }
  }

  /**
   * Handle room creation
   */
  handleCreateRoom(ws, socketId, data) {
    console.log(`📥 [${socketId}] Received create-room:`, data);
    const { roomCode, playerName } = data;
    
    if (!roomCode || !playerName) {
      console.error(`❌ [${socketId}] Invalid create-room data:`, data);
      this.send(ws, 'error', { message: 'Room code and player name required' });
      return;
    }

    // Normalize room code
    const normalizedCode = roomCode.trim().toUpperCase();
    
    // Check if room already exists
    if (this.gameManager.roomExists(normalizedCode)) {
      console.error(`❌ [${socketId}] Room ${normalizedCode} already exists`);
      this.send(ws, 'error', { message: 'Room code already exists. Please try a different code.' });
      return;
    }

    console.log(`🆕 [${socketId}] Creating room ${normalizedCode} as ${playerName}`);
    
    // Create the room
    const gameState = this.gameManager.createRoom(normalizedCode, { isPrivate: data.isPrivate === true });
    
    // Now join the player to the room they just created
    const joinedGameState = this.gameManager.joinRoom(socketId, normalizedCode, playerName);
    
    if (!joinedGameState) {
      console.error(`❌ [${socketId}] Failed to join created room ${normalizedCode}`);
      this.send(ws, 'error', { message: 'Failed to create room' });
      return;
    }

    console.log(`✅ [${socketId}] Successfully created and joined room ${normalizedCode}`);
    console.log(`👥 Room ${normalizedCode} now has ${joinedGameState.players.length} players:`, 
      joinedGameState.players.map(p => p.name));

    try {
      // Add socket to room
      this.addSocketToRoom(ws, socketId, normalizedCode);
      console.log(`✅ [${socketId}] Socket added to room ${normalizedCode}`);
      
      // Player is always creator when creating room
      const isCreator = true;
      
      // Prepare players list
      const playersList = joinedGameState.players.map(p => ({
        id: p.id,
        name: p.name,
        isAlive: p.isAlive !== undefined ? p.isAlive : true,
        disconnected: p.disconnected === true
      }));
      
      console.log(`📤 [${socketId}] Sending room-joined with ${playersList.length} players:`, playersList);
      
      // Notify the creating player
      const roomJoinedData = {
        isCreator: isCreator,
        players: playersList,
        roomCode: normalizedCode,
        settings: joinedGameState.settings
      };
      this.send(ws, 'room-joined', roomJoinedData);
      console.log(`✅ [${socketId}] room-joined event sent`);

      // Broadcast to all players in room (should only be the creator at this point)
      const playerJoinedData = {
        playerId: socketId,
        playerName: playerName,
        players: playersList
      };
      
      console.log(`📤 Broadcasting player-joined to room ${normalizedCode} with ${playersList.length} players`);
      this.broadcastToRoom(normalizedCode, 'player-joined', playerJoinedData);
      
      console.log(`✅ player-joined event broadcasted to room ${normalizedCode}`);
      
      // Broadcast updated room player count
      this.broadcastRoomPlayerCount(normalizedCode);
      // Real-time: update Available Rooms for all clients
      this.broadcastRoomsList();
    } catch (error) {
      console.error(`❌ Error in handleCreateRoom:`, error);
      this.send(ws, 'error', { message: 'Failed to create room: ' + error.message });
    }
  }

  /**
   * Handle player joining a room
   */
  handleJoinRoom(ws, socketId, data) {
    console.log(`📥 [${socketId}] Received join-room:`, data);
    const { roomCode, playerName } = data;
    
    if (!roomCode || !playerName) {
      console.error(`❌ [${socketId}] Invalid join-room data:`, data);
      this.send(ws, 'error', { message: 'Room code and player name required' });
      return;
    }

    // Normalize room code for checking
    const normalizedCode = roomCode.trim().toUpperCase();
    console.log(`🔍 [${socketId}] Checking if room ${normalizedCode} exists...`);
    
    // CRITICAL: Check if room exists FIRST before any join attempt
    const availableRooms = Array.from(this.gameManager.rooms.keys());
    console.log(`🔍 [${socketId}] Available rooms:`, availableRooms);
    
    const matchingRoom = availableRooms.find(r => r.toUpperCase() === normalizedCode);
    
    if (!matchingRoom) {
      console.error(`❌ [${socketId}] Room ${normalizedCode} does NOT exist`);
      console.error(`❌ [${socketId}] Available rooms:`, availableRooms);
      this.send(ws, 'error', { message: 'No room with this code' });
      return;
    }
    
    // Room exists - use the actual room code (with correct case)
    const actualRoomCode = matchingRoom;
    console.log(`✅ [${socketId}] Room found: ${actualRoomCode} (searched for: ${normalizedCode})`);
    
    const existingRoom = this.gameManager.getRoom(actualRoomCode);
    const reconnectingPlayer = existingRoom?.getDisconnectedPlayerByName(playerName);
    // If game already started, only allow rejoin (disconnected player with same name)
    if (existingRoom && existingRoom.phase !== 'lobby') {
      if (!reconnectingPlayer) {
        console.error(`❌ [${socketId}] Room ${actualRoomCode} is in ${existingRoom.phase} - cannot join (not a rejoin)`);
        this.send(ws, 'error', { message: 'Could not join room. Game may have already started.' });
        return;
      }
    }
    const maxPlayers = existingRoom?.settings.maxPlayers || 0;
    if (!reconnectingPlayer && maxPlayers && existingRoom.players.length >= maxPlayers) {
      this.send(ws, 'error', { message: 'Room is full' });
      return;
    }

    console.log(`🔄 [${socketId}] Joining room ${actualRoomCode} as ${playerName}`);
    const gameState = this.gameManager.joinRoom(socketId, actualRoomCode, playerName);
    
    if (!gameState) {
      console.error(`❌ [${socketId}] Failed to join room ${actualRoomCode}`);
      this.send(ws, 'error', { message: 'No room with this code' });
      return;
    }
    if (reconnectingPlayer) this.clearDisconnectTimer(reconnectingPlayer);

    console.log(`✅ [${socketId}] Successfully joined room ${actualRoomCode}`);
    console.log(`👥 Room ${actualRoomCode} now has ${gameState.players.length} players:`, 
      gameState.players.map(p => p.name));

    try {
      // Add socket to room
      this.addSocketToRoom(ws, socketId, actualRoomCode);
      console.log(`✅ [${socketId}] Socket added to room ${actualRoomCode}`);
      
      // Send role if game has started
      if (gameState.phase !== 'lobby') {
        const playerState = gameState.getPlayerState(socketId);
        this.send(ws, 'role-assigned', playerState);
      }

      // Check if player is creator
      const isCreator = this.gameManager.isRoomCreator(socketId, actualRoomCode);
      
      // Prepare players list
      const playersList = gameState.players.map(p => ({
        id: p.id,
        name: p.name,
        isAlive: p.isAlive !== undefined ? p.isAlive : true,
        disconnected: p.disconnected === true
      }));

      console.log(`📤 [${socketId}] Sending room-joined with ${playersList.length} players:`, playersList);

      // Notify the joining player
      const roomJoinedData = {
        isCreator: isCreator,
        players: playersList,
        roomCode: actualRoomCode,
        settings: gameState.settings
      };
      this.send(ws, 'room-joined', roomJoinedData);
      console.log(`✅ [${socketId}] room-joined event sent`);

      // Broadcast to all players in room
      const playerJoinedData = {
        playerId: socketId,
        playerName: playerName,
        players: playersList
      };
      
      console.log(`📤 Broadcasting player-joined to room ${actualRoomCode} with ${playersList.length} players`);
      this.broadcastToRoom(actualRoomCode, 'player-joined', playerJoinedData);

      this.broadcastRoomMembership(actualRoomCode, gameState);
      this.calls.sendState(gameState);
      
      console.log(`✅ player-joined event broadcasted to room ${actualRoomCode}`);
      
      // Broadcast updated room player count
      this.broadcastRoomPlayerCount(actualRoomCode);
      // Real-time: update Available Rooms for all clients
      this.broadcastRoomsList();
    } catch (error) {
      console.error(`❌ Error in handleJoinRoom:`, error);
      this.send(ws, 'error', { message: 'Failed to join room: ' + error.message });
    }
  }

  clearDisconnectTimer(player) {
    const timer = this.disconnectTimers.get(player);
    if (timer) clearTimeout(timer);
    this.disconnectTimers.delete(player);
  }

  broadcastRoomMembership(roomCode, gameState) {
    const firstPlayer = gameState.players[0];
    this.broadcastToRoom(roomCode, 'room-membership-updated', {
      roomCode,
      hostId: firstPlayer && !firstPlayer.disconnected ? firstPlayer.id : null,
      players: gameState.players.map(player => ({
        id: player.id,
        name: player.name,
        role: player.role,
        isAlive: player.isAlive !== undefined ? player.isAlive : true,
        votes: player.votes || 0,
        disconnected: player.disconnected === true
      }))
    });
  }

  scheduleDisconnectExpiry(roomCode, player) {
    this.clearDisconnectTimer(player);
    const timer = setTimeout(() => {
      if (this.disconnectTimers.get(player) !== timer) return;
      this.disconnectTimers.delete(player);
      const gameState = this.gameManager.getRoom(roomCode);
      if (!gameState || !player.disconnected) return;

      gameState.players = gameState.players.filter(existing => existing !== player);
      gameState.promoteConnectedHost();
      if (gameState.players.length === 0) {
        const phaseTimer = this.phaseTimers.get(roomCode);
        if (phaseTimer) clearInterval(phaseTimer);
        this.phaseTimers.delete(roomCode);
        this.gameManager.removeRoom(roomCode);
        this.broadcastRoomsList();
        this.broadcast('room-deleted', { roomCode, message: 'This room expired after all players disconnected.' });
        return;
      }

      this.broadcastRoomMembership(roomCode, gameState);
      this.broadcastRoomPlayerCount(roomCode);
      this.broadcastRoomsList();
    }, DISCONNECT_GRACE_MS);
    timer.unref?.();
    this.disconnectTimers.set(player, timer);
  }

  /**
   * Handle game start
   */
  handleStartGame(ws, socketId, data) {
    const { roomCode } = data;
    const gameState = this.gameManager.getRoom(roomCode);
    
    if (!gameState) {
      this.sendRoomDeleted(ws, roomCode);
      return;
    }

    if (!this.gameManager.isRoomCreator(socketId, roomCode)) {
      this.send(ws, 'error', { message: 'Only room creator can start the game' });
      return;
    }

    if (!gameState.startGame()) {
      this.send(ws, 'error', { message: 'Could not start game (need at least 3 players or already started)' });
      return;
    }

    // Send role to each player (GameState.assignRoles already ran inside startGame())
    gameState.players.forEach(player => {
      const playerState = gameState.getPlayerState(player.id);
      const wsForPlayer = this.findSocketById(player.id);
      if (wsForPlayer && playerState) {
        this.send(wsForPlayer, 'role-assigned', playerState);
      }
    });

    this.broadcastToRoom(roomCode, 'game-started', {
      players: gameState.players.map(p => ({
        id: p.id,
        name: p.name,
        role: p.role,
        isAlive: p.isAlive !== undefined ? p.isAlive : true,
        disconnected: p.disconnected === true
      })),
      investigationResults: gameState.investigationResults || {}
    });
    this.broadcastToMafiaInRoom(roomCode, 'mafia-kill-votes', { votes: [] });

    this.broadcastModeratorMessage(roomCode, 'Night falls. The Mafia awakens...');
    this.startPhaseTimer(roomCode);
    // Real-time: room is now "In Game", update Available Rooms for all clients
    this.broadcastRoomsList();
  }

  handleReturnToLobby(ws, socketId, data) {
    const { roomCode } = data;
    const gameState = this.gameManager.getRoom(roomCode);
    if (!gameState) return this.sendRoomDeleted(ws, roomCode);
    if (!this.gameManager.isRoomCreator(socketId, roomCode)) {
      return this.send(ws, 'error', { message: 'Only the room creator can return everyone to the lobby' });
    }
    if (gameState.phase !== 'ended') return;

    const timer = this.phaseTimers.get(roomCode);
    if (timer) clearInterval(timer);
    this.phaseTimers.delete(roomCode);
    gameState.resetForLobby();
    this.broadcastToRoom(roomCode, 'room-reset', {
      roomCode,
      players: gameState.players.map(player => ({
        id: player.id,
        name: player.name,
        isAlive: true,
        disconnected: false
      }))
    });
    this.broadcastRoomPlayerCount(roomCode);
    this.broadcastRoomsList();
  }

  handleRematch(ws, socketId, data) {
    const { roomCode } = data;
    const gameState = this.gameManager.getRoom(roomCode);
    if (!gameState) return this.sendRoomDeleted(ws, roomCode);
    if (!this.gameManager.isRoomCreator(socketId, roomCode)) {
      return this.send(ws, 'error', { message: 'Only the room creator can start a rematch' });
    }
    if (gameState.phase !== 'ended') return;
    if (gameState.players.filter(player => !player.disconnected).length < 3) {
      return this.send(ws, 'error', { message: 'At least 3 connected players are required to rematch' });
    }

    const timer = this.phaseTimers.get(roomCode);
    if (timer) clearInterval(timer);
    this.phaseTimers.delete(roomCode);
    gameState.resetForLobby();
    this.broadcastToRoom(roomCode, 'room-reset', {
      roomCode,
      players: gameState.players.map(player => ({
        id: player.id,
        name: player.name,
        isAlive: true,
        disconnected: false
      }))
    });
    this.handleStartGame(ws, socketId, { roomCode });
  }

  /**
   * Handle night action
   */
  handleNightAction(ws, socketId, data) {
    const { roomCode, action, target } = data;
    const gameState = this.gameManager.getRoom(roomCode);
    
    if (!gameState) {
      this.sendRoomDeleted(ws, roomCode);
      return;
    }

    const player = gameState.players.find(p => p.id === socketId);
    if (!player) {
      this.send(ws, 'error', { message: 'You are not in this game' });
      return;
    }

    const success = gameState.recordNightAction(socketId, player.role, target);
    
    if (success) {
      // Send confirmation (Officer = 1 investigate per night, Doctor = 1 protect per night)
      this.send(ws, 'night-action-confirmed', { action, target });
      // Mafia: broadcast current kill votes to all mafia so they can see each other's votes
      if (player.role === 'mafia') {
        this.broadcastToMafiaInRoom(roomCode, 'mafia-kill-votes', {
          votes: gameState.getMafiaKillVotes()
        });
      }
      // If all roles have acted, allow ending night early
      if (gameState.allNightActionsSubmitted()) {
        this.broadcastToRoom(roomCode, 'night-ready', {});
      }
      // For Detective/Officer, send result immediately and persist on server for card borders
      if (player.role === 'detective' && target) {
        const targetPlayer = gameState.players.find(p => p.id === target);
        if (targetPlayer) {
          const isMafia = targetPlayer.role === 'mafia';
          if (!gameState.investigationResults) gameState.investigationResults = {};
          gameState.investigationResults[target] = isMafia;
          this.send(ws, 'detective-result', {
            targetId: target,
            targetName: targetPlayer.name,
            isMafia: isMafia
          });
        }
      }
    } else {
      this.send(ws, 'error', { message: 'Invalid night action. You can only perform one action per night, and the target must be alive.' });
    }
  }

  /**
   * Handle finish night early (when all roles have acted)
   */
  handleFinishNight(ws, socketId, data) {
    const { roomCode } = data;
    const gameState = this.gameManager.getRoom(roomCode);
    if (!gameState) {
      this.sendRoomDeleted(ws, roomCode);
      return;
    }
    if (gameState.phase !== 'night') {
      this.send(ws, 'error', { message: 'Not in night phase.' });
      return;
    }
    if (!gameState.allNightActionsSubmitted()) {
      this.send(ws, 'error', { message: 'Not all roles have submitted their action yet.' });
      return;
    }
    if (this.phaseTimers.has(roomCode)) {
      clearInterval(this.phaseTimers.get(roomCode));
      this.phaseTimers.delete(roomCode);
    }
    this.processNightPhase(roomCode);
  }

  /**
   * Handle day vote
   */
  handleVote(ws, socketId, data) {
    const { roomCode, targetId } = data;
    const gameState = this.gameManager.getRoom(roomCode);
    
    if (!gameState) {
      this.sendRoomDeleted(ws, roomCode);
      return;
    }

    const success = gameState.recordVote(socketId, targetId);
    
    if (success) {
      // Count how many alive players have voted
      const alivePlayers = gameState.players.filter(p => p.isAlive).length;
      const playersVoted = gameState.dayHasVoted ? Object.keys(gameState.dayHasVoted).filter(pId => gameState.dayHasVoted[pId]).length : 0;
      
      // Broadcast vote update (all players see who voted for whom)
      this.broadcastToRoom(roomCode, 'vote-cast', {
        voterId: socketId,
        targetId: targetId,
        votes: gameState.players.map(p => ({
          id: p.id,
          votes: p.votes
        })),
        playersVoted: playersVoted,
        alivePlayers: alivePlayers,
        voteBreakdown: gameState.getDayVoteBreakdown()
      });
      // If all alive players have voted, end day phase early
      if (gameState.allAliveHaveVoted()) {
        if (this.phaseTimers.has(roomCode)) {
          clearInterval(this.phaseTimers.get(roomCode));
          this.phaseTimers.delete(roomCode);
        }
        this.processDayPhase(roomCode);
      }
    }
  }

  /**
   * Handle chat message
   */
  handleChatMessage(ws, socketId, data) {
    const { roomCode, message, chatType } = data;
    const gameState = this.gameManager.getRoom(roomCode);
    
    if (!gameState) {
      this.sendRoomDeleted(ws, roomCode);
      return;
    }

    const player = gameState.players.find(p => p.id === socketId);
    if (!player) return;

    const payload = { playerId: socketId, playerName: player.name, message: String(message || '').slice(0, 500) };
    if (data.audio !== undefined) {
      if (gameState.settings.voice === false) return;
      if (typeof data.audio !== 'string' || data.audio.length > MAX_AUDIO_CHARS || !AUDIO_PATTERN.test(data.audio)) {
        return this.send(ws, 'error', { message: 'That voice message could not be sent' });
      }
      payload.message = '';
      payload.audio = data.audio;
      payload.duration = Math.min(30, Math.max(1, Number(data.duration) || 1));
    } else if (!payload.message.trim()) return;

    // Private mafia chat during night
    if (chatType === 'mafia' && gameState.phase === 'night' && player.role === 'mafia') {
      const mafiaPlayers = gameState.players.filter(p => p.role === 'mafia' && p.isAlive);
      mafiaPlayers.forEach(mafiaPlayer => {
        const wsForPlayer = this.findSocketById(mafiaPlayer.id);
        if (wsForPlayer) {
          this.send(wsForPlayer, 'chat-message', {
            ...payload,
            chatType: 'mafia'
          });
        }
      });
    } else {
      // Public chat
      this.broadcastToRoom(roomCode, 'chat-message', {
        ...payload,
        chatType: 'public'
      });
    }
  }

  /**
   * Handle get rooms
   */
  handleGetRooms(ws, socketId) {
    const rooms = this.gameManager.getAvailableRooms();
    this.send(ws, 'rooms-list', { rooms });
  }

  /**
   * Handle leave room (voluntary leave; player returns to main page)
   */
  handleLeaveRoom(ws, socketId, data) {
    const roomCode = this.gameManager.getPlayerRoom(socketId) || (data && data.roomCode);
    this.send(ws, 'leave-room-confirmed', { roomCode });
    if (!roomCode) return;

    const gameState = this.gameManager.getRoom(roomCode);
    const player = gameState?.players.find(item => item.id === socketId);
    if (gameState) {
      this.clearDisconnectTimer(player);
      this.calls.leave(gameState, player);
      gameState.removePlayer(socketId);
      gameState.promoteConnectedHost();
    }
    this.gameManager.playerRooms.delete(socketId);
    this.removeSocketFromRoom(ws, socketId, roomCode);
    this.broadcastRoomPlayerCount(roomCode);
    this.broadcastRoomsList();

    const socketsInRoom = this.roomSockets.get(roomCode);
    if (!gameState || gameState.players.length === 0) {
      if (this.phaseTimers.has(roomCode)) {
        clearInterval(this.phaseTimers.get(roomCode));
        this.phaseTimers.delete(roomCode);
      }
      this.gameManager.removeRoom(roomCode);
      this.broadcastRoomsList();
      this.broadcast('room-deleted', { roomCode, message: 'This room was closed. Returning to main page.' });
    } else if (socketsInRoom?.size) {
      this.broadcastRoomMembership(roomCode, gameState);
    }
  }

  /**
   * Handle kick player (room creator only, lobby only)
   */
  handleKickPlayer(ws, socketId, data) {
    const { roomCode, targetPlayerId } = data || {};
    const gameState = roomCode ? this.gameManager.getRoom(roomCode) : null;
    if (!gameState) {
      this.send(ws, 'error', { message: 'Room not found' });
      return;
    }
    if (gameState.phase !== 'lobby') {
      this.send(ws, 'error', { message: 'Players can only be kicked before the game starts.' });
      return;
    }
    if (!this.gameManager.isRoomCreator(socketId, roomCode)) {
      this.send(ws, 'error', { message: 'Only the room creator can kick players.' });
      return;
    }
    const target = gameState.players.find(p => p.id === targetPlayerId);
    if (!target) {
      this.send(ws, 'error', { message: 'Player not in this room.' });
      return;
    }
    if (targetPlayerId === socketId) {
      this.send(ws, 'error', { message: 'You cannot kick yourself.' });
      return;
    }
    const kickedWs = this.findSocketById(targetPlayerId);
    this.calls.leave(gameState, target);
    gameState.removePlayer(targetPlayerId);
    this.gameManager.playerRooms.delete(targetPlayerId);
    if (kickedWs) {
      this.removeSocketFromRoom(kickedWs, targetPlayerId, roomCode);
      this.send(kickedWs, 'kicked', { roomCode, message: 'You were kicked from the room by the host.' });
    }
    const playersList = gameState.players.map(p => ({
      id: p.id,
      name: p.name,
      isAlive: p.isAlive !== undefined ? p.isAlive : true,
      disconnected: p.disconnected === true
    }));
    this.broadcastToRoom(roomCode, 'player-kicked', {
      kickedPlayerId: targetPlayerId,
      kickedPlayerName: target.name,
      players: playersList
    });
    this.broadcastRoomPlayerCount(roomCode);
    this.broadcastRoomsList();
  }

  /**
   * Handle check room status
   */
  handleCheckRoom(ws, socketId, data) {
    try {
      let { roomCode } = data || {};
      
      if (!roomCode) {
        console.log(`❌ [${socketId}] check-room: No room code provided`);
        this.send(ws, 'room-status', { 
          exists: false,
          message: 'Room code is required',
          roomCode: null
        });
        return;
      }

      // Normalize room code (uppercase, trim)
      roomCode = roomCode.trim().toUpperCase();
      
      console.log(`🔍 [${socketId}] Checking room: ${roomCode}`);
      const availableRooms = Array.from(this.gameManager.rooms.keys());
      console.log(`🔍 [${socketId}] Available rooms:`, availableRooms);
      
      // Try exact match first
      let roomInfo = this.gameManager.getRoomInfo(roomCode);
      
      // If not found, try case-insensitive search
      if (!roomInfo) {
        const matchingRoom = availableRooms.find(r => r.toUpperCase() === roomCode);
        
        if (matchingRoom) {
          console.log(`🔍 [${socketId}] Found room with different case: ${matchingRoom} -> ${roomCode}`);
          roomInfo = this.gameManager.getRoomInfo(matchingRoom);
          if (roomInfo) {
            roomInfo.roomCode = matchingRoom;
          }
        }
      }
      
      if (roomInfo) {
        console.log(`✅ [${socketId}] Room ${roomCode} found:`, {
          phase: roomInfo.phase,
          playerCount: roomInfo.playerCount,
          canJoin: roomInfo.canJoin
        });
        this.send(ws, 'room-status', {
          ...roomInfo,
          exists: true
        });
        console.log(`📤 [${socketId}] room-status event sent successfully`);
      } else {
        console.log(`❌ [${socketId}] Room ${roomCode} not found`);
        this.send(ws, 'room-status', { 
          roomCode: roomCode,
          exists: false,
          message: 'Room does not exist',
          phase: null,
          playerCount: 0,
          canJoin: false
        });
        console.log(`📤 [${socketId}] room-status (not found) event sent successfully`);
      }
    } catch (error) {
      console.error(`❌ [${socketId}] Error in handleCheckRoom:`, error);
      this.send(ws, 'room-status', {
        exists: false,
        message: 'Error checking room: ' + error.message,
        roomCode: data?.roomCode || null
      });
    }
  }

  handleUpdateSettings(ws, socketId, data) {
    const roomCode = data?.roomCode;
    const gameState = roomCode ? this.gameManager.getRoom(roomCode) : null;
    if (!gameState) return this.sendRoomDeleted(ws, roomCode);
    if (!this.gameManager.isRoomCreator(socketId, roomCode)) {
      return this.send(ws, 'error', { message: 'Only the room creator can change settings' });
    }
    if (gameState.phase !== 'lobby') {
      return this.send(ws, 'error', { message: 'Settings can only change in the waiting room' });
    }

    const incoming = data.settings && typeof data.settings === 'object' ? data.settings : {};
    const settings = { ...gameState.settings, ...incoming };
    if (typeof incoming.isPrivate !== 'boolean') settings.isPrivate = gameState.settings.isPrivate;
    if (Number.isFinite(incoming.maxPlayers)) {
      settings.maxPlayers = incoming.maxPlayers <= 0 ? 0 : Math.max(3, Math.floor(incoming.maxPlayers));
    }
    gameState.settings = settings;
    this.broadcastToRoom(roomCode, 'settings-updated', { settings });
    if (settings.video === false) this.calls.end(gameState);
    this.broadcastRoomsList();
  }

  /**
   * Handle request for current room state
   */
  handleRequestRoomState(ws, socketId, data) {
    console.log(`📥 [${socketId}] ===== HANDLING REQUEST ROOM STATE =====`);
    const { roomCode } = data || {};
    
    if (!roomCode) {
      console.error(`❌ [${socketId}] No room code provided for room state request`);
      this.send(ws, 'room-state', { error: 'Room code is required' });
      return;
    }

    const normalizedCode = roomCode.trim().toUpperCase();
    const availableRooms = Array.from(this.gameManager.rooms.keys());
    const matchingRoom = availableRooms.find(r => r.toUpperCase() === normalizedCode);
    const targetRoom = matchingRoom || normalizedCode;

    console.log(`🔍 [${socketId}] Requesting state for room: ${targetRoom}`);
    
    const gameState = this.gameManager.getRoom(targetRoom);
    
    if (!gameState) {
      console.error(`❌ [${socketId}] Room ${targetRoom} not found for state request`);
      this.send(ws, 'room-state', { error: 'Room not found', roomCode: targetRoom });
      this.sendRoomDeleted(ws, targetRoom);
      return;
    }

    const isCreator = this.gameManager.isRoomCreator(socketId, targetRoom);
    const playersList = gameState.players.map(p => ({
      id: p.id,
      name: p.name,
      isAlive: p.isAlive !== undefined ? p.isAlive : true,
      disconnected: p.disconnected === true
    }));

    console.log(`📤 [${socketId}] Preparing room-state response with ${playersList.length} players`);
    
    const roomStateData = {
      roomCode: targetRoom,
      isCreator: isCreator,
      settings: gameState.settings,
      players: playersList,
      phase: gameState.phase,
      timeRemaining: gameState.timeRemaining != null ? gameState.timeRemaining : 0,
      nightNumber: gameState.nightNumber || null,
      investigationResults: gameState.investigationResults || {}
    };
    if (gameState.phase === 'day') {
      roomStateData.voteBreakdown = gameState.getDayVoteBreakdown();
      roomStateData.players = gameState.players.map(p => ({
        id: p.id,
        name: p.name,
        isAlive: p.isAlive !== undefined ? p.isAlive : true,
        votes: p.votes || 0,
        disconnected: p.disconnected === true
      }));
    }
    
    console.log(`📤 [${socketId}] Emitting room-state event with data:`, JSON.stringify(roomStateData, null, 2));
    this.send(ws, 'room-state', roomStateData);
    console.log(`✅ [${socketId}] room-state event sent successfully`);
  }

  /**
   * Broadcast online player count to all clients
   */
  broadcastOnlineCount() {
    const onlineCount = this.wss.clients.size;
    console.log(`📊 Broadcasting online count: ${onlineCount}`);
    this.broadcast('online-count-update', { 
      onlineCount: onlineCount,
      timestamp: Date.now()
    });
  }

  /**
   * Broadcast room player count to all players in a room
   */
  broadcastRoomPlayerCount(roomCode) {
    const socketsInRoom = this.roomSockets.get(roomCode);
    const playerCount = socketsInRoom ? socketsInRoom.size : 0;
    console.log(`📊 Broadcasting room ${roomCode} player count: ${playerCount}`);
    this.broadcastToRoom(roomCode, 'room-player-count-update', {
      roomCode: roomCode,
      playerCount: playerCount,
      timestamp: Date.now()
    });
  }

  /**
   * Broadcast available rooms list to all connected clients (real-time Available Rooms)
   */
  broadcastRoomsList() {
    const rooms = this.gameManager.getAvailableRooms();
    this.broadcast('rooms-list', { rooms });
  }

  /**
   * Notify a client that the room no longer exists (deleted or never existed); client should return to main page.
   */
  sendRoomDeleted(ws, roomCode) {
    this.send(ws, 'room-deleted', {
      roomCode: roomCode || null,
      message: 'This room no longer exists or was closed. Returning to main page.'
    });
  }

  /**
  * Handle disconnect with a grace period for refresh/reconnect.
   */
  handleDisconnect(ws, socketId) {
    const roomCode = this.gameManager.getPlayerRoom(socketId);
    console.log(`Player disconnected: ${socketId}`);
    const gameState = roomCode ? this.gameManager.getRoom(roomCode) : null;
    const disconnectedPlayer = gameState?.players.find(player => player.id === socketId);
    
    this.calls.leave(gameState, disconnectedPlayer);
    // Remove from game room first
    this.gameManager.leaveRoom(socketId);
    if (roomCode && disconnectedPlayer) this.scheduleDisconnectExpiry(roomCode, disconnectedPlayer);
    
    // Remove from online tracking
    this.onlinePlayers.delete(ws);
    
    if (roomCode) {
      // Remove from room tracking
      this.removeSocketFromRoom(ws, socketId, roomCode);
      // Broadcast updated room count to remaining players
      this.broadcastRoomPlayerCount(roomCode);
      // Real-time: update Available Rooms for all clients (player count changed or room removed)
      this.broadcastRoomsList();
      const socketsInRoom = this.roomSockets.get(roomCode);
      if (gameState && gameState.players.length === 0) {
        if (this.phaseTimers.has(roomCode)) {
          clearInterval(this.phaseTimers.get(roomCode));
          this.phaseTimers.delete(roomCode);
        }
        this.gameManager.removeRoom(roomCode);
        this.broadcastRoomsList(); // List changed (room removed)
        this.broadcast('room-deleted', { roomCode, message: 'This room was closed. Returning to main page.' });
      } else if (gameState && socketsInRoom?.size) {
        this.broadcastRoomMembership(roomCode, gameState);
      }
    }
    
    // Broadcast updated online count
    setTimeout(() => {
      this.broadcastOnlineCount();
    }, 100);
  }

  /**
   * Find WebSocket by socket ID
   */
  findSocketById(socketId) {
    for (const [ws, id] of this.onlinePlayers.entries()) {
      if (id === socketId) {
        return ws;
      }
    }
    return null;
  }

  /**
   * Broadcast moderator message
   */
  broadcastModeratorMessage(roomCode, message) {
    this.broadcastToRoom(roomCode, 'moderator-message', {
      message: message,
      timestamp: Date.now()
    });
  }

  /**
   * Start phase timer
   */
  startPhaseTimer(roomCode) {
    // Clear existing timer
    if (this.phaseTimers.has(roomCode)) {
      clearInterval(this.phaseTimers.get(roomCode));
    }

    const gameState = this.gameManager.getRoom(roomCode);
    if (!gameState) return;

    const timing = require('../config').getTiming();
    let timeRemaining = gameState.phase === 'night' ? timing.nightRoundTime : timing.dayRoundTime;

    const timer = setInterval(() => {
      timeRemaining--;
      
      this.broadcastToRoom(roomCode, 'phase-update', {
        phase: gameState.phase,
        timeRemaining: timeRemaining,
        nightNumber: gameState.nightNumber || null
      });

      if (timeRemaining <= 0) {
        clearInterval(timer);
        this.phaseTimers.delete(roomCode);
        
        if (gameState.phase === 'night') {
          this.processNightPhase(roomCode);
        } else {
          this.processDayPhase(roomCode);
        }
      }
    }, 1000);
    
    this.phaseTimers.set(roomCode, timer);
  }

  /**
   * Process night phase results
   */
  processNightPhase(roomCode) {
    const gameState = this.gameManager.getRoom(roomCode);
    if (!gameState) return;

    const results = RoleManager.processNightActions(gameState.nightActions, gameState.players);

    // Apply deaths (single source of truth — RoleManager no longer mutates players)
    gameState.transitionToDay(results);

    const killed = results.deaths
      .map(playerId => gameState.players.find(p => p.id === playerId))
      .filter(Boolean);

    const roleNames = { mafia: 'Mafia', detective: 'Officer', doctor: 'Doctor', citizen: 'Citizen' };
    const reveal = gameState.settings?.revealRoles !== false;
    if (killed.length > 0) {
      killed.forEach(player => {
        const roleText = reveal && player.role ? ` Their role: ${roleNames[player.role] || player.role}.` : '';
        this.broadcastModeratorMessage(
          roomCode,
          `${player.name} was killed last night.${roleText}`
        );
      });
    } else {
      this.broadcastModeratorMessage(roomCode, 'No one died last night.');
    }

    // Check win condition (expects players array)
    const winResult = WinCondition.checkWinCondition(gameState.players);
    if (winResult) {
      gameState.phase = 'ended';
      gameState.winner = winResult.winner;
      gameState.timeRemaining = 0;
      this.broadcastToRoom(roomCode, 'game-ended', {
        ...winResult,
        gameEnded: true,
        players: gameState.players.map(({ name, role, isAlive }) => ({ name, role, isAlive }))
      });
      return;
    }
    this.broadcastToRoom(roomCode, 'day-phase', {
      players: gameState.players.map(p => ({
        id: p.id,
        name: p.name,
        role: !p.isAlive && reveal ? p.role : null,
        isAlive: p.isAlive !== undefined ? p.isAlive : true,
        votes: p.votes || 0,
        disconnected: p.disconnected === true
      })),
      investigationResults: gameState.investigationResults || {},
      voteBreakdown: gameState.getDayVoteBreakdown()
    });
    this.startPhaseTimer(roomCode);
  }

  /**
   * Process day phase results
   */
  processDayPhase(roomCode) {
    const gameState = this.gameManager.getRoom(roomCode);
    if (!gameState) return;

    const votedOut = gameState.processVotes();
    
    if (votedOut) {
      this.broadcastModeratorMessage(
        roomCode,
        `${votedOut.name} was voted out by the town.`
      );
    } else {
      this.broadcastModeratorMessage(roomCode, "It's a draw. No one was eliminated.");
    }

    // Check win condition (expects players array)
    const winResult = WinCondition.checkWinCondition(gameState.players);
    if (winResult) {
      gameState.phase = 'ended';
      gameState.winner = winResult.winner;
      gameState.timeRemaining = 0;
      this.broadcastToRoom(roomCode, 'game-ended', {
        ...winResult,
        gameEnded: true,
        players: gameState.players.map(({ name, role, isAlive }) => ({ name, role, isAlive }))
      });
      return;
    }

    // Start next night phase
    gameState.transitionToNight();
    this.broadcastModeratorMessage(roomCode, 'Night falls. The Mafia awakens...');
    const timing = require('../config').getTiming();
    this.broadcastToRoom(roomCode, 'night-phase', {
      players: gameState.players.map(p => ({
        id: p.id,
        name: p.name,
        role: !p.isAlive && gameState.settings?.revealRoles !== false ? p.role : null,
        isAlive: p.isAlive !== undefined ? p.isAlive : true,
        disconnected: p.disconnected === true
      })),
      timeRemaining: timing.nightRoundTime,
      nightNumber: gameState.nightNumber || null
    });
    this.broadcastToMafiaInRoom(roomCode, 'mafia-kill-votes', { votes: [] });
    if (gameState.nightNumber === 2) this.broadcastToRoom(roomCode, 'night-ready', {});
    this.startPhaseTimer(roomCode);
  }
}

module.exports = SocketHandlers;
