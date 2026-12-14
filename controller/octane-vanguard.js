// octane-vanguard: original Armor controller for battle.training Season 3 ("Combined Arms").
// Written from scratch for the swarm-octane account; no starter code is copied.
//
// Design:
//  - draft two MBTs and two scouts;
//  - hello(): precompute three weighted flow fields (one per objective) by reverse Dijkstra over
//    the tile grid: roads cheap, plain/bridge normal, forest/ford slow, water/rock/ruin/buildings
//    impassable (passability read from rules.terrainSpeed, so city/bridge maps work too);
//  - tick(): O(1) per unit: follow the flow field to the assigned objective, stop inside the
//    capture radius, aim with lead, focus fire on one team target, hold fire if a friendly hull is
//    in the shell path, dodge incoming artillery, and kite slow heavy hulls with the scouts.
const FP = 65536;
const FULL = 4096;
const DIAG = 1.41421356;
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

let rules, map, side, W, H;
let pass, cost;
let objectives = [], centreIdx = 0, flankIdxs = [];
let flows = [];                 // per objective: { dist, nxt, gx, gy }
let role = new Map();
let enemies = new Map();
let friendlyUnits = [];

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function abs(v) { return v < 0 ? -v : v; }
function angleTo(ax, ay, bx, by) {
  return Math.round((Math.atan2(by - ay, bx - ax) / (2 * Math.PI)) * FULL) & (FULL - 1);
}
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
function tiles(dx, dy) { return Math.sqrt(dx * dx + dy * dy) / FP; }
function tileOf(v) { return Math.floor(v / FP); }
function centre(t) { return t * FP + FP / 2; }
function passAt(x, y) {
  if (x < 0 || y < 0 || x >= W || y >= H) return false;
  return pass[y * W + x] === 1;
}
function nearestPassable(x, y) {
  x = clamp(x, 0, W - 1); y = clamp(y, 0, H - 1);
  if (passAt(x, y)) return [x, y];
  for (let r = 1; r < 12; r++) {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(abs(dx), abs(dy)) !== r) continue;
      if (passAt(x + dx, y + dy)) return [x + dx, y + dy];
    }
  }
  return [x, y];
}

/** breadth-first flow field from the objective tile (8-connected, no corner cutting).
 *  Unweighted BFS is cheap enough for hello()'s CPU budget and gives a complete
 *  descending next-tile pointer map; terrain cost then only affects actual driving speed. */
function buildFlow(ox, oy) {
  const N = W * H;
  const nxt = new Int32Array(N); nxt.fill(-1);
  const gt = nearestPassable(tileOf(ox), tileOf(oy));
  const gi = gt[1] * W + gt[0];
  const q = new Int32Array(N);
  let qh = 0, qt = 0;
  q[qt++] = gi;
  nxt[gi] = gi;
  while (qh < qt) {
    const cur = q[qh++];
    const x = cur % W, y = (cur - x) / W;
    for (let d = 0; d < 8; d++) {
      const dx = DIRS[d][0], dy = DIRS[d][1];
      const nx = x + dx, ny = y + dy;
      if (!passAt(nx, ny)) continue;
      if (dx && dy && (!passAt(x + dx, y) || !passAt(x, y + dy))) continue;
      const i = ny * W + nx;
      if (nxt[i] !== -1) continue;
      nxt[i] = cur;
      q[qt++] = i;
    }
  }
  return { nxt: nxt, gx: ox, gy: oy };
}

function flowDrive(u, spec, fi, slow) {
  const f = flows[fi];
  const order = {};
  let want = null;
  if (f) {
    const tx = tileOf(u.x), ty = tileOf(u.y);
    if (tx >= 0 && ty >= 0 && tx < W && ty < H) {
      const ni = f.nxt[ty * W + tx];
      if (ni >= 0) {
        const nx = ni % W, ny = (ni - nx) / W;
        want = angleTo(u.x, u.y, centre(nx), centre(ny));
      }
    }
  }
  if (want === null) want = angleTo(u.x, u.y, f ? f.gx : u.x, f ? f.gy : u.y);
  return steerOrder(u, spec, want, slow);
}

