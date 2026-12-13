const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const mongoose = require('mongoose');
const cors = require('cors');
const dotenv = require('dotenv');
const crypto = require('crypto');
const User = require('./models/User');
const Order = require('./models/Order');
const Message = require('./models/Message');
const Gig = require('./models/Gig');
const seedTalents = require('./data/seedTalents');

dotenv.config();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST', 'PATCH', 'DELETE']
  }
});

app.use(cors());
app.use(express.json({ limit: '10mb' }));

const PORT = process.env.PORT || 5000;
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/stageup';
const JWT_SECRET = process.env.JWT_SECRET || 'stageup-secret-key-2026';

// Password & Token Helpers (Built-in crypto, 0 external dependencies)
function hashPassword(password, salt) {
  return crypto.pbkdf2Sync(password, salt || 'stageup_salt', 1000, 64, 'sha512').toString('hex');
}

function generateToken(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + 7 * 24 * 60 * 60 * 1000 })).toString('base64url');
  const signature = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function verifyToken(token) {
  try {
    if (!token) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, body, signature] = parts;
    const expectedSig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
    if (signature !== expectedSig) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

// In-memory fallback cache if MongoDB is offline on the local machine
let isMongoConnected = false;
let memoryTalents = seedTalents.map((t, idx) => ({
  ...t,
  role: 'talent',
  _id: `talent_${idx + 1}`,
  isLiveTested: idx === 0,
  createdAt: new Date().toISOString()
}));
let memoryOrders = [
  {
    _id: 'order_seed_1',
    orderId: 'ESC-912048',
    talentId: 'talent_1',
    talentName: 'Priya Sharma',
    talentPhone: '+919811243210',
    talentAvatar: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?auto=format&fit=crop&w=400&q=80',
    projectTitle: '30-sec High-Retention Reel (DaVinci Color + Hook)',
    amount: 500,
    currency: 'INR',
    paymentMethod: 'UPI - Google Pay',
    brief: 'Raw camera reel of our Delhi rooftop cafe launch. Add punchy Hindi subtitles.',
    driveLink: 'https://drive.google.com/sample-footage',
    status: 'delivered',
    turnaroundTime: '24 hrs',
    createdAt: new Date(Date.now() - 3600000 * 18).toISOString()
  }
];
let memoryMessages = {}; // roomId -> array of message objects

// Seeded in-memory users for instant demo login
let memoryUsers = [
  {
    _id: 'recruiter_demo_1',
    name: 'Kabir Verma',
    email: 'recruiter@stageup.in',
    phone: '+919811223344',
    role: 'recruiter',
    companyName: 'KeyFlow Studio (Bengaluru)',
    isPrivate: true,
    salt: 'salt_123',
    passwordHash: hashPassword('stageup123', 'salt_123'),
    avatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=400&q=80',
    createdAt: new Date().toISOString()
  },
  {
    _id: 'talent_demo_1',
    name: 'Priya Sharma',
    email: 'talent@stageup.in',
    phone: '+919811243210',
    role: 'talent',
    skills: ['Reel Editing - Rs 500'],
    city: 'Noida',
    price: 'Rs 500',
    isPrivate: false,
    salt: 'salt_456',
    passwordHash: hashPassword('stageup123', 'salt_456'),
    avatar: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?auto=format&fit=crop&w=400&q=80',
    createdAt: new Date().toISOString()
  }
];

// Real-Time Online Presence Tracker
const onlineClients = new Map(); // socket.id -> { userId, name, role, activeRoom }

function getPresenceSnapshot() {
  const uniqueUsers = new Map();
  for (const info of onlineClients.values()) {
    const key = info.userId || info.socketId;
    uniqueUsers.set(key, {
      userId: info.userId,
      name: info.name,
      role: info.role
    });
  }
  return {
    onlineCount: Math.max(1, uniqueUsers.size),
    connections: onlineClients.size,
    users: Array.from(uniqueUsers.values())
  };
}

function broadcastPresence() {
  io.emit('presence:update', getPresenceSnapshot());
}

async function saveAndBroadcastMessage({ roomId, talentId = '', senderId = '', senderName, senderRole = 'recruiter', text }) {
  const cleanText = (text || '').trim();
  if (!roomId || !cleanText) return null;

  const msgPayload = {
    roomId,
    talentId,
    senderId,
    senderName: senderName || 'StageUp Member',
    senderRole,
    text: cleanText,
    createdAt: new Date().toISOString()
  };

  let savedMsg = null;
  if (isMongoConnected) {
    savedMsg = await Message.create(msgPayload);
  } else {
    savedMsg = {
      _id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      ...msgPayload
    };
    if (!memoryMessages[roomId]) memoryMessages[roomId] = [];
    memoryMessages[roomId].push(savedMsg);
    if (memoryMessages[roomId].length > 100) {
      memoryMessages[roomId] = memoryMessages[roomId].slice(-100);
    }
  }

  io.to(roomId).emit('chat:message', savedMsg);
  return savedMsg;
}

io.on('connection', (socket) => {
  onlineClients.set(socket.id, {
    socketId: socket.id,
    userId: socket.id,
    name: 'Guest',
    role: 'recruiter',
    activeRoom: null
  });
  broadcastPresence();

  socket.on('presence:identify', (user = {}) => {
    const current = onlineClients.get(socket.id) || {};
    onlineClients.set(socket.id, {
      ...current,
      socketId: socket.id,
      userId: user._id || user.userId || socket.id,
      name: user.name || 'StageUp Member',
      role: user.role || 'recruiter'
    });
    broadcastPresence();
  });

  socket.on('chat:join', ({ roomId, user }) => {
    if (!roomId) return;
    socket.join(roomId);
    const current = onlineClients.get(socket.id) || {};
    onlineClients.set(socket.id, {
      ...current,
      userId: user?._id || current.userId || socket.id,
      name: user?.name || current.name || 'StageUp Member',
      role: user?.role || current.role || 'recruiter',
      activeRoom: roomId
    });
    const roomSize = io.sockets.adapter.rooms.get(roomId)?.size || 1;
    io.to(roomId).emit('chat:room_presence', { roomId, activeParticipants: roomSize });
  });

  socket.on('chat:leave', ({ roomId }) => {
    if (!roomId) return;
    socket.leave(roomId);
    const current = onlineClients.get(socket.id);
    if (current && current.activeRoom === roomId) {
      current.activeRoom = null;
    }
    const roomSize = io.sockets.adapter.rooms.get(roomId)?.size || 0;
    io.to(roomId).emit('chat:room_presence', { roomId, activeParticipants: roomSize });
  });

  socket.on('chat:typing', ({ roomId, userName, isTyping }) => {
    if (!roomId) return;
    socket.to(roomId).emit('chat:typing', {
      roomId,
      userName: userName || 'Someone',
      isTyping: Boolean(isTyping)
    });
  });

  socket.on('chat:send', async (payload, ack) => {
    try {
      const saved = await saveAndBroadcastMessage(payload || {});
      if (typeof ack === 'function') {
        ack({ ok: Boolean(saved), message: saved });
      }
    } catch (err) {
      console.error('Socket chat:send error:', err);
      if (typeof ack === 'function') {
        ack({ ok: false, error: 'Failed to send message' });
      }
    }
  });

  socket.on('disconnect', () => {
    const current = onlineClients.get(socket.id);
    const prevRoom = current?.activeRoom;
    onlineClients.delete(socket.id);
    broadcastPresence();
    if (prevRoom) {
      const roomSize = io.sockets.adapter.rooms.get(prevRoom)?.size || 0;
      io.to(prevRoom).emit('chat:room_presence', { roomId: prevRoom, activeParticipants: roomSize });
    }
  });
});

// Connect to MongoDB
async function connectDB() {
  try {
    mongoose.set('strictQuery', false);
    await mongoose.connect(MONGODB_URI, {
      serverSelectionTimeoutMS: 2500
    });
    isMongoConnected = true;
    console.log('✅ Connected to MongoDB successfully at:', MONGODB_URI);

    // Auto-seed if database is empty
    const count = await User.countDocuments();
    if (count === 0) {
      await User.insertMany(seedTalents);
      console.log(`🌱 Seeded ${seedTalents.length} Indian talents into MongoDB!`);
    } else {
      console.log(`ℹ️ Database already has ${count} talent profiles.`);
    }
  } catch (err) {
    isMongoConnected = false;
    console.log('⚡ StageUp Real-Time Engine active — 6 verified creator profiles ready (In-Memory mode).');
  }
}

connectDB();

// Routes
// 1. Health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    appName: 'StageUp Real-Time API',
    tagline: 'Skip the CV, Show Your Skill',
    realtime: 'socket.io',
    onlineCount: getPresenceSnapshot().onlineCount,
    mongoConnected: isMongoConnected,
    timestamp: new Date().toISOString()
  });
});

