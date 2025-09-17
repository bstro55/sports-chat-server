// Sports Chat Server - Anti-Spoiler Delay System with Enhanced Features
const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const cors = require('cors');
require('dotenv').config();

// Initialize Express app
const app = express();

// Enhanced CORS configuration with debugging
const corsOptions = {
  origin: function (origin, callback) {
    console.log('🌐 CORS check for origin:', origin);
    
    // Allow requests with no origin (mobile apps, Postman, etc.)
    if (!origin) {
      console.log('✅ Allowing request with no origin');
      return callback(null, true);
    }
    
    const allowedOrigins = [
      "http://localhost:3000",
      "http://localhost:5173", 
      "https://sports-chat-web.vercel.app",
      "https://sports-chat-web-git-main-brandonstroder.vercel.app",
      "https://sports-chat-web-brandonstroder.vercel.app"
    ];
    
    // Also allow any vercel.app subdomain for flexibility
    const isVercelApp = origin.includes('.vercel.app');
    const isAllowedOrigin = allowedOrigins.includes(origin);
    
    if (isAllowedOrigin || isVercelApp) {
      console.log('✅ CORS allowing origin:', origin);
      callback(null, true);
    } else {
      console.warn('❌ CORS blocked origin:', origin);
      // For debugging, allow all origins temporarily
      callback(null, true);
    }
  },
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "Accept", "Origin"],
  credentials: false // Match client withCredentials: false
};

app.use(cors(corsOptions));
app.use(express.json());

// Health check endpoints for debugging
app.get('/health', (req, res) => {
  res.json({ 
    status: 'OK', 
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    environment: process.env.NODE_ENV || 'development',
    corsOrigin: req.get('origin') || 'no origin'
  });
});

app.get('/socket-test', (req, res) => {
  res.json({
    status: 'Socket.io server running',
    connectedClients: io.engine.clientsCount || 0,
    activeRooms: Object.keys(rooms).length,
    cors: 'allowing all origins for debugging'
  });
});

// Add debugging middleware
app.use((req, res, next) => {
  console.log(`📡 ${req.method} ${req.path} from ${req.get('origin') || 'unknown origin'}`);
  next();
});

// Create HTTP server
const server = http.createServer(app);

// Initialize Socket.io with enhanced CORS
const io = socketIo(server, {
  cors: {
    origin: function (origin, callback) {
      console.log('🔌 Socket.io CORS check for origin:', origin);
      // Allow all origins for now to debug
      callback(null, true);
    },
    methods: ["GET", "POST"],
    credentials: false
  },
  allowEIO3: true,
  transports: ['polling', 'websocket'], // Try polling first
  pingTimeout: 60000,
  pingInterval: 25000,
  connectTimeout: 45000,
  allowRequest: (req, fn) => {
    console.log('🔌 Socket.io connection request from:', req.headers.origin);
    fn(null, true); // Allow all for debugging
  }
});

// Data structures to track rooms, users and game state
const rooms = {};
const userSocketMap = {}; // Track which user is connected to which socket

// Sports configuration for different delay calculations
const SPORTS_CONFIG = {
  'Basketball': { countUp: false, periodLength: 12 * 60 }, // 12 minutes per quarter
  'Football': { countUp: false, periodLength: 15 * 60 },   // 15 minutes per quarter
  'Soccer': { countUp: true, periodLength: 45 * 60 },      // 45 minutes per half
  'Hockey': { countUp: false, periodLength: 20 * 60 },     // 20 minutes per period
  'Baseball': { countUp: true, periodLength: null }        // Inning-based, special handling
};

// Calculate real-time game position based on last reported position and elapsed time
const calculateRealTimePosition = (userData, currentTime = Date.now()) => {
  if (!userData.gameClockSeconds && userData.gameClockSeconds !== 0) return 0;
  if (!userData.lastUpdateTime) return userData.gameClockSeconds;
  
  // Assume real-time playback rate of 1.0 (can be made configurable later)
  const playbackRate = userData.playbackRate || 1.0;
  const elapsedWallTimeSeconds = (currentTime - userData.lastUpdateTime) / 1000;
  const elapsedGameTimeSeconds = elapsedWallTimeSeconds * playbackRate;
  
  return Math.max(0, userData.gameClockSeconds + elapsedGameTimeSeconds);
};

// Utility function to get the reference user (furthest ahead in real-time)
const getReferenceUser = (roomId) => {
  if (!rooms[roomId] || !rooms[roomId].users) return null;
  
  let referenceUser = null;
  let referenceRealTimePosition = -1;
  const currentTime = Date.now();
  
  Object.entries(rooms[roomId].users).forEach(([socketId, userData]) => {
    const realTimePosition = calculateRealTimePosition(userData, currentTime);
    if (realTimePosition > referenceRealTimePosition) {
      referenceRealTimePosition = realTimePosition;
      referenceUser = socketId;
    }
  });
  
  return { 
    userId: referenceUser, 
    gameClockSeconds: referenceRealTimePosition,
    isRealTime: true
  };
};

