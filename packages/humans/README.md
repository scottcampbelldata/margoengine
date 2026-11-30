# @margoengine/humans

People in one call. `addPerson(engine, model)` takes a character loaded with `@margoengine/gltf/pbr` and dresses it
the way a film needs it: skin, eyes and strand hair on the materials named for them, an Animator that plays the clips
with cross-fades, skinning about centres of rotation so a raised arm keeps its shoulder and its coat, relaxed hands on clips whose fingers are flat, and the
scene's shadows and sky light. Each further default (face, cloth) arrives as it is built, with no change to the call.

```ts
import {Engine} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {addPerson} from 'margoengine/humans';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const model = await loadGLTF(engine, '/examples/assets/khronos/RiggedFigure/RiggedFigure.glb');
const person = await addPerson(engine, model, {materials: {skin: [model.primitives[0].material.name ?? '']}});
console.log(person.clips.length, person.animator?.state); // its clips; the first one plays
```

## Crowds of hundreds (`./crowd`)

`walkCrowd(crowd, drawer, {walk, stand, stride})` joins a `@margoengine/navmesh` `Crowd`, which moves the people, to a
`SkinnedCrowd` or `VATCrowd` from `@margoengine/animation`, which draws them all in one instanced call. Each agent gets an
instance placed and turned with it (at most `turnRate`, 4 radians a second, so avoidance does not snap a head round), and
its walk cycle moves on by the ground the agent covers divided by `stride`, so feet do not slide at any speed. With
`new Crowd(nav, {density: true})` those speeds are Weidmann's measured ones: about 0.6 m/s at 2 people a square metre.
Agents slower than `standBelow` (0.05 m/s) play the `stand` clip. An agent the crowd pushes back against where it means
to go (its `velocity` against its `preferredVelocity`, which a navmesh `CrowdAgent` has) steps back facing its way, its
walk cycle running backward, instead of turning round to face the push; without `preferredVelocity` the heading follows
the velocity. `variants` (atlas regions) give each agent one outfit
of several by a seeded hash. The entry imports neither package; it reads them by shape.

```ts
import {Engine} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {Animation} from 'margoengine/animation';
import {SkinnedCrowd, bakeBones} from 'margoengine/animation/instanced-skin';
import {Crowd, NavMesh} from 'margoengine/navmesh';
import {walkCrowd} from 'margoengine/humans/crowd';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const model = await loadGLTF(engine, '/examples/assets/khronos/RiggedFigure/RiggedFigure.glb');
const people = SkinnedCrowd.attach(engine, bakeBones(new Animation(model)));
model.dispose();
const plaza = new NavMesh([[0,0,0], [40,0,0], [40,0,40], [0,0,40]], [[0,1,2,3]]);
const crowd = new Crowd(plaza, {density: true});
for (let k = 0; k < 300; k++)
  crowd.addAgent({position: [1 + (k % 20) * 0.6, 0, 1 + Math.floor(k / 20) * 0.6], radius: 0.25, maxSpeed: 1.34}).setTarget([39, 0, 20]);
const walkers = walkCrowd(crowd, people, {walk: 0, stride: 1.4});
for (let k = 0; k < 30; k++) {
  crowd.update(1 / 30);
  walkers.update(1 / 30);
}
console.log(walkers.instances.length, walkers.phases[0]); // 300 people, each at its own place in the cycle
```

## Period cast kit (`./cast`)

Clothes for a period film, cut in code for measured bodies: 1910 American West (US Forest Service rangers, miners,
loggers, railwaymen, townsmen) and 2011 coastal Japan (office workers, school pupils, fishermen). Each garment is a
thick mesh with seams and hems; layers stack from the skin out and never pass through each other at rest. Cloth
reflects light by the microcylinder model fitted to measured fabrics (Sadeghi et al. 2013), with a thin layer of loose
fibre ends over wool and cotton (`fuzz`: their grazing sheen), and is drawn with glTF base colour plus
`KHR_materials_sheen`, fitted to that model with the dye's measured colour kept.

```ts
import {Engine} from 'margoengine/core';
import {parseGLTFAsync} from 'margoengine/gltf/pbr';
import {OUTFITS, BODIES, dress, outfitGLB, castCrowd, castVariants, applyCastSettings} from 'margoengine/humans/cast';

const engine = await Engine.create(document.querySelector('canvas')!);
// The 1910 ranger's uniform as one glTF binary: a mesh per garment with its cloth material.
const ranger = await parseGLTFAsync(engine, outfitGLB(OUTFITS['ranger-1910']));

// The garments as data: positions, normals, uvs, indices, seams and fit rings.
const garments = dress(BODIES.us1919Man, OUTFITS['miner-1910']);
console.log(garments.map((g) => `${g.spec.name}: ${g.geometry.positions.length / 3} vertices`));

// A crowd of 200: three miners to each logger, each with a dye lot of his own.
const cast = castCrowd(200, {roles: {'miner-1910': 3, 'logger-1910': 1}, seed: 7});
// The same shares as atlas regions for walkCrowd's `variants` (see Crowds of hundreds).
const variants = castVariants({'miner-1910': 3, 'logger-1910': 1});

// Slider rows on the shared settings shape: a red duck shirt on the miner.
const {outfit, body} = applyCastSettings({outfit: 'miner-1910', garment: 0, fabric: 'cotton-duck', color: [0.4, 0.05, 0.03]});
const miner = await parseGLTFAsync(engine, outfitGLB(outfit, body));
```

| Export | What it is |
| --- | --- |
| `OUTFITS` | Outfits by role and era, each naming its garments, body and sources. |
| `BODIES` | `japan2003Man`, `japan2003Woman` (AIST/HQL 2003 means, head girth from the AIST head database 2001) and `us1919Man` (Army Anthropology 1921, Table 117 group 4m and Table 119 group 5m). |
| `dress(body, outfit)` | Builds the garments in a rest pose: arms hang at the smallest angle that clears the dressed trunk below the armpit. |
| `outfitGLB(outfit, body?)` | The outfit as a GLB, `KHR_materials_sheen` in `extensionsUsed` only. |
| `MEASURED_FABRICS`, `fabricBRDF`, `fabricAlbedo`, `threadScattering` | The paper's measured fabrics and model (Eq. 2 to 13). |
| `periodFabric(kind, color)`, `periodLobes`, `clothLobes` | Period cloth and its fitted glTF lobes. |
| `castCrowd`, `castVariants` | Outfit picks for crowds and walkCrowd regions. |
| `CAST_SETTINGS`, `applyCastSettings` | Slider rows (outfit, body, a garment's fabric, colour, thickness, ease; dye spread). |

How the cloth is set up: period fabrics take the threads of the closest measured fabric (spun cotton, wool and polyester
blends: the linen threads; corduroy: velvet; silk: crepe de chine) with the fibre's own refractive index (cotton 1.555
from Burkinshaw 2016, wool 1.55). The dye colour is the cloth's reflectance: the model's albedo A is solved so the
fabric reflects that colour at normal incidence. The engine's lobes are then fitted to the model's angular shape with
the base colour tied to that albedo; `fitError` reports what the lobes cannot follow (about 0.22 to 0.47: threads
shadow grazing light more than a sheen lobe does).