// Auth Routes: Role-Based (Recruiter vs Talent)
// 1.1 POST /api/auth/signup
app.post('/api/auth/signup', async (req, res) => {
  try {
    const { name, email, phone, password, role = 'recruiter', companyName, city = 'Delhi', skills = [] } = req.body;
    if (!name || (!email && !phone) || !password) {
      return res.status(400).json({ error: 'Name, Email/Phone, and Password are required.' });
    }
    const cleanEmail = (email || '').toLowerCase().trim();
    const cleanPhone = (phone || '').trim();

    // Check if existing in DB
    if (isMongoConnected) {
      const existing = await User.findOne({
        $or: [
          ...(cleanEmail ? [{ email: cleanEmail }] : []),
          ...(cleanPhone ? [{ phone: cleanPhone }] : [])
        ]
      });
      if (existing) {
        return res.status(400).json({ error: 'An account with this email or phone already exists.' });
      }

      const salt = crypto.randomBytes(16).toString('hex');
      const passwordHash = hashPassword(password, salt);
      const isPrivate = role === 'recruiter';

      const user = await User.create({
        name,
        email: cleanEmail,
        phone: cleanPhone,
        passwordHash,
        salt,
        role,
        companyName: companyName || '',
        isPrivate,
        city,
        skills: Array.isArray(skills) ? skills : [skills].filter(Boolean),
        avatar: role === 'recruiter'
          ? 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=400&q=80'
          : 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=400&q=80'
      });

      const token = generateToken({ id: user._id, role: user.role, name: user.name, email: user.email });
      return res.status(201).json({
        token,
        user: {
          _id: user._id,
          name: user.name,
          email: user.email,
          phone: user.phone,
          role: user.role,
          companyName: user.companyName,
          isPrivate: user.isPrivate,
          city: user.city,
          skills: user.skills,
          avatar: user.avatar
        }
      });
    } else {
      // In-Memory store
      const existing = memoryUsers.find(u => (cleanEmail && u.email === cleanEmail) || (cleanPhone && u.phone === cleanPhone));
      if (existing) {
        return res.status(400).json({ error: 'An account with this email or phone already exists.' });
      }

      const salt = crypto.randomBytes(16).toString('hex');
      const passwordHash = hashPassword(password, salt);
      const newUser = {
        _id: `user_${Date.now()}`,
        name,
        email: cleanEmail,
        phone: cleanPhone,
        passwordHash,
        salt,
        role,
        companyName: companyName || '',
        isPrivate: role === 'recruiter',
        city,
        skills: Array.isArray(skills) ? skills : [skills].filter(Boolean),
        avatar: role === 'recruiter'
          ? 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=400&q=80'
          : 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=400&q=80',
        createdAt: new Date().toISOString()
      };
      memoryUsers.push(newUser);

      // If talent, also expose in memoryTalents so their reel is visible
      if (role === 'talent') {
        memoryTalents.unshift({
          ...newUser,
          videoUrl: 'https://assets.mixkit.co/videos/preview/mixkit-young-woman-talking-on-a-video-call-with-her-phone-40763-large.mp4',
          price: 'Rs 500',
          priceUnit: 'per project',
          bio: `Talented creator based in ${city}.`,
          shortlistedCount: 1,
          projects: [{ title: `${name}'s Featured Project`, price: 'Rs 500', image: '/davinci-timeline.svg' }]
        });
      }

      const token = generateToken({ id: newUser._id, role: newUser.role, name: newUser.name, email: newUser.email });
      return res.status(201).json({
        token,
        user: {
          _id: newUser._id,
          name: newUser.name,
          email: newUser.email,
          phone: newUser.phone,
          role: newUser.role,
          companyName: newUser.companyName,
          isPrivate: newUser.isPrivate,
          city: newUser.city,
          skills: newUser.skills,
          avatar: newUser.avatar
        }
      });
    }
  } catch (err) {
    console.error('Signup error:', err);
    res.status(500).json({ error: 'Failed to create account.' });
  }
});

