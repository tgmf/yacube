import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { BG, mix, roundedSquare, tileSpecs, tileTexture, wallTexture, shadowTexture, stickerTexture } from './tiles.js';

const PITCH = 1.08;        // distance between cubelet centres (cubelet size is 1)
const TILE = 0.84;         // edge of a tile on a cubelet face
const DRAG_SPEED = 0.007;  // radians per dragged pixel

// Cube view: the cube fills the stage.
const FIT_RADIUS = 2.45;   // world radius kept inside the stage
const FIT_FILL = 0.8;      // share of the stage's shorter side the cube may fill
const NARROW = matchMedia('(max-width: 820px)'); // phones: the facing side spans the stage's width
const NARROW_FILL = 0.94;  // share of the stage's width the facing side fills on phones

// Room view: you stand inside a big cube whose inner walls are the sections.
const ROOM = 10;           // half the room's edge
const FRAME = 4;           // edge of a picture on a wall
const FRAME_GAP = 5;       // distance between picture centres
const NAV_SHARE = 0.48;    // nav cube size as a share of the stage's shorter side
const NAV_EXTENT = 5;      // world size that must fit the nav cube space: its 3.24 face, or about 5 when seen corner-on
const NAV_MARGIN = 40;     // px between the nav cube's outline and the stage's right and bottom edges
const NAV_MAX_LAG = 0.16;  // radians the nav cube may fall behind, so it never leaves the screen

// The project whose page turns the cube into a puzzle to solve (see setRubik).
const RUBIK = 'rubik';
const SCRAMBLE = 20;        // random twists when the puzzle starts
const SCRAMBLE_TIME = 0.09; // seconds per scrambling twist
const RELEASE_TIME = 0.18;  // seconds for a dragged layer to click into place
const UNDO_TIME = 0.08;     // seconds per twist when an unsolved puzzle puts itself back
const UNDO_MAX = 3;         // seconds that may take at most: a long record goes quicker
const RUBIK_ZOOM = 1.2;     // the puzzle is drawn this much bigger (not on phones, where the cube already spans the width)

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const AX = V(1, 0, 0);
const AY = V(0, 1, 0);
const AZ = V(0, 0, 1);
const TAU = Math.PI * 2;
const rot = (axis, angle) => new THREE.Quaternion().setFromAxisAngle(axis, angle);
const damp = (rate, dt) => 1 - Math.exp(-rate * dt);

// Cube faces, in the order sections are assigned to them. n is the outward
// normal; r and u are the tiles' right and up when the face is turned to the
// viewer. q is the cube orientation that turns the face to the viewer upright.
// Inside the room the wall in direction n is seen from behind, so its
// pictures run along -r: `inside` is that wall's basis (and the camera's when
// facing it).
const FACES = [
  { n: V(0, 0, 1), r: V(1, 0, 0), u: V(0, 1, 0) },   // front
  { n: V(1, 0, 0), r: V(0, 0, -1), u: V(0, 1, 0) },  // right
  { n: V(0, 1, 0), r: V(1, 0, 0), u: V(0, 0, -1) },  // top
  { n: V(0, 0, -1), r: V(-1, 0, 0), u: V(0, 1, 0) }, // back
  { n: V(-1, 0, 0), r: V(0, 0, 1), u: V(0, 1, 0) },  // left
  { n: V(0, -1, 0), r: V(1, 0, 0), u: V(0, 0, 1) },  // bottom
];
for (const f of FACES) {
  f.basis = new THREE.Matrix4().makeBasis(f.r, f.u, f.n);
  f.q = new THREE.Quaternion().setFromRotationMatrix(f.basis).invert();
  f.inside = new THREE.Matrix4().makeBasis(f.r.clone().negate(), f.u, f.n.clone().negate());
  // Every orientation that shows this face: upright, and rolled by quarter turns.
  f.rolls = [0, 1, 2, 3].map((m) => rot(AZ, (m * Math.PI) / 2).multiply(f.q));
}
/** The orientation showing face f that is closest to q, so the cube never flips to stand a face upright. */
const nearestRoll = (f, q) =>
  FACES[f].rolls.reduce((a, b) => (Math.abs(b.dot(q)) > Math.abs(a.dot(q)) ? b : a));
// Three-quarter view showing front, right and top, like the old iCube logo.
const HOME_Q = rot(AX, 0.5).multiply(rot(AY, -Math.PI / 4));
// The room camera is the cube's turn seen from inside: camera = cube⁻¹ · FLIP.
// So whichever face the nav cube shows you is the wall you are looking at.
const FLIP = rot(AY, Math.PI);

const renderers = new WeakMap(); // one renderer per canvas, kept across view switches

/**
 * Draws the site in `canvas`, centred in `stage`'s box.
 * mode 'cube': the sections are the faces of a cube.
 * mode 'room': the sections are the inner walls of a room, and a small copy
 * of the cube in the corner steers the camera.
 * Callbacks: onSnap(sectionIndex|null) after the user turns the view,
 * onTileClick(tileData), onHover(tileData|null), onSolve() when the visitor solves the puzzle.
 */
