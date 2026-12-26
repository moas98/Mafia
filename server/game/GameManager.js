/**
 * Manages all game rooms
 */
class GameManager {
  constructor() {
    this.rooms = new Map(); // roomCode -> GameState
    this.playerRooms = new Map(); // playerId -> roomCode
  }

  /**
   * Create a new game room
   * @param {string} roomCode - Room code
   * @returns {GameState} New game state
   */
  createRoom(roomCode, settings = {}) {
    const GameState = require('./GameState');
    const gameState = new GameState(roomCode);
    gameState.settings = { ...gameState.settings, ...settings };
    this.rooms.set(roomCode, gameState);
    return gameState;
  }

  /**
   * Get game room
   * @param {string} roomCode - Room code
   * @returns {GameState|null} Game state or null
   */
  getRoom(roomCode) {
    return this.rooms.get(roomCode) || null;
  }

  /**
   * Join player to room - FIXED: Only joins existing rooms, doesn't create new ones
   * @param {string} playerId - Socket ID
   * @param {string} roomCode - Room code
   * @param {string} playerName - Player name
   * @returns {GameState|null} Game state or null (null if room doesn't exist)
   */
  joinRoom(playerId, roomCode, playerName) {
    // Normalize room code
    roomCode = roomCode.trim().toUpperCase();
    
    let gameState = this.getRoom(roomCode);
    
    // If not found, try case-insensitive search
    if (!gameState) {
      const availableRooms = Array.from(this.rooms.keys());
      const matchingRoom = availableRooms.find(r => r.toUpperCase() === roomCode);
      
      if (matchingRoom) {
        console.log(`🔍 Found existing room with different case: ${matchingRoom} -> using ${matchingRoom}`);
        gameState = this.getRoom(matchingRoom);
        roomCode = matchingRoom; // Use the actual room code
      }
    }
    
    // FIXED: Don't create room if it doesn't exist - only join existing rooms
    if (!gameState) {
      console.log(`❌ Room ${roomCode} does not exist - cannot join`);
      return null; // Room doesn't exist
    }
    
    // Rejoin: if a disconnected player with this name exists, reclaim that slot
    const reconnected = gameState.reconnectPlayerByName(playerName, playerId);
    if (reconnected) {
      this.playerRooms.set(playerId, roomCode);
      console.log(`✅ Player ${playerName} (${playerId}) reconnected to room ${roomCode}`);
      return gameState;
    }

    if (gameState.phase === 'lobby') {
      const limit = gameState.settings.maxPlayers || 0;
      if (limit && gameState.players.length >= limit) return null;
      gameState.addPlayer(playerId, playerName);
      this.playerRooms.set(playerId, roomCode);
      console.log(`✅ Player ${playerName} (${playerId}) joined room ${roomCode}`);
      return gameState;
    }

    return null; // Can't join after game started (and not reconnecting)
  }

  /**
   * Mark player as disconnected (room stays alive for rejoin on refresh)
   * @param {string} playerId - Socket ID
   */
  leaveRoom(playerId) {
    const roomCode = this.playerRooms.get(playerId);
    if (roomCode) {
      const gameState = this.getRoom(roomCode);
      if (gameState) {
        gameState.disconnectPlayer(playerId);
        // Keep room alive even when all players disconnect (allow rejoin)
      }
      this.playerRooms.delete(playerId);
    }
  }

  /**
   * Get player's room
   * @param {string} playerId - Socket ID
   * @returns {string|null} Room code or null
   */
  getPlayerRoom(playerId) {
    return this.playerRooms.get(playerId) || null;
  }

  /**
   * Check if player is room creator (first player)
   * @param {string} playerId - Socket ID
   * @param {string} roomCode - Room code
   * @returns {boolean} True if creator
   */
  isRoomCreator(playerId, roomCode) {
    const gameState = this.getRoom(roomCode);
    if (!gameState || gameState.players.length === 0) return false;
    return gameState.players[0].id === playerId;
  }

  /**
   * Get list of all available rooms
   * @returns {Array} Array of room info objects
   */
  getAvailableRooms() {
    const rooms = [];
    this.rooms.forEach((gameState, roomCode) => {
      if (gameState.settings.isPrivate) return;
      const maxPlayers = gameState.settings.maxPlayers || null;
      rooms.push({
        roomCode: roomCode,
        phase: gameState.phase,
        playerCount: gameState.players.length,
        maxPlayers,
        canJoin: gameState.phase === 'lobby' && (!maxPlayers || gameState.players.length < maxPlayers)
      });
    });
    return rooms;
  }

  /**
   * Check if room exists
   * @param {string} roomCode - Room code
   * @returns {boolean} True if room exists
   */
  roomExists(roomCode) {
    return this.rooms.has(roomCode);
  }

  /**
   * Remove room (call when everyone has left)
   * @param {string} roomCode - Room code
   */
  removeRoom(roomCode) {
    const gameState = this.rooms.get(roomCode);
    if (gameState) {
      this.rooms.delete(roomCode);
      // Clear any playerRooms entries that still pointed here (defensive)
      for (const [playerId, code] of this.playerRooms.entries()) {
        if (code === roomCode) this.playerRooms.delete(playerId);
      }
      console.log(`🗑️ Room ${roomCode} removed (everyone left).`);
    }
  }

  /**
   * Get room info
   * @param {string} roomCode - Room code
   * @returns {Object|null} Room info or null
   */
  getRoomInfo(roomCode) {
    const gameState = this.getRoom(roomCode);
    if (!gameState) return null;
    const maxPlayers = gameState.settings.maxPlayers || null;

    return {
      roomCode: roomCode,
      phase: gameState.phase,
      playerCount: gameState.players.length,
      maxPlayers,
      players: gameState.players.map(p => ({
        id: p.id,
        name: p.name,
        isAlive: p.isAlive,
        disconnected: p.disconnected === true
      })),
      canJoin: gameState.phase === 'lobby' && (!maxPlayers || gameState.players.length < maxPlayers)
    };
  }
}

module.exports = GameManager;
