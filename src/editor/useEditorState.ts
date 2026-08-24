import { useCallback, useMemo, useState } from 'react';
import type { TrackKind } from '@/platform';
import { nextRailDetail, type RailAction, type RailDetail } from './railView';
import { newZoomClipShape } from './zoomClipRange';
import {
  CANVAS_PRESETS,
  DEFAULT_CAM_TRANSFORM,
  DEFAULT_TRANSFORM,
  DEFAULT_ZOOM_CLIP_ZOOM,
  genSceneId,
  genTrimClipId,
  genZoomClipId,
  type BubbleCorner,
  type CanvasSize,
  type EditorProject,
  type Layout,
  type Orientation,
  type Scene,
  type SecondarySource,
  type SourceRole,
  type SourceTransform,
  type TrimClip,
  type ZoomClip,
} from './types';

/**
 * Single source of truth for the editor. Keeps project immutable-ish
 * (setState replaces), provides typed mutators for the operations the UI
 * actually performs. Undo/redo intentionally deferred.
 */
export function useEditorState(initial: EditorProject | null) {
  const [project, setProject] = useState<EditorProject | null>(initial);
  const [selectedSceneId, setSelectedSceneId] = useState<string | null>(null);
  // Trim-clip selection is tracked for keyboard delete + highlight on the
  // Trim lane. It's mutually exclusive with zoom-clip selection — selecting
  // one drops the other so the keyboard handler always has a single target
  // — but it stays outside the rail's slot, having no level 2 of its own.
  const [selectedTrimClipId, setSelectedTrimClipId] = useState<string | null>(null);
  // The rail's level 2, if the user has navigated to one. A single slot
  // rather than a flag per panel, so "transcript open behind a selected
  // clip" is not a state anything has to have an opinion about — it can't
  // be constructed. Nothing is buffered behind it: transcript corrections
  // are written through as they're typed, so leaving by any route can
  // never cost the user an edit.
  const [detailSlot, setDetailSlot] = useState<RailDetail>(null);

  /** The only thing that moves the slot. Every decision about what an
   *  action does to it lives in `nextRailDetail`, not here. */
  const dispatchRail = useCallback((action: RailAction) => {
    setDetailSlot((detail) => nextRailDetail(detail, action));
  }, []);

  const selectedScene = useMemo(
    () => project?.scenes.find((s) => s.id === selectedSceneId) ?? null,
    [project, selectedSceneId],
  );

  const detailClipId = detailSlot?.kind === 'zoom-clip' ? detailSlot.clipId : null;

  const selectedZoomClip = useMemo(() => {
    if (!detailClipId || !selectedScene) return null;
    return selectedScene.zoomClips.find((c) => c.id === detailClipId) ?? null;
  }, [selectedScene, detailClipId]);

  // What the rail actually shows, as against `detailSlot`, which is where
  // the user navigated. The two differ only when the slot holds a clip id
  // the current scene can't resolve — clip gone, scene switched — which
  // would be a rail offering settings for something that isn't there, so
  // it reads as level 1 whatever the slot says. This derivation is the net
  // that makes a stuck rail unreachable; the `clip-removed` action states
  // the same intent explicitly on top of it.
  const railDetail: RailDetail =
    detailSlot?.kind === 'zoom-clip' && !selectedZoomClip ? null : detailSlot;

  // Derived, not stored beside the slot, so the timeline's highlight and
  // the rail can never disagree about which clip is being edited.
  const selectedZoomClipId = selectedZoomClip?.id ?? null;

  const selectedTrimClip = useMemo(() => {
    if (!selectedTrimClipId || !selectedScene) return null;
    return selectedScene.trimClips.find((c) => c.id === selectedTrimClipId) ?? null;
  }, [selectedScene, selectedTrimClipId]);

  /** Select a zoom clip. Also selects its parent scene (the clip lives
   *  in it) and drops any trim-clip selection so the keyboard delete
   *  handler has one unambiguous target. Navigating to a detail is
   *  unconditional: clicking a clip says "show me this", so it takes the
   *  rail over from an open transcript rather than queueing behind it. */
  const selectZoomClip = useCallback(
    (sceneId: string, clipId: string) => {
      setSelectedSceneId(sceneId);
      setSelectedTrimClipId(null);
      dispatchRail({ kind: 'select-zoom-clip', clipId });
    },
    [dispatchRail],
  );

  const openTranscriptPanel = useCallback(() => {
    dispatchRail({ kind: 'open-transcript' });
  }, [dispatchRail]);

  /** Leave whatever level 2 is open, from anywhere. The Back to scene
   *  link and Escape are both this, which is what makes the link's label
   *  true wherever it's pressed. */
  const backToScene = useCallback(() => {
    dispatchRail({ kind: 'back' });
  }, [dispatchRail]);

  /** Deselect a zoom clip — a click on empty timeline background, or a
   *  trim selection. Pops a clip panel and leaves an open transcript
   *  alone, so a stray click while scrubbing doesn't cost the user their
   *  place in a long list. Trim-clip and scene selection are untouched. */
  const clearZoomClipSelection = useCallback(() => {
    dispatchRail({ kind: 'deselect-clip' });
  }, [dispatchRail]);

  /** Mirror of selectZoomClip for the Trim lane. Trim clips have no level
   *  2 of their own yet, so this deselects rather than navigating. */
  const selectTrimClip = useCallback(
    (sceneId: string, clipId: string) => {
      setSelectedSceneId(sceneId);
      setSelectedTrimClipId(clipId);
      dispatchRail({ kind: 'deselect-clip' });
    },
    [dispatchRail],
  );

  const clearTrimClipSelection = useCallback(() => {
    setSelectedTrimClipId(null);
  }, []);

  /** Wrap setSelectedSceneId so picking a different scene drops any clip
   *  selection automatically — stale clip ids would point nowhere. */
  const setSelectedScene = useCallback(
    (id: string | null) => {
      setSelectedSceneId(id);
      setSelectedTrimClipId(null);
      dispatchRail({ kind: 'deselect-clip' });
    },
    [dispatchRail],
  );

  const setCanvas = useCallback((orientation: Orientation) => {
    setProject((p) => (p ? { ...p, canvas: CANVAS_PRESETS[orientation] } : p));
  }, []);

  const setSceneLayout = useCallback((sceneId: string, layout: Layout) => {
    setProject((p) =>
      p
        ? {
            ...p,
            scenes: p.scenes.map((s) => (s.id === sceneId ? { ...s, layout } : s)),
          }
        : p,
    );
  }, []);

  const setSceneAudioSource = useCallback(
    (sceneId: string, audioSource: TrackKind | null) => {
      setProject((p) =>
        p
          ? {
              ...p,
              scenes: p.scenes.map((s) =>
                s.id === sceneId ? { ...s, audioSource } : s,
              ),
            }
          : p,
      );
    },
    [],
  );

  const setSceneBubble = useCallback(
    (sceneId: string, bubbleCorner: BubbleCorner) => {
      setProject((p) =>
        p
          ? {
              ...p,
              scenes: p.scenes.map((s) =>
                s.id === sceneId ? { ...s, bubbleCorner } : s,
              ),
            }
          : p,
      );
    },
    [],
  );

  const setSceneSecondarySource = useCallback(
    (sceneId: string, secondarySource: SecondarySource) => {
      setProject((p) =>
        p
          ? {
              ...p,
              scenes: p.scenes.map((s) =>
                s.id === sceneId ? { ...s, secondarySource } : s,
              ),
            }
          : p,
      );
    },
    [],
  );

  /** Update one field of a source transform. Caller supplies a partial patch. */
  const updateSceneTransform = useCallback(
    (sceneId: string, role: SourceRole, patch: Partial<SourceTransform>) => {
      setProject((p) => {
        if (!p) return p;
        return {
          ...p,
          scenes: p.scenes.map((s) => {
            if (s.id !== sceneId) return s;
            const key = role === 'screen' ? 'screenTransform' : 'camTransform';
            return { ...s, [key]: { ...s[key], ...patch } };
          }),
        };
      });
    },
    [],
  );

  const resetSceneTransform = useCallback(
    (sceneId: string, role: SourceRole) => {
      setProject((p) => {
        if (!p) return p;
        const defaults = role === 'screen' ? DEFAULT_TRANSFORM : DEFAULT_CAM_TRANSFORM;
        return {
          ...p,
          scenes: p.scenes.map((s) => {
            if (s.id !== sceneId) return s;
            const key = role === 'screen' ? 'screenTransform' : 'camTransform';
            return { ...s, [key]: { ...defaults } };
          }),
        };
      });
    },
    [],
  );

  /**
   * Split the scene containing `atMs` into two at that position. The new
   * scene inherits all properties from the original (including transforms,
   * via a deep copy so subsequent edits don't mutate the sibling). Zoom
   * clips straddling the split are partitioned between the two sides by
   * time — a clip entirely on one side goes untouched, and a clip
   * straddling `atMs` is dropped from both. (Splitting clips mid-clip
   * would give two orphan halves that almost never do what the user
   * wants; better to make the user re-create.)
   */
  const splitAt = useCallback((atMs: number) => {
    setProject((p) => {
      if (!p) return p;
      const idx = p.scenes.findIndex((s) => atMs > s.start && atMs < s.end);
      if (idx < 0) return p;
      const original = p.scenes[idx];
      const leftClips = original.zoomClips.filter((c) => c.end <= atMs);
      const rightClips = original.zoomClips.filter((c) => c.start >= atMs);
      // Same partition rule for trim clips: a trim straddling the split
      // would be hard to interpret (halve it? bias one way?) — drop it
      // and make the user redraw. Matches zoomClips semantics.
      const leftTrims = original.trimClips.filter((c) => c.end <= atMs);
      const rightTrims = original.trimClips.filter((c) => c.start >= atMs);
      const right: Scene = {
        ...original,
        id: genSceneId(),
        start: atMs,
        screenTransform: { ...original.screenTransform },
        camTransform: { ...original.camTransform },
        zoomClips: rightClips.map((c) => ({ ...c })),
        trimClips: rightTrims.map((c) => ({ ...c })),
      };
      const left: Scene = {
        ...original,
        end: atMs,
        screenTransform: { ...original.screenTransform },
        camTransform: { ...original.camTransform },
        zoomClips: leftClips.map((c) => ({ ...c })),
        trimClips: leftTrims.map((c) => ({ ...c })),
      };
      const next = [...p.scenes];
      next.splice(idx, 1, left, right);
      return { ...p, scenes: next };
    });
    setSelectedSceneId(null);
    setSelectedTrimClipId(null);
    dispatchRail({ kind: 'deselect-clip' });
  }, [dispatchRail]);

  /**
   * Remove a scene, merging its time range into the previous scene (or the
   * next if it's the first).
   */
  const deleteScene = useCallback((sceneId: string) => {
    setProject((p) => {
      if (!p) return p;
      if (p.scenes.length <= 1) return p; // can't delete the only scene
      const idx = p.scenes.findIndex((s) => s.id === sceneId);
      if (idx < 0) return p;
      const scene = p.scenes[idx];
      const next = [...p.scenes];
      if (idx > 0) {
        next[idx - 1] = { ...next[idx - 1], end: scene.end };
      } else {
        next[1] = { ...next[1], start: scene.start };
      }
      next.splice(idx, 1);
      return { ...p, scenes: next };
    });
    setSelectedSceneId(null);
    setSelectedTrimClipId(null);
    dispatchRail({ kind: 'deselect-clip' });
  }, [dispatchRail]);

  /**
   * Project-wide flag: draw the big cursor overlay on top of the
   * composite. Safe to call even when no cursor track is present —
   * Preview won't draw anything without one.
   */
  const setShowCursorOverlay = useCallback((show: boolean) => {
    setProject((p) => (p ? { ...p, showCursorOverlay: show } : p));
  }, []);

  /**
   * Project-wide captions flag. Persisting it is the caller's job — the
   * editor state is deliberately synchronous and side-effect free, and
   * writing the manifest is neither.
   */
  const setCaptionsEnabled = useCallback((captionsEnabled: boolean) => {
    setProject((p) => (p ? { ...p, captionsEnabled } : p));
  }, []);

  /**
   * Project-wide wallpaper — a bundled image's filename, or null for
   * None. Persisting it is the caller's job, for the same reason
   * captions' flag leaves that to the caller.
   */
  const setBackground = useCallback((background: string | null) => {
    setProject((p) => (p ? { ...p, background } : p));
  }, []);

  /**
   * Toggle scene-wide cursor-follow. Zoom clips each keep their own
   * followCursor bit — this only affects the scene baseline (i.e. the
   * playhead is inside the scene but not inside any zoom clip).
   */
  const setSceneFollowCursor = useCallback(
    (sceneId: string, followCursor: boolean) => {
      setProject((p) =>
        p
          ? {
              ...p,
              scenes: p.scenes.map((s) =>
                s.id === sceneId ? { ...s, followCursor } : s,
              ),
            }
          : p,
      );
    },
    [],
  );

  /**
   * Append a zoom clip to a scene. Caller supplies the time range — the
   * caller is responsible for keeping non-overlapping invariants (the
   * timeline UI will handle this; programmatic callers should pre-check).
   * Returns the new clip id so the caller can select it afterwards.
   */
  const addZoomClip = useCallback(
    (sceneId: string, start: number, end: number): string => {
      const id = genZoomClipId();
      setProject((p) => {
        if (!p) return p;
        return {
          ...p,
          scenes: p.scenes.map((s) => {
            if (s.id !== sceneId) return s;
            // Fit the drawn range to the scene and to the clip's own
            // transitions, then drop any clips we'd overlap — simpler
            // than prompting the user to resolve conflicts.
            const shape = newZoomClipShape(s, start, end);
            const { start: cs, end: ce } = shape;
            const clip: ZoomClip = {
              id,
              start: cs,
              end: ce,
              zoom: DEFAULT_ZOOM_CLIP_ZOOM,
              // Inherit the scene's cursor-follow intent. If the user has
              // the scene-level toggle on, a dropped clip keeps the same
              // behavior; if they've explicitly turned it off for the
              // scene, the clip starts off too. (Still gated on the
              // project actually having a cursor track, of course.)
              followCursor: !!p.cursorTrack && s.followCursor,
              offsetX: 0,
              offsetY: 0,
              transitionInMs: shape.transitionInMs,
              transitionOutMs: shape.transitionOutMs,
            };
            const kept = s.zoomClips.filter(
              (c) => c.end <= cs || c.start >= ce,
            );
            return { ...s, zoomClips: [...kept, clip] };
          }),
        };
      });
      // Select the newly-added clip so the rail immediately opens on it —
      // saves the user a second click after "Add".
      setSelectedSceneId(sceneId);
      dispatchRail({ kind: 'select-zoom-clip', clipId: id });
      return id;
    },
    [dispatchRail],
  );

  const updateZoomClip = useCallback(
    (sceneId: string, clipId: string, patch: Partial<ZoomClip>) => {
      setProject((p) => {
        if (!p) return p;
        return {
          ...p,
          scenes: p.scenes.map((s) => {
            if (s.id !== sceneId) return s;
            return {
              ...s,
              zoomClips: s.zoomClips.map((c) =>
                c.id === clipId ? { ...c, ...patch } : c,
              ),
            };
          }),
        };
      });
    },
    [],
  );

  const removeZoomClip = useCallback(
    (sceneId: string, clipId: string) => {
      setProject((p) => {
        if (!p) return p;
        return {
          ...p,
          scenes: p.scenes.map((s) =>
            s.id === sceneId
              ? { ...s, zoomClips: s.zoomClips.filter((c) => c.id !== clipId) }
              : s,
          ),
        };
      });
      // Back to the scene settings if that was the clip the rail was
      // showing; a removal elsewhere leaves the user where they were.
      dispatchRail({ kind: 'clip-removed', clipId });
    },
    [dispatchRail],
  );

  /**
   * Add a trim clip. Same invariants as addZoomClip: the range is clamped
   * to the scene, and any existing trim clip this one would overlap is
   * merged into the new one (two overlapping trims collapse into a single
   * contiguous cut — simpler than prompting the user).
   */
  const addTrimClip = useCallback(
    (sceneId: string, start: number, end: number): string => {
      const id = genTrimClipId();
      setProject((p) => {
        if (!p) return p;
        return {
          ...p,
          scenes: p.scenes.map((s) => {
            if (s.id !== sceneId) return s;
            const cs = Math.max(s.start, Math.min(s.end, start));
            const ce = Math.max(cs + 1, Math.min(s.end, end));
            // Merge overlapping existing trims into the new clip's range
            // rather than displacing them — trims are range-unions, they
            // don't have individual "identity" the way zooms do.
            let mergedStart = cs;
            let mergedEnd = ce;
            const kept = s.trimClips.filter((c) => {
              const overlaps = c.end > mergedStart && c.start < mergedEnd;
              if (overlaps) {
                mergedStart = Math.min(mergedStart, c.start);
                mergedEnd = Math.max(mergedEnd, c.end);
                return false;
              }
              return true;
            });
            const clip: TrimClip = { id, start: mergedStart, end: mergedEnd };
            return { ...s, trimClips: [...kept, clip] };
          }),
        };
      });
      setSelectedSceneId(sceneId);
      setSelectedTrimClipId(id);
      dispatchRail({ kind: 'deselect-clip' });
      return id;
    },
    [dispatchRail],
  );

  const updateTrimClip = useCallback(
    (sceneId: string, clipId: string, patch: Partial<TrimClip>) => {
      setProject((p) => {
        if (!p) return p;
        return {
          ...p,
          scenes: p.scenes.map((s) => {
            if (s.id !== sceneId) return s;
            return {
              ...s,
              trimClips: s.trimClips.map((c) =>
                c.id === clipId ? { ...c, ...patch } : c,
              ),
            };
          }),
        };
      });
    },
    [],
  );

  const removeTrimClip = useCallback(
    (sceneId: string, clipId: string) => {
      setProject((p) => {
        if (!p) return p;
        return {
          ...p,
          scenes: p.scenes.map((s) =>
            s.id === sceneId
              ? { ...s, trimClips: s.trimClips.filter((c) => c.id !== clipId) }
              : s,
          ),
        };
      });
      setSelectedTrimClipId((cur) => (cur === clipId ? null : cur));
    },
    [],
  );

  return {
    project,
    setProject,
    selectedScene,
    selectedSceneId,
    setSelectedSceneId: setSelectedScene,
    selectedZoomClip,
    selectedZoomClipId,
    selectZoomClip,
    clearZoomClipSelection,
    selectedTrimClip,
    selectedTrimClipId,
    selectTrimClip,
    clearTrimClipSelection,
    railDetail,
    openTranscriptPanel,
    backToScene,
    setCanvas,
    setSceneLayout,
    setSceneAudioSource,
    setSceneBubble,
    setSceneSecondarySource,
    updateSceneTransform,
    resetSceneTransform,
    splitAt,
    deleteScene,
    setShowCursorOverlay,
    setCaptionsEnabled,
    setBackground,
    setSceneFollowCursor,
    addZoomClip,
    updateZoomClip,
    removeZoomClip,
    addTrimClip,
    updateTrimClip,
    removeTrimClip,
  };
}