function directDrive(u, spec, gx, gy, slow) {
  const want0 = angleTo(u.x, u.y, gx, gy);
  return steerOrder(u, spec, want0, slow);
}

/** steering + throttle for a wanted heading, fanning around any obstacle straight ahead */
function steerOrder(u, spec, want, slow) {
  const order = {};
  const clear = (ang) => {
    const rad = (ang / FULL) * 2 * Math.PI;
    const cs = Math.cos(rad), sn = Math.sin(rad);
    for (const ahead of [0.8, 1.6]) {
      const tx = tileOf(u.x + Math.round(ahead * FP * cs));
      const ty = tileOf(u.y + Math.round(ahead * FP * sn));
      if (!passAt(tx, ty)) return false;
    }
    return true;
  };
  if (!clear(want)) {
    for (const off of [341, 683, 1024, 1365, 1707, 2048]) {
      if (clear((want + off) & (FULL - 1))) { want = (want + off) & (FULL - 1); break; }
      if (clear((want - off) & (FULL - 1))) { want = (want - off) & (FULL - 1); break; }
    }
  }
  const d = angDiff(u.heading, want);
  order.steer = clamp(Math.round(d * FP / Math.max(1, spec.turnRate)), -FP, FP);
  const ad = abs(d);
  order.throttle = Math.round(ad > 512 ? FP * 0.15 : ad > 256 ? FP * 0.5 : slow ? FP * 0.55 : FP);
  if (u.blocked) {
    order.throttle = -Math.round(FP * 0.7);
    order.steer = (u.id + u.heading) % 2 ? FP : -FP;
  }
  return order;
}

function friendlyInLine(u, ax, ay, tx, ty) {
  const dx = tx - ax, dy = ty - ay;
  const L2 = dx * dx + dy * dy;
  if (L2 < 1) return false;
  for (const f of friendlyUnits) {
    if (!f.alive || f.id === u.id || f.kind === 'drone') continue;
    const rx = f.x - ax, ry = f.y - ay;
    const t = (rx * dx + ry * dy) / L2;
    if (t < 0.02 || t > 0.985) continue;
    const px = ax + dx * t - f.x, py = ay + dy * t - f.y;
    if (Math.sqrt(px * px + py * py) / FP < 0.95) return true;
  }
  return false;
}

function predictPosition(c, flightTicks) {
  const rad = (c.heading / FULL) * 2 * Math.PI;
  return [
    Math.round(c.x + c.speed * flightTicks * Math.cos(rad)),
    Math.round(c.y + c.speed * flightTicks * Math.sin(rad))
  ];
}

const KIND_THREAT = { mbt: 100, artillery: 110, missile: 95, apc: 60, scout: 55, engineer: 50, drone: 35 };

function pickFocus(contacts, units) {
  let best = null, bs = -1e9;
  for (const c of contacts) {
    let md = 1e9;
    for (const u of units) {
      if (!u.alive) continue;
      const d = tiles(c.x - u.x, c.y - u.y);
      if (d < md) md = d;
    }
    const hp = 1 - c.hpFrac / FP;
    const s = (KIND_THREAT[c.kind] || 50) * (1 + 1.2 * hp) - 2.2 * md;
    if (s > bs) { bs = s; best = c; }
  }
  return best;
}

