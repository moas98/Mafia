import { DurableObject } from "cloudflare:workers";

function randomId() {
  return crypto.randomUUID();
}

function assignRoles(count) {
  const mafiaCount = Math.max(1, Math.floor(count / 3));
  const roles = [
    ...Array(mafiaCount).fill("mafia"),
    ...(count >= 4 ? ["detective"] : []),
    ...(count >= 5 ? ["doctor"] : [])
  ];
  while (roles.length < count) roles.push("citizen");
  for (let i = roles.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [roles[i], roles[j]] = [roles[j], roles[i]];
  }
  return roles;
}

export class MafiaRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.rooms = new Map();
    this.sockets = new Map();
  }

  send(ws, event, data = {}) {
    if (ws.readyState === 1) ws.send(JSON.stringify({ event, data }));
  }

  broadcast(roomCode, event, data = {}) {
    for (const [ws, metadata] of this.sockets) {
      if (metadata.roomCode === roomCode) this.send(ws, event, data);
    }
  }

  roomPlayers(room) {
    return room.players.map((player) => ({
      id: player.id,
      name: player.name,
      role: room.phase === "lobby" ? null : player.role,
      isAlive: player.isAlive,
      disconnected: player.disconnected
    }));
  }

  broadcastRooms() {
    const rooms = [...this.rooms.entries()].map(([roomCode, room]) => ({
      roomCode,
      phase: room.phase,
      playerCount: room.players.length,
      maxPlayers: 10,
      canJoin: room.phase === "lobby"
    }));
    for (const ws of this.sockets.keys()) this.send(ws, "rooms-list", { rooms });
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const socketId = randomId();
    this.sockets.set(server, { socketId, roomCode: null });
    server.accept();

    this.send(server, "connected", {
      message: "Connected to Mafia server",
      socketId,
      onlineCount: this.sockets.size
    });
    this.broadcastRooms();

    server.addEventListener("message", (event) => {
      const raw = typeof event.data === "string" ? event.data : String(event.data);
      const index = raw.indexOf("@@@");
      const eventName = (index >= 0 ? raw.slice(0, index) : raw).trim();
      let data = {};
      if (index >= 0) {
        try { data = JSON.parse(raw.slice(index + 3)) || {}; } catch {}
      }
      this.handleMessage(server, socketId, eventName, data);
    });
    server.addEventListener("close", () => this.handleDisconnect(server, socketId));

    return new Response(null, { status: 101, webSocket: client });
  }

  handleDisconnect(ws, socketId) {
    const metadata = this.sockets.get(ws);
    const roomCode = metadata?.roomCode;
    this.sockets.delete(ws);
    if (roomCode) {
      const room = this.rooms.get(roomCode);
      const player = room?.players.find((item) => item.id === socketId);
      if (player) player.disconnected = true;
      if (room) this.broadcast(roomCode, "room-state", { room });
    }
  }

  handleMessage(ws, socketId, eventName, data) {
    switch (eventName) {
      case "create-room": this.createRoom(ws, socketId, data); break;
      case "join-room": this.joinRoom(ws, socketId, data); break;
      case "get-rooms": this.broadcastRooms(); break;
      case "check-room": this.checkRoom(ws, data.roomCode); break;
      case "leave-room": this.leaveRoom(ws, socketId, data.roomCode); break;
      case "chat-message": this.chatMessage(ws, socketId, data); break;
      case "start-game": this.startGame(ws, socketId, data.roomCode); break;
      case "night-action": this.nightAction(ws, socketId, data); break;
      case "finish-night": this.finishNight(data.roomCode); break;
      case "vote": this.vote(ws, socketId, data); break;
      case "request-room-state": this.requestRoomState(ws, data.roomCode); break;
      default: this.send(ws, "error", { message: `Unknown event: ${eventName}` });
    }
  }

  createRoom(ws, socketId, data) {
    const code = String(data.roomCode || "").trim().toUpperCase();
    const name = String(data.playerName || "").trim();
    if (!code || !name) return this.send(ws, "error", { message: "Room code and player name required" });
    if (this.rooms.has(code)) return this.send(ws, "error", { message: "Room code already exists" });
    const room = {
      code,
      phase: "lobby",
      round: 0,
      nightNumber: 0,
      players: [{ id: socketId, name, role: null, isAlive: true, disconnected: false }],
      nightActions: {},
      votes: {}
    };
    this.rooms.set(code, room);
    this.sockets.get(ws).roomCode = code;
    this.send(ws, "room-joined", { isCreator: true, roomCode: code, players: this.roomPlayers(room) });
    this.broadcast(code, "player-joined", { playerId: socketId, playerName: name, players: this.roomPlayers(room) });
    this.broadcastRooms();
  }

  joinRoom(ws, socketId, data) {
    const code = String(data.roomCode || "").trim().toUpperCase();
    const name = String(data.playerName || "").trim();
    const room = this.rooms.get(code);
    if (!room) return this.send(ws, "error", { message: "No room with this code" });
    if (room.phase !== "lobby") return this.send(ws, "error", { message: "Could not join room. Game may have already started." });
    if (room.players.length >= 10) return this.send(ws, "error", { message: "Room is full" });
    room.players.push({ id: socketId, name, role: null, isAlive: true, disconnected: false });
    this.sockets.get(ws).roomCode = code;
    this.send(ws, "room-joined", { isCreator: false, roomCode: code, players: this.roomPlayers(room) });
    this.broadcast(code, "player-joined", { playerId: socketId, playerName: name, players: this.roomPlayers(room) });
    this.broadcastRooms();
  }

  checkRoom(ws, roomCode) {
    const code = String(roomCode || "").trim().toUpperCase();
    const room = this.rooms.get(code);
    this.send(ws, "room-status", room
      ? { exists: true, roomCode: code, phase: room.phase, playerCount: room.players.length, canJoin: room.phase === "lobby" }
      : { exists: false, roomCode: code, phase: null, playerCount: 0, canJoin: false });
  }

  leaveRoom(ws, socketId, roomCode) {
    if (!roomCode) return;
    const room = this.rooms.get(roomCode);
    if (!room) return;
    room.players = room.players.filter((player) => player.id !== socketId);
    this.sockets.get(ws).roomCode = null;
    this.send(ws, "leave-room-confirmed", { roomCode });
    if (room.players.length === 0) {
      this.rooms.delete(roomCode);
      for (const client of this.sockets.keys()) this.send(client, "room-deleted", { roomCode });
    } else {
      this.broadcast(roomCode, "room-state", { room });
    }
    this.broadcastRooms();
  }

  chatMessage(ws, socketId, data) {
    const room = this.rooms.get(data.roomCode);
    const player = room?.players.find((item) => item.id === socketId);
    if (!player) return;
    this.broadcast(data.roomCode, "chat-message", {
      playerName: player.name,
      message: String(data.message || "").slice(0, 500),
      chatType: data.chatType || "public"
    });
  }

  startGame(ws, socketId, roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room) return this.send(ws, "room-deleted", { roomCode });
    if (room.players[0]?.id !== socketId) return this.send(ws, "error", { message: "Only room creator can start the game" });
    if (room.players.length < 3) return this.send(ws, "error", { message: "At least 3 players are required" });
    const roles = assignRoles(room.players.length);
    room.players.forEach((player, index) => { player.role = roles[index]; });
    room.phase = "night";
    room.round = 1;
    room.nightNumber = 1;
    room.nightActions = {};
    room.votes = {};

    this.broadcast(roomCode, "game-started", { players: this.roomPlayers(room) });
    room.players.forEach((player) => {
      for (const [client, metadata] of this.sockets) {
        if (metadata.socketId === player.id) this.send(client, "role-assigned", { role: player.role });
      }
    });
    this.broadcast(roomCode, "phase-update", { phase: "night", round: room.round, nightNumber: room.nightNumber, timeRemaining: 60 });
    this.broadcastRooms();
  }

  nightAction(ws, socketId, data) {
    const room = this.rooms.get(data.roomCode);
    const player = room?.players.find((item) => item.id === socketId);
    if (!room || room.phase !== "night" || !player || !player.isAlive) return;
    if (player.role !== data.action) return;
    room.nightActions[socketId] = data.target;
    this.send(ws, "night-action-confirmed", { action: data.action });
  }

  finishNight(roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room || room.phase !== "night") return;
    const mafia = room.players.filter((player) => player.role === "mafia" && player.isAlive);
    const doctor = room.players.find((player) => player.role === "doctor" && player.isAlive);
    const votes = {};
    for (const player of mafia) {
      const target = room.nightActions[player.id];
      if (target) votes[target] = (votes[target] || 0) + 1;
    }
    let targetId = null;
    const counts = Object.entries(votes);
    if (counts.length === 1) targetId = counts[0][0];
    if (doctor && room.nightActions[doctor.id] === targetId) targetId = null;
    if (targetId) {
      const target = room.players.find((player) => player.id === targetId);
      if (target) target.isAlive = false;
    }
    room.phase = "day";
    room.votes = {};
    this.broadcast(roomCode, "phase-update", { phase: "day", round: room.round, timeRemaining: 60 });
  }

  vote(ws, socketId, data) {
    const room = this.rooms.get(data.roomCode);
    if (!room || room.phase !== "day") return;
    room.votes[socketId] = data.targetId || null;
    this.broadcast(data.roomCode, "vote-cast", { voterId: socketId, targetId: data.targetId });
  }

  requestRoomState(ws, roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room) return this.send(ws, "room-deleted", { roomCode });
    this.send(ws, "room-state", { room });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/ws") {
      const id = env.MAFIA_DO.idFromName("global");
      return env.MAFIA_DO.get(id).fetch(request);
    }
    if (url.pathname === "/health") {
      return Response.json({ status: "ok", websocketPath: "/ws" });
    }
    return env.ASSETS.fetch(request);
  }
};
