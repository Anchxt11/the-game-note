import React, { useRef, useEffect, useLayoutEffect, useState, useCallback, useMemo } from 'react';
import { flushSync } from 'react-dom';
import { UnsortedDrawer } from './UnsortedDrawer';
import { invoke } from '@tauri-apps/api/core';
import { CommentAuthor, useCommentAuthor } from '../utils/commentAuthor';
import { CommentAvatar } from './CommentAvatar';
import { CommentCard } from './CommentCard';
import { TaskListCard } from './TaskListCard';
import { VariableCard } from './sim/VariableCard';
import { CurveCard } from './sim/CurveCard';
import { CollectionCard } from './sim/CollectionCard';
import { SimulationCard } from './sim/SimulationCard';
import { MatrixCard } from './sim/MatrixCard';
import { SweepCard } from './sim/SweepCard';
import { ScaledCard } from './sim/ScaledCard';
import { balancingLayoutWidth, isBalancingCard } from '../sim/model';
import { RecordCard } from './sim/RecordCard';
import { EntryCard } from '../wiki/EntryCard';
import { StrokeCard } from '../draw/StrokeCards';
import { EditorViewport, StrokeEditor } from '../draw/StrokeEditor';
import { Stroke, boxOf, decodeStrokes, isStrokeCard } from '../draw/strokes';
import { useSim } from '../sim/SimContext';
import { interpolateHtml, interpolateText } from '../sim/interpolate';
import { decorateMentions, linkUnlinkedMention } from '../wiki/mentionUtils';
import { useWiki } from '../wiki/WikiContext';
import { Element, ElementPositionUpdate, ToolType, TableSubTarget, CardColorTint, CARD_COLORS } from '../types';
import { isTouchPrimary, isAndroid, isPhoneScreen, isTablet, isAndroidTablet, getDeviceCategory } from '../utils/platform';
import {
  CanvasViewApi, MAX_SCALE, Point, Rect, anyVisible, boundsOf, centerPanFor, fitScale, loadView, measureCards, minScaleFor, saveView,
} from '../utils/canvasView';
import { VersionsBadge } from './VersionsDialog';
import { PresencePins } from './PresencePins';
import { saveSelection, restoreSelection, SavedSelection } from '../utils/selectionUtils';
import {
  FolderPlus,
  BookOpen,
  Brain,
  Palette,
  ChevronRight,
  Scale,
  History,
  Globe,
  HelpCircle,
  FileText,
  Share2,
  Layers,
  Film,
  Code,
  Volume2,
  Link as LinkIcon,
  Image as ImageIcon,
  User,
  CornerUpRight,
  Trash2,
  Copy,
  CopyPlus,
  Lock,
  Unlock,
  X,
  CheckSquare,
  RefreshCw,
} from 'lucide-react';
import { commitFieldOnPress } from '../utils/commitField';
import { createDragGhosts } from '../utils/dragGhosts';
import { MissingPicture } from './MissingPicture';
import { useImagePreview } from '../services/imagePreview';
import { BoardIconRenderer, getBoardThemeForTitle } from '../utils/boardIconUtils';

const isLightColor = (hex?: string): boolean => {
  if (!hex || hex === 'transparent' || !hex.startsWith('#')) return false;
  const c = hex.substring(1);
  const rgb = parseInt(c.length === 3 ? c.split('').map(x => x + x).join('') : c, 16);
  const r = (rgb >> 16) & 0xff;
  const g = (rgb >> 8) & 0xff;
  const b = (rgb >> 0) & 0xff;
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luma > 150;
};

const getRichLinkData = (url: string) => {
  const clean = url.trim();
  if (!clean) return null;

  // Check for YouTube video IDs
  const ytMatch = clean.match(/(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/i);
  if (ytMatch && ytMatch[1]) {
    const videoId = ytMatch[1];
    return {
      type: 'youtube',
      title: 'How the Nemesis System Creates Stories',
      domainUrl: `https://www.youtube.com/watch?v=${videoId}...`,
      imageUrl: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
      iconColor: '#ff0000',
      description: '',
    };
  }

  // Check for Steam App IDs or Store URLs
  const steamAppMatch = clean.match(/\/app\/(\d+)/i);
  if (steamAppMatch || clean.toLowerCase().includes('steampowered.com') || clean.toLowerCase().includes('brekekekex')) {
    const appId = steamAppMatch ? steamAppMatch[1] : '2358720';
    return {
      type: 'steam',
      title: 'BREKEKEKEX',
      domainUrl: clean.length > 32 ? clean.substring(0, 28) + '...' : clean,
      imageUrl: `https://cdn.akamai.steamstatic.com/steam/apps/${appId}/header.jpg`,
      iconColor: '#1b2838',
      description: 'Hunt frogs, clash with cultists, and survive close-range arena combat in this short, skill-driven swamp adventure.',
    };
  }

  // General web article / link - Generate live real-time visual screen capture using thum.io!
  let hostname = 'https://www.web-link.org';
  let fullTargetUrl = clean;
  try {
    fullTargetUrl = clean.startsWith('http') ? clean : `https://${clean}`;
    const parsed = new URL(fullTargetUrl);
    hostname = parsed.hostname;
  } catch {
    hostname = clean;
    fullTargetUrl = `https://${clean}`;
  }

  return {
    type: 'web',
    title: hostname.replace(/^www\./, '').toUpperCase() + ' - Official Web Page',
    domainUrl: clean.length > 32 ? clean.substring(0, 28) + '...' : clean,
    imageUrl: `https://image.thum.io/get/width/800/crop/600/noanimate/${encodeURI(fullTargetUrl)}`,
    iconColor: '#4c9aff',
    description: `Access official resources, documentation, and live preview content directly from ${hostname}.`,
  };
};

/** How long after the last keystroke a rich-text edit is written to the database. */
const AUTOSAVE_DELAY_MS = 600;

// Mathematically locked, jitter-free antialiased dot grid.
// Shared by the React render and the live (DOM-driven) zoom/pan path.
const BASE_GRID = 22;
function getGridStyle(panX: number, panY: number, scale: number, minScale: number) {
  const scaledGrid = BASE_GRID * scale;
  // Account for radial-gradient centering at (scaledGrid/2, scaledGrid/2):
  // (pan - scaledGrid / 2) places the dot at exactly (pan + k * scaledGrid), matching canvas coordinates 1:1.
  const rawX = panX - scaledGrid / 2;
  const rawY = panY - scaledGrid / 2;
  const gridPosX = Number((((rawX % scaledGrid) + scaledGrid) % scaledGrid).toFixed(3));
  const gridPosY = Number((((rawY % scaledGrid) + scaledGrid) % scaledGrid).toFixed(3));
  const gridPatternSize = Number(scaledGrid.toFixed(3));
  // Antialiased dot sizing with perceptual scaling
  const dotRadius = Math.max(0.75, Math.min(1.35, 0.85 * Math.pow(scale, 0.35)));
  // Smooth opacity falloff when zoomed out to prevent high-frequency moiré noise
  const fade = Math.min(1, Math.max(0, (scale - minScale) / 0.35));
  const dotAlpha = Number((0.14 * fade).toFixed(3));
  return {
    backgroundPosition: `${gridPosX}px ${gridPosY}px`,
    backgroundSize: `${gridPatternSize}px ${gridPatternSize}px`,
    backgroundImage: dotAlpha > 0.005
      ? `radial-gradient(circle, rgba(255, 255, 255, ${dotAlpha}) ${dotRadius.toFixed(2)}px, rgba(255, 255, 255, 0) ${(dotRadius + 0.5).toFixed(2)}px)`
      : 'none',
  };
}

const openExternalUrl = async (targetUrl: string) => {
  if (!targetUrl) return;
  const finalUrl = targetUrl.startsWith('http') ? targetUrl : `https://${targetUrl}`;
  try {
    await invoke('open_external_url', { url: finalUrl });
  } catch (e) {
    window.open(finalUrl, '_blank', 'noopener,noreferrer');
  }
};

interface NoteRichEditorComponentProps {
  id: string;
  isEditing: boolean;
  content: any;
  onContentChange: (id: string, content: any) => void;
  setActiveInlineComment: (val: any) => void;
}

const NoteRichEditorComponent: React.FC<NoteRichEditorComponentProps> = ({
  id,
  isEditing,
  content,
  onContentChange,
  setActiveInlineComment,
}) => {
  const editorRef = useRef<HTMLDivElement>(null);
  const lastSavedSelRef = useRef<SavedSelection | null>(null);

  const rawText = content.text || '';
  const hasFormatting =
    rawText.includes('<ul') ||
    rawText.includes('<ol') ||
    rawText.includes('<li') ||
    rawText.includes('text-align') ||
    rawText.includes('&nbsp;') ||
    rawText.includes('\u00A0') ||
    rawText.includes('<h') ||
    rawText.includes('<pre') ||
    rawText.includes('<blockquote');

  const cleanHtml = (rawText.replace(/<[^>]*>/g, '').trim() === '' && !hasFormatting) ? '' : rawText;
  // Outside editing, {{formula}} placeholders show live values from the project's design data.
  const { registry: simRegistry } = useSim();
  // Outside editing, wiki mentions follow renamed entries and unlinked mentions are highlighted.
  const { mentionIndex } = useWiki();
  const decoratedHtml = useMemo(() => (isEditing ? cleanHtml : decorateMentions(cleanHtml, mentionIndex)), [isEditing, cleanHtml, mentionIndex]);
  const displayHtml = isEditing ? cleanHtml : interpolateHtml(decoratedHtml, simRegistry);
  const lastHtmlRef = useRef<string>(cleanHtml);
  const prevEditingRef = useRef(isEditing);

  const contentRef = useRef(content);
  contentRef.current = content;
  const onContentChangeRef = useRef(onContentChange);
  onContentChangeRef.current = onContentChange;

  const flushChanges = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    // Showing live {{value}} chips or unlinked mentions (not editing): the DOM isn't the note's source text.
    if (el.querySelector('.gn-var-chip, .gn-unlinked')) return;
    const text = el.textContent || '';
    const html = el.innerHTML;
    const hasFmt = html.includes('<ul') || html.includes('<ol') || html.includes('<li') || html.includes('text-align') || html.includes('&nbsp;') || html.includes('\u00A0') || html.includes('<h') || html.includes('<pre') || html.includes('<blockquote') || text.length > 0;
    const cleanText = (text.trim() === '' && !hasFmt) ? '' : html;
    const curContent = contentRef.current;
    if (cleanText !== (curContent.text || '')) {
      lastHtmlRef.current = cleanText;
      onContentChangeRef.current(id, { ...curContent, text: cleanText });
    }
  }, [id]);

  useLayoutEffect(() => {
    const el = editorRef.current;
    if (!el) return;

    const wasEditing = prevEditingRef.current;
    prevEditingRef.current = isEditing;

    // If editing just finished (e.g. clicked away from textbox), immediately flush changes
    // and DO NOT overwrite DOM with stale cleanHtml!
    if (wasEditing && !isEditing) {
      flushChanges();
      if (displayHtml !== cleanHtml) el.innerHTML = displayHtml;
      return;
    }

    // If DOM innerHTML already matches what should show or last user input, DO NOT touch innerHTML!
    if (el.innerHTML === displayHtml || (isEditing && el.innerHTML === lastHtmlRef.current)) {
      return;
    }

    if (isEditing) {
      const isFocused = document.activeElement === el || el.contains(document.activeElement);
      if (isFocused) {
        const currentSel = saveSelection(el) || lastSavedSelRef.current;
        el.innerHTML = cleanHtml;
        if (currentSel) {
          restoreSelection(el, currentSel);
        }
        return;
      }
    }

    el.innerHTML = displayHtml;
  }, [cleanHtml, displayHtml, isEditing, flushChanges]);

  const autosaveTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (autosaveTimerRef.current !== null) clearTimeout(autosaveTimerRef.current);
      flushChanges();
    };
  }, [flushChanges]);

  useEffect(() => {
    if (!isEditing) return;

    const handleSelectionChange = () => {
      const el = editorRef.current;
      if (!el) return;
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && (el.contains(sel.anchorNode) || el === sel.anchorNode)) {
        lastSavedSelRef.current = saveSelection(el);
      }
    };

    document.addEventListener('selectionchange', handleSelectionChange);
    return () => {
      document.removeEventListener('selectionchange', handleSelectionChange);
    };
  }, [isEditing]);

  useEffect(() => {
    if (isEditing && editorRef.current) {
      if (document.activeElement !== editorRef.current && !editorRef.current.contains(document.activeElement)) {
        editorRef.current.focus();
      }
    }
  }, [isEditing]);

  return (
    <div
      ref={editorRef}
      className="note-rich-editor"
      contentEditable={isEditing}
      suppressContentEditableWarning={true}
      data-placeholder="Start typing..."
      style={{ color: 'inherit', flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden' }}
      onKeyDown={(e) => {
        if (e.key === 'Tab') {
          e.preventDefault();
          e.stopPropagation();
          const selection = window.getSelection();
          if (!selection || selection.rangeCount === 0) return;
          
          let node: Node | null = selection.anchorNode;
          let inList = false;
          while (node && node !== e.currentTarget) {
            if (node.nodeName === 'LI' || node.nodeName === 'UL' || node.nodeName === 'OL') {
              inList = true;
              break;
            }
            node = node.parentNode;
          }

          if (inList) {
            if (e.shiftKey) {
              document.execCommand('outdent', false, undefined);
            } else {
              document.execCommand('indent', false, undefined);
            }
          } else {
            if (!e.shiftKey) {
              if (!document.execCommand('insertHTML', false, '&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;')) {
                document.execCommand('insertText', false, '        ');
              }
            }
          }
        }
      }}
      onPointerDown={(e) => {
        const target = e.target as HTMLElement;
        if (isEditing || target.closest('a') || target.closest('.milanote-inline-comment') || target.closest('.gn-unlinked')) {
          e.stopPropagation();
        }
      }}
      onMouseDown={(e) => {
        const target = e.target as HTMLElement;
        if (isEditing || target.closest('a') || target.closest('.milanote-inline-comment') || target.closest('.gn-unlinked')) {
          e.stopPropagation();
        }
      }}
      onClick={(e) => {
        const target = e.target as HTMLElement;
        const unlinked = target.closest('.gn-unlinked') as HTMLElement | null;
        if (unlinked && !isEditing) {
          e.stopPropagation();
          const entryId = unlinked.getAttribute('data-entry');
          const cur = contentRef.current;
          if (entryId) {
            const next = linkUnlinkedMention(cur.text || '', mentionIndex, entryId);
            if (next !== cur.text) onContentChangeRef.current(id, { ...cur, text: next });
          }
          return;
        }
        if (target.closest('.gn-mention')) return;
        const commentSpan = target.closest('.milanote-inline-comment') as HTMLElement | null;
        if (commentSpan) {
          e.stopPropagation();
          const commentId = commentSpan.getAttribute('data-comment-id');
          if (commentId) {
            const rect = commentSpan.getBoundingClientRect();
            setActiveInlineComment({
              elementId: id,
              commentId,
              rect: { top: rect.bottom + 8, left: rect.right - 20 }
            });
            return;
          }
        }
        const linkTag = target.closest('a') as HTMLAnchorElement | null;
        if (linkTag) {
          e.preventDefault();
          e.stopPropagation();
          if (linkTag.href && linkTag.href.trim() !== '') {
            openExternalUrl(linkTag.href);
          }
        }
      }}
      onInput={(e) => {
        const target = e.currentTarget;
        const html = target.innerHTML;
        const text = target.textContent || '';
        const hasFmt = html.includes('<ul') || html.includes('<ol') || html.includes('<li') || html.includes('text-align') || html.includes('&nbsp;') || html.includes('\u00A0') || html.includes('<h') || html.includes('<pre') || html.includes('<blockquote') || text.length > 0;
        if (text.trim() === '' && !hasFmt) {
          if (target.innerHTML === '<br>' || target.innerHTML === '<div><br></div>' || target.innerHTML === '<p><br></p>') {
            target.innerHTML = '';
          }
        }
        lastHtmlRef.current = target.innerHTML;
        // Autosave shortly after typing pauses so nothing is lost if the app closes mid-edit.
        if (autosaveTimerRef.current !== null) clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = window.setTimeout(() => {
          autosaveTimerRef.current = null;
          flushChanges();
        }, AUTOSAVE_DELAY_MS);
      }}
      onBlur={() => {
        if (autosaveTimerRef.current !== null) {
          clearTimeout(autosaveTimerRef.current);
          autosaveTimerRef.current = null;
        }
        flushChanges();
      }}
    />
  );
};

interface ImageCaptionEditorComponentProps {
  id: string;
  isEditing: boolean;
  caption: string;
  onContentChange: (id: string, content: any) => void;
  elContent: any;
}

const ImageCaptionEditorComponent: React.FC<ImageCaptionEditorComponentProps> = ({
  id,
  isEditing,
  caption,
  onContentChange,
  elContent,
}) => {
  const editorRef = useRef<HTMLDivElement>(null);
  const lastSavedSelRef = useRef<SavedSelection | null>(null);
  const cleanCaption = caption || '';
  const lastCaptionRef = useRef<string>(cleanCaption);
  const prevEditingRef = useRef(isEditing);

  const elContentRef = useRef(elContent);
  elContentRef.current = elContent;
  const onContentChangeRef = useRef(onContentChange);
  onContentChangeRef.current = onContentChange;

  const flushChanges = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    // Showing live {{value}} chips (not editing): the DOM isn't the note's source text.
    if (el.querySelector('.gn-var-chip')) return;
    const curContent = elContentRef.current;
    if (curContent.caption !== el.innerHTML) {
      lastCaptionRef.current = el.innerHTML;
      onContentChangeRef.current(id, { ...curContent, caption: el.innerHTML });
    }
  }, [id]);

  useLayoutEffect(() => {
    const el = editorRef.current;
    if (!el) return;

    const wasEditing = prevEditingRef.current;
    prevEditingRef.current = isEditing;

    if (wasEditing && !isEditing) {
      flushChanges();
      return;
    }

    if (el.innerHTML === cleanCaption || (isEditing && el.innerHTML === lastCaptionRef.current)) {
      return;
    }

    if (isEditing) {
      const isFocused = document.activeElement === el || el.contains(document.activeElement);
      if (isFocused) {
        const currentSel = saveSelection(el) || lastSavedSelRef.current;
        el.innerHTML = cleanCaption;
        if (currentSel) {
          restoreSelection(el, currentSel);
        }
        return;
      }
    }

    el.innerHTML = cleanCaption;
  }, [cleanCaption, isEditing, flushChanges]);

  const autosaveTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (autosaveTimerRef.current !== null) clearTimeout(autosaveTimerRef.current);
      flushChanges();
    };
  }, [flushChanges]);

  useEffect(() => {
    if (!isEditing) return;
    const handleSelectionChange = () => {
      const el = editorRef.current;
      if (!el) return;
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && (el.contains(sel.anchorNode) || el === sel.anchorNode)) {
        lastSavedSelRef.current = saveSelection(el);
      }
    };
    document.addEventListener('selectionchange', handleSelectionChange);
    return () => {
      document.removeEventListener('selectionchange', handleSelectionChange);
    };
  }, [isEditing]);

  return (
    <div
      ref={editorRef}
      className="note-rich-editor image-caption-editor"
      contentEditable={isEditing}
      suppressContentEditableWarning={true}
      data-placeholder="Add a caption..."
      style={{ color: '#e4ebf7', minHeight: '20px', outline: 'none', fontSize: '13.5px' }}
      onInput={(e) => {
        lastCaptionRef.current = e.currentTarget.innerHTML;
        if (autosaveTimerRef.current !== null) clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = window.setTimeout(() => {
          autosaveTimerRef.current = null;
          flushChanges();
        }, AUTOSAVE_DELAY_MS);
      }}
      onBlur={() => {
        if (autosaveTimerRef.current !== null) {
          clearTimeout(autosaveTimerRef.current);
          autosaveTimerRef.current = null;
        }
        flushChanges();
      }}
    />
  );
};

/**
 * A part of the canvas that can redraw by itself. Lines and the selection box follow the
 * pointer on every frame; redrawing the whole board for that made dragging stutter.
 */
const LiveLayer: React.FC<{ listeners: Set<() => void>; children: () => React.ReactNode }> = ({ listeners, children }) => {
  const [, setTick] = useState(0);
  useLayoutEffect(() => {
    const redraw = () => setTick((t) => t + 1);
    listeners.add(redraw);
    return () => {
      listeners.delete(redraw);
    };
  }, [listeners]);
  return <>{children()}</>;
};

/** One card. Skipped while nothing it shows has changed, so a click redraws two cards, not all. */
const CardSlot = React.memo<{ el: Element; view: string; dep: unknown; live: boolean; render: () => React.ReactNode }>(
  ({ render }) => <>{render()}</>,
  (a, b) => !a.live && !b.live && a.el === b.el && a.view === b.view && a.dep === b.dep
);

interface ImageCardProps {
  el: Element;
  /** Width on screen in device pixels, which decides how detailed the shown copy is. */
  displayWidth: number;
  inColumn: boolean;
  isSelected: boolean;
  isEditing: boolean;
  onSetEditingElement: (id: string | null) => void;
  onSelectElement: (id: string | null) => void;
  onUploadImageForElement?: (id: string, dataUrl: string) => void;
  onUpdateElementPositions: (updates: ElementPositionUpdate[]) => void;
  onContentChange: (id: string, content: Record<string, any>) => void;
  dragRef: React.MutableRefObject<any>;
}

const ImageCard: React.FC<ImageCardProps> = ({
  el,
  displayWidth,
  inColumn,
  isSelected,
  isEditing,
  onSetEditingElement,
  onSelectElement,
  onUploadImageForElement,
  onUpdateElementPositions,
  onContentChange,
  dragRef,
}) => {
  const { url: imgUrl, width: fullWidth, height: fullHeight, loading: isSyncing, error: isError, preparing } = useImagePreview(el.content?.file_id, el.content?.url, displayWidth);
  const hasImage = preparing || Boolean(imgUrl && imgUrl.trim().length > 0 && !imgUrl.includes('unsplash.com/photo-1618005182384-a83a8bd57fbe'));
  const hasFileId = Boolean(el.content?.file_id);

  return (
    <div
      className="column-image-card"
      style={{ background: Boolean(el.content?.show_caption) ? 'rgb(51, 51, 51)' : 'transparent', borderRadius: 0, overflow: 'hidden', position: 'relative' }}
      onDoubleClick={(e) => { e.stopPropagation(); onSetEditingElement(el.id); }}
    >
      {!hasImage && (isSyncing || (hasFileId && !isError)) ? (
        <div
          className="image-card-syncing-placeholder"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: '160px',
            background: 'rgba(255, 255, 255, 0.02)',
            border: '1px dashed rgba(255, 255, 255, 0.15)',
            borderRadius: 0,
            padding: '24px 16px',
            color: '#94a3b8',
            gap: '8px',
            userSelect: 'none',
          }}
        >
          <RefreshCw size={22} className="spin" style={{ color: '#38bdf8' }} />
          <span style={{ fontSize: '13px', fontWeight: 600, color: '#e2e8f0' }}>Syncing image attachment...</span>
          <span style={{ fontSize: '11px', color: '#64748b' }}>Transferring via end-to-end encrypted sync</span>
        </div>
      ) : !hasImage && hasFileId && isError ? (
        <MissingPicture fileId={el.content.file_id} />
      ) : !hasImage ? (
        <div
          className="image-card-empty-placeholder"
          onPointerDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            const input = document.getElementById(`image-file-input-${el.id}`) as HTMLInputElement | null;
            input?.click();
          }}
        >
          <input
            id={`image-file-input-${el.id}`}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                const reader = new FileReader();
                reader.onload = () => {
                  if (typeof reader.result === 'string') {
                    onUploadImageForElement?.(el.id, reader.result);
                  }
                };
                reader.readAsDataURL(file);
              }
            }}
          />
          <div className="image-placeholder-icon-box">
            <ImageIcon size={32} strokeWidth={1.5} color="#8a90a0" />
          </div>
          <span className="image-placeholder-title">Upload an image</span>
          <span className="image-placeholder-sub">Tap or click to browse</span>
        </div>
      ) : (
        <div className="image-photo-wrap" style={(!inColumn && Boolean(el.content?.show_caption) && ((dragRef.current?.isResize && dragRef.current?.elementId === el.id && dragRef.current?.liveHeight) ? dragRef.current.liveHeight : el.height)) ? { height: `${(dragRef.current?.isResize && dragRef.current?.elementId === el.id && dragRef.current?.liveHeight) ? dragRef.current.liveHeight : el.height}px`, borderRadius: 0, position: 'relative' } : { borderRadius: 0, position: 'relative' }}>
          {preparing ? (
            // Holds the picture's place for the moment it takes to make the copy.
            <div style={{ width: '100%', aspectRatio: `${el.width || 340} / ${el.height || 220}` }} />
          ) : <img
            src={imgUrl}
            alt="Art"
            draggable={false}
            style={{ borderRadius: 0 }}
            onLoad={(e) => {
              const img = e.currentTarget;
              if (!inColumn && img.naturalWidth && img.naturalHeight) {
                // The shown copy's size is rounded, so go by the original's when it's known.
                const naturalAspect = fullWidth && fullHeight ? fullWidth / fullHeight : img.naturalWidth / img.naturalHeight;
                const currentWidth = el.width || 340;
                const currentHeight = el.height || 220;
                const currentAspect = currentWidth / currentHeight;
                if (Math.abs(naturalAspect - currentAspect) > 0.02) {
                  const optimalHeight = Math.max(40, Math.round(currentWidth / naturalAspect));
                  if (optimalHeight !== currentHeight) {
                    onUpdateElementPositions([{ id: el.id, x: el.x, y: el.y, width: currentWidth, height: optimalHeight, z_index: el.z_index || 10 }]);
                  }
                }
              }
            }}
          />}
          {isSelected && (
            <button
              type="button"
              className="image-card-replace-overlay-btn"
              onClick={(e) => {
                e.stopPropagation();
                const input = document.getElementById(`image-file-input-${el.id}`) as HTMLInputElement | null;
                input?.click();
              }}
              onPointerDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              title="Replace image"
            >
              <input
                id={`image-file-input-${el.id}`}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    const reader = new FileReader();
                    reader.onload = () => {
                      if (typeof reader.result === 'string') {
                        onUploadImageForElement?.(el.id, reader.result);
                      }
                    };
                    reader.readAsDataURL(file);
                  }
                }}
              />
              <span>Replace</span>
            </button>
          )}
        </div>
      )}
      {Boolean(el.content?.show_caption) && (
        <div 
          style={{ background: 'rgb(51, 51, 51)', padding: '8px 12px', width: '100%', minHeight: '56px', display: 'flex', flexDirection: 'column', justifyContent: 'center', cursor: isEditing ? 'text' : 'pointer', userSelect: isEditing ? 'text' : 'none', WebkitUserSelect: isEditing ? 'text' : 'none' }} 
          onPointerDown={(e) => {
            if (isEditing) e.stopPropagation();
          }}
          onMouseDown={(e) => {
            if (isEditing) e.stopPropagation();
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            onSetEditingElement(el.id);
          }}
          onClick={(e) => {
            if (isSelected && !isEditing) {
              e.stopPropagation();
              onSetEditingElement(el.id);
            }
          }}
        >
          <ImageCaptionEditorComponent
            id={el.id}
            isEditing={isEditing}
            caption={el.content.caption || ''}
            onContentChange={onContentChange}
            elContent={el.content}
          />
        </div>
      )}
    </div>
  );
};

const RichLinkPreview: React.FC<{
  el: Element;
  onSetEditingElement?: (id: string | null) => void;
  onContentChange: (id: string, newContent: Record<string, any>) => void;
  isRenaming?: boolean;
  onFinishRenaming?: () => void;
}> = ({ el, onSetEditingElement, onContentChange, isRenaming = false, onFinishRenaming = () => {} }) => {
  const [imgError, setImgError] = useState(false);
  const [bannerAspect, setBannerAspect] = useState<number | null>(() => {
    return el.content?.preview_aspect || null;
  });
  const url = el.content?.url || '';
  const fallbackData = useMemo(() => getRichLinkData(url), [url]);
  const previewData = el.content?.preview || fallbackData;
  const displayTitle = el.content?.custom_title || previewData?.title || 'Web Link';

  useEffect(() => {
    if (!url || el.content?.preview || fallbackData?.type === 'youtube') return;

    const fullUrl = url.startsWith('http') ? url : `https://${url}`;
    fetch(`https://api.microlink.io/?url=${encodeURIComponent(fullUrl)}`)
      .then((res) => res.json())
      .then((data) => {
        if (data && data.status === 'success' && data.data) {
          const resolved = {
            type: fallbackData?.type || 'web',
            title: data.data.title || fallbackData?.title || 'Official Web Page',
            domainUrl: fallbackData?.domainUrl || url,
            imageUrl: data.data.image?.url || data.data.logo?.url || fallbackData?.imageUrl,
            iconColor: fallbackData?.iconColor || '#4c9aff',
            description: data.data.description || fallbackData?.description || '',
          };
          onContentChange(el.id, { ...el.content, preview: resolved });
        }
      })
      .catch(() => {
        // Fallback heuristics retained on offline or network error
      });
  }, [url, el.id, el.content, fallbackData, onContentChange]);

  if (!previewData) return null;

  return (
    <div
      className="rich-link-card"
      onDoubleClick={(e) => {
        e.stopPropagation();
        onSetEditingElement?.(el.id);
      }}
      title="Double-click to edit link URL"
    >
      <div 
        className="rich-link-banner-wrap"
        style={{ 
          cursor: 'pointer',
          aspectRatio: bannerAspect ? `${bannerAspect}` : undefined,
          minHeight: 'unset',
          maxHeight: 'none',
        }}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          openExternalUrl(url);
        }}
        title={`Click to open ${url}`}
      >
        {!imgError && previewData.imageUrl ? (
          <img
            src={previewData.imageUrl}
            alt={previewData.title}
            onError={() => setImgError(true)}
            onLoad={(e) => {
              const img = e.currentTarget;
              if (img.naturalWidth && img.naturalHeight) {
                const asp = img.naturalWidth / img.naturalHeight;
                setBannerAspect(asp);
              }
            }}
          />
        ) : (
          <div style={{ width: '100%', aspectRatio: '16 / 9', background: 'linear-gradient(135deg, #2b2c30 0%, #1e1f22 100%)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#73747d', fontSize: '13px' }}>
            <Globe size={32} opacity={0.4} />
          </div>
        )}
        {previewData.type === 'youtube' && (
          <div className="youtube-play-overlay">
            <div style={{ width: 0, height: 0, borderLeft: '14px solid #ffffff', borderTop: '8px solid transparent', borderBottom: '8px solid transparent', marginLeft: '3px' }} />
          </div>
        )}
      </div>
      <div className="rich-link-body">
        <div className="rich-link-domain-row">
          {previewData.type === 'youtube' ? (
            <div style={{ width: 16, height: 12, background: '#ff0000', borderRadius: 3, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontSize: 8, fontWeight: 800 }}>▶</div>
          ) : previewData.type === 'steam' ? (
            <div style={{ width: 16, height: 16, background: '#1b2838', borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#66c0f4', fontSize: 11, fontWeight: 800 }}>🎮</div>
          ) : (
            <Globe size={14} color="#a5a5ad" />
          )}
          <span className="rich-link-domain-text">{previewData.domainUrl}</span>
        </div>
        {isRenaming ? (
          <div style={{ padding: '4px 0' }} onMouseDown={(e) => e.stopPropagation()}>
            <input
              type="text"
              className="link-rename-input"
              autoFocus
              value={el.content?.custom_title !== undefined ? el.content.custom_title : displayTitle}
              onChange={(e) => onContentChange(el.id, { ...el.content, custom_title: e.target.value })}
              onBlur={onFinishRenaming}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === 'Escape') {
                  e.currentTarget.blur();
                }
              }}
              placeholder="Enter link title..."
            />
          </div>
        ) : (
          <div 
            className="rich-link-title-orange"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              openExternalUrl(url);
            }}
            title={`Click to open ${url}`}
          >
            {displayTitle}
          </div>
        )}
        {previewData.description && <div className="rich-link-snippet">{previewData.description}</div>}
      </div>
      {el.content?.show_caption && (
        <div className="link-caption-wrapper" onMouseDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
          <input
            type="text"
            className="link-caption-input"
            value={el.content.caption || ''}
            onChange={(e) => onContentChange(el.id, { ...el.content, caption: e.target.value })}
            placeholder="Add a caption..."
          />
        </div>
      )}
    </div>
  );
};

const getColLetter = (index: number): string => {
  let label = '';
  let i = index;
  while (i >= 0) {
    label = String.fromCharCode((i % 26) + 65) + label;
    i = Math.floor(i / 26) - 1;
  }
  return label;
};

const getCellRange = (startIdx: number, endIdx: number, cols: number): number[] => {
  const startRow = Math.floor((startIdx - 1) / cols);
  const startCol = (startIdx - 1) % cols;
  const endRow = Math.floor((endIdx - 1) / cols);
  const endCol = (endIdx - 1) % cols;
  
  const minRow = Math.min(startRow, endRow);
  const maxRow = Math.max(startRow, endRow);
  const minCol = Math.min(startCol, endCol);
  const maxCol = Math.max(startCol, endCol);
  
  const res: number[] = [];
  for (let r = minRow; r <= maxRow; r++) {
    for (let c = minCol; c <= maxCol; c++) {
      res.push(r * cols + c + 1);
    }
  }
  return res;
};

export const TOOL_LABELS: Record<string, string> = {
  note: 'Note',
  link: 'Link',
  task_list: 'To-do List',
  line: 'Line',
  nested_board: 'Board',
  column: 'Column',
  comment: 'Comment',
  table: 'Table',
  image: 'Image',
  heading: 'Heading',
  draw: 'Drawing',
  sketch: 'Sketch',
  color: 'Color',
  document: 'Document',
  audio: 'Audio',
  map: 'Map',
  video: 'Video',
  variable: 'Variable',
  curve: 'Curve',
  collection: 'Collection',
  record: 'Record',
  entry: 'Wiki entry',
};

/** The Draw overlay is open: on a new drawing, or on the one it edits. */
export interface DrawingSession {
  element: Element | null;
}