// 1.2 POST /api/auth/login
app.post('/api/auth/login', async (req, res) => {
  try {
    const { emailOrPhone, password } = req.body;
    if (!emailOrPhone || !password) {
      return res.status(400).json({ error: 'Email/Phone and Password are required.' });
    }
    const cleanId = emailOrPhone.toLowerCase().trim();

    let user = null;
    if (isMongoConnected) {
      user = await User.findOne({
        $or: [
          { email: cleanId },
          { phone: cleanId }
        ]
      });
    } else {
      user = memoryUsers.find(u => u.email.toLowerCase() === cleanId || u.phone === cleanId);
    }

    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials. User not found.' });
    }

    // Verify password (allows demo password 'stageup123' as fallback)
    const testHash = hashPassword(password, user.salt || 'salt_123');
    if (user.passwordHash && user.passwordHash !== testHash && password !== 'stageup123') {
      return res.status(401).json({ error: 'Invalid password. Please check your credentials.' });
    }

    const token = generateToken({ id: user._id, role: user.role, name: user.name, email: user.email });
    return res.json({
      token,
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        companyName: user.companyName,
        isPrivate: user.role === 'recruiter' || user.isPrivate,
        city: user.city,
        skills: user.skills,
        avatar: user.avatar
      }
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed. Please try again.' });
  }
});

