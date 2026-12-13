import React, { useState, useEffect, useRef } from 'react';
import { X, Send, ExternalLink, CheckCheck, Wifi } from 'lucide-react';
import { API_BASE, getSocket } from '../utils/socket';

function formatMessageTime(isoOrText) {
  if (!isoOrText) return 'Just now';
  const d = new Date(isoOrText);
  if (Number.isNaN(d.getTime())) return String(isoOrText);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export default function ChatModal({ talent, project, currentUser = null, onClose }) {
  if (!talent) return null;

  const roomId = `room_${talent._id || talent.name.toLowerCase().replace(/\s+/g, '_')}`;
  const myRole = currentUser?.role || 'recruiter';
  const myName = currentUser?.name || (myRole === 'talent' ? talent.name : 'Recruiter');
  const myId = currentUser?._id || `guest_${myRole}`;

  const initialMsg = project
    ? `Namaste ${talent.name}! I saw your "${project.title}" (${project.price}) on StageUp. Are you available this week for a gig?`
    : `Hi ${talent.name}! Saw your proof reel on StageUp (${talent.skills?.[0] || 'work'}). Want to discuss a project.`;

  const defaultWelcome = [
    {
      _id: 'welcome_1',
      senderRole: 'talent',
      senderName: talent.name,
      text: `Namaste! Main ${talent.city} se hoon (${talent.turnaroundTime || '24 hrs'} delivery). Yahan live chat me apna brief ya drive link share kar sakte ho!`,
      createdAt: new Date().toISOString()
    }
  ];

  const [inputMsg, setInputMsg] = useState('');
  const [messages, setMessages] = useState(defaultWelcome);
  const [typingUser, setTypingUser] = useState('');
  const [activeParticipants, setActiveParticipants] = useState(1);
  const [isConnected, setIsConnected] = useState(false);

  const messagesEndRef = useRef(null);
  const typingTimeoutRef = useRef(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, typingUser]);

  useEffect(() => {
    let isMounted = true;
    const socket = getSocket();

    // Load persisted room history
    async function loadHistory() {
      try {
        const res = await fetch(`${API_BASE}/api/messages/${encodeURIComponent(roomId)}`);
        if (res.ok) {
          const history = await res.json();
          if (isMounted && Array.isArray(history) && history.length > 0) {
            setMessages(history);
          }
        }
      } catch (e) {}
    }
    loadHistory();

    const joinRoom = () => {
      setIsConnected(true);
      socket.emit('chat:join', {
        roomId,
        user: { _id: myId, name: myName, role: myRole }
      });
    };

    if (socket.connected) {
      joinRoom();
    }

    const handleConnect = () => joinRoom();
    const handleDisconnect = () => setIsConnected(false);

    const handleMessage = (msg) => {
      if (!msg || msg.roomId !== roomId) return;
      setMessages(prev => {
        const cleaned = prev.filter(m => m._id !== 'welcome_1');
        if (cleaned.some(m => m._id && msg._id && m._id === msg._id)) {
          return cleaned;
        }
        return [...cleaned, msg];
      });
    };

    const handleTyping = ({ roomId: incomingRoom, userName, isTyping }) => {
      if (incomingRoom !== roomId) return;
      setTypingUser(isTyping ? userName : '');
    };

    const handleRoomPresence = ({ roomId: incomingRoom, activeParticipants: count }) => {
      if (incomingRoom !== roomId) return;
      setActiveParticipants(count || 1);
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('chat:message', handleMessage);
    socket.on('chat:typing', handleTyping);
    socket.on('chat:room_presence', handleRoomPresence);

    return () => {
      isMounted = false;
      clearTimeout(typingTimeoutRef.current);
      socket.emit('chat:typing', { roomId, userName: myName, isTyping: false });
      socket.emit('chat:leave', { roomId });
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('chat:message', handleMessage);
      socket.off('chat:typing', handleTyping);
      socket.off('chat:room_presence', handleRoomPresence);
    };
  }, [roomId, myId, myName, myRole]);

  const handleInputChange = (e) => {
    const val = e.target.value;
    setInputMsg(val);

    const socket = getSocket();
    socket.emit('chat:typing', { roomId, userName: myName, isTyping: Boolean(val.trim()) });
    clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      socket.emit('chat:typing', { roomId, userName: myName, isTyping: false });
    }, 1500);
  };

  const handleSend = async (e) => {
    e.preventDefault();
    const text = inputMsg.trim();
    if (!text) return;

    setInputMsg('');
    const socket = getSocket();
    socket.emit('chat:typing', { roomId, userName: myName, isTyping: false });

    const payload = {
      roomId,
      talentId: talent._id || '',
      senderId: myId,
      senderName: myName,
      senderRole: myRole,
      text
    };

    if (socket.connected) {
      socket.emit('chat:send', payload, (ack) => {
        if (!ack?.ok) {
          setMessages(prev => [...prev, { _id: `local_${Date.now()}`, ...payload, createdAt: new Date().toISOString() }]);
        }
      });
    } else {
      try {
        const res = await fetch(`${API_BASE}/api/messages/${encodeURIComponent(roomId)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (res.ok) {
          const saved = await res.json();
          setMessages(prev => [...prev.filter(m => m._id !== 'welcome_1'), saved]);
          return;
        }
      } catch (err) {}
      setMessages(prev => [
        ...prev.filter(m => m._id !== 'welcome_1'),
        { _id: `local_${Date.now()}`, ...payload, createdAt: new Date().toISOString() }
      ]);
    }
  };

  const cleanPhone = (talent.phone || '+919811243210').replace(/[^0-9]/g, '');
  const waUrl = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(initialMsg)}`;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/75 backdrop-blur-sm animate-fadeIn font-sans">
      <div className="relative w-full max-w-md bg-white rounded-t-3xl sm:rounded-3xl border border-slate-200 h-[80vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Real-Time Chat Header */}
        <div className="flex items-center justify-between p-3.5 bg-forest text-white shadow-sm">
          <div className="flex items-center gap-2.5">
            <div className="relative">
              <img
                src={talent.avatar || 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?auto=format&fit=crop&w=400&q=80'}
                alt={talent.name}
                className="w-10 h-10 rounded-full object-cover border-2 border-white/40"
              />
              <span className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border border-white ${isConnected ? 'bg-emerald-300 animate-pulse' : 'bg-amber-300'}`}></span>
            </div>

            <div>
              <h3 className="font-heading font-extrabold text-sm text-white leading-tight">
                {talent.name}
              </h3>
              <span className="text-[11px] text-emerald-100 flex items-center gap-1 font-medium">
                <span>📍 {talent.city}</span> •{' '}
                <span className="inline-flex items-center gap-1">
                  <Wifi className="w-3 h-3" />
                  {isConnected ? `Live (${activeParticipants} in room)` : 'Reconnecting...'}
                </span>
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <a
              href={waUrl}
              target="_blank"
              rel="noreferrer"
              className="px-3 py-1 rounded-full bg-white/20 hover:bg-white/30 text-white text-xs font-semibold flex items-center gap-1 transition"
              title="Open real WhatsApp"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>WhatsApp</span>
            </a>

            <button
              onClick={onClose}
              className="w-8 h-8 rounded-full bg-white/20 hover:bg-white/30 flex items-center justify-center text-white transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Notice banner */}
        <div className="bg-slate-50 px-3 py-2 border-b border-slate-200 text-[11px] text-slate-600 text-center font-medium">
          Real-Time Socket.IO Chat • 100% Escrow Protected • Zero commission
        </div>

        {/* Message bubble stream */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-100/70">
          {messages.map((m, idx) => {
            const isMine = (m.senderId && m.senderId === myId) || (!m.senderId && m.senderRole === myRole);
            return (
              <div
                key={m._id || idx}
                className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
              >
                {!isMine && m.senderName && (
                  <span className="text-[10px] font-semibold text-slate-500 ml-1 mb-0.5">
                    {m.senderName} ({m.senderRole})
                  </span>
                )}
                <div
                  className={`max-w-[85%] rounded-2xl p-3 text-xs sm:text-sm leading-relaxed shadow-xs ${
                    isMine
                      ? 'bg-gradient-to-r from-coral to-rose-600 text-white rounded-br-none'
                      : 'bg-white text-slate-900 border border-slate-200 rounded-bl-none'
                  }`}
                >
                  <p>{m.text}</p>
                  <div
                    className={`mt-1 flex items-center justify-end gap-1 text-[9px] ${
                      isMine ? 'text-rose-100' : 'text-slate-400'
                    }`}
                  >
                    <span>{formatMessageTime(m.createdAt || m.time)}</span>
                    {isMine && <CheckCheck className="w-3 h-3 text-white" />}
                  </div>
                </div>
              </div>
            );
          })}

          {typingUser && (
            <div className="flex items-start">
              <div className="bg-white border border-slate-200 rounded-2xl rounded-bl-none px-3 py-2 text-xs text-slate-500 italic shadow-xs">
                {typingUser} is typing...
              </div>
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* Input Bar */}
        <form onSubmit={handleSend} className="p-3 bg-white border-t border-slate-200 flex items-center gap-2">
          <input
            type="text"
            value={inputMsg}
            onChange={handleInputChange}
            placeholder="Type a live message or brief..."
            className="flex-1 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-coral focus:ring-2 focus:ring-rose-500/10 transition"
          />

          <button
            type="submit"
            className="w-10 h-10 rounded-xl bg-forest hover:bg-emerald-700 text-white flex items-center justify-center transition shrink-0 shadow-sm"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
}