Not in the kit yet: women of 1910 (no measured body of the period was found), cloth drape and wrinkles (no sourced
bending or shear data yet), the armscye seam (the sleeve tube meets the bodice without stitched topology). To put the
kit's clothes on a loaded, rigged person see the next section. See [docs/limits.md](../../docs/limits.md).

## Dressing a loaded person (`./fit`)

`dressPerson` puts any of the cast kit's 11 outfits on a person you loaded (a Character Creator export, a Mixamo
character, any rig with humanoid bone names) in one call. It finds the body's rest pose (T-pose or A-pose), measures
it (stature, girths, arm and leg lengths, in metres, centimetres or millimetres, facing any way), cuts every garment to
those measures with each layer its ease outside the one beneath, takes skin weights from the body under the cloth and
skins the outfit to the person's own skeleton, so the clothes follow every clip the person plays.

```ts
import {Engine} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {addPerson} from 'margoengine/humans';
import {dressPerson, fitPenetration, riggedBody, applyFitSettings} from 'margoengine/humans/fit';

const engine = await Engine.create(document.querySelector('canvas')!);
const model = await loadGLTF(engine, '/character.glb'); // any humanoid rig, skin material named Body or Skin
const person = await addPerson(engine, model);

// The 1910 townsman's sack suit, cut to this body and skinned to its skeleton.
const outfit = await dressPerson(engine, person, 'townsman-1910');
console.log(outfit.fit.pose, outfit.fit.measures.stature.toFixed(2), outfit.model.primitives.length);

// A looser cut from the slider rows (FIT_SETTINGS on the shared settings shape).
outfit.dispose();
const loose = await dressPerson(engine, person, 'miner-1910', applyFitSettings({fit: 1.5}));

// How far any garment sits inside the body or another garment at rest, in the body's units.
const {body, layers} = fitPenetration(riggedBody(model), loose.fit);
console.log(body, layers); // 0 when nothing is inside the body or another layer
```

| Export | What it is |
| --- | --- |
| `dressPerson(engine, person, outfit, options?)` | One call: fit, GLB, gltf/pbr, cloth materials, skinning to the person's skeleton, shadows. The outfit joins the person's own scene, whichever scene is active. Returns `{model, fit, animation, dispose}`. |
| `riggedBody(model, materials?)` | The skinned body of a loaded model as data (skin material names: `BODY_MATERIALS`, Character Creator's `Std_Skin_*` included). A body split over several skins, as an FBX conversion gives one per mesh, is read as one skeleton, with unweighted bones above the joints (Character Creator's `CC_Base_Hip`) included. |
| `fitOutfit(body, outfit, options?)` | The garments cut and skinned as data: positions, normals, uvs, joints, weights, face kinds, seams; `measures` the body (the neck girth square to the neck, its narrowest ring between the clavicle line and the jaw). |
| `fitPenetration(body, fit, skin?)` | The deepest garment point inside the body and inside another layer, at rest or under joint matrices; `triangleTests` counts the closest points it measured (its work count). |
| `fittedOutfitGLB(model, fit, materials?)` | The fitted outfit as a GLB skinned to the model's own bones. |
| `FIT_SETTINGS`, `applyFitSettings` | Slider rows: `fit` (ease scale, default 1), `ease` (over the body, default 3 mm), `layerGap` (between layers, default 2 mm). |

How it fits: the body's skin is split into trunk, head, arms, hands, legs and feet by the bone that carries most of
each vertex's weight; each garment tube is cut ring by ring around that part's axis (the trunk's centre line, the
hip-knee-ankle and shoulder-elbow-wrist lines) to the convex hull of the body's slice there, which is the girth a tape
reads (ISO 8559-1), and keeps the kit's design (hem, sleeve length, ease, thickness) as Brouet et al. (2012) keep a
garment's design across bodies. Each layer stands its own ease off the layer beneath (a tailor measures the coat over
the vest), not every ease below it added up. Tops go over the shoulders as a tailor drafts them: each column climbs the
convex hull of the body (the shoulder point included) in its own vertical plane from under the arms to the neck base (the shoulder slope), and ends
in a neckline round the neck. The neck is measured square to its own axis, its girth the narrowest ring between the
clavicle line and the jaw (ISO 8559-1). A `GarmentSpec` `collar` stands up the neck (the townsman's 2 1/4 inch shirt
collar), and `points` parts its fronts from the stud and turns the top corners down into wing points; `opening` cuts a V
front down to the break, with `lapel` lapels that roll back from the top button (flat at the break, standing 11 mm off the
chest at the gorge, their folded edge two layers thick) and a turned-down collar on a coat that stops short of the lapel's
point (the notch), and puts a waistcoat over the shoulders. A `cut: 'tie'` garment (`knot` `'four-in-hand'` or `'bow'`)
ties at the collar's front over the shirt and under the waistcoat: a four-in-hand's tapered knot (Fink and Mao 1999), its face showing the wrapped band and the dimple under it, and
its blade down the shirt front to the waist, lying on the shirt and skinned as it is. Coats with buttons hang from the chest to the seat over the waist's hollow and fall plumb below the chest (the hem
never narrower than the chest, and no column of the front coming back in below a belly), as a sack coat does, from the
chest as the body stands with its arms down: the armpit flesh of an A or T rest pose, which comes in with the arm, does
not set the coat's breadth. Each sleeve is set in a ring further in than the sleeve beneath it, so no shirt shows at
the shoulder seam. A hat's `dome` rounds its crown over (the townsman's derby: 5 1/4 inch crown, 2 inch brim, dome
0.6). The outer garments carry folds cut into the cloth at rest (Rohmer et al. 2010): flutes round
a coat's sides and back below the chest, crests out and troughs in about the plumb line, creases inside the elbow and behind the knee, gathers at the cuff and the trouser break over the boot; trousers taper from the thigh to a knee and bottom cut to the seat by S. S. Gordon's 1895 proportions (19 inch
knee and 18 inch bottom on a 37 inch seat). Skin weights: a lattice over each part takes the weights of the body point under the
cloth where it is within 15 mm and faces the same way, and fills the rest by a harmonic solve, after Abdrashitov et al.
(2023); every layer reads the same lattice, so layers keep their order in any pose. The rows over the shoulders, which
cross the trunk, the shoulder's cap and the neck, take the weights of the body point under each instead, so the yoke
turns down with the deltoid when the arm drops. Measured on a test body (T and A
pose, four poses each): nothing inside the body or another layer at rest, no layer through another in any pose, and no
garment over 5 mm into the body. What it does not do yet: push cloth aside at runtime where the body presses into it
(a 20 mm life jacket meets an arm brought in by up to 12.5 mm), drape or wrinkle, straps on sleeveless tops. See
[docs/limits.md](../../docs/limits.md).

