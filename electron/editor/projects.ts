import { app } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { loadCursorTrack } from '../recorder/cursor';

/**
 * Project discovery on disk. Scans ~/Movies/Threelane for folders
 * containing a manifest.json. Projects that don't parse are skipped
 * silently — we don't want a corrupt manifest to hide the others.
 *
 * Track media is delivered to the renderer via the custom `threelane-file`
 * protocol (see editor/protocol.ts) so that the web origin's security model
 * doesn't block direct file:// access.
 */

export function projectsRoot(): string {
  return path.join(app.getPath('home'), 'Movies', 'Threelane');
}

function projectUrl(projectId: string, file: string): string {
  // URL encode to handle any weird characters in filenames.
  return `threelane-file://${encodeURIComponent(projectId)}/${encodeURIComponent(file)}`;
}

export async function listProjects() {
  const root = projectsRoot();
  try {
    const entries = await fs.readdir(root, { withFileTypes: true });
    const out: {
      id: string;
      name?: string;
      location: string;
      createdAtMs: number;
    }[] = [];
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const manifestPath = path.join(root, e.name, 'manifest.json');
      try {
        const stat = await fs.stat(manifestPath);
        const raw = await fs.readFile(manifestPath, 'utf8');
        const m = JSON.parse(raw);
        out.push({
          id: m.id ?? e.name,
          name: typeof m.name === 'string' ? m.name : undefined,
          location: path.join(root, e.name),
          createdAtMs: m.createdAtMs ?? stat.mtimeMs,
        });
      } catch {
        // missing or invalid manifest — skip
      }
    }
    out.sort((a, b) => b.createdAtMs - a.createdAtMs);
    return out;
  } catch {
    return [];
  }
}

export async function deleteProject(id: string): Promise<void> {
  // Guard against id traversal — only accept the bare folder name we
  // generated. `path.basename` strips any "../" the renderer might smuggle.
  const safeId = path.basename(id);
  if (!safeId || safeId === '.' || safeId === '..') {
    throw new Error(`invalid project id: ${id}`);
  }
  const dir = path.join(projectsRoot(), safeId);
  await fs.rm(dir, { recursive: true, force: true });
}

export async function openProject(id: string) {
  const dir = path.join(projectsRoot(), id);
  const manifestPath = path.join(dir, 'manifest.json');
  const raw = await fs.readFile(manifestPath, 'utf8');
  const manifest = JSON.parse(raw);
  const trackUrls: Record<string, string> = {};
  for (const t of manifest.tracks) {
    trackUrls[t.id] = projectUrl(id, t.file);
  }
  // Best-effort cursor track load — missing file is fine for older recordings.
  const cursorTrack = (await loadCursorTrack(dir)) ?? undefined;
  return {
    manifest,
    trackUrls,
    location: dir,
    cursorTrack,
  };
}

/**
 * The editor-owned fields, as a patch. Every one is optional and only the
 * ones present are written, so flipping one setting can never overwrite
 * another with a stale copy of itself. Mirrors `ProjectSettings` on the
 * renderer's side of the IPC — the two halves can't share a type without
 * a `shared/` module for what is one interface with one caller.
 */
export interface ProjectSettingsPatch {
  captionsEnabled?: boolean;
  background?: string | null;
}

/**
 * Merge editor-owned settings into an existing manifest.
 *
 * Read-modify-write rather than a blind overwrite: recording owns most of
 * the manifest (tracks, timings, canvas) and the editor must not clobber
 * any of it just to flip one flag.
 */
export async function updateProjectSettings(
  id: string,
  settings: ProjectSettingsPatch,
): Promise<void> {
  const safeId = path.basename(id);
  if (!safeId || safeId === '.' || safeId === '..') {
    throw new Error(`invalid project id: ${id}`);
  }
  const manifestPath = path.join(projectsRoot(), safeId, 'manifest.json');
  const raw = await fs.readFile(manifestPath, 'utf8');
  const manifest = JSON.parse(raw);
  if (settings.captionsEnabled !== undefined) {
    manifest.captionsEnabled = settings.captionsEnabled;
  }
  // Written as an explicit `null` for None rather than deleting the key.
  // Both read as None, and a key that stays put is one a human editing
  // this file by hand can see and fill in.
  if (settings.background !== undefined) {
    manifest.background = settings.background;
  }
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
}
