# yacube

A portfolio site shaped as a 3D cube. Each face is a section of work, and each tile on a face is a project. Drag the cube or use the arrow keys to turn it, and click a tile to open the project.

It rebuilds iCube v0.2, a 2010 Flash interface experiment, in [three.js](https://threejs.org/). It is a static site with no build step and no server code, so it runs on GitHub Pages as is.

## Views

- **Cube**: sections on the outer faces of a 3×3 cube.
- **Room**: sections on the inner walls of a room, steered with a small cube in the corner.

Visitors switch with the buttons next to the name, and the choice is remembered. `?view=cube` or `?view=room` in the address overrides it, and `site.view` in `content.json` sets the default on wide screens. Phones and windows up to 820px wide start with the cube.

Without WebGL the page falls back to the side panel and the project drawer, which hold the same content.

## Run locally

The page loads `content.json` with `fetch` and uses ES modules, so it has to be served over HTTP; opening `index.html` as a file does not work. Any static server will do:

```sh
python -m http.server 8000
# or: npx serve .
```

Then open http://localhost:8000.

## Files

| Path | What it is |
| --- | --- |
| `index.html` | Page shell and the import map for three.js |
| `content.json` | All site text: sections and projects |
| `style.css` | Page styles |
| `js/app.js` | Loads the content, renders the side panel and project drawer, handles routing and keys |
| `js/scene.js` | The three.js scene for both views |
| `js/tiles.js` | Draws the tile textures |
| `admin/` | Browser editor for `content.json` (see below) |
| `vendor/three/` | three.js r187, vendored so the site needs no CDN |
| `.nojekyll` | Tells GitHub Pages to serve the files as they are |

## Content

Everything on the site comes from `content.json`:

```jsonc
{
  "site": {
    "name": "tgmf",                 // next to the logo
    "title": "…",                   // browser tab title on the start view
    "tagline": "…",
    "intro": "…",                   // side panel text before a section is picked
    "view": "cube"                  // default view: "cube" or "room"
  },
  "sections": [                     // exactly six: one per face
    {
      "id": "websites",             // used in links: #/websites
      "title": "Websites",
      "color": "#ff5d5d",
      "blurb": "…",
      "projects": [
        {
          "id": "bncb",             // used in links: #/websites/bncb
          "title": "bncb.ru",
          "kicker": "Business club", // small label on the tile; keep it short, it does not wrap
          "summary": "…",           // one or two sentences
          "description": "…",       // optional; blank lines separate paragraphs
          "tags": ["Next.js 15", "…"],
          "image": "media/….jpg",   // optional; shown on the tile and in the drawer
          "links": [{ "label": "Visit bncb.ru", "url": "https://bncb.ru" }]
        }
      ]
    }
  ]
}
```

- Section order sets the face: front, right, top, back, left, bottom.
- A face has eight project tiles around the section title. A section with more than eight projects shows the first seven and a "+N more" tile; all of them appear in the side list.
- IDs may use only `a–z`, `0–9` and single dashes, and must be unique within their list.
- The first link is the main button in the drawer.
- `"direct": true` on a project makes its tile and side-list entry open the first link in a new tab, without the drawer. Contacts use it.

## Admin

`/admin/` edits `content.json` in the browser and commits it straight to the GitHub repository through the GitHub API, so it works on GitHub Pages without a server. Uploaded images are committed to `media/`.

It needs a fine-grained GitHub token with **Contents: Read and write** on this repository only. The sign-in screen explains how to make one. The token stays in the browser and is sent only to `api.github.com`.

Each save is a commit. GitHub Pages republishes the site, usually within a minute or two.

## Deploy

Push to GitHub and turn on Pages for the branch (Settings → Pages → Deploy from a branch → `main`, root). No build is needed.

## Licence

three.js is MIT-licensed; see `vendor/three/LICENSE`.