export interface CanvasProps {
  elements: Element[];
  selectedElementId: string | null;
  selectedIds?: string[];
  selectedTableCells?: { tableId: string; cellIndices: number[] } | null;
  onSelectTableCells?: (val: { tableId: string; cellIndices: number[] } | null) => void;
  editingElementId?: string | null;
  renamingLinkId?: string | null;
  onSetRenamingLink?: (id: string | null) => void;
  onSelectElement: (id: string | null) => void;
  onMultiSelect?: (ids: string[]) => void;
  onSetEditingElement?: (id: string | null) => void;
  onUpdateElementPositions: (updates: ElementPositionUpdate[]) => void;
  onContentChange: (id: string, newContent: Record<string, any>) => void;
  onStyleChange?: (id: string, newStyle: Record<string, any>) => void;
  /** How many versions the texts of a card have, by card. Cards that aren't listed have one. */
  versionCounts: Record<string, number>;
  onOpenVersions: (id: string) => void;
  /** Names of the other people who are on a card right now, by card. */
  pins: Record<string, string[]>;
  onContextMenu: (e: React.MouseEvent, element: Element | null, canvasPos?: { x: number; y: number }, tableSubTarget?: TableSubTarget) => void;
  onOpenBoard: (boardId: string, keepSelection?: boolean) => void;
  onMoveElementToBoard?: (elementId: string, targetBoardId: string, x?: number, y?: number, isFromBreadcrumb?: boolean, isEnterHover?: boolean) => void;
  onMoveToUnsorted?: (elementId: string) => void;
  onOpenUnsortedDrawer?: () => void;
  isUnsortedDrawerOpen?: boolean;
  unsortedElements?: Element[];
  onCloseUnsortedDrawer?: () => void;
  onMoveFromUnsortedToCanvas?: (el: Element, clientX: number, clientY: number) => void;
  onUnsortedReorder?: (sourceId: string, targetId: string) => void;
  onHoverBoard?: (boardId: string | null) => void;
  isPresentationMode?: boolean;
  activeTool?: ToolType;
  onSelectTool?: (tool: ToolType) => void;
  onDropTool: (tool: ToolType, x: number, y: number, targetColumnId?: string, isUnsorted?: boolean, targetBoardId?: string) => void;
  onCreateTaskListFromItem?: (x: number, y: number, item: any, targetColumnId?: string) => void;
  onCreateQuickLine?: (sourceElementId: string) => Promise<string | undefined>;
  onDeleteElement?: (id: string | string[]) => void;
  onDuplicateElement?: (id?: string) => void;
  onCopyElement?: () => void;
  onToggleLockElement?: (id?: string) => void;
  onRecolorElement?: (tint: CardColorTint) => void;
  onSetHoveringTrash?: (isHovering: boolean) => void;
  isHoveringTrash?: boolean;
  onDragChange?: (isDragging: boolean) => void;
  /** Board that `elements` belong to; null until the first board has loaded. */
  boardId: string | null;
  /** Board the user has navigated to; differs from `boardId` while that one loads. */
  activeBoardId: string;
  scale: number;
  onSetScale: (scale: number) => void;
  viewApiRef?: React.MutableRefObject<CanvasViewApi | null>;
  onCanvasClick?: () => void;
  onTwoFingerTap?: (canvasX: number, canvasY: number, clientX?: number, clientY?: number, targetEl?: Element | null) => void;
  onUploadImageForElement?: (elementId: string, dataUrl: string) => void;
  onMinScaleChange?: (minScale: number) => void;
  drawing?: DrawingSession | null;
  onSaveDrawing?: (base: Stroke[], strokes: Stroke[]) => void;
  onCloseDrawing?: () => void;
}

function getBoardBadgeStyle(title: string = '', customIcon?: string, isLocked: boolean = false) {
  const theme = getBoardThemeForTitle(title);
  const activeIcon = (isLocked && customIcon) ? customIcon : (customIcon || theme.icon);
  return {
    iconName: activeIcon,
    badgeBg: theme.color,
    cards: '0 cards'
  };
}

