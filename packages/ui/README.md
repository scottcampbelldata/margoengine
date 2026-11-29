# @margoengine/ui

Import `margoengine/ui` from the `margoengine` package, or `@margoengine/ui` from this package alone; the two are the same module. Neither is on npm yet: the [Install](../../README.md#install) section lists the two routes that work today (run in a clone, or install local tarballs).

Game UI that is drawn inside the engine, so it works in fullscreen and in exported games, with no DOM on top of the
canvas:

- **Widgets:** panels, labels, buttons, toggles, sliders, progress and health bars, lists, inventory grids, menus,
  dialogs, toasts and tooltips.
- **Layout:** anchors, flex-style rows and columns, grids, scrolling, safe areas.
- **Scaling:** a reference resolution, the device pixel ratio and the user's text size, with text that stays sharp
  because it is drawn by `@margoengine/text` as signed distance fields.
- **Themes:** a good-looking dark theme by default, a light theme, a high contrast theme, and `createTheme` for your own.
  All status colours come from the colour-blind-safe Okabe-Ito palette and meaning never rests on colour alone.

The package is optional and tree-shakable and adds nothing to core. `Ui` holds the widgets and produces a list of
rectangles and text in pixels; it touches neither the GPU nor the DOM, so it runs in Node and in tests.
`UiRenderer` is the engine plugin that draws that list, on WebGPU and on core's WebGL2 preview backend alike.

```ts
import { Engine } from '@margoengine/core';
import { Ui, UiRenderer, Menu } from '@margoengine/ui';

const engine = await Engine.create(document.querySelector('canvas')!);
const ui = new Ui(); // dark theme, 1 UI unit = 1 CSS pixel, system font
UiRenderer.attach(engine, ui); // steps the UI every frame and draws it over the finished frame

ui.add(
  new Menu({
    title: 'Paused',
    items: [
      { label: 'Resume', onSelect: () => ui.toast('Back in the game') },
      { label: 'Quit', onSelect: async () => (await ui.confirm('Quit to the title screen?')) && location.reload() },
    ],
  }),
);
```

### The UI as its own layer

A tool that renders the frame larger and then takes it down to its output size (supersampling, an upscaler) should lay
the UI over the finished picture at the output size, so text and panels never go through its filter. `layer: true`
draws nothing over the frame, and `renderLayer(width, height)` gives the UI as premultiplied, sRGB-coded RGBA bytes
(row 0 at the top), laid out as the last frame was; over a frame `f` the picture is `rgb + (1 - a) * f`. The shot
tool's `page.overlay` uses it (docs/shots.md).

```ts
import { Engine } from '@margoengine/core';
import { Label, Ui, UiRenderer } from '@margoengine/ui';

const engine = await Engine.create(document.querySelector('canvas')!);
const ui = new Ui();
ui.add(new Label({ text: 'Caption', anchor: 'bottom-left', margin: 24 }));
const renderer = UiRenderer.attach(engine, ui, { layer: true });
engine.render(1 / 60);
const { width, height, rgba } = await renderer.renderLayer(1920, 1080);
console.log(width, height, rgba.length); // 1920 1080 8294400
```

## Building a screen

Every widget is a class you construct with an options object. Put them in a `Panel` (a column by default) and add the
panel to `ui`. Layout options are on every widget.

```ts
import { Ui, Panel, Label, Button, Toggle, Slider } from '@margoengine/ui';

const ui = new Ui();
const settings = new Panel({
  background: 'surface',
  border: true,
  shadow: true,
  padding: 24,
  gap: 12,
  width: 360,
  anchor: 'center',
  children: [
    new Label({ text: 'Settings', size: 'title' }),
    new Slider({ text: 'Volume', value: 0.8, onChange: (e) => console.log('volume', e.value) }),
    new Toggle({ text: 'Subtitles', checked: true, onChange: (e) => console.log('subtitles', e.value) }),
    new Button({ text: 'Done', variant: 'primary', onClick: () => settings.removeFromParent() }),
  ],
});
ui.add(settings);
```

`on(type, handler)` works on every widget and returns a function that unsubscribes; it is also disposable, so
`using off = button.on('click', fn)` ends the subscription at the end of the block. Option callbacks (`onClick`,
`onChange`, `onSelect`) are shortcuts for `on('click' | 'change' | 'select', ...)`.

## Layout

Sizes are UI units. By default one unit is one CSS pixel; see Scaling.

`arrange` shares measurements of the same node and available width within one call. A custom
`LayoutNode.measure` returns a stable content size for that width during the call. The next call
measures again, so direct edits to styles, children or content take effect without an invalidation API.
The cache belongs to that call, including when a measurer starts a separate layout.

```ts
import { arrange, type LayoutNode } from '@margoengine/ui';

const label: LayoutNode = {
  style: {}, children: [], rect: { x: 0, y: 0, width: 0, height: 0 },
  measure: (width) => ({ width: Math.min(80, width), height: 20 }),
};
const row: LayoutNode = {
  style: { direction: 'row', align: 'center' }, children: [label],
  rect: { x: 0, y: 0, width: 0, height: 0 },
};
arrange(row, { x: 0, y: 0, width: 200, height: 100 });
console.log(label.rect); // { x: 0, y: 40, width: 80, height: 20 }
```


| Option | Default | Meaning |
| --- | --- | --- |
| `direction` | `'column'` | `'row'`, `'column'`, `'stack'` (children anchored over each other) or `'grid'` |
| `gap` | `0` | space between children; a number or `[column gap, row gap]` |
| `align` | stretch (column), center (row) | cross-axis placement: `'start'`, `'center'`, `'end'`, `'stretch'` |
| `justify` | `'start'` | main-axis placement: `'start'`, `'center'`, `'end'`, `'space-between'`, `'space-around'`, `'space-evenly'` |
| `padding`, `margin` | `0` | a number, `[vertical, horizontal]` or `[top, right, bottom, left]` |
| `width`, `height` | `'auto'` | a number, `'auto'` (fit content), `'fill'` or a percentage such as `'50%'` |
| `minWidth`, `maxWidth`, `minHeight`, `maxHeight` | none | bounds in UI units |
| `grow`, `shrink` | `0`, `1` | shares of the free or missing main-axis space |
| `alignSelf` | the parent's `align` | cross-axis placement of this child |
| `anchor` | `'stretch'` in a stack | `'top-left'`, `'top'`, `'top-right'`, `'left'`, `'center'`, `'right'`, `'bottom-left'`, `'bottom'`, `'bottom-right'` or `'stretch'`; `margin` is the distance from the edges |
| `position` | `'flow'` | `'absolute'` takes the child out of a row or column and anchors it |
| `offset` | `[0, 0]` | shift after layout, for animation |
| `bleed` | `false` | in a stack, ignore the parent's padding and the safe area |
| `columns`, `cellWidth`, `cellHeight` | `1`, widest, tallest | for `direction: 'grid'` |
| `overflow` | `'visible'` | `'hidden'` clips; `'scroll'` clips and scrolls on the main axis (a wrapping row scrolls its lines vertically) |
| `wrap` | `false` | in a `'row'`, children that do not fit move onto new lines below |

The screen layer is a stack, so a widget with an `anchor` sits at that corner or edge of the screen, inside the safe area:

```ts
import { Ui, Panel, Label } from '@margoengine/ui';

const ui = new Ui();
ui.add(
  new Panel({ background: 'scrim', direction: 'row', gap: 12, padding: [8, 16], anchor: 'top-left', margin: 16,
    children: [new Label({ text: 'Gold' }), new Label({ text: '1,250', color: 'warning' })] }),
  new Label({ text: 'Press E to open', anchor: 'bottom', margin: 48, outline: true }),
);
ui.update(1 / 60); // lays out the tree
const [hud] = ui.root.children;
console.log(hud.rect); // { x, y, width, height } in UI units
```

Safe areas keep the HUD out of notches, rounded corners and the TV overscan. `new Ui({ safeArea: 'auto' })` (the default)
reads the device's `env(safe-area-inset-*)`; `ui.setSafeArea([top, right, bottom, left])` sets it in CSS pixels. A widget
with `bleed: true` (a full-screen backdrop, say) ignores it.

### Wrapping rows

A row with `wrap: true` moves the children that do not fit onto new lines, so tag lists and toolbars reflow when the
panel narrows or the text grows. Each line shares its own free space (`grow`, `shrink`, `justify`) and is as tall as
its tallest child, which `align` places children within; the second number of `gap` separates the lines. A child
wider than the row gets a line to itself and shrinks to fit.

```ts
import { Ui, Panel, Label } from '@margoengine/ui';

const ui = new Ui();
const tags = ['fire', 'ice', 'poison', 'holy', 'shadow', 'storm'].map((text) => new Label({ text }));
const bar = new Panel({ direction: 'row', wrap: true, gap: [8, 4], width: 200, anchor: 'top-left', children: tags });
ui.add(bar);
ui.update(1 / 60);
console.log(new Set(tags.map((tag) => tag.rect.y)).size); // the number of lines
bar.setStyle({ width: 600 });
ui.update(1 / 60); // wide enough now: one line
```

## Widgets

| Widget | Use | Key options |
| --- | --- | --- |
| `Panel` | container with an optional background, outline and shadow | `background`, `border`, `shadow`, `radius` |
| `Label` | text that wraps and scales | `text`, `size`, `color`, `align`, `wrap`, `outline` |
| `Button` | push button, 44 units tall at least | `text`, `icon`, `variant`, `onClick` |
| `Toggle` | switch or checkbox | `text`, `checked`, `variant`, `onChange` |
| `Slider` | horizontal slider | `min`, `max`, `step`, `value`, `text`, `format`, `onChange` |
| `ProgressBar` | meter with its value written in it | `value`, `max`, `text`, `variant`, `display` |
| `HealthBar` | progress bar for hit points, with a damage trail | `value`, `max` |
| `List` | scrolling list of selectable rows | `items`, `selected`, `onSelect` |
| `VirtualList` | list that builds only the rows in view, for thousands of entries | `count`, `row`, `rowHeight`, `onSelect` |
| `Inventory` | grid of item slots; drag, or pick up and put down | `columns`, `slots`, `items`, `onMove`, `onUse` |
| `Menu` | titled column of buttons | `title`, `items` |

`ui.dialog()`, `ui.confirm()` and `ui.alert()` show modal dialogs that return promises, and `ui.toast()` shows a
message that fades. `AbortSignal` closes a dialog from code.

```ts
import { Ui, HealthBar, Inventory, Button } from '@margoengine/ui';

const ui = new Ui();
const health = new HealthBar({ max: 100, width: 260, anchor: 'top-left', margin: 16 });
const bag = new Inventory({
  columns: 4,
  slots: 12,
  anchor: 'bottom-right',
  margin: 16,
  items: [{ id: 'potion', name: 'Potion', icon: '🧪', count: 3, description: 'Restores 25 health' }],
});
bag.on('use', (e) => {
  health.value += 25;
  ui.toast(`Used ${(e.item as { name: string }).name}`, { kind: 'success' });
});
ui.add(health, bag);

health.value = 40; // eases down; the old value lingers as a pale chip
const respawn = new Button({ text: 'Respawn options' });
respawn.on('press', async () => {
  const controller = new AbortController();
  const answer = await ui.dialog({
    title: 'Respawn?',
    message: 'You fell off the map.',
    buttons: [{ label: 'Respawn', value: 'respawn' }, { label: 'Quit', value: 'quit' }],
    signal: controller.signal, // controller.abort() closes it and rejects
  });
  console.log(answer);
});
ui.add(respawn);
```

Status never relies on colour alone: bars write their value inside, toasts carry a symbol and a word for screen readers,
and a switch moves its knob.

### Virtual lists

```ts
import { Ui, VirtualList } from '@margoengine/ui';

const ui = new Ui();
const entries = Array.from({ length: 50_000 }, (_, i) => ({ time: i * 0.25, text: `Event ${i}` }));
const log = new VirtualList({
  count: entries.length,
  row: (i) => ({ label: entries[i].text, detail: `${entries[i].time.toFixed(2)} s` }),
  height: 240,
  width: 360,
  anchor: 'top-left',
  margin: 16,
  onSelect: (e) => console.log('picked', e.index),
});
ui.add(log);
ui.update(0);
console.log(log.range); // [0, 10]: the 6 rows in view and 4 more, the only widgets built
log.scrollToIndex(40_000); // jump; the rows around it are built on the next update
```

A `VirtualList` asks `row(index)` only for the rows in view plus `overscan` (default 4) on each side, and stands two
spacers in for the rest, so scrolling, the scroll bar range and the wheel behave as in a full list while a
hundred-thousand-row log costs what a screenful does. Every row has the same `rowHeight` (default 44). Arrow keys and
the d-pad move through all rows, scrolling and building as they go. Set `count` when rows are added or removed, and
call `refresh()` when their data changes. A focused row that scrolls out of the built range gives up the focus.
The screen reader mirror reads it as a listbox of the built rows, each telling its place in the whole list.

## Forms, text fields, images, keyboard, languages and a layout editor

Six more entries are separate imports, so a screen that does not use them does not load them.

- `@margoengine/ui/input` has `TextInput` (single line, or a password that draws one bullet per grapheme) and `TextArea` (several lines). Options: `value`, `placeholder`, `type` (`'text'` or `'password'`), `readOnly`, `maxLength`, `autocomplete` (default `'off'`), `spellcheck`, `required`, `invalid`, `onChange` and `onSubmit`. The canvas paints the text and caret, while a real DOM control that `attachTextInputs(ui, target)` mounts gives you the browser's selection, undo, mobile keyboards and IME. Call `attachTextInputs` after the `UiRenderer`; it returns a function that detaches it.
- `@margoengine/ui/forms` has `Select`, `Checkbox` (a `Toggle` drawn as a checkbox), `RadioGroup`, `Tabs` and `ColorPicker`. `Select`, `RadioGroup` and `Tabs` take `options`, a list of `{label, value, disabled}` with unique string values, plus `value` and `onChange`; `Tabs` options also carry the `panel` widget that shows while its tab is chosen. `ColorPicker` has HSV, RGB and alpha sliders and a hex field, takes `value` as `#rrggbb` or `#rrggbbaa` (default `#ffffff`) and calls `onChange`. `attachFormsMirror(ui, target)` adds the radio, tab and select ARIA states to the accessibility mirror; attach it after the `UiRenderer`.
- `@margoengine/ui/image` has `ImageTexture` (decode a URL with cancellation, or copy a decoded image, video frame or canvas) and the `Image` widget. `Image` options: `texture`, `source` (a pixel rectangle), `fit` (`contain` by default, `cover` crops, `fill` stretches), `slice` and `borderScale` for nine-slice borders, and `tint`.
- `@margoengine/ui/keyboard` has `VirtualKeyboard`, a panel for headsets and touch screens that types into the focused `TextInput` of the same `Ui`. Options: `target`, `rows` (a QWERTY layout with numbers, punctuation and editing keys by default) and `keyWidth`, the minimum width of a normal key (44 UI pixels by default).
- `@margoengine/ui/i18n` has `Localization`: message tables per locale with `{name}` substitutions and plural forms, a fallback chain, text direction taken from the locale's script (or set with `directions`), and `missing: 'error'` to throw on a missing key instead of showing the key. `bind` ties a translation to a widget, so a locale change reflows the layout on the next frame.
- `@margoengine/ui/editor` has `LayoutDocument` (a markup layout with undo and redo, validated before each edit commits, saved as a project string) and `LayoutEditor`, a browser editor over it (options `ui`, `canvas`, `actions` and `signal`). Action handlers named in the markup come only from the options you pass, never from the saved project.

### Text fields (`@margoengine/ui/input`)

`TextInput` and `TextArea` are painted by the canvas, but the editing is the browser's: `attachTextInputs(ui, canvas)`
keeps one invisible `<input>` or `<textarea>` over each field, so selection with the keyboard, the clipboard (cut, copy
and paste, with the system shortcuts and context menu), undo, spellcheck, autofill, mobile keyboards and IME
composition all behave as in any web form. The canvas reads the value and selection back after every native `input`,
`select` and `keyup`, and while an IME composes (`field.composing` is `true`), it draws the composition and never resets
the native value or selection, which would end it.

```ts
import { Button, Panel, Ui, UiRenderer } from '@margoengine/ui';
import { Engine } from '@margoengine/core';
import { TextArea, TextInput, attachTextInputs } from '@margoengine/ui/input';

const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const ui = new Ui();
const name = new TextInput({ label: 'Name', placeholder: 'Your name', maxLength: 24, required: true });
const password = new TextInput({ label: 'Password', type: 'password', autocomplete: 'current-password' });
const notes = new TextArea({ label: 'Notes', value: 'First line\r\nSecond line' });
ui.add(new Panel({ anchor: 'center', gap: 12, children: [name, password, notes, new Button({ text: 'Sign in' })] }));
UiRenderer.attach(engine, ui); // first the renderer, then the native fields
const detach = attachTextInputs(ui, canvas);

name.on('change', () => console.log('typed', name.value));
name.on('submit', () => ui.focus(password)); // Enter in a single-line field, never while composing
name.value = 'Ada'; // set from code: no change event
name.setSelectionRange(3);
name.insertText(' Lovelace'); // as a virtual keyboard types: replaces the selection, keeps maxLength, emits change
console.log(name.value, name.selectionStart, notes.value.split('\n').length); // 'Ada Lovelace' 12 2
engine.start();
// Later: detach() (or `using`) removes the native fields and their listeners.
detach();
```

| Option | Default |
| --- | --- |
| `value` | `''`; a `TextInput` drops line breaks, a `TextArea` turns `\r\n` and `\r` into `\n` |
| `placeholder` | `''`, shown while the field is empty; also the accessible name when there is no `label` |
| `type` | `'text'`; `'password'` draws one bullet per grapheme over a native password input (`TextInput` only) |
| `readOnly` | `false`; read-only text can still be selected and copied |
| `maxLength` | `-1` (no limit), in UTF-16 units as in HTML; `insertText` stops at a whole grapheme within it |
| `autocomplete` | `'off'`, passed to the native control (`'username'`, `'current-password'`, ...) |
| `spellcheck` | `true`, `false` for passwords |
| `required`, `invalid` | `false`, mirrored as `aria-required` and `aria-invalid` |
| `onChange`, `onSubmit` | `change` after every user edit, IME updates included; `submit` on Enter in a `TextInput` |

Selection follows HTML: `selectionStart`, `selectionEnd` and `selectionDirection` in UTF-16 units, and
`setSelectionRange(start, end, direction)` and `select()` as on an `<input>` (bounds given backwards collapse at the end).
On the canvas a press places the caret, a drag selects, a double press selects a word (by `Intl.Segmenter`) and a triple
press selects everything. A gamepad's accept button, or `activate()`, moves the native focus into the field to start
editing; Escape hands focus back to the canvas. `insertText(text)` is for virtual keyboards and app code: it goes through
the same edit path as native typing but not through the browser's undo history.

Accessibility: each native control carries the field's `label` (or its placeholder) as `aria-label`, its `description`,
`aria-required` and `aria-invalid`, and stays in the accessibility tree where the canvas cannot be. The controls have
`tabindex="-1"`: Tab and Shift+Tab move through the `Ui`'s own focus order, and at either end leave the `Ui` for the
next focusable element of the page. A hidden or disabled field (or one under a disabled panel, or behind a modal) has its
native control hidden or disabled too.

Lifetime: `attachTextInputs` returns a `Detach`; call it, `using` it, or abort `options.signal` to remove every native
control and listener. `options.container` sets where the controls are placed (default the canvas's parent). A field taken
out of the `Ui` loses its control at the next change of the `Ui`. Attach once per `Ui`, after its `UiRenderer`.

### Images and nine-slice borders (`@margoengine/ui/image`)

An `ImageTexture` is a snapshot: it copies straight-alpha sRGB RGBA bytes when it is made and never changes after, so
the source can be closed, reused or redrawn at once. Make one from bytes, from anything `drawImage` takes
(`ImageTexture.from(image | video | canvas | bitmap)`, at its natural size; a video gives its current frame), or from a
URL (`await ImageTexture.load(url, { signal })`, which fetches, decodes and closes its own bitmap; an aborted signal
rejects with the signal's reason, and a failed fetch or decode rejects with a `MargoError`).

```ts
import { Panel, Ui } from '@margoengine/ui';
import { Image, ImageTexture } from '@margoengine/ui/image';

// A 4 by 2 atlas: a red cell on the left, a blue cell on the right.
const pixels = new Uint8Array(4 * 2 * 4);
for (let i = 0; i < 8; i++) pixels.set(i % 4 < 2 ? [220, 40, 40, 255] : [40, 80, 220, 255], i * 4);
const atlas = new ImageTexture(4, 2, pixels);
pixels.fill(0); // the texture kept its own copy

const red = new Image({ texture: atlas, source: { x: 0, y: 0, width: 2, height: 2 }, width: 48, height: 48 });
const blue = new Image({ texture: atlas, source: { x: 2, y: 0, width: 2, height: 2 }, fit: 'cover', tint: [1, 1, 1, 0.5] });
const frame = new Image({ texture: atlas, slice: 1, borderScale: 8, width: 200, height: 80 }); // corners stay 8 units
const ui = new Ui({ width: 320, height: 200 });
ui.add(new Panel({ anchor: 'center', gap: 8, children: [red, blue, frame] }));
console.log(atlas.width, atlas.height, red.measure(), blue.measure()); // 4 2 { width: 2, height: 2 } { width: 2, height: 2 }

const drawn = new OffscreenCanvas(3, 5);
drawn.getContext('2d')!.fillRect(0, 0, 3, 5);
const url = URL.createObjectURL(await drawn.convertToBlob()); // or any same-origin or CORS image URL
const icon = await ImageTexture.load(url, { signal: AbortSignal.timeout(5000) });
URL.revokeObjectURL(url);
red.texture = icon; // swap at any time; the old texture is left for the garbage collector
red.source = undefined; // the whole new texture
console.log(icon.width, icon.height); // 3 5
```

| `new Image({...})` option | Default |
| --- | --- |
| `texture` | required, an `ImageTexture` |
| `source` | the whole texture; an integer pixel rectangle inside it, for one cell of an atlas |
| `fit` | `'contain'` (letterboxed); `'cover'` fills the box and crops the source's middle; `'fill'` stretches |
| `slice` | none; top, right, bottom and left border pixels of the source (`Edges`, as `padding`), for nine-slice frames |
| `borderScale` | `1` UI unit per border pixel; borders shrink when the box is too small for them |
| `tint` | `[1, 1, 1, 1]`, straight-alpha sRGB 0 to 1, multiplied into every pixel |

Without `width` and `height` an `Image` measures as its source rectangle in UI units. With `slice`, `fit` does not apply:
the corners keep their size, the edges stretch one way and the middle both ways. Every option is also a property; a bad
value, set from the constructor or later, throws (`TypeError` for a missing texture or unknown fit, `RangeError` for a
source outside the texture, borders wider than it, or a negative `borderScale`) and leaves the widget as it was.

Ownership and GPU residency: an `ImageTexture` holds CPU bytes only, and many `Image`s may share one. The `UiRenderer`
places what is drawn in its colour atlas (the one emoji use, `colorAtlasSize` 512 by default) as 60 by 60 pixel tiles,
each with a clamped one-pixel border so filtering never reads a neighbouring cell, and frees the tiles of an image no
longer drawn at the next upload. There is nothing to dispose on an image: drop the widget and the texture, and
`renderer.dispose()` frees the atlases. A large image takes many tiles; keep big pictures in an atlas cell no larger
than they are shown.

### Select, radio buttons, tabs and a colour picker (`@margoengine/ui/forms`)

`Select`, `RadioGroup` and `Tabs` take `options`, a list of `{ label, value, disabled }` whose values are unique strings
(a `TypeError` otherwise), plus `value` (default: the first enabled option) and `onChange`, which receives
`{ value, index }`. Setting `value` from code checks it names an option (a `RangeError` otherwise) and emits nothing;
choices made by the user emit `change`. Disabled options cannot be chosen and arrows skip them.

```ts
import { Label, Panel, Ui } from '@margoengine/ui';
import { Checkbox, ColorPicker, RadioGroup, Select, Tabs } from '@margoengine/ui/forms';

const quality = new Select({
  label: 'Quality',
  options: [
    { label: 'Low', value: 'low' },
    { label: 'High', value: 'high' },
    { label: 'Ultra', value: 'ultra', disabled: true },
  ],
  value: 'high',
  onChange: (e) => console.log('quality', e.value, e.index),
});
quality.select('ultra', true); // ignored: disabled
quality.command('down'); // as the down arrow or d-pad: the next enabled option, wrapping
console.log(quality.value, quality.expanded); // 'low' false (logged 'quality low 0' first)

const hand = new RadioGroup({ label: 'Hand', orientation: 'horizontal', options: [{ label: 'Left', value: 'l' }, { label: 'Right', value: 'r' }] });
const tabs = new Tabs({
  label: 'Settings',
  options: [
    { label: 'Video', value: 'video', panel: new Panel({ children: [quality] }) },
    { label: 'Controls', value: 'controls', panel: new Panel({ children: [hand, new Checkbox({ text: 'Invert Y' })] }) },
  ],
});
tabs.value = 'controls';
console.log(hand.value, tabs.panels.map((p) => p.visible)); // 'l' [false, true]

const tint = new ColorPicker({ value: '#FF8000' });
console.log(tint.value, tint.hue.toFixed(3), tint.saturation); // '#ff8000ff' '0.084' 1
tint.value = '#000000';
console.log(tint.value, tint.hue.toFixed(3), tint.saturation); // '#000000ff' '0.084' 1: black keeps its hue and saturation
tint.setHSV(0, 0, 1); // from your own control; emits change
console.log(tint.value, tint.hexInput.value); // '#ffffffff' '#ffffffff'

const ui = new Ui({ width: 640, height: 480 });
ui.add(new Panel({ anchor: 'center', gap: 12, children: [new Label({ text: 'Options' }), tabs, tint] }));
tabs.dispose(); // disposes every tab's content, the Select (and an open popup) with it
```

- `Select` is a button showing the chosen label; activating it (press, Enter, gamepad accept) opens a modal dialog with a
  `List` of the options, focus on the current one. Picking an option, Escape or a press outside closes it. `expanded`
  and `popupId` say whether it is open; the `Select` owns the popup and `dispose()` closes it, so a `Select` removed
  while open leaves no dialog behind. Up, down, left and right step through the enabled options without opening it.
- `Checkbox` is a `Toggle` drawn as a checkbox, with all of `Toggle`'s options and accessibility.
- `RadioGroup` has one tab stop, on the chosen option (or the first enabled one); arrows move the choice and focus
  together and wrap. `orientation` is `'vertical'` by default; `buttons` are its controls in option order.
- `Tabs` is a `RadioGroup` whose options each carry the `panel` widget to show (default orientation `'horizontal'`).
  `Tabs` owns those widgets: each goes in its own panel, only the chosen one is visible, and `tabs.dispose()` disposes all
  of them. Choosing a tab with the arrows shows it at once (automatic activation).
- `ColorPicker` has a saturation and value square, `Hue`, `Saturation`, `Value`, `Red`, `Green`, `Blue` and `Alpha` sliders
  (0 to 1 in steps of 1/255) and `hexInput`, a `TextInput` that applies a complete `#rrggbb` or `#rrggbbaa` as you type.
  `value` reads back normalised as lowercase `#rrggbbaa` (default `#ffffff`, so `#ffffffff`); it accepts `#rgb`,
  `#rrggbb` or `#rrggbbaa`. `hue` and `saturation` (0 to 1) are kept on their own: a grey keeps its hue and black keeps
  its saturation, so dragging the value back up returns the colour you had. `setHSV(h, s, v)` throws a `RangeError`
  outside 0 to 1 and does nothing while the picker is disabled.

The screen-reader mirror (`UiRenderer`'s, see Accessibility) knows buttons and sliders. `attachFormsMirror(ui, canvas)`
adds what forms need: `role="combobox"` with `aria-expanded` and `aria-controls` on a `Select`, `radiogroup` and `radio`
with `aria-checked` and `aria-orientation`, and `tablist`, `tab` and `tabpanel` with `aria-selected`, `aria-controls` and
`aria-labelledby`. It also moves the real DOM focus into a `Select`'s popup and back. Call it once after the
`UiRenderer`; it returns a `Detach` (call it, `using` it, or pass `{ signal }`).

### On-screen keyboard (`@margoengine/ui/keyboard`)

`VirtualKeyboard` is a `Panel` of ordinary `Button`s, so the mouse, touch, gamepad spatial navigation and world-panel
or XR rays work on it with no extra code. Once it is in a `Ui`, it types into whichever `TextInput` of that `Ui` has
focus; focus moving onto a key does not disconnect it. `connect(field)` sets the field by hand (or `null` to
disconnect), which is how a keyboard on its own world panel types into a field on another `Ui`.

```ts
import { Panel, Ui } from '@margoengine/ui';
import { TextInput } from '@margoengine/ui/input';
import { VirtualKeyboard } from '@margoengine/ui/keyboard';

const ui = new Ui({ width: 800, height: 600 });
const name = new TextInput({ label: 'Name', onSubmit: (e) => console.log('submit', e.value) });
const keyboard = new VirtualKeyboard({ anchor: 'bottom' });
ui.add(new Panel({ anchor: 'center', children: [name] }));
ui.add(keyboard);
ui.focus(name);
console.log(keyboard.target === name); // true

keyboard.press('Shift'); // one shifted key, then back to lower case
for (const key of 'ada') keyboard.press(key);
console.log(name.value); // 'Ada'
keyboard.press('CapsLock'); // letters only: digits and punctuation stay unshifted
keyboard.press('m');
keyboard.press('1');
keyboard.press('CapsLock');
console.log(name.value); // 'AdaM1'
keyboard.press('Backspace'); // deletes one grapheme (an emoji or accented letter as a whole)
keyboard.press('ArrowLeft');
keyboard.press('Delete');
console.log(name.value, name.selectionStart); // 'Ada' 3
keyboard.press('Enter'); // a single-line field submits: logs 'submit Ada'; a TextArea gets a new line

// A PIN pad: your own rows, each key a string or { key, label, shifted, width }.
const pin = new VirtualKeyboard({
  rows: [
    ['1', '2', '3'],
    ['4', '5', '6'],
    ['7', '8', '9'],
    [{ key: 'Backspace', label: 'Del' }, '0', { key: 'Enter', label: 'OK' }],
  ],
  keyWidth: 64,
});
const code = new TextInput({ maxLength: 4 });
pin.connect(code);
for (const key of '12345') pin.press(key);
console.log(code.value); // '1234': maxLength holds
code.readOnly = true;
console.log(pin.press('6'), new VirtualKeyboard().press('a')); // false false: a read-only field, no field
```

- `rows` default to QWERTY with a number row (shifted to `!@#$%^&*()`), Backspace, Enter, Shift, `,` `.` `?`,
  CapsLock, a wide Space, ArrowLeft, ArrowRight and Delete. Named keys are the W3C key names `Shift`, `CapsLock`,
  `Backspace`, `Delete`, `Enter`, `Space`, `ArrowLeft`, `ArrowRight`, `Home` and `End`; any other key inserts its text.
- `shifted` is the text a key types with Shift (default: its locale upper case). Shift lasts one key; CapsLock stays on
  and shifts letters only. Shift and CapsLock show as `primary` buttons while on, and letter captions follow them.
- `width` is relative (default 1) and `keyWidth` is the pixel width of a width-1 key (default 44, the WCAG 2.5.5
  target size); keys are 44 pixels tall. Empty rows, a non-positive `keyWidth` or `width`, or an empty key throw.
- `press(key)` is what each button runs, so app code and tests can type too. It returns `false` and types nothing
  when the keyboard is disabled, no field is connected, the field is disabled or read-only, or an IME composition is in
  progress in its DOM control. Every handled key emits `'keypress'` with `{ value: key }`.
- Edits go through `TextInput.insertText` and `setSelectionRange`, so they replace the selection, respect `maxLength`
  and emit `'change'` as typing does. The panel's role is `group`, labelled `'On-screen keyboard'` unless you pass
  `label`.

### Languages (`@margoengine/ui/i18n`)

`Localization` holds one message table per locale. `t(key, parameters)` looks the key up in the current locale, then
its parents (`en-GB`, then `en`), then the `fallback` locale and its parents. Messages substitute `{name}` from
`parameters`; a plural message is an object of `Intl.PluralRules` forms (`zero`, `one`, `two`, `few`, `many`, `other`)
and exact counts (`=0`), chosen by the `count` parameter with the plural rules of the locale the message came from.

```ts
import { Button, Label, Panel, Ui } from '@margoengine/ui';
import { Localization } from '@margoengine/ui/i18n';

const l10n = new Localization(
  {
    en: {
      'menu.play': 'Play',
      'menu.quit': 'Quit',
      greeting: 'Hello, {name}',
      coins: { '=0': 'No coins', one: '{count} coin', other: '{count} coins' },
    },
    'en-GB': { 'menu.quit': 'Exit' },
    ar: { 'menu.play': 'العب', coins: { one: 'عملة واحدة', two: 'عملتان', few: '{count} عملات', other: '{count} عملة' } },
  },
  { locale: 'en-GB' },
);
console.log(l10n.locale, l10n.fallback, l10n.direction); // 'en-GB' 'en' 'ltr'
console.log(l10n.t('menu.play'), l10n.t('menu.quit'), l10n.t('greeting', { name: 'Ada' })); // 'Play' 'Exit' 'Hello, Ada'
console.log(l10n.t('coins', { count: 0 }), l10n.t('coins', { count: 1 }), l10n.t('coins', { count: 5 })); // 'No coins' '1 coin' '5 coins'
console.log(l10n.t('menu.options'), l10n.t('greeting')); // 'menu.options' 'Hello, {name}': a missing key or parameter shows

const ui = new Ui({ width: 640, height: 360 });
const play = new Button({});
const wallet = new Label({});
let coins = 3;
ui.add(new Panel({ anchor: 'center', children: [play, wallet] }));
const unbind = l10n.bind(ui, [
  { target: play, key: 'menu.play' },
  { target: play, key: 'menu.play', property: 'label' }, // the screen-reader name too
  { target: wallet, key: 'coins', parameters: () => ({ count: coins }) },
]);
console.log(play.text, wallet.text, ui.direction); // 'Play' '3 coins' 'ltr'

l10n.locale = 'ar-EG'; // uses the ar table; the layout reflows right to left on the next frame
console.log(l10n.direction, ui.direction, play.text, wallet.text); // 'rtl' 'rtl' 'العب' '3 عملات'
coins = 11;
l10n.refresh(); // the parameters changed: apply the bindings again
console.log(wallet.text); // '11 عملة'
unbind(); // or `using`, or pass { signal }
l10n.dispose(); // releases every binding; the widgets keep their text
```

- `locale` and `fallback` default to the first table's locale (`en` with no tables). Locales are BCP 47 tags,
  canonicalised (`en-gb` becomes `en-GB`); an invalid tag throws a `RangeError`.
- `direction` is `directions[locale]` (or a parent's) when you pass `directions`, otherwise the browser's
  `Intl.Locale` text info, otherwise the locale's likely script: `he` and `ar` are `'rtl'`, `ar-Latn` is `'ltr'`.
  `bind` sets `ui.direction` from it each time it applies.
- `missing: 'error'` makes a missing key, or a `{name}` with no parameter, throw a `RangeError` naming it. The default
  `'key'` shows the key (or leaves the token), so a missing string is visible rather than blank. A plural message
  without a finite `count` always throws.
- `setTable(locale, table)` replaces one locale's table whole (it is copied, so later edits to your object do nothing)
  and reapplies the bindings. A plural message without `other`, or with a form not listed above, throws a `TypeError`.
- `bind` assigns through each widget's own `text`, `label` or `placeholder` setter, so layout and the accessibility
  mirror update as for any change. `onChange(listener)` runs on every locale or table change and on `refresh()`; it and
  `bind` return a disposable unsubscribe.

### Layout editor (`@margoengine/ui/editor`)

`LayoutDocument` holds a markup layout and its style sheet (see Markup and style sheets) with undo and redo. Every edit
builds the layout before it commits, so an edit that would fail to build throws and leaves the document and its
history as they were. It needs no DOM or GPU, so tools and tests can edit layouts in Node.

```ts
import { LayoutDocument } from '@margoengine/ui/editor';

const doc = new LayoutDocument(
  { markup: '<panel id="menu"><button id="play" on-click="play">Play</button></panel>', styles: '.big { padding: 16; }' },
  { actions: { play: () => console.log('play') }, historyLimit: 50 },
);
doc.onChange(() => console.log(doc.canUndo, doc.canRedo)); // after each commit, undo and redo
doc.setText('play', 'Start');
doc.setAttribute('menu', 'class', 'big'); // undefined removes the attribute
const added = doc.insert('button', 'menu'); // a new <button> at the end of #menu
console.log(added, doc.tree[0].children.map((c) => c.attributes.id)); // 'element-1' ['play', 'element-1']
doc.move(added, 'menu', 0); // reorder or reparent; an undefined parent moves it to the top level
console.log(doc.tree[0].children.map((c) => c.attributes.id)); // ['element-1', 'play']

try {
  doc.apply({ markup: '<panel><button on-click="quit">Quit</button></panel>' });
} catch (e) {
  console.log((e as Error).name); // 'TypeError': quit names no function in actions; nothing changed
}
doc.undo(); // back to before the move
doc.redo();

const project = doc.save(); // '{ "version": 1, "markup": ..., "styles": ... }': no functions, no runtime state
const screen = doc.build(); // fresh widgets you own: add screen.widgets to a Ui, dispose them when done
console.log(screen.widgets.length, screen.get('play')?.text); // 1 'Start'

const other = new LayoutDocument({ markup: '<panel></panel>', styles: '' }, { actions: { play() {} } });
other.load(project); // one undoable edit; a project of another version throws and changes nothing
console.log(other.source.markup === doc.source.markup, other.canUndo); // true true
```

`LayoutEditor` is the browser workspace over a `LayoutDocument`: a widget palette, the element tree (drag to reorder),
the properties of the selected element, the markup and style sheet as text, undo and redo, and Save and Open. Its
preview is your own `Ui` drawn by your own `UiRenderer`: the editor moves your canvas into its preview while it lives
and puts it back where it was (with the accessibility mirror) on `dispose()`. A press on the preview selects the
element under it, labels and layout boxes included.

```ts
import { Ui } from '@margoengine/ui';
import { LayoutEditor } from '@margoengine/ui/editor';

const canvas = document.createElement('canvas');
document.body.append(canvas);
const ui = new Ui({ width: 640, height: 360 }); // draw it with your UiRenderer as usual
const controller = new AbortController();
const editor = new LayoutEditor(document.body, {
  ui,
  canvas,
  markup: '<panel id="hud"><label id="score">Score 0</label></panel>',
  styles: '',
  actions: {}, // the only handlers the markup may name; never read from a project file
  signal: controller.signal, // aborting it disposes the editor
});
editor.document.setText('score', 'Score 10');
await editor.open(new Blob([editor.document.save()])); // a saved project from disk, as one undoable edit
console.log(editor.element.isConnected, editor.document.canUndo); // true true
editor.dispose(); // removes the workspace and its listeners; your Ui, canvas and renderer stay
console.log(editor.element.isConnected, canvas.parentElement === document.body); // false true
```

- `historyLimit` (default 100, a positive integer) is how many edits undo keeps; the oldest drop first. `dispose()`
  drops the history and listeners and keeps the current source.
- `insert(tag, parentId)` gives the new element the first free `element-<n>` id; labels, buttons and toggles get their
  tag as text. `setAttribute`, `setText`, `remove` and `move` throw a `RangeError` for an id that does not exist, and
  `move` refuses to put an element inside itself.
- `open(file, { signal })` reads a `Blob` or `File`; aborting the call's signal or the editor's stops it before the
  document changes. The workspace lives in a shadow root, so its styles do not leak into the page.

## Theming

`themes.dark` is the default (`themeForPreferences()` picks high contrast, light or dark from the user's settings).
`createTheme` makes your own from any base:

```ts
import { Ui, createTheme, themes } from '@margoengine/ui';

const forest = createTheme({ name: 'forest', colors: { primary: '#7bd88f', onPrimary: '#06210d' }, radius: 12 }, themes.dark);
const ui = new Ui({ theme: forest });
ui.theme = themes.highContrast; // restyles everything on the next frame
```

| Theme | Notes |
| --- | --- |
| `themes.dark` | default; every text colour is at least 4.5:1 on what it is drawn on |
| `themes.light` | same contrast rules on light surfaces |
| `themes.highContrast` | black, white, yellow and cyan; 7:1 text, thick outlines, 4-unit focus ring, no shadows or motion |

The colour roles (`primary`, `success`, `warning`, `danger`, `info`, `accent`, `focus`, `surface`, `text`, ...) are
documented on `ThemeColors`. The tests check text contrast for every built-in theme and that the success, warning and
danger colours stay apart for protan, deutan and tritan viewers (`simulateColorBlindness`, `contrastRatio` and
`colorDifference` are exported so you can check your own theme the same way).

## Scaling

```ts
import { Ui } from '@margoengine/ui';

const ui = new Ui({
  scale: { reference: [1280, 720], match: 0.5 }, // design for 720p; the UI scales with the window
  textScale: 1.25, // the user's text size preference, 0.5 to 3
});
ui.resize(1920, 1080, window.devicePixelRatio);
console.log(ui.width, ui.height, ui.scale); // 1280 720 1.5 (with a pixel ratio of 1)
```

UI units become CSS pixels by the resolution scale and device pixels by the pixel ratio on top; text is laid out in UI
units and drawn as signed distance fields at the final pixel size, so it stays sharp. `UiRenderer` calls `resize` from
the canvas every frame. `textScale` multiplies every text size and reflows the layout.

## Arabic, Indic and right-to-left text

```ts
import { Label, Panel, Ui } from '@margoengine/ui';

const ui = new Ui({ ligatures: true }); // Latin words draw as shaped runs too, so fi and fl join
ui.add(
  new Panel({
    anchor: 'top-left',
    children: [
      new Label({ text: 'مرحبا بالعالم', width: 300 }), // joined Arabic letters, at the right edge of its box
      new Label({ text: 'नमस्ते दुनिया', width: 300 }), // Devanagari conjuncts and vowel signs
      new Label({ text: 'office flow', width: 300 }),
    ],
  }),
);
console.log(ui.textDirection('مرحبا')); // 'rtl'
```

UI text is laid out by `@margoengine/text`, which hands each Arabic and Indic word (Devanagari, Bengali, Tamil and the
other Indic scripts) to the browser's shaper as one run, so letters join, conjuncts form and vowel signs sit where they
belong. `ligatures: true` does the same for Latin words. Each text reads in the direction of its first strong letter
(`ui.textDirection(text)`), and `'start'` alignment is its reading start: the right edge for Arabic and Hebrew.
`direction: 'rtl'` or `'ltr'` sets one direction for all UI text instead. Both can be changed later (`ui.ligatures`,
`ui.direction`), which lays the text out again.

## Mouse, touch, keyboard and gamepad

`UiRenderer.attach(engine, ui)` connects the engine's canvas for you (`{ input: false }` turns that off; a headless canvas in Node has no pointer events, so it is left out and the UI only draws). Everything works
with every device:

| Input | What it does |
| --- | --- |
| Mouse, pen | hover, click, drag sliders and inventory items, wheel scrolls lists |
| Touch | tap, drag, scroll; touch never hovers |
| Arrow keys, d-pad, left stick | move focus to the nearest widget in that direction (holding repeats); a focused slider takes left and right |
| Tab, Shift+Tab, bumpers | step through the widgets; Tab past the last one hands the keyboard back to the page |
| Enter, Space, gamepad A | press the focused widget |
| Escape, gamepad B | close the tooltip, then the dialog |

The focus ring shows for the keyboard and gamepad and hides for the mouse and touch. A dialog traps focus, puts it on its
first button and gives it back when it closes. A press that lands on a widget never reaches other listeners on the canvas
(it will not also orbit the camera) and `ui.wantsPointer(x, y)` tells your own code when the pointer is over the UI. Keys
go to the UI only while a widget has focus or a dialog is open; set `ui.captureKeys = true` while a full-screen menu shows
so the arrows work from the first press.

```ts
import { Input } from '@margoengine/input';
import { Ui, uiActions } from '@margoengine/ui';

const ui = new Ui();
// Gamepad (and, with { keyboard: true }, keys) as Input actions; merge your own actions in the same object.
const input = new Input({ ...uiActions(), jump: [{ type: 'key', code: 'Space' }] });
ui.bindInput(input); // reads the ui.* actions each ui.update(); call input.update() before it

ui.captureKeys = true; // a full-screen menu is open
ui.navigate('down'); // the same thing the arrow keys, the d-pad and the stick do
ui.accept(); // Enter, Space, gamepad A
ui.cancel(); // Escape, gamepad B: returns false when there was nothing to close
console.log(ui.focused?.label, ui.inputMode); // 'keyboard'
```

To handle the events yourself, call `ui.pointerMove`, `ui.pointerDown`, `ui.pointerUp`, `ui.wheel`, `ui.navigate`,
`ui.tab`, `ui.accept` and `ui.cancel` (or `ui.execute(command)`) from your own listeners, or attach a different element with
`attachInput(ui, element, { signal })`, which returns a function that detaches it and is also disposable.

```ts
import { Ui, Panel, Button, attachInput } from '@margoengine/ui';

const ui = new Ui();
ui.add(new Panel({ children: [new Button({ text: 'Play', tooltip: 'Start a new game' })] }));
const controller = new AbortController();
attachInput(ui, document.querySelector('canvas')!, { signal: controller.signal });
// controller.abort() removes every listener again.
```

A widget with a `tooltip` shows it after half a second of hovering, or a moment after the keyboard focuses it; Escape
hides it. Tooltips sit below the widget and flip above it at the bottom of the screen.

## Accessibility

The interface is usable without a mouse, without sight and without colour vision, and nothing needs configuring:

- **Keyboard and gamepad:** every control can be reached and operated, the focus ring is always visible when the keyboard
  or gamepad moves focus, and a dialog traps focus. Tab never traps the keyboard: past the last widget it returns to the page.
- **Screen readers:** `UiRenderer` also attaches a hidden DOM mirror (`attachMirror`) next to the canvas (not on a headless canvas, which has no document). It holds real
  buttons, switches, range inputs, progress bars, listboxes, dialogs and text, laid over the widgets so touch exploration
  works, and it shares focus with the canvas: Tab or a screen reader moving to an element focuses its widget, and moving focus
  in the UI moves DOM focus so the reader announces it. Everything behind an open dialog is `inert`.
- **Announcements:** toasts go to polite (assertive for errors) live regions, and `ui.announce(message)` says anything else.
  A widget's `tooltip` and `description` become `aria-describedby`.
- **Colour:** the themes keep success, warning and danger apart for protan, deutan and tritan viewers, bars and toasts
  carry words and symbols as well as colour, and `themes.highContrast` is black, white, yellow and cyan with 7:1 text.
  `themeForPreferences()` picks high contrast for `prefers-contrast: more` and forced colours.
- **Text size:** `ui.textScale` from 0.5 to 3 reflows the whole interface, and `new Ui({ textScale: 'auto' })` follows the font
  size the user set in the browser (`browserTextScale()`).
- **Motion:** `prefers-reduced-motion` turns transitions, easing and fades off (`ui.motion`).
- **Targets:** buttons, toggles, sliders and list rows are at least 44 units tall.

```ts
import { Ui, UiRenderer, attachMirror, themeForPreferences } from '@margoengine/ui';
import type { EngineKernel } from '@margoengine/core';

export function accessibleUi(engine: EngineKernel): Ui {
  const ui = new Ui({ theme: themeForPreferences(), textScale: 'auto' });
  // The renderer attaches input and the mirror itself; to attach them by hand, turn them off and call:
  UiRenderer.attach(engine, ui, { input: false, mirror: false });
  const detach = attachMirror(ui, engine.canvas, { label: 'Menu and heads-up display' });
  ui.announce('Level 3. Your health is full.');
  void detach; // call it to remove the mirror; it is also disposable: using detach = attachMirror(...)
  return ui;
}
```

Keep these working in your own widgets: give a `Widget` a `label` (its accessible name; text widgets use their text), a `description`,
and `focusable = true` with an `activate()` method for anything that reacts to accept.

## Real HTML: the DOM host

The same widgets can also live as real, visible HTML instead of being drawn on the canvas, for pages that are mostly
text, forms and lists. `mountDom` from `@margoengine/ui/dom` shows a `Ui` (or one widget of it) in an element, so the
browser's own keyboard handling, screen readers, IME, autofill, spellcheck, zoom and touch work on them, and app code is
the same as on the canvas: a click on the `<button>` fires the widget's `'click'`, typing fires the text input's
`'change'`, and setting `label.text` patches only that label's element.

```ts
import { Button, Label, List, Panel, Ui } from '@margoengine/ui';
import { TextArea } from '@margoengine/ui/input';
import { mountDom, type DomHost } from '@margoengine/ui/dom';

export function reviewPage(container: HTMLElement): DomHost {
  const ui = new Ui();
  const answer = new TextArea({ label: 'Change this', placeholder: 'Say what to change' });
  const send = new Button({ text: 'Send', variant: 'primary' });
  const changes = new List({ label: 'What changed', items: [] });
  send.on('click', () => {
    changes.items = [...changes.items, answer.value];
    ui.toast('Sent');
  });
  ui.add(
    new Panel({ gap: 12, padding: 16, children: [new Label({ text: 'Review', size: 'title' }), answer, send, changes] }),
  );
  return mountDom(ui, container, { label: 'Review' }); // dispose it (or `using`) to remove every element and listener
}
```

- **Elements:** native first, ARIA only where HTML has none. Buttons are `<button>`, toggles and checkboxes
  `<input type="checkbox">` (toggles with `role="switch"`), sliders range inputs, `Select` a `<select>`, `RadioGroup` a
  `<fieldset>` of radios, `TextInput` and `TextArea` `<input>` and `<textarea>`, meters `<progress>`, and dialogs a modal
  `<dialog>` (`showModal`: focus moves in, the page behind is inert, Escape asks the widget). `Tabs`, `List`,
  `VirtualList` (with `aria-setsize` and `aria-posinset`) and inventories follow the WAI-ARIA Authoring Practices
  patterns with one tab stop each. Roles and states come from the same module as the canvas's screen reader mirror, so
  the two cannot drift. A `Menu` is a group of buttons, not `role="menu"`: the Authoring Practices keep the menu role for
  application menus, and a game or page menu is navigation.
- **Two-way, keyed patching:** each widget keeps its element. A change touches only the attributes, text and CSS
  properties that differ, and children that move are reordered with the fewest moves (the longest run already in order
  stays), so focus, the caret, an IME composition and scroll positions survive.
- **Layout:** each widget's layout style becomes CSS flexbox and grid (row, column, stack, grid, gap, align, justify,
  padding, margin, sizes, grow, wrap, anchors, scroll), so the page reflows at any zoom.
- **Look:** the theme becomes CSS custom properties on the container (`--mg-primary`, `--mg-surface`, `--mg-radius`,
  `--mg-target` and the rest) read by one shared constructable stylesheet. No style attribute is written, so a strict
  `style-src 'self'` Content Security Policy passes (where constructable stylesheets are missing, pass `nonce` for the
  fallback `<style>`). Focus rings use `:focus-visible`, `prefers-reduced-motion` turns transitions off and forced
  colours use the system colours. Controls are at least `targetSize` CSS pixels (default 44; 24 is the WCAG 2.2 minimum).
- **Toasts and announcements** go to the host's live regions, and `update` (on by default) steps `ui.update` on
  animation frames so toasts time out. Pass `update: false` and `announce: false` when a `UiRenderer` drives the same `Ui`.

| Option | Default | Meaning |
| --- | --- | --- |
| `theme` | the UI's theme | The look; followed when `ui.theme` changes. |
| `label` | none | Accessible name of the mounted region. |
| `targetSize` | `44` | Smallest control size in CSS pixels, 24 or more. |
| `update` | `true` | Step `ui.update` on animation frames. |
| `announce` | `true` | Send announcements and toasts to live regions. |
| `nonce` | none | Nonce of the fallback `<style>` element. |
| `idPrefix` | `'margo-dom-'` | Start of every element id. |
| `signal` | none | Unmount when it aborts. |

The handle also has `elementOf(widget)`, `widgetOf(node)` and `flush()`. To place HTML in the 3D scene (like CSS2D and
CSS3D labels), use `@margoengine/labels` and `@margoengine/html`.

Sources: W3C, [WAI-ARIA 1.2](https://www.w3.org/TR/wai-aria-1.2/), 2023, and the
[ARIA Authoring Practices Guide](https://www.w3.org/WAI/ARIA/apg/patterns/) (tabs, listbox, menu and dialog patterns);
WHATWG, [HTML Living Standard](https://html.spec.whatwg.org/multipage/) (forms, the `dialog` element, `inert`); W3C,
[WCAG 2.2](https://www.w3.org/TR/WCAG22/), 2023 (2.1.1 keyboard, 2.4.7 focus visible, 2.5.8 target size, 4.1.2 name,
role, value); W3C, [CSS Flexible Box Layout Level 1](https://www.w3.org/TR/css-flexbox-1/); Michael L. Fredman,
[On computing the length of longest increasing subsequences](https://doi.org/10.1016/0012-365X(75)90103-X), 1975 (the
fewest moves of a keyed reorder); Nick ten Veen, Daco Harkes and Eelco Visser,
[PixieDust: Declarative Incremental User Interface Rendering Through Static Dependency Tracking](https://doi.org/10.1145/3184558.3185978),
2018 (patching from known dependencies instead of diffing whole trees); Aiden Bai and others,
[Million.js: A Fast Compiler-Augmented Virtual DOM for the Web](https://arxiv.org/abs/2202.08409), 2022 (the costs of
diffing and patching in keyed virtual DOM reconciliation).

## React

`@margoengine/ui/react` has thin components for the same widgets. They render no DOM: nest them inside `UiRoot` and they
become widgets of one `Ui`, drawn on the engine's canvas. Props update the widgets in place, `onClick`, `onChange`,
`onSelect`, `onMove` and `onUse` are the widgets' events, and `checked`, `value`, `items` and `selected` are controlled, so
state lives in React. `react` is an optional peer dependency of this package.

```tsx
import { useState } from 'react';
import type { EngineKernel } from '@margoengine/core';
import { themes, type InventoryItem } from '@margoengine/ui';
import { UiRoot, Panel, Label, HealthBar, Inventory, Toggle, Button, useUi } from '@margoengine/ui/react';

export function Hud({ engine, hp }: { engine: EngineKernel; hp: number }) {
  const [contrast, setContrast] = useState(false);
  const [bag, setBag] = useState<(InventoryItem | null)[]>([{ id: 'potion', name: 'Potion', icon: '🧪', count: 2 }, null, null, null]);
  return (
    <UiRoot engine={engine} theme={contrast ? themes.highContrast : themes.dark}>
      <Panel background="scrim" padding={12} gap={8} anchor="top-left" margin={16}>
        <Label text="Camp" size="large" />
        <HealthBar value={hp} max={100} width={240} />
        <Toggle text="High contrast" checked={contrast} onChange={(e) => setContrast(e.value as boolean)} />
      </Panel>
      <Panel anchor="bottom-right" margin={16}>
        <Inventory columns={2} slots={4} items={bag} onMove={() => setBag([...bag])} />
      </Panel>
      <Respawn />
    </UiRoot>
  );
}

function Respawn() {
  const ui = useUi(); // toast(), dialog(), confirm(), announce() for event handlers
  return <Button text="Respawn" anchor="bottom" margin={16} onClick={() => ui.toast('Respawned', { kind: 'success' })} />;
}
```

Create `UiRoot` where the engine is known (in a child of `@margoengine/react`'s `<Canvas>`, call `useEngine()` and pass it as
`engine`). Pass `ui={yourUi}` to share one `Ui` with plain code. Widgets join their parent in mount order, so show and hide a
widget with `visible` rather than by mounting it conditionally if its place in the order matters. A Next.js server component may import these components: the `react-server` export condition maps
`@margoengine/ui/react` to a `'use client'` boundary, while every other bundler loads a plain module with no directive (so
Vite and Rollup print no warning for it). Props only a constructor
reads (a slider's `min` and `max`, an inventory's `columns` and `slots`) recreate the widget when they change.

## World-space and XR panels

`@margoengine/ui/world` puts a `Ui` on a flat panel in the 3D scene: a diegetic screen on a terminal, a VR menu, a wrist
panel. The panel's `Ui` keeps its own size in CSS pixels; `WorldPanels` draws it into a texture (redrawn only when the UI
changes, with mipmaps so a distant panel does not shimmer) and puts that texture on a quad in the scene, depth-tested
against it, in every view and XR eye. A mouse, pen or touch on the canvas reaches the nearest panel under it by a ray from
the camera, and a press a panel used never reaches the game.

```ts
import { Engine } from '@margoengine/core';
import { Ui, Panel, Label, Button } from '@margoengine/ui';
import { WorldPanel, WorldPanels } from '@margoengine/ui/world';

const engine = await Engine.create(document.querySelector('canvas')!);
const menu = new Ui({ width: 480, height: 300 }); // its own Ui, in CSS pixels of the panel
menu.add(
  new Panel({
    background: 'surface',
    anchor: 'stretch',
    padding: 24,
    gap: 12,
    children: [
      new Label({ text: 'Workshop', size: 'title' }),
      new Button({ text: 'Craft', variant: 'primary', onClick: () => menu.toast('Crafted') }),
    ],
  }),
);
const panels = WorldPanels.attach(engine); // draws every panel in the scene and routes canvas pointers to them
panels.add(new WorldPanel(menu, { width: 1.2, position: [0, 1.4, -1.5], pixelRatio: 2 }));
```

| `new WorldPanel(ui, {...})` option | Default |
| --- | --- |
| `width` | `1` world unit (metres in glTF scenes) |
| `height` | the width times the UI's height over its width, so the UI keeps its shape |
| `position`, `rotation` | `[0, 0, 0]` and the quaternion `[0, 0, 0, 1]`: the UI faces +Z with +Y up |
| `pixelRatio` | `1` texture pixel per CSS pixel; 2 reads sharper up close in VR |
| `doubleSided` | `false`: the back is invisible and takes no input; `true` shows the UI from behind too, mirrored so it reads |

`panel.matrix` is the pose (column-major, rotation and translation only): copy a controller's grip pose into it for a wrist
menu, or call `panel.setPose(position, rotation)`. `WorldPanels.attach(engine, { order, input })` takes the frame graph order
(default 25: in the scene, before post-processing) and `input: false` to leave the canvas alone.

Rays from anything else go through `panels.pointer(ray, pressed, { id })`: the ray hovers the nearest visible panel, a change
of `pressed` presses or releases, and a pressed pointer keeps its panel until it is released (a slider dragged off the
edge). For XR, hand each controller to `panels.controller(controller, id)` every frame: `@margoengine/xr`'s `XRController`
has the shape it reads (`targetRayMatrix` and `buttons`), its ray hovers and button 0, the trigger, presses.

```ts
import type { RayController, WorldPanels } from '@margoengine/ui/world';

// Call once a frame during an XR session; ids keep the two hands apart.
export function pointAtPanels(panels: WorldPanels, controllers: readonly RayController[]): void {
  controllers.forEach((controller, hand) => panels.controller(controller, hand + 1));
}
```

`panel.intersect(ray)` returns the hit (distance, world point, UI pixel, inside or not), `pickPanel(panels, ray)` the nearest
panel under a ray, `screenRay(camera, x, y, width, height)` the ray under a canvas point and `rayFromMatrix(pose)` an XR
pointing ray. Give a panel's `Ui` to `WorldPanels` only, never also to `UiRenderer`: the renderer would resize it to the
canvas. Keyboard and gamepad focus work as on the screen through the panel's own `ui` (`ui.bindInput`, `ui.navigate`).

### Curved panels and panel layouts (`@margoengine/ui/curved`)

`CurvedPanel` is a `WorldPanel` bent onto a cylinder or a sphere, for a menu that wraps around the player. It takes every
`WorldPanel` option; `width` and `height` are arc lengths in metres along the surface, and the panel's origin is the
middle of the patch, where the surface touches the panel's local `z = 0` plane, with the centre of curvature at
`[0, 0, -radius]` (the UI faces +Z, so the curve bows away from a viewer in front of it).

| `new CurvedPanel(ui, {...})` option | Default |
| --- | --- |
| `shape` | `'cylinder'`: curved left to right only; `'sphere'` curves top to bottom too |
| `radius` | `2` metres; must be positive and finite |
| `segments` | `64` quads per curved axis, an integer from 4 to 512; only the drawing is tessellated |
| every `WorldPanel` option | as above (`width`, `height`, `position`, `rotation`, `pixelRatio`, `doubleSided`) |

The constructor throws a `RangeError` for an unknown shape, a radius that is not positive, segments outside 4 to 512, a
width of one full circumference or more, or (for a sphere) a height of half a circumference or more.

A ray hits the exact cylinder or sphere, not the drawn triangles, so a press lands on the same UI pixel whatever
`segments` is. `panel.pointAt(u, v)` is the local position of a UI point given as 0 to 1 across and down (`[0, 0, 0]` at
the middle, `pointAt(0, 0)` the top left corner); the shader draws with the same mapping. `intersect` reports `back: true`
for a hit from behind, mirrored so the UI reads, and skips it unless the panel is `doubleSided`.

`layoutPanels(panels, options)` sets the pose of each panel, row by row, on a plane, cylinder or sphere; it works for
flat `WorldPanel`s and `CurvedPanel`s alike and keeps their sizes. Each panel faces out from the centre of curvature,
or toward it with `inward: true`, tangent to the surface. The last row, when shorter, is centred.

| `layoutPanels(panels, {...})` option | Default |
| --- | --- |
| `shape` | `'plane'`; `'cylinder'` or `'sphere'` put the panels round an arc |
| `columns` | `ceil(sqrt(panels.length))` |
| `spacing` | `[1.2, 0.8]` metres between panel centres across and down, measured along the arc |
| `radius` | `2` metres |
| `position` | `[0, 0, 0]`: the middle of the arrangement, where it touches its tangent plane |
| `inward` | `false`: panels face away from the centre of curvature |

It throws a `RangeError` for an unknown shape, columns that are not a positive integer, a spacing or radius that is not
positive, a position that is not finite, or an arrangement that would wrap onto itself (a row as long as the
circumference, or for a sphere, a column as tall as half of it).

```ts
import { Button, Label, Panel, Ui } from '@margoengine/ui';
import { CurvedPanel, layoutPanels } from '@margoengine/ui/curved';

const screen = (title: string) => {
  const ui = new Ui({ width: 400, height: 240 });
  ui.add(
    new Panel({
      background: 'surface',
      anchor: 'stretch',
      padding: 16,
      children: [new Label({ text: title, size: 'title' }), new Button({ text: 'Open' })],
    }),
  );
  return ui;
};
const wall = new CurvedPanel(screen('Inventory'), { width: 2, radius: 1.5, position: [0, 1.5, -1.5] });
console.log(wall.surface, wall.pointAt(0.5, 0.5)); // [1.5, 1, 64, 1] [0, 0, 0]
const hit = wall.intersect({ origin: [0, 1.5, 0], direction: [0, 0, -1] });
console.log(hit?.inside, hit?.x, hit?.y); // true 200 120: the middle of the 400 by 240 UI

const menus = ['Map', 'Quests', 'Crafting', 'Settings'].map((title) => new CurvedPanel(screen(title), { width: 1, radius: 2 }));
layoutPanels(menus, { shape: 'cylinder', columns: 4, spacing: [1.1, 0.8], radius: 2, position: [0, 1.5, -2], inward: true });
console.log(menus.map((panel) => panel.matrix[13].toFixed(2))); // ['1.50', '1.50', '1.50', '1.50']
```

Add the panels to a `WorldPanels` (or the `@margoengine/ui/world-gl` one below) as any other panel.

### World panels on every backend (`@margoengine/ui/world-gl`)

`@margoengine/ui/world` draws with WebGPU only: native WebGPU and the full WebGL2 compatibility layer, which both
report `backend: 'webgpu'`. `@margoengine/ui/world-gl` exports everything `@margoengine/ui/world` does, with a
`WorldPanels` that also draws on the small `@margoengine/webgl2-compat/preview` renderer. Swap the import and nothing
else changes:

```ts
import { Engine } from '@margoengine/core';
import { webglRenderer } from '@margoengine/webgl2-compat/preview';
import { Button, Panel, Ui } from '@margoengine/ui';
import { WorldPanel, WorldPanels } from '@margoengine/ui/world-gl';

const engine = await Engine.create(document.querySelector('canvas')!, { fallback: webglRenderer });
const menu = new Ui({ width: 320, height: 200 });
menu.add(new Panel({ background: 'surface', anchor: 'stretch', padding: 16, children: [new Button({ text: 'Start' })] }));
const panels = WorldPanels.attach(engine); // the WebGPU renderer on 'webgpu', its own WebGL2 program on 'webgl2'
panels.add(new WorldPanel(menu, { width: 1, position: [0, 1.5, -1.5] }));
console.log(engine.backend, panels.list.length); // 'webgpu' 1, or 'webgl2' 1 where WebGPU is missing
engine.start();
```

On `backend: 'webgpu'` it is the WebGPU `WorldPanels`, unchanged. On the preview it keeps the same options (`order`,
`input`, `signal`), the same `WorldPanel` and `CurvedPanel` options, the same canvas pointer routing and the same
`pointer` and `controller` rays. What differs on the preview:

- Each panel draws into a WebGL2 texture with a full mip chain, then onto the scene with depth test, no depth write and
  premultiplied alpha, after the frame; the WebGL2 state it changes is put back afterwards.
- A panel larger than the context's `MAX_TEXTURE_SIZE` (its UI size times `pixelRatio`) throws a `RangeError` at its
  first draw; lower its size or `pixelRatio`.
- When the engine restores a lost context, the panel textures and the program are made again.
- `dispose()` (or `using`) deletes every panel's texture, framebuffer and painter, the program, and the canvas listeners.

## Markup and style sheets

```ts
import { Ui } from '@margoengine/ui';
import { buildScreen } from '@margoengine/ui/markup';

const markup = `
<panel id="pause" class="menu">
  <label class="title">Paused</label>
  <row class="buttons">
    <button variant="primary" on-click="resume">Resume</button>
    <button on-click="quit">Quit</button>
  </row>
  <toggle id="music" checked="true">Music</toggle>
  <list id="saves" height="120"><item detail="2 h">Slot 1</item><item>Slot 2</item></list>
</panel>`;
const styles = `
.menu { anchor: center; width: 320; padding: 16; gap: 12 }
.menu .title { size: large }
.buttons > button { grow: 1 }`;

const ui = new Ui();
const screen = buildScreen(markup, {
  styles,
  actions: { resume: () => console.log('resume'), quit: () => console.log('quit') },
});
ui.add(...screen.widgets);
console.log(screen.get('music')); // the Toggle with id="music"
```

`@margoengine/ui/markup` builds a screen from a markup file and style sheets that a designer can edit without code.
Elements are the widgets in lower case: `panel`, `row` and `column` hold other elements; `label`, `button`,
`toggle`, `slider`, `progress` and `health` take their text from their content; `list` and `menu` take `<item>`
children. Attributes and style declarations are the widgets' options in kebab-case (`min-width`, `show-value`), with
spaces between numbers (`padding: 8 16`). Rules select by type, `#id` and `.class`, joined by a space (any
descendant) or `>` (a child); the more specific rule wins, then the later one, and an element's own attributes win over
every sheet. `on-click`, `on-change` and `on-select` name a function in `actions`. Every error names its line and
column. `loadScreen(url, { styles: [cssUrl], actions, signal })` fetches the files first, with an `AbortSignal`;
`parseMarkup` and `parseStyleSheet` return the parsed trees for tools.

## Options

| `new Ui({...})` option | Default |
| --- | --- |
| `width`, `height` | `1280`, `720` (CSS pixels; `UiRenderer` keeps them in step with the canvas) |
| `pixelRatio` | `1` |
| `scale` | `1`, or `{ reference: [w, h], match, min, max }` |
| `theme` | `themeForPreferences()` |
| `font` | `system-ui, sans-serif` at weight 500; a `Font` or options from `@margoengine/text` |
| `textScale` | `1` |
| `safeArea` | `'auto'` |
| `reducedMotion` | the user's `prefers-reduced-motion` |
| `ligatures` | `false` (Arabic and Indic words are always shaped; `true` shapes Latin words too) |
| `direction` | `'auto'` (each text's first strong letter); `'ltr'` or `'rtl'` for all UI text |
| `measurer` | the font; pass your own for tests or servers |

Errors follow the repository convention: bad arguments throw `TypeError` or `RangeError` whose message names the fix and
ends with a link to [margoengine.com/errors#ui](https://margoengine.com/errors#ui); using a disposed `Ui` throws a
`MargoError` with `code: 'disposed'`. `Ui`, `UiRenderer` and every widget have `dispose()` and `Symbol.dispose`.

## How it works

- **A draw list, not a scene.** `ui.draw()` returns rounded rectangles, text blocks and clip regions in device pixels,
  back to front. It is rebuilt only when something changed, and `UiRenderer` uploads it only when it was rebuilt.
  A `DrawList` checks each command before adding it: a non-finite position, size, border, radius or blur, a scale
  that is not finite and above 0, and a `popClip` with no clip open throw a `RangeError` and leave the list as it was.
- **Two instanced draws.** Rectangles are signed distance rounded boxes (crisp edges, outlines, soft shadows); glyphs are
  quads sampling the text package's atlases. Both read storage buffers by instance index, in the engine's own render pass
  after post-processing, with premultiplied alpha blending and one scissor per clip region. Images share the colour
  atlas; an image no longer drawn (removed, or its `texture` replaced) gives its slots back, so a page it leaves empty
  is reused.
- **Layout.** A small flexbox: base sizes, then free space by `grow` and a shortage by `shrink` (resolved as CSS Flexbox
  section 9.7 does: a child held by its min or max size is frozen and the rest goes to the others), then `justify` and
  `align`. A wrapping row first breaks its children into lines by their base sizes, then does the same per line. Stacks anchor their children; grids fill cells row by row.
- **No globals.** Nothing runs on import; the only DOM access is reading the safe area, and only when you ask for it.

## WebGL2 preview backend

```ts
import { Engine } from '@margoengine/core';
import { webglRenderer } from '@margoengine/webgl2-compat/preview';
import { Button, Ui, UiRenderer } from '@margoengine/ui';

const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas, { backend: 'webgl2', fallback: webglRenderer });
const ui = new Ui();
ui.add(new Button({ text: 'Play', anchor: 'center' }));
UiRenderer.attach(engine, ui); // the same rectangles and text as on WebGPU
engine.start();
```

On WebGL2 the renderer draws the same instances with two small GLSL ES 3.00 programs into the default framebuffer, over
the finished frame. Its code loads on first use, so WebGPU pages never fetch it and the UI shows from the first frame
after that load. An unchanged UI uploads nothing; it is drawn again each frame because WebGL2 clears its canvas.

## Limits

- `@margoengine/ui/world` panels require native WebGPU or the full compatibility layer and refuse the small preview during setup; `@margoengine/ui/world-gl` draws them on the preview too. Screen UI has a real preview route.
- A world panel is drawn with depth test and no depth write, so it does not hide transparent effects drawn after it; one texture and one pair of glyph atlases per panel. A `CurvedPanel` (`@margoengine/ui/curved`) is a tessellated cylinder or sphere patch; its rays hit the analytic surface.
- Shaping is the browser's, one word at a time: a run never crosses a space, so no join or ligature forms across
  words. Only labels and wrapped text follow the text direction: toggles, slider values, list details and rows of
  widgets keep left-to-right placement (no mirrored layout).
- Markup is a subset of XML: no DOCTYPE, CDATA or namespaces, and only the five named character references. Style
  sheets have no pseudo-classes, attribute selectors, `+` or `~`, `@` rules or `!important`, and do not restyle a
  screen after it is built.
- A `VirtualList` has one row height; rows of different heights need a `List`.
- A wrapping row breaks lines by its children's base sizes, so a child that would grow
  never pulls the next one up; columns do not wrap, and lines always stack down from the top (no `align-content`).

## Preview tier contract

The small `@margoengine/webgl2-compat/preview` renderer reports `backend: 'webgl2'` and has no GPU device. GPU-only attachments throw a linked `MargoError` with code `unsupported` before allocating resources. Native WebGPU and the full WebGL2 compatibility layer both report `backend: 'webgpu'`. Use [`autoEngine` with `loadCompat`](../webgl2-compat/README.md#automatic-escalation) during scene setup to select a complete tier automatically.

Screen `UiRenderer` keeps its real preview renderer. `WorldPanels` requires a complete tier.

`GlWorldPanels` (`@margoengine/ui/world-gl`) is a reviewed preview route in `scripts/check-preview-contract.mjs` (2026-11-10, 2 `backend` tests): on the small WebGL2 preview it draws world panels with raw WebGL2, on WebGPU it defers to `WorldPanels`. Pixel evidence: `tests/world-gl-browser.js`, run by `npm run test:browser:world-gl` (8 checks each for plane, cylinder and sphere on the preview, 7 each on WebGPU, also under `MARGO_COMPAT=1`). Unit evidence: `tests/world-gl.test.js`. No behaviour changed; the missing row kept `npm run verify` red.

## Film time

`UiRenderer.advanceTime(delta)` runs `ui.update(delta)` (transitions, toasts, tooltips, the caret blink) without drawing; the frame update runs it, so `seek` from `@margoengine/cutscene/seek` replays the overlay's timing.
