import { useEffect, useMemo, useRef, useState } from 'react';
import { UploadCloud, Trash2, Image as ImageIcon, WifiOff, Eye, X, Loader, Folder, Film, Play, Download, RefreshCw } from 'lucide-react';
import type { GalleryFile, VideoFile } from '../hooks/useWebRTC';

interface GalleryBridgeProps {
  localGallery: GalleryFile[];
  remoteGallery: GalleryFile[];
  isGalleryListLoading?: boolean;
  hasLoadedRemoteGallery?: boolean;
  galleryListError?: string | null;
  remoteVideos?: VideoFile[];
  isVideoListLoading?: boolean;
  remoteVideosHasMore?: boolean;
  remoteVideoTotalCount?: number;
  videoListError?: string | null;
  downloadProgress: { [fileId: string]: number };
  lightboxImage: string | null;
  setLightboxImage: (img: string | null) => void;
  selectedVideo?: { url: string; name: string; duration: number; size: number } | null;
  setSelectedVideo?: (v: { url: string; name: string; duration: number; size: number } | null) => void;
  addLocalFile: (file: File) => Promise<void>;
  removeLocalFile: (id: string) => void;
  requestRemoteGalleryList?: () => void;
  requestRemoteFile: (id: string) => void;
  requestRemoteVideo?: (id: string) => void;
  requestRemoteVideosList?: (reset?: boolean) => void;
  isConnected: boolean;
}

type Tab = 'my-gallery' | 'shared-gallery';
type SharedMediaType = 'photos' | 'videos';