## What `addPerson` does

| Part | Default | Option |
| --- | --- | --- |
| Skin (`@margoengine/materials/skin`) | on materials named `Skin`, `Body`, `Face`, and Character Creator's `Std_Skin_Head`, `Std_Skin_Body`, `Std_Skin_Arm`, `Std_Skin_Leg` | `skin: SkinOptions` or `false`; names in `materials.skin` |
| Eyes (`@margoengine/materials/eye`), each fitted by `personEye` (centre from its vertices; a skinned eyeball follows its joint; a Character Creator eye also takes its axis, iris size and iris map) | on `EyeL`, `EyeR`, `Eye`, `Eyes`, `Std_Eye_L`, `Std_Eye_R` | `eyes: EyeOptions` or `false` (what you pass wins over the fit); names in `materials.eyes` |
| Eye shells hidden, as the eye draws its own cornea and tear film | `Std_Cornea_L`, `Std_Cornea_R`, `Std_Tearline_L`, `Std_Tearline_R` | names in `materials.shells`; none when `eyes` is `false`; a tear line drawn by `@margoengine/fbx/character-creator` stays |
| Strand hair (`@margoengine/materials/hair`), 1024 strands across a UV unit, running along the UVs (a direction of three numbers in `hair` follows the joint that carries most of the hair's weight) | on `Hair`, `Brows`, `Eyebrows`, `Lash`, `Lashes`, `Eyelashes`, `Moustache`, `Beard`, and Character Creator's hair materials made from them (`Hair_Transparency`, `Hair_Clap_Transparency`, `Brows_Base_Transparency`, `Lash_Fine_Transparency` ...); CC's lash strands, which carry only their opacity, take a dark brown lash colour unless `hair.absorption` is given | `hair: HairOptions` or `false`; names in `materials.hair` |
| Hair by part: scalp hair and beard coloured apart from brows and lashes, keyed by hair name; a key covers Character Creator's materials made from it, and the longer key wins (`Hair_Clap` over `Hair`) | none: every hair material takes `hair` | `hairParts: {Hair: HairOptions, Beard: HairOptions, ...}` |
| Hair cards (`hairCards()` from `@margoengine/materials/hair`): a BLEND lash card seen edge on darkens the lid line as a fringe of lashes does | on `Std_Eyelash`, `Lashes`, `Eyelashes` | `cards: HairCardOptions` or `false`; names in `materials.cards` |
| Hair by coverage: a MASK hair layer finer than a pixel (a scalp base, stubble, brow and lash strands) blends by its coverage with an alpha-weighted mip chain (`model.setAlphaMode`), so the hairline has no hard cap and stubble no bright specks; other MASK or BLEND hair cards cut by sample coverage (`renderState.alphaToCoverage`, on an antialiased engine) and write depth, so their edges are smooth in any draw order and a scalp layer under them never covers them, read with 16x anisotropic filtering (`model.setAnisotropy`) so cards seen edge on keep their strands instead of drawing as flat slabs and stray pixels. Put back on dispose | layers on `Hair_Clap`, `Stubble`, `Beard`, `Brows`, `Eyebrows`, `Lash` and their `_Transparency` materials; cards on every other MASK or BLEND material with the hair look | names in `materials.layers` (`[]` keeps every cut) |
| Animator (`@margoengine/animator`), one state per clip, named as the clip | starts on the first clip | `clip: 'name'` |
| Cross-fade length for `play` | 0.3 s | `fade` |
| Hands (`@margoengine/rigging/hands`): the relaxed pose on every clip whose finger tracks stay under 15 degrees mean | on, for Mixamo, VRM, MPFB, Godot and humanoid bone names | `hands: HandsOptions` or `false` |
| Anatomy (`@margoengine/rigging/anatomy`): the human body fitted bone for bone, every clip and every IK solve held inside its joint ranges | on, for a rig whose bones a naming `fitHuman` knows uses (the humanoid names, Character Creator and the others it lists) | `anatomy: {limits: false}` keeps the body for reading and IK but holds nothing; `anatomy: false` fits none |
| Skinning: each vertex turns about its own centre of rotation (Le and Hodgins 2016), so a twisted forearm keeps its volume and a coat neither pinches nor balloons at a raised shoulder or bent hips | centres of rotation | `skinning: 'dual-quaternion'` or `'linear'` |
| Hems hang from the legs: a skinned garment the feet carry but that covers no toes (trousers, breeches) has each foot's share of its weights moved to the lower leg, so its hem stays round the shin when the foot turns instead of flipping up behind the heel at toe-off. Character Creator copies a garment's weights from the nearest body point, which gives a trouser hem at the ankle to the foot. Shoes, boots and socks reach the toes and keep their feet. Changes the model's decoded skin in place | on | `hems: false` keeps the file's weights |
| Shadows | the `Shadows` attached to the model's scene, if any | `shadows: Shadows` or `false`, or `scene` (a `@margoengine/scenes` handle) |
| Ambient occlusion | none | `occlusion: scene.parts.occlusion`, or `scene` |
| Sky light (`Sky` from `@margoengine/sky`, `sky.add(model)`): the sky's diffuse light and its reflections, blurred by each material's roughness, so skin keeps its soft sheen under an overcast sky | the `Sky` attached to the model's scene, if any (every glTF model joins it by itself: gltf/pbr `sceneSky`, so a person's outfit and props are lit alike) | `sky: Sky` or `false` (either sets `model.sceneSky` false until dispose) |

A name the model lacks is skipped, so one call serves a man with a moustache and one without.
`personMaterials(names, options)` tells you which look each material name gets, without an engine:

```ts
import {personMaterials} from 'margoengine/humans';
console.log(personMaterials(['Skin', 'EyeL', 'Hair', 'Suit'])); // {Skin: 'skin', EyeL: 'eyes', Hair: 'hair'}
```

An old man's white scalp hair and beard over grey brows and dark lashes, by `hairParts`:

```ts
import {Engine} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {addPerson} from 'margoengine/humans';
import {colorAbsorption} from 'margoengine/materials/hair';
const engine = await Engine.create(document.querySelector('canvas')!);
const model = await loadGLTF(engine, '/examples/assets/khronos/RiggedFigure/RiggedFigure.glb');
const white = {absorption: colorAbsorption([0.62, 0.6, 0.55], 0.3)}; // linear colour, roughness
const person = await addPerson(engine, model, {hairParts: {Hair: white, Beard: white}});
console.log(person.clips.length); // a material named Hair or Beard (or CC's Hair_Transparency ...) is white
```