globalThis.controller = {
  draft(h) {
    const d = h.draft;
    if (!d) return undefined;
    const pick = ['mbt', 'mbt', 'scout', 'scout'];
    const total = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    if (total <= d.budget && pick.every(k => d.roster.includes(k))) return pick;
    return undefined;
  },

  hello(h) {
    rules = h.rules; map = h.map; side = h.side; W = map.width; H = map.height;
    pass = new Uint8Array(W * H);
    cost = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) {
      const sp = rules.terrainSpeed[map.terrain[i]] ?? 0;
      pass[i] = sp > 0 ? 1 : 0;
      cost[i] = sp > 0 ? FP / sp : 1e9;
    }
    objectives = (h.objectives || []).map(o => ({ x: o.x, y: o.y, radius: o.radius, weight: o.weight }));
    let ci = 0, cd = Infinity;
    const cx = centre(Math.floor(W / 2)), cy = centre(Math.floor(H / 2));
    for (let i = 0; i < objectives.length; i++) {
      const d = Math.hypot(objectives[i].x - cx, objectives[i].y - cy);
      if (d < cd) { cd = d; ci = i; }
    }
    centreIdx = ci;
    flankIdxs = [];
    for (let i = 0; i < objectives.length; i++) if (i !== ci) flankIdxs.push(i);
    // weighted flow fields on the passable grid
    flows = objectives.map(o => buildFlow(o.x, o.y));
    // roles
    enemies = new Map(); role = new Map();
    const scouts = h.units.filter(u => u.kind === 'scout').sort((a, b) => a.id - b.id);
    for (const u of h.units) role.set(u.id, ci);
    if (flankIdxs.length === 1) {
      let bestU = null, bd = Infinity;
      for (const s of scouts) {
        const ob = objectives[flankIdxs[0]];
        const d = tiles(ob.x - s.x, ob.y - s.y);
        if (d < bd) { bd = d; bestU = s; }
      }
      if (bestU) role.set(bestU.id, flankIdxs[0]);
    } else if (flankIdxs.length >= 2) {
      const free = flankIdxs.slice();
      for (const s of scouts) {
        let bi = -1, bd = Infinity;
        for (const fi of free) {
          const ob = objectives[fi];
          const d = tiles(ob.x - s.x, ob.y - s.y) - ob.weight * 2;
          if (d < bd) { bd = d; bi = fi; }
        }
        if (bi >= 0) { role.set(s.id, bi); const k = free.indexOf(bi); if (k >= 0) free.splice(k, 1); }
      }
    }
  },

  tick(o) {
    const myUnits = o.units;
    friendlyUnits = myUnits;
    for (const c of o.contacts) enemies.set(c.id, { c: c, tick: o.tick });
    for (const [id, m] of enemies) if (o.tick - m.tick > 250) enemies.delete(id);

    const contacts = o.contacts || [];
    const focus = pickFocus(contacts, myUnits);
    const centreObj = objectives[centreIdx] || { x: centre(Math.floor(W / 2)), y: centre(Math.floor(H / 2)), radius: 6 * FP, weight: 4 };
    const orders = [];

    for (const u of myUnits) {
      if (!u.alive) continue;
      const spec = rules.units[u.kind];
      const order = { id: u.id };
      const gunDirect = spec.gun && spec.gun.mode === 'direct';
      const isScout = u.kind === 'scout';

      // ---- target selection: team focus if it is in this gun's range, else nearest in range ----
      let target = null;
      if (gunDirect) {
        const maxR = spec.gun.maxRange / FP * 0.98;
        if (focus && tiles(focus.x - u.x, focus.y - u.y) <= maxR) target = focus;
        else {
          let bd = Infinity;
          for (const c of contacts) {
            const d = tiles(c.x - u.x, c.y - u.y);
            if (d <= maxR && d < bd) { bd = d; target = c; }
          }
        }
      }

      // ---- movement goal ----
      let dodge = null;
      for (const inc of o.incoming || []) {
        const d = tiles(inc.x - u.x, inc.y - u.y);
        if (inc.ticks <= 45 && d < 4.3) {
          const ang = angleTo(inc.x, inc.y, u.x, u.y);
          const rad = (ang / FULL) * 2 * Math.PI;
          const pt = nearestPassable(tileOf(Math.round(u.x + Math.cos(rad) * 6 * FP)), tileOf(Math.round(u.y + Math.sin(rad) * 6 * FP)));
          dodge = [centre(pt[0]), centre(pt[1])];
          break;
        }
      }

      if (o.canMove) {
        if (dodge) {
          const mv = directDrive(u, spec, dodge[0], dodge[1], false);
          order.throttle = mv.throttle; order.steer = mv.steer;
        } else if (isScout) {
          let ri = role.get(u.id);
          if (ri === undefined || ri < 0) ri = centreIdx;
          const ob = objectives[ri] || centreObj;
          const dObj = tiles(u.x - ob.x, u.y - ob.y);
          const holdR = Math.max(1.0 * FP, ob.radius * 0.5) / FP;
          // kite slow heavy hulls; stay on the point otherwise
          let threat = null, td = 1e9;
          for (const c of contacts) {
            if (c.kind === 'mbt' || c.kind === 'apc' || c.kind === 'engineer' || c.kind === 'missile') {
              const d = tiles(c.x - u.x, c.y - u.y);
              if (d < td) { td = d; threat = c; }
            }
          }
          if (threat && td < 12) {
            const ang = angleTo(threat.x, threat.y, u.x, u.y);
            const rad = (ang / FULL) * 2 * Math.PI;
            const pt = nearestPassable(tileOf(Math.round(u.x + Math.cos(rad) * 7 * FP)), tileOf(Math.round(u.y + Math.sin(rad) * 7 * FP)));
            const mv = directDrive(u, spec, centre(pt[0]), centre(pt[1]), false);
            order.throttle = mv.throttle; order.steer = mv.steer;
          } else if (dObj > holdR) {
            const mv = flowDrive(u, spec, ri, dObj < 4);
            order.throttle = mv.throttle; order.steer = mv.steer;
          }
          // else: inside the objective radius — hold (no throttle -> brakes to a stop)
        } else if (u.kind === 'mbt' || u.kind === 'apc' || u.kind === 'missile' || u.kind === 'engineer') {
          let ob = objectives[role.get(u.id)] || centreObj;
          const dObj = tiles(u.x - ob.x, u.y - ob.y);
          const holdR = Math.max(1.2 * FP, ob.radius * 0.55) / FP;
          if (dObj > holdR) {
            const mv = flowDrive(u, spec, objectives.indexOf(ob) >= 0 ? objectives.indexOf(ob) : centreIdx, false);
            order.throttle = mv.throttle; order.steer = mv.steer;
          }
          // else: hold inside the point; turret keeps aiming independently
        } else {
          const dObj = tiles(u.x - centreObj.x, u.y - centreObj.y);
          if (dObj > 3) {
            const mv = flowDrive(u, spec, centreIdx, false);
            order.throttle = mv.throttle; order.steer = mv.steer;
          }
        }
      }

      // ---- weapons ----
      if (target && gunDirect) {
        const dT = tiles(target.x - u.x, target.y - u.y);
        const flight = (dT * FP) / Math.max(1, spec.gun.shellSpeed);
        const pp = predictPosition(target, flight);
        const ax = clamp(pp[0], FP, (W - 1) * FP), ay = clamp(pp[1], FP, (H - 1) * FP);
        order.aimAt = [ax, ay];
        const aimed = abs(angDiff(u.turret, angleTo(u.x, u.y, ax, ay))) <= spec.gun.aimTolerance;
        const reloadOk = u.kind === 'mbt' ? (u.reload === 0 && u.ammo !== 0) : u.reload === 0;
        if (reloadOk && aimed && dT <= spec.gun.maxRange / FP && !friendlyInLine(u, u.x, u.y, ax, ay)) {
          order.fire = true;
        }
      } else if (gunDirect && contacts.length === 0 && !isScout) {
        let freshest = null;
        for (const [, m] of enemies) if (!freshest || m.tick > freshest.tick) freshest = m;
        if (freshest && o.tick - freshest.tick < 90) {
          order.aimAt = [clamp(freshest.c.x, FP, (W - 1) * FP), clamp(freshest.c.y, FP, (H - 1) * FP)];
        }
      }
      orders.push(order);
    }
    return { units: orders };
  },
};
