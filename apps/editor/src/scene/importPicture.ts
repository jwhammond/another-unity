// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A scene's picture or depth map, made in ComfyUI, copied into the game's art/ under the scene's name and named in
 * presentation.yaml's art.rooms (spec §6.2's background panel). An item's icon and scene picture are copied the same way
 * (spec 2026-12-26-editor-items).
 */
import { MAX_SCENE_WIDTH } from '@another-unity/engine';
import { importMedia } from '../api';
import type { PresentationEdit } from '../model/presentation';
import { shapeWidth } from './sceneWidth';

/** The size the scenes are painted at. */
export const PICTURE = { width: 1280, height: 960 };

/**
 * Why a picture of this size isn't what a scene wants; it can be imported anyway. One wider than 4:3 paints a wide scene,
 * so it is only to be 960 tall, and no wider than the widest scene.
 */
export function checkPicture(width: number, height: number): string[] {
  if (width * 3 <= height * 4) return checkView(width, height);
  const out: string[] = [];
  if (height !== PICTURE.height) out.push(`${width}×${height} is not ${PICTURE.height} tall`);
  if (shapeWidth({ width, height }) > MAX_SCENE_WIDTH) out.push(`${width}×${height} is wider than a scene can be (${MAX_SCENE_WIDTH} scene pixels)`);
  return out;
}

/** Why a picture of this size isn't one that covers the 640×480 view (a door panel's, whatever the scene's width). */
export function checkView(width: number, height: number): string[] {
  const out: string[] = [];
  if (width * 3 !== height * 4) out.push(`${width}×${height} is not 4:3`);
  if (width !== PICTURE.width || height !== PICTURE.height) out.push(`${width}×${height} is not ${PICTURE.width}×${PICTURE.height}`);
  return out;
}

/**
 * Where the scene's picture goes (art/rooms/<world>/<scene>/<kind>.<ext>), and the edit that names it in presentation.yaml: its plate,
 * its imported depth map, the front map made from that (importDepth.ts), or the panel its doors transition closes (named as its
 * doorPanel).
 */
export function pictureFiles(screen: string, kind: 'plate' | 'depth' | 'front' | 'doors', ext: string): { media: string; presentationEdit: PresentationEdit } {
  const media = `art/rooms/${screen.replace('.', '/')}/${kind}.${ext}`;
  return { media, presentationEdit: { path: ['art', 'rooms', screen, kind === 'doors' ? 'doorPanel' : kind], value: media } };
}

/**
 * Where the item's picture goes (art/items/<id>/<kind>.<ext>). The icon is named in art.icons; the scene picture is named
 * only by the scenes it is placed in.
 */
export function itemPictureFiles(id: string, kind: 'icon' | 'picture', ext: string): { media: string; presentationEdit: PresentationEdit | null } {
  const media = `art/items/${id}/${kind}.${ext}`;
  return { media, presentationEdit: kind === 'icon' ? { path: ['art', 'icons', id], value: media } : null };
}

/** The extensions the game's pictures have (the dev server takes no others). */
export const EXTENSIONS: Record<string, string> = { webp: 'webp', png: 'png', jpg: 'jpg', jpeg: 'jpg' };

/** A file name's extension, lower case ('' without one). */
export const extOf = (name: string) => (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '');

/** The extension a picture file goes into the game with (EXTENSIONS's, by its own), or undefined for one the game doesn't take. */
export function pictureExt(name: string): string | undefined {
  const ext = extOf(name);
  // (an own key only: "constructor" is no picture)
  return Object.hasOwn(EXTENSIONS, ext) ? EXTENSIONS[ext] : undefined;
}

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

/** A scene's picture imported: a PictureImport, with the scene it was imported for. */
export interface ScenePictureImport extends PictureImport {
  scene: string;
}

/**
 * Checks the file is a picture the game takes and copies it to the place `files` gives for its extension. The result
 * carries `extra` as well.
 */
async function copyPicture<Edit, Extra extends object>(
  files: (ext: string) => { media: string; presentationEdit: Edit },
  extra: Extra,
  file: File,
  io: PictureIO,
  check: (width: number, height: number) => string[] = () => [],
): Promise<PictureImport<Edit> & Extra> {
  const ext = pictureExt(file.name);
  const { media, presentationEdit } = files(ext ?? 'png');
  const failed = (problems: string[]): PictureImport<Edit> & Extra => ({ ...extra, ok: false, media, presentationEdit, width: 0, height: 0, warnings: [], problems });
  if (!ext) return failed([`${file.name}: a picture is a .webp, .png or .jpg file`]);
  let size: { width: number; height: number };
  try {
    size = await io.size(file);
  } catch {
    return failed([`${file.name}: not a picture the browser can read`]);
  }
  const sent = await io.send(media, file);
  return { ...extra, ok: sent.ok, media, presentationEdit, ...size, warnings: check(size.width, size.height), problems: sent.problems };
}

/**
 * Copies the picture into the game as the scene's plate, depth map or door panel. A size other than 1280×960 (or, for a plate
 * or depth map wider than 4:3, a height other than 960) is a warning, not a refusal: a door panel covers the 640 view, so it is
 * 4:3 whatever the scene's width. The caller sets presentationEdit, once it is ok.
 */
export function importPicture(screen: string, kind: 'plate' | 'depth' | 'doors', file: File, io: PictureIO = browserIO): Promise<ScenePictureImport> {
  return copyPicture(ext => pictureFiles(screen, kind, ext), { scene: screen }, file, io, kind === 'doors' ? checkView : checkPicture);
}

/** Copies the picture into the game as the item's icon or scene picture, of any shape. The caller sets any presentationEdit, once it is ok. */
export function importItemPicture(
  id: string,
  kind: 'icon' | 'picture',
  file: File,
  io: PictureIO = browserIO,
): Promise<PictureImport<PresentationEdit | null>> {
  return copyPicture(ext => itemPictureFiles(id, kind, ext), {}, file, io);
}