// Calculate delays for all users in a room based on who's furthest ahead in real-time
const calculateDelays = (roomId) => {
  if (!rooms[roomId] || !rooms[roomId].users) return;
  
  const reference = getReferenceUser(roomId);
  if (!reference) return;
  
  const updatedUsers = [];
  const currentTime = Date.now();
  
  Object.entries(rooms[roomId].users).forEach(([socketId, userData]) => {
    // Calculate this user's real-time position
    const userRealTimePosition = calculateRealTimePosition(userData, currentTime);
    
    // Calculate how far behind this user is from the reference user in real-time
    const delaySeconds = Math.max(0, reference.gameClockSeconds - userRealTimePosition);
    
    // Update user's delay
    rooms[roomId].users[socketId].delaySeconds = delaySeconds;
    rooms[roomId].users[socketId].realTimePosition = userRealTimePosition;
    
    // Store update info
    updatedUsers.push({
      socketId,
      userId: userData.userId,
      username: userData.username,
      delaySeconds,
      reportedGameClock: userData.gameClockSeconds,
      realTimePosition: userRealTimePosition,
      lastUpdateTime: userData.lastUpdateTime
    });
    
    // Notify the user about their delay with enhanced info
    io.to(socketId).emit('delay_updated', {
      delaySeconds,
      referenceUserId: reference.userId,
      yourReportedGameClock: userData.gameClockSeconds,
      yourRealTimePosition: userRealTimePosition,
      referenceRealTimePosition: reference.gameClockSeconds,
      timeSinceLastUpdate: userData.lastUpdateTime ? (currentTime - userData.lastUpdateTime) / 1000 : 0,
      roomStats: {
        totalUsers: Object.keys(rooms[roomId].users).length,
        avgDelay: calculateAverageDelay(roomId)
      }
    });
  });
  
  console.log(`🕐 Updated real-time delays for room ${roomId}:`, updatedUsers);
  
  // Broadcast updated user count to all users in the room
  const userCount = Object.keys(rooms[roomId].users).length;
  io.to(roomId).emit('room_stats_updated', {
    totalUsers: userCount,
    avgDelay: calculateAverageDelay(roomId)
  });
};

// Calculate average delay in a room (for stats)
const calculateAverageDelay = (roomId) => {
  if (!rooms[roomId] || !rooms[roomId].users) return 0;
  
  const delays = Object.values(rooms[roomId].users).map(user => user.delaySeconds || 0);
  return delays.length > 0 ? Math.round(delays.reduce((a, b) => a + b, 0) / delays.length) : 0;
};

// Helper function to remove user from room
const removeUserFromRoom = (socketId, roomId) => {
  if (!rooms[roomId] || !rooms[roomId].users[socketId]) return false;
  
  const userData = rooms[roomId].users[socketId];
  delete rooms[roomId].users[socketId];
  
  // Remove from user socket map
  if (userData.userId && userSocketMap[userData.userId]) {
    delete userSocketMap[userData.userId];
  }
  
  console.log(`👋 User ${userData.username || 'Unknown'} (${socketId}) left room ${roomId}`);
  
  // Broadcast user left message to remaining users
  io.to(roomId).emit('user_left', {
    userId: userData.userId,
    username: userData.username,
    timestamp: Date.now()
  });
  
  // Recalculate delays if there are still users in the room
  if (Object.keys(rooms[roomId].users).length > 0) {
    calculateDelays(roomId);
  } else {
    // Clean up empty rooms after 5 minutes
    setTimeout(() => {
      if (rooms[roomId] && Object.keys(rooms[roomId].users).length === 0) {
        delete rooms[roomId];
        console.log(`🗑️ Cleaned up empty room: ${roomId}`);
      }
    }, 5 * 60 * 1000);
  }
  
  return true;
};

// API Endpoints
app.get('/api/status', (req, res) => {
  res.json({ 
    status: 'Sports Chat Server Running',
    timestamp: new Date().toISOString(),
    activeRooms: Object.keys(rooms).length,
    totalUsers: Object.values(rooms).reduce((total, room) => 
      total + Object.keys(room.users || {}).length, 0
    )
  });
});

app.get('/api/rooms', (req, res) => {
  const roomStats = Object.entries(rooms).map(([roomId, roomData]) => ({
    roomId,
    userCount: Object.keys(roomData.users || {}).length,
    averageDelay: calculateAverageDelay(roomId),
    sport: roomData.sport || 'Unknown'
  }));
  
  res.json({ rooms: roomStats });
});