const InlineCommentBubble: React.FC<{
  targetEl: Element;
  activeInlineComment: { elementId: string; commentId: string; rect: { top: number; left: number } };
  onClose: () => void;
  onContentChange: (id: string, newContent: Record<string, any>) => void;
}> = ({ targetEl, activeInlineComment, onClose, onContentChange }) => {
  const [draft, setDraft] = useState('');
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [isReplying, setIsReplying] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const messages: Array<CommentAuthor & { id: string; text: string; time?: string; edited?: boolean }> =
    (targetEl.content?.inline_comments && targetEl.content.inline_comments[activeInlineComment.commentId]) || [];
  const me = useCommentAuthor(messages.length, draft !== '');

  const showInputBox = messages.length === 0 || isReplying;

  const handleSend = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (!draft.trim()) return;
    const newMsg = {
      id: `msg-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      ...me,
      text: draft.trim(),
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };
    const updatedComments = {
      ...(targetEl.content?.inline_comments || {}),
      [activeInlineComment.commentId]: [...messages, newMsg]
    };
    onContentChange(targetEl.id, { ...targetEl.content, inline_comments: updatedComments });
    setDraft('');
    setIsReplying(false);
  };

  const handleSaveEdit = (msgId: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (!editText.trim()) return;
    const nextMessages = messages.map((msg) =>
      msg.id === msgId ? { ...msg, text: editText.trim(), edited: true } : msg
    );
    const updatedComments = {
      ...(targetEl.content?.inline_comments || {}),
      [activeInlineComment.commentId]: nextMessages
    };
    onContentChange(targetEl.id, { ...targetEl.content, inline_comments: updatedComments });
    setEditingMsgId(null);
    setEditText('');
  };

  return (
    <div
      className="milanote-inline-comment-bubble"
      style={{
        position: 'fixed',
        top: `${Math.min(window.innerHeight - 320, activeInlineComment.rect.top)}px`,
        left: `${Math.max(10, Math.min(window.innerWidth - 340, activeInlineComment.rect.left))}px`,
        zIndex: 1000000,
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="comment-bubble-caret" />
      {messages.length > 0 && (
        <div className="comment-messages-list" style={{ maxHeight: '220px', overflowY: 'auto' }}>
          {messages.map((msg) => (
            <div key={msg.id} className="comment-message-item">
              <CommentAvatar author={msg} small />
              <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', flexGrow: 1 }}>
                {editingMsgId === msg.id ? (
                  <div className="comment-edit-row">
                    <input
                      type="text"
                      className="comment-edit-field"
                      value={editText}
                      onMouseDown={(e) => e.stopPropagation()}
                      onChange={(e) => setEditText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          handleSaveEdit(msg.id);
                        } else if (e.key === 'Escape') {
                          setEditingMsgId(null);
                        }
                      }}
                      autoFocus
                    />
                    <button
                      className="comment-action-btn-primary"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => handleSaveEdit(msg.id, e)}
                      type="button"
                    >
                      Save
                    </button>
                    <button
                      className="comment-action-btn"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingMsgId(null);
                      }}
                      type="button"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <>
                    {msg.author_name && <span className="comment-author-name">{msg.author_name}</span>}
                    <div className="comment-message-bubble">
                      {msg.text}
                    </div>
                    <div className="comment-actions-bar">
                      <span
                        className="comment-action-link"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingMsgId(msg.id);
                          setEditText(msg.text || '');
                        }}
                        title="Edit comment"
                      >
                        Edit
                      </span>
                      <span className="comment-action-divider">•</span>
                      <span
                        className="comment-action-link"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setIsReplying(true);
                          setTimeout(() => {
                            if (inputRef.current) inputRef.current.focus();
                          }, 50);
                        }}
                        title="Reply to comment thread"
                      >
                        Reply
                      </span>
                    </div>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {showInputBox && (
        <div className="comment-input-row">
          <CommentAvatar author={me} />
          <div className="comment-input-box-container">
            <input
              ref={inputRef}
              type="text"
              className="comment-input-field"
              placeholder="Write a comment..."
              value={draft}
              onMouseDown={(e) => e.stopPropagation()}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                } else if (e.key === 'Escape') {
                  if (messages.length > 0) setIsReplying(false);
                  else onClose();
                }
              }}
              autoFocus
            />
            <button
              className="comment-send-btn"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={handleSend}
              type="button"
            >
              Send
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export const Canvas: React.FC<CanvasProps> = ({
  elements,
  selectedElementId,
  selectedIds = [],
  selectedTableCells = null,
  onSelectTableCells = () => {},
  versionCounts,
  onOpenVersions,
  pins,
  editingElementId = null,
  renamingLinkId = null,
  onSetRenamingLink = () => {},
  onSelectElement,
  onMultiSelect,
  onSetEditingElement = () => {},
  onUpdateElementPositions,
  onContentChange,
  onStyleChange = () => {},
  onContextMenu,
  onOpenBoard,
  onMoveElementToBoard,
  onMoveToUnsorted,
  onOpenUnsortedDrawer,
  isUnsortedDrawerOpen = false,
  unsortedElements = [],
  onCloseUnsortedDrawer = () => {},
  onMoveFromUnsortedToCanvas = () => {},
  onUnsortedReorder = () => {},
  onHoverBoard,
  isPresentationMode = false,
  activeTool = 'select',
  onSelectTool,
  onDropTool,
  onCreateTaskListFromItem = () => {},
  onCreateQuickLine,
  onDeleteElement = () => {},
  onDuplicateElement,
  onCopyElement,
  onToggleLockElement,
  onRecolorElement,
  onSetHoveringTrash = () => {},
  isHoveringTrash = false,
  onDragChange,
  boardId,
  activeBoardId,
  scale,
  onSetScale,
  viewApiRef,
  onCanvasClick,
  onTwoFingerTap,
  onUploadImageForElement,
  onMinScaleChange,
  drawing = null,
  onSaveDrawing = () => {},
  onCloseDrawing = () => {},
}) => {
  const { registry: simRegistry } = useSim();
  const containerRef = useRef<HTMLDivElement>(null);
  const minScaleRef = useRef(0.40);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const isPanningRef = useRef(false);
  const [isTouchMultiSelectMode, setIsTouchMultiSelectMode] = useState(false);
  const [showTouchColorPalette, setShowTouchColorPalette] = useState(false);
  const panStartRef = useRef({ x: 0, y: 0, startPanX: 0, startPanY: 0 });
  const touchHoldTimerRef = useRef<any>(null);
  const touchHoldStartPosRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const isTouchSelectingRef = useRef(false);
  const lastTouchTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const scrollbarDragRef = useRef<{
    axis: 'h' | 'v';
    startMouse: number;
    startPan: number;
    availableTrack: number;
    maxPanTravel: number;
  } | null>(null);
  const scrollbarRafRef = useRef<number | null>(null);
  const pendingScrollbarPanRef = useRef<{ x?: number; y?: number } | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const [dragOverColumnId, setDragOverColumnId] = useState<string | null>(null);
  const [dragOverTaskListId, setDragOverTaskListId] = useState<string | null>(null);
  const [isHoveringUnsorted, setIsHoveringUnsorted] = useState(false);
  const hoverUnsortedRef = useRef<number | null>(null);
  const [dropInsertIndex, setDropInsertIndexState] = useState<number | null>(null);
  const dropInsertIndexRef = useRef<number | null>(null);
  const setDropInsertIndex = useCallback((idx: number | null) => {
    dropInsertIndexRef.current = idx;
    setDropInsertIndexState(idx);
  }, []);

  const [selectionBox, setSelectionBox] = useState<{ startX: number; startY: number; currentX: number; currentY: number } | null>(null);
  const selectionRef = useRef<{ startX: number; startY: number; currentX: number; currentY: number } | null>(null);
  const selectionInitialIdsRef = useRef<string[]>([]);
  const [isSpacePressed, setIsSpacePressed] = useState(false);
  const isSpacePressedRef = useRef(false);
  const lastElementPointerDownTimeRef = useRef<{ id: string; time: number }>({ id: '', time: 0 });
  const lastCanvasDownTimeRef = useRef<number>(0);
  const lastDispatchedSelectedRef = useRef<string[]>([]);
  const mouseUpRef = useRef<(e: MouseEvent | PointerEvent) => void>(() => {});

  const dragRef = useRef<{
    elementId: string;
    startX: number;
    startY: number;
    offsetX: number;
    offsetY: number;
    isResize?: boolean;
    resizeDirection?: 'se' | 'e' | 's';
    liveWidth?: number;
    liveHeight?: number;
    isFromColumn?: boolean;
    origColumnId?: string | null;
    hasExceededThreshold?: boolean;
    targetDx: number;
    targetDy: number;
    currentDx: number;
    currentDy: number;
    currentTilt?: number;
    lastRafX?: number;
    lastMoveTime?: number;
    lastClientX?: number;
    smoothVx?: number;
    clientX: number;
    clientY: number;
    dragGroup: Array<{
      id: string;
      origX: number;
      origY: number;
      currentX?: number;
      currentY?: number;
      origWidth: number;
      origHeight: number;
      zIndex: number;
      isColumn?: boolean;
      isFromColumn?: boolean;
      elementType?: string;
      isVideoLink?: boolean;
      imageAspect?: number;
      linkBannerAspect?: number;
      linkBodyHeight?: number;
      origCols?: number;
      origRows?: number;
    }>;
  } | null>(null);

  const [activeDragId, setActiveDragId] = useState<string | null>(null);

  // Pointer & Touch gesture tracking for mobile/touch screens (pinch-to-zoom, touch-pan, two-finger tap)
  const pointersRef = useRef<Map<number, { clientX: number; clientY: number; pointerType: string }>>(new Map());
  const pinchStateRef = useRef<{
    initialDist: number;
    initialScale: number;
    focalCanvasX: number;
    focalCanvasY: number;
  } | null>(null);
  const twoFingerTapRef = useRef<{
    startTime: number;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const lastPinchEndTimeRef = useRef(0);
  // While a zoom/pan gesture is in flight, the DOM transform is driven directly from
  // these refs (see applyLiveView) and React state is only committed once the gesture
  // settles. This avoids re-rendering App + every card on each animation frame.
  const liveViewRef = useRef(false);
  const stopViewAnimationsRef = useRef<() => void>(() => {});
  const liveCommitTimerRef = useRef<number | null>(null);
  const planeRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const zoomOsdRef = useRef<HTMLDivElement>(null);
  const zoomOsdValRef = useRef<HTMLSpanElement>(null);
  const hThumbRef = useRef<HTMLDivElement>(null);
  const vThumbRef = useRef<HTMLDivElement>(null);
  const getPanLimitsRef = useRef<((w: number, h: number, s: number) => { panLimits: { minPanX: number; maxPanX: number; minPanY: number; maxPanY: number } }) | null>(null);
  const scaleRef = useRef(scale);
  const panRef = useRef(pan);
  if (!liveViewRef.current) {
    scaleRef.current = scale;
    panRef.current = pan;
  }

  const targetScaleRef = useRef<number | null>(null);
  const zoomAnchorRef = useRef<{ x: number; y: number } | null>(null);
  const zoomRafRef = useRef<number | null>(null);
  const isZoomingRef = useRef(false);
  const zoomOriginRef = useRef<{ scale: number; pan: { x: number; y: number } } | null>(null);
  /** View a button-driven glide is heading to (null when none is running). */
  const glideTargetRef = useRef<{ pan: Point; scale: number } | null>(null);

  const zoomOsdTimerRef = useRef<number | null>(null);
  const lastDoubleClickTimeRef = useRef<number>(0);
  const lastTouchTimeRef = useRef<number>(0);
  const elementSelectedAtPointerDownRef = useRef<boolean>(false);
  const lastElementTapRef = useRef<{ id: string; time: number; x: number; y: number } | null>(null);

  // Updated imperatively so showing the zoom level never re-renders the canvas.
  const triggerZoomOsd = useCallback((newScale: number) => {
    if (zoomOsdValRef.current) {
      zoomOsdValRef.current.textContent = `${Math.round(newScale * 100)}%`;
    }
    zoomOsdRef.current?.classList.add('visible');
    if (zoomOsdTimerRef.current !== null) {
      clearTimeout(zoomOsdTimerRef.current);
    }
    zoomOsdTimerRef.current = window.setTimeout(() => {
      zoomOsdRef.current?.classList.remove('visible');
      zoomOsdTimerRef.current = null;
    }, 1000);
  }, []);

  /** Told about every pan and zoom step, so the Draw overlay moves with the canvas. */
  const viewListenersRef = useRef(new Set<() => void>());
  const writeViewToDom = useCallback((nextPan: { x: number; y: number }, nextScale: number) => {
    viewListenersRef.current.forEach((notify) => notify());
    if (planeRef.current) {
      planeRef.current.style.transform = `translate(${nextPan.x}px, ${nextPan.y}px) scale(${nextScale})`;
    }
    if (gridRef.current) {
      const g = getGridStyle(nextPan.x, nextPan.y, nextScale, minScaleRef.current);
      gridRef.current.style.backgroundPosition = g.backgroundPosition;
      gridRef.current.style.backgroundSize = g.backgroundSize;
      gridRef.current.style.backgroundImage = g.backgroundImage;
    }
    if (containerRef.current) {
      containerRef.current.setAttribute('data-pan-x', String(nextPan.x));
      containerRef.current.setAttribute('data-pan-y', String(nextPan.y));
      // Keep scrollbar thumbs tracking the live view (same maths as scrollbarMetrics).
      if ((hThumbRef.current || vThumbRef.current) && getPanLimitsRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const { panLimits } = getPanLimitsRef.current(rect.width, rect.height, nextScale);
        const travelX = panLimits.maxPanX - panLimits.minPanX;
        const travelY = panLimits.maxPanY - panLimits.minPanY;
        if (hThumbRef.current && travelX > 0) {
          const ratio = Math.max(0.08, Math.min(0.85, rect.width / (rect.width + travelX)));
          const progress = Math.max(0, Math.min(1, (panLimits.maxPanX - nextPan.x) / travelX));
          hThumbRef.current.style.width = `${ratio * 100}%`;
          hThumbRef.current.style.left = `${progress * (100 - ratio * 100)}%`;
        }
        if (vThumbRef.current && travelY > 0) {
          const ratio = Math.max(0.08, Math.min(0.85, rect.height / (rect.height + travelY)));
          const progress = Math.max(0, Math.min(1, (panLimits.maxPanY - nextPan.y) / travelY));
          vThumbRef.current.style.height = `${ratio * 100}%`;
          vThumbRef.current.style.top = `${progress * (100 - ratio * 100)}%`;
        }
      }
    }
  }, []);

  // Card rectangles and their bounds. Refreshed when elements change and when a gesture
  // starts, never during one, so the zoom limits can't shift under the user's fingers.
  const elementsRef = useRef(elements);
  elementsRef.current = elements;
  const cardRectsRef = useRef<Rect[]>([]);
  const contentBoundsRef = useRef<Rect | null>(null);
  const [boundsVersion, setBoundsVersion] = useState(0);
  const refreshBounds = useCallback(() => {
    cardRectsRef.current = measureCards(elementsRef.current);
    contentBoundsRef.current = boundsOf(cardRectsRef.current);
  }, []);
  useLayoutEffect(() => {
    refreshBounds();
    setBoundsVersion((v) => v + 1);
  }, [elements, refreshBounds]);

  /** Writes pan/scale straight to the DOM without a React render. */
  const applyLiveView = useCallback((nextPan: { x: number; y: number }, nextScale: number) => {
    if (!liveViewRef.current) refreshBounds();
    liveViewRef.current = true;
    panRef.current = nextPan;
    scaleRef.current = nextScale;
    writeViewToDom(nextPan, nextScale);
  }, [writeViewToDom, refreshBounds]);

  /** Pushes the live DOM view back into React state (one render per gesture). */
  const commitLiveView = useCallback(() => {
    if (liveCommitTimerRef.current !== null) {
      clearTimeout(liveCommitTimerRef.current);
      liveCommitTimerRef.current = null;
    }
    if (!liveViewRef.current) return;
    // Not rounded: on a card 3000px out, rounding the scale moves it by a visible pixel or two.
    const finalScale = scaleRef.current;
    const finalPan = { x: Math.round(panRef.current.x), y: Math.round(panRef.current.y) };
    liveViewRef.current = false;
    scaleRef.current = finalScale;
    panRef.current = finalPan;
    writeViewToDom(finalPan, finalScale);
    onSetScale(finalScale);
    setPan(finalPan);
  }, [onSetScale, writeViewToDom]);

  /** Commits once the view has been idle for a moment (for gestures without a clear end). */
  const scheduleLiveCommit = useCallback((delay = 140) => {
    if (liveCommitTimerRef.current !== null) {
      clearTimeout(liveCommitTimerRef.current);
    }
    liveCommitTimerRef.current = window.setTimeout(() => {
      liveCommitTimerRef.current = null;
      commitLiveView();
    }, delay);
  }, [commitLiveView]);

  const lineHandleDragRef = useRef<{
    lineId: string;
    handle: 'start' | 'end' | 'middle' | 'move';
    origStartX?: number;
    origStartY?: number;
    origEndX?: number;
    origEndY?: number;
    startMouseX?: number;
    startMouseY?: number;
    hasExceededThreshold?: boolean;
    origContent?: Record<string, any>;
    connectedItems?: Array<{ id: string; origX: number; origY: number; width: number; height: number; zIndex: number }>;
  } | null>(null);
  const [activeLineHandleDrag, setActiveLineHandleDrag] = useState<string | null>(null);
  const [activeInlineComment, setActiveInlineComment] = useState<{ elementId: string; commentId: string; rect: { top: number; left: number } } | null>(null);
  const [hoveredBoardId, setHoveredBoardId] = useState<string | null>(null);
  const hoveredBoardIdRef = useRef<string | null>(null);
  useEffect(() => { onHoverBoard?.(hoveredBoardId); }, [hoveredBoardId, onHoverBoard]);
  const hoverEnterBoardRef = useRef<{ boardId: string; timer: any } | null>(null);
  const [lineDragPreview, setLineDragPreviewState] = useState<{ lineId: string; content: Record<string, any> } | null>(null);
  const lineDragPreviewRef = useRef<{ lineId: string; content: Record<string, any> } | null>(null);
  const setLineDragPreview = useCallback((val: { lineId: string; content: Record<string, any> } | null) => {
    lineDragPreviewRef.current = val;
    setLineDragPreviewState(val);
  }, []);

  const [dragTick, setDragTick] = useState(0);
  const lineLayersRef = useRef(new Set<() => void>());
  const selectionLayerRef = useRef(new Set<() => void>());
  /** Redraws only the lines, in the same frame as the card they are attached to. */
  const redrawLines = useCallback(() => {
    flushSync(() => lineLayersRef.current.forEach((redraw) => redraw()));
  }, []);
  const [hoveredLineTarget, setHoveredLineTarget] = useState<{ elementId: string; box: { x: number; y: number; width: number; height: number }; isBoard?: boolean } | null>(null);
  const hoveredElementIdRef = useRef<string | null>(null);
  const lineSnapModeRef = useRef<'center' | 'advanced'>('center');
  const [lineSnapMode, setLineSnapMode] = useState<'center' | 'advanced'>('center');
  const hoverTimerRef = useRef<number | null>(null);
  const lastHoverPosRef = useRef<{ x: number; y: number } | null>(null);
  const lastHoverBoxRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  const [editingLineLabelId, setEditingLineLabelId] = useState<string | null>(null);
  const [selectedTableCell, setSelectedTableCell] = useState<{ tableId: string; cellIndex: number } | null>(null);
  const [editingTableCell, setEditingTableCell] = useState<{ tableId: string; cellIndex: number } | null>(null);
  const [tableCellDragStart, setTableCellDragStart] = useState<{ tableId: string; startIndex: number } | null>(null);
  const [headerResize, setHeaderResize] = useState<{
    type: 'col' | 'row';
    tableId: string;
    index: number;
    startX: number;
    startY: number;
    startValue: number;
  } | null>(null);
  const headerResizeRef = useRef<{
    type: 'col' | 'row';
    tableId: string;
    index: number;
    startX: number;
    startY: number;
    startValue: number;
  } | null>(null);
  const dragOccurredRef = useRef(false);

  const screenToCanvas = useCallback((screenX: number, screenY: number) => {
    if (!containerRef.current) return { x: 0, y: 0 };
    const rect = containerRef.current.getBoundingClientRect();
    const p = panRef.current;
    const s = scaleRef.current;
    const x = (screenX - rect.left - p.x) / s;
    const y = (screenY - rect.top - p.y) / s;
    return { x, y };
  }, []);

  const canvasToScreen = useCallback((canvasX: number, canvasY: number) => {
    if (!containerRef.current) return { x: 0, y: 0 };
    const rect = containerRef.current.getBoundingClientRect();
    const p = panRef.current;
    const s = scaleRef.current;
    const x = canvasX * s + p.x + rect.left;
    const y = canvasY * s + p.y + rect.top;
    return { x, y };
  }, []);

  const isTouchHoldContextMenu = useCallback((e: React.MouseEvent) => {
    // Suppress if double-click/double-tap just happened (e.g. user double-tapped to edit text)
    if (Date.now() - lastDoubleClickTimeRef.current < 1000) return true;

    // Suppress if user is currently editing text in any element
    if (editingElementId) return true;

    // Suppress if event was touch-initiated or occurred within 1.5s of a touch gesture
    const native = e.nativeEvent as any;
    const isTouchSource = Boolean(
      native?.sourceCapabilities?.firesTouchEvents ||
      native?.pointerType === 'touch' ||
      native?.pointerType === 'pen' ||
      (Date.now() - lastTouchTimeRef.current < 1500)
    );

    if (isTouchSource || isTouchPrimary()) return true;
    if (getDeviceCategory() === 'phone') return true;
    if (e.button === 2 && !isTouchSource) return false;
    if (isTouchSelectingRef.current) return true;
    if (pointersRef.current.size === 1) return true;
    return false;
  }, [editingElementId]);

  const getPanLimits = useCallback((vpWidth: number, vpHeight: number, currentScale: number) => {
    const viewport = { width: vpWidth, height: vpHeight };
    const content = contentBoundsRef.current;

    // An empty board is fixed to the visible canvas: no panning, no scrollbars.
    if (!content) {
      const minScale = minScaleFor(1);
      minScaleRef.current = minScale;
      return {
        panLimits: { minPanX: 0, maxPanX: 0, minPanY: 0, maxPanY: 0 },
        centerPan: { x: 0, y: 0 },
        minScale,
      };
    }

    const isPhone = isPhoneScreen();
    const isDesktop = !isTouchPrimary() && !isPhone;
    const minScale = minScaleFor(fitScale(content, viewport, isPhone ? 40 : 140));
    minScaleRef.current = minScale;

    // The board spans what is visible when fully zoomed out, plus headroom past the content.
    // On desktop the headroom shrinks to nothing on the way to the minimum zoom, so the view
    // slides to the centre and rests there instead of jumping to it.
    // Nothing here is rounded: whole-pixel limits make the content wobble while zooming.
    const headroom = isDesktop ? 600 : (isPhone ? 350 : 450);
    const room = isDesktop ? Math.min(1, Math.max(0, currentScale / minScale - 1)) : 1;
    const axis = (min: number, max: number, vpSize: number) => {
      const center = (min + max) / 2;
      const baseHalf = vpSize / minScale / 2;
      const half = baseHalf + room * Math.max(0, (max - min) / 2 + headroom - baseHalf);
      const a = vpSize - (center + half) * currentScale;
      const b = -(center - half) * currentScale;
      return [Math.min(a, b), Math.max(a, b)];
    };
    const [minPanX, maxPanX] = axis(content.minX, content.maxX, vpWidth);
    const [minPanY, maxPanY] = axis(content.minY, content.maxY, vpHeight);

    return {
      panLimits: { minPanX, maxPanX, minPanY, maxPanY },
      centerPan: centerPanFor(content, viewport, currentScale),
      minScale,
    };
  }, []);

  getPanLimitsRef.current = getPanLimits;

  const clampPan = useCallback((x: number, y: number, currentScale = scaleRef.current, round = true) => {
    if (!containerRef.current) return { x, y };
    const rect = containerRef.current.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return { x, y };
    const { panLimits } = getPanLimits(rect.width, rect.height, currentScale);

    const clampedX = Math.min(Math.max(x, panLimits.minPanX), panLimits.maxPanX);
    const clampedY = Math.min(Math.max(y, panLimits.minPanY), panLimits.maxPanY);
    return round ? { x: Math.round(clampedX), y: Math.round(clampedY) } : { x: clampedX, y: clampedY };
  }, [getPanLimits]);

  const computeZoomPan = useCallback((
    newScale: number,
    anchor: { x: number; y: number },
    basePan: { x: number; y: number },
    baseScale: number
  ) => {
    // Canvas point under anchor at base state
    const canvasX = (anchor.x - basePan.x) / baseScale;
    const canvasY = (anchor.y - basePan.y) / baseScale;

    // Focal pan that keeps the canvas point exactly under anchor at newScale
    // Kept sub-pixel: rounding here makes content wobble by up to 0.5px per frame while zooming.
    const focalPanX = anchor.x - canvasX * newScale;
    const focalPanY = anchor.y - canvasY * newScale;

    return clampPan(focalPanX, focalPanY, newScale, false);
  }, [clampPan]);

  /** Moves the view and commits it at once (no animation). */
  const setView = useCallback((nextPan: Point, nextScale: number) => {
    stopViewAnimationsRef.current();
    applyLiveView(nextPan, nextScale);
    commitLiveView();
  }, [applyLiveView, commitLiveView]);

  // ---- Per-board view memory ----
  /** Board the current pan/zoom belongs to. Trails `boardId` until its view is restored. */
  const viewBoardRef = useRef<string | null>(null);
  const viewportSizeRef = useRef({ width: 0, height: 0 });
  /** The view as last restored, to tell whether the user has moved since. */
  const restoredRef = useRef<{ pan: Point; scale: number; at: number; wasSaved: boolean } | null>(null);
  const isViewAsRestored = () => {
    const v = restoredRef.current;
    return Boolean(v && v.pan.x === panRef.current.x && v.pan.y === panRef.current.y && v.scale === scaleRef.current);
  };
  const saveCurrentView = useCallback(() => {
    // While the next board loads, the view on screen is already saved and no longer the user's.
    if (!viewBoardRef.current || viewBoardRef.current !== activeBoardRef.current) return;
    // Saving an untouched view again would only add rounding, creeping a pixel per visit.
    if (restoredRef.current?.wasSaved && isViewAsRestored()) return;
    saveView(viewBoardRef.current, { pan: panRef.current, scale: scaleRef.current }, viewportSizeRef.current);
  }, []);
  // Leaving a board: save its view against the size it was seen at. The header can change
  // height between boards, and viewportSizeRef only catches up after this render.
  const activeBoardRef = useRef(activeBoardId);
  useLayoutEffect(() => {
    if (activeBoardRef.current === activeBoardId) return;
    saveCurrentView();
    activeBoardRef.current = activeBoardId;
  }, [activeBoardId, saveCurrentView]);

  const getFitView = useCallback((rect: { width: number; height: number }) => {
    const content = contentBoundsRef.current;
    if (!content) return { pan: { x: 0, y: 0 }, scale: 1 };
    const fit = fitScale(content, rect, isPhoneScreen() ? 40 : 140);
    const nextScale = Math.max(minScaleFor(fit), Math.min(1, fit));
    return { pan: centerPanFor(content, rect, nextScale), scale: nextScale };
  }, []);

  const restoreBoardView = useCallback((again = false) => {
    if (!boardId || (viewBoardRef.current === boardId && !again) || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return; // retried once the canvas has a size
    viewportSizeRef.current = { width: rect.width, height: rect.height };
    viewBoardRef.current = boardId;
    // Carrying a card into this board: it was placed using the view on screen, so keep that
    // view or the card would jump away from the pointer.
    restoredRef.current = null;
    if (dragRef.current) return;

    let view = loadView(boardId, rect);
    if (view) {
      const { minScale } = getPanLimits(rect.width, rect.height, view.scale);
      if (view.scale < minScale) view = null;
    }
    // Never reopen onto a blank area (e.g. the cards were moved or deleted on another device).
    let wasSaved = true;
    if (!view || (cardRectsRef.current.length > 0 && !anyVisible(cardRectsRef.current, view, rect))) {
      view = getFitView(rect);
      wasSaved = false;
    }
    prevMinScaleRef.current = getPanLimits(rect.width, rect.height, view.scale).minScale;
    setView(view.pan, view.scale);
    restoredRef.current = { pan: panRef.current, scale: scaleRef.current, at: Date.now(), wasSaved };
  }, [boardId, getFitView, getPanLimits, setView]);

  // Before paint, and after the effect that measures the new board's cards.
  useLayoutEffect(() => { restoreBoardView(); }, [restoreBoardView]);

  useEffect(() => {
    const timer = window.setTimeout(saveCurrentView, 250);
    return () => clearTimeout(timer);
  }, [pan, scale, saveCurrentView]);

  useEffect(() => {
    window.addEventListener('pagehide', saveCurrentView);
    document.addEventListener('visibilitychange', saveCurrentView);
    return () => {
      window.removeEventListener('pagehide', saveCurrentView);
      document.removeEventListener('visibilitychange', saveCurrentView);
    };
  }, [saveCurrentView]);

  // Report the minimum zoom to App, and keep the content centred when it changes while
  // fully zoomed out on desktop.
  const prevReportedMinScaleRef = useRef(0.40);
  const prevMinScaleRef = useRef(0.40);
  useEffect(() => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const currentScale = scaleRef.current;
    const { minScale } = getPanLimits(rect.width, rect.height, currentScale);

    if (minScale !== prevReportedMinScaleRef.current) {
      prevReportedMinScaleRef.current = minScale;
      onMinScaleChange?.(minScale);
    }

    const wasFullyOut = currentScale <= prevMinScaleRef.current + 0.005;
    prevMinScaleRef.current = minScale;
    const isDesktop = !isTouchPrimary() && !isPhoneScreen();
    // Not mid-gesture, and not while typing, where a growing note would nudge the whole board.
    if (!isDesktop || !wasFullyOut || liveViewRef.current || editingElementId || !contentBoundsRef.current) return;
    const nextScale = Math.max(currentScale, minScale);
    setView(getPanLimits(rect.width, rect.height, nextScale).centerPan, nextScale);
  }, [elements, getPanLimits, onMinScaleChange, setView]);

  // The canvas changes size with the window, but also when the wiki sidebar docks.
  const handleViewportResizeRef = useRef<() => void>(() => {});
  handleViewportResizeRef.current = () => {
    if (!containerRef.current) return;
    if (boardId && viewBoardRef.current !== boardId) {
      restoreBoardView();
      return;
    }
    const rect = containerRef.current.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    viewportSizeRef.current = { width: rect.width, height: rect.height };
    // Tiling window managers open the window at one size and resize it straight away. Restore
    // again at the real size, or the view would drift a little on every launch.
    const restored = restoredRef.current;
    if (restored && Date.now() - restored.at < 2000 && !liveViewRef.current && isViewAsRestored()) {
      restoreBoardView(true);
      return;
    }
    const wasFullyOut = scaleRef.current <= prevMinScaleRef.current + 0.005;
    const { minScale } = getPanLimits(rect.width, rect.height, scaleRef.current);
    prevMinScaleRef.current = minScale;
    if (minScale !== prevReportedMinScaleRef.current) {
      prevReportedMinScaleRef.current = minScale;
      onMinScaleChange?.(minScale);
    }
    const isDesktop = !isTouchPrimary() && !isPhoneScreen();
    const nextScale = isDesktop && wasFullyOut ? minScale : Math.max(scaleRef.current, minScale);
    setView(clampPan(panRef.current.x, panRef.current.y, nextScale), nextScale);
  };
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let last = { w: container.clientWidth, h: container.clientHeight };
    const observer = new ResizeObserver(() => {
      const next = { w: container.clientWidth, h: container.clientHeight };
      if (next.w === last.w && next.h === last.h) return;
      last = next;
      handleViewportResizeRef.current();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  // Clean up any running zoom animation and timer on unmount
  useEffect(() => {
    return () => {
      if (zoomRafRef.current) {
        cancelAnimationFrame(zoomRafRef.current);
      }
      if (wheelPanRafRef.current) {
        cancelAnimationFrame(wheelPanRafRef.current);
      }
      if (liveCommitTimerRef.current !== null) {
        clearTimeout(liveCommitTimerRef.current);
      }
      if (zoomOsdTimerRef.current !== null) {
        clearTimeout(zoomOsdTimerRef.current);
      }
    };
  }, []);

  // Spacebar pan key listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') {
        const activeEl = document.activeElement as HTMLElement | null;
        const isTyping = activeEl && (
          activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.isContentEditable ||
          Boolean(activeEl.closest('[contenteditable="true"]'))
        );
        if (isTyping || editingElementId) return;

        // Prevent default browser scrolling
        e.preventDefault();
        if (!isSpacePressedRef.current) {
          isSpacePressedRef.current = true;
          setIsSpacePressed(true);
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') {
        isSpacePressedRef.current = false;
        setIsSpacePressed(false);
      }
    };

    const handleBlur = () => {
      isSpacePressedRef.current = false;
      setIsSpacePressed(false);
    };

    window.addEventListener('keydown', handleKeyDown, { passive: false });
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [editingElementId]);

  const scrollbarMetrics = useMemo(() => {
    if (!containerRef.current || isTouchPrimary() || isPhoneScreen()) {
      return {
        showH: false,
        showV: false,
        thumbLeftPct: 0,
        thumbWidthPct: 100,
        thumbTopPct: 0,
        thumbHeightPct: 100,
      };
    }
    const rect = containerRef.current.getBoundingClientRect();
    const { panLimits } = getPanLimits(rect.width, rect.height, scale);

    const totalPanTravelX = panLimits.maxPanX - panLimits.minPanX;
    const totalPanTravelY = panLimits.maxPanY - panLimits.minPanY;

    // Only show scrollbars if there is significant scrollable travel and scale > 0.35
    const showH = totalPanTravelX > 20 && scale > 0.35;
    const showV = totalPanTravelY > 20 && scale > 0.35;

    // Progress: 0 at maxPanX (leftmost), 1 at minPanX (rightmost)
    const progressX = totalPanTravelX > 0
      ? Math.max(0, Math.min(1, (panLimits.maxPanX - pan.x) / totalPanTravelX))
      : 0;
    const progressY = totalPanTravelY > 0
      ? Math.max(0, Math.min(1, (panLimits.maxPanY - pan.y) / totalPanTravelY))
      : 0;

    // Thumb size proportional to viewport relative to total scrollable space
    const thumbRatioX = Math.max(0.08, Math.min(0.85, rect.width / (rect.width + totalPanTravelX)));
    const thumbRatioY = Math.max(0.08, Math.min(0.85, rect.height / (rect.height + totalPanTravelY)));

    const thumbWidthPct = thumbRatioX * 100;
    const thumbLeftPct = progressX * (100 - thumbWidthPct);

    const thumbHeightPct = thumbRatioY * 100;
    const thumbTopPct = progressY * (100 - thumbHeightPct);

    return {
      showH,
      showV,
      thumbLeftPct,
      thumbWidthPct,
      thumbTopPct,
      thumbHeightPct,
    };
  }, [getPanLimits, pan.x, pan.y, scale, boundsVersion]);

  const handleScrollbarMouseDown = useCallback((axis: 'h' | 'v', e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    stopViewAnimationsRef.current();
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const { panLimits } = getPanLimits(rect.width, rect.height, scaleRef.current);

    if (axis === 'h') {
      const trackLength = rect.width;
      const totalPanTravel = panLimits.maxPanX - panLimits.minPanX;
      if (totalPanTravel <= 0) return;
      const thumbRatioX = Math.max(0.08, Math.min(0.85, rect.width / (rect.width + totalPanTravel)));
      const thumbLength = thumbRatioX * trackLength;
      const availableTrack = Math.max(trackLength - thumbLength, 1);

      const isThumb = (e.target as HTMLElement).classList.contains('canvas-scrollbar-thumb');
      let startPan = panRef.current.x;
      if (!isThumb) {
        const trackRect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const clickOffset = Math.max(0, Math.min(availableTrack, e.clientX - trackRect.left - thumbLength / 2));
        const targetProgress = clickOffset / availableTrack;
        startPan = clampPan(panLimits.maxPanX - targetProgress * totalPanTravel, panRef.current.y).x;
        setPan((prev) => ({ ...prev, x: startPan }));
      }

      scrollbarDragRef.current = {
        axis: 'h',
        startMouse: e.clientX,
        startPan,
        availableTrack,
        maxPanTravel: totalPanTravel,
      };
    } else {
      const trackLength = rect.height;
      const totalPanTravel = panLimits.maxPanY - panLimits.minPanY;
      if (totalPanTravel <= 0) return;
      const thumbRatioY = Math.max(0.08, Math.min(0.85, rect.height / (rect.height + totalPanTravel)));
      const thumbLength = thumbRatioY * trackLength;
      const availableTrack = Math.max(trackLength - thumbLength, 1);

      const isThumb = (e.target as HTMLElement).classList.contains('canvas-scrollbar-thumb');
      let startPan = panRef.current.y;
      if (!isThumb) {
        const trackRect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const clickOffset = Math.max(0, Math.min(availableTrack, e.clientY - trackRect.top - thumbLength / 2));
        const targetProgress = clickOffset / availableTrack;
        startPan = clampPan(panRef.current.x, panLimits.maxPanY - targetProgress * totalPanTravel).y;
        setPan((prev) => ({ ...prev, y: startPan }));
      }

      scrollbarDragRef.current = {
        axis: 'v',
        startMouse: e.clientY,
        startPan,
        availableTrack,
        maxPanTravel: totalPanTravel,
      };
    }
  }, [getPanLimits, clampPan]);

  const computeLineEndpoint = useCallback((lineEl: Element, content: Record<string, any>, isStart: boolean) => {
    const targetId = isStart ? content.start_target_id : content.end_target_id;
    if (targetId) {
      const targetDom = document.getElementById(`milanote-el-${targetId}`);
      const stateEl = elements.find(x => x.id === targetId);
      if (!targetDom && !stateEl) {
        const fx = lineEl.x + (isStart ? (content.start_x ?? 0) : (content.end_x ?? 200));
        const fy = lineEl.y + (isStart ? (content.start_y ?? 200) : (content.end_y ?? 0));
        return { x: fx, y: fy, box: null, anchor: 'none', cx: fx, cy: fy };
      }

      let box = { x: 0, y: 0, width: 340, height: 200 };
      if (targetDom) {
        const isBoard = stateEl?.element_type === 'nested_board';
        const iconDom = isBoard ? targetDom.querySelector('.board-icon-badge, .column-board-icon-box') : null;
        const r = (iconDom || targetDom).getBoundingClientRect();
        const tl = screenToCanvas(r.left, r.top);
        const br = screenToCanvas(r.right, r.bottom);
        box = { x: tl.x, y: tl.y, width: br.x - tl.x, height: br.y - tl.y };
      } else if (stateEl) {
        box = { x: stateEl.x, y: stateEl.y, width: stateEl.width || 340, height: stateEl.height || 200 };
        if (stateEl.element_type === 'nested_board') {
          box = { x: stateEl.x + (box.width - 64) / 2, y: stateEl.y, width: 64, height: 64 };
        }
      }

      const anchor = (isStart ? content.start_anchor : content.end_anchor) || 'center';
      if (anchor === 'top') return { x: box.x + box.width / 2, y: box.y, box, anchor, cx: box.x + box.width / 2, cy: box.y + box.height / 2 };
      if (anchor === 'bottom') return { x: box.x + box.width / 2, y: box.y + box.height, box, anchor, cx: box.x + box.width / 2, cy: box.y + box.height / 2 };
      if (anchor === 'left') return { x: box.x, y: box.y + box.height / 2, box, anchor, cx: box.x + box.width / 2, cy: box.y + box.height / 2 };
      if (anchor === 'right') return { x: box.x + box.width, y: box.y + box.height / 2, box, anchor, cx: box.x + box.width / 2, cy: box.y + box.height / 2 };
      if (anchor === 'custom') {
        const rx = (isStart ? content.start_rel_x : content.end_rel_x) ?? 0.5;
        const ry = (isStart ? content.start_rel_y : content.end_rel_y) ?? 0.5;
        return { x: box.x + rx * box.width, y: box.y + ry * box.height, box, anchor, cx: box.x + box.width / 2, cy: box.y + box.height / 2 };
      }
      return { x: box.x + box.width / 2, y: box.y + box.height / 2, box, anchor: 'center', cx: box.x + box.width / 2, cy: box.y + box.height / 2 };
    }
    const fx = lineEl.x + (isStart ? (content.start_x ?? 0) : (content.end_x ?? 200));
    const fy = lineEl.y + (isStart ? (content.start_y ?? 200) : (content.end_y ?? 0));
    return { x: fx, y: fy, box: null, anchor: 'none', cx: fx, cy: fy };
  }, [screenToCanvas, elements, dragTick]);

  const getBoxPerimeterPoint = useCallback((center: { x: number; y: number }, dirFrom: { x: number; y: number }, box: { width: number; height: number }) => {
    let dx = dirFrom.x - center.x;
    let dy = dirFrom.y - center.y;
    if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) return center;
    const hw = (box.width || 340) / 2;
    const hh = (box.height || 200) / 2;
    const scaleX = Math.abs(dx) > 0.0001 ? hw / Math.abs(dx) : Infinity;
    const scaleY = Math.abs(dy) > 0.0001 ? hh / Math.abs(dy) : Infinity;
    const scale = Math.min(scaleX, scaleY);
    return { x: center.x + dx * scale, y: center.y + dy * scale };
  }, []);

  const computeBezierCurve = useCallback((s: any, e: any, content: Record<string, any>) => {
    const p0 = { x: s.anchor === 'center' && s.cx !== undefined ? s.cx : s.x, y: s.anchor === 'center' && s.cy !== undefined ? s.cy : s.y };
    const p2 = { x: e.anchor === 'center' && e.cx !== undefined ? e.cx : e.x, y: e.anchor === 'center' && e.cy !== undefined ? e.cy : e.y };
    const pMid = { x: (p0.x + p2.x) / 2, y: (p0.y + p2.y) / 2 };
    const p1 = { x: pMid.x + (content.control_offset_x || 0), y: pMid.y + (content.control_offset_y || 0) };
    const vertex = { x: pMid.x + 0.5 * (content.control_offset_x || 0), y: pMid.y + 0.5 * (content.control_offset_y || 0) };

    const evalBez = (t: number) => ({
      x: (1 - t) * (1 - t) * p0.x + 2 * (1 - t) * t * p1.x + t * t * p2.x,
      y: (1 - t) * (1 - t) * p0.y + 2 * (1 - t) * t * p1.y + t * t * p2.y,
    });

    const subCurve = (ta: number, tb: number) => {
      const q0a = { x: (1 - ta) * p0.x + ta * p1.x, y: (1 - ta) * p0.y + ta * p1.y };
      const q1a = { x: (1 - ta) * p1.x + ta * p2.x, y: (1 - ta) * p1.y + ta * p2.y };
      const q0b = { x: (1 - tb) * p0.x + tb * p1.x, y: (1 - tb) * p0.y + tb * p1.y };
      const q1b = { x: (1 - tb) * p1.x + tb * p2.x, y: (1 - tb) * p1.y + tb * p2.y };
      const cP0 = { x: (1 - ta) * q0a.x + ta * q1a.x, y: (1 - ta) * q0a.y + ta * q1a.y };
      const cP2 = { x: (1 - tb) * q0b.x + tb * q1b.x, y: (1 - tb) * q0b.y + tb * q1b.y };
      const cP1 = { x: (1 - tb) * q0a.x + tb * q1a.x, y: (1 - tb) * q0a.y + tb * q1a.y };
      return { p0: cP0, p1: cP1, p2: cP2 };
    };

    let tStart = 0;
    if (s.anchor === 'center' && s.box && s.cx !== undefined && s.cy !== undefined) {
      const hw = s.box.width / 2;
      const hh = s.box.height / 2;
      let l = 0, r = 0.5;
      for (let i = 0; i < 12; i++) {
        const m = (l + r) / 2;
        const pt = evalBez(m);
        if (Math.abs(pt.x - s.cx) <= hw && Math.abs(pt.y - s.cy) <= hh) l = m;
        else r = m;
      }
      tStart = (l + r) / 2;
    }

    let tEnd = 1.0;
    if (e.anchor === 'center' && e.box && e.cx !== undefined && e.cy !== undefined) {
      const hw = e.box.width / 2;
      const hh = e.box.height / 2;
      let l = 0.5, r = 1.0;
      for (let i = 0; i < 12; i++) {
        const m = (l + r) / 2;
        const pt = evalBez(m);
        if (Math.abs(pt.x - e.cx) <= hw && Math.abs(pt.y - e.cy) <= hh) r = m;
        else l = m;
      }
      tEnd = (l + r) / 2;
    }

    const main = subCurve(tStart, tEnd);
    const startSegment = tStart > 0.001 ? subCurve(0, tStart) : null;
    const endSegment = tEnd < 0.999 ? subCurve(tEnd, 1.0) : null;

    return { main, startSegment, endSegment, vertex, p0, p2 };
  }, []);

  const lastZoomTickTimeRef = useRef<number | null>(null);
  const runZoomAnimationTick = useCallback((now: number = performance.now()) => {
    if (targetScaleRef.current === null || !containerRef.current) {
      zoomRafRef.current = null;
      isZoomingRef.current = false;
      zoomOriginRef.current = null;
      lastZoomTickTimeRef.current = null;
      commitLiveView();
      return;
    }

    const targetScale = targetScaleRef.current;
    const currentScale = scaleRef.current;
    const diff = targetScale - currentScale;

    const rect = containerRef.current.getBoundingClientRect();
    const anchor = zoomAnchorRef.current || { x: rect.width / 2, y: rect.height / 2 };
    const origin = zoomOriginRef.current || { scale: currentScale, pan: panRef.current };

    if (Math.abs(diff) < 0.0015) {
      const finalScale = targetScale;
      targetScaleRef.current = null;
      zoomRafRef.current = null;
      zoomOriginRef.current = null;
      lastZoomTickTimeRef.current = null;

      const finalPan = computeZoomPan(finalScale, anchor, origin.pan, origin.scale);
      applyLiveView(finalPan, finalScale);
      commitLiveView();
      triggerZoomOsd(finalScale);

      requestAnimationFrame(() => {
        isZoomingRef.current = false;
      });
      return;
    }

    // Time-based exponential easing (~70ms time constant) so the zoom speed is identical
    // regardless of frame rate or dropped frames.
    const last = lastZoomTickTimeRef.current ?? (now - 16.7);
    const dt = Math.min(64, Math.max(1, now - last));
    lastZoomTickTimeRef.current = now;
    const alpha = 1 - Math.exp(-dt / 70);
    const nextScale = currentScale + diff * alpha;
    const nextPan = computeZoomPan(nextScale, anchor, origin.pan, origin.scale);

    applyLiveView(nextPan, nextScale);

    zoomRafRef.current = requestAnimationFrame(runZoomAnimationTick);
  }, [computeZoomPan, applyLiveView, commitLiveView, triggerZoomOsd]);

  /** Cancels an in-flight wheel zoom, keeping wherever it got to. */
  const stopZoomAnimation = useCallback(() => {
    if (zoomRafRef.current) {
      cancelAnimationFrame(zoomRafRef.current);
      zoomRafRef.current = null;
    }
    targetScaleRef.current = null;
    glideTargetRef.current = null;
    zoomOriginRef.current = null;
    lastZoomTickTimeRef.current = null;
    isZoomingRef.current = false;
  }, []);

  // Smooth wheel panning (mouse wheels move in big steps; glide between them).
  const wheelPanTargetRef = useRef<{ x: number; y: number } | null>(null);
  const wheelPanRafRef = useRef<number | null>(null);
  const lastWheelPanTickRef = useRef<number | null>(null);

  const stopWheelPanAnimation = useCallback(() => {
    if (wheelPanRafRef.current) {
      cancelAnimationFrame(wheelPanRafRef.current);
      wheelPanRafRef.current = null;
    }
    wheelPanTargetRef.current = null;
    lastWheelPanTickRef.current = null;
  }, []);

  const runWheelPanTick = useCallback((now: number) => {
    const target = wheelPanTargetRef.current;
    if (!target) {
      wheelPanRafRef.current = null;
      return;
    }
    const cur = panRef.current;
    const last = lastWheelPanTickRef.current ?? (now - 16.7);
    const dt = Math.min(64, Math.max(1, now - last));
    lastWheelPanTickRef.current = now;
    const alpha = 1 - Math.exp(-dt / 60);
    const nx = cur.x + (target.x - cur.x) * alpha;
    const ny = cur.y + (target.y - cur.y) * alpha;
    if (Math.abs(target.x - nx) < 0.5 && Math.abs(target.y - ny) < 0.5) {
      applyLiveView(target, scaleRef.current);
      wheelPanTargetRef.current = null;
      wheelPanRafRef.current = null;
      lastWheelPanTickRef.current = null;
      commitLiveView();
      return;
    }
    applyLiveView({ x: nx, y: ny }, scaleRef.current);
    wheelPanRafRef.current = requestAnimationFrame(runWheelPanTick);
  }, [applyLiveView, commitLiveView]);

  /** Stops every view animation and commits the current view to React state. */
  const stopViewAnimations = useCallback(() => {
    stopZoomAnimation();
    stopWheelPanAnimation();
    commitLiveView();
  }, [stopZoomAnimation, stopWheelPanAnimation, commitLiveView]);
  stopViewAnimationsRef.current = stopViewAnimations;

  /** Animates to a view. Used by the zoom buttons and Scale to fit. */
  const glideTo = useCallback((target: { pan: Point; scale: number }) => {
    stopViewAnimations();
    const from = { pan: panRef.current, scale: scaleRef.current };
    const DURATION = 220;
    let start: number | null = null;
    glideTargetRef.current = target;
    triggerZoomOsd(target.scale);
    const tick = (now: number) => {
      start ??= now;
      const t = Math.min(1, (now - start) / DURATION);
      if (t === 1) {
        zoomRafRef.current = null;
        glideTargetRef.current = null;
        applyLiveView(target.pan, target.scale);
        commitLiveView();
        return;
      }
      const eased = 1 - Math.pow(1 - t, 3);
      const s = from.scale * Math.pow(target.scale / from.scale, eased);
      // Moving the pan in step with the scale zooms around one fixed point.
      const k = Math.abs(target.scale - from.scale) > 1e-6 ? (s - from.scale) / (target.scale - from.scale) : eased;
      applyLiveView({
        x: from.pan.x + (target.pan.x - from.pan.x) * k,
        y: from.pan.y + (target.pan.y - from.pan.y) * k,
      }, s);
      zoomRafRef.current = requestAnimationFrame(tick);
    };
    zoomRafRef.current = requestAnimationFrame(tick);
  }, [applyLiveView, commitLiveView, stopViewAnimations, triggerZoomOsd]);

  const zoomTo = useCallback((nextScale: number) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    refreshBounds();
    const { minScale } = getPanLimits(rect.width, rect.height, scaleRef.current);
    const target = Math.min(MAX_SCALE, Math.max(minScale, nextScale));
    const base = glideTargetRef.current ?? { pan: panRef.current, scale: scaleRef.current };
    glideTo({ scale: target, pan: computeZoomPan(target, { x: rect.width / 2, y: rect.height / 2 }, base.pan, base.scale) });
  }, [computeZoomPan, getPanLimits, glideTo, refreshBounds]);

  useEffect(() => {
    if (!viewApiRef) return;
    viewApiRef.current = {
      zoomTo,
      // Repeated clicks add up even while the previous step is still animating.
      zoomBy: (delta) => zoomTo(Math.round(((glideTargetRef.current?.scale ?? scaleRef.current) + delta) * 100) / 100),
      fit: () => {
        if (!containerRef.current) return;
        refreshBounds();
        glideTo(getFitView(containerRef.current.getBoundingClientRect()));
      },
      center: () => {
        const rect = containerRef.current?.getBoundingClientRect();
        return rect ? screenToCanvas(rect.left + rect.width / 2, rect.top + rect.height / 2) : null;
      },
    };
    return () => { viewApiRef.current = null; };
  }, [viewApiRef, zoomTo, glideTo, getFitView, refreshBounds, screenToCanvas]);

  const handleWheel = useCallback((e: WheelEvent | React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;

      // A glide from the zoom buttons gives way to the wheel.
      if (glideTargetRef.current) stopZoomAnimation();
      if (!liveViewRef.current) refreshBounds();
      getPanLimits(rect.width, rect.height, scaleRef.current); // refreshes minScaleRef

      // Exponential zoom scaling: smooth scaling relative to mouse scroll intensity
      const lineOrPage = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? rect.height : 1;
      const delta = Math.max(-200, Math.min(200, e.deltaY * lineOrPage));
      if (delta === 0) return;

      const baseTarget = targetScaleRef.current ?? scaleRef.current;
      const curMin = minScaleRef.current;
      let newTarget = Math.min(MAX_SCALE, Math.max(curMin, baseTarget * Math.exp(-delta * 0.002)));

      // A mouse wheel notch that reaches or passes 100% stops there. Trackpads send many
      // small steps: snapping those would hold the zoom at 100% for good, so they run free.
      if (Math.abs(delta) >= 50 && Math.abs(baseTarget - 1) > 0.001) {
        const isCrossing = (baseTarget < 1) !== (newTarget < 1);
        if (isCrossing || Math.abs(newTarget - 1) <= 0.06) newTarget = 1;
      }

      targetScaleRef.current = newTarget;
      zoomAnchorRef.current = { x: mouseX, y: mouseY };

      // A zoom takes over from any wheel-pan glide; the zoom commits when it settles.
      stopWheelPanAnimation();
      if (liveCommitTimerRef.current !== null) {
        clearTimeout(liveCommitTimerRef.current);
        liveCommitTimerRef.current = null;
      }

      // Initialize or update zoom origin relative to current state
      zoomOriginRef.current = {
        scale: scaleRef.current,
        pan: { ...panRef.current },
      };
      isZoomingRef.current = true;

      // Immediately display OSD with target
      triggerZoomOsd(newTarget);

      if (!zoomRafRef.current) {
        zoomRafRef.current = requestAnimationFrame(runZoomAnimationTick);
      }
    } else {
      e.preventDefault();
      stopZoomAnimation();
      if (!isTouchPrimary() && !isPhoneScreen() && scaleRef.current <= minScaleRef.current + 0.005) {
        stopWheelPanAnimation();
        commitLiveView();
        return;
      }

      // Normalise line/page based deltas to pixels.
      let dx = e.deltaX;
      let dy = e.deltaY;
      if (e.deltaMode === 1) { dx *= 40; dy *= 40; }
      else if (e.deltaMode === 2 && containerRef.current) {
        const r = containerRef.current.getBoundingClientRect();
        dx *= r.width; dy *= r.height;
      }
      // Shift + mouse wheel scrolls horizontally.
      if (e.shiftKey && dx === 0) { dx = dy; dy = 0; }

      // Classic mouse wheels send big discrete steps (usually ~100px); trackpads send a
      // stream of small deltas. Glide for the former, follow 1:1 for the latter.
      const isDiscreteWheel = e.deltaMode !== 0 || (dx === 0 && Math.abs(dy) >= 50 && Number.isInteger(dy));
      if (!isDiscreteWheel) {
        stopWheelPanAnimation();
        const s = scaleRef.current;
        applyLiveView(clampPan(panRef.current.x - dx, panRef.current.y - dy, s, false), s);
        scheduleLiveCommit();
        return;
      }

      const base = wheelPanTargetRef.current ?? panRef.current;
      wheelPanTargetRef.current = clampPan(base.x - dx, base.y - dy, scaleRef.current, false);
      if (!wheelPanRafRef.current) {
        lastWheelPanTickRef.current = null;
        wheelPanRafRef.current = requestAnimationFrame(runWheelPanTick);
      }
    }
  }, [clampPan, getPanLimits, refreshBounds, runZoomAnimationTick, triggerZoomOsd, applyLiveView, scheduleLiveCommit, commitLiveView, stopZoomAnimation, stopWheelPanAnimation, runWheelPanTick]);

  // React registers wheel listeners as passive, which silently ignores preventDefault().
  // Attach natively so Ctrl+wheel zoom and wheel panning never scroll/zoom the webview.
  const handleWheelRef = useRef(handleWheel);
  handleWheelRef.current = handleWheel;
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onWheel = (e: WheelEvent) => handleWheelRef.current(e);
    container.addEventListener('wheel', onWheel, { passive: false });
    return () => container.removeEventListener('wheel', onWheel);
  }, []);

  const handlePointerDown = (e: React.PointerEvent | React.MouseEvent) => {
    if ((e as any).pointerType === 'touch' || (e as any).pointerType === 'pen' || 'touches' in e) {
      lastTouchTimeRef.current = Date.now();
    }
    const nowDown = Date.now();
    if (e.type === 'mousedown' && nowDown - lastCanvasDownTimeRef.current < 250) {
      return;
    }
    lastCanvasDownTimeRef.current = nowDown;

    stopViewAnimations();
    if (Date.now() - lastPinchEndTimeRef.current < 300 || pinchStateRef.current || pointersRef.current.size >= 2) {
      return;
    }
    if (activeInlineComment) setActiveInlineComment(null);
    const target = e.target as HTMLElement;
    const isCanvasBg = target === containerRef.current || 
      target.classList.contains('canvas-viewport') || 
      target.classList.contains('canvas-plane') || 
      target.classList.contains('canvas-viewport-grid') || 
      (!target.closest('[id^="milanote-el-"]') && 
       !target.closest('.milanote-lines-layer') && 
       !target.closest('.milanote-lines-interactive-overlay') && 
       !target.closest('.line-floating-label') && 
       !target.closest('.canvas-scrollbar-h') && 
       !target.closest('.canvas-scrollbar-v') && 
       !target.closest('.unsorted-drawer') && 
       !target.closest('.canvas-zoom-osd') && 
       !target.closest('.canvas-tool-placement-banner') && 
       !target.closest('.touch-selection-action-bar') && 
       !target.closest('.mobile-main-bottom-bar') && 
       !target.closest('.floating-toolbar-wrapper') && 
       !target.closest('.board-breadcrumbs-bar') && 
       !target.closest('.inline-comment-bubble') && 
       !target.closest('.table-row-indices-absolute') && 
       !target.closest('.table-header-cell') && 
       Boolean(containerRef.current?.contains(target)));

    // Tap-to-place active tool support (Task 2.8)
    if (activeTool && activeTool !== 'select' && !target.closest('.canvas-tool-placement-banner') && !target.closest('.touch-selection-action-bar') && !target.closest('.mobile-main-bottom-bar')) {
      const columnEl = target.closest('.column-container');
      const columnId = columnEl ? columnEl.getAttribute('data-column-id') : undefined;
      const canvasPos = screenToCanvas(e.clientX, e.clientY);
      const offset = activeTool === 'nested_board' ? 40 : (activeTool === 'image' ? 50 : 20);

      if (columnId) {
        onDropTool(activeTool, Math.round(canvasPos.x), Math.round(canvasPos.y), columnId);
      } else {
        onDropTool(activeTool, Math.round(canvasPos.x - offset), Math.round(canvasPos.y - offset));
      }

      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try { navigator.vibrate(25); } catch (_) {}
      }

      onSelectTool?.('select');
      return;
    }

    // Do not initiate pan on text inputs or contentEditable (Task 2.9)
    const isTextInput = target && (
      target.tagName === 'INPUT' || 
      target.tagName === 'TEXTAREA' || 
      target.isContentEditable || 
      Boolean(target.closest('[contenteditable="true"]'))
    );
    if (isTextInput) {
      return;
    }

    const ptr = e as React.PointerEvent;
    if (ptr.pointerId !== undefined) {
      pointersRef.current.set(ptr.pointerId, {
        clientX: e.clientX,
        clientY: e.clientY,
        pointerType: ptr.pointerType || 'mouse',
      });
    }

    const isPen = ptr.pointerType === 'pen';
    const isTouch = ptr.pointerType === 'touch';

    if (isTouch || isPen) {
      // 1. Stylus Barrel Button pressed -> immediate marquee selection
      const isPenBarrel = isPen && (e.button === 2 || e.button === 5 || (e.buttons & 2) !== 0);
      if (isPenBarrel && isCanvasBg) {
        e.preventDefault();
        onSelectElement(null);
        onSetEditingElement(null);
        if (onMultiSelect) onMultiSelect([]);
        onCanvasClick?.();
        selectionInitialIdsRef.current = [];
        lastDispatchedSelectedRef.current = [];
        const pos = screenToCanvas(e.clientX, e.clientY);
        const newBox = { startX: pos.x, startY: pos.y, currentX: pos.x, currentY: pos.y };
        setSelectionBox(newBox);
        selectionRef.current = newBox;
        isTouchSelectingRef.current = true;
        isPanningRef.current = false;
        setIsPanning(false);
        return;
      }

      if (pointersRef.current.size === 1 && isCanvasBg) {
        onSelectElement(null);
        onSetEditingElement(null);
        if (onMultiSelect) onMultiSelect([]);
        onCanvasClick?.();

        const now = Date.now();
        const isDoubleTap = Boolean(
          lastTouchTapRef.current &&
          (now - lastTouchTapRef.current.time < 380) &&
          (Math.hypot(e.clientX - lastTouchTapRef.current.x, e.clientY - lastTouchTapRef.current.y) < 35)
        );

        if (isDoubleTap) {
          if (touchHoldTimerRef.current) {
            clearTimeout(touchHoldTimerRef.current);
            touchHoldTimerRef.current = null;
          }
          isTouchSelectingRef.current = true;
          isPanningRef.current = false;
          setIsPanning(false);
          selectionInitialIdsRef.current = [];
          lastDispatchedSelectedRef.current = [];
          const pos = screenToCanvas(e.clientX, e.clientY);
          const newBox = { startX: pos.x, startY: pos.y, currentX: pos.x, currentY: pos.y };
          setSelectionBox(newBox);
          selectionRef.current = newBox;
          if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
            try { navigator.vibrate(25); } catch (_) {}
          }
          return;
        }

        // Set up pan start reference (stylus or finger dragging will pan the canvas)
        panStartRef.current = { x: e.clientX, y: e.clientY, startPanX: panRef.current.x, startPanY: panRef.current.y };
        touchHoldStartPosRef.current = { clientX: e.clientX, clientY: e.clientY };
        isTouchSelectingRef.current = false;

        // Long-press hold timer (350ms) to trigger marquee selection
        // 350ms gives plenty of time to swipe/drag without accidental selection,
        // while activating selection box predictably when held in place.
        const HOLD_DURATION_MS = 350;
        if (touchHoldTimerRef.current) clearTimeout(touchHoldTimerRef.current);
        touchHoldTimerRef.current = setTimeout(() => {
          touchHoldTimerRef.current = null;
          isTouchSelectingRef.current = true;
          isPanningRef.current = false;
          setIsPanning(false);
          selectionInitialIdsRef.current = [];
          lastDispatchedSelectedRef.current = [];
          const pos = screenToCanvas(e.clientX, e.clientY);
          const newBox = { startX: pos.x, startY: pos.y, currentX: pos.x, currentY: pos.y };
          setSelectionBox(newBox);
          selectionRef.current = newBox;
          if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
            try { navigator.vibrate(30); } catch (_) {}
          }
        }, HOLD_DURATION_MS);

        return;
      }

      if (pointersRef.current.size === 2) {
        if (touchHoldTimerRef.current) {
          clearTimeout(touchHoldTimerRef.current);
          touchHoldTimerRef.current = null;
        }
        isTouchSelectingRef.current = false;
        if (selectionRef.current) {
          selectionRef.current = null;
          setSelectionBox(null);
        }
        // Two fingers: Pinch-to-zoom & two-finger tap detection
        isPanningRef.current = false;
        setIsPanning(false);
        const pts = Array.from(pointersRef.current.values());
        if (containerRef.current) {
          const rect = containerRef.current.getBoundingClientRect();
          const dist = Math.hypot(pts[0].clientX - pts[1].clientX, pts[0].clientY - pts[1].clientY);
          const midX = (pts[0].clientX + pts[1].clientX) / 2 - rect.left;
          const midY = (pts[0].clientY + pts[1].clientY) / 2 - rect.top;

          const currentScale = scaleRef.current;
          const currentPan = panRef.current;
          const focalCanvasX = (midX - currentPan.x) / currentScale;
          const focalCanvasY = (midY - currentPan.y) / currentScale;

          pinchStateRef.current = {
            initialDist: dist,
            initialScale: currentScale,
            focalCanvasX,
            focalCanvasY,
          };
          twoFingerTapRef.current = {
            startTime: Date.now(),
            startX: (pts[0].clientX + pts[1].clientX) / 2,
            startY: (pts[0].clientY + pts[1].clientY) / 2,
            moved: false,
          };
        }
        return;
      }
    }

    if (isCanvasBg) {
      // 1. Middle-click or Spacebar + Left Click = PANNING
      if (e.button === 1 || e.buttons === 4 || (isSpacePressedRef.current && e.button === 0)) {
        if (!isTouchPrimary() && !isPhoneScreen() && scaleRef.current <= minScaleRef.current + 0.005) {
          return;
        }
        e.preventDefault();
        isPanningRef.current = true;
        setIsPanning(true);
        panStartRef.current = { x: e.clientX, y: e.clientY, startPanX: panRef.current.x, startPanY: panRef.current.y };
        return;
      }

      // 2. Left Click on canvas background = START SELECTION BOX
      if (e.button === 0) {
        e.preventDefault();
        const isCtrl = e.ctrlKey || e.metaKey;
        if (!isCtrl) {
          onSelectElement(null);
          onSetEditingElement(null);
          if (onMultiSelect) onMultiSelect([]);
          onCanvasClick?.();
          selectionInitialIdsRef.current = [];
          lastDispatchedSelectedRef.current = [];
        } else {
          const currentSelected = selectedIds.length > 0 ? [...selectedIds] : (selectedElementId ? [selectedElementId] : []);
          selectionInitialIdsRef.current = currentSelected;
          lastDispatchedSelectedRef.current = [...currentSelected];
        }

        const pos = screenToCanvas(e.clientX, e.clientY);
        const newBox = { startX: pos.x, startY: pos.y, currentX: pos.x, currentY: pos.y };
        setSelectionBox(newBox);
        selectionRef.current = newBox;
        return;
      }
    }
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    lastDoubleClickTimeRef.current = Date.now();
    const target = e.target as HTMLElement;
    if (target === containerRef.current || target.classList.contains('canvas-viewport') || target.classList.contains('canvas-plane') || target.classList.contains('canvas-viewport-grid')) {
      e.preventDefault();
      const pos = screenToCanvas(e.clientX, e.clientY);
      onDropTool('note', Math.round(pos.x - 20), Math.round(pos.y - 20));
    }
  };

  // The Draw overlay works in the drawing's own stroke space, placed exactly over its card.
  // Fixed when the overlay opens: a sync moving the card must not shift it under the pen.
  const drawingSetup = useMemo(() => {
    if (!drawing) return null;
    const el = drawing.element;
    let origin = { x: 0, y: 0 };
    let k = 1; // canvas units per stroke unit
    if (el) {
      const box = boxOf(el);
      let at = { x: el.x, y: el.y };
      let width = el.width;
      if (el.style?.parent_column_id || el.style?.is_unsorted) {
        // Laid out by its column or the drawer, so its own position means nothing.
        const rect = document.getElementById(`milanote-el-${el.id}`)?.getBoundingClientRect();
        if (rect && rect.width > 0) {
          at = screenToCanvas(rect.left, rect.top);
          width = rect.width / scaleRef.current;
        }
      }
      k = width / box.w;
      origin = { x: at.x - box.x * k, y: at.y - box.y * k };
    }
    const viewport: EditorViewport = {
      get: () => {
        const at = canvasToScreen(origin.x, origin.y);
        return { x: at.x, y: at.y, scale: scaleRef.current * k };
      },
      subscribe: (onChange) => {
        viewListenersRef.current.add(onChange);
        return () => { viewListenersRef.current.delete(onChange); };
      },
      panBy: (dx, dy) => {
        applyLiveView(clampPan(panRef.current.x + dx, panRef.current.y + dy, scaleRef.current, false), scaleRef.current);
        scheduleLiveCommit();
      },
      zoomBy: (factor, clientX, clientY) => {
        if (!containerRef.current) return;
        const rect = containerRef.current.getBoundingClientRect();
        const next = Math.min(MAX_SCALE, Math.max(minScaleRef.current, scaleRef.current * factor));
        applyLiveView(computeZoomPan(next, { x: clientX - rect.left, y: clientY - rect.top }, panRef.current, scaleRef.current), next);
        scheduleLiveCommit();
        triggerZoomOsd(next);
      },
      wheel: (e) => handleWheelRef.current(e),
    };
    return { strokes: decodeStrokes(el?.content?.strokes), viewport, unit: 1 / k };
  }, [drawing, applyLiveView, canvasToScreen, clampPan, computeZoomPan, scheduleLiveCommit, screenToCanvas, triggerZoomOsd]);

  const columns = useMemo(() => elements.filter((el) => el.element_type === 'column' && !el.style?.parent_column_id), [elements]);
  const rootElements = useMemo(() => elements.filter((el) => el.element_type !== 'column' && el.element_type !== 'line' && (!el.style?.parent_column_id || (el.element_type === 'comment' && Boolean(el.content?.is_pinned)))), [elements]);
  const lineElements = useMemo(() => {
    const elIdSet = new Set(elements.map((e) => e.id));
    return elements.filter((el) => {
      if (el.element_type !== 'line') return false;
      const startId = typeof el.content?.start_target_id === 'string' && el.content.start_target_id.trim().length > 0
        ? el.content.start_target_id.trim()
        : null;
      const endId = typeof el.content?.end_target_id === 'string' && el.content.end_target_id.trim().length > 0
        ? el.content.end_target_id.trim()
        : null;
      const hasStart = startId !== null;
      const hasEnd = endId !== null;

      // Standalone arrows (not connected to any element) are preserved and rendered
      if (!hasStart && !hasEnd) return true;

      // Scenario 1: 2 elements, but one or both are missing
      if (hasStart && hasEnd && (!elIdSet.has(startId) || !elIdSet.has(endId))) {
        return false;
      }

      // Scenario 2: 1 element, but that element is missing
      if (hasStart && !hasEnd && !elIdSet.has(startId)) {
        return false;
      }
      if (!hasStart && hasEnd && !elIdSet.has(endId)) {
        return false;
      }

      return true;
    });
  }, [elements]);
  const getColumnChildren = useCallback((columnId: string) => {
    const children = elements.filter((el) => el.style?.parent_column_id === columnId && el.element_type !== 'line' && !(el.element_type === 'comment' && Boolean(el.content?.is_pinned)));
    return children.sort((a, b) => {
      const orderA = a.style?.column_order !== undefined ? a.style.column_order : 9999;
      const orderB = b.style?.column_order !== undefined ? b.style.column_order : 9999;
      return orderA - orderB;
    });
  }, [elements]);

  const checkDragTargets = useCallback((clientX: number, clientY: number, elementId: string, dragGroup: any[]) => {
    if (clientX <= 75 && clientY >= window.innerHeight - 80) {
      onSetHoveringTrash(true);
    } else {
      onSetHoveringTrash(false);
    }

    let foundColId: string | null = null;
    columns.forEach((col) => {
      if (col.id === elementId) return;
      const colDiv = document.getElementById(`milanote-el-${col.id}`);
      if (colDiv) {
        const rect = colDiv.getBoundingClientRect();
        if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
          foundColId = col.id;
        }
      }
    });
    if (foundColId) {
      const colChildren = getColumnChildren(foundColId).filter(c => !dragGroup.some(g => g.id === c.id));
      let targetIdx = colChildren.length;
      for (let i = 0; i < colChildren.length; i++) {
        const childDiv = document.getElementById(`milanote-el-${colChildren[i].id}`);
        if (childDiv) {
          const rect = childDiv.getBoundingClientRect();
          const midY = rect.top + rect.height / 2;
          if (clientY < midY) {
            targetIdx = i;
            break;
          }
        }
      }
      setDropInsertIndex(targetIdx);
    } else {
      setDropInsertIndex(null);
    }
    setDragOverColumnId(foundColId);

    let foundTaskListId: string | null = null;
    const draggedEl = elements.find((x) => x.id === elementId);
    if (draggedEl && draggedEl.element_type === 'task_list') {
      elements.forEach((other) => {
        if (other.id === elementId || other.element_type !== 'task_list') return;
        const tDiv = document.getElementById(`milanote-el-${other.id}`);
        if (tDiv) {
          const rect = tDiv.getBoundingClientRect();
          if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
            foundTaskListId = other.id;
          }
        }
      });
    }
    setDragOverTaskListId(foundTaskListId);

    const unsortedBtn = document.querySelector('.unsorted-pill-btn') || document.querySelector('.mobile-unsorted-floating-pill');
    const drawerEl = document.querySelector('.unsorted-drawer');
    const quickNotesBtn = document.querySelector('.mobile-tab-btn[title="Quick notes"]') || document.querySelector('.mobile-tab-btn:nth-child(2)');
    let overUnsorted = false;
    if (unsortedBtn) {
      const uRect = unsortedBtn.getBoundingClientRect();
      if (clientX >= uRect.left && clientX <= uRect.right && clientY >= uRect.top && clientY <= uRect.bottom) {
        overUnsorted = true;
      }
    }
    if (quickNotesBtn) {
      const qRect = quickNotesBtn.getBoundingClientRect();
      if (clientX >= qRect.left && clientX <= qRect.right && clientY >= qRect.top && clientY <= qRect.bottom) {
        overUnsorted = true;
      }
    }
    if (drawerEl) {
      const dRect = drawerEl.getBoundingClientRect();
      if (clientX >= dRect.left && clientX <= dRect.right && clientY >= dRect.top && clientY <= dRect.bottom) {
        overUnsorted = true;
      }
    }
    if (overUnsorted && !isHoveringUnsorted) {
      setIsHoveringUnsorted(true);
      if (!hoverUnsortedRef.current && onOpenUnsortedDrawer) {
        hoverUnsortedRef.current = window.setTimeout(() => {
          onOpenUnsortedDrawer();
          hoverUnsortedRef.current = null;
          setIsHoveringUnsorted(false);
        }, 500);
      }
    } else if (!overUnsorted && isHoveringUnsorted) {
      setIsHoveringUnsorted(false);
      if (hoverUnsortedRef.current) {
        clearTimeout(hoverUnsortedRef.current);
        hoverUnsortedRef.current = null;
      }
    }

    let foundBoardId: string | null = null;
    const draggedBoardTargetId = draggedEl?.content?.target_board_id || draggedEl?.content?.shortcut_target_id;

    elements.forEach((other) => {
      if (other.element_type !== 'nested_board') return;
      if (other.id === elementId) return;
      if (dragGroup.some((g) => g.id === other.id)) return;

      // Column cannot be dropped into a board inside that column
      if (other.style?.parent_column_id && dragGroup.some((g) => g.id === other.style?.parent_column_id)) {
        return;
      }
      if (draggedEl?.element_type === 'column' && other.style?.parent_column_id === draggedEl.id) {
        return;
      }

      // Board cannot be dropped into itself or another instance/shortcut of the same board
      if (draggedEl?.element_type === 'nested_board') {
        const otherBoardTargetId = other.content?.target_board_id || other.content?.shortcut_target_id;
        if (draggedBoardTargetId && otherBoardTargetId && draggedBoardTargetId === otherBoardTargetId) {
          return;
        }
        if (other.content?.shortcut_target_id === draggedEl.id || draggedEl.content?.shortcut_target_id === other.id) {
          return;
        }
      }

      const bDiv = document.getElementById(`milanote-el-${other.id}`);
      if (bDiv) {
        const rect = bDiv.getBoundingClientRect();
        if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
          foundBoardId = other.content?.target_board_id || other.id;
        }
      }
    });
    if (!foundBoardId) {
      const breadcrumbs = document.querySelectorAll('[data-board-id]:not(.active)');
      breadcrumbs.forEach((bEl) => {
        const rect = bEl.getBoundingClientRect();
        if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
          const bId = bEl.getAttribute('data-board-id');
          if (bId && bId !== elementId && bId !== draggedBoardTargetId) {
            if (draggedEl?.element_type === 'column') {
              const hasChildBoard = elements.some(
                (c) => c.style?.parent_column_id === draggedEl.id && (c.id === bId || c.content?.target_board_id === bId)
              );
              if (hasChildBoard) return;
            }
            foundBoardId = bId;
          }
        }
      });
    }
    if (hoveredBoardIdRef.current !== foundBoardId) {
      hoveredBoardIdRef.current = foundBoardId;
      setHoveredBoardId(foundBoardId);
    }
    if (foundBoardId) {
      if (hoverEnterBoardRef.current?.boardId !== foundBoardId) {
        if (hoverEnterBoardRef.current?.timer) clearTimeout(hoverEnterBoardRef.current.timer);
        const targetId = foundBoardId;
        const t = setTimeout(() => {
          if (onMoveElementToBoard && dragRef.current) {
            const curPos = screenToCanvas(clientX, clientY);
            const targetX = Math.round(curPos.x - (dragRef.current.offsetX || 0));
            const targetY = Math.round(curPos.y - (dragRef.current.offsetY || 0));
            dragRef.current.startX = clientX;
            dragRef.current.startY = clientY;
            dragRef.current.dragGroup = dragRef.current.dragGroup.map(g => ({
              ...g,
              origX: targetX,
              origY: targetY
            }));
            const isBreadcrumb = !document.querySelector(`#milanote-el-${targetId}`);
            onMoveElementToBoard(elementId, targetId, targetX, targetY, isBreadcrumb, true);
          }
          onOpenBoard(targetId, true);
          hoveredBoardIdRef.current = null;
          setHoveredBoardId(null);
          hoverEnterBoardRef.current = null;
        }, 1400);
        hoverEnterBoardRef.current = { boardId: targetId, timer: t };
      }
    } else if (hoverEnterBoardRef.current) {
      if (hoverEnterBoardRef.current.timer) clearTimeout(hoverEnterBoardRef.current.timer);
      hoverEnterBoardRef.current = null;
    }
  }, [columns, getColumnChildren, elements, isHoveringUnsorted, onOpenUnsortedDrawer, onMoveElementToBoard, onOpenBoard, onSetHoveringTrash, screenToCanvas, setDropInsertIndex]);

  const ghostLayerRef = useRef<HTMLDivElement>(null);
  const [dragGhosts] = useState(createDragGhosts);
  // Every way a drag can end resets activeDragId, and this runs before the next paint.
  useLayoutEffect(() => {
    if (!activeDragId) dragGhosts.clear();
  }, [activeDragId, dragGhosts]);
  useEffect(() => () => dragGhosts.clear(), [dragGhosts]);

  const startDragRafLoop = useCallback(() => {
    if (dragRafRef.current !== null) return;

    const tick = () => {
      const drag = dragRef.current;
      if (!drag || drag.isResize || !drag.hasExceededThreshold) {
        dragRafRef.current = null;
        return;
      }

      // Direct 1:1 tracking: eliminates artificial position lag so cards feel snappy and responsive
      drag.currentDx = drag.targetDx;
      drag.currentDy = drag.targetDy;

      const isDesktop = !isTouchPrimary() && !isPhoneScreen();

      // The card leans with its speed. Speed is taken once per frame and eased by elapsed time:
      // measured per mouse event it was noisy, and the trembling angle made edges shimmer.
      if (isDesktop) {
        const now = performance.now();
        const dt = Math.min(50, Math.max(1, now - (drag.lastMoveTime ?? now - 16)));
        const vx = ((drag.clientX - (drag.lastClientX ?? drag.clientX)) / dt) * 16.67;
        drag.lastMoveTime = now;
        drag.lastClientX = drag.clientX;
        drag.smoothVx = (drag.smoothVx || 0) + (vx - (drag.smoothVx || 0)) * (1 - Math.exp(-dt / 70));
        const targetTilt = Math.max(-1.5, Math.min(1.5, drag.smoothVx * 0.08));
        drag.currentTilt = (drag.currentTilt || 0) + (targetTilt - (drag.currentTilt || 0)) * (1 - Math.exp(-dt / 70));
        if (Math.abs(targetTilt) < 0.02 && Math.abs(drag.currentTilt) < 0.02) drag.currentTilt = 0;
      } else {
        drag.currentTilt = 0;
      }
      const tiltDeg = isDesktop ? (drag.currentTilt || 0).toFixed(3) : '0';

      drag.dragGroup.forEach((item) => {
        const elDiv = document.getElementById(`milanote-el-${item.id}`);
        if (elDiv) {
          if (drag.isFromColumn && item.id === drag.elementId) {
            const cPos = screenToCanvas(drag.clientX - drag.offsetX, drag.clientY - drag.offsetY);
            item.currentX = Number(cPos.x.toFixed(1));
            item.currentY = Number(cPos.y.toFixed(1));
            elDiv.style.position = 'fixed';
            elDiv.style.left = `${drag.clientX - drag.offsetX}px`;
            elDiv.style.top = `${drag.clientY - drag.offsetY}px`;
            elDiv.style.zIndex = '999999';
            const colTransform = isDesktop
              ? `rotate(${tiltDeg}deg)`
              : 'none';
            elDiv.style.transform = colTransform;
            if (elDiv.classList.contains('column-board-row')) {
              elDiv.style.width = '240px';
            } else if (item.elementType === 'image' || isStrokeCard(item.elementType)) {
              elDiv.style.width = `${item.origWidth || 340}px`;
              elDiv.style.height = `${item.origHeight || 220}px`;
            }
          } else {
            const newX = item.origX + drag.currentDx;
            const newY = item.origY + drag.currentDy;
            item.currentX = newX;
            item.currentY = newY;
            // Not tilted: the lines follow this box, and only its copy is seen.
            elDiv.style.transform = `translate(${newX}px, ${newY}px)`;
            if (ghostLayerRef.current && elDiv.classList.contains('dragging')) {
              const p = panRef.current;
              const s = scaleRef.current;
              dragGhosts.move(ghostLayerRef.current, item.id, elDiv, newX * s + p.x, newY * s + p.y, s, Number(tiltDeg));
            }
          }
        }
      });

      checkDragTargets(drag.clientX, drag.clientY, drag.elementId, drag.dragGroup);
      if (lineElements.length > 0) redrawLines();

      if (dragRef.current) {
        dragRafRef.current = requestAnimationFrame(tick);
      } else {
        dragRafRef.current = null;
      }
    };

    dragRafRef.current = requestAnimationFrame(tick);
  }, [canvasToScreen, screenToCanvas, checkDragTargets, scale, lineElements, redrawLines, dragGhosts]);

  const handleMouseMove = useCallback((e: MouseEvent | PointerEvent) => {
    const ptr = e as PointerEvent;
    const isTouch = (ptr.pointerType === 'touch') || isTouchPrimary();
    if (isTouch && Date.now() - lastPinchEndTimeRef.current < 300) {
      return;
    }
    if (ptr.pointerId !== undefined && pointersRef.current.has(ptr.pointerId)) {
      pointersRef.current.set(ptr.pointerId, {
        clientX: e.clientX,
        clientY: e.clientY,
        pointerType: ptr.pointerType || 'mouse',
      });
    }

    // Two-finger pinch-to-zoom & two-finger pan (skips touch since onTouchMove handles it atomically)
    if (pointersRef.current.size >= 2 && pinchStateRef.current && ptr.pointerType !== 'touch' && containerRef.current) {
      const pts = Array.from(pointersRef.current.values());
      const rect = containerRef.current.getBoundingClientRect();
      const currentDist = Math.hypot(pts[0].clientX - pts[1].clientX, pts[0].clientY - pts[1].clientY);
      const currentMidX = (pts[0].clientX + pts[1].clientX) / 2 - rect.left;
      const currentMidY = (pts[0].clientY + pts[1].clientY) / 2 - rect.top;
      const { initialDist, initialScale, focalCanvasX, focalCanvasY } = pinchStateRef.current;

      if (initialDist > 0) {
        if (twoFingerTapRef.current) {
          const rawMidX = (pts[0].clientX + pts[1].clientX) / 2;
          const rawMidY = (pts[0].clientY + pts[1].clientY) / 2;
          if (Math.hypot(rawMidX - twoFingerTapRef.current.startX, rawMidY - twoFingerTapRef.current.startY) > 12 || Math.abs(currentDist - initialDist) > 15) {
            twoFingerTapRef.current.moved = true;
          }
        }
        const factor = currentDist / initialDist;
        const curMin = minScaleRef.current;
        let newScale = Math.min(3.0, Math.max(curMin, initialScale * factor));
        if (newScale <= curMin + 0.005) {
          newScale = curMin;
        }
        // Magnetic snap near 100% on pinch
        if (Math.abs(newScale - 1.0) < 0.035) {
          newScale = 1.0;
        }

        const nextPan = clampPan(currentMidX - focalCanvasX * newScale, currentMidY - focalCanvasY * newScale, newScale, false);
        applyLiveView(nextPan, newScale);
        scheduleLiveCommit(250);
        triggerZoomOsd(newScale);
      }
      return;
    }

    const isPointerRelease = (!ptr.pointerType || ptr.pointerType === 'mouse' || ptr.pointerType === 'pen') && e.buttons === 0;
    if (isPointerRelease && (selectionRef.current || dragRef.current || lineHandleDragRef.current || headerResizeRef.current || isPanning || isPanningRef.current || scrollbarDragRef.current)) {
      mouseUpRef.current(e);
      return;
    }

    // Explicit Stylus Hover Guard: If the stylus is hovering above the screen without contact
    // (e.buttons === 0 or pressure === 0), it must NEVER drag or move elements.
    if (ptr.pointerType === 'pen' && (e.buttons === 0 || (ptr.pressure !== undefined && ptr.pressure === 0 && e.buttons === 0))) {
      if (selectionRef.current || dragRef.current || lineHandleDragRef.current || headerResizeRef.current || isPanning || isPanningRef.current || scrollbarDragRef.current) {
        mouseUpRef.current(e);
      }
      return;
    }
    if (scrollbarDragRef.current) {
      const { axis, startMouse, startPan, availableTrack, maxPanTravel } = scrollbarDragRef.current;
      if (axis === 'h') {
        const mouseDelta = e.clientX - startMouse;
        const panDelta = (mouseDelta / availableTrack) * maxPanTravel;
        pendingScrollbarPanRef.current = { x: startPan - panDelta };
      } else {
        const mouseDelta = e.clientY - startMouse;
        const panDelta = (mouseDelta / availableTrack) * maxPanTravel;
        pendingScrollbarPanRef.current = { y: startPan - panDelta };
      }

      if (scrollbarRafRef.current === null) {
        scrollbarRafRef.current = requestAnimationFrame(() => {
          scrollbarRafRef.current = null;
          if (pendingScrollbarPanRef.current) {
            const p = pendingScrollbarPanRef.current;
            pendingScrollbarPanRef.current = null;
            setPan((prev) => clampPan(p.x !== undefined ? p.x : prev.x, p.y !== undefined ? p.y : prev.y));
          }
        });
      }
      return;
    }
    let currentlyPanning = isPanningRef.current || isPanning;
    if (touchHoldTimerRef.current) {
      const dist = Math.hypot(
        e.clientX - (touchHoldStartPosRef.current?.clientX || e.clientX),
        e.clientY - (touchHoldStartPosRef.current?.clientY || e.clientY)
      );
      if (dist > 10) {
        clearTimeout(touchHoldTimerRef.current);
        touchHoldTimerRef.current = null;
        isPanningRef.current = true;
        setIsPanning(true);
        currentlyPanning = true;
      }
    }
    if (currentlyPanning && panStartRef.current) {
      if (!isTouchPrimary() && !isPhoneScreen() && scaleRef.current <= minScaleRef.current + 0.005) {
        return;
      }
      const dx = e.clientX - panStartRef.current.x;
      const dy = e.clientY - panStartRef.current.y;
      applyLiveView(clampPan(panStartRef.current.startPanX + dx, panStartRef.current.startPanY + dy), scaleRef.current);
      scheduleLiveCommit(200);
      return;
    }

    if (lineHandleDragRef.current) {
      if (e.buttons === 0 && (ptr.pointerType === 'mouse' || ptr.pointerType === 'pen')) {
        mouseUpRef.current(e);
        return;
      }
      const { lineId, handle } = lineHandleDragRef.current;
      const lineEl = elements.find((x) => x.id === lineId);
      if (!lineEl) return;

      // Minimum movement threshold to distinguish tap-to-select from intentional dragging
      if (lineHandleDragRef.current.startMouseX !== undefined && lineHandleDragRef.current.startMouseY !== undefined) {
        const moveDist = Math.hypot(e.clientX - lineHandleDragRef.current.startMouseX, e.clientY - lineHandleDragRef.current.startMouseY);
        const threshold = (ptr.pointerType === 'pen' || ptr.pointerType === 'touch') ? 6 : 3;
        if (!lineHandleDragRef.current.hasExceededThreshold && moveDist < threshold) {
          return;
        }
        lineHandleDragRef.current.hasExceededThreshold = true;
      }

      const pos = screenToCanvas(e.clientX, e.clientY);
      const currentContent = (lineDragPreviewRef.current?.lineId === lineId ? lineDragPreviewRef.current.content : lineEl.content) || {};

      if (handle === 'move' && lineHandleDragRef.current.startMouseX !== undefined && lineHandleDragRef.current.startMouseY !== undefined) {
        const dx = (e.clientX - lineHandleDragRef.current.startMouseX) / scale;
        const dy = (e.clientY - lineHandleDragRef.current.startMouseY) / scale;
        
        if (lineHandleDragRef.current.connectedItems && lineHandleDragRef.current.connectedItems.length > 0) {
          lineHandleDragRef.current.connectedItems.forEach((item) => {
            const elDiv = document.getElementById(`milanote-el-${item.id}`);
            if (elDiv) {
              const newX = Math.round(item.origX + dx);
              const newY = Math.round(item.origY + dy);
              elDiv.style.transform = `translate(${newX}px, ${newY}px)`;
              elDiv.style.left = '0px';
              elDiv.style.top = '0px';
            }
          });
          setDragTick((t) => t + 1);
        }

        const newStartX = Math.round((lineHandleDragRef.current.origStartX || 0) + dx);
        const newStartY = Math.round((lineHandleDragRef.current.origStartY || 0) + dy);
        const newEndX = Math.round((lineHandleDragRef.current.origEndX || 0) + dx);
        const newEndY = Math.round((lineHandleDragRef.current.origEndY || 0) + dy);
        const nextContent = { ...lineHandleDragRef.current.origContent };
        if (!nextContent.start_target_id) {
          nextContent.start_x = newStartX;
          nextContent.start_y = newStartY;
        }
        if (!nextContent.end_target_id) {
          nextContent.end_x = newEndX;
          nextContent.end_y = newEndY;
        }
        setLineDragPreview({
          lineId,
          content: nextContent
        });
        return;
      }

      if (handle === 'middle') {
        const startP = computeLineEndpoint(lineEl, currentContent, true);
        const endP = computeLineEndpoint(lineEl, currentContent, false);
        const rawMidX = (startP.x + endP.x) / 2;
        const rawMidY = (startP.y + endP.y) / 2;
        const newOffsetX = 2 * (pos.x - rawMidX);
        const newOffsetY = 2 * (pos.y - rawMidY);
        setLineDragPreview({ lineId, content: { ...currentContent, control_offset_x: newOffsetX, control_offset_y: newOffsetY } });
      } else {
        let hitId: string | null = null;
        let hitDom: HTMLElement | null = null;
        const sortedCandidates = [...elements]
          .filter((cand) => cand.id !== lineId && cand.element_type !== 'line')
          .sort((a, b) => {
            const aInCol = Boolean(a.style?.parent_column_id) ? 0 : 1;
            const bInCol = Boolean(b.style?.parent_column_id) ? 0 : 1;
            return aInCol - bInCol;
          });

        for (const cand of sortedCandidates) {
          const dom = document.getElementById(`milanote-el-${cand.id}`);
          if (dom) {
            const rect = dom.getBoundingClientRect();
            if (e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
              hitId = cand.id;
              hitDom = dom;
              break;
            }
          }
        }

        if (hitId && hitDom) {
          const hitStateEl = elements.find((x) => x.id === hitId);
          const isBoard = hitStateEl?.element_type === 'nested_board';
          const iconDom = isBoard ? hitDom.querySelector('.board-icon-badge, .column-board-icon-box') : null;
          const r = (iconDom || hitDom).getBoundingClientRect();
          const tl = screenToCanvas(r.left, r.top);
          const br = screenToCanvas(r.right, r.bottom);
          const box = { x: tl.x, y: tl.y, width: br.x - tl.x, height: br.y - tl.y };
          setHoveredLineTarget({ elementId: hitId, box, isBoard });
          lastHoverPosRef.current = pos;
          lastHoverBoxRef.current = box;

          if (hitId !== hoveredElementIdRef.current) {
            hoveredElementIdRef.current = hitId;
            if (hoverTimerRef.current) {
              clearTimeout(hoverTimerRef.current);
              hoverTimerRef.current = null;
            }
            lineSnapModeRef.current = 'center';
            setLineSnapMode('center');
            if (!isBoard) {
              hoverTimerRef.current = window.setTimeout(() => {
              lineSnapModeRef.current = 'advanced';
              setLineSnapMode('advanced');
              if (lineHandleDragRef.current && hoveredElementIdRef.current && lastHoverPosRef.current && lastHoverBoxRef.current) {
                const { lineId: lId, handle: lHandle } = lineHandleDragRef.current;
                const p = lastHoverPosRef.current;
                const b = lastHoverBoxRef.current;
                const sps = [
                  { anchor: 'top', x: b.x + b.width / 2, y: b.y },
                  { anchor: 'bottom', x: b.x + b.width / 2, y: b.y + b.height },
                  { anchor: 'left', x: b.x, y: b.y + b.height / 2 },
                  { anchor: 'right', x: b.x + b.width, y: b.y + b.height / 2 },
                ];
                let mAnchor: string | null = null;
                let mDist = Infinity;
                for (const sp of sps) {
                  const d = Math.hypot(p.x - sp.x, p.y - sp.y);
                  if (d < 28 && d < mDist) {
                    mDist = d;
                    mAnchor = sp.anchor;
                  }
                }
                const cContent = lineDragPreviewRef.current?.content || {};
                if (mAnchor) {
                  if (lHandle === 'start') {
                    setLineDragPreview({ lineId: lId, content: { ...cContent, start_target_id: hoveredElementIdRef.current, start_anchor: mAnchor, start_x: 0, start_y: 0 } });
                  } else {
                    setLineDragPreview({ lineId: lId, content: { ...cContent, end_target_id: hoveredElementIdRef.current, end_anchor: mAnchor, end_x: 0, end_y: 0 } });
                  }
                } else {
                  const rx = Math.min(1, Math.max(0, (p.x - b.x) / (b.width || 1)));
                  const ry = Math.min(1, Math.max(0, (p.y - b.y) / (b.height || 1)));
                  if (lHandle === 'start') {
                    setLineDragPreview({ lineId: lId, content: { ...cContent, start_target_id: hoveredElementIdRef.current, start_anchor: 'custom', start_rel_x: rx, start_rel_y: ry, start_x: 0, start_y: 0 } });
                  } else {
                    setLineDragPreview({ lineId: lId, content: { ...cContent, end_target_id: hoveredElementIdRef.current, end_anchor: 'custom', end_rel_x: rx, end_rel_y: ry, end_x: 0, end_y: 0 } });
                  }
                }
              }
            }, 600);
            }
          }

          if (hitStateEl?.element_type === 'nested_board' || lineSnapModeRef.current === 'center') {
            if (handle === 'start') {
              setLineDragPreview({ lineId, content: { ...currentContent, start_target_id: hitId, start_anchor: 'center', start_x: 0, start_y: 0 } });
            } else {
              setLineDragPreview({ lineId, content: { ...currentContent, end_target_id: hitId, end_anchor: 'center', end_x: 0, end_y: 0 } });
            }
          } else {
            const snapPoints = [
              { anchor: 'top', x: box.x + box.width / 2, y: box.y },
              { anchor: 'bottom', x: box.x + box.width / 2, y: box.y + box.height },
              { anchor: 'left', x: box.x, y: box.y + box.height / 2 },
              { anchor: 'right', x: box.x + box.width, y: box.y + box.height / 2 },
            ];

            let matchedAnchor: string | null = null;
            let minDist = Infinity;
            for (const sp of snapPoints) {
              const dist = Math.hypot(pos.x - sp.x, pos.y - sp.y);
              if (dist < 28 && dist < minDist) {
                minDist = dist;
                matchedAnchor = sp.anchor;
              }
            }

            if (matchedAnchor) {
              if (handle === 'start') {
                setLineDragPreview({ lineId, content: { ...currentContent, start_target_id: hitId, start_anchor: matchedAnchor, start_x: 0, start_y: 0 } });
              } else {
                setLineDragPreview({ lineId, content: { ...currentContent, end_target_id: hitId, end_anchor: matchedAnchor, end_x: 0, end_y: 0 } });
              }
            } else {
              const relX = Math.min(1, Math.max(0, (pos.x - box.x) / (box.width || 1)));
              const relY = Math.min(1, Math.max(0, (pos.y - box.y) / (box.height || 1)));
              if (handle === 'start') {
                setLineDragPreview({ lineId, content: { ...currentContent, start_target_id: hitId, start_anchor: 'custom', start_rel_x: relX, start_rel_y: relY, start_x: 0, start_y: 0 } });
              } else {
                setLineDragPreview({ lineId, content: { ...currentContent, end_target_id: hitId, end_anchor: 'custom', end_rel_x: relX, end_rel_y: relY, end_x: 0, end_y: 0 } });
              }
            }
          }
        } else {
          if (hoveredElementIdRef.current) {
            hoveredElementIdRef.current = null;
            if (hoverTimerRef.current) {
              clearTimeout(hoverTimerRef.current);
              hoverTimerRef.current = null;
            }
            lineSnapModeRef.current = 'center';
            setLineSnapMode('center');
          }
          setHoveredLineTarget(null);
          if (handle === 'start') {
            setLineDragPreview({ lineId, content: { ...currentContent, start_target_id: null, start_anchor: 'center', start_x: pos.x - lineEl.x, start_y: pos.y - lineEl.y } });
          } else {
            setLineDragPreview({ lineId, content: { ...currentContent, end_target_id: null, end_anchor: 'center', end_x: pos.x - lineEl.x, end_y: pos.y - lineEl.y } });
          }
        }
      }
      return;
    }

    if (selectionRef.current) {
      const pos = screenToCanvas(e.clientX, e.clientY);
      const updatedBox = { ...selectionRef.current, currentX: pos.x, currentY: pos.y };
      selectionRef.current = updatedBox;
      selectionLayerRef.current.forEach((redraw) => redraw());

      const minX = Math.min(updatedBox.startX, updatedBox.currentX);
      const maxX = Math.max(updatedBox.startX, updatedBox.currentX);
      const minY = Math.min(updatedBox.startY, updatedBox.currentY);
      const maxY = Math.max(updatedBox.startY, updatedBox.currentY);

      const hitIds = new Set<string>();
      elements.forEach((el) => {
        if (el.style?.parent_column_id || el.style?.is_unsorted || el.element_type === 'line') return;
        const domEl = document.getElementById(`milanote-el-${el.id}`);
        const width = el.width || (domEl ? domEl.offsetWidth : (el.element_type === 'nested_board' ? 80 : 340));
        const height = el.height || (domEl ? domEl.offsetHeight : (el.element_type === 'nested_board' ? 100 : 60));
        const elRight = el.x + width;
        const elBottom = el.y + height;
        
        if (elRight >= minX && el.x <= maxX && elBottom >= minY && el.y <= maxY) {
          hitIds.add(el.id);
        }
      });

      const initial = selectionInitialIdsRef.current || [];
      const nextSelected: string[] = [];
      // Symmetric difference (inversion / XOR):
      // If already selected, invert to unselected when inside the box.
      // If unselected, invert to selected when inside the box.
      // If outside the box, maintain initial selection state.
      initial.forEach((id) => {
        if (!hitIds.has(id)) {
          nextSelected.push(id);
        }
      });
      hitIds.forEach((id) => {
        if (!initial.includes(id)) {
          nextSelected.push(id);
        }
      });

      const prevDispatched = lastDispatchedSelectedRef.current;
      const isSame = prevDispatched.length === nextSelected.length && prevDispatched.every((id, idx) => id === nextSelected[idx]);
      if (!isSame) {
        lastDispatchedSelectedRef.current = nextSelected;
        if (onMultiSelect) {
          onMultiSelect(nextSelected);
        } else {
          onSelectElement(nextSelected.length > 0 ? nextSelected[nextSelected.length - 1] : null);
        }
      }
      return;
    }

    if (headerResizeRef.current || headerResize) {
      const resizeData = headerResizeRef.current || headerResize;
      if (resizeData) {
        const targetEl = elements.find((x) => x.id === resizeData.tableId);
        if (targetEl && targetEl.content) {
          if (resizeData.type === 'col') {
            const dx = (e.clientX - resizeData.startX) / scale;
            const newWidth = Math.max(Math.round(resizeData.startValue + dx), 40);
            const colWidths = Array.isArray(targetEl.content.colWidths) ? [...targetEl.content.colWidths] : Array(targetEl.content.columns || 4).fill(100);
            if (colWidths[resizeData.index] !== newWidth) {
              colWidths[resizeData.index] = newWidth;
              onContentChange(targetEl.id, { ...targetEl.content, colWidths });
            }
          } else {
            const dy = (e.clientY - resizeData.startY) / scale;
            const newHeight = Math.max(Math.round(resizeData.startValue + dy), 32);
            const rowHeights = Array.isArray(targetEl.content.rowHeights) ? [...targetEl.content.rowHeights] : Array(targetEl.content.rows || 4).fill(38);
            if (rowHeights[resizeData.index] !== newHeight) {
              rowHeights[resizeData.index] = newHeight;
              onContentChange(targetEl.id, { ...targetEl.content, rowHeights });
            }
          }
        }
      }
      return;
    }

    if (dragRef.current) {
      const { elementId, startX, startY, offsetX, offsetY, isResize, resizeDirection, isFromColumn, dragGroup } = dragRef.current;
      
      const dist = Math.hypot(e.clientX - startX, e.clientY - startY);
      const isTouch = (ptr.pointerType === 'touch') || isTouchPrimary();
      const dragThreshold = isTouch ? (isFromColumn ? 20 : 14) : (isFromColumn ? 16 : 4);
      if (!dragRef.current.hasExceededThreshold && dist < dragThreshold && !isResize) {
        return;
      }

      const currentScale = scaleRef.current || scale || 1;
      const dx = (e.clientX - startX) / currentScale;
      const dy = (e.clientY - startY) / currentScale;

      if (!dragRef.current.hasExceededThreshold) {
        dragRef.current.hasExceededThreshold = true;
        dragRef.current.currentDx = dx;
        dragRef.current.currentDy = dy;
        onDragChange?.(true);
      }
      if (activeDragId !== elementId) setActiveDragId(elementId);

      if (isResize && dragGroup.length > 0) {
        const item = dragGroup[0];
        if (item.elementType === 'table') {
          const currentEl = elements.find((x) => x.id === elementId);
          if (currentEl && currentEl.content) {
            const deltaCols = Math.round(dx / 100);
            const deltaRows = resizeDirection === 'e' ? 0 : Math.round(dy / 38);

            let minCols = 1;
            let minRows = 1;
            const currentCols = currentEl.content.columns || (item as any).origCols || 4;
            const allCellIndices = new Set([
              ...Object.keys(currentEl.content.cells || {}).map(Number),
              ...Object.keys(currentEl.content.cellTypes || {}).map(Number)
            ]);
            allCellIndices.forEach((idx) => {
              if (isNaN(idx) || idx <= 0) return;
              const val = currentEl.content.cells?.[idx];
              const isCheckbox = currentEl.content.cellTypes?.[idx]?.type === 'checkbox';
              const hasText = val !== undefined && val !== null && String(val).trim() !== '';
              if (hasText || isCheckbox) {
                const c = ((idx - 1) % currentCols) + 1;
                const r = Math.floor((idx - 1) / currentCols) + 1;
                if (c > minCols) minCols = c;
                if (r > minRows) minRows = r;
              }
            });

            const newCols = Math.max((item as any).origCols + deltaCols, minCols);
            const newRows = Math.max((item as any).origRows + deltaRows, minRows);
            if (newCols !== currentEl.content.columns || newRows !== currentEl.content.rows) {
              const updatedWidths = Array.isArray(currentEl.content.colWidths) ? [...currentEl.content.colWidths] : Array((item as any).origCols).fill(100);
              while (updatedWidths.length < newCols) updatedWidths.push(100);
              const updatedHeights = Array.isArray(currentEl.content.rowHeights) ? [...currentEl.content.rowHeights] : Array((item as any).origRows).fill(38);
              while (updatedHeights.length < newRows) updatedHeights.push(38);

              let updatedCells = currentEl.content.cells;
              let updatedStyles = currentEl.content.cellStyles;
              let updatedTypes = currentEl.content.cellTypes;

              const oldCols = currentEl.content.columns || (item as any).origCols || 4;
              if (newCols !== oldCols) {
                const newCells: Record<number, any> = {};
                const newStyles: Record<number, any> = {};
                const newTypes: Record<number, any> = {};

                Object.keys(currentEl.content.cells || {}).forEach((k) => {
                  const oldIdx = parseInt(k, 10);
                  if (isNaN(oldIdx)) return;
                  const r = Math.floor((oldIdx - 1) / oldCols) + 1;
                  const c = ((oldIdx - 1) % oldCols) + 1;
                  const newIdx = (r - 1) * newCols + c;
                  newCells[newIdx] = currentEl.content.cells?.[oldIdx];
                });

                Object.keys(currentEl.content.cellStyles || {}).forEach((k) => {
                  const oldIdx = parseInt(k, 10);
                  if (isNaN(oldIdx)) return;
                  const r = Math.floor((oldIdx - 1) / oldCols) + 1;
                  const c = ((oldIdx - 1) % oldCols) + 1;
                  const newIdx = (r - 1) * newCols + c;
                  newStyles[newIdx] = currentEl.content.cellStyles?.[oldIdx];
                });

                Object.keys(currentEl.content.cellTypes || {}).forEach((k) => {
                  const oldIdx = parseInt(k, 10);
                  if (isNaN(oldIdx)) return;
                  const r = Math.floor((oldIdx - 1) / oldCols) + 1;
                  const c = ((oldIdx - 1) % oldCols) + 1;
                  const newIdx = (r - 1) * newCols + c;
                  newTypes[newIdx] = currentEl.content.cellTypes?.[oldIdx];
                });

                updatedCells = newCells;
                updatedStyles = newStyles;
                updatedTypes = newTypes;
              }

              onContentChange(elementId, { 
                ...currentEl.content, 
                columns: newCols, 
                rows: newRows, 
                colWidths: updatedWidths, 
                rowHeights: updatedHeights,
                cells: updatedCells,
                cellStyles: updatedStyles,
                cellTypes: updatedTypes,
              });
            }
          }
          return;
        }
        let newWidth = Math.max(Math.round(item.origWidth + dx), 110);
        let newHeight = Math.max(Math.round(item.origHeight + dy), 50);

        if (resizeDirection === 's') {
          newWidth = item.origWidth;
        }

        if (item.isColumn || resizeDirection === 'e' || item.elementType === 'task_list') {
          newHeight = item.origHeight;
        } else if (item.elementType === 'link') {
          if (item.isVideoLink) {
            // video
          } else {
            const bannerAspect = item.linkBannerAspect || (16 / 9);
            if (resizeDirection === 'se' && Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 10) {
              const targetBannerH = Math.max(item.origHeight - (item.linkBodyHeight || 80) + dy, 40);
              newWidth = Math.max(Math.round(targetBannerH * bannerAspect), 140);
            }
            const bannerH = Math.round(newWidth / bannerAspect);
            newHeight = bannerH + (item.linkBodyHeight || 80);
          }
        } else if (item.elementType === 'image') {
          const aspectRatio = (item as any).imageAspect || ((item.origWidth && item.origHeight && item.origHeight > 0) ? (item.origWidth / item.origHeight) : (340 / 220));
          newHeight = Math.max(Math.round(newWidth / aspectRatio), 40);
        } else if (item.elementType === 'entry') {
          const hasCover = Boolean(document.querySelector(`#milanote-el-${CSS.escape(item.id)} .gn-entry-card-cover`));
          if (hasCover) {
            // With a picture it scales like an image: the corner follows whichever way you
            // drag further, and the height follows the picture's own shape plus the text.
            if (resizeDirection === 'se') {
              const k = Math.abs(dx) >= Math.abs(dy)
                ? (item.origWidth + dx) / item.origWidth
                : (item.origHeight + dy) / Math.max(item.origHeight, 1);
              newWidth = item.origWidth * k;
            }
            newWidth = Math.min(Math.max(newWidth, 160), 1600);
            newHeight = item.origHeight;
          } else {
            // Without one it resizes freely (it never gets shorter than its text).
            newWidth = Math.max(newWidth, 140);
          }
        } else if (isStrokeCard(item.elementType)) {
          // Scale the strokes evenly. Small scribbles may stay small, unlike other cards.
          const smallest = Math.min(1, 24 / Math.max(item.origWidth, item.origHeight));
          const k = Math.max(smallest, (item.origWidth + dx) / item.origWidth, (item.origHeight + dy) / item.origHeight);
          newWidth = item.origWidth * k;
          newHeight = item.origHeight * k;
        }

        if (isBalancingCard(item.elementType)) {
          // Scales evenly, like a picture: the table or charts keep their shape.
          const kx = (item.origWidth + dx) / item.origWidth;
          const ky = (item.origHeight + dy) / Math.max(item.origHeight, 1);
          const k = resizeDirection === 's' ? ky : resizeDirection === 'e' ? kx : (Math.abs(dx) >= Math.abs(dy) ? kx : ky);
          newWidth = Math.min(Math.max(item.origWidth * k, 200), 2400);
          newHeight = item.origHeight * (newWidth / item.origWidth);
        }

        newWidth = Math.round(newWidth);
        newHeight = Math.round(newHeight);

        item.currentX = item.origX;
        item.currentY = item.origY;
        dragRef.current.liveWidth = newWidth;
        dragRef.current.liveHeight = newHeight;
        dragRef.current.targetDx = 0;
        dragRef.current.targetDy = 0;

        const elDiv = document.getElementById(`milanote-el-${elementId}`);
        const currentEl = elements.find((x) => x.id === elementId);
        const isAutoHeightEl = item.isColumn || item.elementType === 'task_list' || item.elementType === 'entry' || isBalancingCard(item.elementType) || (item.elementType === 'image' && Boolean(currentEl?.content?.show_caption));
        if (elDiv) {
          elDiv.style.transform = `translate(${Math.round(item.origX)}px, ${Math.round(item.origY)}px)`;
          elDiv.style.width = `${newWidth}px`;
          if (item.elementType === 'image') {
            const photoWrap = elDiv.querySelector('.image-photo-wrap') as HTMLElement | null;
            if (photoWrap) photoWrap.style.height = `${newHeight}px`;
          } else if (item.elementType === 'link') {
            const bannerWrap = elDiv.querySelector('.rich-link-banner-wrap') as HTMLElement | null;
            if (bannerWrap) {
              const bannerAspect = item.linkBannerAspect || (16 / 9);
              const bannerH = Math.round(newWidth / bannerAspect);
              bannerWrap.style.height = `${bannerH}px`;
              bannerWrap.style.minHeight = '0px';
              bannerWrap.style.maxHeight = 'none';
            }
          }
          if (item.elementType === 'entry') {
            const hasCover = Boolean(elDiv.querySelector('.gn-entry-card-cover'));
            elDiv.style.height = 'auto';
            elDiv.style.minHeight = hasCover ? '0px' : `${newHeight}px`;
          } else if (!isAutoHeightEl) {
            elDiv.style.height = `${newHeight}px`;
            elDiv.style.minHeight = `${newHeight}px`;
          } else {
            elDiv.style.height = 'auto';
            elDiv.style.minHeight = '0px';
          }
        }
        if (item.elementType === 'image') redrawLines();
        else setDragTick((t) => (t + 1) % 1000000);
      } else {
        dragRef.current.targetDx = dx;
        dragRef.current.targetDy = dy;
        dragRef.current.currentDx = dx;
        dragRef.current.currentDy = dy;
        dragRef.current.clientX = e.clientX;
        dragRef.current.clientY = e.clientY;
        dragRef.current.dragGroup.forEach((item) => {
          item.currentX = item.origX + dx;
          item.currentY = item.origY + dy;
        });
        startDragRafLoop();
      }
    }
  }, [isPanning, scale, screenToCanvas, canvasToScreen, elements, onMultiSelect, onSetHoveringTrash, columns, activeDragId, setLineDragPreview, computeLineEndpoint, onContentChange, headerResize, onMoveElementToBoard, onOpenBoard, isHoveringUnsorted, onOpenUnsortedDrawer, startDragRafLoop, redrawLines, clampPan, onDragChange]);

  const handleMouseUp = useCallback((e: MouseEvent | PointerEvent) => {
    const ptr = e as PointerEvent;

    if (touchHoldTimerRef.current) {
      clearTimeout(touchHoldTimerRef.current);
      touchHoldTimerRef.current = null;
    }
    if (ptr.pointerType === 'touch' || ptr.pointerType === 'pen') {
      lastTouchTapRef.current = { time: Date.now(), x: (e as any).clientX || 0, y: (e as any).clientY || 0 };
    }
    isTouchSelectingRef.current = false;

    if (ptr.pointerType === 'touch' && twoFingerTapRef.current) {
      const duration = Date.now() - twoFingerTapRef.current.startTime;
      if (!twoFingerTapRef.current.moved && duration < 450) {
        const cPos = screenToCanvas(twoFingerTapRef.current.startX, twoFingerTapRef.current.startY);
        if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
          try { navigator.vibrate(30); } catch (_) {}
        }
        const sX = twoFingerTapRef.current.startX;
        const sY = twoFingerTapRef.current.startY;
        const targetNode = document.elementFromPoint(sX, sY);
        const cardWrapper = targetNode?.closest('[id^="milanote-el-"]');
        let tappedEl: Element | null = null;
        if (cardWrapper) {
          const elId = cardWrapper.id.replace('milanote-el-', '');
          tappedEl = elements.find(el => el.id === elId) || null;
        }
        onTwoFingerTap?.(Math.round(cPos.x), Math.round(cPos.y), Math.round(sX), Math.round(sY), tappedEl);
      }
      twoFingerTapRef.current = null;
    }

    if (ptr.pointerId !== undefined) {
      pointersRef.current.delete(ptr.pointerId);
    }
    if (pointersRef.current.size < 2) {
      if (pinchStateRef.current) {
        lastPinchEndTimeRef.current = Date.now();
        pinchStateRef.current = null;
      }
    }

    if (hoverEnterBoardRef.current?.timer) {
      clearTimeout(hoverEnterBoardRef.current.timer);
      hoverEnterBoardRef.current = null;
    }
    if (hoveredBoardId) setHoveredBoardId(null);
    if (scrollbarDragRef.current) {
      scrollbarDragRef.current = null;
    }
    if (scrollbarRafRef.current !== null) {
      cancelAnimationFrame(scrollbarRafRef.current);
      scrollbarRafRef.current = null;
    }
    pendingScrollbarPanRef.current = null;
    if (dragRafRef.current !== null) {
      cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    onDragChange?.(false);

    if (lineHandleDragRef.current) {
      const distMoved = (lineHandleDragRef.current.startMouseX !== undefined && lineHandleDragRef.current.startMouseY !== undefined)
        ? Math.hypot(e.clientX - lineHandleDragRef.current.startMouseX, e.clientY - lineHandleDragRef.current.startMouseY)
        : 0;
      const isMoved = Boolean(lineHandleDragRef.current.hasExceededThreshold) || (distMoved >= 3);

      if (lineDragPreviewRef.current && isMoved) {
        onContentChange(lineDragPreviewRef.current.lineId, lineDragPreviewRef.current.content);
      }
      if (isMoved && lineHandleDragRef.current.handle === 'move' && lineHandleDragRef.current.connectedItems && lineHandleDragRef.current.connectedItems.length > 0 && lineHandleDragRef.current.startMouseX !== undefined && lineHandleDragRef.current.startMouseY !== undefined) {
        const dx = (e.clientX - lineHandleDragRef.current.startMouseX) / scale;
        const dy = (e.clientY - lineHandleDragRef.current.startMouseY) / scale;
        const updates: ElementPositionUpdate[] = lineHandleDragRef.current.connectedItems.map((item) => ({
          id: item.id,
          x: Math.round(item.origX + dx),
          y: Math.round(item.origY + dy),
          width: item.width,
          height: item.height,
          z_index: item.zIndex
        }));
        onUpdateElementPositions(updates);
      }
      if (hoverTimerRef.current) {
        clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
      }
      hoveredElementIdRef.current = null;
      lineSnapModeRef.current = 'center';
      setLineSnapMode('center');
      lineHandleDragRef.current = null;
      setLineDragPreview(null);
      setActiveLineHandleDrag(null);
      setHoveredLineTarget(null);
      return;
    }
    if (isPanning || isPanningRef.current) {
      isPanningRef.current = false;
      setIsPanning(false);
    }
    if (headerResizeRef.current || headerResize) {
      headerResizeRef.current = null;
      setHeaderResize(null);
      return;
    }
    if (selectionRef.current) {
      selectionRef.current = null;
      setSelectionBox(null);
    }
    if (dragRef.current) {
      const { startX, startY, offsetX, offsetY, isResize, resizeDirection, isFromColumn, origColumnId, dragGroup, hasExceededThreshold } = dragRef.current;
      dragOccurredRef.current = Boolean(hasExceededThreshold) || Boolean(isResize);
      
      if (!hasExceededThreshold && !isResize) {
        dragRef.current = null;
        setActiveDragId(null);
        setDragOverColumnId(null);
        setDragOverTaskListId(null);
        onDragChange?.(false);
        return;
      }

      const currentScale = scaleRef.current || scale || 1;
      const dx = (isResize || dragRef.current.targetDx === undefined) ? (e.clientX - startX) / currentScale : dragRef.current.targetDx;
      const dy = (isResize || dragRef.current.targetDy === undefined) ? (e.clientY - startY) / currentScale : dragRef.current.targetDy;

      // RESOLVED TELEPORT BUG: Only scrub transforms and fixed coordinates when dragging items OUT of columns!
      // Erasing transform on standard canvas cards destroys their translate3d coordinates and causes jumping/teleporting.
      if (isFromColumn) {
        dragGroup.forEach((item) => {
          const elDiv = document.getElementById(`milanote-el-${item.id}`);
          if (elDiv) {
            elDiv.style.position = '';
            elDiv.style.left = '';
            elDiv.style.top = '';
            elDiv.style.transform = '';
            elDiv.style.zIndex = '';
            elDiv.style.width = '';
            elDiv.style.height = '';
          }
        });
      }

      const unsortedDrawerEl = document.querySelector('.unsorted-drawer');
      const unsortedPillEl = document.querySelector('.mobile-unsorted-floating-pill');
      const quickNotesBtn = document.querySelector('.mobile-tab-btn[title="Quick notes"]') || document.querySelector('.mobile-tab-btn:nth-child(2)');
      let overUnsortedDrawer = false;
      if (unsortedDrawerEl) {
        const dRect = unsortedDrawerEl.getBoundingClientRect();
        if (e.clientX >= dRect.left && e.clientX <= dRect.right && e.clientY >= dRect.top && e.clientY <= dRect.bottom) {
          overUnsortedDrawer = true;
        }
      }
      if (unsortedPillEl) {
        const pRect = unsortedPillEl.getBoundingClientRect();
        // Hidden on desktop, where its empty box at 0,0 would match a cancelled drag.
        if (pRect.width > 0 && e.clientX >= pRect.left && e.clientX <= pRect.right && e.clientY >= pRect.top && e.clientY <= pRect.bottom) {
          overUnsortedDrawer = true;
        }
      }
      if (quickNotesBtn) {
        const qRect = quickNotesBtn.getBoundingClientRect();
        if (e.clientX >= qRect.left && e.clientX <= qRect.right && e.clientY >= qRect.top && e.clientY <= qRect.bottom) {
          overUnsortedDrawer = true;
        }
      }
      if (hoverUnsortedRef.current) {
        clearTimeout(hoverUnsortedRef.current);
        hoverUnsortedRef.current = null;
      }
      if (isHoveringUnsorted || overUnsortedDrawer) {
        setIsHoveringUnsorted(false);
        if (onMoveToUnsorted && dragGroup.length > 0) {
          dragGroup.forEach((item) => onMoveToUnsorted(item.id));
          dragRef.current = null;
          setActiveDragId(null);
          return;
        }
      }

      if (e.clientX <= 75 && e.clientY >= window.innerHeight - 80) {
        onDeleteElement(dragGroup.map((item) => item.id));
        onSetHoveringTrash(false);
        setDragOverColumnId(null);
        setDragOverTaskListId(null);
        dragRef.current = null;
        setActiveDragId(null);
        return;
      }

      if (dragOverTaskListId && !isResize && dragGroup.length === 1) {
        const sourceEl = elements.find((x) => x.id === dragGroup[0].id);
        const targetEl = elements.find((x) => x.id === dragOverTaskListId);
        if (sourceEl && targetEl && sourceEl.element_type === 'task_list' && targetEl.element_type === 'task_list') {
          const sourceItems = (sourceEl.content?.items || []) as any[];
          const targetItems = (targetEl.content?.items || []) as any[];
          onContentChange(targetEl.id, { ...targetEl.content, items: [...targetItems, ...sourceItems] });
          onDeleteElement(sourceEl.id);
          setDragOverTaskListId(null);
          dragRef.current = null;
          setActiveDragId(null);
          return;
        }
      }

      let activeTargetBoardId = hoveredBoardIdRef.current || hoveredBoardId;
      if (!activeTargetBoardId && !isResize) {
        const firstDragged = dragGroup.length > 0 ? elements.find((x) => x.id === dragGroup[0].id) : null;
        const draggedBoardTargetId = firstDragged?.content?.target_board_id || firstDragged?.content?.shortcut_target_id;

        elements.forEach((other) => {
          if (other.element_type !== 'nested_board') return;
          if (dragGroup.some(g => g.id === other.id)) return;
          if (other.style?.parent_column_id && dragGroup.some(g => g.id === other.style?.parent_column_id)) return;
          if (firstDragged?.element_type === 'column' && other.style?.parent_column_id === firstDragged.id) return;
          if (firstDragged?.element_type === 'nested_board') {
            const otherBoardTargetId = other.content?.target_board_id || other.content?.shortcut_target_id;
            if (draggedBoardTargetId && otherBoardTargetId && draggedBoardTargetId === otherBoardTargetId) return;
            if (other.content?.shortcut_target_id === firstDragged.id || firstDragged.content?.shortcut_target_id === other.id) return;
          }

          const bDiv = document.getElementById(`milanote-el-${other.id}`);
          if (bDiv) {
            const rect = bDiv.getBoundingClientRect();
            if (e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
              activeTargetBoardId = other.content?.target_board_id || other.id;
            }
          }
        });
      }
      if (activeTargetBoardId && !isResize && onMoveElementToBoard && dragGroup.length > 0) {
        if (hoverEnterBoardRef.current?.timer) clearTimeout(hoverEnterBoardRef.current.timer);
        hoverEnterBoardRef.current = null;
        const curPos = screenToCanvas(e.clientX, e.clientY);
        const targetX = Math.round(curPos.x - (dragRef.current?.offsetX || 0));
        const targetY = Math.round(curPos.y - (dragRef.current?.offsetY || 0));
        const targetBoard = activeTargetBoardId;
        const isBreadcrumb = !document.querySelector(`#milanote-el-${targetBoard}`);
        dragGroup.forEach((item) => {
          onMoveElementToBoard(item.id, targetBoard, targetX, targetY, isBreadcrumb, false);
        });
        hoveredBoardIdRef.current = null;
        setHoveredBoardId(null);
        dragRef.current = null;
        setActiveDragId(null);
        onDragChange?.(false);
        return;
      }

      if (dragOverColumnId && !isResize && dragGroup.length > 0) {
        const hasNonPinnedItems = dragGroup.some((item) => {
          const el = elements.find((x) => x.id === item.id);
          return !(el && el.element_type === 'comment' && Boolean(el.content?.is_pinned));
        });
        if (hasNonPinnedItems) {
          const targetCol = elements.find((c) => c.id === dragOverColumnId);
          const targetInnerWidth = Math.max((targetCol?.width || 340) - 24, 200);
          const updates: ElementPositionUpdate[] = [];

          const existingChildren = getColumnChildren(dragOverColumnId).filter(
            c => !dragGroup.some(g => g.id === c.id)
          );
          const insertIdx = dropInsertIndexRef.current !== null ? dropInsertIndexRef.current : existingChildren.length;
          const itemsToInsert = dragGroup
            .map(g => elements.find(x => x.id === g.id))
            .filter(el => el && el.element_type !== 'column' && !(el.element_type === 'comment' && Boolean(el.content?.is_pinned))) as Element[];

          const newOrder = [
            ...existingChildren.slice(0, insertIdx),
            ...itemsToInsert,
            ...existingChildren.slice(insertIdx)
          ];

          newOrder.forEach((itemEl, idx) => {
            const styleChanged = itemEl.style?.parent_column_id !== dragOverColumnId || itemEl.style?.column_order !== idx;
            if (styleChanged) {
              onStyleChange(itemEl.id, { ...(itemEl.style || {}), parent_column_id: dragOverColumnId, column_order: idx });
            }
            if ((itemEl.element_type === 'image' || isStrokeCard(itemEl.element_type)) && itemEl.style?.parent_column_id !== dragOverColumnId) {
              const aspect = (itemEl.width && itemEl.height && itemEl.height > 0) ? (itemEl.width / itemEl.height) : (340 / 220);
              const scaledHeight = Math.round(targetInnerWidth / aspect);
              updates.push({ id: itemEl.id, x: itemEl.x, y: itemEl.y, width: targetInnerWidth, height: scaledHeight, z_index: itemEl.z_index || 10 });
            }
          });

          if (updates.length > 0) {
            onUpdateElementPositions(updates);
          }
          setDragOverColumnId(null);
          setDropInsertIndex(null);
          dragRef.current = null;
          setActiveDragId(null);
          onSetHoveringTrash(false);
          onDragChange?.(false);
          return;
        }
      }

      if (isResize && dragGroup.length > 0) {
        const item = dragGroup[0];
        if (item.elementType === 'table') {
          dragRef.current = null;
          setActiveDragId(null);
          onDragChange?.(false);
          return;
        }
        let newWidth = dragRef.current.liveWidth !== undefined
          ? dragRef.current.liveWidth
          : Math.max(Math.round(item.origWidth + dx), 110);
        let newHeight = dragRef.current.liveHeight !== undefined
          ? dragRef.current.liveHeight
          : Math.max(Math.round(item.origHeight + dy), 50);

        if (resizeDirection === 's') {
          newWidth = item.origWidth;
        }

        if (item.isColumn || resizeDirection === 'e' || item.elementType === 'task_list') {
          newHeight = item.origHeight;
        } else if (item.elementType === 'link') {
          if (item.isVideoLink) {
            const finalDom = document.getElementById(`milanote-el-${item.id}`);
            newHeight = finalDom ? finalDom.offsetHeight : item.origHeight;
          } else {
            const bannerAspect = item.linkBannerAspect || (16 / 9);
            const bannerH = Math.round(newWidth / bannerAspect);
            newHeight = bannerH + (item.linkBodyHeight || 80);
          }
        } else if (item.elementType === 'image') {
          const aspect = (item as any).imageAspect || ((item.origWidth && item.origHeight && item.origHeight > 0) ? (item.origWidth / item.origHeight) : (340 / 220));
          newHeight = Math.max(Math.round(newWidth / aspect), 40);
        } else if (isStrokeCard(item.elementType)) {
          newWidth = dragRef.current.liveWidth ?? item.origWidth;
          newHeight = dragRef.current.liveHeight ?? item.origHeight;
        } else if (item.elementType === 'entry') {
          // Store what is on screen. Without a picture the height is the one you chose
          // (kept as a minimum), with one it follows the picture.
          const finalDom = document.getElementById(`milanote-el-${item.id}`);
          const hasCover = Boolean(finalDom?.querySelector('.gn-entry-card-cover'));
          newHeight = finalDom ? Math.max(finalDom.offsetHeight, hasCover ? 0 : newHeight) : newHeight;
          const entryEl = elements.find(x => x.id === item.id);
          onStyleChange(item.id, { ...(entryEl?.style || {}), is_custom_size: !hasCover });
        }

        if (isBalancingCard(item.elementType)) {
          newWidth = dragRef.current.liveWidth ?? item.origWidth;
          const finalDom = document.getElementById(`milanote-el-${item.id}`);
          newHeight = finalDom ? finalDom.offsetHeight : newHeight;
        }

        const updates: ElementPositionUpdate[] = [{ id: item.id, x: item.origX, y: item.origY, width: newWidth, height: newHeight, z_index: item.zIndex }];

        if (item.elementType === 'note') {
          const noteEl = elements.find(x => x.id === item.id);
          onStyleChange(item.id, { ...(noteEl?.style || {}), is_custom_height: true });
        } else if (item.elementType === 'link') {
          const linkEl = elements.find(x => x.id === item.id);
          onStyleChange(item.id, { ...(linkEl?.style || {}), is_custom_size: true });
        }

        if (item.isColumn) {
          const childElements = elements.filter(c => c.style?.parent_column_id === item.id);
          const newInnerWidth = Math.max(newWidth - 24, 200);
          childElements.forEach(child => {
            if (child.element_type === 'image' || isStrokeCard(child.element_type)) {
              const childAspect = (child.width && child.height && child.height > 0) ? (child.width / child.height) : (340 / 220);
              const scaledHeight = Math.round(newInnerWidth / childAspect);
              updates.push({ id: child.id, x: child.x, y: child.y, width: newInnerWidth, height: scaledHeight, z_index: child.z_index || 10 });
            } else {
              updates.push({ id: child.id, x: child.x, y: child.y, width: newInnerWidth, height: child.height || 60, z_index: child.z_index || 10 });
            }
          });
        }

        onUpdateElementPositions(updates);
        const elDiv = document.getElementById(`milanote-el-${item.id}`);
        const currentEl = elements.find((x) => x.id === item.id);
        const isAutoHeightEl = item.isColumn || item.elementType === 'task_list' || item.elementType === 'entry' || isBalancingCard(item.elementType) || (item.elementType === 'image' && Boolean(currentEl?.content?.show_caption));
        if (elDiv) {
          elDiv.style.transform = `translate(${Math.round(item.origX)}px, ${Math.round(item.origY)}px)`;
          elDiv.style.width = `${newWidth}px`;
          if (!isAutoHeightEl) {
            elDiv.style.height = `${newHeight}px`;
            elDiv.style.minHeight = `${newHeight}px`;
          }
        }
      } else if (isFromColumn && dragGroup.length > 0 && dragOverColumnId !== origColumnId) {
        const item = dragGroup[0];
        const el = elements.find((x) => x.id === item.id);
        const isBoard = el?.element_type === 'nested_board';
        const isImage = el?.element_type === 'image' || isStrokeCard(el?.element_type);
        const targetWidth = isBoard ? 80 : (isImage ? (el?.width || 340) : 340);
        const targetHeight = isBoard ? 100 : (isImage ? (el?.height || 220) : 60);
        
        const pos = screenToCanvas(e.clientX - (isBoard ? 40 : offsetX), e.clientY - (isBoard ? 35 : offsetY));
        const dropX = Math.round(pos.x);
        const dropY = Math.round(pos.y);
        
        if (el) {
          onStyleChange(item.id, { ...(el.style || {}), parent_column_id: null });
          onUpdateElementPositions([{ id: item.id, x: dropX, y: dropY, width: targetWidth, height: targetHeight, z_index: item.zIndex + 10 }]);
        }
      } else {
        const isDesktop = !isTouchPrimary() && !isPhoneScreen();
        const updates: ElementPositionUpdate[] = dragGroup.map((item) => ({
          id: item.id,
          x: Math.round(item.origX + dx),
          y: Math.round(item.origY + dy),
          width: item.origWidth,
          height: item.origHeight,
          z_index: item.zIndex + 1,
        }));
        onUpdateElementPositions(updates);

        dragGroup.forEach((item) => {
          const elDiv = document.getElementById(`milanote-el-${item.id}`);
          if (elDiv) {
            elDiv.classList.remove('drag-settle-animation');
            elDiv.style.transform = `translate(${Math.round(item.origX + dx)}px, ${Math.round(item.origY + dy)}px)`;
          }
        });
      }

      setDragOverColumnId(null);
      dragRef.current = null;
      setActiveDragId(null);
      onSetHoveringTrash(false);
      onDragChange?.(false);
      setDragTick((t) => (t + 1) % 1000000);
    }
  }, [isPanning, scale, elements, onUpdateElementPositions, onDeleteElement, onSetHoveringTrash, screenToCanvas, onStyleChange, dragOverColumnId, headerResize, onMoveElementToBoard, hoveredBoardId, onOpenBoard, isHoveringUnsorted, onMoveToUnsorted, onDragChange]);

  useEffect(() => {
    mouseUpRef.current = handleMouseUp;
  }, [handleMouseUp]);

  useEffect(() => {
    const handleWindowPointerDownCapture = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || e.pointerType === 'pen') {
        lastTouchTimeRef.current = Date.now();
        pointersRef.current.set(e.pointerId, {
          clientX: e.clientX,
          clientY: e.clientY,
          pointerType: e.pointerType,
        });
        if (pointersRef.current.size >= 2) {
          if (dragRef.current) {
            dragRef.current = null;
            setActiveDragId(null);
            setDragOverColumnId(null);
            setDragOverTaskListId(null);
            onDragChange?.(false);
          }
          if (selectionRef.current) {
            selectionRef.current = null;
            setSelectionBox(null);
          }
          isPanningRef.current = false;
          setIsPanning(false);
        }
      }
    };

    window.addEventListener('pointerdown', handleWindowPointerDownCapture as any, { capture: true });
    window.addEventListener('pointermove', handleMouseMove as any);
    window.addEventListener('pointerup', handleMouseUp as any, { capture: true });
    window.addEventListener('pointercancel', handleMouseUp as any, { capture: true });
    window.addEventListener('blur', handleMouseUp as any);
    return () => {
      window.removeEventListener('pointerdown', handleWindowPointerDownCapture as any, { capture: true } as any);
      window.removeEventListener('pointermove', handleMouseMove as any);
      window.removeEventListener('pointerup', handleMouseUp as any, { capture: true } as any);
      window.removeEventListener('pointercancel', handleMouseUp as any, { capture: true } as any);
      window.removeEventListener('blur', handleMouseUp as any);
      if (dragRafRef.current !== null) {
        cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      if (scrollbarRafRef.current !== null) {
        cancelAnimationFrame(scrollbarRafRef.current);
        scrollbarRafRef.current = null;
      }
    };
  }, [handleMouseMove, handleMouseUp, onDragChange]);

  // Native non-passive touch listeners for silky-smooth multi-touch pinch zoom & pan on mobile/tablets
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length >= 2 && containerRef.current) {
        e.preventDefault();

        // Cancel any active drag or selection
        if (dragRef.current) {
          dragRef.current = null;
          setActiveDragId(null);
          setDragOverColumnId(null);
          setDragOverTaskListId(null);
          onDragChange?.(false);
        }
        if (selectionRef.current) {
          selectionRef.current = null;
          setSelectionBox(null);
        }
        if (lineHandleDragRef.current) {
          lineHandleDragRef.current = null;
          setActiveLineHandleDrag(null);
          setLineDragPreview(null);
        }
        if (headerResizeRef.current) {
          headerResizeRef.current = null;
          setHeaderResize(null);
        }
        stopViewAnimations();
        setIsPanning(false);

        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const rect = containerRef.current.getBoundingClientRect();
        const dist = Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY);
        const midX = (t0.clientX + t1.clientX) / 2 - rect.left;
        const midY = (t0.clientY + t1.clientY) / 2 - rect.top;

        const currentScale = scaleRef.current;
        const currentPan = panRef.current;
        const focalCanvasX = (midX - currentPan.x) / currentScale;
        const focalCanvasY = (midY - currentPan.y) / currentScale;

        pinchStateRef.current = {
          initialDist: dist,
          initialScale: currentScale,
          focalCanvasX,
          focalCanvasY,
        };

        twoFingerTapRef.current = {
          startTime: Date.now(),
          startX: (t0.clientX + t1.clientX) / 2,
          startY: (t0.clientY + t1.clientY) / 2,
          moved: false,
        };
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (dragRef.current || selectionRef.current || isPanning || isPanningRef.current || isTouchSelectingRef.current || lineHandleDragRef.current || scrollbarDragRef.current) {
        if (e.cancelable) e.preventDefault();
      }
      if (e.touches.length >= 2 && pinchStateRef.current && containerRef.current) {
        if (e.cancelable) e.preventDefault();

        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const rect = containerRef.current.getBoundingClientRect();
        const currentDist = Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY);
        const currentMidX = (t0.clientX + t1.clientX) / 2 - rect.left;
        const currentMidY = (t0.clientY + t1.clientY) / 2 - rect.top;
        const { initialDist, initialScale, focalCanvasX, focalCanvasY } = pinchStateRef.current;

        if (initialDist > 0) {
          if (twoFingerTapRef.current) {
            const rawMidX = (t0.clientX + t1.clientX) / 2;
            const rawMidY = (t0.clientY + t1.clientY) / 2;
            if (
              Math.hypot(rawMidX - twoFingerTapRef.current.startX, rawMidY - twoFingerTapRef.current.startY) > 12 ||
              Math.abs(currentDist - initialDist) > 15
            ) {
              twoFingerTapRef.current.moved = true;
            }
          }

          const factor = currentDist / initialDist;
          const curMin = minScaleRef.current;
          let newScale = Math.min(3.0, Math.max(curMin, initialScale * factor));
          if (newScale <= curMin + 0.005) {
            newScale = curMin;
          }
          // Magnetic snap near 100% on pinch
          if (Math.abs(newScale - 1.0) < 0.035) {
            newScale = 1.0;
          }

          // Exact focal pan: the canvas point (focalCanvasX, focalCanvasY) remains locked
          // right under (currentMidX, currentMidY) throughout pinch in and pinch out!
          const nextPan = clampPan(currentMidX - focalCanvasX * newScale, currentMidY - focalCanvasY * newScale, newScale, false);
          applyLiveView(nextPan, newScale);
          scheduleLiveCommit(250);
          triggerZoomOsd(newScale);
        }
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (twoFingerTapRef.current) {
        const duration = Date.now() - twoFingerTapRef.current.startTime;
        if (!twoFingerTapRef.current.moved && duration < 450) {
          const cPos = screenToCanvas(twoFingerTapRef.current.startX, twoFingerTapRef.current.startY);
          if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
            try { navigator.vibrate(30); } catch (_) {}
          }
          const sX = twoFingerTapRef.current.startX;
          const sY = twoFingerTapRef.current.startY;
          const targetNode = document.elementFromPoint(sX, sY);
          const cardWrapper = targetNode?.closest('[id^="milanote-el-"]');
          let tappedEl: Element | null = null;
          if (cardWrapper) {
            const elId = cardWrapper.id.replace('milanote-el-', '');
            tappedEl = elements.find(el => el.id === elId) || null;
          }
          onTwoFingerTap?.(Math.round(cPos.x), Math.round(cPos.y), Math.round(sX), Math.round(sY), tappedEl);
        }
        twoFingerTapRef.current = null;
      }

      if (e.touches.length < 2) {
        if (pinchStateRef.current) {
          lastPinchEndTimeRef.current = Date.now();
          pinchStateRef.current = null;
          commitLiveView();
        }
      }
    };

    container.addEventListener('touchstart', onTouchStart, { passive: false });
    container.addEventListener('touchmove', onTouchMove, { passive: false });
    container.addEventListener('touchend', onTouchEnd, { passive: false });
    container.addEventListener('touchcancel', onTouchEnd, { passive: false });

    return () => {
      container.removeEventListener('touchstart', onTouchStart);
      container.removeEventListener('touchmove', onTouchMove);
      container.removeEventListener('touchend', onTouchEnd);
      container.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [clampPan, onSetScale, onDragChange, screenToCanvas, onTwoFingerTap, applyLiveView, scheduleLiveCommit, commitLiveView, stopViewAnimations]);

  // Task 2.9: Soft Keyboard / VisualViewport handling for mobile text editing
  useEffect(() => {
    if (!editingElementId) return;

    const scrollIntoVisualView = () => {
      const dom = document.getElementById(`milanote-el-${editingElementId}`);
      if (!dom) return;

      const vv = typeof window !== 'undefined' ? window.visualViewport : null;
      const vh = vv ? vv.height : window.innerHeight;
      const vy = vv ? (vv.offsetTop || 0) : 0;
      const rect = dom.getBoundingClientRect();

      const bottomLimit = vy + vh - 20;
      const topLimit = vy + 50;

      if (rect.bottom > bottomLimit || rect.top < topLimit) {
        const desiredTop = vy + Math.max(70, Math.floor(vh * 0.22));
        const dy = desiredTop - rect.top;
        setPan((prev) => clampPan(prev.x, prev.y + dy));
      }
    };

    scrollIntoVisualView();
    const t1 = setTimeout(scrollIntoVisualView, 120);
    const t2 = setTimeout(scrollIntoVisualView, 320);

    const handleResize = () => {
      scrollIntoVisualView();
    };

    if (typeof window !== 'undefined' && window.visualViewport) {
      window.visualViewport.addEventListener('resize', handleResize);
      window.visualViewport.addEventListener('scroll', handleResize);
    }

    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      if (typeof window !== 'undefined' && window.visualViewport) {
        window.visualViewport.removeEventListener('resize', handleResize);
        window.visualViewport.removeEventListener('scroll', handleResize);
      }
    };
  }, [editingElementId, clampPan]);

  const handleQuickConnectStart = async (e: React.MouseEvent, el: Element) => {
    e.stopPropagation();
    e.preventDefault();
    if (onCreateQuickLine) {
      const newLineId = await onCreateQuickLine(el.id);
      if (newLineId) {
        lineHandleDragRef.current = {
          lineId: newLineId,
          handle: 'end',
          startMouseX: e.clientX,
          startMouseY: e.clientY,
          hasExceededThreshold: true,
        };
        setActiveLineHandleDrag(newLineId);
      }
    }
  };

  const handleElementMouseDown = (e: React.MouseEvent | React.PointerEvent, element: Element, isResize = false, resizeDirection?: 'se' | 'e' | 's', isFromColumn = false) => {
    e.stopPropagation();

    const isTouch = (e as any).pointerType === 'touch' || ('touches' in e && (e as any).touches?.length > 0) || isTouchPrimary();
    if (isTouch) {
      lastTouchTimeRef.current = Date.now();
      if (
        Date.now() - lastPinchEndTimeRef.current < 300 ||
        pinchStateRef.current ||
        pointersRef.current.size >= 2
      ) {
        return;
      }
    }

    if (element.element_type === 'task_list' && isResize) return;
    if (element.style?.is_locked && !isResize) return;

    // Deduplicate pointerdown and mousedown
    const now = Date.now();
    if (e.type === 'mousedown' && lastElementPointerDownTimeRef.current.id === element.id && now - lastElementPointerDownTimeRef.current.time < 300) {
      return;
    }
    if (e.type === 'pointerdown') {
      lastElementPointerDownTimeRef.current = { id: element.id, time: now };
    }

    // Spacebar + Left click for panning (works over cards, notes, columns, lines)
    if (isSpacePressedRef.current && e.button === 0) {
      if (!isTouchPrimary() && !isPhoneScreen() && scaleRef.current <= minScaleRef.current + 0.005) return;
      e.preventDefault();
      isPanningRef.current = true;
      setIsPanning(true);
      panStartRef.current = { x: e.clientX, y: e.clientY, startPanX: panRef.current.x, startPanY: panRef.current.y };
      return;
    }

    // Middle-click also pans from anywhere
    if (e.button === 1 || e.buttons === 4) {
      if (!isTouchPrimary() && !isPhoneScreen() && scaleRef.current <= minScaleRef.current + 0.005) return;
      e.preventDefault();
      isPanningRef.current = true;
      setIsPanning(true);
      panStartRef.current = { x: e.clientX, y: e.clientY, startPanX: panRef.current.x, startPanY: panRef.current.y };
      return;
    }

    // Tap-to-place onto column or board container (Task 2.8)
    if (activeTool && activeTool !== 'select') {
      const colId = element.element_type === 'column' ? element.id : (element.style?.parent_column_id || undefined);
      const canvasPos = screenToCanvas(e.clientX, e.clientY);
      onDropTool(activeTool, Math.round(canvasPos.x), Math.round(canvasPos.y), colId);
      onSelectTool?.('select');
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try { navigator.vibrate(25); } catch (_) {}
      }
      return;
    }

    const target = e.target as HTMLElement;
    const isReadOnlyInput = (target.tagName === 'INPUT' && (target as HTMLInputElement).readOnly) || 
                            (target.tagName === 'TEXTAREA' && (target as HTMLTextAreaElement).readOnly);

    const isTextInput = !isReadOnlyInput && target && (
      target.tagName === 'INPUT' || 
      target.tagName === 'TEXTAREA' || 
      target.isContentEditable || 
      Boolean(target.closest('[contenteditable="true"]'))
    );

    // Touch Multi-select mode toggle (Task 2.10)
    if (isTouchMultiSelectMode && !isResize && !isTextInput) {
      const currentSelected = selectedIds.length > 0 ? [...selectedIds] : (selectedElementId ? [selectedElementId] : []);
      const index = currentSelected.indexOf(element.id);
      let nextSelected: string[];
      if (index >= 0) {
        nextSelected = currentSelected.filter((id) => id !== element.id);
      } else {
        nextSelected = [...currentSelected, element.id];
      }
      if (onMultiSelect) {
        onMultiSelect(nextSelected);
      } else {
        onSelectElement(nextSelected[nextSelected.length - 1] || null);
      }
      if (editingElementId) onSetEditingElement(null);
      return;
    }

    // RESOLVED REQUIREMENT: Ctrl+Click (and Cmd+Click) multi-selection toggle & inverse logic!
    if ((e.ctrlKey || e.metaKey) && !isResize) {
      e.preventDefault();
      e.stopPropagation();
      const currentSelected = selectedIds.length > 0 ? [...selectedIds] : (selectedElementId ? [selectedElementId] : []);
      const index = currentSelected.indexOf(element.id);
      let nextSelected: string[];
      if (index >= 0) {
        nextSelected = currentSelected.filter((id) => id !== element.id);
      } else {
        nextSelected = [...currentSelected, element.id];
      }
      if (onMultiSelect) {
        onMultiSelect(nextSelected);
      } else {
        onSelectElement(nextSelected.length > 0 ? nextSelected[nextSelected.length - 1] : null);
      }
      if (editingElementId) onSetEditingElement(null);
      return;
    }

    if (!isResize && isTextInput) {
      if (selectedElementId !== element.id && !selectedIds.includes(element.id)) {
        onSelectElement(element.id);
      }
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const offsetX = e.clientX - rect.left;
    const offsetY = e.clientY - rect.top;

    dragOccurredRef.current = false;

    const wasAlreadySelected = selectedElementId === element.id || selectedIds.includes(element.id);
    elementSelectedAtPointerDownRef.current = wasAlreadySelected;

    if (!isResize) {
      if (!selectedIds.includes(element.id) || selectedIds.length <= 1) {
        onSelectElement(element.id);
        if (onMultiSelect) onMultiSelect([element.id]);
      }
      if (editingElementId && editingElementId !== element.id) {
        onSetEditingElement(null);
      }
    } else {
      if (selectedElementId !== element.id) {
        onSelectElement(element.id);
        if (onMultiSelect) onMultiSelect([element.id]);
      }
    }

    let groupToDrag = [element.id];
    if (selectedIds.includes(element.id) && selectedIds.length > 1 && !isResize) {
      groupToDrag = [...selectedIds];
    }

    if (!isResize) {
      const pinnedChildIds = elements
        .filter((c) => c.element_type === 'comment' && c.content?.is_pinned && groupToDrag.includes(c.content?.pin_target_id))
        .map((c) => c.id);
      for (const cid of pinnedChildIds) {
        if (!groupToDrag.includes(cid)) groupToDrag.push(cid);
      }
    }

    const dragGroup = groupToDrag.map((id) => {
      const found = elements.find((x) => x.id === id) || element;
      const isBoard = found.element_type === 'nested_board';
      const domEl = document.getElementById(`milanote-el-${found.id}`);
      const isRichLink = found.element_type === 'link' && Boolean(found.content?.url && found.content.url.trim().length > 0);
      const isNote = found.element_type === 'note';
      const measuredWidth = found.width || (domEl ? domEl.offsetWidth : (isBoard ? 80 : 340));
      const measuredHeight = (isNote && !found.style?.is_custom_height && domEl)
        ? domEl.offsetHeight
        : (found.height || (domEl ? domEl.offsetHeight : (isBoard ? 100 : 60)));

      const imgTag = domEl?.querySelector('img') as HTMLImageElement | null;
      let imageAspect: number | undefined = undefined;
      if (found.element_type === 'image') {
        if (found.width && found.height && found.height > 0) {
          imageAspect = found.width / found.height;
        } else if (imgTag && imgTag.naturalWidth && imgTag.naturalHeight) {
          imageAspect = imgTag.naturalWidth / imgTag.naturalHeight;
        } else if (measuredWidth && measuredHeight && measuredHeight > 0) {
          imageAspect = measuredWidth / measuredHeight;
        } else {
          imageAspect = 340 / 220;
        }
      }

      let linkBannerAspect: number | undefined = undefined;
      let linkBodyHeight = 0;
      if (found.element_type === 'link') {
        const linkImg = domEl?.querySelector('.rich-link-banner-wrap img') as HTMLImageElement | null;
        if (linkImg && linkImg.naturalWidth && linkImg.naturalHeight) {
          linkBannerAspect = linkImg.naturalWidth / linkImg.naturalHeight;
        } else if (linkImg && linkImg.offsetWidth && linkImg.offsetHeight) {
          linkBannerAspect = linkImg.offsetWidth / linkImg.offsetHeight;
        } else {
          linkBannerAspect = 16 / 9;
        }
        const bodyEl = domEl?.querySelector('.rich-link-body') as HTMLElement | null;
        const captionEl = domEl?.querySelector('.link-caption-wrapper') as HTMLElement | null;
        linkBodyHeight = (bodyEl ? bodyEl.offsetHeight : 80) + (captionEl ? captionEl.offsetHeight : 0);
      }

      return {
        id: found.id,
        origX: found.x,
        origY: found.y,
        origWidth: isResize ? measuredWidth : (found.width || (isBoard ? 80 : 340)),
        origHeight: isResize ? measuredHeight : (isRichLink ? measuredHeight : (found.height || (isBoard ? 100 : 60))),
        zIndex: found.z_index || 10,
        isColumn: found.element_type === 'column',
        isFromColumn: Boolean(found.style?.parent_column_id),
        elementType: found.element_type,
        origCols: found.content?.columns || 4,
        origRows: found.content?.rows || 4,
        isVideoLink: Boolean(found.element_type === 'link' && found.content?.url && (found.content.url.match(/youtube\.com|youtu\.be|vimeo|mp4|twitch/i))),
        imageAspect,
        linkBannerAspect,
        linkBodyHeight,
      };
    });

    const firstResizeItem = dragGroup[0];
    dragRef.current = {
      elementId: element.id,
      startX: e.clientX,
      startY: e.clientY,
      offsetX,
      offsetY,
      isResize,
      resizeDirection,
      isFromColumn,
      origColumnId: element.style?.parent_column_id || null,
      hasExceededThreshold: false,
      targetDx: 0,
      targetDy: 0,
      currentDx: 0,
      currentDy: 0,
      currentTilt: 0,
      smoothVx: 0,
      lastMoveTime: performance.now(),
      lastClientX: e.clientX,
      clientX: e.clientX,
      clientY: e.clientY,
      liveWidth: isResize && firstResizeItem ? firstResizeItem.origWidth : undefined,
      liveHeight: isResize && firstResizeItem ? firstResizeItem.origHeight : undefined,
      dragGroup,
    };

    if (isResize) {
      setActiveDragId(element.id);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';

    let foundBoardId: string | null = null;
    elements.forEach((other) => {
      if (other.element_type !== 'nested_board') return;
      const bDiv = document.getElementById(`milanote-el-${other.id}`);
      if (bDiv) {
        const rect = bDiv.getBoundingClientRect();
        if (e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
          foundBoardId = other.id;
        }
      }
    });
    setHoveredBoardId(foundBoardId);
    if (foundBoardId) {
      if (hoverEnterBoardRef.current?.boardId !== foundBoardId) {
        if (hoverEnterBoardRef.current?.timer) clearTimeout(hoverEnterBoardRef.current.timer);
        const targetId = foundBoardId;
        const t = setTimeout(() => {
          onOpenBoard(targetId, true);
          setHoveredBoardId(null);
          hoverEnterBoardRef.current = null;
        }, 1400);
        hoverEnterBoardRef.current = { boardId: targetId, timer: t };
      }
    } else if (hoverEnterBoardRef.current) {
      if (hoverEnterBoardRef.current.timer) clearTimeout(hoverEnterBoardRef.current.timer);
      hoverEnterBoardRef.current = null;
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    if (hoverEnterBoardRef.current?.timer) {
      clearTimeout(hoverEnterBoardRef.current.timer);
      hoverEnterBoardRef.current = null;
    }
    let targetBoardId: string | undefined = hoveredBoardIdRef.current || hoveredBoardId || undefined;
    if (!targetBoardId) {
      elements.forEach((other) => {
        if (other.element_type !== 'nested_board') return;
        const bDiv = document.getElementById(`milanote-el-${other.id}`);
        if (bDiv) {
          const rect = bDiv.getBoundingClientRect();
          if (e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
            targetBoardId = other.content?.target_board_id || other.id;
          }
        }
      });
    }
    setHoveredBoardId(null);
    hoveredBoardIdRef.current = null;

    const toolId = e.dataTransfer.getData('application/milanote-tool') as ToolType || (window as any).__MILANOTE_DRAGGED_TOOL__;
    if (!toolId) return;

    const canvasPos = screenToCanvas(e.clientX, e.clientY);
    const offset = toolId === 'nested_board' ? 40 : 20;
    onDropTool(toolId, Math.round(canvasPos.x - offset), Math.round(canvasPos.y - offset), undefined, false, targetBoardId);
  };

  const handleColumnDrop = (e: React.DragEvent, columnId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverColumnId(null);

    const toolId = e.dataTransfer.getData('application/milanote-tool') as ToolType || (window as any).__MILANOTE_DRAGGED_TOOL__;
    if (!toolId) return;

    const canvasPos = screenToCanvas(e.clientX, e.clientY);
    onDropTool(toolId, Math.round(canvasPos.x), Math.round(canvasPos.y), columnId);
  };

  const handleDetachOrMergeTask = useCallback((sourceElId: string, item: any, clientX: number, clientY: number) => {
    const sourceEl = elements.find((x) => x.id === sourceElId);
    if (!sourceEl || !sourceEl.content) return;

    let targetTaskList: Element | null = null;
    for (let i = 0; i < elements.length; i++) {
      const cand = elements[i];
      if (cand.id === sourceElId || cand.element_type !== 'task_list') continue;
      const tDiv = document.getElementById(`milanote-el-${cand.id}`);
      if (tDiv) {
        const rect = tDiv.getBoundingClientRect();
        if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
          targetTaskList = cand;
          break;
        }
      }
    }

    const updatedSourceItems = (sourceEl.content.items || []).filter((i: any) => i.id !== item.id);
    if (updatedSourceItems.length === 0 && onDeleteElement) {
      onDeleteElement(sourceElId);
    } else {
      onContentChange(sourceElId, { ...sourceEl.content, items: updatedSourceItems });
    }

    if (targetTaskList) {
      const targetItems = (targetTaskList.content?.items || []) as any[];
      onContentChange(targetTaskList.id, { ...targetTaskList.content, items: [...targetItems, item] });
    } else {
      onSelectElement(null);
      if (onMultiSelect) onMultiSelect([]);
      const canvasPos = screenToCanvas(clientX, clientY);
      let foundColId: string | undefined = undefined;
      for (let j = 0; j < columns.length; j++) {
        const col = columns[j];
        const colDiv = document.getElementById(`milanote-el-${col.id}`);
        if (colDiv) {
          const rect = colDiv.getBoundingClientRect();
          if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
            foundColId = col.id;
            break;
          }
        }
      }
      onCreateTaskListFromItem(Math.round(canvasPos.x - 170), Math.round(canvasPos.y - 20), item, foundColId);
    }
  }, [elements, onContentChange, screenToCanvas, columns, onCreateTaskListFromItem, onSelectElement, onMultiSelect, onDeleteElement]);

  const handleLineMouseDown = (evt: React.MouseEvent | React.PointerEvent, el: Element) => {
    if (isSpacePressedRef.current && evt.button === 0) {
      if (!isTouchPrimary() && !isPhoneScreen() && scaleRef.current <= minScaleRef.current + 0.005) return;
      evt.preventDefault();
      evt.stopPropagation();
      isPanningRef.current = true;
      setIsPanning(true);
      panStartRef.current = { x: evt.clientX, y: evt.clientY, startPanX: panRef.current.x, startPanY: panRef.current.y };
      return;
    }
    if (evt.button === 1 || evt.buttons === 4) {
      if (!isTouchPrimary() && !isPhoneScreen() && scaleRef.current <= minScaleRef.current + 0.005) return;
      evt.preventDefault();
      evt.stopPropagation();
      isPanningRef.current = true;
      setIsPanning(true);
      panStartRef.current = { x: evt.clientX, y: evt.clientY, startPanX: panRef.current.x, startPanY: panRef.current.y };
      return;
    }
    if ((evt.ctrlKey || evt.metaKey) && evt.button === 0) {
      evt.preventDefault();
      evt.stopPropagation();
      const currentSelected = selectedIds.length > 0 ? [...selectedIds] : (selectedElementId ? [selectedElementId] : []);
      const index = currentSelected.indexOf(el.id);
      let nextSelected: string[];
      if (index >= 0) {
        nextSelected = currentSelected.filter((id) => id !== el.id);
      } else {
        nextSelected = [...currentSelected, el.id];
      }
      if (onMultiSelect) {
        onMultiSelect(nextSelected);
      } else {
        onSelectElement(nextSelected.length > 0 ? nextSelected[nextSelected.length - 1] : null);
      }
      return;
    }
    if (evt.button !== 0) return;

    evt.stopPropagation();
    const now = Date.now();
    if (evt.type === 'mousedown' && lastElementPointerDownTimeRef.current.id === el.id && now - lastElementPointerDownTimeRef.current.time < 300) {
      return;
    }
    if (evt.type === 'pointerdown') {
      lastElementPointerDownTimeRef.current = { id: el.id, time: now };
      try { (evt.target as any).setPointerCapture?.((evt as any).pointerId); } catch (_) {}
    }

    onSelectElement(el.id);
    if (onMultiSelect) onMultiSelect([el.id]);

    const content = (lineDragPreviewRef.current?.lineId === el.id ? lineDragPreviewRef.current.content : el.content) || {};
    const sPt = computeLineEndpoint(el, content, true);
    const ePt = computeLineEndpoint(el, content, false);
    const connectedIds: string[] = [];
    if (content.start_target_id) connectedIds.push(content.start_target_id);
    if (content.end_target_id && !connectedIds.includes(content.end_target_id)) connectedIds.push(content.end_target_id);
    const connectedItems = connectedIds.map((cid) => {
      const found = elements.find((x) => x.id === cid);
      return found ? { id: found.id, origX: found.x, origY: found.y, width: found.width, height: found.height, zIndex: found.z_index } : null;
    }).filter(Boolean) as Array<{ id: string; origX: number; origY: number; width: number; height: number; zIndex: number }>;

    lineHandleDragRef.current = {
      lineId: el.id,
      handle: 'move',
      origStartX: sPt.x - el.x,
      origStartY: sPt.y - el.y,
      origEndX: ePt.x - el.x,
      origEndY: ePt.y - el.y,
      startMouseX: evt.clientX,
      startMouseY: evt.clientY,
      hasExceededThreshold: false,
      origContent: { ...content },
      connectedItems
    };
    setActiveLineHandleDrag(el.id);
  };

  // A skipped card keeps the event handlers of the render it was last drawn in. Going through
  // `latest` makes those handlers act on the current selection and elements all the same.
  const current = {
    handleElementMouseDown,
    handleQuickConnectStart,
    handleDetachOrMergeTask,
    isTouchHoldContextMenu,
    onSelectElement,
    onMultiSelect,
    onSetEditingElement,
    onContentChange,
    onStyleChange,
    onOpenBoard,
    onContextMenu,
    onUpdateElementPositions,
    onUploadImageForElement,
    onDeleteElement,
    onSetRenamingLink,
    onSelectTableCells,
    selectedElementId,
    selectedIds,
  };
  const latest = useRef(current);
  latest.current = current;
  const cardHandlers = useMemo(() => {
    type Handlers = Omit<typeof current, 'selectedElementId' | 'selectedIds'>;
    const viaLatest = <K extends keyof Handlers>(name: K) =>
      ((...args: unknown[]) => (latest.current[name] as ((...a: unknown[]) => unknown) | undefined)?.(...args)) as NonNullable<Handlers[K]>;
    return {
      handleElementMouseDown: viaLatest('handleElementMouseDown'),
      handleQuickConnectStart: viaLatest('handleQuickConnectStart'),
      handleDetachOrMergeTask: viaLatest('handleDetachOrMergeTask'),
      isTouchHoldContextMenu: viaLatest('isTouchHoldContextMenu'),
      onSelectElement: viaLatest('onSelectElement'),
      onMultiSelect: viaLatest('onMultiSelect'),
      onSetEditingElement: viaLatest('onSetEditingElement'),
      onContentChange: viaLatest('onContentChange'),
      onStyleChange: viaLatest('onStyleChange'),
      onOpenBoard: viaLatest('onOpenBoard'),
      onContextMenu: viaLatest('onContextMenu'),
      onUpdateElementPositions: viaLatest('onUpdateElementPositions'),
      onUploadImageForElement: viaLatest('onUploadImageForElement'),
      onDeleteElement: viaLatest('onDeleteElement'),
      onSetRenamingLink: viaLatest('onSetRenamingLink'),
      onSelectTableCells: viaLatest('onSelectTableCells'),
    };
  }, []);

  const renderVersionsBadge = (el: Element) =>
    versionCounts[el.id] ? <VersionsBadge count={versionCounts[el.id]} onOpen={() => onOpenVersions(el.id)} /> : null;

  const renderPins = (el: Element) => (pins[el.id] ? <PresencePins names={pins[el.id]} /> : null);

  const renderCardContent = (el: Element, inColumn: boolean = false, customMouseDown?: (e: React.MouseEvent, el: Element) => void) => {
    const {
      handleElementMouseDown, handleQuickConnectStart, handleDetachOrMergeTask, isTouchHoldContextMenu,
      onSelectElement, onMultiSelect, onSetEditingElement, onContentChange,
      onStyleChange, onOpenBoard, onContextMenu, onUpdateElementPositions,
      onUploadImageForElement, onDeleteElement, onSetRenamingLink, onSelectTableCells,
    } = cardHandlers;
    const isEditing = editingElementId === el.id;

    if (el.element_type === 'variable') {
      return <VariableCard el={el} isEditing={isEditing} onContentChange={onContentChange} onSetEditingElement={onSetEditingElement} />;
    }
    if (el.element_type === 'curve') {
      return <CurveCard el={el} isEditing={isEditing} onContentChange={onContentChange} onSetEditingElement={onSetEditingElement} />;
    }
    if (el.element_type === 'collection') {
      return <CollectionCard el={el} isEditing={isEditing} onSetEditingElement={onSetEditingElement} />;
    }
    if (el.element_type === 'simulation') {
      return <ScaledCard layoutWidth={balancingLayoutWidth(el)}><SimulationCard el={el} isEditing={isEditing} onContentChange={onContentChange} onSetEditingElement={onSetEditingElement} /></ScaledCard>;
    }
    if (el.element_type === 'matrix') {
      return <ScaledCard layoutWidth={balancingLayoutWidth(el)}><MatrixCard el={el} isEditing={isEditing} onContentChange={onContentChange} onSetEditingElement={onSetEditingElement} /></ScaledCard>;
    }
    if (el.element_type === 'sweep') {
      return <ScaledCard layoutWidth={balancingLayoutWidth(el)}><SweepCard el={el} isEditing={isEditing} onContentChange={onContentChange} onSetEditingElement={onSetEditingElement} /></ScaledCard>;
    }
    if (el.element_type === 'record') {
      return <RecordCard el={el} isEditing={isEditing} onSetEditingElement={onSetEditingElement} />;
    }
    if (isStrokeCard(el.element_type)) {
      return <StrokeCard el={el} inColumn={inColumn} />;
    }
    if (el.element_type === 'entry') {
      return <EntryCard el={el} displayWidth={(el.width || 340) * scale * (window.devicePixelRatio || 1)} isEditing={isEditing} onSetEditingElement={onSetEditingElement} />;
    }

    if (el.element_type === 'nested_board') {
      const isIconLocked = Boolean(el.content?.custom_icon_locked);
      const badge = getBoardBadgeStyle(el.content.title, el.content.custom_icon, isIconLocked);
      const boardBg = el.style?.board_gradient || el.style?.board_color || badge.badgeBg;

      if (inColumn) {
        const isSelected = selectedElementId === el.id || selectedIds.includes(el.id);
        return (
          <div
            id={`milanote-el-${el.id}`}
            className={`column-board-row column-inner-card ${isSelected ? 'selected' : ''} ${isEditing ? 'editing' : ''} ${activeDragId === el.id ? 'dragging' : ''} ${(hoveredBoardId === el.id || (el.content?.target_board_id && hoveredBoardId === el.content.target_board_id)) ? 'hover-enter-target' : ''}`}
            style={activeDragId === el.id && dragRef.current?.hasExceededThreshold && !dragRef.current?.isResize ? { zIndex: 999999 } : undefined}
            onPointerDown={(e) => {
              if (customMouseDown) {
                customMouseDown(e as any, el);
              } else {
                handleElementMouseDown(e, el, false, undefined, true);
              }
            }}
            onMouseDown={(e) => {
              if (customMouseDown) {
                customMouseDown(e, el);
              } else {
                handleElementMouseDown(e, el, false, undefined, true);
              }
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (Date.now() - lastPinchEndTimeRef.current < 300) return;
              if (dragOccurredRef.current) {
                dragOccurredRef.current = false;
                return;
              }
              if (e.ctrlKey || e.metaKey || isSpacePressedRef.current) return;
              const now = Date.now();
              const isDoubleTapOnEl = Boolean(
                lastElementTapRef.current &&
                lastElementTapRef.current.id === el.id &&
                (now - lastElementTapRef.current.time < 380) &&
                (Math.hypot(e.clientX - lastElementTapRef.current.x, e.clientY - lastElementTapRef.current.y) < 35)
              );
              lastElementTapRef.current = { id: el.id, time: now, x: e.clientX, y: e.clientY };
              if (isDoubleTapOnEl) {
                lastDoubleClickTimeRef.current = now;
                onOpenBoard(el.content.shortcut_target_id || el.id);
                return;
              }
              if (latest.current.selectedElementId !== el.id || latest.current.selectedIds.length > 1) {
                onSelectElement(el.id);
                if (onMultiSelect) onMultiSelect([el.id]);
              }
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              lastDoubleClickTimeRef.current = Date.now();
              onOpenBoard(el.content.shortcut_target_id || el.id);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (isTouchHoldContextMenu(e)) return;
              onContextMenu(e, el);
            }}
          >
            <div className="column-board-icon-box" style={{ background: boardBg, position: 'relative', overflow: 'hidden' }}>
              <BoardIconRenderer
                iconName={badge.iconName}
                imageUrl={el.content?.custom_image_url}
                size={22}
                color="#ffffff"
                isBadge={true}
              />
              {(el.content.is_shortcut || el.content.shortcut_target_id) && (
                <div
                  style={{
                    position: 'absolute',
                    bottom: '-2px',
                    left: '-2px',
                    width: '16px',
                    height: '16px',
                    backgroundColor: '#1c1f26',
                    border: '1.5px solid #ffffff',
                    borderRadius: '4px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    zIndex: 2,
                  }}
                  title="Board Shortcut"
                >
                  <CornerUpRight size={10} color="#ffffff" strokeWidth={3} />
                </div>
              )}
            </div>
            {isSelected && (
              <div
                className="card-quick-connect-handle"
                title="Drag to connect"
                onMouseDown={(e) => handleQuickConnectStart(e, el)}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  handleQuickConnectStart(e, el);
                }}
                onTouchStart={(e) => e.stopPropagation()}
              />
            )}
            <div className="column-board-info">
              {isEditing ? (
                <input
                  type="text"
                  autoFocus
                  className="board-inline-rename-input"
                  defaultValue={el.content.title || 'New Board'}
                  onClick={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                  onPointerDown={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onBlur={(e) => {
                    if (e.target.value !== (el.content.title || 'New Board')) {
                      onContentChange(el.id, { ...el.content, title: e.target.value });
                    }
                    onSetEditingElement(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === 'Escape') {
                      e.currentTarget.blur();
                    }
                  }}
                />
              ) : (
                <div 
                  className="column-board-title" 
                  onClick={(e) => {
                    if (isSelected && elementSelectedAtPointerDownRef.current && !dragOccurredRef.current) {
                      e.stopPropagation();
                      onSetEditingElement(el.id);
                    }
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    lastDoubleClickTimeRef.current = Date.now();
                    onSetEditingElement(el.id);
                  }}
                  title="Double-click name to rename board"
                >
                  {el.content.title || 'New Board'}
                </div>
              )}
              <div className="column-board-subtitle">{badge.cards}</div>
            </div>
          </div>
        );
      }
      return null;
    }

    if (el.element_type === 'link') {
      const hasUrl = Boolean(el.content.url && el.content.url.trim().length > 0);
      if (!isEditing && hasUrl) {
        return (
          <RichLinkPreview
            el={el}
            onSetEditingElement={onSetEditingElement}
            onContentChange={onContentChange}
            isRenaming={renamingLinkId === el.id}
            onFinishRenaming={() => onSetRenamingLink?.(null)}
          />
        );
      }

      const isLinkSelected = selectedElementId === el.id || selectedIds.includes(el.id);
      return (
        <div 
          className="link-card-content" 
          onDoubleClick={(e) => { 
            e.stopPropagation(); 
            lastDoubleClickTimeRef.current = Date.now(); 
            onSetEditingElement(el.id); 
          }}
        >
          <LinkIcon size={18} color="#73747d" />
          <input
            type="text"
            className="link-input"
            autoFocus={isEditing}
            value={el.content.url || ''}
            readOnly={!isEditing}
            onPointerDown={(e) => { if (isEditing) e.stopPropagation(); }}
            onMouseDown={(e) => { if (isEditing) e.stopPropagation(); }}
            onClick={(e) => {
              if (isEditing) {
                e.stopPropagation();
              } else if (isLinkSelected && elementSelectedAtPointerDownRef.current && !dragOccurredRef.current) {
                e.stopPropagation();
                onSetEditingElement(el.id);
              }
            }}
            onChange={(e) => onContentChange(el.id, { ...el.content, url: e.target.value })}
            onBlur={() => onSetEditingElement?.(null)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === 'Escape') {
                e.currentTarget.blur();
              }
            }}
            placeholder="Enter a link URL (e.g. youtube.com/...)"
          />
        </div>
      );
    }

    if (el.element_type === 'task_list') {
      return (
        <TaskListCard
          el={el}
          isEditing={isEditing}
          onContentChange={onContentChange}
          onSetEditingElement={onSetEditingElement}
          onDetachOrMergeTask={handleDetachOrMergeTask}
          isMergeTarget={dragOverTaskListId === el.id}
          onDeleteElement={onDeleteElement}
        />
      );
    }

    if (el.element_type === 'image') {
      const isSelected = selectedElementId === el.id || selectedIds.includes(el.id);
      return (
        <ImageCard
          el={el}
          displayWidth={(el.width || 340) * scale * (window.devicePixelRatio || 1)}
          inColumn={inColumn}
          isSelected={isSelected}
          isEditing={isEditing}
          onSetEditingElement={onSetEditingElement}
          onSelectElement={onSelectElement}
          onUploadImageForElement={onUploadImageForElement}
          onUpdateElementPositions={onUpdateElementPositions}
          onContentChange={onContentChange}
          dragRef={dragRef}
        />
      );
    }

    if (el.element_type === 'table') {
      const isSelected = selectedElementId === el.id || selectedIds.includes(el.id) || isEditing;
      const rows = el.content.rows || 4;
      const cols = el.content.columns || 4;
      const totalCells = rows * cols;
      const colWidths: number[] = Array.isArray(el.content.colWidths) ? el.content.colWidths : Array(cols).fill(100);
      const rowHeights: number[] = Array.isArray(el.content.rowHeights) ? el.content.rowHeights : Array(rows).fill(38);
      const gridColsCss = Array.from({ length: cols }, (_, i) => `${colWidths[i] || 100}px`).join(' ');
      const gridRowsCss = Array.from({ length: rows }, (_, i) => `${rowHeights[i] || 38}px`).join(' ');

      const isCellSelected = (cellIndex: number) => 
        isSelected && (
          (selectedTableCells && selectedTableCells.tableId === el.id && selectedTableCells.cellIndices.includes(cellIndex)) || 
          (selectedTableCell?.tableId === el.id && selectedTableCell?.cellIndex === cellIndex)
        );
      const isCellEditing = (cellIndex: number) => isSelected && editingTableCell?.tableId === el.id && editingTableCell?.cellIndex === cellIndex;
      const showTitle = Boolean(el.content.show_title);
      const showCaption = Boolean(el.content.show_caption);

      return (
        <div className={`milanote-table-wrapper ${isSelected ? 'show-headers' : 'no-headers'}`} style={{ position: 'relative', width: '100%', display: 'flex', flexDirection: 'column' }}>
          {isSelected && (
            <div className="table-col-headers-absolute" style={{ display: 'grid', gridTemplateColumns: gridColsCss }}>
              {Array.from({ length: cols }, (_, i) => i).map((colIdx) => {
                const colLetter = getColLetter(colIdx);
                const isColHighlighted = Array.from({ length: rows }, (_, r) => r * cols + colIdx + 1).some((cellIdx) => isCellSelected(cellIdx));
                return (
                  <div 
                    key={colIdx} 
                    className={`table-col-header-item ${isColHighlighted ? 'highlighted' : ''}`}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      if (selectedElementId !== el.id) onSelectElement(el.id);
                      const colCells = Array.from({ length: rows }, (_, r) => r * cols + colIdx + 1);
                      setSelectedTableCell({ tableId: el.id, cellIndex: colCells[0] });
                      onSelectTableCells({ tableId: el.id, cellIndices: colCells });
                      setEditingTableCell(null);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (isTouchHoldContextMenu(e)) return;
                      if (selectedElementId !== el.id) onSelectElement(el.id);
                      const colCells = Array.from({ length: rows }, (_, r) => r * cols + colIdx + 1);
                      setSelectedTableCell({ tableId: el.id, cellIndex: colCells[0] });
                      onSelectTableCells({ tableId: el.id, cellIndices: colCells });
                      setEditingTableCell(null);
                      onContextMenu(e, el, undefined, { tableId: el.id, type: 'column', colIndex: colIdx, cellIndices: colCells });
                    }}
                  >
                    <span>{colLetter}</span>
                    <div 
                      className="col-resize-handle" 
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        const val = { type: 'col' as const, tableId: el.id, index: colIdx, startX: e.clientX, startY: e.clientY, startValue: colWidths[colIdx] || 100 };
                        headerResizeRef.current = val;
                        setHeaderResize(val);
                      }} 
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        const val = { type: 'col' as const, tableId: el.id, index: colIdx, startX: e.clientX, startY: e.clientY, startValue: colWidths[colIdx] || 100 };
                        headerResizeRef.current = val;
                        setHeaderResize(val);
                      }}
                      onTouchStart={(e) => e.stopPropagation()}
                    />
                  </div>
                );
              })}
            </div>
          )}
          {showTitle && (
            <div className="table-title-container" style={{ padding: '14px 14px 10px 14px', textAlign: 'center', background: 'var(--milanote-card-bg)', borderBottom: '1px solid #383b42' }} onMouseDown={(e) => e.stopPropagation()}>
              <input
                type="text"
                className="table-title-input"
                value={el.content.title !== undefined ? el.content.title : 'New Table'}
                onChange={(e) => onContentChange(el.id, { ...el.content, title: e.target.value })}
                placeholder="Add a title..."
                style={{ width: '100%', background: 'transparent', border: 'none', color: '#b0b5be', fontSize: '15px', fontWeight: 700, textAlign: 'center', outline: 'none', fontFamily: 'serif' }}
              />
            </div>
          )}
          <div style={{ position: 'relative', width: '100%' }}>
            {isSelected && (
              <>
                <div style={{ position: 'relative' }}>
                  <div className="table-row-indices-absolute" style={{ display: 'grid', gridTemplateRows: gridRowsCss }}>
                    {Array.from({ length: rows }, (_, i) => i + 1).map((r) => {
                      const isRowHighlighted = Array.from({ length: cols }, (_, c) => (r - 1) * cols + c + 1).some((cellIdx) => isCellSelected(cellIdx));
                      return (
                        <div 
                          key={r} 
                          className={`table-row-index-item ${isRowHighlighted ? 'highlighted' : ''}`}
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          if (selectedElementId !== el.id) onSelectElement(el.id);
                          const rowCells = Array.from({ length: cols }, (_, c) => (r - 1) * cols + c + 1);
                          setSelectedTableCell({ tableId: el.id, cellIndex: rowCells[0] });
                          onSelectTableCells({ tableId: el.id, cellIndices: rowCells });
                          setEditingTableCell(null);
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (isTouchHoldContextMenu(e)) return;
                          if (selectedElementId !== el.id) onSelectElement(el.id);
                          const rowCells = Array.from({ length: cols }, (_, c) => (r - 1) * cols + c + 1);
                          setSelectedTableCell({ tableId: el.id, cellIndex: rowCells[0] });
                          onSelectTableCells({ tableId: el.id, cellIndices: rowCells });
                          setEditingTableCell(null);
                          onContextMenu(e, el, undefined, { tableId: el.id, type: 'row', rowIndex: r - 1, cellIndices: rowCells });
                        }}
                      >
                        <span>{r}</span>
                        <div 
                          className="row-resize-handle" 
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            const val = { type: 'row' as const, tableId: el.id, index: r - 1, startX: e.clientX, startY: e.clientY, startValue: rowHeights[r - 1] || 38 };
                            headerResizeRef.current = val;
                            setHeaderResize(val);
                          }} 
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            const val = { type: 'row' as const, tableId: el.id, index: r - 1, startX: e.clientX, startY: e.clientY, startValue: rowHeights[r - 1] || 38 };
                            headerResizeRef.current = val;
                            setHeaderResize(val);
                          }}
                          onTouchStart={(e) => e.stopPropagation()}
                        />
                      </div>
                    );
                  })}
                  </div>
                  <div className="table-grid" style={{ display: 'grid', gridTemplateColumns: gridColsCss, gridTemplateRows: gridRowsCss, overflow: 'visible' }}>
                    {Array.from({ length: totalCells }, (_, i) => i + 1).map((cellIndex) => {
                      const cellStyle = el.content.cellStyles?.[cellIndex] || {};
                      const cellType = el.content.cellTypes?.[cellIndex]?.type || 'auto';
                      const cellValue = (el.content.cells && el.content.cells[cellIndex]) !== undefined ? el.content.cells[cellIndex] : '';
                      const isEditingCell = isCellEditing(cellIndex);
                      const isSelectedCell = isCellSelected(cellIndex);

                      const displayValue = (!isEditingCell && typeof cellValue === 'string' && cellValue.startsWith('=')) 
                        ? simRegistry.display(simRegistry.evaluateTableFormula(el, cellValue)) 
                        : cellValue;

                      const customCssStyle: React.CSSProperties = {
                        width: '100%',
                        color: cellStyle.textColor || undefined,
                        backgroundColor: cellStyle.cellColor || undefined,
                        textAlign: (cellStyle.alignX as any) || 'left',
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: cellStyle.alignY === 'middle' ? 'center' : cellStyle.alignY === 'bottom' ? 'flex-end' : 'flex-start',
                      };

                      const isCheckboxChecked = cellValue === 'true' || cellValue === '1' || cellValue === 'checked' || Boolean(el.content.cellTypes?.[cellIndex]?.checked);
                      const defaultAlignX = cellStyle.alignX === 'left' ? 'flex-start' : cellStyle.alignX === 'right' ? 'flex-end' : 'center';
                      const defaultAlignY = cellStyle.alignY === 'top' ? 'flex-start' : cellStyle.alignY === 'bottom' ? 'flex-end' : 'center';

                      return (
                        <div 
                          key={cellIndex} 
                          style={{ position: 'relative', display: 'flex', width: '100%' }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            if (isTouchHoldContextMenu(e)) return;
                            if (!isSelected) onSelectElement(el.id);
                            if (!isCellSelected(cellIndex)) {
                              setSelectedTableCell({ tableId: el.id, cellIndex });
                              onSelectTableCells({ tableId: el.id, cellIndices: [cellIndex] });
                            }
                            const curIndices = (selectedTableCells && selectedTableCells.tableId === el.id && selectedTableCells.cellIndices.includes(cellIndex))
                              ? selectedTableCells.cellIndices
                              : [cellIndex];
                            const r = Math.floor((cellIndex - 1) / cols);
                            const c = (cellIndex - 1) % cols;
                            onContextMenu(e, el, undefined, { tableId: el.id, type: 'cell', rowIndex: r, colIndex: c, cellIndices: curIndices });
                          }}
                        >
                          {cellType === 'checkbox' ? (
                            <div
                              className={`table-cell ${isSelectedCell ? 'selected-cell' : ''}`}
                              style={{ ...customCssStyle, alignItems: defaultAlignX as any, justifyContent: defaultAlignY as any }}
                              onMouseDown={(e) => {
                                if (!isSelected) {
                                  onSelectElement(el.id);
                                  setSelectedTableCell(null);
                                  onSelectTableCells(null);
                                  setEditingTableCell(null);
                                  return;
                                }
                                e.stopPropagation();
                                setTableCellDragStart({ tableId: el.id, startIndex: cellIndex });
                                if (!isSelectedCell) {
                                  setSelectedTableCell({ tableId: el.id, cellIndex });
                                  onSelectTableCells({ tableId: el.id, cellIndices: [cellIndex] });
                                  setEditingTableCell(null);
                                } else {
                                  const nextVal = !isCheckboxChecked ? 'true' : 'false';
                                  onContentChange(el.id, { 
                                    ...el.content, 
                                    cells: { ...(el.content.cells || {}), [cellIndex]: nextVal },
                                    cellTypes: { ...(el.content.cellTypes || {}), [cellIndex]: { type: 'checkbox', checked: !isCheckboxChecked } }
                                  });
                                }
                              }}
                              onMouseEnter={(e) => {
                                if (tableCellDragStart && tableCellDragStart.tableId === el.id && e.buttons === 1) {
                                  const rangeIndices = getCellRange(tableCellDragStart.startIndex, cellIndex, cols);
                                  onSelectTableCells({ tableId: el.id, cellIndices: rangeIndices });
                                  setEditingTableCell(null);
                                }
                              }}
                              onMouseUp={() => {
                                if (tableCellDragStart) setTableCellDragStart(null);
                              }}
                            >
                              <span className="table-cell-checkbox-wrap">
                                <input type="checkbox" checked={isCheckboxChecked} readOnly style={{ pointerEvents: 'none', width: '15px', height: '15px', accentColor: '#33a1fd' }} />
                              </span>
                            </div>
                          ) : (
                            <div
                              className={`table-cell ${isSelectedCell ? 'selected-cell' : ''}`}
                              style={customCssStyle}
                              contentEditable={isEditingCell}
                              suppressContentEditableWarning
                              onMouseDown={(e) => {
                                if (!isSelected) {
                                  onSelectElement(el.id);
                                  setSelectedTableCell(null);
                                  onSelectTableCells(null);
                                  setEditingTableCell(null);
                                  return;
                                }

                                e.stopPropagation();
                                setTableCellDragStart({ tableId: el.id, startIndex: cellIndex });

                                if (!isSelectedCell) {
                                  setSelectedTableCell({ tableId: el.id, cellIndex });
                                  onSelectTableCells({ tableId: el.id, cellIndices: [cellIndex] });
                                  setEditingTableCell(null);
                                } else if (!isEditingCell) {
                                  setEditingTableCell({ tableId: el.id, cellIndex });
                                  setTimeout(() => {
                                    e.currentTarget.focus();
                                    const range = document.createRange();
                                    const sel = window.getSelection();
                                    if (e.currentTarget && e.currentTarget.childNodes.length > 0 && sel) {
                                      range.selectNodeContents(e.currentTarget);
                                      range.collapse(false);
                                      sel.removeAllRanges();
                                      sel.addRange(range);
                                    }
                                  }, 10);
                                }
                              }}
                              onMouseEnter={(e) => {
                                if (tableCellDragStart && tableCellDragStart.tableId === el.id && e.buttons === 1) {
                                  const rangeIndices = getCellRange(tableCellDragStart.startIndex, cellIndex, cols);
                                  onSelectTableCells({ tableId: el.id, cellIndices: rangeIndices });
                                  setEditingTableCell(null);
                                }
                              }}
                              onMouseUp={() => {
                                if (tableCellDragStart) setTableCellDragStart(null);
                              }}
                              onBlur={(e) => {
                                const updatedCells = { ...(el.content.cells || {}), [cellIndex]: e.currentTarget.textContent };
                                onContentChange(el.id, { ...el.content, cells: updatedCells });
                              }}
                            >
                              {displayValue}
                            </div>
                          )}

                          {isEditingCell && typeof cellValue === 'string' && cellValue.startsWith('=') && (
                            <div className="formula-autocomplete-popup" contentEditable={false} onMouseDown={(e) => e.stopPropagation()}>
                              {[
                                { label: 'SUM', desc: 'Adds all numbers in range' },
                                { label: 'IF', desc: 'Conditional boolean test' },
                                { label: 'MIN', desc: 'Minimum value' },
                                { label: 'MAX', desc: 'Maximum value' },
                                { label: 'COUNT', desc: 'Count numerical cells' },
                                { label: 'AVERAGE', desc: 'Arithmetic mean' },
                              ].map((fn) => (
                                <button
                                  key={fn.label}
                                  className="formula-autocomplete-item"
                                  onMouseDown={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    const nextVal = `=${fn.label}()`;
                                    onContentChange(el.id, { ...el.content, cells: { ...(el.content.cells || {}), [cellIndex]: nextVal } });
                                    setEditingTableCell({ tableId: el.id, cellIndex });
                                  }}
                                >
                                  <span>{fn.label}</span>
                                  <span style={{ fontSize: '11px', opacity: 0.6 }}>{fn.desc}</span>
                                </button>
                              ))}
                              <div className="formula-autocomplete-item help-footer">
                                View formula help &gt;
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
            {!isSelected && (
              <div className="table-grid" style={{ display: 'grid', gridTemplateColumns: gridColsCss, gridTemplateRows: gridRowsCss, overflow: 'visible' }}>
                {Array.from({ length: totalCells }, (_, i) => i + 1).map((cellIndex) => {
                  const cellStyle = el.content.cellStyles?.[cellIndex] || {};
                  const cellType = el.content.cellTypes?.[cellIndex]?.type || 'auto';
                  const cellValue = (el.content.cells && el.content.cells[cellIndex]) !== undefined ? el.content.cells[cellIndex] : '';
                  const displayValue = (typeof cellValue === 'string' && cellValue.startsWith('=')) 
                    ? simRegistry.display(simRegistry.evaluateTableFormula(el, cellValue)) 
                    : cellValue;

                  const customCssStyle: React.CSSProperties = {
                    width: '100%',
                    color: cellStyle.textColor || undefined,
                    backgroundColor: cellStyle.cellColor || undefined,
                    textAlign: (cellStyle.alignX as any) || 'left',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: cellStyle.alignY === 'middle' ? 'center' : cellStyle.alignY === 'bottom' ? 'flex-end' : 'flex-start',
                  };

                  const isCheckboxChecked = cellValue === 'true' || cellValue === '1' || cellValue === 'checked' || Boolean(el.content.cellTypes?.[cellIndex]?.checked);
                  const defaultAlignX = cellStyle.alignX === 'left' ? 'flex-start' : cellStyle.alignX === 'right' ? 'flex-end' : 'center';
                  const defaultAlignY = cellStyle.alignY === 'top' ? 'flex-start' : cellStyle.alignY === 'bottom' ? 'flex-end' : 'center';

                  return (
                    <div key={cellIndex} style={{ position: 'relative', display: 'flex', width: '100%' }}>
                      {cellType === 'checkbox' ? (
                        <div
                          className="table-cell"
                          style={{ ...customCssStyle, alignItems: defaultAlignX as any, justifyContent: defaultAlignY as any }}
                          onMouseDown={(e) => {
                            onSelectElement(el.id);
                            setSelectedTableCell(null);
                            onSelectTableCells(null);
                            setEditingTableCell(null);
                          }}
                        >
                          <span className="table-cell-checkbox-wrap">
                            <input type="checkbox" checked={isCheckboxChecked} readOnly style={{ pointerEvents: 'none', width: '15px', height: '15px', accentColor: '#33a1fd' }} />
                          </span>
                        </div>
                      ) : (
                        <div
                          className="table-cell"
                          style={customCssStyle}
                          onMouseDown={(e) => {
                            onSelectElement(el.id);
                            setSelectedTableCell(null);
                            onSelectTableCells(null);
                            setEditingTableCell(null);
                          }}
                        >
                          {displayValue}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          {showCaption && (
            <div className="table-caption-container" style={{ padding: '12px 14px 14px 14px', background: 'var(--milanote-card-bg)', borderTop: '1px solid #383b42' }} onMouseDown={(e) => e.stopPropagation()}>
              <input
                type="text"
                className="table-caption-input"
                value={el.content.caption !== undefined ? el.content.caption : ''}
                onChange={(e) => onContentChange(el.id, { ...el.content, caption: e.target.value })}
                placeholder="Add a description"
                style={{ width: '100%', background: 'transparent', border: 'none', color: '#818691', fontSize: '13px', outline: 'none' }}
              />
            </div>
          )}
        </div>
      );
    }
    if (el.element_type === 'comment') {
      return (
        <CommentCard
          el={el}
          elements={elements}
          isDragging={activeDragId === el.id}
          isSelected={selectedElementId === el.id || selectedIds.includes(el.id)}
          onContentChange={onContentChange}
        />
      );
    }

    const isLightBg = isLightColor(el.style?.background_color);
    const textColor = isLightBg ? '#1e293b' : '#ffffff';

    const isCardSelected = selectedElementId === el.id || selectedIds.includes(el.id);

    return (
      <div 
        style={{
          width: '100%',
          height: '100%',
          minHeight: '26px',
          cursor: isEditing ? 'text' : 'grab',
          position: 'relative',
          color: textColor,
          display: 'flex',
          flexDirection: 'column',
          userSelect: isEditing ? 'text' : 'none',
          WebkitUserSelect: isEditing ? 'text' : 'none',
        }} 
        onClick={(e) => {
          const now = Date.now();
          const isDoubleTapOnEl = Boolean(
            lastElementTapRef.current &&
            lastElementTapRef.current.id === el.id &&
            (now - lastElementTapRef.current.time < 380) &&
            (Math.hypot(e.clientX - lastElementTapRef.current.x, e.clientY - lastElementTapRef.current.y) < 35)
          );
          lastElementTapRef.current = { id: el.id, time: now, x: e.clientX, y: e.clientY };
          if (isDoubleTapOnEl) {
            e.stopPropagation();
            lastDoubleClickTimeRef.current = now;
            onSetEditingElement(el.id);
            return;
          }
          if (isCardSelected && elementSelectedAtPointerDownRef.current && !isEditing && !dragOccurredRef.current) {
            e.stopPropagation();
            onSetEditingElement(el.id);
          }
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          lastDoubleClickTimeRef.current = Date.now();
          onSetEditingElement(el.id);
        }}
      >
        <NoteRichEditorComponent
          key={el.id}
          id={el.id}
          isEditing={isEditing}
          content={el.content}
          onContentChange={onContentChange}
          setActiveInlineComment={setActiveInlineComment}
        />
      </div>
    );
  };

  const renderStandardCard = (el: Element, inColumn: boolean = false, customMouseDown?: (e: React.MouseEvent, el: Element) => void) => {
    if (el.element_type === 'nested_board' && inColumn) {
      return renderCardContent(el, true, customMouseDown);
    }
    const {
      handleElementMouseDown, handleQuickConnectStart, isTouchHoldContextMenu,
      onSelectElement, onMultiSelect, onSetEditingElement, onContentChange,
      onStyleChange, onOpenBoard, onContextMenu,
    } = cardHandlers;

    const isSelected = selectedElementId === el.id || selectedIds.includes(el.id);
    const isDragging = Boolean(
      dragRef.current &&
      dragRef.current.hasExceededThreshold &&
      !dragRef.current.isResize &&
      (activeDragId === el.id || dragRef.current.dragGroup.some(g => g.id === el.id))
    );
    const isBoard = el.element_type === 'nested_board';
    const isEditing = editingElementId === el.id;

    if (el.element_type === 'column') {
      const isCollapsed = Boolean(el.style?.is_collapsed);
      const children = getColumnChildren(el.id);
      const boardCount = children.filter((c) => c.element_type === 'nested_board').length;
      const cardCount = children.length - boardCount;
      const countSubtitle = `${boardCount > 0 ? `${boardCount} board${boardCount > 1 ? 's' : ''}${cardCount > 0 ? ', ' : ''}` : ''}${cardCount > 0 ? `${cardCount} card${cardCount > 1 ? 's' : ''}` : (boardCount === 0 ? '0 cards' : '')}`;
      const isThisResizing = Boolean(dragRef.current?.isResize && dragRef.current?.elementId === el.id);
      const liveW = isThisResizing && dragRef.current?.liveWidth ? dragRef.current.liveWidth : (el.width || 340);
      const dragItem = isDragging ? dragRef.current?.dragGroup.find(g => g.id === el.id) : null;
      const posX = (dragItem && dragItem.currentX !== undefined) ? dragItem.currentX : el.x;
      const posY = (dragItem && dragItem.currentY !== undefined) ? dragItem.currentY : el.y;
      const colTransform = isThisResizing
        ? `translate(${Math.round(el.x)}px, ${Math.round(el.y)}px)`
        : (isDragging
            ? `translate(${posX}px, ${posY}px)`
            : `translate(${Math.round(el.x)}px, ${Math.round(el.y)}px)`);
      return (
        <div
          key={el.id}
          id={`milanote-el-${el.id}`}
            className={`milanote-card column-card ${isSelected ? 'selected' : ''} ${isEditing ? 'editing' : ''} ${isDragging ? 'dragging' : ''} ${isCollapsed ? 'collapsed' : ''} ${inColumn ? 'column-inner-card' : ''}`}
            style={inColumn ? {
              backgroundColor: el.style?.background_color || undefined,
              color: isLightColor(el.style?.background_color) ? '#2d3340' : undefined,
              width: '100%',
              height: 'auto',
              ...(isDragging && dragRef.current?.hasExceededThreshold && !dragRef.current?.isResize ? { position: 'fixed', zIndex: 999999 } : {})
            } : {
              transform: colTransform,
              width: liveW,
              zIndex: isDragging ? 99999 : (el.z_index || 5),
              backgroundColor: el.style?.background_color || undefined,
              color: isLightColor(el.style?.background_color) ? '#2d3340' : undefined,
              opacity: 1,
            }}
            onPointerDown={(e) => {
              if (customMouseDown) {
                customMouseDown(e as any, el);
              } else {
                handleElementMouseDown(e, el, false, undefined, inColumn);
              }
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (Date.now() - lastPinchEndTimeRef.current < 300) return;
              if (dragOccurredRef.current) {
                dragOccurredRef.current = false;
                return;
              }
              if (e.ctrlKey || e.metaKey || isSpacePressedRef.current) return;
              const now = Date.now();
              const isDoubleTapOnEl = Boolean(
                lastElementTapRef.current &&
                lastElementTapRef.current.id === el.id &&
                (now - lastElementTapRef.current.time < 380) &&
                (Math.hypot(e.clientX - lastElementTapRef.current.x, e.clientY - lastElementTapRef.current.y) < 35)
              );
              lastElementTapRef.current = { id: el.id, time: now, x: e.clientX, y: e.clientY };
              if (isDoubleTapOnEl) {
                lastDoubleClickTimeRef.current = now;
                onSetEditingElement(el.id);
                return;
              }
              if (latest.current.selectedElementId !== el.id || latest.current.selectedIds.length > 1) {
                onSelectElement(el.id);
                if (onMultiSelect) onMultiSelect([el.id]);
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (isTouchHoldContextMenu(e)) return;
              onContextMenu(e, el);
            }}
          >
            {renderVersionsBadge(el)}
            {renderPins(el)}
            {Boolean(el.style?.top_strip_color) && (
              <div className="note-top-strip-bar" style={{ backgroundColor: el.style?.top_strip_color }} />
            )}
            <div className="column-header">
              {isEditing ? (
                <input
                  key={`col-title-${el.id}`}
                  className="column-title-serif editing"
                  defaultValue={el.content.title || 'New Column'}
                  autoFocus
                  onBlur={(e) => {
                    if (e.target.value !== (el.content.title || 'New Column')) {
                      onContentChange(el.id, { ...el.content, title: e.target.value });
                    }
                    onSetEditingElement(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === 'Escape') {
                      e.currentTarget.blur();
                    }
                  }}
                  onClick={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                  onPointerDown={(e) => e.stopPropagation()}
                  ref={(input) => { if (input) input.focus(); }}
                  style={{ color: isLightColor(el.style?.background_color) ? '#2d3340' : undefined }}
                />
              ) : (
                <div
                  className="column-title-serif"
                  style={{
                    color: isLightColor(el.style?.background_color) ? '#2d3340' : undefined,
                    userSelect: 'none',
                    WebkitUserSelect: 'none',
                    cursor: isSelected ? 'text' : 'grab',
                  }}
                  onClick={(e) => {
                    if (isSelected && elementSelectedAtPointerDownRef.current && !dragOccurredRef.current) {
                      e.stopPropagation();
                      onSetEditingElement(el.id);
                    }
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    lastDoubleClickTimeRef.current = Date.now();
                    onSetEditingElement(el.id);
                  }}
                >
                  {el.content.title || 'New Column'}
                </div>
              )}
              <div className="column-subtitle-cards" style={{ color: isLightColor(el.style?.background_color) ? '#4a5568' : undefined }}>{countSubtitle}</div>

              <button
                className="column-minimize-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  const nextCollapsed = !isCollapsed;
                  onStyleChange(el.id, { ...(el.style || {}), is_collapsed: nextCollapsed });
                }}
                title={isCollapsed ? 'Expand column' : 'Minimize column'}
                style={{ color: isLightColor(el.style?.background_color) ? '#2d3340' : undefined }}
              >
                {isCollapsed ? '+' : '–'}
              </button>
            </div>

            {!isCollapsed && (
              <div
                className={`column-drop-well ${dragOverColumnId === el.id ? 'drag-over' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setDragOverColumnId(el.id);
                  let targetIdx = children.length;
                  for (let i = 0; i < children.length; i++) {
                    const childDiv = document.getElementById(`milanote-el-${children[i].id}`);
                    if (childDiv) {
                      const r = childDiv.getBoundingClientRect();
                      if (e.clientY < r.top + r.height / 2) {
                        targetIdx = i;
                        break;
                      }
                    }
                  }
                  setDropInsertIndex(targetIdx);
                }}
                onDragLeave={(e) => { e.stopPropagation(); setDragOverColumnId(null); setDropInsertIndex(null); }}
                onDrop={(e) => handleColumnDrop(e, el.id)}
              >
                {(() => {
                  const isDragActive = Boolean(activeDragId && dragRef.current?.hasExceededThreshold && !dragRef.current?.isResize);
                  if (!isDragActive) {
                    if (children.length === 0) {
                      return <div className="column-empty-placeholder" />;
                    }
                    return children.map((child) => renderCard(child, true));
                  }
                  const childNodes: React.ReactNode[] = [];
                  let nonDragIdx = 0;

                  if (children.length === 0) {
                    childNodes.push(<div key="empty-ph" className="column-empty-placeholder" />);
                  } else {
                    children.forEach((child) => {
                      const isDragged = child.id === activeDragId || Boolean(dragRef.current?.dragGroup.some(g => g.id === child.id));
                      if (!isDragged) {
                        if (dragOverColumnId === el.id && dropInsertIndex === nonDragIdx) {
                          childNodes.push(<div key={`drop-ind-${nonDragIdx}`} className="column-insertion-indicator" />);
                        }
                        childNodes.push(renderCard(child, true));
                        nonDragIdx++;
                      } else {
                        childNodes.push(renderCard(child, true));
                      }
                    });
                  }

                  if (dragOverColumnId === el.id && (dropInsertIndex === null || dropInsertIndex >= nonDragIdx)) {
                    childNodes.push(<div key="drop-ind-end" className="column-insertion-indicator" />);
                  }
                  return childNodes;
                })()}
              </div>
            )}

            {!inColumn && !el.style?.is_unsorted && (
              <div
                className="card-diagonal-grip-se"
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  handleElementMouseDown(e, el, true, 'se');
                }}
                onTouchStart={(e) => {
                  if (e.cancelable) e.preventDefault();
                  e.stopPropagation();
                }}
                onTouchMove={(e) => {
                  if (e.cancelable) e.preventDefault();
                  e.stopPropagation();
                }}
                onMouseDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  handleElementMouseDown(e, el, true, 'se');
                }}
              />
            )}
          </div>
      );
    }

    if (isBoard && !inColumn) {
      const isIconLocked = Boolean(el.content?.custom_icon_locked);
      const badge = getBoardBadgeStyle(el.content.title, el.content.custom_icon, isIconLocked);
      const boardBg = el.style?.board_gradient || el.style?.board_color || badge.badgeBg;
      const dragItem = isDragging ? dragRef.current?.dragGroup.find(g => g.id === el.id) : null;
      const posX = (dragItem && dragItem.currentX !== undefined) ? dragItem.currentX : el.x;
      const posY = (dragItem && dragItem.currentY !== undefined) ? dragItem.currentY : el.y;
      const boardTransform = isDragging
        ? `translate(${posX}px, ${posY}px)`
        : `translate(${Math.round(posX)}px, ${Math.round(posY)}px)`;
      return (
        <div
          key={el.id}
          id={`milanote-el-${el.id}`}
            className={`board-card-vertical ${isSelected ? 'selected' : ''} ${isEditing ? 'editing' : ''} ${isDragging ? 'dragging' : ''} ${(hoveredBoardId === el.id || (el.content?.target_board_id && hoveredBoardId === el.content.target_board_id)) ? 'hover-enter-target' : ''}`}
            style={{
              transform: boardTransform,
              position: 'absolute',
              top: 0,
              left: 0,
              zIndex: isDragging ? 99999 : (el.z_index || 10),
              userSelect: 'none',
              WebkitUserSelect: 'none',
              opacity: 1,
            }}
            onPointerDown={(e) => {
              if (customMouseDown) {
                customMouseDown(e as any, el);
              } else {
                handleElementMouseDown(e, el, false, undefined, false);
              }
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              lastDoubleClickTimeRef.current = Date.now();
              onOpenBoard(el.content.shortcut_target_id || el.id);
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (Date.now() - lastPinchEndTimeRef.current < 300) return;
              if (dragOccurredRef.current) {
                dragOccurredRef.current = false;
                return;
              }
              if (e.ctrlKey || e.metaKey || isSpacePressedRef.current) return;
              const now = Date.now();
              const isDoubleTapOnEl = Boolean(
                lastElementTapRef.current &&
                lastElementTapRef.current.id === el.id &&
                (now - lastElementTapRef.current.time < 380) &&
                (Math.hypot(e.clientX - lastElementTapRef.current.x, e.clientY - lastElementTapRef.current.y) < 35)
              );
              lastElementTapRef.current = { id: el.id, time: now, x: e.clientX, y: e.clientY };
              if (isDoubleTapOnEl) {
                lastDoubleClickTimeRef.current = now;
                onOpenBoard(el.content.shortcut_target_id || el.id);
                return;
              }
              if (latest.current.selectedElementId !== el.id || latest.current.selectedIds.length > 1) {
                onSelectElement(el.id);
                if (onMultiSelect) onMultiSelect([el.id]);
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (isTouchHoldContextMenu(e)) return;
              onContextMenu(e, el);
            }}
          >
            {renderVersionsBadge(el)}
            {renderPins(el)}
            <div className="board-icon-badge" style={{ background: boardBg, position: 'relative', overflow: 'hidden' }}>
              <BoardIconRenderer
                iconName={badge.iconName}
                imageUrl={el.content?.custom_image_url}
                size={36}
                color="#ffffff"
                isBadge={true}
              />
              {(el.content.is_shortcut || el.content.shortcut_target_id) && (
                <div
                  style={{
                    position: 'absolute',
                    bottom: '-2px',
                    left: '-2px',
                    width: '24px',
                    height: '24px',
                    backgroundColor: '#1c1f26',
                    border: '2px solid #ffffff',
                    borderRadius: '6px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxShadow: '0 2px 5px rgba(0,0,0,0.5)',
                    zIndex: 2,
                  }}
                  title="Board Shortcut"
                >
                  <CornerUpRight size={15} color="#ffffff" strokeWidth={3} />
                </div>
              )}
            </div>
            {!inColumn && isSelected && (
              <div
                className="card-quick-connect-handle"
                title="Drag to connect"
                onMouseDown={(e) => handleQuickConnectStart(e, el)}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  handleQuickConnectStart(e, el);
                }}
                onTouchStart={(e) => e.stopPropagation()}
              />
            )}
            {isEditing ? (
              <input
                type="text"
                autoFocus
                className="board-inline-rename-input centered"
                defaultValue={el.content.title || 'New Board'}
                onClick={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onBlur={(e) => {
                  if (e.target.value !== (el.content.title || 'New Board')) {
                    onContentChange(el.id, { ...el.content, title: e.target.value });
                  }
                  onSetEditingElement(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === 'Escape') {
                    e.currentTarget.blur();
                  }
                }}
              />
            ) : (
              <div 
                className="board-title-text" 
                onClick={(e) => {
                  if (isSelected && elementSelectedAtPointerDownRef.current && !dragOccurredRef.current) {
                    e.stopPropagation();
                    onSetEditingElement(el.id);
                  }
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  lastDoubleClickTimeRef.current = Date.now();
                  onSetEditingElement(el.id);
                }}
                title="Double-click name to rename board"
              >
                {el.content.title || 'New Board'}
              </div>
            )}
            <div className="board-subtitle-text">{badge.cards}</div>
          </div>
      );
    }

    const cardWidth = el.width || 340;
    const cardHeight = el.height || 60;
    const isCustomResizedVideo = el.element_type === 'link' && Boolean(el.content?.url && el.content.url.match(/youtube\.com|youtu\.be|vimeo|mp4|twitch/i)) && (el.height || 60) > 100;

    const isComment = el.element_type === 'comment';
    const isSimCard = el.element_type === 'variable' || el.element_type === 'curve' || el.element_type === 'collection' || el.element_type === 'record' || el.element_type === 'entry'
      || el.element_type === 'simulation' || el.element_type === 'matrix' || el.element_type === 'sweep';
    const isPinnedComment = isComment && Boolean(el.content?.is_pinned);
    const customBg = el.style?.background_color;
    const topStrip = el.style?.top_strip_color;
    const useDarkText = isLightColor(customBg);
    const isThisResizing = Boolean(dragRef.current?.isResize && dragRef.current?.elementId === el.id);
    const liveW = isThisResizing && dragRef.current?.liveWidth ? dragRef.current.liveWidth : cardWidth;
    const liveH = isThisResizing && dragRef.current?.liveHeight ? dragRef.current.liveHeight : cardHeight;
    const dragItem = isDragging ? dragRef.current?.dragGroup.find(g => g.id === el.id) : null;
    const posX = (dragItem && dragItem.currentX !== undefined) ? dragItem.currentX : el.x;
    const posY = (dragItem && dragItem.currentY !== undefined) ? dragItem.currentY : el.y;
    const cardTransform = isThisResizing
      ? `translate(${Math.round(el.x)}px, ${Math.round(el.y)}px)`
      : (isDragging
            ? `translate(${posX}px, ${posY}px)`
          : `translate(${Math.round(el.x)}px, ${Math.round(el.y)}px)`);
    const beingDrawn = drawing?.element?.id === el.id;
    const pointerHandlers = {
      onPointerDown: (e: React.PointerEvent) => {
        if (customMouseDown) {
          customMouseDown(e as any, el);
        } else {
          handleElementMouseDown(e, el, false, undefined, inColumn);
        }
      },
      onMouseDown: (e: React.MouseEvent) => {
        if (customMouseDown) {
          customMouseDown(e, el);
        } else {
          handleElementMouseDown(e, el, false, undefined, inColumn);
        }
      },
      onDoubleClick: (e: React.MouseEvent) => {
        e.stopPropagation();
        lastDoubleClickTimeRef.current = Date.now();
        onSetEditingElement(el.id);
      },
      onClick: (e: React.MouseEvent) => {
        e.stopPropagation();
        if (Date.now() - lastPinchEndTimeRef.current < 300) return;
        if (dragOccurredRef.current) {
          dragOccurredRef.current = false;
          return;
        }
        if (e.ctrlKey || e.metaKey || isSpacePressedRef.current) return;
        const now = Date.now();
        const isDoubleTapOnEl = Boolean(
          lastElementTapRef.current &&
          lastElementTapRef.current.id === el.id &&
          (now - lastElementTapRef.current.time < 380) &&
          (Math.hypot(e.clientX - lastElementTapRef.current.x, e.clientY - lastElementTapRef.current.y) < 35)
        );
        lastElementTapRef.current = { id: el.id, time: now, x: e.clientX, y: e.clientY };
        if (isDoubleTapOnEl) {
          lastDoubleClickTimeRef.current = now;
          if (!isEditing) {
            onSetEditingElement(el.id);
          }
          return;
        }
        if (latest.current.selectedElementId !== el.id || latest.current.selectedIds.length > 1) {
          onSelectElement(el.id);
          if (onMultiSelect) onMultiSelect([el.id]);
        }
      },
      onContextMenu: (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (isTouchHoldContextMenu(e)) return;
        onContextMenu(e, el);
      },
    };
    const card = (
      <div
        key={el.id}
        id={`milanote-el-${el.id}`}
        className={`milanote-card ${isSelected ? 'selected' : ''} ${isEditing ? 'editing' : ''} ${isDragging ? 'dragging' : ''} ${inColumn ? 'column-inner-card' : ''} ${el.element_type === 'note' ? 'note-card-wrapper' : ''} ${el.element_type === 'task_list' ? 'task-list-card-wrapper' : ''} ${el.element_type === 'image' ? 'image-card-wrapper' : ''} ${el.element_type === 'image' && el.style?.is_transparent ? 'image-transparent' : ''} ${el.element_type === 'link' ? 'link-card-wrapper' : ''} ${el.element_type === 'link' && !Boolean(el.content?.url && el.content.url.trim().length > 0) ? 'link-empty-wrapper' : ''} ${el.element_type === 'table' ? 'table-card-wrapper' : ''} ${isComment ? 'comment-card-wrapper' : ''} ${isStrokeCard(el.element_type) ? `${el.element_type}-card-wrapper` : ''} ${isSimCard ? `sim-card-wrapper sim-${el.element_type}-wrapper` : ''} ${dragOverTaskListId === el.id ? 'task-list-merge-target' : ''}`}
        style={inColumn ? {
          backgroundColor: customBg || undefined,
          color: useDarkText ? '#2d3340' : undefined,
          minHeight: (el.element_type === 'note' || el.element_type === 'task_list' || el.element_type === 'link') ? 60 : undefined,
          height: 'auto',
          ...(isDragging && dragRef.current?.hasExceededThreshold && !dragRef.current?.isResize ? { position: 'fixed', zIndex: 999999 } : {})
        } : {
          transform: cardTransform,
          width: el.element_type === 'table' ? 'fit-content' : (isPinnedComment ? 18 : liveW),
          height: (inColumn || el.element_type === 'task_list' || isComment || isSimCard || (el.element_type === 'image' && Boolean(el.content?.show_caption)) || el.element_type === 'table' || (el.element_type === 'note' && !el.style?.is_custom_height && !isThisResizing && (!el.height || el.height <= 60)) || (el.element_type === 'link' && !el.style?.is_custom_size && !isThisResizing && (!el.height || el.height <= 60))) ? 'auto' : liveH,
          minHeight: (el.element_type === 'entry' && el.style?.is_custom_size) ? liveH : isSimCard ? 0 : (el.element_type === 'task_list' || (el.element_type === 'note' && !el.style?.is_custom_height && !isThisResizing && (!el.height || el.height <= 60)) || (el.element_type === 'link' && !el.style?.is_custom_size && !isThisResizing && (!el.height || el.height <= 60))) ? 60 : ((isComment || el.element_type === 'table') ? 0 : Math.min(60, liveH)),
          // Design cards grow a form while edited; lift them so it isn't hidden under neighbours.
          zIndex: isDragging ? 99999 : (isComment ? 50000 + (el.z_index || 0) : (isSimCard && isEditing ? 40000 : (el.z_index || 10))),
          backgroundColor: customBg || undefined,
          color: useDarkText ? '#2d3340' : undefined,
          opacity: 1,
          visibility: beingDrawn ? 'hidden' : undefined,
        }}
        {...pointerHandlers}
        >
          {renderVersionsBadge(el)}
            {renderPins(el)}
          {Boolean(topStrip) && !isComment && (
            <div className="note-top-strip-bar" style={{ backgroundColor: topStrip }} />
          )}
          <div className="card-body">
            {renderCardContent(el, inColumn, customMouseDown)}
          </div>

          {!inColumn && !isComment && el.element_type !== 'task_list' && (
            <div
              className="card-diagonal-grip-se"
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleElementMouseDown(e, el, true, 'se');
              }}
              onTouchStart={(e) => {
                if (e.cancelable) e.preventDefault();
                e.stopPropagation();
              }}
              onTouchMove={(e) => {
                if (e.cancelable) e.preventDefault();
                e.stopPropagation();
              }}
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleElementMouseDown(e, el, true, 'se');
              }}
            />
          )}
          {isSelected && (
            <div
              className="card-quick-connect-handle"
              title="Drag to connect"
              onMouseDown={(e) => handleQuickConnectStart(e, el)}
              onPointerDown={(e) => {
                e.stopPropagation();
                handleQuickConnectStart(e, el);
              }}
              onTouchStart={(e) => e.stopPropagation()}
            />
          )}
        </div>
    );
    if (el.element_type !== 'drawing' || inColumn) return card;
    return (
      <React.Fragment key={el.id}>
        <div
          className="drawing-hit-area"
          style={{ transform: `translate(${Math.round(el.x)}px, ${Math.round(el.y)}px)`, width: liveW, height: liveH }}
          {...pointerHandlers}
        />
        {card}
      </React.Fragment>
    );
  };

  /** Everything outside the element itself that changes how its card looks must be listed here. */
  const renderCard = (el: Element, inColumn: boolean) => {
    const isSelected = selectedElementId === el.id || selectedIds.includes(el.id);
    const isEditing = editingElementId === el.id;
    const drag = dragRef.current;
    const live =
      activeDragId === el.id ||
      Boolean(drag && (drag.elementId === el.id || drag.dragGroup.some((g) => g.id === el.id))) ||
      // Columns draw other cards, and an open table has a selection of its own.
      el.element_type === 'column' ||
      (el.element_type === 'table' && (isSelected || isEditing));
    const isHoverTarget = Boolean(hoveredBoardId) && (hoveredBoardId === el.id || hoveredBoardId === el.content?.target_board_id);
    const view = [
      inColumn, isSelected, isEditing, isHoverTarget, versionCounts[el.id] || '', pins[el.id]?.join('\n') || '',
      renamingLinkId === el.id,
      dragOverTaskListId === el.id,
      drawing?.element?.id === el.id,
      el.element_type === 'image' || el.element_type === 'entry' ? scale : '',
    ].join();
    const dep = el.element_type === 'table' ? simRegistry : el.element_type === 'comment' ? elements : null;
    return <CardSlot key={el.id} el={el} view={view} dep={dep} live={live} render={() => renderStandardCard(el, inColumn)} />;
  };

  const getSelectionRect = () => {
    // The ref is ahead of the state while the box is being dragged.
    const box = selectionBox && (selectionRef.current || selectionBox);
    return box && (Math.abs(box.currentX - box.startX) > 2 || Math.abs(box.currentY - box.startY) > 2) ? {
      left: Math.min(box.startX, box.currentX),
      top: Math.min(box.startY, box.currentY),
      width: Math.abs(box.currentX - box.startX),
      height: Math.abs(box.currentY - box.startY)
    } : null;
  };

  const gridStyle = getGridStyle(pan.x, pan.y, scale, minScaleRef.current);

  return (
    <>
    <div
      ref={containerRef}
      className={`canvas-viewport ${isSpacePressed ? 'space-pressed' : ''} ${isPanning ? 'is-panning' : ''}`}
      data-pan-x={pan.x}
      data-pan-y={pan.y}
      onPointerDownCapture={(e) => commitFieldOnPress(e.target)}
      onPointerDown={handlePointerDown}
      onMouseDown={handlePointerDown}
      onDoubleClick={handleDoubleClick}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (isTouchHoldContextMenu(e)) return;
        const target = e.target as HTMLElement;
        if (target === containerRef.current || target.classList.contains('canvas-viewport') || target.classList.contains('canvas-plane') || target.classList.contains('canvas-viewport-grid')) {
          onContextMenu(e, null, screenToCanvas(e.clientX, e.clientY));
        }
      }}
    >
      <div
        ref={gridRef}
        className="canvas-viewport-grid"
        style={gridStyle}
      />

      <div
        ref={planeRef}
        className="canvas-plane"
        style={{
          transform: `translate(${Math.round(pan.x)}px, ${Math.round(pan.y)}px) scale(${scale})`,
        }}
      >
        <LiveLayer listeners={selectionLayerRef.current}>
          {() => {
            const rect = getSelectionRect();
            return rect && <div className="rubber-band-selection" style={rect} />;
          }}
        </LiveLayer>

        {/* INTERACTIVE LINES LAYER (BASE SVG UNDER CARDS FOR UNSELECTED LINES) */}
        <LiveLayer listeners={lineLayersRef.current}>{() => (
        <svg
          className="milanote-lines-layer"
          shapeRendering="geometricPrecision"
          style={{ position: 'absolute', top: 0, left: 0, width: '1px', height: '1px', overflow: 'visible', zIndex: 12, pointerEvents: 'none' }}
        >
          <defs>
            {lineElements.map((el) => {
              const col = el.style?.line_color || '#a8b0c0';
              const sArrow = el.style?.start_arrow || 'none';
              const eArrow = el.style?.end_arrow === undefined ? 'arrow' : el.style?.end_arrow;
              const markerSize = 8 + (el.style?.line_weight || 2);
              return (
                <React.Fragment key={`defs-${el.id}`}>
                  {sArrow === 'arrow' && (
                    <marker id={`arrow-start-${el.id}`} viewBox="0 0 10 10" refX="2" refY="5" markerUnits="userSpaceOnUse" markerWidth={markerSize} markerHeight={markerSize} orient="auto">
                      <path d="M 10 0 L 0 5 L 10 10 z" fill={col} />
                    </marker>
                  )}
                  {eArrow === 'arrow' && (
                    <marker id={`arrow-end-${el.id}`} viewBox="0 0 10 10" refX="8" refY="5" markerUnits="userSpaceOnUse" markerWidth={markerSize} markerHeight={markerSize} orient="auto">
                      <path d="M 0 0 L 10 5 L 0 10 z" fill={col} />
                    </marker>
                  )}
                </React.Fragment>
              );
            })}
          </defs>

          {lineElements.map((el) => {
            const isSelected = selectedElementId === el.id || selectedIds.includes(el.id);
            const content = (lineDragPreview?.lineId === el.id ? lineDragPreview.content : el.content) || {};
            const style = el.style || {};
            const col = style.line_color || '#a8b0c0';
            const weight = style.line_weight || 2;
            const isDashed = Boolean(style.is_dashed);
            const sArrow = style.start_arrow || 'none';
            const eArrow = style.end_arrow === undefined ? 'arrow' : style.end_arrow;

            const s = computeLineEndpoint(el, content, true);
            const e = computeLineEndpoint(el, content, false);
            const { main } = computeBezierCurve(s, e, content);

            const isInteracting = isSelected || activeLineHandleDrag === el.id;

            return (
              <g key={el.id}>
                {/* INVISIBLE WIDER HIT TARGET FOR CLICK SELECTING AND DRAGGING LINE */}
                <path
                  d={`M ${main.p0.x} ${main.p0.y} Q ${main.p1.x} ${main.p1.y} ${main.p2.x} ${main.p2.y}`}
                  stroke="transparent"
                  strokeWidth={Math.max(16, weight + 12)}
                  fill="none"
                  style={{ cursor: 'move', pointerEvents: 'auto' }}
                  onClick={(evt) => {
                    evt.stopPropagation();
                    if (evt.ctrlKey || evt.metaKey || isSpacePressedRef.current) return;
                    onSelectElement(el.id);
                    if (onMultiSelect) onMultiSelect([el.id]);
                  }}
                  onMouseDown={(evt) => handleLineMouseDown(evt, el)}
                  onPointerDown={(evt) => handleLineMouseDown(evt, el)}
                  onTouchStart={(evt) => evt.stopPropagation()}
                  onContextMenu={(evt) => {
                    evt.preventDefault();
                    evt.stopPropagation();
                    if (isTouchHoldContextMenu(evt)) return;
                    onContextMenu(evt, el);
                  }}
                />
                {/* VISIBLE CURVED LINE (WHEN UNSELECTED, SHOWN UNDER CARDS) */}
                {!isInteracting && (
                  <path
                    d={`M ${main.p0.x} ${main.p0.y} Q ${main.p1.x} ${main.p1.y} ${main.p2.x} ${main.p2.y}`}
                    stroke={col}
                    strokeWidth={weight}
                    strokeDasharray={isDashed ? `${Math.max(6, weight * 3)} ${Math.max(4, weight * 2)}` : undefined}
                    fill="none"
                    markerStart={sArrow === 'arrow' ? `url(#arrow-start-${el.id})` : undefined}
                    markerEnd={eArrow === 'arrow' ? `url(#arrow-end-${el.id})` : undefined}
                    style={{ pointerEvents: 'none' }}
                  />
                )}
              </g>
            );
          })}
        </svg>
        )}</LiveLayer>

        {columns.map((column) => renderCard(column, false))}

        {rootElements.map((el) => renderCard(el, false))}

        {/* INTERACTIVE OVERLAY FOR SELECTED LINES, HANDLES, AND SNAP MARKERS ABOVE CARDS */}
        <LiveLayer listeners={lineLayersRef.current}>{() => (
        <svg
          className="milanote-lines-interactive-overlay"
          shapeRendering="geometricPrecision"
          style={{ position: 'absolute', top: 0, left: 0, width: '1px', height: '1px', overflow: 'visible', zIndex: 9999, pointerEvents: 'none' }}
        >
          <defs>
            {lineElements.map((el) => {
              const col = el.style?.line_color || '#a8b0c0';
              const sArrow = el.style?.start_arrow || 'none';
              const eArrow = el.style?.end_arrow === undefined ? 'arrow' : el.style?.end_arrow;
              const markerSize = 8 + (el.style?.line_weight || 2);
              return (
                <React.Fragment key={`defs-overlay-${el.id}`}>
                  {sArrow === 'arrow' && (
                    <marker id={`arrow-start-selected-${el.id}`} viewBox="0 0 10 10" refX="2" refY="5" markerUnits="userSpaceOnUse" markerWidth={markerSize} markerHeight={markerSize} orient="auto">
                      <path d="M 10 0 L 0 5 L 10 10 z" fill={col} />
                    </marker>
                  )}
                  {eArrow === 'arrow' && (
                    <marker id={`arrow-end-selected-${el.id}`} viewBox="0 0 10 10" refX="8" refY="5" markerUnits="userSpaceOnUse" markerWidth={markerSize} markerHeight={markerSize} orient="auto">
                      <path d="M 0 0 L 10 5 L 0 10 z" fill={col} />
                    </marker>
                  )}
                </React.Fragment>
              );
            })}
          </defs>

          {lineElements.map((el) => {
            const isSelected = selectedElementId === el.id || selectedIds.includes(el.id);
            const content = (lineDragPreview?.lineId === el.id ? lineDragPreview.content : el.content) || {};
            const style = el.style || {};
            const weight = style.line_weight || 2;
            const isDashed = Boolean(style.is_dashed);
            const sArrow = style.start_arrow || 'none';
            const eArrow = style.end_arrow === undefined ? 'arrow' : style.end_arrow;

            const isInteracting = isSelected || activeLineHandleDrag === el.id;
            if (!isInteracting) return null;

            const s = computeLineEndpoint(el, content, true);
            const e = computeLineEndpoint(el, content, false);
            const { main, startSegment, endSegment, vertex } = computeBezierCurve(s, e, content);

            return (
              <g key={`overlay-${el.id}`}>
                {/* DOTTED GUIDELINES TO CENTER WHEN SELECTED */}
                {s.anchor === 'center' && s.box && startSegment && (
                  <>
                    <path d={`M ${startSegment.p0.x} ${startSegment.p0.y} Q ${startSegment.p1.x} ${startSegment.p1.y} ${startSegment.p2.x} ${startSegment.p2.y}`} stroke="#8592a6" strokeWidth="1.5" strokeDasharray="3 3" fill="none" style={{ pointerEvents: 'none' }} />
                    <circle cx={s.cx} cy={s.cy} r={4} fill="#ffffff" stroke="#2b2d31" strokeWidth="1.5" style={{ pointerEvents: 'none' }} />
                  </>
                )}
                {e.anchor === 'center' && e.box && endSegment && (
                  <>
                    <path d={`M ${endSegment.p0.x} ${endSegment.p0.y} Q ${endSegment.p1.x} ${endSegment.p1.y} ${endSegment.p2.x} ${endSegment.p2.y}`} stroke="#8592a6" strokeWidth="1.5" strokeDasharray="3 3" fill="none" style={{ pointerEvents: 'none' }} />
                    <circle cx={e.cx} cy={e.cy} r={4} fill="#ffffff" stroke="#2b2d31" strokeWidth="1.5" style={{ pointerEvents: 'none' }} />
                  </>
                )}
                {/* INVISIBLE WIDER HIT TARGET FOR DRAGGING SELECTED LINE */}
                <path
                  d={`M ${main.p0.x} ${main.p0.y} Q ${main.p1.x} ${main.p1.y} ${main.p2.x} ${main.p2.y}`}
                  stroke="transparent"
                  strokeWidth={Math.max(16, weight + 12)}
                  fill="none"
                  style={{ cursor: 'move', pointerEvents: 'auto' }}
                  onMouseDown={(evt) => handleLineMouseDown(evt, el)}
                  onPointerDown={(evt) => handleLineMouseDown(evt, el)}
                  onTouchStart={(evt) => evt.stopPropagation()}
                  onContextMenu={(evt) => {
                    evt.preventDefault();
                    evt.stopPropagation();
                    if (isTouchHoldContextMenu(evt)) return;
                    onContextMenu(evt, el);
                  }}
                />
                {/* VISIBLE SELECTED CURVED LINE ABOVE CARDS */}
                <path
                  d={`M ${main.p0.x} ${main.p0.y} Q ${main.p1.x} ${main.p1.y} ${main.p2.x} ${main.p2.y}`}
                  stroke={style.line_color || '#a8b0c0'}
                  strokeWidth={Math.max(2, weight)}
                  strokeDasharray={isDashed ? `${Math.max(6, weight * 3)} ${Math.max(4, weight * 2)}` : undefined}
                  fill="none"
                  markerStart={sArrow === 'arrow' ? `url(#arrow-start-selected-${el.id})` : undefined}
                  markerEnd={eArrow === 'arrow' ? `url(#arrow-end-selected-${el.id})` : undefined}
                  style={{ pointerEvents: 'none' }}
                />
                {/* INTERACTIVE DRAG HANDLES WITH LARGE TOUCH TARGETS */}
                {/* START ENDPOINT */}
                <circle
                  cx={s.x}
                  cy={s.y}
                  r={22}
                  fill="transparent"
                  style={{ pointerEvents: 'auto', cursor: 'grab', touchAction: 'none' }}
                  onMouseDown={(evt) => {
                    evt.stopPropagation();
                    lineHandleDragRef.current = {
                      lineId: el.id,
                      handle: 'start',
                      startMouseX: evt.clientX,
                      startMouseY: evt.clientY,
                      hasExceededThreshold: false,
                    };
                    setActiveLineHandleDrag(el.id);
                  }}
                  onPointerDown={(evt) => {
                    evt.stopPropagation();
                    evt.preventDefault();
                    try { (evt.target as any).setPointerCapture?.(evt.pointerId); } catch (_) {}
                    lineHandleDragRef.current = {
                      lineId: el.id,
                      handle: 'start',
                      startMouseX: evt.clientX,
                      startMouseY: evt.clientY,
                      hasExceededThreshold: false,
                    };
                    setActiveLineHandleDrag(el.id);
                  }}
                  onTouchStart={(evt) => evt.stopPropagation()}
                />
                <circle
                  cx={s.x}
                  cy={s.y}
                  r={5}
                  className="line-handle-circle"
                  style={{ pointerEvents: 'none' }}
                />

                {/* MIDDLE (VERTEX / CURVE BEND) */}
                <circle
                  cx={vertex.x}
                  cy={vertex.y}
                  r={22}
                  fill="transparent"
                  style={{ pointerEvents: 'auto', cursor: 'grab', touchAction: 'none' }}
                  onMouseDown={(evt) => {
                    evt.stopPropagation();
                    lineHandleDragRef.current = {
                      lineId: el.id,
                      handle: 'middle',
                      startMouseX: evt.clientX,
                      startMouseY: evt.clientY,
                      hasExceededThreshold: false,
                    };
                    setActiveLineHandleDrag(el.id);
                  }}
                  onPointerDown={(evt) => {
                    evt.stopPropagation();
                    evt.preventDefault();
                    try { (evt.target as any).setPointerCapture?.(evt.pointerId); } catch (_) {}
                    lineHandleDragRef.current = {
                      lineId: el.id,
                      handle: 'middle',
                      startMouseX: evt.clientX,
                      startMouseY: evt.clientY,
                      hasExceededThreshold: false,
                    };
                    setActiveLineHandleDrag(el.id);
                  }}
                  onTouchStart={(evt) => evt.stopPropagation()}
                />
                <circle
                  cx={vertex.x}
                  cy={vertex.y}
                  r={5}
                  className="line-handle-circle"
                  style={{ pointerEvents: 'none' }}
                />

                {/* END ENDPOINT */}
                <circle
                  cx={e.x}
                  cy={e.y}
                  r={22}
                  fill="transparent"
                  style={{ pointerEvents: 'auto', cursor: 'grab', touchAction: 'none' }}
                  onMouseDown={(evt) => {
                    evt.stopPropagation();
                    lineHandleDragRef.current = {
                      lineId: el.id,
                      handle: 'end',
                      startMouseX: evt.clientX,
                      startMouseY: evt.clientY,
                      hasExceededThreshold: false,
                    };
                    setActiveLineHandleDrag(el.id);
                  }}
                  onPointerDown={(evt) => {
                    evt.stopPropagation();
                    evt.preventDefault();
                    try { (evt.target as any).setPointerCapture?.(evt.pointerId); } catch (_) {}
                    lineHandleDragRef.current = {
                      lineId: el.id,
                      handle: 'end',
                      startMouseX: evt.clientX,
                      startMouseY: evt.clientY,
                      hasExceededThreshold: false,
                    };
                    setActiveLineHandleDrag(el.id);
                  }}
                  onTouchStart={(evt) => evt.stopPropagation()}
                />
                <circle
                  cx={e.x}
                  cy={e.y}
                  r={5}
                  className="line-handle-circle"
                  style={{ pointerEvents: 'none' }}
                />
              </g>
            );
          })}

          {/* VISUAL SNAP MARKERS (DEFAULT: CENTER; ADVANCED: 4 EDGE MIDPOINTS) DURING ENDPOINT DRAGGING */}
          {hoveredLineTarget && (
            <g style={{ pointerEvents: 'none' }}>
              {(lineSnapMode === 'center' || hoveredLineTarget.isBoard ? [
                { x: hoveredLineTarget.box.x + hoveredLineTarget.box.width / 2, y: hoveredLineTarget.box.y + hoveredLineTarget.box.height / 2 },
              ] : [
                { x: hoveredLineTarget.box.x + hoveredLineTarget.box.width / 2, y: hoveredLineTarget.box.y },
                { x: hoveredLineTarget.box.x + hoveredLineTarget.box.width / 2, y: hoveredLineTarget.box.y + hoveredLineTarget.box.height },
                { x: hoveredLineTarget.box.x, y: hoveredLineTarget.box.y + hoveredLineTarget.box.height / 2 },
                { x: hoveredLineTarget.box.x + hoveredLineTarget.box.width, y: hoveredLineTarget.box.y + hoveredLineTarget.box.height / 2 },
              ]).map((pt, idx) => (
                <circle
                  key={`snap-pt-${idx}`}
                  cx={pt.x}
                  cy={pt.y}
                  r={5.5}
                  fill="#ffffff"
                  stroke="#3c7eff"
                  strokeWidth="2"
                  style={{ filter: 'drop-shadow(0 0 5px rgba(60, 126, 255, 0.9))' }}
                />
              ))}
            </g>
          )}
        </svg>
        )}</LiveLayer>

        {/* LINE LABEL PILLS IN HTML LAYER OVER SVG */}
        <LiveLayer listeners={lineLayersRef.current}>{() => lineElements.map((el) => {
          const content = (lineDragPreview?.lineId === el.id ? lineDragPreview.content : el.content) || {};
          const showLabel = Boolean(content.show_label || (content.label && content.label.trim().length > 0));
          if (!showLabel) return null;

          const s = computeLineEndpoint(el, content, true);
          const e = computeLineEndpoint(el, content, false);
          const { vertex } = computeBezierCurve(s, e, content);
          const isEditing = editingLineLabelId === el.id;

          return (
            <div
              key={`label-${el.id}`}
              className="line-floating-label"
              style={{ left: vertex.x, top: vertex.y, zIndex: 10000, cursor: isEditing ? 'text' : 'pointer' }}
              onClick={(evt) => evt.stopPropagation()}
              onMouseDown={(evt) => {
                evt.stopPropagation();
                if (!isEditing) {
                  lineHandleDragRef.current = {
                    lineId: el.id,
                    handle: 'middle',
                    startMouseX: evt.clientX,
                    startMouseY: evt.clientY,
                    hasExceededThreshold: false,
                  };
                  setActiveLineHandleDrag(el.id);
                }
              }}
              onPointerDown={(evt) => {
                evt.stopPropagation();
                if (!isEditing) {
                  try { (evt.target as any).setPointerCapture?.(evt.pointerId); } catch (_) {}
                  lineHandleDragRef.current = {
                    lineId: el.id,
                    handle: 'middle',
                    startMouseX: evt.clientX,
                    startMouseY: evt.clientY,
                    hasExceededThreshold: false,
                  };
                  setActiveLineHandleDrag(el.id);
                }
              }}
              onTouchStart={(evt) => evt.stopPropagation()}
              onDoubleClick={(evt) => {
                evt.stopPropagation();
                lastDoubleClickTimeRef.current = Date.now();
                setEditingLineLabelId(el.id);
              }}
            >
              {isEditing ? (
                <input
                  autoFocus
                  value={content.label ?? 'Label'}
                  onChange={(evt) => {
                    const nextLabel = evt.target.value;
                    onContentChange(el.id, { ...content, label: nextLabel });
                  }}
                  onBlur={() => setEditingLineLabelId(null)}
                  onKeyDown={(evt) => {
                    if (evt.key === 'Enter') setEditingLineLabelId(null);
                  }}
                  placeholder="Label..."
                />
              ) : (
                <span style={{ padding: '0 4px', userSelect: 'none', pointerEvents: 'none' }}>
                  {content.label ? interpolateText(content.label, simRegistry) : 'Label'}
                </span>
              )}
            </div>
          );
        })}</LiveLayer>
      </div>

      {/* COPIES OF THE CARDS BEING MOVED (see dragGhosts.ts) */}
      <div ref={ghostLayerRef} className="drag-ghost-layer" />

      {/* FLOATING INLINE COMMENT BUBBLE */}
      {activeInlineComment && (() => {
        const targetEl = elements.find(x => x.id === activeInlineComment.elementId);
        if (!targetEl) return null;
        return (
          <InlineCommentBubble
            targetEl={targetEl}
            activeInlineComment={activeInlineComment}
            onClose={() => setActiveInlineComment(null)}
            onContentChange={onContentChange}
          />
        );
      })()}

      {/* CANVAS HORIZONTAL & VERTICAL SCROLLBARS */}
      {scrollbarMetrics.showH && (
        <div
          className="canvas-scrollbar-h"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => handleScrollbarMouseDown('h', e)}
        >
          <div
            ref={hThumbRef}
            className={`canvas-scrollbar-thumb ${scrollbarDragRef.current?.axis === 'h' ? 'dragging' : ''}`}
            style={{
              left: `${scrollbarMetrics.thumbLeftPct}%`,
              width: `${scrollbarMetrics.thumbWidthPct}%`,
              height: '100%',
            }}
          />
        </div>
      )}
      {scrollbarMetrics.showV && (
        <div
          className="canvas-scrollbar-v"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => handleScrollbarMouseDown('v', e)}
        >
          <div
            ref={vThumbRef}
            className={`canvas-scrollbar-thumb ${scrollbarDragRef.current?.axis === 'v' ? 'dragging' : ''}`}
            style={{
              top: `${scrollbarMetrics.thumbTopPct}%`,
              height: `${scrollbarMetrics.thumbHeightPct}%`,
              width: '100%',
            }}
          />
        </div>
      )}

      {/* FLOATING ZOOM LEVEL OSD PILL */}
      <div
        ref={zoomOsdRef}
        className="canvas-zoom-osd"
        aria-live="polite"
      >
        <span ref={zoomOsdValRef} className="canvas-zoom-osd-val" />
      </div>

      <UnsortedDrawer
        isOpen={Boolean(isUnsortedDrawerOpen)}
        onClose={() => onCloseUnsortedDrawer && onCloseUnsortedDrawer()}
        unsortedElements={unsortedElements || []}
        onMoveToCanvas={(el, x, y) => onMoveFromUnsortedToCanvas && onMoveFromUnsortedToCanvas(el, x, y)}
        onReorder={(src, tgt) => onUnsortedReorder && onUnsortedReorder(src, tgt)}
        onSelectElement={onSelectElement}
        selectedElementId={selectedElementId}
        selectedIds={selectedIds}
        onMultiSelect={onMultiSelect}
        onDropNewTool={(tool) => onDropTool && onDropTool(tool, 100, 100, undefined, true)}
        renderElement={(el, onMouseDown) => renderStandardCard(el, true, onMouseDown)}
      />

      {/* FLOATING TOOL PLACEMENT BANNER (TAP-TO-PLACE - TASK 2.8) */}
      {activeTool && activeTool !== 'select' && (
        <div className="canvas-tool-placement-banner" onClick={(e) => e.stopPropagation()}>
          <div className="placement-indicator-dot" />
          <span className="placement-text">
            Tap canvas to place <strong>{TOOL_LABELS[activeTool] || activeTool}</strong>
          </span>
          <button
            className="placement-action-btn"
            onClick={() => {
              const centerScreenX = window.innerWidth / 2;
              const centerScreenY = window.innerHeight / 2;
              const cPos = screenToCanvas(centerScreenX, centerScreenY);
              const offset = activeTool === 'nested_board' ? 40 : 20;
              onDropTool(activeTool, Math.round(cPos.x - offset), Math.round(cPos.y - offset));
              onSelectTool?.('select');
            }}
            title="Place in center of canvas"
          >
            Place in Center
          </button>
          <button
            className="placement-cancel-btn"
            onClick={() => onSelectTool?.('select')}
            title="Cancel tool placement"
          >
            ✕
          </button>
        </div>
      )}

    </div>
    {drawing && drawingSetup && (
      <StrokeEditor
        strokes={drawingSetup.strokes}
        viewport={drawingSetup.viewport}
        unit={drawingSetup.unit}
        onSave={(strokes) => onSaveDrawing(drawingSetup.strokes, strokes)}
        onClose={onCloseDrawing}
      />
    )}
    </>
  );
};
