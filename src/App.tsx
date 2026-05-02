/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Terminal, Activity, ShieldCheck, Zap, AlertCircle, Menu, X } from 'lucide-react';
import { 
  collection, 
  onSnapshot, 
  setDoc, 
  query, 
  orderBy, 
  limit, 
  serverTimestamp,
  doc
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import { db, auth } from './lib/firebase';

interface AuditEntry {
  id: string;
  timestamp: string;
  msg: string;
  isValid: boolean;
}

class DataAgent {
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  vx: number;
  vy: number;
  ease: number;
  friction: number;
  size: number;
  color: string;
  originalColor: string;

  constructor(canvasWidth: number, canvasHeight: number) {
    this.x = Math.random() * canvasWidth;
    this.y = Math.random() * canvasHeight;
    this.targetX = this.x;
    this.targetY = this.y;
    this.vx = 0;
    this.vy = 0;
    this.ease = 0.05 + Math.random() * 0.03;
    this.friction = 0.92;
    this.size = Math.random() > 0.95 ? 3 : 1.5;
    this.originalColor = Math.random() > 0.8 ? '#4285f4' : '#30363d';
    this.color = this.originalColor;
  }

  update(interactionX: number, interactionY: number) {
    // Basic movement towards target
    const dx = this.targetX - this.x;
    const dy = this.targetY - this.y;
    
    this.vx += dx * this.ease;
    this.vy += dy * this.ease;

    // Interaction (Fluid-like repulsion)
    const mdx = this.x - interactionX;
    const mdy = this.y - interactionY;
    const dist = Math.sqrt(mdx * mdx + mdy * mdy);
    const force = 80;
    
    if (dist < force) {
      const angle = Math.atan2(mdy, mdx);
      const push = (force - dist) / force;
      this.vx += Math.cos(angle) * push * 12;
      this.vy += Math.sin(angle) * push * 12;
    }

    this.vx *= this.friction;
    this.vy *= this.friction;
    this.x += this.vx;
    this.y += this.vy;
  }

  draw(ctx: CanvasRenderingContext2D, isMobile: boolean) {
    ctx.fillStyle = this.color;
    if (this.color === '#4285f4' && !isMobile) {
      ctx.shadowBlur = 10;
      ctx.shadowColor = 'rgba(66, 133, 244, 0.5)';
      // Draw as diamond for active points
      ctx.beginPath();
      ctx.moveTo(this.x, this.y - this.size);
      ctx.lineTo(this.x + this.size, this.y);
      ctx.lineTo(this.x, this.y + this.size);
      ctx.lineTo(this.x - this.size, this.y);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.shadowBlur = 0;
      ctx.fillRect(this.x, this.y, this.size, this.size);
    }
    ctx.shadowBlur = 0;
  }
}

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
  }
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
    },
    operationType,
    path
  }
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const agentsRef = useRef<DataAgent[]>([]);
  const interactionRef = useRef({ x: -1000, y: -1000 });
  const audioContextRef = useRef<AudioContext | null>(null);
  const [logs, setLogs] = useState<AuditEntry[]>([]);
  const [status] = useState('OPTIMAL');
  const [activeNumber, setActiveNumber] = useState<number | null>(5);
  const activeNumberRef = useRef<number | null>(5);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const isMobileRef = useRef(window.innerWidth < 1024);

  // Sync ref with state
  useEffect(() => {
    activeNumberRef.current = activeNumber;
  }, [activeNumber]);

  // Firestore subscription for Audit Trail
  useEffect(() => {
    const q = query(collection(db, 'audit'), orderBy('createdAt', 'desc'), limit(isMobileRef.current ? 12 : 30));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const entries: AuditEntry[] = [];
      snapshot.forEach((doc) => {
        entries.push({ id: doc.id, ...doc.data() } as AuditEntry);
      });
      setLogs(entries);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'audit');
    });

    return () => unsubscribe();
  }, []);

  const initAudio = useCallback(() => {
    if (!audioContextRef.current) {
      audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
    }
    if (audioContextRef.current.state === 'suspended') {
      audioContextRef.current.resume();
    }
  }, []);

  const playSynth = useCallback((freq: number, type: 'sine' | 'square' | 'triangle' = 'sine', duration = 0.1) => {
    if (!audioContextRef.current || isMobileRef.current) return;
    const ctx = audioContextRef.current;
    
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    
    osc.type = type;
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    
    gain.gain.setValueAtTime(0.05, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration);
    
    osc.connect(gain);
    gain.connect(ctx.destination);
    
    osc.start();
    osc.stop(ctx.currentTime + duration);
  }, []);

  const logEvent = useCallback(async (msg: string, isValid = false) => {
    const entryId = Math.random().toString(36).substring(2, 15);
    const path = `audit/${entryId}`;
    try {
      await setDoc(doc(db, 'audit', entryId), {
        msg,
        isValid,
        timestamp: new Date().toISOString(),
        createdAt: serverTimestamp()
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }, []);

  const getPointsForNumber = useCallback((num: number, width: number, height: number) => {
    const pts: { x: number; y: number }[] = [];
    const tCanvas = document.createElement('canvas');
    const tCtx = tCanvas.getContext('2d');
    if (!tCtx) return pts;

    tCanvas.width = 150;
    tCanvas.height = 150;
    tCtx.font = "bold 130px 'JetBrains Mono'";
    tCtx.textAlign = "center";
    tCtx.textBaseline = "middle";
    tCtx.fillStyle = "white";
    tCtx.fillText(String(num), 75, 75);

    const imageData = tCtx.getImageData(0, 0, 150, 150).data;
    const isMobile = width < 640;
    const scale = Math.min(width, height) / (isMobile ? 240 : 180);
    const step = isMobile ? 4 : 3;
    
    for (let y = 0; y < 150; y += step) {
      for (let x = 0; x < 150; x += step) {
        if (imageData[(y * 150 + x) * 4 + 3] > 128) {
          pts.push({
            x: x * scale + (width / 2 - (75 * scale)),
            y: y * scale + (height / 2 - (75 * scale)),
          });
        }
      }
    }
    return pts;
  }, []);

  const changeNumber = useCallback((num: number) => {
    initAudio();
    setActiveNumber(num);
    if (!canvasRef.current) return;
    const { width, height } = canvasRef.current;
    const pts = getPointsForNumber(num, width, height);
    
    const baseFreq = 261.63;
    const freq = baseFreq + (num * 40);
    playSynth(freq, 'sine', 0.3);
    playSynth(freq * 2, 'triangle', 0.05);

    agentsRef.current.forEach((a, i) => {
      const p = pts[i % pts.length];
      if (p) {
        a.targetX = p.x;
        a.targetY = p.y;
        a.color = '#4285f4';
      }
    });

    logEvent(`ORCHESTRATOR: Reconfiguring swarm to NUM_${num}`);
    logEvent(`HASH: ${Math.random().toString(16).toUpperCase().substring(2, 10)} - VALIDATED`, true);
  }, [getPointsForNumber, logEvent, playSynth, initAudio]);

  const increment = useCallback(() => {
    const next = Math.min(10, (activeNumber ?? 0) + 1);
    changeNumber(next);
  }, [activeNumber, changeNumber]);

  const decrement = useCallback(() => {
    const next = Math.max(1, (activeNumber ?? 2) - 1);
    changeNumber(next);
  }, [activeNumber, changeNumber]);

  const scatter = useCallback(() => {
    initAudio();
    playSynth(150, 'square', 0.2);
    setActiveNumber(null);
    if (!canvasRef.current) return;
    const { width, height } = canvasRef.current;
    
    agentsRef.current.forEach((a) => {
      a.targetX = Math.random() * width;
      a.targetY = Math.random() * height;
      a.color = a.originalColor;
    });

    logEvent("ALERT: Swarm scattered by manual override", false);
  }, [logEvent, playSynth, initAudio]);

  // Setup canvas and animation loop only once
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const resize = () => {
      canvas.width = canvas.offsetWidth;
      canvas.height = canvas.offsetHeight;
      isMobileRef.current = canvas.width < 1024;
      if (activeNumberRef.current !== null) {
        const pts = getPointsForNumber(activeNumberRef.current, canvas.width, canvas.height);
        agentsRef.current.forEach((a, i) => {
           const p = pts[i % pts.length];
           if (p) {
             a.targetX = p.x;
             a.targetY = p.y;
           }
        });
      }
    };

    const handleMouseMove = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      interactionRef.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };

    const handleTouchInteraction = (e: TouchEvent) => {
      if (e.touches.length > 0) {
        const rect = canvas.getBoundingClientRect();
        interactionRef.current = { 
          x: e.touches[0].clientX - rect.left, 
          y: e.touches[0].clientY - rect.top 
        };
      }
    };

    const handleInteractionEnd = () => {
      interactionRef.current = { x: -1000, y: -1000 };
    };

    window.addEventListener('resize', resize);
    window.addEventListener('mousemove', handleMouseMove);
    canvas.addEventListener('mouseleave', handleInteractionEnd);
    canvas.addEventListener('touchstart', handleTouchInteraction, { passive: true });
    canvas.addEventListener('touchmove', handleTouchInteraction, { passive: true });
    canvas.addEventListener('touchend', handleInteractionEnd);
    resize();

    const initialAgents: DataAgent[] = [];
    const particleCount = isMobileRef.current ? 450 : 1000;
    for (let i = 0; i < particleCount; i++) {
        initialAgents.push(new DataAgent(canvas.width, canvas.height));
    }
    agentsRef.current = initialAgents;
    setTimeout(() => changeNumber(5), 500);

    let animationId: number;
    const animate = () => {
      const isMobile = isMobileRef.current;
      // Deeper trail effect
      ctx.fillStyle = 'rgba(10, 12, 16, 0.15)'; 
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      
      // Technical Grid Overlay
      ctx.strokeStyle = 'rgba(31, 36, 44, 0.1)';
      ctx.lineWidth = 1;
      const gridSize = isMobile ? 80 : 40;
      for(let x = 0; x < canvas.width; x += gridSize) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, canvas.height);
        ctx.stroke();
      }
      for(let y = 0; y < canvas.height; y += gridSize) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(canvas.width, y);
        ctx.stroke();
      }

      agentsRef.current.forEach((a) => {
        a.update(interactionRef.current.x, interactionRef.current.y);
        a.draw(ctx, isMobile);
      });
      animationId = requestAnimationFrame(animate);
    };

    animate();

    return () => {
      window.removeEventListener('resize', resize);
      window.removeEventListener('mousemove', handleMouseMove);
      canvas.removeEventListener('mouseleave', handleInteractionEnd);
      canvas.removeEventListener('touchstart', handleTouchInteraction);
      canvas.removeEventListener('touchmove', handleTouchInteraction);
      canvas.removeEventListener('touchend', handleInteractionEnd);
      cancelAnimationFrame(animationId);
    };
  }, [getPointsForNumber]);

  return (
    <div id="ledger-monitor" className="flex h-screen w-screen bg-ledger-bg text-ledger-text font-mono overflow-hidden">
      {/* Sidebar Overlay for Mobile */}
      <AnimatePresence>
        {isSidebarOpen && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setIsSidebarOpen(false)}
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-40 lg:hidden"
          />
        )}
      </AnimatePresence>

      {/* Sidebar: Audit Trail */}
      <motion.aside 
        initial={false}
        animate={{ 
          x: (isSidebarOpen || window.innerWidth >= 1024) ? 0 : -320 
        }}
        transition={{ type: 'spring', damping: 25, stiffness: 200 }}
        className={`fixed lg:relative inset-y-0 left-0 w-80 max-w-[85vw] border-r border-ledger-border bg-ledger-panel flex flex-col p-6 shadow-2xl z-50 transition-transform lg:translate-x-0 ${!isSidebarOpen && 'lg:flex hidden'}`}
      >
        <div className="flex items-center justify-between mb-8 border-b border-ledger-border pb-4">
          <div className="flex items-center gap-2">
            <Terminal size={18} className="text-ledger-accent" />
            <h2 className="text-sm font-bold tracking-widest uppercase">Audit Trail</h2>
          </div>
          <button 
            onClick={() => setIsSidebarOpen(false)}
            className="lg:hidden p-2 hover:bg-white/5 rounded-lg text-ledger-text-muted"
          >
            <X size={20} />
          </button>
        </div>
        
        <div className="flex-grow overflow-y-auto audit-log-scrollbar pr-2 space-y-4">
          <AnimatePresence mode="popLayout">
            {logs.map((log) => (
              <motion.div
                key={log.id}
                initial={{ opacity: 0, x: -20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, scale: 0.95 }}
                className={`text-[10px] pl-3 border-l-2 py-1 leading-relaxed ${
                  log.isValid ? 'border-ledger-success bg-ledger-success/5' : 'border-ledger-border'
                }`}
              >
                <div className="flex justify-between items-start mb-1">
                  <span className="text-ledger-text-muted font-light">[{log.timestamp}]</span>
                  {log.isValid && <ShieldCheck size={10} className="text-ledger-success" />}
                </div>
                <div className={log.isValid ? 'text-ledger-success' : ''}>{log.msg}</div>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>

        <div className="mt-8 pt-4 border-t border-ledger-border">
          <div className="flex items-center justify-between text-[10px] text-ledger-text-muted">
            <span>NETWORK_NODES</span>
            <span className="text-ledger-accent">8,241 ACTIVE</span>
          </div>
        </div>
      </motion.aside>

      {/* Main Content Area */}
      <main className="flex-grow flex flex-col relative overflow-hidden">
        {/* Header */}
        <header className="px-4 lg:px-10 py-4 lg:py-6 border-b border-ledger-border bg-ledger-bg/80 backdrop-blur-md flex justify-between items-center z-30">
          <div className="flex items-center gap-3">
            <button 
              onClick={() => setIsSidebarOpen(true)}
              className="lg:hidden p-2 bg-ledger-panel border border-ledger-border rounded-lg hover:border-ledger-accent transition-all active:scale-95"
            >
              <Menu size={20} />
            </button>
            <div className="flex flex-col">
              <div className="flex items-center gap-2 sm:gap-3">
                <Activity size={18} className="text-ledger-accent animate-pulse" />
                <h1 className="text-sm sm:text-lg font-bold tracking-tight">IO26_ORCHESTRATOR</h1>
              </div>
              <span className="hidden xs:block text-[9px] sm:text-[10px] text-ledger-text-muted ml-8 uppercase tracking-widest">
                Location: Cluster_Alpha // 12ms
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-6">
            <div className="flex items-center gap-1.5 sm:gap-2 px-2.5 py-1 sm:py-1.5 rounded-full bg-ledger-success/10 border border-ledger-success text-ledger-success text-[9px] sm:text-[10px] font-medium shadow-[0_0_15px_rgba(52,168,83,0.2)]">
              <div className="w-1.5 h-1.5 rounded-full bg-ledger-success animate-ping" />
              <span className="hidden sm:inline">SYSTEM_HEALTH:</span> {status}
            </div>
            <div className="hidden xs:flex items-center gap-3 sm:gap-4 text-ledger-text-muted">
              <Zap size={15} />
              <AlertCircle size={15} />
            </div>
          </div>
        </header>

        {/* Visualization Area */}
        <div className="relative flex-grow group">
          <canvas id="main-canvas" ref={canvasRef} className="w-full h-full block touch-none" />
          
          {/* Scanline Effect */}
          <div className="absolute inset-0 pointer-events-none opacity-[0.03] bg-[linear-gradient(rgba(18,16,16,0)_50%,rgba(0,0,0,0.25)_50%),linear-gradient(90deg,rgba(255,0,0,0.06),rgba(0,255,0,0.02),rgba(0,0,255,0.06))] bg-[length:100%_4px,3px_100%]" />
          
          <div className="absolute inset-0 pointer-events-none bg-[radial-gradient(circle_at_center,transparent_0%,rgba(10,12,16,0.5)_100%)]" />
          
          <AnimatePresence mode="wait">
            <motion.div
              key={activeNumber}
              initial={{ opacity: 0, scale: 1.1 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              transition={{ duration: 0.2 }}
              className="absolute inset-0 pointer-events-none flex items-center justify-center"
            >
              <div className="text-[20vw] font-bold text-ledger-accent/5 select-none blur-3xl">
                {activeNumber}
              </div>
            </motion.div>
          </AnimatePresence>
          
          {/* Controls Overlay */}
          <div className="absolute bottom-10 lg:bottom-12 left-0 right-0 px-4 flex justify-center z-30 pointer-events-none">
            <div className="pointer-events-auto flex items-center gap-1.5 bg-ledger-panel/90 p-1.5 sm:p-2 rounded-xl sm:rounded-2xl border border-ledger-border shadow-2xl max-w-full backdrop-blur-xl relative overflow-hidden">
              
              {/* Fade masks for horizontal scroll */}
              <div className="absolute left-0 top-0 bottom-0 w-8 bg-gradient-to-r from-ledger-panel/90 to-transparent z-10 pointer-events-none lg:hidden" />
              <div className="absolute right-0 top-0 bottom-0 w-8 bg-gradient-to-l from-ledger-panel/90 to-transparent z-10 pointer-events-none lg:hidden" />

              <motion.button 
                id="btn-decrement"
                onClick={decrement}
                disabled={activeNumber === 1}
                animate={{ opacity: activeNumber === 1 ? 0.2 : 1, scale: activeNumber === 1 ? 0.95 : 1 }}
                whileTap={{ scale: 0.9 }}
                className="min-w-[40px] h-10 sm:min-w-[44px] sm:h-11 flex items-center justify-center rounded-lg text-sm font-bold bg-ledger-bg border border-ledger-border text-ledger-text-muted enabled:hover:text-ledger-accent transition-all z-20"
              >
                -1
              </motion.button>

              <div className="w-[1px] h-6 bg-ledger-border mx-1 shrink-0" />

              <div className="flex items-center gap-1.5 px-2 overflow-x-auto no-scrollbar snap-x snap-mandatory scroll-smooth">
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((num) => (
                  <motion.button 
                    key={num}
                    id={`btn-set-${num}`} 
                    onClick={() => changeNumber(num)}
                    whileHover={{ y: -2 }}
                    whileTap={{ scale: 0.9 }}
                    className={`min-w-[38px] h-9 sm:min-w-[42px] sm:h-11 flex items-center justify-center rounded-lg text-[11px] sm:text-xs font-bold transition-all border shrink-0 snap-center ${
                      activeNumber === num 
                        ? 'bg-ledger-accent border-ledger-accent text-white shadow-[0_0_15px_rgba(66,133,244,0.4)]' 
                        : 'bg-ledger-bg border-ledger-border text-ledger-text-muted hover:text-ledger-accent'
                    }`}
                  >
                    {num}
                  </motion.button>
                ))}
              </div>

              <div className="w-[1px] h-6 bg-ledger-border mx-1 shrink-0" />

              <motion.button 
                id="btn-increment"
                onClick={increment}
                disabled={activeNumber === 10}
                animate={{ opacity: activeNumber === 10 ? 0.2 : 1, scale: activeNumber === 10 ? 0.95 : 1 }}
                whileTap={{ scale: 0.9 }}
                className="min-w-[40px] h-10 sm:min-w-[44px] sm:h-11 flex items-center justify-center rounded-lg text-sm font-bold bg-ledger-bg border border-ledger-border text-ledger-text-muted enabled:hover:text-ledger-accent transition-all z-20"
              >
                +1
              </motion.button>

              <div className="w-[1px] h-8 bg-ledger-border mx-1 shrink-0" />
              
              <motion.button 
                id="btn-scatter"
                onClick={scatter}
                whileTap={{ scale: 0.9 }}
                className="px-4 h-10 sm:h-11 whitespace-nowrap rounded-lg text-[10px] font-bold bg-red-900/10 text-red-500 border border-red-900/30 transition-all hover:bg-red-500 hover:text-white shrink-0"
              >
                SCATTER
              </motion.button>
            </div>
          </div>
        </div>

        {/* Footer Info */}
        <footer className="px-4 sm:px-10 py-2 sm:py-3 border-t border-ledger-border flex justify-between items-center text-[8px] sm:text-[9px] text-ledger-text-muted/60 tracking-widest bg-ledger-panel/30">
          <span>SCANNING... COMPLETED</span>
          <span className="hidden xs:block">ENTROPY: 0.221 | STABILITY: 99.9%</span>
          <span>© 2026 IO_SYSTEMS</span>
        </footer>
      </main>
    </div>
  );
}
