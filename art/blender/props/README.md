# Props

The kit and the weapons the crew carry and the inventory shows: one set of models (`art/blender/lib/props.py`) that both the
characters hold (`art/blender/character/figure.py`) and the icons are rendered from (`item_icons.py`).

## Shapes

The weapons are carved from silhouettes measured from Elite Force's models in five directions (from the side, from above, from
the front and from the two diagonals round their length), kept as simplified numbers in `lib/silhouettes.py`. Being traced from
Elite Force's models, that file is local only and git-ignored, as the models themselves are: without it `props.py stand_in()`
makes each weapon a plain body and grip of the right size, held and fired from the same places. `props.py hull()` keeps the volume all five silhouettes share, cuts holes a side
view can't see, and colours the faces by where they sit; each weapon adds its small parts (lights, slots, trims, clamps) on top.

## Painted textures

Each prop can wear a painted texture: six straight-on views of it, repainted in ComfyUI. The round trip:

```
blender -b --factory-startup -P art/blender/props/texture_views.py -- render art/props/textures   # every prop, or add phaser,rifle
```

writes, for each prop, `art/props/textures/<item>/` (its six views rendered, `views.json` saying where each sits and how it maps
onto the prop) and `art/props/textures/_comfy/<item>_sheet.png`, the views on one grey sheet, with `prompts.txt`. Repaint each
sheet with `art/workflows/prop-texture-i2i.json` (Krea 2 Turbo, denoise 0.35, a fixed seed: the views must keep their shapes and
places), saving as `<item>_restyled`. Copy ComfyUI's `<item>_restyled_00001_.png` into `art/props/textures/<item>/` and run

```
blender -b --factory-startup -P art/blender/props/texture_views.py -- cut art/props/textures
```

Or let `art/blender/props/comfy_textures.py` do the ComfyUI part on a server (`COMFY_URL`, as in docs/unity-local.md): it
uploads each sheet, runs the same graph and saves `<item>_restyled.png` where the cut step looks:

```
COMFY_URL=http://<gpu-host>:8188 python3 art/blender/props/comfy_textures.py art/props/textures [phaser,rifle]
```

The cut step then into its six views, each keeping its render's outline. From then on the prop wears them
everywhere: each face takes the view that looks at it most squarely, blended where two meet, by where its points and faces are in
the prop's own space (each mesh records `prop_pos` and `prop_nrm` as it is built), so the paint stays put wherever the prop is
carried. A part lit from within (a light, a glowing tip) keeps its own colour; a prop with no textures keeps its plain finish.
`art/props/` is generated art, kept out of git.
