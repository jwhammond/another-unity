# The scene editor

`apps/editor` edits a new game under `games/<id>`: its scenes, hotspots, conversations and items. It reads and writes the game's
YAML and room files, and draws with the engine's own code. It never opens `games/unity`, the lifted A Final Unity.

## Running it

Two dev servers, each in its own terminal:

```sh
AU_EDITOR_GAME=<id> npm run editor   # the editor, at http://localhost:5180
npm run dev                          # the game, at http://localhost:5173
```

The editor needs `AU_EDITOR_GAME`: it edits one game at a time. Its API answers only on localhost.

The game server is what the Play buttons open:

- **Play** (on the map's scene panel and on the scene screen) starts the game in that scene, at the picked entry, or else the
  game's start entry (on the start scene) or the scene's first entry.
- **Play this conversation** (on the dialogue screen) starts the game in the scene of the hotspot that talks with the
  conversation, and the leader goes and talks to it, so its first menu comes up. It is greyed out when no hotspot on a
  scene with an entry talks with the conversation.

Beside each Play button, **Team** picks the away team the game starts with: the game's start team to begin with, and one
of the crew at least. The pick is the same for every Play button. Whoever is first in the list leads (the game's own
leader is listed first).

The game plays the files on disk, so a Play button saves first: it opens a new tab, saves every unsaved change, then sends
the tab to the game. If the save is refused the tab closes again and the reasons show at the top of the editor.

Both open `http://localhost:5173/?game=<id>&dev&start=<scene>&entrance=<entry>` in the new tab, with `&team=<crew>,…` for a
team other than the start team and `&talkTo=<object>` for a conversation. If the game server is somewhere else, start the editor with `VITE_EDITOR_PLAY_URL` set to its
address, for example `VITE_EDITOR_PLAY_URL=http://localhost:5200`. A game tab that is already open reloads the game's files
when they are saved.

## A new game

```sh
npm run editor:new -- <id>
```

This writes `games/<id>`: a game that plays as it is, with a walkable scene to start in (`away.landing`), a click-only one
(`ship.bridge`) and a two-person away team. The id is a letter, then lowercase letters, digits and `-`. It refuses `unity`,
`demo` (the game app's built-in demo has that id) and a game that already exists. The new game has `public: true` in its `game.yaml` (see the view-only build, below).

## Saving

Changes stay in the editor until you save: the title bar's **Save** button (it shows how many files have changed), or
Cmd/Ctrl+S (which takes the field you are typing in too). A save sends every changed file at once, and the server refuses the whole save, writing nothing, when:

- the game would no longer load: the engine's own parse of every YAML file, as they would be after the save, fails, a
  room file is not one the greybox can build, or the game app couldn't read `presentation.yaml` or `voices.yaml`;
- a file changed on disk since the editor read it (in another editor, say), or a file it is creating already exists. The
  editor never writes over changes it hasn't seen.

The reasons show at the top of the page, and the changes stay unsaved: fix them and save again. A save writes each file
whole and then moves it into place, so a file is never left half written. It rebuilds the greybox model of each room it
saves, so the scene plays at once.

The editor changes only the values you edit: the rest of a file's text, comments included, stays as it was. You can edit
the YAML by hand too; reload the editor afterwards so it reads the new text (otherwise its next save of that file is
refused as changed on disk). A reload drops the editor's unsaved changes, so save first: the browser asks before a reload
or a closed tab loses them.

## Deleting

On the scene screen, pick something and press Delete (or the panel's **Delete**): a floor polygon, a hotspot (its object
file goes too), an entry (with its team places) or a mask (its entry in `presentation.yaml`, and its object if the Mask tool
made it). Like any change it is only written when you save. The editor never deletes pictures or sounds: a mask's picture,
or a scene's old background, stays in `art/` until you remove it yourself.

## Items

The **Items** tab lists the game's items with their icons. **New item** takes a name; the picked item's panel has its look
text, its icon (**Import icon**), a scene picture if it should look different lying in a room (else the icon is used), its
height in metres, whether the team carries it from the start, where it is and every rule that uses it (click one to go to
it). A hotspot's use and a dialogue choice's results can give or take an item, and an exit can stay locked until the team
is carrying one. **Delete** is refused while the item lies in a scene or a rule names it. An item's id can be changed
only until it is first saved.

On the scene screen the **Item** tool lists the items: pick one and click the picture to put it there, standing on that
point and sized by the scene's scale. It asks before moving one that lies in another scene. In the game the crew walk up to
it and take it, by dragging it onto the inventory in Use mode or by clicking it; the item's hotspot panel can give the
line said as it is taken. Deleting it from the scene keeps the item, lying nowhere.

A placed item is drawn only in a scene with a background picture or model: until the scene has one the game doesn't draw
it, and the scene's checks say so. On a walkable scene an item is sized by the scene's scale at its bottom row, from its
height on the Items tab: changing the height resizes it where it lies, and dragging it to another row with **Select**
resizes it for that row, standing where it is dropped. On a click-only scene (or a walkable one with no scale yet) it is
placed 48 pixels tall; pick it with **Select** and drag the handle at its top right corner to size it. The corner keeps
the picture's shape and the item standing on the same spot, and it resizes an item on a walkable scene too.

## Story flags

The map's **Story flags** table lists each flag, what sets it and what tests it. **Add flag** declares a new one in
`flags.yaml`: its id (a lowercase letter, then lowercase letters, digits and `_`), its kind (a bool is set or not, a
counter counts) and what it starts at (0 or 1 for a bool, any whole number for a counter). The hotspot panel's and the
dialogue's flag tests and changes offer the flags declared. A save made in the game before you added a flag still loads:
the new flag starts at its start value.

## Checks

The editor checks the game as you work. Each scene's **Check** section, on the map and the scene screen, lists its
problems: exits that lead nowhere, scenes the start can't reach, missing pictures, geometry the engine can't use. Voice
ids with no file under `audio/voice/` are warnings (the game shows their text alone). The
same checks, for the whole game, from the command line:

```sh
npm run editor:check -- <id>
```

It prints each problem, then a count, and exits with 1 if any is an error. Warnings (a flag set but never used, a menu
nothing leads to) don't fail it. A room file that isn't JSON, or that the greybox can't build, is an error naming the
file, as a save would refuse it. The check only reads the game: it builds no models, so it can run on a CI checkout.

## Pictures

A scene's background panel has **Import picture** and **Import depth map**: pick a file made elsewhere (in ComfyUI, say).
The editor copies it at once into the game's `art/rooms/<world>/<scene>/` as `plate` or `depth` (`.webp`, `.png` or
`.jpg`) and names it in `presentation.yaml`, which is saved with your other changes. Scenes are painted at 1280×960; a
picture of another size, or one that isn't 4:3, is imported with a warning.

## Masks

A mask is a part of the background that characters walk behind. With the **Mask** tool, click around the part to draw a
polygon, and close it on its first corner, with a double-click or with Enter. Name it, then **Cut mask**: the editor cuts
that part out of the picture into `art/` and adds the mask to `presentation.yaml` and its object to the game. A character
standing below the mask's lowest point is drawn in front of it; one above it, behind. A scene needs a picture before it
can have masks.

## What is committed

The game's YAML is its script, and it is committed: scenes, objects, conversations, flags, the room files under `rooms/`
and `editor.yaml` (where the map's cards are). The media is not, for its size: `art/`, `audio/`, `models/` and `movies/`
(and `space/`) stay on your machine, kept out by the game's own `.gitignore`. `npm run backup` saves them, for every game
under `games/` but `games/unity` (see [backup.md](backup.md)). `models/` could be made again anyway: the editor rebuilds it
from `rooms/` whenever it opens the game.

## The view-only build and /design

The site can show a game in the editor, read only, at `/design`:

```sh
AU_EDITOR_GAME=<id> VITE_EDITOR_VIEW=1 npm run editor:build
```

builds it into `apps/editor/dist-view`, with the game's files and its pictures under `art/` bundled in. There is no API,
nothing can be changed, and no sound is included. It is built only for a game whose `game.yaml` says `public: true`; it
refuses a game without that, a missing game, and always `games/unity`: A Final Unity is never shown there, nor anything
reached through a link into it (the editor itself refuses to open such a game too). The deploy
build adds it to the site when `AU_DESIGN_GAME=<id>` is set (see [deploy.md](deploy.md)).

## The editor's tests

```sh
npx playwright test -c apps/editor/playwright.config.ts
```

runs the editor's e2e in `games/e2e-editor`: it builds a two-scene game with a conversation, saves it and plays it; then
it makes two items, places one and has a conversation give the other, and picks both up in the game. It
starts its own editor and game servers on ports 5292 and 5293, makes the game as it starts and removes it at the end.
