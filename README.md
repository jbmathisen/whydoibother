# Why do I bother

Draw lines, bend gradients. Every line you draw restarts the gradient wherever it crosses, which turns a few strokes into dunes, moons and folded paper.

**[Try it at namepending.se/tools/wdib](https://namepending.se/tools/wdib/)**

[![A preview of the walkthrough: lines restart a gradient, then a marble head is drawn in gradients, moves and changes colour](docs/walkthrough.webp)](https://cdn.jsdelivr.net/gh/jbmathisen/whydoibother@c366462/docs/walkthrough.mp4)

[Watch the 30-second walkthrough with sound](https://cdn.jsdelivr.net/gh/jbmathisen/whydoibother@c366462/docs/walkthrough.mp4)

## Credit

Idea and original build: **Anatolii Grashchenko**, who made [Gradientor](https://gradientor.afterimage.cc/). I'm merely responding to the social media comments.

This version is written from scratch and shares no code with the original.

The core idea is all Anatolii's: draw a line and the gradient starts over. Freehand drawing, slant, grain, overprint, SVG plotting and riso export were in Gradientor first. What this version adds:

- **Portraits** from a photo
- **Motion** that loops, with video export
- **Editing:** move, scale, rotate or delete a line after drawing it
- **More ways to run the gradient:** rays, folds, repeats and symmetry
- **Up to 8 colours**, placed anywhere along the gradient
- **Links** that hold the whole project

## What it does

- **Draw:** freehand, lines, ellipses, rectangles and text. Or trace an SVG or a photo.
- **Edit:** move, scale, rotate or delete any line later. Undo covers everything.
- **Colour:** the gradient sits beside the picture as an ink strip, with up to 8 movable colours. Palettes, symmetry and direction preview on your own artwork. Colours are blended in OKLab so midtones stay clean. Vivid and classic RGB blends too.
- **Shape:** straight gradients or rays from a point. Restart or fold at each line. Repeats, steps, balance and symmetry.
- **Print:** grain, overprinted inks with misregistration, and riso export with one greyscale plate per colour.
- **Move:** flow, wobble and sway, all looping seamlessly, exported as video.
- **Share:** the link holds the whole project. Nothing is uploaded, and there is no server.

## Portraits

Press P, then pick a marble bust or your own photo. The tool cuts the head from a plain backdrop, melts the photo down to a few levels of light and shadow, and draws from those shapes: gradients run between the levels (Contours), restart at their borders (Planes), fill them with one ink each (Flat), or ride over them as lines (Lines). Your own drawing carries on behind the head.

Photos are not uploaded. A saved project contains the photo, and a shared link contains a small copy of it.

The sample busts are CC0 photographs from the Cleveland Museum of Art and The Met; see [the credits](busts/CREDITS.md).

The idea of reading highs and lows comes from [Etchr](https://namepending.se/tools/etchr/).

## Run it

You need [Node.js](https://nodejs.org) 20 or later. There is nothing to install.

```
npm start
```

Then open http://localhost:4173. Run the tests with `npm test`.

It is a static site, so any web host can serve the folder as it is. The browser needs WebGL2.

## Shortcuts

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| V | Select | S | Surprise me |
| D | Draw | C | Shuffle colours |
| L | Line | Space | Play or stop |
| O | Ellipse | Delete | Remove selected line |
| R | Rectangle | Ctrl+Z | Undo |
| T | Text | Ctrl+Shift+Z | Redo |
| I | Trace a file | P | Portrait from a photo |
| | | Shift | Constrain while dragging |

## How it works

1. `src/geometry.js` cuts the canvas into scanlines, or rays, and finds where your lines cross each one. It stores the sorted positions and slopes in a texture.
2. The shader in `src/renderer.js` looks up the two crossings around each pixel and stretches the gradient between them. The stored slope keeps edges sharp at any export size.
3. `src/tone.js` reads a photo's tones and works out, for any palette, how far to bend each band to match them.
4. `src/trace.js` turns text and images into outlines with marching squares, so they behave like any other line.