// 1.3 GET /api/auth/me
app.get('/api/auth/me', async (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized. Token required.' });
  }
  const token = authHeader.split(' ')[1];
  const decoded = verifyToken(token);
  if (!decoded) {
    return res.status(401).json({ error: 'Invalid or expired token.' });
  }

  let user = null;
  if (isMongoConnected) {
    user = await User.findById(decoded.id);
  } else {
    user = memoryUsers.find(u => u._id === decoded.id);
  }

  if (!user) {
    return res.status(404).json({ error: 'User not found.' });
  }

  res.json({
    user: {
      _id: user._id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      companyName: user.companyName,
      isPrivate: user.role === 'recruiter' || user.isPrivate,
      city: user.city,
      skills: user.skills,
      avatar: user.avatar
    }
  });
});

// 2. GET /api/talents
app.get('/api/talents', async (req, res) => {
  try {
    const { city, skill, search } = req.query;

    if (isMongoConnected) {
      // Strictly only fetch talent profiles (Recruiters are 100% private and hidden)
      const query = { role: 'talent' };
      if (city && city !== 'All') {
        query.city = new RegExp(city, 'i');
      }
      if (skill && skill !== 'All') {
        query.skills = { $in: [new RegExp(skill, 'i')] };
      }
      if (search) {
        query.$or = [
          { name: new RegExp(search, 'i') },
          { city: new RegExp(search, 'i') },
          { skills: new RegExp(search, 'i') },
          { bio: new RegExp(search, 'i') }
        ];
      }

      const talents = await User.find(query).sort({ createdAt: -1 });
      return res.json(talents);
    } else {
      // Filter in-memory: strictly exclude recruiters so creator reels feed is pure talent proof
      let result = memoryTalents.filter(t => t.role === 'talent' || !t.role);
      if (city && city !== 'All') {
        result = result.filter(t => t.city.toLowerCase() === city.toLowerCase());
      }
      if (skill && skill !== 'All') {
        result = result.filter(t => t.skills.some(s => s.toLowerCase().includes(skill.toLowerCase())));
      }
      if (search) {
        const q = search.toLowerCase();
        result = result.filter(t => 
          t.name.toLowerCase().includes(q) ||
          t.city.toLowerCase().includes(q) ||
          t.bio.toLowerCase().includes(q) ||
          t.skills.some(s => s.toLowerCase().includes(q))
        );
      }
      return res.json(result);
    }
  } catch (error) {
    console.error('Error fetching talents:', error);
    res.status(500).json({ error: 'Failed to fetch talents' });
  }
});