export function GalleryBridge({
  localGallery,
  remoteGallery,
  isGalleryListLoading = false,
  hasLoadedRemoteGallery = false,
  galleryListError = null,
  remoteVideos = [],
  isVideoListLoading = false,
  remoteVideosHasMore = false,
  remoteVideoTotalCount = 0,
  videoListError = null,
  downloadProgress,
  lightboxImage,
  setLightboxImage,
  selectedVideo,
  setSelectedVideo,
  addLocalFile,
  removeLocalFile,
  requestRemoteGalleryList,
  requestRemoteFile,
  requestRemoteVideo,
  requestRemoteVideosList,
  isConnected
}: GalleryBridgeProps) {
  const [activeTab, setActiveTab] = useState<Tab>('my-gallery');
  const [sharedMediaType, setSharedMediaType] = useState<SharedMediaType>('photos');
  const [selectedPhotoAlbum, setSelectedPhotoAlbum] = useState<string>('all');
  const [selectedVideoAlbum, setSelectedVideoAlbum] = useState<string>('all');
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoRequestStartedRef = useRef(false);

  useEffect(() => {
    if (!isConnected) {
      videoRequestStartedRef.current = false;
      return;
    }
    if (sharedMediaType !== 'videos' || videoRequestStartedRef.current) return;
    if (remoteVideos.length > 0) {
      videoRequestStartedRef.current = true;
      return;
    }

    videoRequestStartedRef.current = true;
    requestRemoteVideosList?.(true);
  }, [isConnected, remoteVideos.length, requestRemoteVideosList, sharedMediaType]);

  const refreshRemoteVideos = () => {
    videoRequestStartedRef.current = true;
    requestRemoteVideosList?.(true);
  };

  // Group remote photos into albums
  const remotePhotoAlbums = useMemo(() => {
    const counts: { [album: string]: number } = {};
    remoteGallery.forEach(f => {
      const alb = f.album || 'Photos';
      counts[alb] = (counts[alb] || 0) + 1;
    });
    return counts;
  }, [remoteGallery]);

  const filteredRemoteGallery = useMemo(() => {
    if (selectedPhotoAlbum === 'all') return remoteGallery;
    return remoteGallery.filter(f => (f.album || 'Photos') === selectedPhotoAlbum);
  }, [remoteGallery, selectedPhotoAlbum]);

  // Group remote videos into albums
  const remoteVideoAlbums = useMemo(() => {
    const counts: { [album: string]: number } = {};
    remoteVideos.forEach(v => {
      const alb = v.album || 'Videos';
      counts[alb] = (counts[alb] || 0) + 1;
    });
    return counts;
  }, [remoteVideos]);

  const filteredRemoteVideos = useMemo(() => {
    if (selectedVideoAlbum === 'all') return remoteVideos;
    return remoteVideos.filter(v => (v.album || 'Videos') === selectedVideoAlbum);
  }, [remoteVideos, selectedVideoAlbum]);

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
        if (file.type.startsWith('image/')) {
          await addLocalFile(file);
        }
      }
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      for (let i = 0; i < e.target.files.length; i++) {
        const file = e.target.files[i];
        if (file.type.startsWith('image/')) {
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
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  };

  // Helper: Format duration (seconds to MM:SS or HH:MM:SS)
  const formatDuration = (seconds: number) => {
    if (!seconds || isNaN(seconds)) return '00:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    const hrs = Math.floor(mins / 60);
    if (hrs > 0) {
      const remMins = mins % 60;
      return `${hrs}:${remMins < 10 ? '0' : ''}${remMins}:${secs < 10 ? '0' : ''}${secs}`;
    }
    return `${mins < 10 ? '0' : ''}${mins}:${secs < 10 ? '0' : ''}${secs}`;
  };

  return (
    <div className="glass-panel gallery-bridge">
      <div className="sidebar-tabs" style={{ marginBottom: '1rem' }}>
        <div
          className={`sidebar-tab ${activeTab === 'my-gallery' ? 'active' : ''}`}
          onClick={() => setActiveTab('my-gallery')}
        >
          My Uploads ({localGallery.length})
        </div>
        <div
          className={`sidebar-tab ${activeTab === 'shared-gallery' ? 'active' : ''}`}
          onClick={() => setActiveTab('shared-gallery')}
        >
          Audience Media Bridge ({remoteGallery.length + remoteVideos.length})
        </div>
      </div>

      <div className="sidebar-content">
        {activeTab === 'my-gallery' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', height: '100%' }}>
            <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
              Add images from your local computer below. These files stay completely on your device in browser memory and are only shared on-demand over the WebRTC bridge when the remote partner views them.
            </p>

            <div
              className={`gallery-drag-area ${isDragging ? 'dragging' : ''}`}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              onClick={triggerFileSelect}
            >
              <UploadCloud size={32} color="var(--color-primary)" />
              <h3>Drag & Drop Images</h3>
              <p style={{ fontSize: '0.8rem' }}>or click to browse local files</p>
              <input
                type="file"
                ref={fileInputRef}
                onChange={handleFileSelect}
                multiple
                accept="image/*"
                style={{ display: 'none' }}
              />
            </div>

            {localGallery.length === 0 ? (
              <div className="empty-state">
                <ImageIcon size={28} color="var(--text-muted)" />
                <p>Your local gallery is empty</p>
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
                        <ImageIcon size={20} color="var(--text-muted)" />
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
          // Shared Gallery & Video Bridge Tab
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', height: '100%' }}>
            {!isConnected ? (
              <div className="empty-state" style={{ padding: '3rem 1rem' }}>
                <WifiOff size={40} color="var(--color-error)" style={{ marginBottom: '0.5rem' }} />
                <h3>P2P Bridge Offline</h3>
                <p style={{ fontSize: '0.85rem', maxWidth: '300px', marginTop: '0.5rem' }}>
                  Please start your camera / video call to establish a direct WebRTC connection with the other participant. Once connected, you can browse their photos and videos in real-time.
                </p>
              </div>
            ) : (
              <>
                {/* Media Type Sub-Tabs (Photos vs Videos) */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <div className="media-subtabs" style={{ display: 'flex', gap: '0.5rem' }}>
                    <button
                      className={`btn ${sharedMediaType === 'photos' ? 'btn-primary' : 'btn-outline'}`}
                      onClick={() => setSharedMediaType('photos')}
                      style={{ padding: '0.3rem 0.75rem', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '5px' }}
                    >
                      <ImageIcon size={14} /> Photos ({remoteGallery.length})
                    </button>
                    <button
                      className={`btn ${sharedMediaType === 'videos' ? 'btn-primary' : 'btn-outline'}`}
                      onClick={() => setSharedMediaType('videos')}
                      style={{ padding: '0.3rem 0.75rem', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '5px' }}
                    >
                      <Film size={14} /> Videos ({remoteVideos.length})
                    </button>
                  </div>

                  <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                    Direct peer-to-peer storage stream
                  </p>
                </div>

                {/* ================= PHOTOS SECTION ================= */}
                {sharedMediaType === 'photos' && (
                  <>
                    {/* Album / Category Filter Pills */}
                    {Object.keys(remotePhotoAlbums).length > 0 && (
                      <div className="album-filters">
                        <button
                          className={`album-pill ${selectedPhotoAlbum === 'all' ? 'active' : ''}`}
                          onClick={() => setSelectedPhotoAlbum('all')}
                        >
                          <Folder size={12} style={{ marginRight: '4px' }} />
                          All Photos ({remoteGallery.length})
                        </button>
                        {Object.entries(remotePhotoAlbums).map(([albumName, count]) => (
                          <button
                            key={albumName}
                            className={`album-pill ${selectedPhotoAlbum === albumName ? 'active' : ''}`}
                            onClick={() => setSelectedPhotoAlbum(albumName)}
                          >
                            {albumName} ({count})
                          </button>
                        ))}
                      </div>
                    )}

                    {filteredRemoteGallery.length === 0 ? (
                      <div className="empty-state">
                        {galleryListError ? (
                          <>
                            <ImageIcon size={28} color="var(--color-error)" style={{ marginBottom: '0.5rem' }} />
                            <p style={{ fontSize: '0.9rem' }}>Could not load shared photos</p>
                            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '0.65rem' }}>
                              {galleryListError}
                            </span>
                            <button className="btn btn-outline" onClick={() => requestRemoteGalleryList?.()}>
                              <RefreshCw size={13} /> Retry
                            </button>
                          </>
                        ) : isGalleryListLoading && !hasLoadedRemoteGallery ? (
                          <>
                            <Loader size={24} className="loader-spinner" style={{ marginBottom: '0.5rem' }} />
                            <p style={{ fontSize: '0.9rem' }}>Loading audience pictures & albums...</p>
                            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                              Retrieving camera roll, screenshots, downloads, and social media.
                            </span>
                          </>
                        ) : remoteGallery.length === 0 ? (
                          <>
                            <ImageIcon size={28} color="var(--text-muted)" style={{ marginBottom: '0.5rem' }} />
                            <p style={{ fontSize: '0.9rem' }}>No shared photos found</p>
                            <button className="btn btn-outline" onClick={() => requestRemoteGalleryList?.()}>
                              <RefreshCw size={13} /> Refresh
                            </button>
                          </>
                        ) : (
                          <>
                            <ImageIcon size={28} color="var(--text-muted)" style={{ marginBottom: '0.5rem' }} />
                            <p style={{ fontSize: '0.9rem' }}>No pictures in {selectedPhotoAlbum}</p>
                          </>
                        )}
                      </div>
                    ) : (
                      <div className="gallery-grid">
                        {filteredRemoteGallery.map(file => {
                          const isDownloading = downloadProgress[file.id] !== undefined;
                          const progress = downloadProgress[file.id] || 0;

                          return (
                            <div
                              key={file.id}
                              className="gallery-item"
                              onClick={() => !isDownloading && requestRemoteFile(file.id)}
                              title={`${file.name} • ${file.album || 'Photos'} (${formatSize(file.size)})`}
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
                                  <ImageIcon size={20} color="var(--text-muted)" />
                                </div>
                              )}

                              {/* Album category pill overlay */}
                              {file.album && (
                                <span className="gallery-album-badge" title={file.album}>
                                  {file.album}
                                </span>
                              )}
                              
                              {isDownloading ? (
                                <div className="gallery-download-progress">
                                  <span>{progress}%</span>
                                </div>
                              ) : (
                                <div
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

                {/* ================= VIDEOS SECTION ================= */}
                {sharedMediaType === 'videos' && (
                  <>
                    {/* Video Album / Category Filter Pills */}
                    {Object.keys(remoteVideoAlbums).length > 0 && (
                      <div className="album-filters">
                        <button
                          className={`album-pill ${selectedVideoAlbum === 'all' ? 'active' : ''}`}
                          onClick={() => setSelectedVideoAlbum('all')}
                        >
                          <Folder size={12} style={{ marginRight: '4px' }} />
                          All Videos ({remoteVideos.length})
                        </button>
                        {Object.entries(remoteVideoAlbums).map(([albumName, count]) => (
                          <button
                            key={albumName}
                            className={`album-pill ${selectedVideoAlbum === albumName ? 'active' : ''}`}
                            onClick={() => setSelectedVideoAlbum(albumName)}
                          >
                            {albumName} ({count})
                          </button>
                        ))}
                      </div>
                    )}

                    {filteredRemoteVideos.length === 0 ? (
                      <div className="empty-state">
                        {remoteVideos.length === 0 ? (
                          videoListError ? (
                            <>
                              <Film size={28} color="var(--color-error)" style={{ marginBottom: '0.5rem' }} />
                              <p style={{ fontSize: '0.9rem' }}>Could not load shared videos</p>
                              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '0.65rem' }}>
                                {videoListError}
                              </span>
                              <button className="btn btn-outline" onClick={refreshRemoteVideos}>
                                <RefreshCw size={13} /> Retry
                              </button>
                            </>
                          ) : isVideoListLoading ? (
                            <>
                              <Loader size={24} className="loader-spinner" style={{ marginBottom: '0.5rem' }} />
                              <p style={{ fontSize: '0.9rem' }}>Loading the first video page...</p>
                              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                                Thumbnails are processed in small batches to keep the room responsive.
                              </span>
                            </>
                          ) : (
                            <>
                              <Film size={28} color="var(--text-muted)" style={{ marginBottom: '0.5rem' }} />
                              <p style={{ fontSize: '0.9rem' }}>No shared videos found</p>
                              <button className="btn btn-outline" onClick={refreshRemoteVideos}>
                                <RefreshCw size={13} /> Refresh
                              </button>
                            </>
                          )
                        ) : (
                          <>
                            <Film size={28} color="var(--text-muted)" style={{ marginBottom: '0.5rem' }} />
                            <p style={{ fontSize: '0.9rem' }}>No videos in {selectedVideoAlbum}</p>
                          </>
                        )}
                      </div>
                    ) : (
                      <div className="gallery-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(90px, 1fr))' }}>
                        {filteredRemoteVideos.map(video => {
                          const isDownloading = downloadProgress[video.id] !== undefined;
                          const progress = downloadProgress[video.id] || 0;

                          return (
                            <div
                              key={video.id}
                              className="gallery-item video-item"
                              onClick={() => !isDownloading && requestRemoteVideo && requestRemoteVideo(video.id)}
                              title={`${video.name} • ${video.album || 'Videos'} • ${formatDuration(video.duration)} (${formatSize(video.size)})`}
                            >
                              {video.thumbnail ? (
                                <img
                                  src={video.thumbnail}
                                  alt={video.name}
                                  className="gallery-thumb"
                                  style={{ opacity: isDownloading ? 0.3 : 1 }}
                                  onError={(e) => { e.currentTarget.style.display = 'none'; }}
                                />
                              ) : (
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', width: '100%', background: 'rgba(255,255,255,0.03)', borderRadius: '4px' }}>
                                  <Film size={22} color="var(--text-muted)" />
                                </div>
                              )}

                              {/* Center Play Button Overlay */}
                              {!isDownloading && (
                                <div className="video-play-center-btn">
                                  <Play size={14} fill="#fff" color="#fff" />
                                </div>
                              )}

                              {/* Duration Badge bottom-right */}
                              {video.duration > 0 && (
                                <span className="gallery-duration-badge">
                                  {formatDuration(video.duration)}
                                </span>
                              )}

                              {/* Album Badge bottom-left */}
                              {video.album && (
                                <span className="gallery-album-badge" title={video.album}>
                                  {video.album}
                                </span>
                              )}
                              
                              {isDownloading ? (
                                <div className="gallery-download-progress">
                                  <Loader size={16} className="loader-spinner" style={{ marginBottom: '2px' }} />
                                  <span>{progress}%</span>
                                </div>
                              ) : (
                                <div
                                  className="hover-overlay"
                                  onMouseEnter={(e) => { e.currentTarget.style.opacity = '1'; }}
                                  onMouseLeave={(e) => { e.currentTarget.style.opacity = '0'; }}
                                >
                                  <Play size={18} fill="#fff" color="#fff" />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {remoteVideos.length > 0 && (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                          Loaded {remoteVideos.length}{remoteVideoTotalCount > 0 ? ` of ${remoteVideoTotalCount}` : ''}
                        </span>
                        <div style={{ display: 'flex', gap: '0.5rem' }}>
                          <button
                            className="btn btn-outline"
                            onClick={refreshRemoteVideos}
                            disabled={isVideoListLoading}
                            style={{ padding: '0.3rem 0.6rem', fontSize: '0.75rem' }}
                          >
                            <RefreshCw size={12} className={isVideoListLoading ? 'loader-spinner' : ''} /> Refresh
                          </button>
                          {remoteVideosHasMore && (
                            <button
                              className="btn btn-primary"
                              onClick={() => requestRemoteVideosList?.(false)}
                              disabled={isVideoListLoading}
                              style={{ padding: '0.3rem 0.6rem', fontSize: '0.75rem' }}
                            >
                              {isVideoListLoading ? <Loader size={12} className="loader-spinner" /> : null}
                              {isVideoListLoading ? 'Loading...' : 'Load more'}
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Lightbox / Full-screen Image Viewer */}
      {lightboxImage && (
        <div className="lightbox" onClick={() => setLightboxImage(null)}>
          <div className="lightbox-content" onClick={(e) => e.stopPropagation()}>
            <button className="lightbox-close" onClick={() => setLightboxImage(null)}>
              <X size={18} /> Close View
            </button>
            <img src={lightboxImage} alt="Shared Full Size" className="lightbox-img" />
          </div>
        </div>
      )}

      {/* Lightbox / Video Player Modal */}
      {selectedVideo && (
        <div className="lightbox" onClick={() => setSelectedVideo && setSelectedVideo(null)}>
          <div className="lightbox-content video-lightbox-container" onClick={(e) => e.stopPropagation()}>
            <div className="video-modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', overflow: 'hidden' }}>
                <Film size={18} color="var(--color-primary)" />
                <span className="video-modal-title" title={selectedVideo.name}>
                  {selectedVideo.name}
                </span>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', flexShrink: 0 }}>
                  ({formatSize(selectedVideo.size)})
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <a
                  href={selectedVideo.url}
                  download={selectedVideo.name}
                  className="btn btn-outline"
                  style={{ padding: '0.25rem 0.5rem', fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                >
                  <Download size={13} /> Save
                </a>
                <button
                  className="lightbox-close-icon"
                  onClick={() => setSelectedVideo && setSelectedVideo(null)}
                >
                  <X size={18} />
                </button>
              </div>
            </div>
            <video
              src={selectedVideo.url}
              controls
              autoPlay
              playsInline
              onError={() => alert('This browser cannot play the video codec. You can still use Save to download it.')}
              className="video-player-element"
            />
          </div>
        </div>
      )}
    </div>
  );
}