export function createScene(canvas, stage, sections, { onSnap, onTileClick, onHover, onSolve }, { mode = 'cube' } = {}) {
  const room = mode === 'room';
  let renderer = renderers.get(canvas);
  if (!renderer) {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.autoClear = false;
    renderer.setClearColor(BG);
    renderers.set(canvas, renderer);
  }
  const aniso = renderer.capabilities.getMaxAnisotropy();
  const events = new AbortController();
  const on = (target, type, fn) => target.addEventListener(type, fn, { signal: events.signal });

  const world = new THREE.Scene();   // room or floor
  const overlay = new THREE.Scene(); // the cube, drawn last so walls never cut through it
  const camera = new THREE.PerspectiveCamera(room ? 60 : 30, 1, 0.1, 300);
  // In the room the cube is drawn through its own narrow lens, so the wide
  // room lens doesn't stretch it at the screen's edge.
  const cubeCamera = room ? new THREE.PerspectiveCamera(30, 1, 0.1, 100) : camera;
  overlay.add(cubeCamera);
  overlay.add(new THREE.HemisphereLight(0xdfe6ff, 0x0b0d12, 1.6));
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  key.position.set(5, 8, 10);
  cubeCamera.add(key, key.target); // lit from the viewer's upper right, wherever the camera turns
  key.target.position.set(0, 0, -10);

  if (!room) {
    world.fog = new THREE.Fog(BG, 10, 50); // re-ranged around the cube every frame
    // The floor of the room the original cube floated in, fading into the fog.
    const grid = new THREE.GridHelper(160, 80, 0x2a3040, 0x1d222d);
    grid.position.y = -4.2;
    world.add(grid);
  }

  /* ---------- the cube ---------- */

  const pivot = new THREE.Group();
  overlay.add(pivot);
  const cubeletGeo = new RoundedBoxGeometry(1, 1, 1, 4, 0.09);
  const cubeletMat = new THREE.MeshStandardMaterial({ color: 0x161a22, roughness: 0.42, metalness: 0.15 });
  const tileGeo = roundedSquare(TILE, 0.07);
  const specs = sections.map(tileSpecs);
  const maps = specs.map((list) => list.map((spec) => tileTexture(spec, aniso))); // shared by tiles and wall pictures
  const cubelets = [];
  const tiles = [];
  const faceTiles = []; // room view: each tile with the content it owns and what it shows now (see the wall picker)
  // Room walls turn their pictures by quarter turns so they read upright
  // however the view landed. Each wall's frame: U up, V towards the viewer.
  const surfaces = [];
  // The puzzle: every tile shows a plain sticker in its own face's colour (see setRubik).
  const stickerMaps = sections.map((s) => stickerTexture(s.color));
  const stickers = []; // { tile, map, saved }

  for (let i = -1; i <= 1; i++)
    for (let j = -1; j <= 1; j++)
      for (let k = -1; k <= 1; k++) {
        const p = V(i, j, k);
        const cubelet = new THREE.Mesh(cubeletGeo, cubeletMat);
        const home = p.clone().multiplyScalar(PITCH);
        Object.assign(cubelet.userData, {
          p,
          home,
          grid: new THREE.Quaternion(),  // its turn from twists made so far
          shown: new THREE.Quaternion(), // its turn as drawn, behind `grid` while twists play
          local: home.clone(),
          lag: V(0, 0, 0),                  // room view: how far this cubelet trails the cube
          lagRate: 7 + Math.random() * 5,
          delay: reduceMotion ? -1 : 0.15 + Math.random() * 0.55,
          from: home.clone().multiplyScalar(3 + Math.random() * 2)
            .add(V(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(6)),
          fromQ: new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.random() * 6, Math.random() * 6, Math.random() * 6)),
        });
        if (!reduceMotion) cubelet.quaternion.copy(cubelet.userData.fromQ);
        pivot.add(cubelet);
        cubelets.push(cubelet);

        FACES.forEach((face, f) => {
          if (p.dot(face.n) !== 1 || !specs[f]) return;
          const slot = (1 - p.dot(face.u)) * 3 + (p.dot(face.r) + 1);
          const tile = new THREE.Mesh(tileGeo, new THREE.MeshBasicMaterial({ map: maps[f][slot], toneMapped: false }));
          tile.quaternion.setFromRotationMatrix(face.basis);
          tile.userData = { ...specs[f][slot], tile: true, n: face.n, lift: 0, bright: 0.88 };
          cubelet.add(tile);
          tiles.push(tile);
          stickers.push({ tile, map: stickerMaps[f], saved: null });
          if (room) {
            const own = { spec: specs[f][slot], map: maps[f][slot] };
            faceTiles.push({ tile, f, slot, own, shown: own });
          }
        });
      }

  /* ---------- the room ---------- */

  const frames = []; // pictures on the walls
  if (room) {
    const wallGeo = new THREE.PlaneGeometry(ROOM * 2, ROOM * 2);
    const picGeo = roundedSquare(FRAME, 0.18);
    const backGeo = roundedSquare(FRAME + 0.3, 0.26);
    const shadowGeo = new THREE.PlaneGeometry(FRAME * 1.7, FRAME * 1.7);
    const shadowMat = new THREE.MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false });
    FACES.forEach((face, f) => {
      const section = sections[f];
      const wall = new THREE.Mesh(wallGeo, new THREE.MeshBasicMaterial({ map: wallTexture(section?.color ?? '#555555', aniso) }));
      wall.position.copy(face.n).multiplyScalar(ROOM);
      wall.quaternion.setFromRotationMatrix(face.inside);
      world.add(wall);
      if (!section) return;
      // The pictures hang on a layer that turns about the wall's centre.
      const layer = new THREE.Group();
      world.add(layer);
      surfaces.push({ f, U: face.u, V: face.n.clone().negate(), angle: 0, goal: 0, layer });
      specs[f].forEach((spec, slot) => {
        if (spec.kind === 'empty') return;
        // Same 3×3 layout as the cube face, as seen from inside.
        const col = (slot % 3) - 1, row = 1 - Math.floor(slot / 3);
        const holder = new THREE.Group();
        holder.quaternion.copy(wall.quaternion);
        const base = face.n.clone().multiplyScalar(ROOM)
          .addScaledVector(face.r, -col * FRAME_GAP).addScaledVector(face.u, row * FRAME_GAP);
        holder.position.copy(base);
        const shadow = new THREE.Mesh(shadowGeo, shadowMat);
        shadow.position.set(0.15, -0.35, 0.02);
        const back = new THREE.Mesh(backGeo, new THREE.MeshBasicMaterial({ color: mix(spec.color, BG, 0.78) }));
        back.position.z = 0.12;
        const pic = new THREE.Mesh(picGeo, new THREE.MeshBasicMaterial({ map: maps[f][slot], toneMapped: false }));
        pic.position.z = 0.16;
        pic.userData = { ...spec, tile: true, holder, base, n: face.n, lift: 0, bright: 0.88 };
        holder.add(shadow, back, pic);
        layer.add(holder);
        frames.push(pic);
      });
    });
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(ROOM * 2, ROOM * 2, ROOM * 2)),
      new THREE.LineBasicMaterial({ color: 0x2b3140 }),
    );
    edges.scale.setScalar(0.998);
    world.add(edges);
  }

  /* ---------- the wall picker (room view) ---------- */

  // In the room the nav cube's facing side lists the walls instead of repeating
  // the wall in front of you: the walls above, below, left and right of the
  // view on the tiles that way (clicking one does what that arrow key does),
  // the wall behind you in a corner, and in the centre the way back. With a
  // project open, or while the cube turns, it shows its own items again.
  // The view's right is the cube's left (see FLIP), hence the -x below.
  const PICK_DIRS = [[1, 0, 1], [3, -1, 0], [5, 1, 0], [7, 0, -1]]; // slot, screen right, screen up
  const BEHIND = 8; // slot for the wall behind
  const pickSpec = (g, kind) => ({ spec: { ...specs[g][4], kind, pick: true }, map: maps[g][4] });
  const wallPick = room ? specs.map((_, g) => pickSpec(g, 'title')) : [];
  const backPick = room ? specs.map((_, g) => pickSpec(g, 'back')) : [];
  const blanks = room ? sections.map((s, g) => {
    const spec = { kind: 'empty', section: g, color: s.color };
    return { spec, map: tileTexture(spec, aniso) };
  }) : [];

  /** What each screen slot of face f shows on the picker, with the cube turned by q.
   * `start`: the first view, where the centre is the front wall rather than the way back. */
  function pickerLayout(f, q, start) {
    const toCube = q.clone().invert();
    const wallAt = (x, y, z) => FACES.findIndex((F) => F.n.dot(V(x, y, z).applyQuaternion(toCube)) > 0.5);
    const layout = Array(9).fill(blanks[f]);
    for (const [slot, x, y] of PICK_DIRS) layout[slot] = wallPick[wallAt(-x, y, 0)] ?? blanks[f];
    layout[BEHIND] = wallPick[wallAt(0, 0, -1)] ?? blanks[f];
    layout[4] = start ? wallPick[f] : backPick[f];
    return layout;
  }

  function show(e, content) {
    const { n, lift, bright } = e.tile.userData;
    e.tile.userData = { ...content.spec, tile: true, n, lift, bright };
    e.tile.material.map = content.map;
    e.shown = content;
  }

  // Until the first input the nav cube ignores the camera: it faces the viewer,
  // the front side listing every wall, while the camera looks into a corner.
  let detached = room;
  if (room) {
    const layout = pickerLayout(0, new THREE.Quaternion(), true);
    for (const e of faceTiles) if (e.f === 0) show(e, layout[e.slot]);
  }

  /** The first input: the nav cube turns to match the camera from now on. */
  function attach() {
    if (!detached) return;
    detached = false;
    // Sent somewhere before the first frame (a link to a section): no solve to watch.
    if (!navPlaced) for (const e of faceTiles) if (e.shown !== e.own) show(e, e.own);
  }

  // When a tile may change its picture. New pictures come only by a twist, or where
  // they can't be seen: a tile a twist has just turned more than 60° from the viewer
  // (SIDEWAYS), or one facing away. Going back to its own picture, more than 60° away
  // will do: so the face just left changes as it turns aside, and the cube turning to
  // a side face you can see doesn't change that face, which gets a mock solve instead.
  const SIDEWAYS = 0.5; // cosine of 60°
  const tileNormal = V(0, 0, 0), toViewer = V(0, 0, 0);
  /** Whether a tile is turned from the viewer by more than the angle whose cosine is `limit`.
   * (Room view: the cube's camera sits at the origin.) */
  function hidden(tile, limit) {
    tileNormal.setFromMatrixColumn(tile.matrixWorld, 2);
    toViewer.setFromMatrixPosition(tile.matrixWorld).negate().normalize();
    return tileNormal.dot(toViewer) < limit;
  }

  /** The viewer's direction from the nav cube, in the cube's own terms. */
  const cubeView = () => pivot.position.clone().negate().normalize().applyQuaternion(navQ.clone().invert());

  /** After twist m has played: mark its layer's tiles that it left turned more than 60° away (see updatePicker). */
  function markTurned(m) {
    const view = cubeView();
    for (const e of faceTiles) {
      const { home, shown } = e.tile.parent.userData;
      if (inLayer(home.clone().applyQuaternion(shown), m) && FACES[e.f].n.clone().applyQuaternion(shown).dot(view) < SIDEWAYS)
        e.turned = true;
    }
  }

  // Mock solves. The face that changes plays the last layer (U, the yellow top) of
  // a beginner's-method solve: U turns spin it in place, R, L and F turns send its
  // rows and columns round the sides, where its tiles change unseen. A solve is one
  // or two of these, each after a random U turn, mirrored half the time (righty ↔
  // lefty) and with a random side as the front; then it is undone, so the moves
  // cancel out.
  const ALGS = [
    "R U R' U'",                 // righty trigger
    "R U R' U' R U R' U'",       // twice
    "U R U' R' U' F' U F",       // middle layer edge, inserted right
    "F R U R' U' F'",            // yellow cross
    "R U R' U R U2 R'",          // Sune: yellow corners
    "U R U' L' U R' U' L",       // cycle the top corners
  ];
  const SETUPS = ['', 'U', "U'", 'U2'];
  const MIRROR = { R: 'L', L: 'R' };
  const anyOf = (list) => list[Math.floor(Math.random() * list.length)];

  /** An algorithm as twists ({ f, a }), with `dirs` giving each letter's side, mirrored if `mirror`. */
  function parseAlg(alg, mirror, dirs) {
    return alg.split(' ').filter(Boolean).map((t) => {
      const letter = mirror ? MIRROR[t[0]] ?? t[0] : t[0];
      const turns = t[1] === '2' ? 2 : (t[1] === "'") !== mirror ? -1 : 1;
      // A clockwise turn, seen from outside, is a negative turn about the side's outward normal.
      return { f: FACES.findIndex((F) => F.n.dot(dirs[letter]) > 0.5), a: (-turns * Math.PI) / 2 };
    });
  }

  /** Whether playing `list` lets each of the tiles `need` change (by the rules above, seen from `view`) at some point. */
  function coversTiles(need, list, view) {
    const left = need.map((e) => {
      const { home, grid } = e.tile.parent.userData;
      return { p: home.clone().applyQuaternion(grid), n: FACES[e.f].n.clone().applyQuaternion(grid), back: e.want === e.own };
    });
    for (const m of list) {
      const axis = FACES[m.f].n, q = rot(axis, m.a);
      for (let i = left.length - 1; i >= 0; i--) {
        const t = left[i], turned = t.p.dot(axis) > 0.5;
        if (turned) { t.p.applyQuaternion(q); t.n.applyQuaternion(q); }
        if (t.n.dot(view) < (turned || t.back ? SIDEWAYS : 0)) left.splice(i, 1);
      }
      if (!left.length) return true;
    }
    return false;
  }

  /** One of ALGS as twists, for face x as U: random U turn first, mirror and front. */
  function randomAlg(x) {
    const u = FACES[x].n;
    const f = anyOf(FACES.filter((F) => Math.abs(F.n.dot(u)) < 0.5)).n;
    const r = V(0, 0, 0).crossVectors(u, f);
    const dirs = { U: u, D: u.clone().negate(), F: f, B: f.clone().negate(), R: r, L: r.clone().negate() };
    return parseAlg(`${anyOf(SETUPS)} ${anyOf(ALGS)}`, Math.random() < 0.5, dirs);
  }

  /** Back-to-back turns of one layer as one: U U is U2, U' U is nothing. */
  function mergeTurns(list) {
    const out = [];
    for (const m of list) {
      const last = out.at(-1);
      if (last?.f !== m.f) out.push({ ...m });
      else if (Math.abs((last.a = wrap(last.a + m.a))) < 1e-6) out.pop();
    }
    return out;
  }

  /** Twists for a mock solve of face x that take the tiles `need` out of sight (seen from `view`):
   * there and back, so they cancel out. One algorithm rarely takes a whole face out of sight,
   * so this tries a few dozen of one or two, and picks one of those that do, among the shorter ones. */
  function mockSolve(x, need, view) {
    const found = [];
    let list = [];
    for (let i = 0; i < 40; i++) {
      const there = mergeTurns([...randomAlg(x), ...(i % 4 ? randomAlg(x) : [])]);
      list = [...there, ...[...there].reverse().map((m) => ({ f: m.f, a: -m.a }))];
      if (coversTiles(need, list, view)) found.push(list);
    }
    if (!found.length) return list; // a tile still in sight at the end just changes there
    const shortest = Math.min(...found.map((l) => l.length));
    return anyOf(found.filter((l) => l.length <= shortest + 4));
  }

  let solving = null; // the face a mock solve is changing, if any

  /** Give each tile what it should show now, as soon as the rules above let it: so the
   * face turned to may start changing on the way there, during the twists that settle
   * it; whatever of it is still in sight then gets a mock solve (see mockSolve). */
  function updatePicker() {
    const still = !drag && baseQ.angleTo(targetQ) < 0.1 && !queue.length;
    // The picker's face: the one turned to, or the front before the first input. Its layout
    // holds once that face is settled, in order and upright, so each tile's slot is its place on screen.
    const f = detached ? 0 : focusProject ? null : active;
    const layout = f === null ? null : pickerLayout(f, detached ? new THREE.Quaternion() : targetQ, detached);
    const need = [];
    for (const e of faceTiles) {
      const want = (e.want = e.f === f ? layout[e.slot] : e.own);
      const turned = e.turned;
      e.turned = false;
      if (want === e.shown) continue;
      // Change now: the same picture (the centre), turned or facing away (see above), a solve
      // that is over, or going back to its own on a scrambled face, where no mock solve can take it away.
      if (want.map === e.shown.map || reduceMotion || turned || hidden(e.tile, want === e.own ? SIDEWAYS : 0)
        || (solving === e.f && !queue.length) || (still && want === e.own && faceTurn(e.f) === null)) show(e, want);
      else need.push(e);
    }
    if (!queue.length) solving = null;
    if (!need.length || solving !== null || !still) return;
    // Other faces first: settling the picker's face waits for them, and takes some of its own tiles out of sight.
    const x = (need.find((e) => e.f !== f) ?? need[0]).f;
    if (faceTurn(x) === null || (x === f && unsettled)) return;
    solving = x;
    for (const m of mockSolve(x, need.filter((e) => e.f === x), cubeView())) queue.push({ ...m, k: 0 });
  }

  /* ---------- state ---------- */

  const baseQ = (reduceMotion ? HOME_Q : rot(AY, -2.2).multiply(HOME_Q)).clone();
  const targetQ = HOME_Q.clone();
  const displayQ = new THREE.Quaternion();
  let active = null;
  let focusProject = null;
  let hovered = null;
  let drag = null;
  let wobble = 0;
  let navPlaced = false;
  const navQ = rot(AY, -2.2); // room view: the nav cube's turn as drawn; matches displayQ once attached
  const tmpQ = new THREE.Quaternion();
  let synced = false;         // navQ has caught up with displayQ since the first input
  const navEdge = new THREE.Vector2(); // px from the nav cube's centre to its outline's right and bottom
  const tilt = { x: 0, y: 0 };
  const pointer = { ndc: new THREE.Vector2(), inside: false, mouse: true };
  const raycaster = new THREE.Raycaster();

  function snapTo(q) {
    let best = 0, bestZ = -Infinity;
    FACES.forEach((f, i) => {
      const z = f.n.clone().applyQuaternion(q).z;
      if (z > bestZ) { bestZ = z; best = i; }
    });
    active = sections[best] ? best : null;
    targetQ.copy(active === null ? HOME_Q : nearestRoll(best, q));
    turnContent();
    onSnap(active);
  }

  /** Screen up, in cube coordinates, once the cube has turned to where it is going. */
  const screenUp = () => AY.clone().applyQuaternion(targetQ.clone().invert());

  /** Turn the facing section's content upright on screen; on the home view, every face's.
   * Walls turn now; the cube twists once it comes to rest (see playTwists). */
  function turnContent() {
    if (active === null) FACES.forEach((face, f) => turnWall(f, face.u));
    else turnWall(active, screenUp());
    unsettled = true;
  }

  /** Angle about face f's normal that turns its up to `up` (one of the face's ±r, ±u). */
  const turnTo = (U, N, up) => Math.atan2(V(0, 0, 0).crossVectors(U, up).dot(N), U.dot(up));
  const wrap = (a) => a - TAU * Math.round(a / TAU);

  /** Give wall f's pictures their top towards `up`. */
  function turnWall(f, up) {
    for (const s of surfaces) {
      if (s.f !== f) continue;
      s.goal += wrap(turnTo(s.U, s.V, up) - s.goal);
      if (reduceMotion) s.angle = s.goal;
    }
  }

  /* ---------- the cube as a puzzle ---------- */

  // Twists are real and stay: a twist carries rows of the neighbouring faces
  // round with it. Arriving at a face undoes the latest twists until that face
  // is in order again, then twists it upright; the home view undoes them all.
  // A twist turns the layer at face f, or with `mid` the middle slice parallel to it (the puzzle only).
  const moves = []; // twists made and not undone, oldest first: { f, a, mid }
  const queue = []; // twists still to play on screen: { f, a, k, mid, from, time }; `from` is the angle it starts at
  let unsettled = false; // the cube has been sent somewhere and has not yet put its twists right there
  const TWIST_TIME = 0.5; // seconds for one twist; quicker when several are waiting
  const SOLVE_TIME = 0.07; // room view: seconds for any quarter turn, at a solve's pace (see mockSolve)
  const ease = (k) => (k < 0.5 ? 4 * k ** 3 : 1 - (2 - 2 * k) ** 3 / 2);
  const gridM = new THREE.Matrix4();

  /** Whether a cubelet at `pos` (grid units) is in the layer twist m turns. */
  function inLayer(pos, { f, mid }) {
    const d = pos.dot(FACES[f].n);
    return mid ? Math.abs(d) < 0.5 : d > 0.5;
  }

  /** Twist the layer at face f (the middle slice if `mid`) by `a` in cubelets' `grid` (decided) or `shown` (drawn) turns. */
  function turnLayer(key, f, a, mid) {
    const q = rot(FACES[f].n, a);
    for (const c of cubelets) {
      const d = c.userData;
      if (!inLayer(d.home.clone().applyQuaternion(d[key]), { f, mid })) continue;
      // Kept to exact quarter turns, so rounding errors never build up.
      gridM.makeRotationFromQuaternion(d[key].premultiply(q));
      gridM.elements.forEach((v, i) => (gridM.elements[i] = Math.round(v)));
      d[key].setFromRotationMatrix(gridM);
    }
  }

  /** Decide a twist and queue it to play; `play` may give it `mid`, `from` and `time`. */
  function twist(f, a, play = {}) {
    turnLayer('grid', f, a, play.mid);
    queue.push({ f, a, k: 0, ...play });
  }

  /** Note a twist in `moves`, merged with the one before when it turns the same layer. */
  function record(f, a, mid) {
    const last = moves.at(-1);
    if (last?.f !== f || !last.mid !== !mid) moves.push({ f, a, mid });
    else if (Math.abs((last.a = wrap(last.a + a))) < 1e-6) moves.pop();
  }

  function makeMove(f, a, play = {}) {
    a = wrap(a);
    if (Math.abs(a) < 1e-6) return;
    twist(f, a, play);
    record(f, a, play.mid);
  }

  function undoMove(time) {
    const { f, a, mid } = moves.pop();
    twist(f, -a, { mid, time });
  }

  /** How far face f is turned when its nine tiles are in order (all turned alike), else null. */
  function faceTurn(f) {
    const face = FACES[f];
    const own = cubelets.filter((c) => c.userData.p.dot(face.n) === 1); // the cubelets carrying its tiles
    const g = own.find((c) => c.userData.p.equals(face.n)).userData.grid; // its centre's turn
    if (own.some((c) => Math.abs(c.userData.grid.dot(g)) < 0.999)) return null;
    return turnTo(face.u, face.n, face.u.clone().applyQuaternion(g));
  }

  /** Put face f in order, then twist it so its top is towards `up`. */
  function settle(f, up) {
    while (moves.length && faceTurn(f) === null) undoMove();
    makeMove(f, turnTo(FACES[f].u, FACES[f].n, up) - faceTurn(f));
  }

  /** Play queued twists one at a time, each once the cube has turned to where it is going.
   * Which twists are needed is decided only when the cube comes to rest with none left to
   * play, so faces it merely passes on the way (keys pressed quickly) cost no twists. */
  function playTwists(dt) {
    const resting = !drag && baseQ.angleTo(targetQ) < 0.1;
    // New twists wait for other faces' tiles to show their own again, so no picker gets left
    // on another face. The face settled on may carry its picker: settling puts it back in order.
    // The puzzle's twists are the visitor's to undo: nothing settles while it is one.
    if (unsettled && !rubik && resting && !queue.length && faceTiles.every((e) => e.shown === e.own || e.f === active)) {
      unsettled = false;
      if (active === null) while (moves.length) undoMove();
      else settle(active, screenUp());
    }
    const m = queue[0];
    if (!m || (m.k === 0 && !resting)) return;
    // In the room every twist goes at a solve's pace, so settling and a mock solve read as one solve.
    const time = m.time ?? (room ? SOLVE_TIME * (Math.abs(m.a) > 2 ? 1.5 : 1) : queue.length > 1 ? TWIST_TIME * 0.6 : TWIST_TIME);
    m.k = reduceMotion ? 1 : Math.min(m.k + dt / time, 1);
    if (m.k < 1) return;
    turnLayer('shown', m.f, m.a, m.mid);
    if (room && !rubik) markTurned(m);
    queue.shift();
    // Solved: the next visit gets a new scramble.
    if (rubik && !queue.length && moves.length && solvedTurn()) {
      restart();
      savePuzzle();
      onSolve();
    }
  }

  /** Show every queued twist done at once. */
  function finishTwists() {
    for (const m of queue.splice(0)) turnLayer('shown', m.f, m.a, m.mid);
  }

  /* ---------- the cube as a real puzzle (the RUBIK project) ---------- */

  // While the RUBIK project is open the cube shows plain stickers in its faces' colours and
  // starts scrambled. Dragging around it turns it freely (it no longer snaps to a section),
  // dragging across it twists the row or column under the pointer. In the room only the
  // nav cube turns; the camera stays on the project. Leaving puts the cube back.
  let rubik = false;
  const puzzleQ = new THREE.Quaternion(); // room view: the puzzle's turn, which navQ eases to

  function setRubik(on) {
    if (on === rubik) return;
    rubik = on;
    if (drag) drag = null; // a twist half dragged is dropped
    if (on) {
      for (const s of stickers) {
        s.saved = s.tile.material.map;
        s.tile.material.map = s.map;
      }
      // The visitor's unsolved puzzle from before, as they left it; else a new scramble.
      const kept = loadPuzzle();
      if (kept.length) {
        finishTwists();
        for (const c of cubelets) {
          c.userData.grid.identity();
          c.userData.shown.identity();
        }
        moves.length = 0;
        for (const m of kept) {
          turnLayer('grid', m.f, m.a, m.mid);
          turnLayer('shown', m.f, m.a, m.mid);
          record(m.f, m.a, m.mid);
        }
        return;
      }
      for (let i = 0, last = -1; i < SCRAMBLE; i++) {
        let f;
        do f = Math.floor(Math.random() * FACES.length); while (f === last);
        last = f;
        makeMove(f, (anyOf([1, -1, 2]) * Math.PI) / 2, { time: SCRAMBLE_TIME });
      }
      savePuzzle();
      return;
    }
    for (const s of stickers) s.tile.material.map = s.saved;
    // Solved: start the record afresh from here, else undo every twist, as a quick solve.
    finishTwists();
    if (solvedTurn()) restart();
    else {
      const time = Math.min(UNDO_TIME, UNDO_MAX / moves.length);
      while (moves.length) undoMove(time);
    }
  }

  /** On a solved cube, forget the twists that led there. Every cubelet is turned by the same R
   * (centres give or take a turn about their own axis, which stickers can't show): turn them
   * back and the whole cube by R instead, so nothing moves. Needs no twists left to play. */
  function restart() {
    const R = solvedTurn();
    for (const c of cubelets) {
      c.userData.grid.identity();
      c.userData.shown.identity();
    }
    moves.length = 0;
    if (room) {
      navQ.multiply(R);
      puzzleQ.multiply(R);
    } else {
      baseQ.multiply(R);
      targetQ.multiply(R);
    }
  }

  // The puzzle is kept in localStorage as the twists from a solved cube: [face, quarter turns, middle slice].
  function savePuzzle() {
    try {
      localStorage.setItem(RUBIK, JSON.stringify(moves.map((m) => [m.f, Math.round(m.a / (Math.PI / 2)), m.mid ? 1 : 0])));
    } catch { /* storage full or blocked: the puzzle just isn't kept */ }
  }

  function loadPuzzle() {
    try {
      const list = JSON.parse(localStorage.getItem(RUBIK)) ?? [];
      const ok = Array.isArray(list) && list.every((m) => Array.isArray(m) && FACES[m[0]] && Number.isInteger(m[1]) && Math.abs(m[1]) <= 2);
      return ok ? list.map(([f, q, mid]) => ({ f, a: (q * Math.PI) / 2, mid: !!mid })) : [];
    } catch {
      return [];
    }
  }

  /** If every face shows one colour, the turn all cubelets share, else null. */
  function solvedTurn() {
    const R = cubelets.find((c) => c.userData.p.lengthSq() === 3).userData.grid.clone();
    const ok = cubelets.every(({ userData: { p, grid } }) => {
      const k = p.lengthSq();
      if (k === 0) return true; // the core, never seen
      if (k === 1) return p.clone().applyQuaternion(grid).distanceTo(p.clone().applyQuaternion(R)) < 0.01;
      return Math.abs(grid.dot(R)) > 0.999;
    });
    return ok ? R : null;
  }

  /** The layer a drag that starts at `point` (world) and has moved dx, dy px turns:
   * the face under the point is found, then whichever of its two directions the drag
   * follows most on screen; the layer turns about the axis across both. */
  function grabLayer(point, dx, dy) {
    const p = pivot.worldToLocal(point.clone());
    const axes = [AX, AY, AZ];
    const i = [1, 2].reduce((a, b) => (Math.abs(p.getComponent(b)) > Math.abs(p.getComponent(a)) ? b : a), 0);
    const n = axes[i].clone().multiplyScalar(Math.sign(p.getComponent(i)));
    const toPx = (v) => {
      const s = v.clone().applyMatrix4(pivot.matrixWorld).project(cubeCamera);
      return new THREE.Vector2((s.x * view.w) / 2, (-s.y * view.h) / 2);
    };
    const at = toPx(p);
    let best = null;
    for (const t of axes) {
      if (t === axes[i]) continue;
      const s = toPx(p.clone().add(t)).sub(at); // where one unit along t goes on screen
      const along = Math.abs(dx * s.x + dy * s.y) / s.length();
      if (!best || along > best.along) best = { t, s, along };
    }
    // A positive turn about n × t carries the grabbed point along +t.
    const axis = V(0, 0, 0).crossVectors(n, best.t);
    const depth = Math.round(p.dot(axis) / PITCH); // -1, 0 or 1 along the axis
    const sign = depth < 0 ? -1 : 1;
    return {
      f: FACES.findIndex((F) => F.n.dot(axis) * sign > 0.5),
      mid: depth === 0,
      sign,
      s: best.s,
      r: Math.max(p.clone().addScaledVector(axis, -p.dot(axis)).length(), 1), // the point's distance from the axis
      angle: 0,
    };
  }

  /** Turn the grabbed layer to follow a drag of dx, dy px from where it started. */
  function dragLayer(L, dx, dy) {
    L.angle = (L.sign * ((dx * L.s.x + dy * L.s.y) / L.s.lengthSq())) / L.r;
  }

  /** Let go of a layer: it clicks into the nearest quarter turn. */
  function releaseLayer(L) {
    const a = Math.round(L.angle / (Math.PI / 2)) * (Math.PI / 2);
    twist(L.f, a, { mid: L.mid, from: L.angle, time: RELEASE_TIME });
    if (Math.abs(wrap(a)) > 1e-6) {
      record(L.f, wrap(a), L.mid);
      savePuzzle();
    }
  }

  /** What is under the pointer: the cube (on top) first, then a wall picture. */
  function pick() {
    raycaster.setFromCamera(pointer.ndc, cubeCamera);
    const hit = raycaster.intersectObject(pivot, true)[0];
    // The puzzle's stickers are not links.
    if (hit) return { onCube: true, tile: hit.object.userData.tile && !rubik ? hit.object : null, point: hit.point };
    raycaster.setFromCamera(pointer.ndc, camera);
    const frame = room ? raycaster.intersectObjects(frames, false)[0] : null;
    return { onCube: false, tile: frame?.object ?? null };
  }

  function setPointer(e) {
    const r = canvas.getBoundingClientRect();
    pointer.ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    pointer.inside = true;
    pointer.mouse = e.pointerType === 'mouse';
  }

  on(canvas, 'pointerdown', (e) => {
    if (e.button !== 0) return;
    setPointer(e);
    // In the room, dragging the walls pulls the view (drag right to look left);
    // dragging the cube turns the cube, and the view with it. The puzzle turns with either.
    const { onCube, point } = pick();
    const sign = room && !onCube && !rubik ? -1 : 1;
    drag = { x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, t: performance.now(), vx: 0, vy: 0, moved: false, sign, onCube, point };
    canvas.setPointerCapture(e.pointerId);
  });

  on(canvas, 'pointermove', (e) => {
    setPointer(e);
    if (!drag) return;
    const dx = (e.clientX - drag.x) * drag.sign, dy = e.clientY - drag.y;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 6) {
      drag.moved = true;
      attach();
    }
    if (!drag.moved) return;
    // On the puzzle a drag that starts on the cube twists a layer.
    if (rubik && drag.onCube) {
      if (!drag.layer) {
        finishTwists();
        drag.layer = grabLayer(drag.point, e.clientX - drag.x0, e.clientY - drag.y0);
      }
      dragLayer(drag.layer, e.clientX - drag.x0, e.clientY - drag.y0);
      return;
    }
    (rubik && room ? puzzleQ : baseQ).premultiply(rot(AY, dx * DRAG_SPEED)).premultiply(rot(AX, dy * DRAG_SPEED));
    const now = performance.now(), dt = Math.max(now - drag.t, 1) / 1000;
    drag.vx = drag.vx * 0.5 + ((dx * DRAG_SPEED) / dt) * 0.5;
    drag.vy = drag.vy * 0.5 + ((dy * DRAG_SPEED) / dt) * 0.5;
    drag.t = now;
  });

  on(canvas, 'pointerup', (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.moved) {
      // A quick flick carries on a little before snapping; a slow release snaps where it is.
      const carry = performance.now() - d.t > 100 ? 0 : 0.18;
      const flick = rot(AY, d.vx * carry).multiply(rot(AX, d.vy * carry));
      // The puzzle doesn't snap: snapping would turn to a section and leave it.
      if (!rubik) snapTo(flick.multiply(baseQ));
      else if (d.layer) releaseLayer(d.layer);
      else if (room) puzzleQ.premultiply(flick);
      else targetQ.copy(flick.multiply(baseQ));
    } else {
      setPointer(e);
      const { tile } = pick();
      if (tile) onTileClick(tile.userData);
    }
    if (e.pointerType !== 'mouse') pointer.inside = false;
  });

  on(canvas, 'pointercancel', () => {
    if (drag?.layer) releaseLayer(drag.layer);
    else if (drag?.moved && rubik) targetQ.copy(baseQ);
    else if (drag?.moved) snapTo(baseQ);
    drag = null;
  });
  on(canvas, 'pointerleave', () => { if (!drag) pointer.inside = false; });

  /* ---------- placing camera and cube ---------- */

  const view = { w: 0, h: 0, rect: null, tan: 1 };

  function layout() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (w !== view.w || h !== view.h) {
      view.w = w;
      view.h = h;
      renderer.setSize(w, h, false);
    }
    camera.aspect = cubeCamera.aspect = w / h;
    if (room) cubeCamera.updateProjectionMatrix();
    // Centre the picture in the stage element rather than the window.
    const r = (view.rect = stage.getBoundingClientRect());
    camera.setViewOffset(w, h, w / 2 - (r.left + r.width / 2), h / 2 - (r.top + r.height / 2), w, h);
    view.tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  }

  /** Camera distance at which something `half` units across fills `fill` of `side` px (default: the stage's shorter side). */
  const fit = (half, fill, side = Math.min(view.rect.width, view.rect.height)) =>
    half / (fill * view.tan * (Math.max(side, 1) / view.h));

  function placeCubeView() {
    camera.quaternion.identity();
    // On phones the facing side (half-edge PITCH + 0.5, nearer the camera by
    // as much) fills the width; elsewhere the whole cube fits the stage.
    const half = PITCH + 0.5;
    const z = NARROW.matches ? fit(half, NARROW_FILL, view.rect.width) + half : fit(FIT_RADIUS, FIT_FILL * zoom);
    camera.position.set(0, 0, Math.max(7, z));
    camera.updateMatrixWorld();
    world.fog.near = camera.position.z + 2;
    world.fog.far = camera.position.z + 38;
    pivot.position.set(0, 0, 0);
    pivot.quaternion.copy(displayQ);
  }

  const camGoal = V(0, 0, 0), goalDir = V(0, 0, 0), navDir = V(0, 0, 0), prevPos = V(0, 0, 0);
  const tmp = V(0, 0, 0), fwd = V(0, 0, 0);
  const invQ = new THREE.Quaternion(), camInv = new THREE.Quaternion();

  function placeRoomView(dt) {
    // Camera: standing back from a corner on the start view, in the middle of
    // the room while turning, backed up to see a whole wall, or up close to an
    // open project's picture.
    const n = active === null ? null : FACES[active].n;
    const focus = n && focusProject ? frames.find((f) => f.userData.project === focusProject) : null;
    fwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
    if (drag?.moved && !rubik) camGoal.set(0, 0, 0);
    else if (!n) camGoal.copy(fwd).multiplyScalar(-ROOM * 0.75);
    else if (focus) camGoal.copy(focus.userData.base).applyQuaternion(focus.userData.holder.parent.quaternion)
      .addScaledVector(n, -fit(FRAME / 2 + 0.3, 0.6));
    else camGoal.copy(n).multiplyScalar(ROOM - fit(FRAME_GAP + FRAME / 2 + 0.3, 0.92));
    camera.position.lerp(camGoal, reduceMotion ? 1 : damp(2.5, dt));
    camera.quaternion.copy(displayQ).invert().multiply(FLIP);
    camera.updateMatrixWorld();

    // Until the first input the nav cube faces the viewer, swaying with the
    // start view; then it catches up with the camera and stays with it.
    // As a puzzle it turns on its own, and catches up with the camera again after.
    if (detached) navQ.slerp(tmpQ.setFromAxisAngle(AY, wobble), reduceMotion ? 1 : damp(4.5, dt));
    else if (rubik) {
      synced = false;
      if (drag) navQ.copy(puzzleQ);
      else navQ.slerp(puzzleQ, reduceMotion ? 1 : damp(4.5, dt));
    } else if (synced) navQ.copy(displayQ);
    else synced = navQ.slerp(displayQ, reduceMotion ? 1 : damp(6, dt)).angleTo(displayQ) < 0.01;

    // The nav cube belongs in the stage's bottom-right corner. Like the 2010
    // iFollowCam, it follows the camera with a lag: its direction from the
    // camera eases after the corner's direction, and each cubelet trails a
    // little on its own, so turning the view makes it drift and catch up.
    const r = view.rect;
    const size = NAV_SHARE * zoom * Math.min(r.width, r.height);
    const toNdc = (x, y) => tmp.set((x / view.w) * 2 - 1, -(y / view.h) * 2 + 1, 0.5);
    if (!navPlaced) navEdge.setScalar(size / 2);
    goalDir.copy(toNdc(r.right - NAV_MARGIN - navEdge.x, r.bottom - NAV_MARGIN - navEdge.y))
      .unproject(camera).sub(camera.position).normalize();
    // No lag while the cube itself is being dragged: it stays under the pointer.
    const first = !navPlaced;
    if (first || reduceMotion || drag?.onCube) navDir.copy(goalDir);
    else {
      navDir.lerp(goalDir, damp(5, dt)).normalize();
      const behind = navDir.angleTo(goalDir);
      if (behind > NAV_MAX_LAG) navDir.sub(goalDir).multiplyScalar(NAV_MAX_LAG / behind).add(goalDir).normalize();
    }
    navPlaced = true;

    // Where that direction lands on screen, and the same spot through the cube's lens.
    camInv.copy(camera.quaternion).invert();
    tmp.copy(navDir).applyQuaternion(camInv);
    if (tmp.z > -0.2) tmp.z = -0.2; // never let it swing behind the viewer
    tmp.applyMatrix4(camera.projectionMatrix); // to screen coordinates
    const dist = NAV_EXTENT / ((size / view.h) * 2 * Math.tan(THREE.MathUtils.degToRad(cubeCamera.fov / 2)));
    tmp.z = 0.5;
    tmp.unproject(cubeCamera).normalize();
    prevPos.copy(pivot.position);
    pivot.position.copy(tmp).multiplyScalar(dist / -tmp.z);
    pivot.quaternion.copy(navQ);

    // How far the outline reaches right of and below the centre, as turned and
    // seen in perspective now, so the next frame's goal puts that edge, not the
    // centre, at the margin. Kept while the cube is dragged, so it stays under the pointer.
    if (!drag?.onCube) {
      const toPx = (p) => (p.project(cubeCamera), [(p.x + 1) / 2 * view.w, (1 - p.y) / 2 * view.h]);
      const [cx, cy] = toPx(tmp.copy(pivot.position));
      let right = -Infinity, bottom = -Infinity;
      for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
        const [px, py] = toPx(tmp.set(x, y, z).multiplyScalar(PITCH + 0.5).applyQuaternion(navQ).add(pivot.position));
        right = Math.max(right, px);
        bottom = Math.max(bottom, py);
      }
      navEdge.set(right - cx, bottom - cy);
    }

    // Cubelets trail by how far the cube just moved on screen.
    invQ.copy(pivot.quaternion).invert();
    const swing = first ? tmp.set(0, 0, 0) : tmp.subVectors(pivot.position, prevPos);
    for (const c of cubelets) {
      const a = c.userData;
      if (reduceMotion) continue;
      a.lag.sub(swing).multiplyScalar(Math.exp(-a.lagRate * dt));
      c.position.add(fwd.copy(a.lag).applyQuaternion(invQ));
    }
  }

  /* ---------- frame loop ---------- */

  const timer = new THREE.Timer();
  const spin = new THREE.Quaternion(), tmpTwist = V(0, 0, 0);
  let raf = 0;
  let zoom = 1; // eases to RUBIK_ZOOM while the cube is a puzzle

  function frame(now) {
    timer.update(now);
    const dt = Math.min(timer.getDelta(), 0.05), t = timer.getElapsed();
    layout();

    if (!drag) baseQ.slerp(targetQ, reduceMotion ? 1 : damp(4.5, dt));
    zoom += ((rubik ? RUBIK_ZOOM : 1) - zoom) * (reduceMotion ? 1 : damp(4, dt));
    wobble += ((active === null && !drag && !reduceMotion ? Math.sin(t * 0.5) * 0.18 : 0) - wobble) * damp(2, dt);
    const follow = !room && pointer.inside && pointer.mouse && !drag && !reduceMotion;
    tilt.x += ((follow ? pointer.ndc.x : 0) - tilt.x) * damp(3, dt);
    tilt.y += ((follow ? pointer.ndc.y : 0) - tilt.y) * damp(3, dt);
    displayQ.copy(rot(AX, -tilt.y * 0.07)).multiply(rot(AY, tilt.x * 0.1 + wobble)).multiply(baseQ);

    // Wall pictures easing to their turn.
    for (const s of surfaces) {
      s.angle += (s.goal - s.angle) * damp(8, dt);
      s.layer.quaternion.setFromAxisAngle(s.V, s.angle);
    }

    // The twist playing now, if any: its layer turns about its face's axis, through the cube's centre.
    playTwists(dt);
    if (room && !rubik) updatePicker();
    // Or the puzzle's layer being dragged, which follows the pointer.
    const live = drag?.layer ?? null;
    const playing = live ?? (queue[0]?.k > 0 ? queue[0] : null);
    if (live) spin.setFromAxisAngle(FACES[live.f].n, live.angle);
    else if (playing) {
      const from = playing.from ?? 0;
      spin.setFromAxisAngle(FACES[playing.f].n, from + (playing.a - from) * ease(playing.k));
    }

    // Assemble the cubelets after load.
    for (const c of cubelets) {
      const a = c.userData;
      if (a.delay >= 0) {
        const k = Math.min(Math.max((t - a.delay) / 1.3, 0), 1), e = 1 - (1 - k) ** 3;
        a.local.lerpVectors(a.from, a.home, e);
        c.quaternion.slerpQuaternions(a.fromQ, new THREE.Quaternion(), e);
        if (k === 1) a.delay = -1;
      } else c.quaternion.identity();
      c.position.copy(a.local).applyQuaternion(a.shown);
      c.quaternion.premultiply(a.shown);
      if (playing && inLayer(tmpTwist.copy(a.home).applyQuaternion(a.shown), playing)) {
        c.position.applyQuaternion(spin);
        c.quaternion.premultiply(spin);
      }
    }

    if (room) placeRoomView(dt);
    else placeCubeView();

    overlay.updateMatrixWorld();
    world.updateMatrixWorld();
    const { tile } = !drag && pointer.inside ? pick() : { tile: null };
    const next = tile && tile.userData.kind !== 'empty' ? tile : null;
    if (next !== hovered) {
      hovered = next;
      onHover(hovered ? hovered.userData : null);
    }
    canvas.style.cursor = drag?.moved ? 'grabbing' : hovered ? 'pointer' : 'grab';

    for (const m of [...tiles, ...frames]) {
      const d = m.userData;
      const hot = m === hovered;
      d.lift += ((hot ? 0.07 : 0) - d.lift) * damp(14, dt);
      if (d.holder) d.holder.position.copy(d.base).addScaledVector(d.n, -d.lift * 5);
      else m.position.copy(d.n).multiplyScalar(0.504 + d.lift);
      const bright = hot ? 1 : (rubik && !d.holder) || active === null || d.section === active || d.pick ? 0.88 : 0.45;
      d.bright += (bright - d.bright) * damp(8, dt);
      m.material.color.setScalar(d.bright);
    }

    renderer.clear();
    renderer.render(world, camera);
    renderer.clearDepth();
    renderer.render(overlay, cubeCamera);
    raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);

  return {
    /** Turn to the given section (null: the three-quarter home view); in the room, walk up to `project`. */
    setSection(index, project = null) {
      // Already there (e.g. the route catching up with a turn): turning again would change the picker back and forth.
      if (index === active && project === focusProject) return;
      if (index !== null) attach();
      setRubik(project?.id === RUBIK);
      active = index;
      focusProject = project;
      targetQ.copy(index === null ? HOME_Q : nearestRoll(index, targetQ));
      if (rubik) puzzleQ.copy(targetQ); // room view: the puzzle starts turned like the camera
      turnContent();
    },
    /** Turn by a quarter: dx/dy are -1, 0 or 1, as seen on the cube. In the room, dx means look left/right. */
    step(dx, dy) {
      attach();
      // The puzzle just turns, as dragging does.
      if (rubik) (room ? puzzleQ : targetQ).premultiply(rot(AY, (dx * Math.PI) / 2).multiply(rot(AX, (dy * Math.PI) / 2)));
      else snapTo(rot(AY, ((room ? -dx : dx) * Math.PI) / 2).multiply(rot(AX, (dy * Math.PI) / 2)).multiply(targetQ));
    },
    /** Stop drawing and free GPU memory, e.g. before switching views. */
    destroy() {
      cancelAnimationFrame(raf);
      events.abort();
      if (rubik) for (const s of stickers) s.tile.material.map = s.saved; // so the tiles' own pictures are freed below
      for (const m of stickerMaps) m.dispose();
      for (const s of [world, overlay])
        s.traverse((o) => {
          o.geometry?.dispose();
          o.material?.map?.dispose();
          o.material?.dispose();
        });
      renderer.clear();
    },
  };
}
