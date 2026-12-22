const express = require('express');
const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

const app = express();
const PORT = process.env.PORT || 3000;
const CONFIG_PATH = path.join(__dirname, 'config.json');
const LOG_PATH = path.join(__dirname, 'logs.json');

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ─── Config ───────────────────────────────────────────────
function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
  } catch {
    return { computers: [] };
  }
}

function saveConfig(config) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
}

// ─── Logs (in-memory + persisted) ─────────────────────────
let logs = [];
const MAX_LOGS = 200;

function loadLogs() {
  try {
    logs = JSON.parse(fs.readFileSync(LOG_PATH, 'utf-8'));
  } catch {
    logs = [];
  }
}

function saveLogs() {
  fs.writeFileSync(LOG_PATH, JSON.stringify(logs.slice(-MAX_LOGS), null, 2));
}

function addLog(action, computerName, details = '') {
  const entry = {
    id: Date.now().toString() + Math.random().toString(36).slice(2, 6),
    timestamp: new Date().toISOString(),
    action,
    computerName,
    details
  };
  logs.push(entry);
  if (logs.length > MAX_LOGS) logs = logs.slice(-MAX_LOGS);
  saveLogs();
  return entry;
}

loadLogs();

// ─── Ping ─────────────────────────────────────────────────
function pingHost(ip) {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const cmd = isWin
      ? `ping -n 1 -w 1500 ${ip}`
      : `ping -c 1 -W 2 ${ip}`;

    exec(cmd, { timeout: 5000 }, (error) => {
      resolve(!error); // exit code 0 = online
    });
  });
}

// ─── API: Computers ───────────────────────────────────────
app.get('/api/computers', (req, res) => {
  const config = loadConfig();
  res.json(config.computers);
});

app.post('/api/computers', (req, res) => {
  const { name, mac, broadcast, ip } = req.body;
  if (!name || !mac) {
    return res.status(400).json({ error: 'Имя и MAC-адрес обязательны' });
  }
  const macRegex = /^([0-9A-Fa-f]{2}[:-]){5}([0-9A-Fa-f]{2})$/;
  if (!macRegex.test(mac)) {
    return res.status(400).json({ error: 'Неверный формат MAC. Используйте XX:XX:XX:XX:XX:XX' });
  }

  const config = loadConfig();
  const computer = {
    id: Date.now().toString(),
    name,
    mac: mac.toUpperCase(),
    broadcast: broadcast || '255.255.255.255',
    ip: ip || ''
  };
  config.computers.push(computer);
  saveConfig(config);
  addLog('add', name, `MAC: ${computer.mac}`);
  res.json(computer);
});

app.put('/api/computers/:id', (req, res) => {
  const config = loadConfig();
  const idx = config.computers.findIndex(c => c.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Не найден' });

  const { name, mac, broadcast, ip } = req.body;
  if (mac) {
    const macRegex = /^([0-9A-Fa-f]{2}[:-]){5}([0-9A-Fa-f]{2})$/;
    if (!macRegex.test(mac)) {
      return res.status(400).json({ error: 'Неверный формат MAC' });
    }
  }

  const old = config.computers[idx];
  config.computers[idx] = {
    ...old,
    name: name || old.name,
    mac: mac ? mac.toUpperCase() : old.mac,
    broadcast: broadcast !== undefined ? broadcast : old.broadcast,
    ip: ip !== undefined ? ip : old.ip
  };
  saveConfig(config);
  addLog('edit', config.computers[idx].name, `Обновлены данные`);
  res.json(config.computers[idx]);
});

app.delete('/api/computers/:id', (req, res) => {
  const config = loadConfig();
  const pc = config.computers.find(c => c.id === req.params.id);
  config.computers = config.computers.filter(c => c.id !== req.params.id);
  saveConfig(config);
  if (pc) addLog('delete', pc.name, `MAC: ${pc.mac}`);
  res.json({ success: true });
});

// ─── API: Wake ────────────────────────────────────────────
app.post('/api/wake/:id', async (req, res) => {
  const config = loadConfig();
  const computer = config.computers.find(c => c.id === req.params.id);
  if (!computer) return res.status(404).json({ error: 'Не найден' });

  try {
    await sendMagicPacket(computer.mac, computer.broadcast);
    addLog('wake', computer.name, `Magic packet → ${computer.mac}`);
    res.json({ success: true, message: `Magic packet отправлен на ${computer.name}` });
  } catch (err) {
    addLog('error', computer.name, err.message);
    res.status(500).json({ error: 'Ошибка отправки: ' + err.message });
  }
});

// Wake all
app.post('/api/wake-all', async (req, res) => {
  const config = loadConfig();
  const results = [];

  for (const pc of config.computers) {
    try {
      await sendMagicPacket(pc.mac, pc.broadcast);
      addLog('wake', pc.name, `Magic packet → ${pc.mac}`);
      results.push({ id: pc.id, name: pc.name, success: true });
    } catch (err) {
      addLog('error', pc.name, err.message);
      results.push({ id: pc.id, name: pc.name, success: false, error: err.message });
    }
  }

  res.json({ success: true, results });
});

// ─── API: Ping / Status ───────────────────────────────────
app.get('/api/ping/:id', async (req, res) => {
  const config = loadConfig();
  const computer = config.computers.find(c => c.id === req.params.id);
  if (!computer) return res.status(404).json({ error: 'Не найден' });
  if (!computer.ip) return res.json({ online: null, message: 'IP не указан' });

  const online = await pingHost(computer.ip);
  res.json({ online, ip: computer.ip });
});

// Ping all
app.get('/api/ping-all', async (req, res) => {
  const config = loadConfig();
  const results = {};

  const promises = config.computers
    .filter(pc => pc.ip)
    .map(async (pc) => {
      const online = await pingHost(pc.ip);
      results[pc.id] = online;
    });

  await Promise.all(promises);
  res.json(results);
});

// ─── API: Logs ────────────────────────────────────────────
app.get('/api/logs', (req, res) => {
  res.json(logs.slice().reverse());
});

app.delete('/api/logs', (req, res) => {
  logs = [];
  saveLogs();
  res.json({ success: true });
});

// ─── WoL Magic Packet ─────────────────────────────────────
function sendMagicPacket(mac, broadcast) {
  return new Promise((resolve, reject) => {
    const macClean = mac.replace(/[:-]/g, '');
    if (macClean.length !== 12) return reject(new Error('Неверный MAC'));

    const magicPacket = Buffer.alloc(102);
    for (let i = 0; i < 6; i++) magicPacket[i] = 0xFF;
    for (let i = 0; i < 16; i++) {
      for (let j = 0; j < 6; j++) {
        magicPacket[6 + i * 6 + j] = parseInt(macClean.substr(j * 2, 2), 16);
      }
    }

    const client = dgram.createSocket('udp4');

    client.bind(() => {
      client.setBroadcast(true);
      client.send(magicPacket, 0, magicPacket.length, 9, broadcast, (err) => {
        client.close();
        err ? reject(err) : resolve();
      });
    });

    client.on('error', (err) => {
      client.close();
      reject(err);
    });
  });
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`WoL Web Panel → http://0.0.0.0:${PORT}`);
});
