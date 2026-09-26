import React, { useEffect, useRef, useState } from 'react';
import { Camera, CameraOff, Mic, MicOff, Maximize2 } from 'lucide-react';

interface FloatingVideoProps {
  stream: MediaStream | null;
  label: string;
  isLocal: boolean;
  cameraEnabled?: boolean;
  micEnabled?: boolean;
  onToggleCamera?: () => void;
  onToggleMic?: () => void;
  initialX?: number;
  initialY?: number;
}

export function FloatingVideo({
  stream,
  label,
  isLocal,
  cameraEnabled = true,
  micEnabled = true,
  onToggleCamera,
  onToggleMic,
  initialX = 20,
  initialY = 80
}: FloatingVideoProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [position, setPosition] = useState({ x: initialX, y: initialY });
  const [isDragging, setIsDragging] = useState(false);
  const [size, setSize] = useState({ width: 240, height: 180 });
  const dragRef = useRef<{ startX: number; startY: number; startPos: { x: number; y: number } } | null>(null);

  useEffect(() => {
    if (videoRef.current && stream) {
      if (videoRef.current.srcObject !== stream) {
        videoRef.current.srcObject = stream;
      }
    }
  }, [stream]);

  const handleMouseDown = (e: React.MouseEvent) => {
    // Only drag with left click, and don't drag if clicking buttons
    if (e.button !== 0 || (e.target as HTMLElement).closest('.video-control-btn')) return;
    
    e.preventDefault();
    setIsDragging(true);
    
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startPos: { ...position }
    };

    const handleMouseMove = (moveEvent: MouseEvent) => {
      if (!dragRef.current) return;
      const dx = moveEvent.clientX - dragRef.current.startX;
      const dy = moveEvent.clientY - dragRef.current.startY;
      
      // Calculate bounds (stay inside viewport)
      const newX = Math.max(10, Math.min(window.innerWidth - size.width - 10, dragRef.current.startPos.x + dx));
      const newY = Math.max(10, Math.min(window.innerHeight - size.height - 10, dragRef.current.startPos.y + dy));
      
      setPosition({ x: newX, y: newY });
    };

    const handleMouseUp = () => {
      setIsDragging(false);
      dragRef.current = null;
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
  };

  // Toggle layout size
  const toggleSize = () => {
    setSize(prev => prev.width === 240 ? { width: 360, height: 270 } : { width: 240, height: 180 });
  };

  if (!stream) return null;

  return (
    <div
      className={`floating-video-window ${isDragging ? 'active' : ''} ${!isLocal ? 'remote' : ''}`}
      style={{
        left: `${position.x}px`,
        top: `${position.y}px`,
        width: `${size.width}px`,
        height: `${size.height}px`,
        position: 'fixed',
        zIndex: 500
      }}
      onMouseDown={handleMouseDown}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={isLocal} // Avoid local feedback echo
        className="video-stream"
        style={{ transform: isLocal ? 'scaleX(-1)' : 'none' }} // Mirror local camera
      />
      
      <div className="video-label">
        {label} {isLocal ? '(You)' : ''}
      </div>

      <div className="video-controls">
        <button 
          onClick={toggleSize}
          className="video-control-btn"
          title="Toggle Size"
        >
          <Maximize2 size={12} />
        </button>
        
        {isLocal && onToggleCamera && (
          <button
            onClick={onToggleCamera}
            className={`video-control-btn ${!cameraEnabled ? 'disabled' : ''}`}
            title={cameraEnabled ? 'Disable Camera' : 'Enable Camera'}
          >
            {cameraEnabled ? <Camera size={12} /> : <CameraOff size={12} />}
          </button>
        )}
        
        {isLocal && onToggleMic && (
          <button
            onClick={onToggleMic}
            className={`video-control-btn ${!micEnabled ? 'disabled' : ''}`}
            title={micEnabled ? 'Mute Mic' : 'Unmute Mic'}
          >
            {micEnabled ? <Mic size={12} /> : <MicOff size={12} />}
          </button>
        )}
      </div>
    </div>
  );
}
