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

## Cutscenes

A cutscene is a short scripted scene the player watches: the team walks, fires, beams and talks, captions and title cards
come and go, the view pans and fades, all on a clock, with the player's input locked. Each is a file of its own,
`cutscenes/<id>.yaml`, its id the file's name:

```yaml
screen: away.landing
length: 3
cues:
  - { t: 0, do: { walk: { who: captain, to: { x: 200, y: 420 } } } }
  - { t: 0.5, do: { caption: { text: Stardate 4512, seconds: 1.5 } } }
```

Each cue starts at its time `t` (seconds from the start, up to the `length`) without waiting for any other. Its `do` is one
of the cue kinds (`walk`, `anim`, `fire`, `beam`, `caption`, `card`, `pan`, `fade`) or any rule effect but `wait`, `choose`,
`cutscene` and a film.

The **Timeline** tab lists the game's cutscenes and the scene each plays in. **New cutscene** takes a name and a scene. The
picked cutscene shows:

- its **Length** in seconds, and the time at the playhead;
- the **preview**: the scene's picture with each actor drawn as a labelled figure where it is at the playhead, the caption,
  card and fade in the game's own styles over it, and the line being said under it. On a wide scene the whole picture is
  shown, with the game's 640-pixel view as a window over it at the pan the game would have. The preview is the cutscene
  played by the engine itself, off screen, made again a moment after each change. What it couldn't play as the game would
  is listed under it;
