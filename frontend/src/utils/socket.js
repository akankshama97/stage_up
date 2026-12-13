import { io } from 'socket.io-client';

export const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

let socketInstance = null;

/**
 * Returns a shared Socket.IO client instance connected to the StageUp real-time server.
 * Uses VITE_API_URL in production or same-origin Vite proxy (/socket.io) in development.
 */
export function getSocket() {
  if (!socketInstance) {
    socketInstance = io(API_BASE || undefined, {
      transports: ['websocket', 'polling'],
      autoConnect: true,
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 1000
    });
  }
  return socketInstance;
}

export function identifySocketUser(user) {
  if (!user) return;
  const socket = getSocket();
  socket.emit('presence:identify', {
    userId: user._id,
    name: user.name,
    role: user.role
  });
}
