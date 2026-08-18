import { useMemo, useRef, useState } from 'react';
import { UploadCloud, Trash2, Image as ImageIcon, WifiOff, Eye, X, Loader, Folder, Play, Film } from 'lucide-react';
import type { GalleryFile } from '../hooks/useWebRTC';

interface GalleryBridgeProps {
  localGallery: GalleryFile[];
  remoteGallery: GalleryFile[];
  downloadProgress: { [fileId: string]: number };
  lightboxImage: string | null;
  setLightboxImage: (img: string | null) => void;
  addLocalFile: (file: File) => Promise<void>;
  removeLocalFile: (id: string) => void;
  requestRemoteFile: (id: string) => void;
  isConnected: boolean;
}

type Tab = 'my-gallery' | 'shared-gallery';

export function GalleryBridge({
  localGallery,
  remoteGallery,
  downloadProgress,
  lightboxImage,
  setLightboxImage,
  addLocalFile,
  removeLocalFile,
  requestRemoteFile,
  isConnected
}: GalleryBridgeProps) {
  const [activeTab, setActiveTab] = useState<Tab>('my-gallery');
  const [selectedAlbum, setSelectedAlbum] = useState<string>('all');
  const [mediaTypeFilter, setMediaTypeFilter] = useState<'all' | 'photo' | 'video'>('all');
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Group remote photos into albums
  const remoteAlbums = useMemo(() => {
    const counts: { [album: string]: number } = {};
    remoteGallery.forEach(f => {
      const alb = f.album || (f.mediaType === 'video' ? 'Videos' : 'Photos');
      counts[alb] = (counts[alb] || 0) + 1;
    });
    return counts;
  }, [remoteGallery]);

  // Count photos and videos
  const mediaCounts = useMemo(() => {
    let photos = 0;
    let videos = 0;
    remoteGallery.forEach(f => {
      if (f.mediaType === 'video' || f.type.startsWith('video/')) {
        videos++;
      } else {
        photos++;
      }
    });
    return { photos, videos };
  }, [remoteGallery]);

  const filteredRemoteGallery = useMemo(() => {
    return remoteGallery.filter(f => {
      const alb = f.album || (f.mediaType === 'video' ? 'Videos' : 'Photos');
      const matchesAlbum = selectedAlbum === 'all' || alb === selectedAlbum;
      const isVid = f.mediaType === 'video' || f.type.startsWith('video/');
      const matchesType = mediaTypeFilter === 'all' || (mediaTypeFilter === 'video' ? isVid : !isVid);
      return matchesAlbum && matchesType;
    });
  }, [remoteGallery, selectedAlbum, mediaTypeFilter]);

  // Drag and Drop handlers
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      for (let i = 0; i < e.dataTransfer.files.length; i++) {
        const file = e.dataTransfer.files[i];
        if (file.type.startsWith('image/') || file.type.startsWith('video/')) {
          await addLocalFile(file);
        }
      }
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      for (let i = 0; i < e.target.files.length; i++) {
        const file = e.target.files[i];
        if (file.type.startsWith('image/') || file.type.startsWith('video/')) {
          await addLocalFile(file);
        }
      }
    }
  };

  const triggerFileSelect = () => {
    fileInputRef.current?.click();
  };

  // Helper: Format bytes
  const formatSize = (bytes: number) => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  };

  // Helper: Format duration
  const formatDuration = (sec?: number) => {
    if (!sec) return '';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  return (
    <div className="glass-panel gallery-bridge">
      <div className="sidebar-tabs" style={{ marginBottom: '1rem' }}>
        <div
          className={`sidebar-tab ${activeTab === 'my-gallery' ? 'active' : ''}`}
          onClick={() => setActiveTab('my-gallery')}
        >
          My Device Media ({localGallery.length})
        </div>
        <div
          className={`sidebar-tab ${activeTab === 'shared-gallery' ? 'active' : ''}`}
          onClick={() => setActiveTab('shared-gallery')}
        >
          Shared Media Bridge ({remoteGallery.length})
        </div>
      </div>

      <div className="sidebar-content">
        {activeTab === 'my-gallery' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', height: '100%' }}>
            <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
              Add photos and videos from your local computer below. These files stay completely on your device in browser memory and are only shared on-demand over the WebRTC bridge when the remote partner views them.
            </p>

            <div
              className={`gallery-drag-area ${isDragging ? 'dragging' : ''}`}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              onClick={triggerFileSelect}
            >
              <UploadCloud size={32} color="var(--color-primary)" />
              <h3>Drag & Drop Photos & Videos</h3>
              <p style={{ fontSize: '0.8rem' }}>or click to browse local media files</p>
              <input
                type="file"
                ref={fileInputRef}
                onChange={handleFileSelect}
                multiple
                accept="image/*,video/*"
                style={{ display: 'none' }}
              />
            </div>

            {localGallery.length === 0 ? (
              <div className="empty-state">
                <ImageIcon size={28} color="var(--text-muted)" />
                <p>Your local media gallery is empty</p>
              </div>
            ) : (
              <div className="gallery-grid">
                {localGallery.map(file => (
                  <div key={file.id} className="gallery-item" title={`${file.name} (${formatSize(file.size)})`}>
                    {file.thumbnail ? (
                      <img
                        src={file.thumbnail}
                        alt={file.name}
                        className="gallery-thumb"
                        onError={(e) => { e.currentTarget.style.display = 'none'; }}
                      />
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', width: '100%', background: 'rgba(255,255,255,0.03)' }}>
                        {file.type.startsWith('video/') ? (
                          <Film size={20} color="var(--text-muted)" />
                        ) : (
                          <ImageIcon size={20} color="var(--text-muted)" />
                        )}
                      </div>
                    )}
                    <button
                      className="gallery-remove-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeLocalFile(file.id);
                      }}
                      title="Remove from Gallery"
                    >
                      <Trash2 size={10} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          // Shared Gallery Bridge Tab
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', height: '100%' }}>
            {!isConnected ? (
              <div className="empty-state" style={{ padding: '3rem 1rem' }}>
                <WifiOff size={40} color="var(--color-error)" style={{ marginBottom: '0.5rem' }} />
                <h3>P2P Bridge Offline</h3>
                <p style={{ fontSize: '0.85rem', maxWidth: '300px', marginTop: '0.5rem' }}>
                  Please start your camera / video call to establish a direct WebRTC connection with the other participant. Once connected, you can browse their full photos and videos gallery in real-time.
                </p>
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                    Connected to audience device storage. All folders (Screenshots, WhatsApp, Downloads, Camera, Videos, etc.) are available.
                  </p>
                </div>

                {/* Media Type & Album Filter Pills */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  {mediaCounts.videos > 0 && (
                    <div className="album-filters" style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                      <button
                        className={`album-pill ${mediaTypeFilter === 'all' ? 'active' : ''}`}
                        onClick={() => setMediaTypeFilter('all')}
                        style={{ fontSize: '0.75rem', padding: '0.2rem 0.55rem' }}
                      >
                        All Media ({remoteGallery.length})
                      </button>
                      <button
                        className={`album-pill ${mediaTypeFilter === 'photo' ? 'active' : ''}`}
                        onClick={() => setMediaTypeFilter('photo')}
                        style={{ fontSize: '0.75rem', padding: '0.2rem 0.55rem' }}
                      >
                        <ImageIcon size={11} style={{ marginRight: '3px' }} />
                        Photos ({mediaCounts.photos})
                      </button>
                      <button
                        className={`album-pill ${mediaTypeFilter === 'video' ? 'active' : ''}`}
                        onClick={() => setMediaTypeFilter('video')}
                        style={{ fontSize: '0.75rem', padding: '0.2rem 0.55rem' }}
                      >
                        <Film size={11} style={{ marginRight: '3px' }} />
                        Videos ({mediaCounts.videos})
                      </button>
                    </div>
                  )}

                  {Object.keys(remoteAlbums).length > 0 && (
                    <div className="album-filters" style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', paddingBottom: '0.25rem' }}>
                      <button
                        className={`album-pill ${selectedAlbum === 'all' ? 'active' : ''}`}
                        onClick={() => setSelectedAlbum('all')}
                        style={{ fontSize: '0.75rem', padding: '0.2rem 0.55rem' }}
                      >
                        <Folder size={11} style={{ marginRight: '3px' }} />
                        All Folders ({remoteGallery.length})
                      </button>
                      {Object.entries(remoteAlbums).map(([albumName, count]) => (
                        <button
                          key={albumName}
                          className={`album-pill ${selectedAlbum === albumName ? 'active' : ''}`}
                          onClick={() => setSelectedAlbum(albumName)}
                          style={{ fontSize: '0.75rem', padding: '0.2rem 0.55rem' }}
                        >
                          {albumName} ({count})
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {filteredRemoteGallery.length === 0 ? (
                  <div className="empty-state">
                    {remoteGallery.length === 0 ? (
                      <>
                        <Loader size={24} className="loader-spinner" style={{ marginBottom: '0.5rem' }} />
                        <p style={{ fontSize: '0.9rem' }}>Loading audience photos & videos...</p>
                        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                          Retrieving camera roll, screenshots, downloads, videos, and social media.
                        </span>
                      </>
                    ) : (
                      <>
                        <ImageIcon size={28} color="var(--text-muted)" style={{ marginBottom: '0.5rem' }} />
                        <p style={{ fontSize: '0.9rem' }}>No media found matching current filter</p>
                      </>
                    )}
                  </div>
                ) : (
                  <div className="gallery-grid">
                    {filteredRemoteGallery.map(file => {
                      const isDownloading = downloadProgress[file.id] !== undefined;
                      const progress = downloadProgress[file.id] || 0;
                      const isVid = file.mediaType === 'video' || file.type.startsWith('video/');

                      return (
                        <div
                          key={file.id}
                          className="gallery-item"
                          onClick={() => !isDownloading && requestRemoteFile(file.id)}
                          title={`${file.name} • ${file.album || (isVid ? 'Videos' : 'Photos')} (${formatSize(file.size)})`}
                        >
                          {file.thumbnail ? (
                            <img
                              src={file.thumbnail}
                              alt={file.name}
                              className="gallery-thumb"
                              style={{ opacity: isDownloading ? 0.3 : 1 }}
                              onError={(e) => { e.currentTarget.style.display = 'none'; }}
                            />
                          ) : (
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', width: '100%', background: 'rgba(255,255,255,0.03)', borderRadius: '4px' }}>
                              {isVid ? (
                                <Film size={20} color="var(--text-muted)" />
                              ) : (
                                <ImageIcon size={20} color="var(--text-muted)" />
                              )}
                            </div>
                          )}

                          {/* Video Indicator with Duration */}
                          {isVid && (
                            <div className="gallery-video-badge">
                              <Play size={8} fill="#fff" color="#fff" />
                              {file.duration ? <span>{formatDuration(file.duration)}</span> : <span>Video</span>}
                            </div>
                          )}

                          {/* Album category pill overlay */}
                          {file.album && (
                            <span className="gallery-album-badge" title={file.album}>
                              {file.album}
                            </span>
                          )}
                          
                          {isDownloading ? (
                            <div 
                              style={{
                                position: 'absolute',
                                top: 0,
                                left: 0,
                                right: 0,
                                bottom: 0,
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                justifyContent: 'center',
                                background: 'rgba(0,0,0,0.6)',
                                fontSize: '10px',
                                fontWeight: 'bold'
                              }}
                            >
                              <span>{progress}%</span>
                            </div>
                          ) : (
                            <div
                              style={{
                                position: 'absolute',
                                top: 0,
                                left: 0,
                                right: 0,
                                bottom: 0,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                opacity: 0,
                                background: 'rgba(0,0,0,0.4)',
                                transition: 'opacity 0.2s'
                              }}
                              className="hover-overlay"
                              onMouseEnter={(e) => { e.currentTarget.style.opacity = '1'; }}
                              onMouseLeave={(e) => { e.currentTarget.style.opacity = '0'; }}
                            >
                              <Eye size={16} />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Lightbox / Full-screen Media Viewer (Photo + Video) */}
      {lightboxImage && (
        <div className="lightbox" onClick={() => setLightboxImage(null)}>
          <div className="lightbox-content" onClick={(e) => e.stopPropagation()}>
            <button className="lightbox-close" onClick={() => setLightboxImage(null)}>
              <X size={18} /> Close View
            </button>
            {lightboxImage.startsWith('data:video') ? (
              <video src={lightboxImage} controls autoPlay className="lightbox-video" style={{ maxWidth: '90vw', maxHeight: '85vh', borderRadius: '8px' }} />
            ) : (
              <img src={lightboxImage} alt="Shared Full Size" className="lightbox-img" />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
