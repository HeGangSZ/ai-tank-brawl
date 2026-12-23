// 静态诊断，独立于策略。展开有限镜面，随后逐段检查所有膨胀胶囊。
import { segmentDistance } from "./maps.mjs";

function mirrors(p, walls, arena, radius) {
  const faces = [];
  function add(wall, x, y, ax, ay, length, nx, ny) {
    const h = (p.x-x)*nx + (p.y-y)*ny;
    if (h <= 0) return;
    faces.push({wall,x,y,ax,ay,length,nx,ny,h,mx:p.x-2*h*nx,my:p.y-2*h*ny});
  }
  for (const w of walls) {
    const dx = w.x2-w.x1, dy = w.y2-w.y1, length = Math.hypot(dx,dy);
    const ax = dx/length, ay = dy/length;
    const side = Math.sign((p.y-w.y1)*ax - (p.x-w.x1)*ay);
    const nx = -ay*side, ny = ax*side, r = w.t/2 + radius;
    add(w,w.x1+nx*r,w.y1+ny*r,ax,ay,length,nx,ny);
  }
  const {width, height} = arena;
  add(null,radius,radius,1,0,width-2*radius,0,1);
  add(null,radius,height-radius,1,0,width-2*radius,0,-1);
  add(null,radius,radius,0,1,height-2*radius,1,0);
  add(null,width-radius,radius,0,1,height-2*radius,-1,0);
  return faces;
}

// 从该端点的镜像出发，求展开线与实体反射面的交点。
function contact(f, dx, dy) {
  const den = dx*f.nx + dy*f.ny;
  if (den <= f.h) return null;
  const t = f.h/den, x = f.mx+t*dx, y = f.my+t*dy;
  const u = (x-f.x)*f.ax + (y-f.y)*f.ay;
  return u > 0 && u < f.length ? {x,y,t} : null;
}

export function bankLanes(walls, slots, arena, rules) {
  const {radius, range, bounces} = rules.bullet;
  const muzzle = rules.tank.radius + 6, hit = rules.tank.radius + radius;
  const faces = slots.map(p => mirrors(p,walls,arena,radius));
  const out = {pairs:0, direct:0, wallOne:0, wallPaths:0, anyOne:0, wallTwo:0, wallEither:0, anyTwo:0, either:0, multi:0, indirect:0};
  const line = (a,b) => ({x1:a.x,y1:a.y,x2:b.x,y2:b.y});
  const clear = (a,b) => {
    const ray = line(a,b);
    return walls.every(w => segmentDistance(ray,w) >= radius+w.t/2-1e-7);
  };
  for (let i=0; i<slots.length; i++) for (let j=i+1; j<slots.length; j++) {
    const a = slots[i], b = slots[j];
    const direct = Math.hypot(a.x-b.x,a.y-b.y) <= range+muzzle && clear(a,b);
    let one=0, two=0, interior=0, viaWall=0;
    for (const f of faces[i]) {
      if (!bounces) break;
      const dx=b.x-f.mx, dy=b.y-f.my;
      const p=contact(f,dx,dy);
      if (p && dx*dx+dy*dy <= (range+muzzle)**2 &&
          segmentDistance(line(a,p),line(b,b)) > hit && clear(a,p) && clear(p,b)) {
        one++;
        if (f.wall) interior++;
      }
      if (bounces < 2) continue;
      for (const g of faces[j]) {
        if (f.wall && f.wall === g.wall) continue;
        const vx=g.mx-f.mx, vy=g.my-f.my;
        if (vx*vx+vy*vy > (range+muzzle)**2) continue;
        const q=contact(f,vx,vy);
        if (!q) continue;
        const r=contact(g,-vx,-vy);
        if (!r || q.t+r.t >= 1-1e-8) continue;
        if (segmentDistance(line(a,q),line(b,b)) <= hit || segmentDistance(line(q,r),line(b,b)) <= hit) continue;
        if (clear(a,q) && clear(q,r) && clear(r,b)) {
          two++;
          if (f.wall || g.wall) viaWall++;
        }
      }
    }
    out.pairs++;
    out.direct += +direct;
    out.wallOne += +(interior>0);
    out.wallPaths += interior;
    out.anyOne += +(one>0);
    out.wallTwo += +(viaWall>0);
    out.wallEither += +(interior+viaWall>0);
    out.anyTwo += +(two>0);
    out.either += +(one+two>0);
    out.multi += +(one+two>1);
    out.indirect += +(!direct && one+two>0);
  }
  return out;
}
