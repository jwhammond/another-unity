// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHECK_PLAINTEXT, deriveGateKey, deriveIvKey, seal } from './crypto';
import { folderSource, rangeDigests } from './disc';
import { ImportScreen, NOTES, UNSUPPORTED_ZIP, WRONG_FILES } from './importScreen';
import type { GateParams } from './params';
import { fakeFiles, makeZip } from './testDisc';

// (made-up files, ranges and salt: no real gate parameters)
const bytes = (n: number, k: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * k + 7) & 255);
const params: GateParams = {
  version: 1, salt: Uint8Array.from({ length: 32 }, (_, i) => i),
  ranges: [{ path: 'ONE.DAT', offset: 5000, length: 65536 }, { path: 'TWO.DAT', offset: 6000, length: 65536 }, { path: 'THREE.DAT', offset: 7000, length: 65536 }],
};
const disc = { 'one.dat': bytes(80000, 3), 'two.dat': bytes(80000, 5), 'three.dat': bytes(80000, 11) };
let check: Uint8Array;

beforeAll(async () => {
  const d = await rangeDigests(folderSource(fakeFiles(disc)), params);
  check = await seal(await deriveGateKey(d, params.salt), await deriveIvKey(d, params.salt), 'check', new TextEncoder().encode(CHECK_PLAINTEXT));
});