A Character Creator 4 or 5 export (FBX, Blender preset, loaded with `loadFBX` and the `pbrMaterials` entry) needs
nothing named: `addPerson(engine, model)` puts skin on `Std_Skin_*`, the eye on `Std_Eye_*`, strand hair on its
`Hair_*_Transparency` and `Brows_*_Transparency` hair materials and hides the cornea and
tear line shells. Loaded with `characterCreator(json)` from `@margoengine/fbx/character-creator` as well, the tear line
is the reader's clear glossy strip along the lower lid and stays drawn.

```ts
import {personMaterials} from 'margoengine/humans';
console.log(personMaterials(['Std_Skin_Head', 'Std_Eye_L', 'Std_Cornea_L', 'Boxers'])); // {Std_Skin_Head: 'skin', Std_Eye_L: 'eyes'}
```

`personEye(model, primitive)` gives the `eye()` options `addPerson` fits, to wire an eye by hand. On a Character Creator
model it also measures the upper lid's margin on the head's skin (`Std_Skin_Head`) with `eyeLidMargin`: seen along the
eye's axis, the first point up the ball in nine columns across it that the skin hides, by ray casting (Moller and
Trumbore 1997) and bisection, fitted with a parabola, so the eye's lid shading starts at the margin a camera sees. Walking down the ball the same
way gives the lower lid's margin (`lower` in the result), which `personEye` passes as `lowerLid`. `eyeLashFringe`
measures the upper lash fringe on the model's lash meshes (`Std_Eyelash` cards and `Lash_<part>_Transparency`
strands): the vertices above the axis within 0.3 radii of it, the furthest out along the axis being the tips, as
`eye()`'s `lashes` (`reach` from the margin's point on the ball, `lift` above the margin), so the lashes shade the white.

```ts
import {eyeLashFringe} from 'margoengine/humans';
// One lash from a margin 0.3 radii up, its tip 0.4 radii past the ball: reach about 0.4, lift 0.
const on = Math.sqrt(1 - 0.3 * 0.3);
console.log(eyeLashFringe({center: [0, 0, 0], axis: [0, 0, 1], radius: 1}, [0, 0.3, on, 0, 0.3, on + 0.4], 0.3));
```

```ts
import {eyeLidMargin} from 'margoengine/humans';
// A sheet of skin in front of a unit eye, open below 0.2 radii: the margin is found there.
const positions = [-2, 0.2, 1.2, 2, 0.2, 1.2, 2, 3, 1.2, -2, 3, 1.2], indices = [0, 1, 2, 0, 2, 3];
console.log(eyeLidMargin({center: [0, 0, 0], axis: [0, 0, 1], radius: 1}, {positions, indices})); // height about 0.2
```

Everything is checked before anything is attached: a bad option or an unknown clip rejects and leaves the model as it
was.

## Blinking (`./blink`)

