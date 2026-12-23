// 单位方向射线。返回弹心第一次接触的位置参数（px），忽略背向和擦切。
export function circleEntry(x, y, ux, uy, cx, cy, r) {
  const dx = cx - x, dy = cy - y;
  const along = dx * ux + dy * uy, across = dx * uy - dy * ux;
  const disc = r * r - across * across;
  if (disc <= 1e-9 || along <= 0) return Infinity;
  return Math.max(0, along - Math.sqrt(disc));
}

export function firstSurface(x, y, ux, uy, limit, radius, arena, walls) {
  const tx = ux > 0 ? (arena.width-radius-x)/ux : ux < 0 ? (radius-x)/ux : Infinity;
  const ty = uy > 0 ? (arena.height-radius-y)/uy : uy < 0 ? (radius-y)/uy : Infinity;
  let d = Math.min(tx, ty), nx = tx <= ty ? -Math.sign(ux) : 0, ny = ty <= tx ? -Math.sign(uy) : 0;
  // 恰好打在场角时两轴同时反向，只记一次。
  if (Math.abs(tx - ty) < 1e-8) { nx = -ux; ny = -uy; }
  let wall = null;
  const ex = x + ux * limit, ey = y + uy * limit;
  for (const w of walls) {
    const r = radius + w.t / 2;
    if (Math.max(x,ex)+r < Math.min(w.x1,w.x2) || Math.min(x,ex)-r > Math.max(w.x1,w.x2) ||
        Math.max(y,ey)+r < Math.min(w.y1,w.y2) || Math.min(y,ey)-r > Math.max(w.y1,w.y2)) continue;
    const dx = w.x2-w.x1, dy = w.y2-w.y1, len = Math.hypot(dx,dy);
    const ax = dx/len, ay = dy/len;
    const side = (y-w.y1)*ax - (x-w.x1)*ay, rate = uy*ax - ux*ay;
    if (side * rate < 0) {
      const t = (Math.sign(side)*r - side)/rate;
      const u = (x-w.x1+ux*t)*ax + (y-w.y1+uy*t)*ay;
      if (t >= -1e-8 && t < d && u >= 0 && u <= len) {
        d = Math.max(0,t); nx = -ay*Math.sign(side); ny = ax*Math.sign(side); wall = w;
      }
    }
    for (let i = 0; i < 2; i++) {
      const cx = i ? w.x2 : w.x1, cy = i ? w.y2 : w.y1;
      const t = circleEntry(x,y,ux,uy,cx,cy,r);
      if (t >= d) continue;
      const hx = x+ux*t-cx, hy = y+uy*t-cy;
      if ((hx*ax + hy*ay) * (i ? 1 : -1) < 0) continue;
      d = t; nx = hx/r; ny = hy/r; wall = w;
    }
  }
  return d <= limit ? { d, nx, ny, wall } : null;
}
