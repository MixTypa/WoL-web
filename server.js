const express = require('express');
const dgram = require('dgram');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const CONFIG_PATH = path.join(__dirname, 'config.json');

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Load config
function loadConfig() {
  try {
    const data = fs.readFileSync(CONFIG_PATH, 'utf-8');
    return JSON.parse(data);
  } catch (e) {
    return { computers: [] };
  }
}

// Save config
function saveConfig(config) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
}

// API: Get all computers
app.get('/api/computers', (req, res) => {
  const config = loadConfig();
  res.json(config.computers);
});

// API: Add a computer
app.post('/api/computers', (req, res) => {
  const { name, mac, broadcast } = req.body;
  if (!name || !mac) {
    return res.status(400).json({ error: 'Name and MAC address are required' });
  }
  // Validate MAC address format
  const macRegex = /^([0-9A-Fa-f]{2}[:-]){5}([0-9A-Fa-f]{2})$/;
  if (!macRegex.test(mac)) {
    return res.status(400).json({ error: 'Invalid MAC address format. Use XX:XX:XX:XX:XX:XX' });
  }

  const config = loadConfig();
  const computer = {
    id: Date.now().toString(),
    name,
    mac: mac.toUpperCase(),
    broadcast: broadcast || '255.255.255.255'
  };
  config.computers.push(computer);
  saveConfig(config);
  res.json(computer);
});

// API: Delete a computer
app.delete('/api/computers/:id', (req, res) => {
  const config = loadConfig();
  config.computers = config.computers.filter(c => c.id !== req.params.id);
  saveConfig(config);
  res.json({ success: true });
});

// API: Send Wake-on-LAN packet
app.post('/api/wake/:id', (req, res) => {
  const config = loadConfig();
  const computer = config.computers.find(c => c.id === req.params.id);

  if (!computer) {
    return res.status(404).json({ error: 'Computer not found' });
  }

  sendMagicPacket(computer.mac, computer.broadcast)
    .then(() => {
      res.json({ success: true, message: `Magic packet sent to ${computer.name} (${computer.mac})` });
    })
    .catch(err => {
      res.status(500).json({ error: 'Failed to send magic packet: ' + err.message });
    });
});

// Send WoL magic packet via UDP
function sendMagicPacket(mac, broadcast) {
  return new Promise((resolve, reject) => {
    // Remove separators from MAC address
    const macClean = mac.replace(/[:-]/g, '');
    if (macClean.length !== 12) {
      return reject(new Error('Invalid MAC address'));
    }

    // Create magic packet: 6 bytes of 0xFF + 16 repetitions of MAC address
    const magicPacket = Buffer.alloc(102);
    
    // First 6 bytes: 0xFF
    for (let i = 0; i < 6; i++) {
      magicPacket[i] = 0xFF;
    }

    // Next 96 bytes: MAC address repeated 16 times
    for (let i = 0; i < 16; i++) {
      for (let j = 0; j < 6; j++) {
        magicPacket[6 + i * 6 + j] = parseInt(macClean.substr(j * 2, 2), 16);
      }
    }

    const client = dgram.createSocket('udp4');
    client.bind(() => {
      client.setBroadcast(true);
    });

    client.on('error', (err) => {
      client.close();
      reject(err);
    });

    client.send(magicPacket, 0, magicPacket.length, 9, broadcast, (err) => {
      client.close();
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    });
  });
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`WoL Web Panel running at http://0.0.0.0:${PORT}`);
  console.log(`Open http://localhost:${PORT} in your browser`);
});
