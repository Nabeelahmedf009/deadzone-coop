// Dead Zone co-op relay server.
// Host-authoritative: the first player in a room simulates the zombies, this server only relays messages.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 4;
const INDEX = path.join(__dirname, 'public', 'index.html');

const httpServer = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/' || url === '/index.html') {
    fs.readFile(INDEX, (err, data) => {
      if (err) { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('Dead Zone co-op server is running'); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  } else if (url === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok');
  } else {
    res.writeHead(404); res.end('not found');
  }
});

const origins = process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',').map((s) => s.trim()) : '*';
const io = new Server(httpServer, { cors: { origin: origins }, maxHttpBufferSize: 2e5 });

const rooms = new Map(); // code -> { host: socketId, players: Map(socketId -> {id,name}) }
const clean = (s, n) => String(s || '').replace(/[^\w \-]/g, '').slice(0, n);
const num = (v) => (Number.isFinite(v) ? v : 0);

function roster(room) {
  return [...room.players.values()].map((p) => ({ id: p.id, name: p.name }));
}

io.on('connection', (socket) => {
  let code = null;

  socket.on('join', (msg) => {
    if (code) return;
    const room = clean(msg && msg.room, 16).toLowerCase() || 'main';
    const name = clean(msg && msg.name, 14) || 'Survivor';
    let r = rooms.get(room);
    if (!r) { r = { host: socket.id, players: new Map() }; rooms.set(room, r); }
    if (r.players.size >= MAX_PLAYERS) { socket.emit('full'); return; }
    code = room;
    r.players.set(socket.id, { id: socket.id, name });
    socket.join(room);
    socket.emit('joined', { id: socket.id, host: r.host === socket.id, room, players: roster(r) });
    socket.to(room).emit('roster', roster(r));
  });

  // player state, relayed to everyone else in the room
  socket.on('st', (d) => {
    if (!code || !d) return;
    socket.to(code).volatile.emit('st', {
      id: socket.id, x: num(d.x), y: num(d.y), z: num(d.z), r: num(d.r), p: num(d.p),
      c: clean(d.c, 12), m: d.m ? 1 : 0, k: d.k ? 1 : 0, hp: num(d.hp), nm: clean(d.nm, 14)
    });
  });

  // zombie snapshot, only from the host
  socket.on('zs', (d) => {
    const r = rooms.get(code);
    if (!r || r.host !== socket.id || !d || !Array.isArray(d.z)) return;
    socket.to(code).volatile.emit('zs', { w: num(d.w), z: d.z.slice(0, 120) });
  });

  // a client hit a zombie, tell the host
  socket.on('hit', (d) => {
    const r = rooms.get(code);
    if (!r || r.host === socket.id || !d) return;
    io.to(r.host).emit('hit', { id: num(d.id), d: Math.min(2000, num(d.d)), hs: d.hs ? 1 : 0, from: socket.id });
  });

  // host tells a client a zombie hurt them
  socket.on('dmg', (d) => {
    const r = rooms.get(code);
    if (!r || r.host !== socket.id || !d || !r.players.has(d.to)) return;
    io.to(d.to).emit('dmg', { a: Math.min(200, num(d.a)) });
  });

  socket.on('disconnect', () => {
    const r = rooms.get(code);
    if (!r) return;
    r.players.delete(socket.id);
    if (r.players.size === 0) { rooms.delete(code); return; }
    io.to(code).emit('left', { id: socket.id });
    if (r.host === socket.id) {
      r.host = r.players.keys().next().value;
      io.to(r.host).emit('host');
    }
    io.to(code).emit('roster', roster(r));
  });
});

httpServer.listen(PORT, '0.0.0.0', () => console.log('Dead Zone co-op listening on ' + PORT));

process.on('SIGTERM', () => { io.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000); });