// Security: Sanitize message content server-side
const sanitizeMessage = (message) => {
  if (typeof message !== 'string') return '';
  return message
    .trim()
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '') // Remove script tags
    .replace(/<[^>]*>?/gm, '') // Remove HTML tags
    .replace(/javascript:/gi, '') // Remove javascript: protocols
    .replace(/on\w+\s*=/gi, '') // Remove event handlers
    .substring(0, 500); // Enforce max length
};

// Security: Validate user data
const validateUserData = (userData) => {
  if (!userData || typeof userData !== 'object') return false;
  if (!userData.userId || typeof userData.userId !== 'string') return false;
  if (!userData.username || typeof userData.username !== 'string') return false;
  if (userData.username.length > 50) return false;
  return true;
};

// Socket.io connection handler
io.on('connection', (socket) => {
  console.log('🔌 New client connected:', {
    socketId: socket.id,
    transport: socket.conn.transport.name,
    origin: socket.handshake.headers.origin,
    userAgent: socket.handshake.headers['user-agent']?.substring(0, 100),
    timestamp: new Date().toISOString()
  });
  
  // Handle joining a chat room
  socket.on('join_room', (data) => {
    const roomId = typeof data === 'string' ? data : data.roomId;
    const sport = typeof data === 'object' ? data.sport || 'Basketball' : 'Basketball';
    const userId = typeof data === 'object' ? data.userId : null;
    const username = typeof data === 'object' ? data.username : 'Anonymous';
    
    socket.join(roomId);
    
    // Initialize room if it doesn't exist
    if (!rooms[roomId]) {
      rooms[roomId] = {
        users: {},
        messages: [],
        sport: sport,
        createdAt: Date.now()
      };
    }
    
    // Add user to room with complete user data
    rooms[roomId].users[socket.id] = {
      userId: userId,
      username: username,
      gameClockSeconds: 0,
      delaySeconds: 0,
      delayEnabled: true, // Default to enabled
      joinedAt: Date.now(),
      lastActivity: Date.now(),
      lastUpdateTime: null, // Track when user last updated their game position
      playbackRate: 1.0, // Assume real-time playback by default
      realTimePosition: 0 // Cache calculated real-time position
    };
    
    // Track user socket mapping
    if (userId) {
      userSocketMap[userId] = socket.id;
    }
    
    console.log(`👥 User ${username} (${socket.id}) joined room: ${roomId} (${sport})`);
    
    // Broadcast user joined message to other users
    socket.to(roomId).emit('user_joined', {
      userId: userId,
      username: username,
      timestamp: Date.now()
    });
    
    // Send room info to the user
    socket.emit('room_joined', {
      roomId,
      sport: rooms[roomId].sport,
      userCount: Object.keys(rooms[roomId].users).length,
      averageDelay: calculateAverageDelay(roomId)
    });
    
    // Calculate delays if there are multiple users
    if (Object.keys(rooms[roomId].users).length > 1) {
      calculateDelays(roomId);
    }
  });
  
  // Handle leaving a room explicitly
  socket.on('leave_room', (data) => {
    const { roomId } = data;
    
    if (removeUserFromRoom(socket.id, roomId)) {
      socket.leave(roomId);
      socket.emit('room_left', { roomId });
    }
  });
  
  // Handle game clock updates (the core anti-spoiler feature)
  socket.on('update_delay', (data) => {
    const { roomId, gameClockSeconds, userId, playbackRate } = data;
    
    if (rooms[roomId] && rooms[roomId].users[socket.id]) {
      const currentTime = Date.now();
      
      // Update user's game clock position with timestamp
      rooms[roomId].users[socket.id].gameClockSeconds = gameClockSeconds;
      rooms[roomId].users[socket.id].lastUpdateTime = currentTime;
      rooms[roomId].users[socket.id].lastActivity = currentTime;
      
      // Update playback rate if provided (for future enhancement)
      if (playbackRate !== undefined) {
        rooms[roomId].users[socket.id].playbackRate = playbackRate;
      }
      
      // Recalculate delays for all users in the room
      calculateDelays(roomId);
      
      console.log(`🕐 User ${rooms[roomId].users[socket.id].username} updated game clock to ${gameClockSeconds}s at ${new Date(currentTime).toISOString()} in room ${roomId}`);
      
      // Broadcast to room that someone updated their clock (optional)
      socket.to(roomId).emit('user_clock_updated', {
        userId: socket.id,
        username: rooms[roomId].users[socket.id].username,
        gameClockSeconds,
        timestamp: currentTime
      });
    }
  });
  
  // Handle delay toggle
  socket.on('toggle_delay', (data) => {
    const { roomId, delayEnabled } = data;
    
    if (rooms[roomId] && rooms[roomId].users[socket.id]) {
      rooms[roomId].users[socket.id].delayEnabled = delayEnabled;
      rooms[roomId].users[socket.id].lastActivity = Date.now();
      
      console.log(`⚡ User ${rooms[roomId].users[socket.id].username} ${delayEnabled ? 'enabled' : 'disabled'} delay in room ${roomId}`);
      
      // Send confirmation back to user
      socket.emit('delay_toggled', {
        delayEnabled: delayEnabled,
        message: delayEnabled ? 'Anti-spoiler delay enabled' : 'Anti-spoiler delay disabled'
      });
    }
  });
  
  // Handle chat messages (with delay delivery)
  socket.on('send_message', (data) => {
    const { roomId, message, userId, username, timestamp } = data;
    
    if (!rooms[roomId]) return;
    
    // Security: Validate user data
    if (!validateUserData({ userId, username })) {
      console.warn('❌ Invalid user data in message:', { userId, username, socketId: socket.id });
      return;
    }
    
    // Security: Sanitize message content
    const sanitizedMessage = sanitizeMessage(message);
    if (!sanitizedMessage) {
      console.warn('❌ Empty or invalid message after sanitization:', { originalMessage: message?.substring(0, 50), socketId: socket.id });
      return;
    }
    
    // Create message object
    const newMessage = {
      id: Date.now().toString() + '_' + socket.id,
      message: sanitizedMessage,
      userId,
      username,
      senderSocketId: socket.id,
      timestamp,
      sentAt: Date.now()
    };
    
    // Store message in room history
    rooms[roomId].messages.push(newMessage);
    
    // Deliver message to each user based on their delay settings
    Object.entries(rooms[roomId].users).forEach(([recipientSocketId, userData]) => {
      let delayMs = 0;
      
      // Only apply delay if user has delay enabled and it's not their own message
      if (userData.delayEnabled && recipientSocketId !== socket.id) {
        delayMs = userData.delaySeconds * 1000;
      }
      
      setTimeout(() => {
        io.to(recipientSocketId).emit('receive_message', {
          ...newMessage,
          deliveredAt: Date.now(),
          wasDelayed: delayMs > 0,
          delayApplied: userData.delaySeconds
        });
      }, delayMs);
    });
    
    console.log(`💬 Message queued from ${username} in room ${roomId} (max delay: ${Math.max(...Object.values(rooms[roomId].users).map(u => u.delayEnabled ? u.delaySeconds : 0))}s)`);
  });
  
  // Handle user activity ping (to track active users)
  socket.on('ping_activity', (data) => {
    const { roomId } = data;
    if (rooms[roomId] && rooms[roomId].users[socket.id]) {
      rooms[roomId].users[socket.id].lastActivity = Date.now();
    }
  });
  
  // Handle disconnection
  socket.on('disconnect', () => {
    console.log('🔌 Client disconnected:', socket.id);
    
    // Remove user from all rooms they were in
    Object.keys(rooms).forEach(roomId => {
      if (rooms[roomId].users && rooms[roomId].users[socket.id]) {
        removeUserFromRoom(socket.id, roomId);
      }
    });
  });
});