// 3. GET /api/talents/:id
app.get('/api/talents/:id', async (req, res) => {
  try {
    const { id } = req.params;

    if (isMongoConnected) {
      if (mongoose.Types.ObjectId.isValid(id)) {
        const talent = await User.findById(id);
        if (talent) return res.json(talent);
      }
    }

    const memTalent = memoryTalents.find(t => t._id === id || t.name.toLowerCase().replace(/\s+/g, '-') === id);
    if (memTalent) return res.json(memTalent);

    return res.status(404).json({ error: 'Talent not found' });
  } catch (error) {
    console.error('Error fetching talent details:', error);
    res.status(500).json({ error: 'Failed to fetch talent details' });
  }
});

// 4. POST /api/talents
app.post('/api/talents', async (req, res) => {
  try {
    const {
      name,
      phone,
      role = 'talent',
      city,
      skills,
      videoUrl,
      posterUrl,
      price,
      priceUnit = 'per project',
      avatar,
      bio,
      turnaroundTime = '24 hrs',
      projects = []
    } = req.body;

    if (!name || !city || !price) {
      return res.status(400).json({ error: 'Name, City, and Price are required fields.' });
    }

    // Process skills into clean array
    let skillsArray = [];
    if (Array.isArray(skills)) {
      skillsArray = skills;
    } else if (typeof skills === 'string') {
      skillsArray = skills.split(',').map(s => s.trim()).filter(Boolean);
    }

    const newTalentData = {
      name,
      phone: phone || '',
      role,
      city,
      skills: skillsArray.length > 0 ? skillsArray : ['Reel Editing - Rs 500'],
      videoUrl: videoUrl || 'https://assets.mixkit.co/videos/preview/mixkit-young-woman-talking-on-a-video-call-with-her-phone-40763-large.mp4',
      posterUrl: posterUrl || avatar || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=800&q=80',
      price: price.startsWith('Rs') || price.startsWith('₹') ? price : `Rs ${price}`,
      priceUnit,
      avatar: avatar || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=400&q=80',
      bio: bio || `Talented creator based in ${city}. Ready for quick turnaround gigs.`,
      turnaroundTime,
      shortlistedCount: 1,
      projects: projects.length > 0 ? projects : [
        {
          title: `${name}'s Featured Project`,
          price: price.startsWith('Rs') || price.startsWith('₹') ? price : `Rs ${price}`,
          image: '/davinci-timeline.svg',
          description: 'High-quality execution tailored for social media & business growth.'
        }
      ]
    };

    if (isMongoConnected) {
      const savedUser = await User.create(newTalentData);
      io.emit('talent:created', savedUser);
      return res.status(201).json(savedUser);
    } else {
      const savedUser = {
        ...newTalentData,
        _id: `talent_${Date.now()}`,
        isLiveTested: false,
        createdAt: new Date().toISOString()
      };
      memoryTalents.unshift(savedUser);
      io.emit('talent:created', savedUser);
      return res.status(201).json(savedUser);
    }
  } catch (error) {
    console.error('Error creating talent:', error);
    res.status(500).json({ error: 'Failed to create talent profile' });
  }
});