- the **tracks** under a ruler: one per actor (the away team's members with cues first, then the others; **Add actor**
  adds an empty one), then **Sound**, **Captions**, **Camera** and **Story**. Each cue is a key at its time, as wide as it
  runs. Click or drag on the ruler (or a track's empty row) to move the playhead, drag a key sideways to move its cue, and
  click a key to open its cue beside the preview. A track's **+** adds a cue at the playhead: an actor's a Walk, Anim, Fire,
  Beam or Say; Sound a sound; Captions a Caption or a Card; Camera a Pan or a Fade; Story a flag set or cleared, or a
  screen change. Times snap to a tenth of a second.

An open cue has its **Time** and a field for each value of what it does, written as it changes; a walk's **Pick on the
picture** takes the next click on the preview as the point it walks to. A screen change's cue has a **Transition**, as
an exit has (see [Transitions and filters](#transitions-and-filters)): the game draws it under the cutscene's fades,
cards and captions, so use one or the other, a transition or a fade, for a change. A cutscene's fade held to black at
its end does stay up through a fade's or the doors' way out, until the new scene comes up from black or behind the shut
doors, and through a dissolve, until the dissolve is over. A cue whose effect has no fields (written by hand) shows its
YAML, read only, with **Delete cue**. **▶ Preview** runs the playhead to the end in real time. **Play** opens
the game at the cutscene's scene, from its entry, with the away team picked, and plays it there. **Delete** is refused
while a rule plays the cutscene.

The preview can't show everything the game does: the game's hooks don't run (a `call` cue is a warning), background
characters don't walk their routes, and the scene's startup action plays at once, its lines and walks taking no time. A
walk is timed by the straight line from where it starts to where it ends, while the game walks the path on the floor: round
an obstacle, the game's walk ends later than its key and the preview say. A cutscene the startup action plays itself is
previewed from there.

A cutscene plays where a rule's results say so: **+ play cutscene** on a hotspot's use or a dialogue choice, or a
`cutscene: <id>` effect written by hand in any rule (the rule a scene's startup action runs, say). One played with a
screen change before it plays on arrival in the new scene, after that scene's startup action; one whose scene isn't the
team's is skipped, with a warning. The checks warn of a cutscene nothing plays, a cue about someone who isn't in its
scene or on the away team, a walk off the floor or on a click-only scene, an act, react or talkTo cue that may outlast
the length (input stays locked until it ends), and a talkTo with no one to talk to on arrival.

In the game, while a cutscene plays, input is locked: the verbs and inventory can't be used, and the bar's hover line
and the held item's name are hidden. A caption sits at the foot of the room, clear of the panel; a card covers the whole
frame, the panel or bar too; lines said, the log and notices show over both. **Escape** skips it: every cue not yet done
goes at once to where it would have ended (a walk stops where it was going, a caption or card goes, a pan or fade
lands), in time order, so a skipped cutscene ends in the same state as one watched to the end, and input comes back. At
the end, watched or skipped, nothing of the cutscene stays on screen but a fade to black or white: that stays over the room
until the next scene is drawn, so a fade out before a screen change doesn't show the room again first, or until the game
is idle again with no screen change to come. A fade going clear goes at the end. The game can't be saved during a
cutscene, or until a line or effect that outlasts it is done. A skip has these limits:

- a cue whose hook waits on the clock (a `call` hook's wait) holds the skip until the clock gets there;
- an act, react or talkTo cue still running finishes on its own: the cutscene ends at once (its line is cut), and the
  action's later lines are instant;
- an effect cue already running (a line being said, say) gets no end state: it finishes on its own.

The game's dev start (`?dev&start=<scene>`) plays a cutscene with `&cutscene=<id>`, which is what **Play** opens; it
plays once, even when the scene's startup action plays the same cutscene. The view-only build shows the Timeline to
scrub and preview, with no New, Delete, Play, dragging or editing.

The game's dev server sees a file new to any game but `games/unity`, whose folders it doesn't watch: after adding the first
file in a new folder there (its first cutscene, in `cutscenes/`), restart `npm run dev`.

## Routes

A route is a background character walking round its scene. On the scene screen take the **Route** tool (a walkable scene
only), pick the **Character** (one drawn with **Hotspot**, Kind: Character) and click the floor to add its points, in the
order it walks them. Drag a point to move it. Click a point, on the picture or in the list, to set:

- **Wait (s)**: how long it stops there.
- **Animation**: what it plays while waiting: a crew action or pose from the list (`scan`, `seated`, `kneeling`, …). By
  hand in the object's file, `anim` can also be the index of one of its card's animations. One left sitting or kneeling
  stands up before it walks on, timed to be up as the wait ends.
- **Facing**: the clock it turns to (0 up, 3 right, 6 toward you, 9 left).

The animation and facing show only where the character waits: at a point with a wait, or at the end of a route that
doesn't loop. **Remove point**, or the Delete key, takes the picked point out.

For the whole route: **Loop** (on for a new route; off, it stops at the last point), **Speed (m/s)** (1.4 when blank) and
**Starts at**. **Preview** walks it on the picture as the game will step it, and **Clear route** removes it. With
**Select**, a picked character's route is shown. The route is saved in the object's file:

```yaml
route:
  points:
    - { x: 200, y: 400, wait: 2, anim: scan, face: 3 }
    - { x: 440, y: 400 }
  loop: true
```

In the game the character walks the route over the floor while its scene is the current one, and the team walks past it
rather than round it. Its card is `art.cards.<object id>` in `presentation.yaml`; without one it is drawn as a capsule.
It holds where it is while:

- any action targets it (talking to it, but also looking at it or using something on it), from the leader's walk up;
- a script walks it somewhere. Afterwards it jumps back to its route, to the place it left off (it doesn't walk back),
  so content that wants it to stay where it was walked to should set `route: false` first;
- it is down.

`alter: { object: <id>, route: false }` stops the route and `route: true` starts it again from where it left off.
`alter: { object: <id>, at: <marker> }`, which moves the object, stops it too; a `route: true` after that makes it jump
from the marker straight back to the place on its route where it stopped (it doesn't walk there). On a click-only scene
the route is ignored, but the object can still be clicked. Save games keep each route's progress.

The scene's **Check** section warns of a route on a click-only scene, a point off the floor, a route with a single point
(it just stands there), a routed character with no card, and a point with an animation or a facing but no wait (it
walks straight on, so neither is ever shown; the end of a route that doesn't loop needs no wait).

## Story flags

The map's **Story flags** table lists each flag, what sets it and what tests it. **Add flag** declares a new one in
`flags.yaml`: its id (a lowercase letter, then lowercase letters, digits and `_`), its kind (a bool is set or not, a
counter counts) and what it starts at (0 or 1 for a bool, any whole number for a counter). The hotspot panel's and the
dialogue's flag tests and changes offer the flags declared. A save made in the game before you added a flag still loads:
the new flag starts at its start value.

## Checks

The editor checks the game as you work. Each scene's **Check** section, on the map and the scene screen, lists its
problems: exits that lead nowhere, scenes the start can't reach, missing pictures, geometry the engine can't use. Voice
ids with no file under `audio/voice/` are warnings (the game shows their text alone). A scene's depth map is checked
too: a size that isn't the scene's shape and at least its size (4:3 and 640×480 for a 640 scene) is an error; a fit over
6 rows (or no open floor to fit it on), a front map out of date with the floor, scale or camera (the next save makes it
again), and a front map on a scene with no per-pixel depth (a click-only one, or one with no scale), which the game
doesn't use, are warnings. The same checks, for the whole game, from the command line:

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
picture narrower than 4:3, or a 4:3 one of another size, is imported with a warning (a wider one makes a wide scene,
below).

### Wide scenes

A picture wider than 4:3 makes a walkable scene that wide: the scene's `width` is the picture's width at the scene's 480
rows, half the width of a picture 960 tall (a 2048×960 picture makes a 1024 scene), from 640 up to 2048 (a 4096×960
picture). Paint it 960 tall; a wide picture of another height, or one wider than a 2048 scene, is imported with a warning.
The panel's **Width** row says how wide the scene is (`1024 px · pans`), and the screen file keeps it, with the scene's
centre column (`pixelMetric.centerX`, half the width); a 640 scene's file has neither. The scene canvas is as tall as a
640 scene's and scrolls across; everything drawn on it (floor, hotspots, entries, masks, routes, items) is in the scene's
own pixels, up to its width, and the cursor readout says `<width>×480`. A click scene stays 640 wide whatever its picture
(the panel says so). In the game the view is 640 wide and pans to keep the leader in view (see [web.md](web.md#wide-scenes)).

Importing a narrower picture narrows the scene, but not while an entry, a hotspot (its box or its walk-to point), a floor
polygon's corner or a corner of the polygon being drawn lies past the new edge: the editor names the first (`entry east
lies past x 640: move it first`), and the picture is kept with the scene as wide as it was. Move it in (or finish or drop
the polygon), then import the picture again. Masks and route points don't stop it: the checks report those past the
width instead. The checks report an entry, walk-to point, floor corner or route point that lies past the scene's width
(in a file edited by hand, say, or left out east of a narrowed scene), a hotspot, a mask or a mask's strip only when it
lies wholly past it (one reaching past the edge can still be clicked where it is), and a wide scene with no floor.

A depth map lets characters walk behind what is in the picture, pixel by pixel, with no masks. It needs a walkable scene
with its scale set (a click-only scene has no depth). Pick its kind in **Depth kind** before **Import depth map**:

- **Rendered (metric)**: the camera depth of a 3D render, as a 16-bit grey `.png` or a raw `.u16`, picked together with
  the `.json` written beside it (`depth_far`, the metres at 65535; and `w` and `h` for a `.u16`, which is converted to a
  16-bit `depth.png`). 65535 is no surface. It is exact when both the scene's camera and its near and far scale figures
  match the render (see Scale, below): the horizon row and the camera's height come from the figures' fit.
- **Estimated (relative)**: any `.png`, `.jpg` or `.webp` from a depth estimator (one in ComfyUI, say), larger values
  nearer, as Depth Anything writes them. The editor fits its values on the scene's open floor, where the scale already
  says how far each row is.

A depth map has the scene's shape and is at least its size: 4:3 and at least 640×480 for a 640 scene, and for a wide one
any whose width at 480 rows comes to the scene's (as the picture's does), at least `<width>`×480. Any other is refused.
The editor keeps the file as the scene's `depth` and makes
its **front map** from it, `front.png` beside it: for each pixel, the floor row at the same distance along the ground from the camera.
Both are named in `presentation.yaml`, and the room file keeps how the front map was made. In the game a character's pixel
is hidden where the front map's row is in front of the row its feet stand on, and a click there goes to what is behind
it. Masks cut from the picture are never hidden; characters, items lying in the scene and card masks are.

The panel shows the depth map's kind and its **Fit**: how many rows the front map is off the open floor, at the 90th
percentile. Over 6 rows it warns: an estimate is unreliable there (masks may still be needed), and a rendered depth
disagrees with the scale figures or the camera. **Show front rows** paints the front map's rows over the picture, blue at
the horizon to red at the bottom (clear where it hides nothing). Items lying in the scene and card masks are drawn cut
where the front map hides them, as the game draws them.

The front map belongs to the floor, scale and camera it was made for. When any of them changes it is out of date (the
checks say so), and the next save makes it again from the depth map's file: the new `front.png` is written and shown, and
the room keeps the new fit. If the depth map's file is gone, the save goes on and says the front map can't be made again.
So it does for a scene widened since its depth map was imported: a depth map made for the old width would be stretched
across the new one, so import one of the scene's new shape.

## Transitions and filters

An exit can go to its scene with a **transition** instead of a cut. Pick the exit's hotspot and choose its **Transition**
under **Goes to**:

- **Cut** (the default): the new scene at once, as before. Nothing is written for it.
- **Fade**: down to black in half a second, then up again in half a second, in the original's 17 brightness levels.
- **Dissolve**: the original's dissolve, the new scene coming through the old in 4×4 blocks in six steps of 206 ms.
- **Doors**: two doors slide shut from the sides over the scene being left (0.6 s), stay shut (0.2 s), then open on the
  new scene (0.6 s).

It is written on the exit's screen change, `transition: dissolve` beside `to` and `entrance`. The second half (the fade
up, the dissolve, the doors opening) waits until the new scene is on show, and clicks wait until it is over. A beam has
its own effect, so its Transition is disabled, and a change back to the ship (`to: $ship`) can't have one. **Preview**
beside it runs the transition on the scene canvas: from the 640-pixel view the canvas is scrolled to, into the scene it
goes to (from that scene's left edge, grey if it has no picture), with the geometry hidden while it runs. Press it again
to start it again.

A scene's background panel has its **Filter**, written to `presentation.yaml` as the scene's `filter`:

- **Film**: an old film's look, drawn in greys with a slight crush, flicker, grain, a scratch now and then, dust and a
  vignette, at 24 frames a second.
- **CRT**: the scanlines, aperture mask and vignette of the player's CRT setting (see [web.md](web.md)), over the whole
  frame while the scene is on show.
- **None** (the default) takes it out of the file again.

The canvas shows the filter over the picture as the game draws it: Film plays its frames, the CRT lies over the view,
both under the geometry. On a wide scene it shows the filter over the 640 columns the game shows at the canvas's scroll,
outlined. During a transition each side is filmed by its own scene's filter; the CRT follows the scene
changed to. Back aboard the ship (after a change `to: $ship`) nothing is filtered.

The doors are flat dark panels unless the scene being left has a **door panel**: **Import door panel** takes a picture
4:3, as the view is (1280×960, whatever the scene's width; another size is imported with a warning), whose left half is
the left door and right half the right door. Its transparent pixels show the scene through the doors. It is copied to
`art/rooms/<world>/<scene>/doors.<ext>` and named as the scene's `doorPanel`; importing it never changes the scene's
width. The panel always comes from the scene being left: the doors close over it with its panel, and open on the new
scene with the same panel. The checks warn of an exit (or a cutscene's screen cue) that closes doors from a scene with
no door panel: plain panels are drawn.

```yaml
# presentation.yaml
art:
  rooms:
    away.landing:
      plate: art/rooms/away/landing/plate.webp
      doorPanel: art/rooms/away/landing/doors.webp
    ship.bridge:
      filter: film
```

The view-only build shows the Transition and Filter read only, and still previews them.

## Scale

A walkable scene's **Scale** panel has the near and far figures: the row each stands on and its size, from 1 to 200 %
(100 % is full size, 200 % twice it). It also takes the scene's **camera**: its focal length in the 640×480 picture's
pixels and how many degrees it looks down. The camera takes effect only once both fields are filled; clearing either one
removes it, and the camera is level again, at the engine's usual focal length. For a scene rendered in 3D, give the
render's camera: the focal length is 240 / tan(vertical field of view / 2), and the pitch its angle below the horizon.
A rendered depth map's front rows come out exact only when the near and far figures match the render too: the horizon
row and the camera's height come from the figures' fit.

## Masks

A mask is a part of the background that characters walk behind. With the **Mask** tool, click around the part to draw a
polygon, and close it on its first corner, with a double-click or with Enter. Name it, then **Cut mask**: the editor cuts
that part out of the picture into `art/` and adds the mask to `presentation.yaml` and its object to the game. A character
standing below the mask's lowest point is drawn in front of it; one above it, behind. A scene needs a picture before it
can have masks.

## Rooms from 3D scenes

A scene's background can be rendered from a 3D scene: a Blender `.blend`, or a map in the Quake 3 format compiled to a
`.bsp`. The render is a **room bundle**, a folder named `<something>.room` that holds:

- `meta.json`: the format and its version, the source's kind, the camera's name, the look, and each door's id, box on the
  plate and number of frames;
- `camera.json`: where the camera stands and which way it looks (metres, z up), its vertical field of view, the plate's
  size and the depth's far distance;
- `plate.png`: the picture, with every door shut;
- `depth.u16`: the camera depth of each of the plate's pixels (little-endian 16-bit, 65535 at the far distance and for
  the background), rendered with every door open;
- `floor.json`: the walkable floor's height and its outline on the plate, traced from the floor the camera can see;
- `doors/<id>/1.png`, `2.png`, …: each door's box on the plate, frame by frame as it opens, the last one fully open.

Render one with

```sh
npm run rooms -- render <scene.blend|map.bsp> --camera <name> [--look afu] [--size WxH] [--out dir] \
  [--assets dir] [--floor-height m] [--door-steps n]
```

It needs Blender (`$BLENDER`, or else `/Applications/Blender.app`), which runs `art/blender/rooms/render_room.py`. The
bundle goes to `<source>-<camera>.room` beside the source unless `--out` says where; relative paths are from the folder
you run it in. `--size` is the plate's size, 1280x960 unless given: at least 4:3, with an even width and height.
`--look afu` finishes the plate and the door frames as the original's backgrounds were, at half size in 192 colours
with an ordered dither, then doubled; the default, `plain`, leaves the render as it is.
`--floor-height` gives the floor's height in metres when it isn't the first floor below the camera, and `--door-steps`
how many frames a door takes to open (6). For a map, `--assets` is the folder with its textures and shader scripts,
unless the `.bsp` is in a `maps/` folder: then it is the folder that one is in. `--unit` (0.0254 metres a map unit) and
`--far` (the depth's far distance, 80 metres) are rarely needed. The head of `tools/rooms/src/cli.ts` lists every option
with its default.

In a `.blend`, `--camera` names the camera object: a perspective camera with no lens shift and no roll. Each object
in a collection called `doors` is a door, opened by its action from the action's first frame to its last; its child
objects move with it (a child of a door in the collection isn't a door of its own). An object in the collection with no
action is left out, and the render's warnings say so; its children in the collection can still be doors. The door's id
is its name in lower case, with any character other than a-z, 0-9 and `_` made `_`, and `door_` in front if it doesn't
then start with a letter. A `.blend` is lit by its own lights.

A door frame is rendered at that scene frame, so any other animated object in the scene (a fan, a blinking light) moves
too, and the door's crop then reaches out to take it in: keep a scene's other animation still, or off, when rendering
it. The depth leaves out a `.blend`'s see-through surfaces only when their material's render method is **Blended**:
EEVEE Next's default, Dithered, is taken as solid, so set glass and the like to Blended. The floor is found by casting
rays into the scene as the viewport shows it, so while it is found each object's and collection's viewport switches
(and each object's and collection's eye in the view layer) are set to match its render switch: what the render hides
doesn't stand on or block the floor, and what it shows does. A collection excluded from the view layer stays out of
both.

In a map, `--camera` is the `targetname` of a point entity placed as the camera: its `origin` is where the camera
stands, its `angles` (pitch, yaw, roll; a lone `angle` is the yaw) where it looks, and its `fov` its vertical field of
view (50 if it has none). The roll must be 0. Each `func_door` is a door (those in one `team` open together, each
moving its own way), moved as the game would move it: along its `angle`, by its size less its `lip`. Its id is
`door<N>`, where N is the number of the team's first brush model (`*N`). A door that starts open (spawnflag 1) isn't
supported: it is drawn shut, and a warning names it. A `.map` is compiled first, with q3map2 (and lit by it, for its
lightmaps): `rooms render` reads only the compiled `.bsp`.

What a map draws is its world and its `func_door`, `func_static`, `func_plat`, `func_bobbing`, `func_rotating`,
`func_train`, `func_pendulum` and `func_button` entities; other entities' brushes are left out. It is lit as the game
lights it, not by Blender's lights: each surface is unlit emission, its picture times its lightmap (or its vertex
colours, when it has no lightmap) times 2, with the shader's glows added. Additive surfaces, and shaders lit by neither
a `$lightmap` stage nor their vertex colours, show their picture alone, plus its glows. Pictures, lightmaps and vertex
colours are read as sRGB and multiplied in linear.

The floor is traced on a grid of 4-scene-pixel cells: a cell is floor when the floor lies under it and the camera can
see that floor with every door shut. The 4 largest regions of floor cells become the floor, largest first; a region of
fewer than 64 cells is dropped. A region with a hole in it (around a crate, say) is cut into pieces without holes that
meet along the cuts, so what stands in the hole stays unwalkable.

In the Scene screen, **Import room** in the Background panel takes a bundle's folder. On a walkable scene the import
first makes the scene as wide as the bundle's picture (as importing a picture does, see [Wide scenes](#wide-scenes)); if
the scene can't be narrowed to it, because something lies past the new edge, the import stops there and changes nothing.
A picture wider than the widest scene (more than 2048 wide at 480 rows) is refused, and nothing is imported; one
narrower than 4:3 is imported with a warning, as the scene stays 640 wide and the picture is stretched across it, so the
floor and doors don't line up with it, and it has no depth taken. The import then takes the bundle's camera (the
**Scale** panel's focal length and pitch), puts the near and far figures on the camera's line, takes the picture, and
takes the depth fitted on the floor the bundle proposes, enlarged to the scene's width × 480 where it is narrower than
the scene. Each door becomes a mask cut from the picture where the door stands shut, with its opening as the mask's
animation 1, and an exit hotspot `<scene>.door_<id>` over it. The opening's frames are laid side by side in one picture,
wrapping onto rows below where a row would be wider than 4096 pixels, the most every phone takes; a door whose frames
don't fit in 4096 × 4096 is refused, and nothing is imported. The bundle's floor is drawn over the picture as a
proposal: **Use the proposed floor** replaces the scene's floor with it (and puts the import's exits on it), and
**Dismiss** keeps the scene's own. A click scene takes only the picture, the doors' masks and their exits, and stays 640
wide (the panel says so for a wider picture); doors past its right edge are left out. The panel lists what the import
left out or changed; if the game's files stop parsing while it runs, it stops and says so.

An exit's **Door** is the door it opens as the team goes through: the door's opening plays to its end, then the scene
changes. While the exit goes nowhere yet, the door shown is the one its box covers most (at least half of it), and it is
written when **Scene** gives the exit somewhere to go. Choose **none** for an exit that opens no door. Choosing none,
moving the exit to **nowhere yet** and then picking a scene again brings the default door back.

A bundle is art: render it outside the repository, or keep it under a game's `art/`, which is not committed. The one
bundle in the repository is `tools/rooms/testdata/box.room`, the tests' fixture, made without Blender (see
[The editor's tests](#the-editors-tests)).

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
it makes two items, places one and has a conversation give the other, and picks both up in the game; it gives the
landing a pillar in an estimated depth map, then walks the captain behind it (hidden, and a click there is the pillar's)
and in front of it (drawn, and clicked) in the game; it gives a character a route, and watches it stop to be talked
to and walk its loop; it widens the landing to 1024 with a wide picture, draws a floor and a look hotspot out at its
far end and a depth map with a pillar in its far half, and in the game walks the captain east until the view has panned to
the end, looks at the far hotspot, and checks that the captain is hidden behind the pillar at two different pans (then
deletes that floor and hotspot again, so the landing can be narrowed); and it imports `tools/rooms/testdata/box.room`
into the landing with **Import room**, takes its floor, sends the hatch's exit to the cave, and in the game watches the
hatch's opening drawn where its still was before the team goes through; and it makes a three-second cutscene on the
landing on the **Timeline**, a caption and a walk by the leader to a point picked on the preview, plays it in the game
(the caption shows and the verbs are locked, then both go back with the leader moved), and plays it again to skip it
with Escape (at once, the leader standing where the walk ends); and it gives the landing an exit to a new hall that
dissolves and the bridge (a blue picture) the film filter, then in the game watches the dissolve halfway (each part of
the picture either the landing's or the hall's, a fifth to four fifths of it the hall's) and sees the bridge drawn
in greys. It starts its own editor and game servers on ports 5292 and 5293, makes the game as it starts and removes it
at the end.

Room bundles are tested against `tools/rooms/testdata/box.room`, a 160×120 bundle of a box room with a crate and a
hatch that slides up. Blender doesn't make it: CI has no Blender, so `renderBox` (`tools/rooms/src/fixture.ts`) renders
the room exactly in TypeScript, from primitive geometry, and stands in for a bundle rendered with Blender from a
`.blend` or a test map. `npm run rooms -- fixture` writes it again. A test checks that the committed copy is what that
command makes (the JSON and depth byte for byte, the pictures by their pixels) and that it stays under 64 KB. The live
render tests (`ROOMS_LIVE=1`, with Blender) render the same box from a `.blend` and from a map and check that they
match it. Rendering a room yourself is described in [Rooms from 3D scenes](#rooms-from-3d-scenes).