// Cleanup inactive users every 10 minutes
setInterval(() => {
  const now = Date.now();
  const INACTIVE_THRESHOLD = 10 * 60 * 1000; // 10 minutes
  
  Object.entries(rooms).forEach(([roomId, roomData]) => {
    let removedAnyUser = false;
    
    Object.entries(roomData.users).forEach(([socketId, userData]) => {
      if (now - userData.lastActivity > INACTIVE_THRESHOLD) {
        console.log(`🧹 Removing inactive user ${userData.username} from room ${roomId}`);
        removeUserFromRoom(socketId, roomId);
        removedAnyUser = true;
      }
    });
    
    // Recalculate delays after cleanup if users were removed
    if (removedAnyUser && Object.keys(roomData.users).length > 0) {
      calculateDelays(roomId);
    }
  });
}, 10 * 60 * 1000);

// Recalculate delays every 30 seconds to account for real-time progression
setInterval(() => {
  Object.keys(rooms).forEach(roomId => {
    if (rooms[roomId] && Object.keys(rooms[roomId].users).length > 1) {
      calculateDelays(roomId);
    }
  });
}, 30 * 1000);

// Start the server
const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`🚀 Sports Chat Server running on port ${PORT}`);
  console.log(`📊 Server started at ${new Date().toISOString()}`);
  console.log(`🌐 CORS enabled for all origins`);
  console.log(`✨ Features: Anti-spoiler delays, Leave chat, Delay toggle, Enhanced user tracking`);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('🛑 Server shutting down gracefully...');
  server.close(() => {
    console.log('✅ Server closed successfully');
    process.exit(0);
  });
});