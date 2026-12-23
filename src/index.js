import { DurableObject } from "cloudflare:workers";

function randomId() {
  return crypto.randomUUID();
}

function assignRoles(count) {
  let mafiaCount = Math.floor(count / 3);
  if (mafiaCount < 1) mafiaCount = 1;
  if (mafiaCount >= count - 2) mafiaCount = Math.max(1, count - 3);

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

function getRoleImage(role) {
  const imageMap = {
    citizen: "/images/citizen.jpg",
    mafia: "/images/mafia.jpg",
    detective: "/images/officer.jpg",
    doctor: "/images/doctor.jpg"
  };
  return imageMap[role] || "/images/citizen.jpg";
}

function checkWinCondition(players) {
  const alivePlayers = players.filter((p) => p.isAlive);
  if (alivePlayers.length === 0) {
    return { winner: "draw", reason: "All players have been eliminated." };
  }
  const aliveMafia = alivePlayers.filter((p) => p.role === "mafia");
  const aliveCitizens = alivePlayers.filter(
    (p) => p.role === "citizen" || p.role === "detective" || p.role === "doctor"
  );

  if (aliveMafia.length >= aliveCitizens.length && aliveCitizens.length > 0) {
    return {
      winner: "mafia",
      reason: "Mafia outnumber the citizens!"
    };
  }

  if (aliveMafia.length === 0 && aliveCitizens.length > 0) {
    return {
      winner: "citizens",
      reason: "All Mafia members have been eliminated!"
    };
  }

  return null;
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
    const voteCounts = {};
    if (room.votes) {
      for (const targetId of Object.values(room.votes)) {
        if (targetId) voteCounts[targetId] = (voteCounts[targetId] || 0) + 1;
      }
    }
    return room.players.map((player) => ({
      id: player.id,
      name: player.name,
      role: room.phase === "ended" ? player.role : null,
      isAlive: player.isAlive,
      disconnected: player.disconnected,
      votes: voteCounts[player.id] || 0
    }));
  }

  getVoteBreakdown(room) {
    if (!room.votes) return [];
    const breakdown = [];
    for (const [voterId, targetId] of Object.entries(room.votes)) {
      if (!targetId) continue;
      const voter = room.players.find((p) => p.id === voterId);
      const target = room.players.find((p) => p.id === targetId);
      if (voter && target) {
        breakdown.push({
          voterId: voter.id,
          voterName: voter.name,
          targetId: target.id,
          targetName: target.name
        });
      }
    }
    return breakdown;
  }

  buildRoomState(room, socketId) {
    return {
      roomCode: room.code,
      players: this.roomPlayers(room),
      isCreator: room.players[0]?.id === socketId,
      phase: room.phase,
      round: room.round,
      nightNumber: room.nightNumber,
      timeRemaining: room.timeRemaining || 0,
      voteBreakdown: this.getVoteBreakdown(room),
      investigationResults: room.investigationResults?.[socketId] || {}
    };
  }

  broadcastRoomState(roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room) return;
    for (const [ws, metadata] of this.sockets) {
      if (metadata.roomCode === roomCode) {
        this.send(ws, "room-state", this.buildRoomState(room, metadata.socketId));
      }
    }
  }

  clearRoomTimer(room) {
    if (room && room.timer) {
      clearInterval(room.timer);
      room.timer = null;
    }
  }

  startPhaseTimer(roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room) return;
    this.clearRoomTimer(room);

    room.timer = setInterval(() => {
      const currentRoom = this.rooms.get(roomCode);
      if (!currentRoom || (currentRoom.phase !== "night" && currentRoom.phase !== "day")) {
        this.clearRoomTimer(currentRoom || room);
        return;
      }

      currentRoom.timeRemaining = Math.max(0, (currentRoom.timeRemaining || 0) - 1);
      this.broadcast(roomCode, "phase-update", {
        phase: currentRoom.phase,
        round: currentRoom.round,
        nightNumber: currentRoom.nightNumber,
        timeRemaining: currentRoom.timeRemaining
      });

      if (currentRoom.timeRemaining <= 0) {
        this.clearRoomTimer(currentRoom);
        if (currentRoom.phase === "night") {
          this.finishNight(roomCode);
        } else if (currentRoom.phase === "day") {
          this.finishDay(roomCode);
        }
      }
    }, 1000);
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
      if (room) {
        const player = room.players.find((item) => item.id === socketId);
        if (player) player.disconnected = true;
        this.broadcastRoomState(roomCode);
      }
    }
  }

  handleMessage(ws, socketId, eventName, data) {
    switch (eventName) {
      case "create-room": this.createRoom(ws, socketId, data); break;
      case "join-room": this.joinRoom(ws, socketId, data); break;
      case "get-rooms": this.broadcastRooms(); break;
      case "check-room": this.checkRoom(ws, data.roomCode); break;
      case "leave-room": this.leaveRoom(ws, socketId, data.roomCode); break;
      case "kick-player": this.kickPlayer(ws, socketId, data); break;
      case "chat-message": this.chatMessage(ws, socketId, data); break;
      case "start-game": this.startGame(ws, socketId, data.roomCode); break;
      case "night-action": this.nightAction(ws, socketId, data); break;
      case "finish-night": this.finishNight(data.roomCode); break;
      case "vote": this.vote(ws, socketId, data); break;
      case "request-room-state": this.requestRoomState(ws, socketId, data.roomCode); break;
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
      timeRemaining: 0,
      timer: null,
      players: [{ id: socketId, name, role: null, isAlive: true, disconnected: false }],
      nightActions: {},
      votes: {},
      investigationResults: {}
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
    const meta = this.sockets.get(ws);
    if (meta) meta.roomCode = null;
    this.send(ws, "leave-room-confirmed", { roomCode });
    if (room.players.length === 0) {
      this.clearRoomTimer(room);
      this.rooms.delete(roomCode);
      for (const client of this.sockets.keys()) this.send(client, "room-deleted", { roomCode });
    } else {
      this.broadcastRoomState(roomCode);
    }
    this.broadcastRooms();
  }

  kickPlayer(ws, socketId, data) {
    const room = this.rooms.get(data.roomCode);
    if (!room) return;
    if (room.players[0]?.id !== socketId) {
      return this.send(ws, "error", { message: "Only room creator can kick players" });
    }
    const targetId = data.targetPlayerId;
    if (!targetId || targetId === socketId) return;
    const target = room.players.find((p) => p.id === targetId);
    if (!target) return;

    room.players = room.players.filter((p) => p.id !== targetId);
    for (const [client, meta] of this.sockets) {
      if (meta.socketId === targetId) {
        meta.roomCode = null;
        this.send(client, "kicked", { roomCode: data.roomCode, message: "You were kicked from the room" });
      }
    }
    this.broadcast(data.roomCode, "player-kicked", {
      playerId: targetId,
      playerName: target.name,
      players: this.roomPlayers(room)
    });
    this.broadcastRoomState(data.roomCode);
    this.broadcastRooms();
  }

  chatMessage(ws, socketId, data) {
    const room = this.rooms.get(data.roomCode);
    const player = room?.players.find((item) => item.id === socketId);
    if (!player) return;
    const chatType = data.chatType || "public";
    const payload = {
      playerId: socketId,
      playerName: player.name,
      message: String(data.message || "").slice(0, 500),
      chatType
    };

    if (chatType === "mafia") {
      if (player.role !== "mafia") return;
      for (const [client, metadata] of this.sockets) {
        if (metadata.roomCode === data.roomCode) {
          const recipient = room.players.find((p) => p.id === metadata.socketId);
          if (recipient && recipient.role === "mafia") {
            this.send(client, "chat-message", payload);
          }
        }
      }
    } else {
      this.broadcast(data.roomCode, "chat-message", payload);
    }
  }

  startGame(ws, socketId, roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room) return this.send(ws, "room-deleted", { roomCode });
    if (room.players[0]?.id !== socketId) return this.send(ws, "error", { message: "Only room creator can start the game" });
    if (room.players.length < 3) return this.send(ws, "error", { message: "At least 3 players are required" });

    const roles = assignRoles(room.players.length);
    room.players.forEach((player, index) => {
      player.role = roles[index];
      player.isAlive = true;
    });
    room.phase = "night";
    room.round = 1;
    room.nightNumber = 1;
    room.timeRemaining = 60;
    room.nightActions = {};
    room.votes = {};
    room.investigationResults = {};

    const playersList = this.roomPlayers(room);
    this.broadcast(roomCode, "game-started", { players: playersList });

    room.players.forEach((player) => {
      const mafiaTeammateIds = player.role === "mafia"
        ? room.players.filter((p) => p.role === "mafia" && p.id !== player.id).map((p) => p.id)
        : [];
      for (const [client, metadata] of this.sockets) {
        if (metadata.socketId === player.id) {
          this.send(client, "role-assigned", {
            role: player.role,
            roleImage: getRoleImage(player.role),
            mafiaTeammateIds
          });
        }
      }
    });

    this.broadcast(roomCode, "night-phase", {
      timeRemaining: room.timeRemaining,
      players: playersList,
      nightNumber: room.nightNumber,
      round: room.round
    });
    this.broadcast(roomCode, "phase-update", {
      phase: "night",
      round: room.round,
      nightNumber: room.nightNumber,
      timeRemaining: room.timeRemaining
    });
    this.broadcast(roomCode, "moderator-message", {
      message: "Night 1 has begun. Special roles, perform your actions!"
    });

    this.startPhaseTimer(roomCode);
    this.broadcastRooms();
  }

  nightAction(ws, socketId, data) {
    const room = this.rooms.get(data.roomCode);
    const player = room?.players.find((item) => item.id === socketId);
    if (!room || room.phase !== "night" || !player || !player.isAlive) return;
    if (player.role !== data.action) return;

    room.nightActions[socketId] = data.target;
    this.send(ws, "night-action-confirmed", { action: data.action, target: data.target });

    // Detective immediately receives investigation result
    if (player.role === "detective") {
      const target = room.players.find((p) => p.id === data.target);
      if (target) {
        if (!room.investigationResults[socketId]) {
          room.investigationResults[socketId] = {};
        }
        const isMafia = target.role === "mafia";
        room.investigationResults[socketId][target.id] = isMafia;
        this.send(ws, "detective-result", {
          targetId: target.id,
          targetName: target.name,
          isMafia
        });
      }
    }

    // Broadcast mafia kill votes to all mafia members
    if (player.role === "mafia") {
      const mafiaVotes = [];
      for (const p of room.players) {
        if (p.role === "mafia" && p.isAlive && room.nightActions[p.id]) {
          const target = room.players.find((t) => t.id === room.nightActions[p.id]);
          if (target) {
            mafiaVotes.push({
              voterId: p.id,
              voterName: p.name,
              targetId: target.id,
              targetName: target.name
            });
          }
        }
      }
      for (const [client, metadata] of this.sockets) {
        if (metadata.roomCode === data.roomCode) {
          const recipient = room.players.find((p) => p.id === metadata.socketId);
          if (recipient && recipient.role === "mafia") {
            this.send(client, "mafia-kill-votes", { votes: mafiaVotes });
          }
        }
      }
    }

    // Check if all alive special roles have acted
    const activeRoles = room.players.filter(
      (p) => p.isAlive && (p.role === "mafia" || p.role === "doctor" || p.role === "detective")
    );
    const allActed = activeRoles.every((p) => Boolean(room.nightActions[p.id]));
    if (allActed) {
      this.broadcast(data.roomCode, "night-ready", {});
    }
  }

  finishNight(roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room || room.phase !== "night") return;
    this.clearRoomTimer(room);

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

    let protectedPlayer = false;
    if (doctor && room.nightActions[doctor.id] === targetId && targetId) {
      protectedPlayer = true;
      targetId = null;
    }

    let killedPlayer = null;
    if (targetId) {
      const target = room.players.find((player) => player.id === targetId && player.isAlive);
      if (target) {
        target.isAlive = false;
        killedPlayer = target;
      }
    }

    const winResult = checkWinCondition(room.players);
    if (winResult) {
      room.phase = "ended";
      this.broadcast(roomCode, "moderator-message", {
        message: killedPlayer
          ? `${killedPlayer.name} was eliminated during the night. ${winResult.reason}`
          : winResult.reason
      });
      this.broadcast(roomCode, "game-ended", winResult);
      this.broadcastRooms();
      return;
    }

    room.phase = "day";
    room.votes = {};
    room.timeRemaining = 60;

    if (killedPlayer) {
      this.broadcast(roomCode, "moderator-message", {
        message: `Day ${room.round} begins. ${killedPlayer.name} was eliminated during the night!`
      });
    } else if (protectedPlayer) {
      this.broadcast(roomCode, "moderator-message", {
        message: `Day ${room.round} begins. The Doctor saved someone last night — no one died!`
      });
    } else {
      this.broadcast(roomCode, "moderator-message", {
        message: `Day ${room.round} begins. No one was eliminated during the night.`
      });
    }

    const playersList = this.roomPlayers(room);
    this.broadcast(roomCode, "day-phase", {
      timeRemaining: room.timeRemaining,
      players: playersList,
      voteBreakdown: []
    });
    this.broadcast(roomCode, "phase-update", {
      phase: "day",
      round: room.round,
      nightNumber: room.nightNumber,
      timeRemaining: room.timeRemaining
    });

    this.startPhaseTimer(roomCode);
  }

  vote(ws, socketId, data) {
    const room = this.rooms.get(data.roomCode);
    if (!room || room.phase !== "day") return;
    const voter = room.players.find((p) => p.id === socketId);
    if (!voter || !voter.isAlive) return;

    room.votes[socketId] = data.targetId || null;

    const playersList = this.roomPlayers(room);
    const votes = playersList.map((p) => ({ id: p.id, votes: p.votes }));
    const voteBreakdown = this.getVoteBreakdown(room);
    const playersVoted = Object.keys(room.votes).length;

    this.broadcast(data.roomCode, "vote-cast", {
      voterId: socketId,
      targetId: data.targetId || null,
      votes,
      voteBreakdown,
      playersVoted
    });

    const aliveCount = room.players.filter((p) => p.isAlive).length;
    if (playersVoted >= aliveCount) {
      this.clearRoomTimer(room);
      setTimeout(() => this.finishDay(data.roomCode), 1500);
    }
  }

  finishDay(roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room || room.phase !== "day") return;
    this.clearRoomTimer(room);

    const tally = {};
    for (const targetId of Object.values(room.votes)) {
      if (targetId) tally[targetId] = (tally[targetId] || 0) + 1;
    }

    let maxVotes = 0;
    let candidates = [];
    for (const [playerId, count] of Object.entries(tally)) {
      if (count > maxVotes) {
        maxVotes = count;
        candidates = [playerId];
      } else if (count === maxVotes) {
        candidates.push(playerId);
      }
    }

    let eliminatedPlayer = null;
    if (candidates.length === 1 && maxVotes > 0) {
      const target = room.players.find((p) => p.id === candidates[0] && p.isAlive);
      if (target) {
        target.isAlive = false;
        eliminatedPlayer = target;
      }
    }

    const winResult = checkWinCondition(room.players);
    if (winResult) {
      room.phase = "ended";
      this.broadcast(roomCode, "moderator-message", {
        message: eliminatedPlayer
          ? `${eliminatedPlayer.name} was voted out! ${winResult.reason}`
          : winResult.reason
      });
      this.broadcast(roomCode, "game-ended", winResult);
      this.broadcastRooms();
      return;
    }

    if (eliminatedPlayer) {
      this.broadcast(roomCode, "moderator-message", {
        message: `${eliminatedPlayer.name} was voted out! Night falls...`
      });
    } else {
      this.broadcast(roomCode, "moderator-message", {
        message: "Vote tied or no votes cast — no one was eliminated. Night falls..."
      });
    }

    room.phase = "night";
    room.round += 1;
    room.nightNumber += 1;
    room.timeRemaining = 60;
    room.nightActions = {};
    room.votes = {};

    const playersList = this.roomPlayers(room);
    this.broadcast(roomCode, "night-phase", {
      timeRemaining: room.timeRemaining,
      players: playersList,
      nightNumber: room.nightNumber,
      round: room.round
    });
    this.broadcast(roomCode, "phase-update", {
      phase: "night",
      round: room.round,
      nightNumber: room.nightNumber,
      timeRemaining: room.timeRemaining
    });

    this.startPhaseTimer(roomCode);
  }

  requestRoomState(ws, socketId, roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room) return this.send(ws, "room-deleted", { roomCode });
    this.send(ws, "room-state", this.buildRoomState(room, socketId));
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
