# The example crew

Three original characters for the new game, rendered into crew cards the engine draws in walkable scenes. They are examples
for now: a game's own cast replaces them the same way.

| File | Crew id | Name | Look |
|---|---|---|---|
| `captain.yaml` | captain | Captain Rowan | commanding officer, red duty uniform, four pips, hair in a ponytail |
| `security.yaml` | security | Lt. Commander Teague | chief of security, gold hazard suit, tall and muscular |
| `science.yaml` | science | Lieutenant Kesh | science officer and away-team lead, teal duty uniform, two pips, a species of the game's own with a crest |

Each file is a character's numbers: height in metres, skin colour, an optional crest (a species of the game's own), the uniform
(its style, department colour and rank pips), and a `human` block: MakeHuman's body sliders (gender, age, muscle, weight,
proportions, from 0 to 1), its mix of ancestries, and the skin, hair (with an optional darker tint) and eyebrows by their names in MakeHuman's system
assets (`tools/characters/src/spec.ts` has the schema). The faces are MakeHuman's generated ones, not anyone's likeness.

The uniforms are in the style of the Starfleet of Voyager's day, as Elite Force dresses its crew, made here from scratch (none of
Elite Force's models or textures are used): `duty` is the black jumpsuit with the department's colour across the shoulders, a grey
undershirt at the collar, a combadge and rank pips; `hazard` is the away team's armoured suit: black with panel seams, the
department's colour over the upper chest (chevron-ribbed) and in domed shoulder pads, a grey harness straight down the front and in
an H across the back, a belt and buckle, dark gloves and gauntlets, a holster and a pouch, knee pads, shin plates and tall boots.
The colours are placed on the figure as it stands, arms down, so the yoke covers just the tops of the sleeves as it does in the game.

## Making the cards

```sh
npm run characters -- setup             # once: Blender's MPFB extension, MakeHuman's CC0 assets, the motion capture
npm run characters -- render            # all three (or name them): about 70 s each
npm run characters -- sheet             # renders/<id>/sheet.png, every frame, to look over
npm run characters -- apply <game>      # into games/<game>: art/cards/<crew id>/ and presentation.yaml's art.cards
```

`setup` downloads the MPFB extension (GPL-3.0, from extensions.blender.org) and MakeHuman's system assets (CC0, 281 MB) into
`~/pcode/unity-art-cache/mpfb/` (or `$CHARACTERS_CACHE`), checks each against the sha256 pinned in `tools/characters/src/setup.ts`,
installs the extension into Blender and unpacks the assets into its user data. It also downloads the motion-capture clips
`art/blender/character/motion.yaml` names into `mocap/` there, each checked against its sha256. Nothing of it goes into git.

`render` runs Blender headless (`art/blender/character/figure.py`; `$BLENDER` or /Applications/Blender.app): MPFB builds the
body with MakeHuman's game-engine rig, eyes, eyebrows, eyelashes, hair, a long-sleeved top and trousers, and black boots; a shader
recolours the clothes zone by zone as the uniform, picking each colour from where the point sits at rest (so the edges are straight
lines) and keeping the cloth's own folds; the combadge, pips, shoulder pads and buckle are small pieces on the rig's bones; the rig is posed frame by frame and Cycles renders it. Each card is packed into `renders/<id>/card/`: one WebP strip per animation, a still, and `card.json`, its
presentation entry. `renders/` is not committed, like all the new game's art. `npm run editor:new -- <id>` makes a game with this
crew as its away team and copies their cards in when they have been rendered; `apply` puts them into a game made before that, or
onto other crew (`apply <game> lead=science`).

A card has the engine's animations (`engine/src/view/actors.ts`): a walk in each of the 12 screen directions (8 frames), a stand in
every other direction, and talk (10 frames) and idle (8) facing front, right and left.

