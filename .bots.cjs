// Temporary test players: node .bots.cjs ROOMCODE [url]
const [code, url = 'ws://127.0.0.1:8799/ws'] = process.argv.slice(2);
const names = ['Layla', 'Omar', 'Christopher Wellbeck', 'Noor'];
names.forEach((name, i) => setTimeout(() => {
  const ws = new WebSocket(url);
  const send = (e, d) => ws.send(e + '@@@' + JSON.stringify({ roomCode: code, ...d }));
  let id, role, mates = [], players = [], ticks = 0;
  const pick = (l) => l[0]?.id;
  ws.onopen = () => send('join-room', { playerName: name });
  ws.onmessage = (m) => {
    const { event, data } = JSON.parse(m.data);
    if (event === 'connected') id = data.socketId;
    if (event === 'role-assigned') { role = data.role; mates = data.mafiaTeammateIds; console.log(name, role, data.roleImage); }
    if (data.players) players = data.players;
    if (event === 'room-state' && !Array.isArray(data.players)) console.log('BAD room-state');
    if (event === 'phase-update' && i === 0) { ticks++; if (ticks % 10 === 0) console.log(data.phase, data.timeRemaining); }
    if (i === 0 && ['moderator-message', 'game-ended', 'error'].includes(event)) console.log(event, JSON.stringify(data));
    const alive = () => players.find(p => p.id === id)?.isAlive;
    const others = () => players.filter(p => p.isAlive && p.id !== id && !mates.includes(p.id));
    if (event === 'night-phase' && alive() && role !== 'citizen') setTimeout(() => send('night-action', { action: role, target: pick(others()) }), 12000 + i * 500);
    if (event === 'day-phase' && alive()) {
      setTimeout(() => send('chat-message', { message: `${name} here. I was asleep the whole night, I swear.`, chatType: 'public' }), 1500 + i * 700);
      setTimeout(() => send('vote', { targetId: pick(others().slice(-1)) }), 14000 + i * 600);
    }
  };
}, i * 300));
setTimeout(() => process.exit(), 280000);