Every person blinks by default. The lids close in 0.10 s and open in 0.21 s, as spontaneous blinks do (Casse et al.
2007), 17 times a minute at rest (Bentivoglio et al. 1997: 26 in conversation, 4.5 while reading), with log-normal gaps
from a seeded generator, so the blinks fall at the same times on every run and a film can seek any frame. The face moves
with the lid: each blink lowers the brows, lifts the cheeks and raises the lower lids by small shares of their morph
targets, on every mesh that has them (face, lashes, brows), and the eyes' lid shading (`eye()` `lidHeight`) follows the
lid down to the lower margin. It runs after the frame's animation, so what a clip puts on the face stays and the blink
closes the rest of the way (a weight w becomes w + (1 - w) b). The targets are ARKit's (`eyeBlinkLeft`, `browDownLeft`,
`cheekSquintLeft`, `eyeSquintLeft` and their right sides) and Character Creator's (`Eye_Blink_L`, `Brow_Drop_L`,
`Cheek_Raise_L`, `Eye_Squint_L` ...), and Character Creator 5 HD heads' expression controls
(`CTRL_expressions_eyeBlinkL`, `CTRL_expressions_browDownL`, `CTRL_expressions_eyeCheekRaiseL`,
`CTRL_expressions_eyeSquintInnerL` and their right sides); a model with none of the blink names is left alone, and `blink.lids` reads 0.
A file that kept its targets but not their names (no `extras.targetNames`) names them `Target 0`, `Target 1` ... in
order, so pass those: `targets: {blink: ['Target 12', 'Target 13']}` (the names match on every mesh, so check which
mesh holds them). A file whose face has no morph targets at all cannot blink this way: export it again with the face's
shape keys (Character Creator: the facial expression morphs; Blender's glTF exporter: Shape Keys on).

```ts
import {blinker} from 'margoengine/humans/blink';
const face = {primitives: [{targetNames: ['eyeBlinkLeft', 'browDownLeft'], weights: new Float32Array(2)}]};
const blink = blinker(face as never, {rate: 26, brows: 0.25}); // talking, a firmer brow; engine.use(blink) on a real model
blink.time = 12.5; // the schedule is a function of time: seek it with the film
console.log(blink.closure, face.primitives[0].weights); // how shut the lids are now, and the weights it wrote
console.log(blink.lids); // 1: one lid target found; 0 would mean nothing blinks
```

| Option | Meaning |
| --- | --- |
| `rate` | Blinks a minute, above 0, at most 120. Live (default 17) |
| `close` | Seconds the lid takes to close, above 0, at most 1 (default 0.1) |
| `open` | Seconds it takes to open, above 0, at most 2 (default 0.21) |
| `brows` | Share of the brow-lowering targets at full closure, 0 to 1. Live (default 0.15) |
| `cheeks` | Share of the cheek-raising targets at full closure, 0 to 1. Live (default 0.1) |
| `squint` | Share of the lower-lid targets at full closure, 0 to 1. Live (default 0.15) |
| `seed` | A whole number: people with different seeds blink apart (default 1) |
| `targets` | `{blink, brows, cheeks, squint}`: lists of morph target names to drive (default the ARKit and Character Creator names) |
| `eyes` | Eye features whose lid shading follows the lid (default none; `addPerson` passes the person's eyes) |

`addPerson(engine, model, {blink: {rate: 26}})` passes options, `blink: false` turns it off, and `person.blink` is the
blinker: `blink()` starts one now, `time` and `playing` follow `person.time` and the frames.

## Pupils that follow the light (`./pupil`)

`pupilDiameter` gives the diameter a pupil settles to for a steady light, from Watson and Yellott's unified formula
(2012): about 7 mm in the dark, 2.9 mm in a lit room and 2.2 mm in sunlight, and less wide in the dark with age.
`pupil` follows a changing light the way the reflex does: it waits about 0.22 s (Bergamin and Kardon 2003), constricts
most of the way within the next 0.35 s and dilates again over seconds, with a slow seeded drift at rest (the hippus).
A long step gives what many short steps would, so a film can render at any frame rate.

```ts
import {pupil, pupilDiameter} from 'margoengine/humans/pupil';
console.log(pupilDiameter(100).toFixed(1)); // 2.9 mm in a lit room
const p = pupil({luminance: 100});
p.luminance = 5000; // a bright light comes on
p.update(0.6); // 0.6 s later, call it every frame with the frame's seconds
console.log(p.diameter.toFixed(1), p.share()); // near 2.2 mm, and that as a share of an 11.6 mm iris for eye() pupil
```

| Option | Meaning |
| --- | --- |
| `luminance` | Luminance the eye sees, cd/m², above 0. Live: setting it starts the reflex (default 100) |
| `age` | Years, 1 to 100; the fit holds from 20 to 83 (default 28.58) |
| `field` | Diameter of the bright field, degrees, above 0 and at most 180 (default 60) |
| `eyes` | Eyes that see the light, 1 or 2 (default 2) |
| `latency` | Seconds before the reflex starts, 0 to 1 (default 0.22) |
| `constrict` | Time constant of constriction, seconds (default 0.12) |
| `dilate` | Time constant of dilation, seconds (default 1.1) |
| `hippus` | Drift at rest, mm, 0 to 1. Live (default 0.12) |
| `seed` | A whole number: pupils with different seeds drift apart (default 1) |

## An eye in close-up (`./eye-region`)

`eyeRegion()` builds everything about one eye that a macro shot shows, for a ball of `radius` at the origin looking down
+z: the skin of the lids, socket, brow ridge, nose side and upper cheek as one sheet (a fine strip at the lid margin,
then the face beyond), the caruncle in the inner corner, the conjunctiva behind the lids, the tear meniscus on the lower
margin, upper and lower lashes in clumps (tapered 3-sided tubes that curl away from the eye; the lower ones finer, 6 to 8
mm in the middle and each bent and aimed its own way) and brow hairs bound to the brow skin. `pose({blink, gaze, yaw, lag, flex})` moves them all: the upper lid follows the eye's elevation and drops in
a blink, the lower lid rises a little, the lashes ride the margin and bend by `flex`, and the brow hairs stay on the
skin. `lid`, `lowerLid`, `lidHeight` and `lowerLidHeight` are what `eye()` takes for its lid shadow, so the eye's
shading follows the same lids; `turn` is the ball's rotation for the same pose (yaw, then the gaze, up positive), to pass
as `eye({follow: () => region.turn, lidFollow: () => IDENTITY})` so the ball looks where the lids were posed for. `eyeRegionSkinMaps()` bakes the sheet's colour, normal, roughness, thickness and pore maps
(lid and lower-lid lines, crow's feet, crease, blotches of blood and pigment 2 to 5 mm across, freckles and small
melanin specks, the wet margin and the lash line; roughness at the measured 0.25 round the eyes rising to 0.3 on the
brow and 0.325 on the cheek after Ghosh et al. 2008; pore density almost none on the lids and full toward the cheek and
brow, for `skin({micro, poreMap})`), in millimetres on the rest face, so the detail stays put on the skin while it moves. `eyeballGeometry()` is a sphere whose UVs suit
`scleraTexture` from `@margoengine/materials/iris`. Shapes follow measured adult eyes: a fissure 9 to 10 mm high and
28 to 30 mm wide, the outer corner 1 to 2 mm above the inner (Putterman 2012; Farkas 1994), a lid margin strip and crease
as captured by Bermano et al. 2015, the upper lid following the gaze (Becker and Fuchs 1988), and 90 to 160 upper lashes
in clumps, the lower ones fewer, 6 to 8 mm long in the middle and unevenly spaced (Thibaut et al. 2010; Na et al. 2006).

```ts
import {eyeRegion, eyeRegionSkinMaps, eyeballGeometry} from 'margoengine/humans/eye-region';
const region = eyeRegion({side: 'left', radius: 0.012});
region.pose({blink: 0.4, gaze: 0.1}); // positions change in place: call mesh.setGeometry on the meshes
const maps = eyeRegionSkinMaps({resolution: 256});
const ball = eyeballGeometry(0.012);
console.log(region.lidHeight > region.lowerLidHeight, maps.poreMap.source.width, ball.positions.length > 0); // true 256 true
console.log(region.turn[9] > 0); // true: the ball's gaze (the turn's third column) looks up with the lids
```

| Option | Meaning |
| --- | --- |
| `radius` | Radius of the eyeball, metres, above 0 (default 0.012); everything scales with it |
| `side` | `'left'` or `'right'`: the right eye is the left mirrored in x (default `'left'`) |
| `lashes` | Upper lashes, an integer 0 to 400 (default 142) |
| `lowerLashes` | Lower lashes, an integer 0 to 300 (default 78, the 75 to 80 measured) |
| `brows` | Brow hairs, an integer 0 to 4000 (default 960) |
| `seed` | Seed of the lashes, brows and skin detail, an integer (default 1) |

| `pose` field | Meaning |
| --- | --- |
| `blink` | How shut the lids are, 0 to 1 |
| `gaze` | The eye's elevation, radians, -0.8 to 0.8: the upper lid follows it |
| `yaw` | The eye's turn, radians, -0.8 to 0.8: the lid margins lean with it |
| `lag` | How far the upper lid trails a fast vertical saccade, -0.25 to 0.25 |

The skin sheet reaches about 26 mm either side of the eye at a close-up frame's top corners, so a wide window at a
fixed field of view sees past its edge. `eyeRegionFov(aspect)` gives the vertical field of view that keeps every corner
on skin: the `fov` asked for (default 25 degrees) where the window allows, narrower where it is wide.

```ts
import {eyeRegionFov} from 'margoengine/humans/eye-region';
console.log(eyeRegionFov(1)); // 25: a square window keeps the field asked for
console.log(eyeRegionFov(16 / 9).toFixed(1)); // 21.8: a 16:9 window narrows so no corner shows past the skin
```

The lower lid's skin falls away from its lash line (no ledge in front of the margin), the wet margin's tint stops at the
lash line, and each lash keeps most of its width along its shaft before tapering to the tip (Thibaut et al. 2010).
| `flex` | How far the lashes bend, -0.25 to 0.25, for a spring that follows the lid |

The skin sheet also carries `uvs1`, its rest positions, for `skin({micro, microSpace: 'uv1', poreMap: maps.poreMap})`:
the GPU pores then stay on the skin through a blink, and the lids stay nearly free of them. `examples/human-eye.html` puts it together: the region, `skin({micro})`, `irisTexture`, `scleraTexture` and `eye()`
with live saccades, blinks and pupil hippus.

## Anatomy by default

Every person obeys a human body with no configuration. `addPerson` fits the rig with the human table
(`fitHuman`), reads how its upper arms and thighs are rolled from its clips, and from then on each frame of each clip is
held inside the body's ranges, elbows and knees bend only the anatomical way, and the Animator's IK (`addIKChain`, foot
placement, the `footIK` option) solves on the same body. `person.body` is the fitted body; `person.check(tier)` lists
what the pose on screen breaks (`'normal'`, the clinical range, by default; `'structural'`, the stops no body passes,
which a held pose never reaches).

| `anatomy` option | Default | What it does |
| --- | --- | --- |
| `limits` | `true` | `false` keeps the body for `check`, `jointAngles` and IK but holds no clip |
| `tier` | `'structural'` | the range clips are held to: `'normal'` holds them to the clinical range |
| `calibrate` | `true` | reads the arm and leg rolls from the clips (`hingeRolls`), rolls over 30 degrees not trusted, and how far the collarbones drop where the clips hang the arms (`rhythmDrops`), so an A pose rest is not the collarbone zero |
| `onClamp` | none | called with the motions each held frame was brought back from |
| `coupling` | `{}` (every rule on) | the joints a body moves together (`addCoupling` from `@margoengine/rigging/coupling`): the collarbone and shoulder blade rise with the arm, twist bones share a limb's twist, the last finger joint curls with the middle one, trunk and neck bends are shared, the knee screws home; `{girdle: false}` and the like turn one rule off, `false` turns them all off |
| `map`, `roll` and the other `fitHuman` options | none | name joints a rig's naming misses, or turn a segment by hand |

A rig whose bones no naming knows gets no body (`person.body` is undefined); name its joints with `anatomy: {map}`.
The frames in `test/pose-frames.browser.mjs` draw a walk, an IK reach and a seated pose from the front, the
three-quarter and the side with the body and without it.

## A person built in code (`./body`)

`addBody(engine, {bones, meshes, clips})` makes a person from a skeleton and skinned meshes made in code or read from
another format, with no glTF file: each bone's name, parent and bind matrix, and each mesh's positions, normals,
indices, four joints and four weights a vertex. It writes them into an in-memory glTF (`bodyGLTF` returns that document),
loads it and hands it to `addPerson`, so the body gets every default above, its anatomy included. With no clips it gets
one, `rest`, holding the bind pose. `person.model` is the model it built, and disposing the person disposes it.

```ts
import {Engine} from 'margoengine';
import {addBody} from 'margoengine/humans/body';
// Joint positions in metres, y up, facing +z, parents before children, in the humanoid names.
const joints: [string, string | null, number[]][] = [
  ['hips', null, [0, 0.95, 0]], ['spine', 'hips', [0, 1.06, 0]], ['chest', 'spine', [0, 1.25, 0]],
  ['neck', 'chest', [0, 1.46, 0]], ['head', 'neck', [0, 1.56, 0]],
];
for (const [side, s] of [['left', 1], ['right', -1]] as const)
  joints.push(
    [`${side}Shoulder`, 'chest', [s * 0.04, 1.42, 0]], [`${side}UpperArm`, `${side}Shoulder`, [s * 0.19, 1.41, 0]],
    [`${side}LowerArm`, `${side}UpperArm`, [s * 0.4, 1.2, 0]], [`${side}Hand`, `${side}LowerArm`, [s * 0.58, 1.02, 0]],
    [`${side}UpperLeg`, 'hips', [s * 0.09, 0.9, 0]], [`${side}LowerLeg`, `${side}UpperLeg`, [s * 0.09, 0.48, 0.01]],
    [`${side}Foot`, `${side}LowerLeg`, [s * 0.09, 0.08, -0.01]], [`${side}Toes`, `${side}Foot`, [s * 0.09, 0.02, 0.14]],
  );
const bones = joints.map(([name, parent, p]) => ({
  name,
  parent: joints.findIndex((j) => j[0] === parent),
  bind: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, p[0], p[1], p[2], 1],
}));
// A small triangle on each joint, skinned to it.
const positions: number[] = [], normals: number[] = [], indices: number[] = [], skin: number[] = [], weights: number[] = [];
joints.forEach(([, , [x, y, z]], i) => {
  positions.push(x - 0.03, y, z, x + 0.03, y, z, x, y - 0.06, z);
  normals.push(0, 0, 1, 0, 0, 1, 0, 0, 1);
  indices.push(i * 3, i * 3 + 1, i * 3 + 2);
  for (let k = 0; k < 3; k++) skin.push(i, 0, 0, 0), weights.push(1, 0, 0, 0);
});
const engine = await Engine.create(document.querySelector('canvas')!);
const person = await addBody(engine, {bones, meshes: [{positions, normals, indices, joints: skin, weights}]});
console.log(person.body?.preset, person.clips); // 'humanoid' ['rest']: the human body, on by default
console.log(person.check().length); // 0: the bind pose is inside every range
person.dispose(); // and the model with it
```

## Playing and seeking

`person.play(clip, {fade, at})` cross-fades to a clip (the clip left keeps playing through the fade) and starts it at
`at` seconds. `person.time` is the time in the current clip; with `person.playing = false` the pose is a pure function
of it, so a film sets it every frame and any frame renders the same whether it was played to or sought:

```ts
import {Engine} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {addPerson} from 'margoengine/humans';
const engine = await Engine.create(document.querySelector('canvas')!);
engine.stop();
const person = await addPerson(engine, await loadGLTF(engine, '/examples/assets/khronos/RiggedFigure/RiggedFigure.glb'));
person.playing = false;
for (const frame of [0, 12, 24]) {
  person.time = frame / 24; // the shot's clock
  engine.render({delta: 1 / 24});
}
person.dispose(); // takes the looks, the Animator, the shadows and the sky light off again; the model stays
```

`person.hands.left` and `person.hands.right` take keyed poses on the same clock, for a hand closing on a rail:

```ts
import {Engine} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {addPerson} from 'margoengine/humans';
import {grip} from 'margoengine/rigging/hands';
const engine = await Engine.create(document.querySelector('canvas')!);
const person = await addPerson(engine, await loadGLTF(engine, '/examples/assets/khronos/RiggedFigure/RiggedFigure.glb'));
person.hands?.right.set(grip(0.035), {blend: 0.3}); // a 35 mm rail, closed over 0.3 s (a rig with finger bones)
```

`person.animation` and `person.animator` are the `@margoengine/animation` and `@margoengine/animator` objects, for
layers, IK and look-at. A model with no clips gets no Animator.

## Imported clothing and the Character Creator workflow

Use `@margoengine/humans/wardrobe` for mesh construction and offline checks on clothing made in Blender or
generated in Tripo. Existing procedural outfits use the [fit entry](#dressing-a-loaded-person-fit). A finished GLB
uses `addPerson` for playback in Margo.

1. **Export a matching body.** In Character Creator, export the character as FBX for Blender in its
   bind pose. Keep the same pose, skeleton and scale when bringing the garment back. Reallusion uses an
   A-pose for imported clothes and a separate AI-cloth A-pose for its generator. If using an existing
   CC garment as a template, keep its shoulder and elbow anatomy and adapt its shell in the same pose.
2. **Construct the wearable shell in Blender.** Separate generated garments. Inspect each expected neck,
   cuff, waist or hem opening. Remove the cap or joined faces, then retopologize around the opening and
   joints. On a damaged generated sleeve, cut back to a clean seam and rebuild to the wrist.
   Model a small inward fold at the edge, and maintain clear space for the layers beneath.
   Use the source garment as the reference for silhouette, seams and cloth textures.
3. **Bind and calibrate.** Import the Blender mesh as an accessory in CC and use Transfer Skin Weights.
   Use the arm layer to isolate sleeve weights from the trunk. Inspect weight errors in the Calibrate
   poses and refine the garment and weights. When binding in Blender, transfer from the same CC rig
   and check it through elbow flexion, forearm twist and shoulder elevation. Measure both along the
   forearm and across it. Check both wrists before trimming permanently covered skin.
4. **Check the actual moving layers.** Sample the body and the worn garments in the walking, lifting
   or talking takes. If an apron or coat panel needs drape, use a pinned single-surface Blender cloth
   proxy and transfer it to the render mesh. Test the resulting outer mesh against the posed inner
   layers. A vertex-only clearance sample can miss intersections between triangles. Use sufficiently
   dense geometry and review the fabric silhouette throughout motion.
5. **Export and inspect in Margo.** Export animation, skin and any baked shape keys into the GLB.
   When matching a GLB authored with linear blend skinning, use
   `addPerson(engine, model, { skinning: 'linear' })`. View the actual takes from the front, side and rear.
   Check the wrist position and hand opening, the elbow and underarm, and the lower garment during a
   full stride or bend.

For new Tripo assets, generate one garment at a time from consistent front, side and back views.
Show the sleeves clear of the torso and use the same pose and scale in every image. Inspect
the resulting openings before fitting. [Tripo image-to-3D guide](https://www.tripo3d.ai/help/features/how-to-get-better-image-to-3d-results).

If a Character Creator step fails, first check the current manual and search the
[Reallusion forums](https://discussions.reallusion.com/) for the CC version and the exact symptom.
Check the documented bind pose, garment type and transfer preset before changing the mesh or rig.

Reallusion sources. [Custom clothes and binding](https://manual.reallusion.com/Temp/CC5.2_Only/Content/ENU/5.0/08_Cloth/Creating_Custom_Clothes_OBJ.htm),
[opening AI clothing](https://manual.reallusion.com/Temp/CC5.2_Only/Content/ENU/5.2/08-AI-Mesh-Gen/Opening-AI-Generated-Clothing.htm),
[arm-layer transfer](https://manual.reallusion.com/Character-Creator-5/Content/ENU/5.0/08-Creating-Custom-Assets/Arms-Layer-for-Transferring-Skin-Weight.htm),
and [modeling](https://wiki.reallusion.com/Content_Dev:CC_Clothing_Modeling_Guidelines).
Production references include Waggoner and de Goes, 2022,
[*Revamping the Cloth Tailoring Pipeline at Pixar*](https://research.pixar.com/docs/2022.SiggraphTalks.WG.pdf),
and Abdrashitov et al., 2024,
[*Robust Skin Weights Transfer via Weight Inpainting*](https://www.dgp.toronto.edu/~rinat/projects/RobustSkinWeightsTransfer/).
Tripo's developers show the weight and collision tradeoffs in their
[dress-up asset case study](https://developers.tripo3d.com/en/cookbook/ai-tailor-dressup-game).

```ts
import { buildSleeve, inspectGarment, measureCuff } from '@margoengine/humans/wardrobe';

const sleeve = buildSleeve([
  { centre: [0, 0, 0], radii: [.065, .060], forearm: 0 },
  { centre: [0, 0, .22], radii: [.060, .054], forearm: .5 },
  { centre: [0, 0, .45], radii: [.043, .037], forearm: 1 },
], { thickness: .003, turnback: .012, upperJoint: 18, forearmJoint: 19 });

const { openings } = inspectGarment(sleeve);
const cuff = measureCuff(sleeve.positions, openings[1], [0, 0, .22], [0, 0, .45]);
console.log(cuff.axialOffset, cuff.radialOffset);
```

| Function | Use |
| --- | --- |
| `inspectGarment(shell)` | Reports open rings, irregular boundaries, zero-area triangles, and nonmanifold or inconsistent edges in indexed triangles. Exact duplicate positions, such as UV splits, are joined for inspection. |
| `measureCuff(positions, opening, elbow, wrist)` | Reports wrist alignment, depth and minimum ring radius in the input units. Use the exposed rim or account for the width of a turned lip when inspecting its inner boundary. |
| `buildSleeve(stations, options)` | Builds a cuff and skin-weighted sleeve from bind-pose centres and radii. The first rim is ready to sew to the garment. Specify the upper and forearm joint indices in the receiving skin's joint palette. |
| `clearGarmentLayer(positions, collider, options)` | Projects selected vertices about an axis to clear the farthest hit of the posed inner surface. A `MeshBVH` from `@margoengine/bvh/tree` supplies the collider. Use `limited` to check the allowed push and review the corrected silhouette. |

The layer projection is suitable for tubular panels such as closed coats or skirt sections. It works on a
single combined pose and leaves motion caching and solving to the authoring application. All coordinates
and ease must use the same units, typically metres. The output positions are in the posed coordinate
space. To bake as glTF morph targets, map their displacements back through the vertex skinning transform
before writing the bind-space shape deltas.

## Garments as cloth (`./cloth`)

`clothPerson` wears a person's coat as simulated cloth: the coat's own Character Creator mesh is its rest shape, it is
held where it is worn (shoulders, collar, chest, sleeves and waist ride their skin exactly), its
skirt hangs free from the pelvis with a reach that grows toward the hem, it lies on the trousers under it (they ride
their skin as a moving surface the coat meets, 1.4 cm out, and keep their own skinned drawing), its folds and panels
keep 4 mm apart (self contact with wool's friction, 0.5), and it starts hanging at rest, damped still over a second before the first frame, so nothing drops when
the shot begins. Where they ride their skin, the cloth and the trousers under it are skinned as `addPerson` draws them,
each point turning about its centre of rotation (`@margoengine/animation/cor`), so the coat lies on the trousers that
are drawn; the settle starts from the garments as modelled and walks them into the first pose, so a coat settled into a
stride goes round the forward thigh instead of starting inside it (KB-CLOTH-TROUSERSHOW1). The full mesh rides a coarse cloth sampled 3.5 cm apart along it (its geodesic Voronoi regions, so a
lapel never merges with the chest under it), at the closest point of a cloth triangle and its offset along the
interpolated normal, so the garment keeps every vertex and texture it was made with. The skirt's skin target is the
pelvis, not Character Creator's even skirt weights, so at bent hips the back of a coat hangs behind instead of
swinging round with the thighs as a ring (KB-SKIN-SKIRT1). Character Creator deletes the body hidden under clothes on
export, so by default a body under the clothes (capsules on the skeleton, sized from the ANSUR II survey's mean
girths, met as each particle's backstop) lets the sleeves fall the air they were modelled with and hang onto the arms instead of standing round them as
balloons (KB-CLOTH-PUFF1). A coat or skirt that comes with its hem shut by a disc of faces across the legs (the old
man's Character Creator coat does) has that cap taken out: the faces a leg's bone passes through, and the faces joined to
them that face along the bone, are neither simulated nor drawn (`worn.indices` holds the triangles drawn), and a piece
of the skirt left held by nothing rides the cloth instead of falling (KB-CLOTH-CAP1). A piece with no cloth of its own,
such as a facing between two front panels, rides one stretch of the cloth, walked out along its mesh from the cloth it
joins, never the two panels it lies between (KB-CLOTH-FACING1).

```ts
import {Engine} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {addPerson} from 'margoengine/humans';
import {clothPerson} from 'margoengine/humans/cloth';
import {Physics} from 'margoengine/physics';

await Physics.load();
const engine = await Engine.create(document.querySelector('canvas')!);
const person = await addPerson(engine, await loadGLTF(engine, '/civ_old_man.glb'));
const clothed = await clothPerson(engine, person.model); // every coat, jacket, cloak, skirt, dress or apron by material
person.play('walk');
console.log(clothed.cloth.garments.map((g) => `${g.name}: ${g.particles} particles`));
```

`GarmentCloth` is the same without an engine: give it the garments (rest positions, triangles, four joints and weights
a vertex), the bones with their bind matrices, and each frame's skin matrices.

```js
import { Physics } from '@margoengine/physics';
import { SoftBodies } from '@margoengine/physics/soft';
import { GarmentCloth } from '@margoengine/humans/cloth';

await Physics.load();
const physics = new Physics(null);
const soft = await SoftBodies.attach(physics);
const at = (y) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, y, 0, 1];
const bones = [{ name: 'hips', parent: -1, bind: at(0.95) }, { name: 'head', parent: 0, bind: at(1.6) }];
// A cape 0.5 by 0.8 m from the shoulders down the back, every vertex skinned to the hips.
const positions = [], indices = [];
for (let j = 0; j <= 8; j++) for (let i = 0; i <= 5; i++) positions.push(-0.25 + i * 0.1, 1.4 - j * 0.1, -0.15);
for (let j = 0; j < 8; j++) for (let i = 0; i < 5; i++) indices.push(j * 6 + i, j * 6 + i + 6, j * 6 + i + 1, j * 6 + i + 1, j * 6 + i + 6, j * 6 + i + 7);
const n = positions.length / 3;
const cape = { name: 'cape', fit: 'skirt', positions, indices, joints: new Array(4 * n).fill(0), weights: Array.from({ length: 4 * n }, (_, k) => (k % 4 ? 0 : 1)) };
const cloth = GarmentCloth.create(physics, soft, [cape], bones, { spacing: 0.1 });
const still = new Float64Array([...at(0), ...at(0)]); // skin matrices: the rest pose
cloth.settle(still, 1);
console.log(cloth.garments[0].particles, cloth.garments[0].positions.length / 3); // a coarse cloth under 54 vertices
```

| Option | Default | What it does |
| --- | --- | --- |
| `garments` (`clothPerson`) | every material naming a coat (not a waistcoat), jacket, cloak, skirt, dress, apron, cape or frieze, and trousers, pants or breeches | which garments take part, each with `fit`, `layer`, `fabric`, `arealDensity`, `maxDistance` |
| `fit` | `skirt` for the coat names, `skin` for trousers, else `close` | `skirt` hangs free below the hip joints; `close` is cloth within 1 cm of its skin; `skin` rides its skin exactly, is met by the layers over it and is drawn by its skin |
| `layer` | `close` 0, `skirt` 1 | layer 0 is next to the body; the leg capsules meet layer 1 and up |
| `fabric`, `arealDensity` | wool gabardine (Luible 2008), its 0.175 kg/m^2 | the measured fabric of `@margoengine/physics/soft`; an overcoat frieze is about 0.5 |
| `spacing` | 0.035 m | distance between cloth particles along the garment |
| `thickness` | 0.004 m | how far apart layers and folds stay |
| `friction` | 0.5 | cloth on cloth and cloth on the capsules |
| `legs` | true unless a `skin` layer is worn | kinematic capsules on the thighs and shins, for a coat with nothing under it to lie on |
| `body` | `{ sex: 'male', padding: 0.01 }` | a body under the clothes for layer 1 and up: capsules on the trunk, collar bones, upper arms and forearms, sized from the ANSUR II mean girths scaled by the skeleton's ankle-to-neck height, plus `padding` for the shirt and waistcoat an export leaves out; each kept inside the garments at rest. Worn cloth round the arms and collar bones within 8 cm of it may fall the air of its ring of the body (plus 1 cm) and no further behind its skin than the body (its backstop), so sleeves hang onto the arms; the trunk's cloth keeps riding its skin; `false` turns it off |
| `under` | the layer-0 garments (`clothPerson`: every other skinned mesh) | points that size the capsules: each the distance nine tenths of them lie within from its bone |
| `settle` (`clothPerson`) | 1 s | the least the cloth settles before the first frame: it goes on until no particle moves faster than 2 mm/s, for at most 2 s more, and `cloth.settleSpeed` reports the speed it ended at; `clothed.settle()` again at a cut |
| `physics` (`clothPerson`) | a world of its own, stepped by the person's frames | the physics world the cloth steps in |

Shirts and waistcoats keep their skin by default and are not met; trousers are met as a `skin` layer. Name a garment
in `garments` with `fit: 'close'` to make it cloth too. A world of its own steps after the person's
animation each frame; a world you pass steps in its own plugin, a frame behind the pose. Limits and costs are in
docs/limits.md ("Garments as cloth").