The walk, stand, idle and talk are motion capture: loops cut from clips of the CMU Graphics Lab Motion Capture Database
(mocap.cs.cmu.edu, free for all uses), a brisk walk, a person standing about and someone explaining with their hands, named with
their loops in `motion.yaml`. `art/blender/lib/mocap.py` retargets the actor onto each figure by world-space turns from the clip's
T pose (the spine, neck, head and collarbones as they turn; the arms by direction only, tucked toward the sides as an actor
holding the markers clear does not; the hands following the forearms), takes the walk's forward travel out, keeps the lower foot
on the floor, and stands the back, the neck, the head and the shoulders up out of the loop's mean stoop (actors slouch and watch the floor),
the chest and chin a little prouder than that; the stills (the stand, the portrait, the base of the phaser shot) are the idle's most
upright moment. A loop's frames last as long as the clip took (length /
120 / frames), except a walk's, which last as long as the figure's stride takes at the engine's 2 m/s, so its feet keep pace with
the ground. `card.json` now carries each walk's `stride`, so the engine steps those animations by distance walked, and the
paced delays are only the fallback. The other animations (the phaser shot, an enemy's waking and firing) are hand-made turns on top of the
actor's stand; an enemy's collapse is hand-made from the rest pose (`FALL_KEYS` in figure.py). Without the clips (no `setup`) every pose is hand-made, as before.

They are lit to sit beside A Final Unity's pre-rendered crew: a small, hard key light high on the left (crisp shadows that model
the form), a dim cool fill, a rim from behind and a warm bounce from the floor, under a dim sky-and-floor ambient, through AgX's
filmic tone curve. The cloth is near-matte with only a trace of sheen, soft creases fixed to it and the clothes' own ambient
occlusion in its folds; the hazard suit's shoulder pads are shallow moulded shells sunk into the sleeve; the skin scatters a
little light under its surface and has no clear coat (`LOOK` in figure.py holds these numbers; `FIGURE_LOOK` overrides them for
a trial render); a dithered shadow sits under the feet. Cells are 360x400 at scale 2 (the 1280x960 pictures' pixels); a
1.8 m figure stands about 165 of the scene's pixels tall at full scale, as A Final Unity's crew do. The camera looks down at 14
degrees. `RENDER.pixel` in spec.ts set to 2 draws them at the scene's own pixels and doubles them, for a chunkier sprite.
A card also falls when its crew member is put down (`CREW_FALL` 0x100 + the stand's index, 6 frames, past the original's
byte-sized indices): facing the camera's side of the screen, the knees give and it sits down hard and goes over onto its back;
facing away, it drops to its knees and pitches onto its front, hands out. Either way it turns square to the camera as it goes and
lies inside its cell, going on into its lying animation (0x106 on its back, 0x107 on its front). The engine plays them in place
of turning the card on its side (engine/src/view/actors.ts `setDown`), and shows one already down lying. Revived, it gets up
(`CREW_GET_UP` 0x108 from its back, 0x109 from its front, 6 frames: the fall played backwards, slower), into the front stand from
its back or the stand facing away from its front. What put it down decides the fall, where the script's damage says (`react`'s
`by`: `stun`, `beam`, `blast`, `blow`; a stun is `stun` and a shot `beam` unless it says): a stun slumps (`CREW_SLUMP` 0x190 + the
stand's index: the knees give and hit the floor, it sinks onto its heels and sags back), a blast throws it back off its feet
(`CREW_THROWN` 0x196: arched, the arms flung up as it goes over, slammed down flat), and anything else falls as above; both new
ones end on the back. Hurt and still standing (the sim's `hurt` event), it staggers.
A card also has a phaser shot in each direction (`FIRE_PHASER` 12 + direction, 4 frames): the right arm comes up with a type-2
phaser, holds on frame 2 while the beam is drawn, and recoils, then goes on into lowering it (`LOWER` 0x110 + direction, 3
frames, the arm untwisting as it comes down to the hip) and the stand facing that way. The render measures where the phaser's emitter is on that frame in
each direction and writes `card/muzzles.json`, the engine's muzzle table for that crew member (`presentation.yaml`
`art.phaser.muzzles`). Every character also gets `card/portrait.webp`, a square head-and-shoulders portrait (`art.portraits`).
The rest of A Final Unity's crew animations are made too (their numbers in spec.ts, the engine's in
engine/src/view/crewAnims.ts). A stand holds for `FIDGET_WAIT` (6 s) and rolls into its fidget (`FIDGET` 0x120 + the stand's index,
12 frames: the hands come forward to the tunic's hem and settle, the head glancing aside), then back. In conversation a crew member
turns from the front to a side (`TURN` 0x29 right, 0x2a left, into that side's idle) and, when a line spoken to a side ends, back to
the front stand (`CREW_END` 0x10b right, 0x10c left: this project's own, since the original's end-left, 0x1b, is the front stand
here; the engine prefers them to the original's). Facing away, it can turn round to face the camera by its left or its right
(`TURN_ROUND` 0x34, 0x38, the original's indices) for a scene to play. A turn eases the figure round from one clock to another
(`toClock`).

A card also has what a scene can ask of a crew member, each from every stand (`CREW_POSE` + the stand's index, in spec.ts and
engine/src/view/crewAnims.ts): kneel (down on the right knee, leaning in to look at the ground, going on kneeling), scan (a
tricorder comes up in the left hand and sweeps), reach (the right hand out at chest height and back), hail (a tap on the
combadge), sit (at a console, going on working it), stagger (knocked back a step, arms out, recovering) and point; kneeling and
sitting end with `rise` and `situp`. A scene plays one with `alter: { object: <crew>, anim: { crew: kneel } }` (`kneel`, `sit`,
`stand`, `scan`, `reach`, `hail`, `stagger`, `point`; `wait: true` waits for it): the engine picks it for the way the crew member
faces, and `stand` gets up from kneeling or sitting. One kneeling or sitting talks as it is. The engine also reaches out by itself
when whoever is acting uses or takes a thing in the room. And a run in each of the 12 directions (`CREW_RUN` 0x172 + direction, 8
frames) is played while the player hurries (Shift), its frames paced by the figure's stride at 5 m/s; it is motion capture too
(CMU 09_02, "run", in `motion.yaml`). `card.json` now carries the run's `stride`, so the engine steps it by distance run, and the
paced delays are only the fallback. A card without these does what it did before.

Items. Two more poses go with them: `pickup` (bent over on one knee, the right hand to the floor and up again) and `treat`
(kneeling beside a patient, both hands working low in front). The render measures where the right hand is on the frames of a
reach and a pick-up that hold a thing (`HAND_FRAMES` in figure.py) and writes them into `card.json` as each animation's `hand`
(fractions of the cell, null on the frames it holds nothing); the engine draws the item's icon (`art.icons`) there, so no item
needs a model. A treatment draws its own: the medkit stands on the floor by the knee that is down, and a hypospray is in the right
hand while the hands work, so it has no `hand` and no icon is drawn over it. What the crew do with items is the engine's choice (engine/src/view/stage.ts `actionStarted`,
`ruleRan`): the combadge taps the badge; the tricorder and the medical tricorder scan; the medkit kneels to treat a crew member who
is down, or is held out to one standing; taking a thing reaches for it, or picks it off the floor when it is low beside the
figure, and comes up holding it; using a carried item on a thing reaches out holding it, and on a crew member hands it over. The
member turns to face the thing first, and anything that waits on a rule plays once the rule answers, after any walk there.

Weapons. Past the phaser, a crew card has the phaser rifle (`RIFLE` in spec.ts: fired at the shoulder toward each clock, lowered to
the ready, standing at the ready for `RIFLE_READY` before it is put away, and walking at the ready), an overhand grenade throw
(`THROW`, let go on frame 2) and a blow with a stun baton (`STRIKE`, landing on frame 2), and a block (`CREW_POSE.block`). The
props are art/blender/lib/props.py's, the same ones the inventory icons are rendered from (art/blender/props/item_icons.py); the
render measures the rifle's muzzle into `card/rifle_muzzles.json` (the presentation's `art.phaser.rifleMuzzles`). A game arms its
crew with them by naming them in `rules.items` (`rifle`, `grenade`, `baton`): the rifle fires as the phaser does, a point harder; a
grenade bursts where it lands and hurts everyone within 2.5 m, crew too, as a blast; the baton walks up to its target and strikes a
blow (engine/src/sim/weapons.ts). An enemy carries `enemy.weapon`: the Borg's arm, a disruptor pistol (fired as the phaser is held),
a disruptor rifle (at the shoulder) or a blade; every enemy has a strike (`ENEMY_ANIM.strike`, 7). The engine draws each weapon's
effects (engine/src/view/particles.ts): sparks where a beam lands, in its own colours; a grenade's flash, fire and smoke; a baton's
blue sparks; a stun's blue shimmer.

## Sets and enemies

`art/characters/*.yaml` is the example crew `editor:new` uses. A subfolder is a set of its own: `hazard-team/` holds the Hazard
Team example's characters (`games/hazard-borg`): Kesh in a hazard suit, Lieutenant Voss (tactical), Ensign Okafor (the medic) and two
Borg drones. `npm run characters -- render hazard-team/` renders a whole set; any character can be named by id.

A character with an `enemy` block (`{ clock }`) is drawn as a layer of a scene rather than as a walking crew card: it faces one way
and has a scene's animations instead (`ENEMY_ANIM` in spec.ts): 0 idle, 1 awaken, 2 fire, 3 fall (ending on 5), 4 shield, 5 down
(lying), 6 dormant (head bowed, as in an alcove). With `turns: true` it has the whole set in every facing as well, and a walk
(`ENEMY_TURNS`), for a scene that turns it or walks it about; its own clock's keep their numbers: 100 + clock walks the 12 ways;
120 + i stands, 130 + i idles, 140 + i wakes, 150 + i falls (ending on 160 + i, lying), 170 + i shields and 180 + i lies dormant,
each the 6 ways a stand faces (clock 2 x i); 200 + clock fires and 220 + clock strikes the 12 ways. The drones have it. The `borg` uniform style is a drone's ribbed black armour, black gloves, chest
conduits, tubes to the neck, an armoured left shoulder, a sleeve weapon over the right forearm, an eyepiece and a skull plate; its
lenses glow in the `department` colour, and its `shield` animation is a flicker of green cells round it. A shot drone's knees give, it sits
down hard and goes over onto its back, turning to the camera as it falls so it lies away from it, inside its cell; its feet,
then its seat, stay put on the floor, and the whole of it rests on the floor in every frame.

## Looks

A character's `look` picks how it is drawn: `lit` (the default) as photographed, as above; `toon`, three flat tones of light and
shadow and a thin ink outline; `comic`, two tones and a heavy outline. The drawn looks render with EEVEE (quicker than Cycles): each
material's colour is lit by a plain white diffuse cut into bands, and the outline is the mesh again, a little fatter and turned
inside out, casting no shadow. `retro: { colours, pixel }` gives any look a mid-90s pre-rendered finish: drawn `pixel` times smaller
(2 by default) and doubled back without smoothing, in `colours` colours (24) of the character's own, one palette for all its frames
(median cut over the first frame of each animation), with a 4x4 ordered dither and a hard edge (`paletteOf`, `dither` in pack.ts).
`afu` draws it as A Final Unity's pre-rendered crew are drawn: lit soft from the front and above with a broad fill and no rim, the
cloth matte, rendered at the scene's own pixels (half the cell) and finished there: the shadows lifted to a charcoal under a fine
grain that holds still from frame to frame, then 64 colours of the character's own with Floyd-Steinberg error diffusion, the
speckle AFU's sprites have, and a hard edge (`AFU` in spec.ts; `afuTone`, `diffuse` in pack.ts). A `retro` finish, if the file has
one, is put on instead.
The uniform style `pulp` is a 1930s serial's space tyrant: the suit's colour all over, the department's at the cuffs, belt, collar
and in a lozenge on the chest, a tall flared collar, a cape and a finned skullcap (`cape`, `cap`, `emblem` set their colours).

## Writing a character

A character is one file, `<id>.yaml`, and nothing else: no mesh, texture or picture to make by hand. To make one:

```sh
npm run characters -- new path/to/cast/sela.yaml   # a template with every field and its choices in the comments
npm run characters -- lookbook path/to/cast        # every file in the folder, standing, in each look: cast/lookbook.png
```

`lookbook <dir> [lit|toon|comic|retro|afu...] [--force]` renders each character's still (a crew member's front stand, an enemy's
first idle frame) once per look into `<dir>/renders/<id>-<look>/` and lays them out a column per character, a row per look
(`retro` is `comic` with the character's `retro` finish, or 24 colours at half size). A render is kept until its file or
figure.py changes, so adding a file and running it again renders only the new one. A character's `ref:` (a PNG, relative to its file)
goes along the top, to compare against. The folder can be anywhere: a cast that must not be committed keeps its files, references
and lookbook outside the repo. A finished character moves into `art/characters/` (or a set's subfolder) for `render` and `apply`.

| Field | What it is | Choices |
|---|---|---|
| `id`, `name`, `role` | the file's name and the crew member's id; the name a game gives it; a note | `id`: lower case, digits, dashes |
| `height` | metres | 1.2 to 2.4 |
| `skin` | the neck's colour (the whole skin with a `crest`) | `#rrggbb` |
| `crest` | a ridge of plates over the crown: a species of the game's own | `#rrggbb` |
| `enemy` | a scene's enemy facing `clock` rather than a walking crew card | `{ clock: 0-11, weapon?, turns?: true }`, 6 toward the camera |
| `human.gender`, `age`, `muscle`, `weight`, `proportions` | MakeHuman's sliders | 0 to 1; age 0.5 is about 25, 1 about 90 |
| `human.race` | the mix of ancestries | `{ african, asian, caucasian }`, 0 to 1 each |
| `human.skin` | the skin texture | `young_`, `middleage_` or `old_` + `african_`, `asian_` or `caucasian_` + `female`/`male`; `toon01` |
| `human.hair`, `hairTint` | hair, darkened by the tint | `none`, `afro01`, `bob01`, `bob02`, `braid01`, `long01`, `ponytail01`, `short01`-`short04` |
| `human.eyebrows` | | `eyebrow001`-`eyebrow012` |
| `uniform.style` | the outfit | `duty`, `hazard`, `borg`, `pulp` |
| `uniform.department` | the department's colour (a drone's lenses, a tyrant's trim) | command `#8a1619`, operations `#c08a1c`, science `#1f6c7c` |
| `uniform.pips` | rank pips on a duty collar | 0 to 5 in halves |
| `uniform.suit`, `undershirt`, `harness`, `boots`, `badge`, `cape`, `cap`, `emblem` | the other colours (the last three pulp's) | `#rrggbb` |
| `look`, `retro` | how the game's card is drawn (see Looks) | `lit`, `toon`, `comic`, `afu`; `{ colours, pixel }` |
| `ref` | a picture to compare against in a lookbook | a PNG, relative to the file |

## Restyling with ComfyUI

The render has MakeHuman's faces, bodies and clothes, recoloured; a painted pass can add a tailored uniform's seams and trim. To paint over it while keeping every frame's pose, outline and feet:

1. `npm run characters -- comfy <id>` writes each strip flattened onto grey to `renders/<id>/comfy/<id>_<anim>.png`.
2. In ComfyUI, load `art/workflows/character-strip-i2i.json`, load a strip, set Save Image's prefix to the same `<id>_<anim>`,
   and queue. Keep the seed fixed and denoise at 0.3-0.45 for all of a character's strips, so they agree.
3. Put the outputs (`<id>_<anim>_00001_.png`) in one folder and run `npm run characters -- restyle <id> <folder>`: the colours
   come from your strips, the alpha and shadow from the render. Strips you left out stay as rendered. Then `apply` again.

`art/workflows/character-concept-t2i.json` draws a turnaround sheet from a description, for working out a new character's
look before writing its numbers.
