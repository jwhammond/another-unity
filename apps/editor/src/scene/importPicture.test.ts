// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { presentationText } from '../model/presentation';
import { checkPicture, importItemPicture, importPicture, itemPictureFiles, pictureFiles } from './importPicture';

const file = (name: string) => new File([new Uint8Array([1, 2, 3])], name);

describe('picture import', () => {
  it('imports a non-4:3 picture with a warning', async () => {
    expect(checkPicture(1000, 800)).toEqual(['1000×800 is not 4:3', '1000×800 is not 1280×960']);
    const send = vi.fn().mockResolvedValue({ ok: true, problems: [] });
    const result = await importPicture('away.ruins', 'plate', file('Ruins.PNG'), { size: async () => ({ width: 1000, height: 800 }), send });
    expect(send).toHaveBeenCalledWith('art/rooms/away/ruins/plate.png', expect.any(File));
    expect(result).toEqual({
      ok: true,
      scene: 'away.ruins',
      media: 'art/rooms/away/ruins/plate.png',
      presentationEdit: { path: ['art', 'rooms', 'away.ruins', 'plate'], value: 'art/rooms/away/ruins/plate.png' },
      width: 1000,
      height: 800,
      warnings: ['1000×800 is not 4:3', '1000×800 is not 1280×960'],
      problems: [],
    });
  });

  it('a 1280×960 picture has no warnings', () => {
    expect(checkPicture(1280, 960)).toEqual([]);
    expect(checkPicture(640, 480)).toEqual(['640×480 is not 1280×960']);
  });

  it('warns of a wide picture only that it is not 960 tall or is wider than a scene can be', () => {
    expect(checkPicture(2048, 960)).toEqual([]);
    expect(checkPicture(2048, 900)).toEqual(['2048×900 is not 960 tall']);
    expect(checkPicture(4500, 1000)).toEqual(['4500×1000 is not 960 tall', '4500×1000 is wider than a scene can be (2048 scene pixels)']);
    expect(checkPicture(4097, 960)).toEqual(['4097×960 is wider than a scene can be (2048 scene pixels)']);
    expect(checkPicture(4096, 960)).toEqual([]);
  });

  it('pictureFiles names the plate under art/rooms/<world>/<scene>/', () => {
    expect(pictureFiles('away.ruins', 'plate', 'webp')).toEqual({
      media: 'art/rooms/away/ruins/plate.webp',
      presentationEdit: { path: ['art', 'rooms', 'away.ruins', 'plate'], value: 'art/rooms/away/ruins/plate.webp' },
    });
    expect(pictureFiles('ship.ready-room', 'depth', 'png').media).toBe('art/rooms/ship/ready-room/depth.png');
  });

  it('names a door panel', () => {
    expect(pictureFiles('away.landing', 'doors', 'png').presentationEdit).toEqual({ path: ['art', 'rooms', 'away.landing', 'doorPanel'], value: 'art/rooms/away/landing/doors.png' });
  });

  it('checks a door panel as 4:3 whatever its width, as it covers the 640 view', async () => {
    const send = vi.fn().mockResolvedValue({ ok: true, problems: [] });
    const wide = await importPicture('away.landing', 'doors', file('doors.webp'), { size: async () => ({ width: 2048, height: 960 }), send });
    expect(send).toHaveBeenCalledWith('art/rooms/away/landing/doors.webp', expect.any(File));
    expect(wide).toMatchObject({ ok: true, media: 'art/rooms/away/landing/doors.webp', warnings: ['2048×960 is not 4:3', '2048×960 is not 1280×960'] });
    expect((await importPicture('away.landing', 'doors', file('doors.png'), { size: async () => ({ width: 1280, height: 960 }), send })).warnings).toEqual([]);
  });

  it("refuses a file that isn't a picture the game takes, and passes on the server's refusal", async () => {
    const send = vi.fn().mockResolvedValue({ ok: false, problems: ['no room'] });
    const io = { size: async () => ({ width: 1280, height: 960 }), send };
    expect((await importPicture('away.ruins', 'plate', file('ruins.gif'), io)).problems).toEqual(['ruins.gif: a picture is a .webp, .png or .jpg file']);
    // (an own key only: "constructor" is no picture)
    expect((await importPicture('away.ruins', 'plate', file('ruins.constructor'), io)).problems).toEqual(['ruins.constructor: a picture is a .webp, .png or .jpg file']);
    expect(send).not.toHaveBeenCalled();
    const refused = await importPicture('away.ruins', 'depth', file('depth.jpeg'), io);
    expect(send).toHaveBeenCalledWith('art/rooms/away/ruins/depth.jpg', expect.any(File));
    expect(refused).toMatchObject({ ok: false, problems: ['no room'] });
  });

  it("sets the picture in presentation.yaml, making its art.rooms if it hasn't one", () => {
    const edit = pictureFiles('away.ruins', 'plate', 'png').presentationEdit;
    expect(parse(presentationText(undefined, edit))).toEqual({ art: { rooms: { 'away.ruins': { plate: 'art/rooms/away/ruins/plate.png' } } } });
    const text = presentationText('# the look\nart:\n  hails: {}\n', edit);
    expect(text.startsWith('# the look\n')).toBe(true);
    expect(parse(text)).toEqual({ art: { hails: {}, rooms: { 'away.ruins': { plate: 'art/rooms/away/ruins/plate.png' } } } });
    // (a new game's presentation.yaml is `{}`)
    expect(presentationText('{}\n', edit)).toBe('art:\n  rooms:\n    away.ruins:\n      plate: art/rooms/away/ruins/plate.png\n');
  });
});

describe('item picture import', () => {
  it('names the icon in art.icons; the scene picture is named by the scene it is placed in', () => {
    expect(itemPictureFiles('rod', 'icon', 'png')).toEqual({
      media: 'art/items/rod/icon.png',
      presentationEdit: { path: ['art', 'icons', 'rod'], value: 'art/items/rod/icon.png' },
    });
    expect(itemPictureFiles('rod', 'picture', 'webp')).toEqual({ media: 'art/items/rod/picture.webp', presentationEdit: null });
  });

  it('copies a picture of any shape, without warnings', async () => {
    const send = vi.fn().mockResolvedValue({ ok: true, problems: [] });
    const result = await importItemPicture('rod', 'icon', file('Rod.JPEG'), { size: async () => ({ width: 64, height: 200 }), send });
    expect(send).toHaveBeenCalledWith('art/items/rod/icon.jpg', expect.any(File));
    expect(result).toEqual({
      ok: true,
      media: 'art/items/rod/icon.jpg',
      presentationEdit: { path: ['art', 'icons', 'rod'], value: 'art/items/rod/icon.jpg' },
      width: 64,
      height: 200,
      warnings: [],
      problems: [],
    });
  });

  it('refuses what is not a picture', async () => {
    const send = vi.fn();
    const size = async () => { throw new Error('bad'); };
    expect((await importItemPicture('rod', 'picture', file('rod.gif'), { size, send })).problems).toEqual(['rod.gif: a picture is a .webp, .png or .jpg file']);
    expect(await importItemPicture('rod', 'picture', file('rod.png'), { size, send })).toMatchObject({ ok: false, problems: ['rod.png: not a picture the browser can read'] });
    expect(send).not.toHaveBeenCalled();
  });
});