/**
 * Pick a sensible default layout given which tracks exist. Used when we
 * create the initial scene on project load.
 */
export function defaultLayout(
  tracks: { kind: TrackKind; hasVideo: boolean }[],
): Layout {
  const hasScreen = tracks.some((t) => t.kind === 'screen' && t.hasVideo);
  const hasCam = tracks.some((t) => t.kind === 'laptop-cam' && t.hasVideo);
  const hasMobile = tracks.some((t) => t.kind === 'mobile-cam' && t.hasVideo);
  if (hasScreen && (hasCam || hasMobile)) return 'screen-with-bubble';
  if (hasScreen) return 'screen-only';
  if (hasCam) return 'cam-only';
  if (hasMobile) return 'mobile-only';
  return 'screen-only';
}

/**
 * Default "second source" for split/bubble layouts. Prefers the laptop
 * cam (consistent with old behavior); falls back to phone when only the
 * phone provides a second video feed.
 */
export function defaultSecondarySource(
  tracks: { kind: TrackKind; hasVideo: boolean }[],
): SecondarySource {
  const hasCam = tracks.some((t) => t.kind === 'laptop-cam' && t.hasVideo);
  if (hasCam) return 'cam';
  const hasMobile = tracks.some((t) => t.kind === 'mobile-cam' && t.hasVideo);
  if (hasMobile) return 'mobile';
  return 'cam';
}

/**
 * Pick a default audio source. Prefer the laptop mic (dedicated audio
 * track), fall back to whatever track carries audio.
 */
export function defaultAudioSource(
  tracks: { kind: TrackKind; hasAudio: boolean }[],
): TrackKind | null {
  const mic = tracks.find((t) => t.kind === 'laptop-mic' && t.hasAudio);
  if (mic) return mic.kind;
  const any = tracks.find((t) => t.hasAudio);
  return any ? any.kind : null;
}

export function canvasFor(p: EditorProject): CanvasSize {
  return p.canvas;
}