/** Picks `files` on an input, as the browser's file chooser does. */
function pick(input: HTMLInputElement, files: File[]): void {
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('ImportScreen', () => {
  let root: HTMLElement;
  const realMatch = window.matchMedia;
  afterEach(() => {
    act(() => { render(null, root); });
    root.remove();
    window.matchMedia = realMatch;
  });

  function show(props: { onUnlocked?: (key: CryptoKey) => void; workerSupported?: boolean } = {}) {
    root = document.body.appendChild(document.createElement('div'));
    act(() => {
      render(<ImportScreen params={params} check={check} onUnlocked={props.onUnlocked ?? (() => {})} workerSupported={props.workerSupported ?? true} />, root);
    });
    return {
      folder: root.querySelector<HTMLInputElement>('[data-gate=folder]'),
      image: root.querySelector<HTMLInputElement>('[data-gate=image]'),
      message: () => root.querySelector('[data-gate=message]')!.textContent,
    };
  }

  it('a folder of the right files unlocks and calls onUnlocked', async () => {
    const onUnlocked = vi.fn();
    const s = show({ onUnlocked });
    expect(root.querySelector('[data-gate=screen]')).not.toBeNull();
    expect(root.textContent).toContain('Your files stay on this device. Nothing is uploaded.');
    pick(s.folder!, fakeFiles(disc, 'MyCd'));
    await vi.waitFor(() => expect(onUnlocked).toHaveBeenCalledTimes(1));
    expect((onUnlocked.mock.calls[0]![0] as CryptoKey).type).toBe('secret');
  });

  it('wrong files show the exact message', async () => {
    const onUnlocked = vi.fn();
    const s = show({ onUnlocked });
    pick(s.folder!, fakeFiles({ ...disc, 'two.dat': bytes(80000, 13) }));
    await vi.waitFor(() => expect(s.message()).toBe("These don't look like the A Final Unity CD."));
    expect(WRONG_FILES).toBe("These don't look like the A Final Unity CD.");
    expect(onUnlocked).not.toHaveBeenCalled();
  });

  it('a folder without the files says so', async () => {
    const s = show();
    pick(s.folder!, fakeFiles({ 'other.txt': bytes(10, 1) }));
    await vi.waitFor(() => expect(s.message()).toBe("This folder doesn't have the CD's files."));
  });

  it('a BIN alone asks for the CUE', async () => {
    const s = show();
    pick(s.image!, [new File([bytes(4096, 1) as BlobPart], 'disc.bin')]);
    await vi.waitFor(() => expect(s.message()).toBe('Choose the .cue file with the .bin.'));
    pick(s.image!, [new File(['FILE "disc.bin" BINARY\n'], 'disc.cue')]);
    await vi.waitFor(() => expect(s.message()).toBe('Choose the .bin file with the .cue.'));
  });

  it('says which CD it needs, what it reads, when it asks again, and that the site has no copy to give', () => {
    show();
    const notes = [...document.querySelectorAll('.au-gate-notes li')].map(li => li.textContent);
    expect(notes).toEqual(NOTES);
    expect(notes.join(' ')).toContain('English MS-DOS CD-ROM');
    expect(notes.join(' ')).toContain("can't provide them");
  });

  it('a phone shows only the disc image choice', () => {
    window.matchMedia = ((q: string) => ({ matches: q.includes('pointer: coarse'), media: q })) as unknown as typeof window.matchMedia;
    const s = show();
    expect(s.folder).toBeNull();
    expect(s.image).not.toBeNull();
    expect(s.image!.accept).toBe('.iso,.bin,.cue,.zip');
    expect(s.image!.multiple).toBe(true);
  });

  it('the image picker takes a .zip', () => {
    for (const phone of [false, true]) {
      window.matchMedia = ((q: string) => ({ matches: phone && q.includes('pointer: coarse'), media: q })) as unknown as typeof window.matchMedia;
      const s = show();
      expect(s.image!.accept.split(',')).toContain('.zip');
      // (the lead doesn't say "Choose" too: the line below does)
      expect(root.querySelector('.au-gate-lead')!.textContent).toBe(phone ? 'The game plays from your own copy.'
        : "The game plays from your own copy: the CD's folder (the CD drive itself will do) or a disc image of it, picked or dropped here.");
      const line = root.querySelector('[data-gate=forms]')!;
      expect(line.textContent).toBe("Choose a disc image of the CD: an .iso, a .bin with its .cue, or a .zip of the CD's files (for example, the copy on the Internet Archive).");
      const link = line.querySelector('a')!;
      expect(link.textContent).toBe('Internet Archive');
      expect(link.getAttribute('href')).toBe('https://archive.org/details/msdos_Star_Trek_The_Next_Generation_-_A_Final_Unity_1995');
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')!.split(' ')).toContain('noopener');
      act(() => { render(null, root); });
      root.remove();
    }
  });

  it('a .zip the browser cannot read says so', async () => {
    const s = show();
    pick(s.image!, [new File([makeZip([{ name: 'cd/sttng.zip', data: bytes(10, 1) }, { name: 'cd/one.dat', data: disc['one.dat'], method: 12 }]) as BlobPart], 'copy.zip')]);
    await vi.waitFor(() => expect(s.message()).toBe(UNSUPPORTED_ZIP));
  });

  it('a .zip without the files says so about the .zip', async () => {
    const s = show();
    pick(s.image!, [new File([makeZip([{ name: 'games/other.txt', data: bytes(10, 1) }]) as BlobPart], 'copy.zip')]);
    await vi.waitFor(() => expect(s.message()).toBe("This .zip doesn't have the CD's files."));
  });

  it("a .zip the device can't read asks for the files again", async () => {
    const s = show();
    const file = new File([makeZip([{ name: 'cd/sttng.zip', data: bytes(10, 1) }]) as BlobPart], 'copy.zip');
    // (as a file that's gone, or on a disc that can't be read: the read fails)
    Object.defineProperty(file, 'slice', { value: () => ({ arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) }) });
    pick(s.image!, [file]);
    await vi.waitFor(() => expect(s.message()).toBe("The files couldn't be read. Try choosing them again."));
  });

  it('a .zip of the CD unlocks', async () => {
    const onUnlocked = vi.fn();
    const s = show({ onUnlocked });
    // (the CD's root is where its STTNG.ZIP is)
    const zip = makeZip([{ name: 'stunity/cd/sttng.zip', data: bytes(10, 1) }, ...Object.entries(disc).map(([name, data]) => ({ name: `stunity/cd/${name}`, data, method: 8 }))]);
    pick(s.image!, [new File([zip as BlobPart], 'copy.zip')]);
    await vi.waitFor(() => expect(onUnlocked).toHaveBeenCalledTimes(1));
  });

  it('without a worker the choices are disabled and the demo line shows', () => {
    const s = show({ workerSupported: false });
    expect(s.folder!.disabled).toBe(true);
    expect(s.image!.disabled).toBe(true);
    expect(s.message()).toBe("This browser can't play the protected game. The demo still plays.");
  });
});
