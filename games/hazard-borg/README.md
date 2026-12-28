# The Hazard Team example

A walkable scene for the new game: an away team in a Borg alcove chamber. Original characters, art and sound throughout; nothing
of Elite Force or A Final Unity is in it (Elite Force's models were only looked at, as reference, from a local folder).

**Play it:** `npm run dev -w apps/web`, then `http://localhost:5173/?game=hazard-borg&dev`.

## The scenario

1. The team beams in one by one and sounds off. Kesh spots the relay node; the drones in the alcoves are regenerating.
2. Talk to the team (TALK on a member): Kesh explains the objective and that the Borg adapt; Voss, Okafor and Teague answer too.
   The tricorder on the node, a drone or the alcoves says more.
3. Touch the node, or fire at it or at a drone, and the drones wake. The Collective speaks; the combat music starts.
4. The drones fire on their timers at a random member still standing. Two hits put a member down (they lie flat, their teammates
   call it); they recover slowly, or the medkit treats them, at once and fully when Okafor, the medic, uses it.
5. The first drone falls to any setting. Its fall brings a third, beamed in by the Collective. The other two have adapted:
   below maximum a shot flares on their shields (Kesh calls for maximum). Set the phaser to High.
6. With all three down the node is exposed: a shot at maximum overloads it, the Collective's voice dies, Captain Rowan beams the team
   out, and the game ends (the engine's win, reason 3).

## Files

- **Written by hand (the script):** `game.yaml`, `flags.yaml`, `objects/` (the crew, the items, the chamber's objects: the director
  whose use rules run at the start, the node, the drones, the alcoves, and the two speakers who are never on screen), `conversations/`
  (talking to the team, the engine's own lines, the medkit's lines).
- **Generated** by `npm run example:hazard-borg` (`apps/editor/scripts/hazardBorg.ts`): `screens/away/chamber.yaml` and
  `rooms/away/chamber.json` (the editor's buildScene, from the draft in the script), `presentation.yaml` (cards, the plate, the node's
  and drones' layers, portraits, the phaser table, sounds) and `voices.yaml` (each line's transcript).
- **Media, not committed:** `art/` (the plate and node renders from `art/blender/scenes/borg_chamber.py`, the cards from
  `art/characters`), `audio/sfx/` (`tools/sounds/synth.py`) and `audio/voice/` (macOS `say` through ffmpeg; the Collective is four
  voices at once, pitched down and flanged; the captain is band-limited, as over the comm), `models/` (the room's glTF).

To rebuild everything: `npm run characters -- render security hazard-team/`, then `npm run example:hazard-borg` (`--force` re-renders
the plate, about 90 s; `--no-voices` skips the voices).

## How it fits the engine

- The drones are a scene's layers (`art.rooms[].masks`), not crew: the player's phaser only fires at non-crew objects. Each has a
  `phaser` block and a `timer`; its timer rule plays the fire strip, waits a moment, and `react`s on a random standing member with
  `shot: true`, which draws the beam and plays `phaserOther`.
- Adaptation is the phaser block's `damageFrom: 3` with `gtpUpTo: 2`: settings below maximum run the `gtp` rules (the shield) and do
  no harm.
- The crew have 7 health against shots of 2, so they go down on 1, below their threshold of 2, where the engine's medkit treats them
  (it does nothing at the threshold itself, as A Final Unity's doesn't).
- The plate is rendered through the screen's own camera (the fitted horizon and slope), so its floor lines up with the screen's
  floor, at the cards' scale.
