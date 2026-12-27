// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A scene's picture or depth map, made in ComfyUI, copied into the game's art/ under the scene's name and named in
 * presentation.yaml's art.rooms (spec §6.2's background panel). An item's icon and scene picture are copied the same way
 * (spec 2026-12-26-editor-items).
 */
import { isMap, parseDocument } from 'yaml';
import { importMedia } from '../api';

/** The size the scenes are painted at. */
export const PICTURE = { width: 1280, height: 960 };

/** Why a picture of this size isn't what a scene wants; it can be imported anyway. */
export function checkPicture(width: number, height: number): string[] {
  const out: string[] = [];
  if (width * 3 !== height * 4) out.push(`${width}×${height} is not 4:3`);
  if (width !== PICTURE.width || height !== PICTURE.height) out.push(`${width}×${height} is not ${PICTURE.width}×${PICTURE.height}`);
  return out;
}

/** Where the scene's picture goes (art/rooms/<world>/<scene>/<kind>.<ext>), and the edit that names it in presentation.yaml. */
export function pictureFiles(screen: string, kind: 'plate' | 'depth', ext: string): { media: string; presentationEdit: PresentationEdit } {
  const media = `art/rooms/${screen.replace('.', '/')}/${kind}.${ext}`;
  return { media, presentationEdit: { path: ['art', 'rooms', screen, kind], value: media } };
}

/**
 * Where the item's picture goes (art/items/<id>/<kind>.<ext>). The icon is named in art.icons; the scene picture is named
 * only by the scenes it is placed in.
 */
export function itemPictureFiles(id: string, kind: 'icon' | 'picture', ext: string): { media: string; presentationEdit: PresentationEdit | null } {
  const media = `art/items/${id}/${kind}.${ext}`;
  return { media, presentationEdit: kind === 'icon' ? { path: ['art', 'icons', id], value: media } : null };
}

/** A value set in presentation.yaml (a YamlEdit). */
export interface PresentationEdit { path: string[]; value: string }

/**
 * presentation.yaml (its text, or undefined without one) with the edit made, art.rooms made if it isn't there, and the
 * maps on the way to it in block style (the new game's `{}` would otherwise keep the whole file on one line).
 */
export function presentationText(text: string | undefined, edit: PresentationEdit): string {
  const doc = parseDocument(text ?? '');
  if (doc.errors.length > 0) throw doc.errors[0];
  doc.setIn(edit.path, edit.value);
  for (let i = 0; i < edit.path.length; i++) {
    const map = doc.getIn(edit.path.slice(0, i), true);
    if (isMap(map)) map.flow = false;
  }
  return doc.toString({ lineWidth: 0 });
}

/** The extensions the game's pictures have (the dev server takes no others). */
const EXTENSIONS: Record<string, string> = { webp: 'webp', png: 'png', jpg: 'jpg', jpeg: 'jpg' };

export interface PictureIO {
  /** The picture's size in pixels. */
  size(file: Blob): Promise<{ width: number; height: number }>;
  /** Copies the file into the game at path. */
  send(path: string, file: Blob): Promise<{ ok: boolean; problems: string[] }>;
}

/** Reads the size in the browser and sends the file to the dev server. */
export const browserIO: PictureIO = {
  async size(file) {
    const bitmap = await createImageBitmap(file);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  },
  send: importMedia,
};

export interface PictureImport<Edit = PresentationEdit> {
  ok: boolean;
  media: string;
  presentationEdit: Edit;
  width: number;
  height: number;
  /** How the picture's size is off (it is imported all the same). */
  warnings: string[];
  /** Why it wasn't imported. */
  problems: string[];
}

/** Checks the file is a picture the game takes and copies it to the place `files` gives for its extension. */
async function copyPicture<Edit>(
  files: (ext: string) => { media: string; presentationEdit: Edit },
  file: File,
  io: PictureIO,
  check: (width: number, height: number) => string[] = () => [],
): Promise<PictureImport<Edit>> {
  const ext = EXTENSIONS[file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase()];
  const { media, presentationEdit } = files(ext ?? 'png');
  const failed = (problems: string[]): PictureImport<Edit> => ({ ok: false, media, presentationEdit, width: 0, height: 0, warnings: [], problems });
  if (!ext) return failed([`${file.name}: a picture is a .webp, .png or .jpg file`]);
  let size: { width: number; height: number };
  try {
    size = await io.size(file);
  } catch {
    return failed([`${file.name}: not a picture the browser can read`]);
  }
  const sent = await io.send(media, file);
  return { ok: sent.ok, media, presentationEdit, ...size, warnings: check(size.width, size.height), problems: sent.problems };
}

/**
 * Copies the picture into the game as the scene's plate or depth map. A size other than 1280×960 is a warning, not a
 * refusal. The caller sets presentationEdit, once it is ok.
 */
export function importPicture(screen: string, kind: 'plate' | 'depth', file: File, io: PictureIO = browserIO): Promise<PictureImport> {
  return copyPicture(ext => pictureFiles(screen, kind, ext), file, io, checkPicture);
}

/** Copies the picture into the game as the item's icon or scene picture, of any shape. The caller sets any presentationEdit, once it is ok. */
export function importItemPicture(
  id: string,
  kind: 'icon' | 'picture',
  file: File,
  io: PictureIO = browserIO,
): Promise<PictureImport<PresentationEdit | null>> {
  return copyPicture(ext => itemPictureFiles(id, kind, ext), file, io);
}