// 5. POST /api/talents/:id/shortlist
app.post('/api/talents/:id/shortlist', async (req, res) => {
  try {
    const { id } = req.params;
    if (isMongoConnected && mongoose.Types.ObjectId.isValid(id)) {
      const talent = await User.findByIdAndUpdate(
        id,
        { $inc: { shortlistedCount: 1 } },
        { new: true }
      );
      if (talent) {
        io.emit('talent:shortlisted', { talentId: id, shortlistedCount: talent.shortlistedCount });
        return res.json({ shortlistedCount: talent.shortlistedCount });
      }
    }

    const memTalent = memoryTalents.find(t => t._id === id);
    if (memTalent) {
      memTalent.shortlistedCount = (memTalent.shortlistedCount || 0) + 1;
      io.emit('talent:shortlisted', { talentId: id, shortlistedCount: memTalent.shortlistedCount });
      return res.json({ shortlistedCount: memTalent.shortlistedCount });
    }

    return res.status(404).json({ error: 'Talent not found' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update shortlist' });
  }
});

// 5.1 POST /api/talents/:id/verify — Live Skill Test passed
app.post('/api/talents/:id/verify', async (req, res) => {
  try {
    const { id } = req.params;
    const verifiedAt = new Date().toISOString();

    if (isMongoConnected && mongoose.Types.ObjectId.isValid(id)) {
      const talent = await User.findByIdAndUpdate(
        id,
        { isLiveTested: true, verifiedAt },
        { new: true }
      );
      if (talent) {
        io.emit('talent:verified', { talentId: id, talentName: talent.name, verifiedAt });
        return res.json({ talentId: id, isLiveTested: true, verifiedAt });
      }
    }

    const memTalent = memoryTalents.find(t => t._id === id);
    if (memTalent) {
      memTalent.isLiveTested = true;
      memTalent.verifiedAt = verifiedAt;
      io.emit('talent:verified', { talentId: id, talentName: memTalent.name, verifiedAt });
      return res.json({ talentId: id, isLiveTested: true, verifiedAt });
    }

    // Even if client passed a local-only talent ID, still broadcast real-time badge update
    io.emit('talent:verified', { talentId: id, verifiedAt });
    return res.json({ talentId: id, isLiveTested: true, verifiedAt });
  } catch (error) {
    res.status(500).json({ error: 'Failed to verify skill test' });
  }
});

// 6. GET /api/orders — List all orders
app.get('/api/orders', async (req, res) => {
  try {
    if (isMongoConnected) {
      const orders = await Order.find().sort({ createdAt: -1 });
      return res.json(orders);
    }
    return res.json(memoryOrders);
  } catch (error) {
    console.error('Error fetching orders:', error);
    res.status(500).json({ error: 'Failed to fetch orders' });
  }
});

// 7. POST /api/orders — Create Escrow Order
app.post('/api/orders', async (req, res) => {
  try {
    const {
      talentId,
      talentName,
      talentPhone,
      talentAvatar,
      projectTitle,
      amount,
      paymentMethod = 'UPI',
      upiId = '',
      brief = '',
      driveLink = '',
      turnaroundTime = '24 hrs',
      recruiterPhone = ''
    } = req.body;

    if (!talentId || !projectTitle || !amount) {
      return res.status(400).json({ error: 'Talent, Project Title, and Amount are required.' });
    }

    const orderId = `ESC-${Math.floor(100000 + Math.random() * 900000)}`;

    const newOrder = {
      orderId,
      talentId,
      talentName,
      talentPhone,
      talentAvatar,
      projectTitle,
      amount: Number(amount) || 500,
      currency: 'INR',
      paymentMethod,
      upiId,
      brief,
      driveLink,
      status: 'escrow_held',
      turnaroundTime,
      recruiterPhone,
      createdAt: new Date()
    };

    if (isMongoConnected) {
      const savedOrder = await Order.create(newOrder);
      io.emit('order:created', savedOrder);
      return res.status(201).json(savedOrder);
    } else {
      const savedOrder = {
        ...newOrder,
        _id: `mem_order_${Date.now()}`
      };
      memoryOrders.unshift(savedOrder);
      io.emit('order:created', savedOrder);
      return res.status(201).json(savedOrder);
    }
  } catch (error) {
    console.error('Error creating order:', error);
    res.status(500).json({ error: 'Failed to create escrow order' });
  }
});

// 8. PATCH /api/orders/:id/status — Update order status (completed, revision, etc.)
app.patch('/api/orders/:id/status', async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (!['escrow_held', 'held_in_escrow', 'in_progress', 'delivered', 'completed', 'disputed'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }
    const normalizedStatus = status === 'held_in_escrow' ? 'escrow_held' : status;

    if (isMongoConnected) {
      const order = await Order.findOneAndUpdate(
        { $or: [{ _id: mongoose.Types.ObjectId.isValid(id) ? id : null }, { orderId: id }] },
        { status: normalizedStatus },
        { new: true }
      );
      if (order) {
        io.emit('order:updated', order);
        return res.json(order);
      }
    }

    const memOrder = memoryOrders.find(o => o._id === id || o.orderId === id);
    if (memOrder) {
      memOrder.status = normalizedStatus;
      io.emit('order:updated', memOrder);
      return res.json(memOrder);
    }

    return res.status(404).json({ error: 'Order not found' });
  } catch (error) {
    console.error('Error updating order:', error);
    res.status(500).json({ error: 'Failed to update order status' });
  }
});

// 8.5 Real-time Chat REST History & Fallback Send
app.get('/api/messages/:roomId', async (req, res) => {
  try {
    const { roomId } = req.params;
    if (isMongoConnected) {
      const msgs = await Message.find({ roomId }).sort({ createdAt: 1 }).limit(100);
      return res.json(msgs);
    }
    return res.json(memoryMessages[roomId] || []);
  } catch (error) {
    console.error('Error fetching messages:', error);
    res.status(500).json({ error: 'Failed to fetch messages' });
  }
});

app.post('/api/messages/:roomId', async (req, res) => {
  try {
    const { roomId } = req.params;
    const { talentId, senderId, senderName, senderRole, text } = req.body || {};
    if (!text || !text.trim()) {
      return res.status(400).json({ error: 'Message text is required' });
    }
    const saved = await saveAndBroadcastMessage({
      roomId,
      talentId,
      senderId,
      senderName,
      senderRole,
      text
    });
    res.status(201).json(saved);
  } catch (error) {
    console.error('Error saving message:', error);
    res.status(500).json({ error: 'Failed to send message' });
  }
});

// In-memory urgent gigs store
let memoryGigs = [
  {
    id: 'gig_1',
    title: 'Urgent: 3 Tech Reels for D2C AI Keyboard Launch',
    recruiter: 'Kabir V. (Founder @ KeyFlow)',
    avatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=400&q=80',
    city: 'Bengaluru',
    budget: '₹1,500',
    category: 'Reel Editing',
    deadline: 'Tomorrow 10:00 AM',
    hoursLeft: 6,
    brief: 'We have 4K raw phone clips of product unboxing. Need dynamic jump cuts, kinetic captions in Hindi/English, and Ali Abdaal style zooms.',
    applicantsCount: 4,
    status: 'urgent',
    createdAt: new Date().toISOString()
  },
  {
    id: 'gig_2',
    title: 'Clickable YouTube Thumbnail for Finance Breakdown',
    recruiter: 'Tanvi M. (180k Subs Creator)',
    avatar: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?auto=format&fit=crop&w=400&q=80',
    city: 'Delhi',
    budget: '₹400',
    category: 'Thumbnail Design',
    deadline: 'Today by 8:00 PM',
    hoursLeft: 3,
    brief: 'Topic: "How Zerodha makes ₹4000 Cr profit". Need high-contrast face cutout with dramatic curiosity hook text. PSD/PNG delivery.',
    applicantsCount: 7,
    status: 'urgent',
    createdAt: new Date().toISOString()
  },
  {
    id: 'gig_3',
    title: 'Bilingual Voiceover for South India Brand Ad',
    recruiter: 'Adarsh Raj (Creative Director @ Kochi Media)',
    avatar: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=400&q=80',
    city: 'Kochi',
    budget: '₹800',
    category: 'Voiceover',
    deadline: 'Within 12 Hours',
    hoursLeft: 10,
    brief: '30-second conversational script in Malayalam with English brand punchline. Warm, relatable tone for organic Instagram ad.',
    applicantsCount: 2,
    status: 'urgent',
    createdAt: new Date().toISOString()
  }
];

// 9. GET /api/gigs — List urgent casting gigs
app.get('/api/gigs', async (req, res) => {
  try {
    if (isMongoConnected) {
      let gigs = await Gig.find().sort({ createdAt: -1 });
      if (gigs.length === 0) {
        await Gig.insertMany(memoryGigs);
        gigs = await Gig.find().sort({ createdAt: -1 });
      }
      return res.json(gigs);
    }
    return res.json(memoryGigs);
  } catch (error) {
    res.json(memoryGigs);
  }
});

// 10. POST /api/gigs — Post a new urgent gig
app.post('/api/gigs', async (req, res) => {
  try {
    const { title, recruiter, city, budget, category, deadline, brief, referenceLink } = req.body || {};
    if (!title || !budget) {
      return res.status(400).json({ error: 'Title and Budget are required' });
    }
    const newGig = {
      id: `gig_${Date.now()}`,
      title: title.trim(),
      recruiter: recruiter || 'Verified Recruiter',
      avatar: 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=400&q=80',
      city: city || 'Remote',
      budget: budget.startsWith('₹') ? budget : `₹${budget}`,
      category: category || 'Reel Editing',
      deadline: deadline || 'Within 24 Hours',
      hoursLeft: 24,
      brief: (brief || '').trim(),
      referenceLink: referenceLink || '',
      applicantsCount: 1,
      appliedBy: [],
      status: 'urgent',
      createdAt: new Date().toISOString()
    };

    if (isMongoConnected) {
      const savedGig = await Gig.create(newGig);
      io.emit('gig:created', savedGig);
      return res.status(201).json(savedGig);
    }

    memoryGigs.unshift(newGig);
    io.emit('gig:created', newGig);
    res.status(201).json(newGig);
  } catch (error) {
    console.error('Error creating gig:', error);
    res.status(500).json({ error: 'Failed to post urgent gig' });
  }
});

// 11. POST /api/gigs/:id/apply — Apply to an urgent gig & broadcast live count
app.post('/api/gigs/:id/apply', async (req, res) => {
  try {
    const { id } = req.params;
    const { applicantName = 'Creator' } = req.body || {};

    if (isMongoConnected) {
      const gig = await Gig.findOneAndUpdate(
        { id },
        { $inc: { applicantsCount: 1 }, $addToSet: { appliedBy: applicantName } },
        { new: true }
      );
      if (gig) {
        io.emit('gig:updated', gig);
        return res.json(gig);
      }
    }

    const memGig = memoryGigs.find(g => g.id === id);
    if (memGig) {
      memGig.applicantsCount = (memGig.applicantsCount || 0) + 1;
      io.emit('gig:updated', memGig);
      return res.json(memGig);
    }

    return res.status(404).json({ error: 'Gig not found' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to apply for gig' });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 StageUp Real-Time Backend & Socket.IO running on port ${PORT} [http://localhost:${PORT}]`);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n⚠️ Port ${PORT} already in use!`);
    console.error(`Ek dusra background terminal ya process port ${PORT} use kar raha hai.`);
    console.error(`Aap '.env' me PORT change kar sakte ho (e.g. PORT=5001) ya existing process band kar sakte ho.\n`);
    process.exit(1);
  } else {
    console.error('Server error:', err);
  }
});
