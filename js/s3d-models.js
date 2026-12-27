'use strict';

let _THREE = () => globalThis.THREE || null;
let _resolveColor = (v, f) => f;
let _theme = () => ({ accent: "#38bdf8" });
export function initS3DModels({ three, resolveColor, theme, sizes }) {
  if (three) _THREE = three;
  if (resolveColor) _resolveColor = resolveColor;
  if (theme) _theme = theme;
  if (sizes && typeof sizes === 'object') {
    for (const [k, v] of Object.entries(sizes)) {
      if (Number.isFinite(v) && k in _s3dSizeConfig) _s3dSizeConfig[k] = v;
    }
    S3D_ARROW_LEN = _s3dSizeConfig.S3D_ARROW_LEN;
    S3D_ARROW_WIDTH = _s3dSizeConfig.S3D_ARROW_WIDTH;
    S3D_ARROW_HEIGHT = _s3dSizeConfig.S3D_ARROW_HEIGHT;
    S3D_ARROW_PX = _s3dSizeConfig.S3D_ARROW_PX;
    S3D_STATION_PX = _s3dSizeConfig.S3D_STATION_PX;
    S3D_PARAGLIDER_PX = _s3dSizeConfig.S3D_PARAGLIDER_PX;
    S3D_GLIDER_PX = _s3dSizeConfig.S3D_GLIDER_PX;
    S3D_HANG_GLIDER_PX = _s3dSizeConfig.S3D_HANG_GLIDER_PX;
    S3D_HELICOPTER_PX = _s3dSizeConfig.S3D_HELICOPTER_PX;
    S3D_JET_PX = _s3dSizeConfig.S3D_JET_PX;
    S3D_POWERED_PX = _s3dSizeConfig.S3D_POWERED_PX;
    S3D_DRONE_PX = _s3dSizeConfig.S3D_DRONE_PX;
    S3D_TRACK_PX = _s3dSizeConfig.S3D_TRACK_PX;
    S3D_PROGRESS_PX = _s3dSizeConfig.S3D_PROGRESS_PX;
    S3D_MARKER_CULL_MARGIN_PX = _s3dSizeConfig.S3D_MARKER_CULL_MARGIN_PX;
    S3D_STATION_TYPE = _s3dSizeConfig.S3D_STATION_TYPE;
  }
}

// licensed and needs no API key. Defaults are overridden by initS3DModels({sizes}) from app.js.
const _s3dSizeConfig = {
  S3D_ARROW_LEN: 12,       // dart length in model units; also size fallback
  S3D_ARROW_WIDTH: 9,
  S3D_ARROW_HEIGHT: 3.5,
  S3D_ARROW_PX: 144,        // on-screen aircraft marker size at every zoom
  S3D_STATION_PX: 30,       // ground-station marker size
  S3D_PARAGLIDER_PX: 144,   // paraglider marker size at every zoom
  S3D_GLIDER_PX: 184,       // sailplane/glider marker size at every zoom
  S3D_HANG_GLIDER_PX: 144,  // hang glider marker size at every zoom
  S3D_HELICOPTER_PX: 144,   // helicopter marker size at every zoom
  S3D_JET_PX: 144,          // jet/passenger aircraft marker size at every zoom
  S3D_POWERED_PX: 144,      // powered/propeller aircraft marker size at every zoom
  S3D_DRONE_PX: 144,        // drone/UAV marker size at every zoom
  S3D_TRACK_PX: 2,                      // slim continuous track line (2 px)
  S3D_PROGRESS_PX: 2.5,                 // replay progress is only slightly heavier
  S3D_MARKER_CULL_MARGIN_PX: 80,        // hide DOM/WebGL markers once fully outside the map
  S3D_STATION_TYPE: 15,
};
let S3D_ARROW_LEN = _s3dSizeConfig.S3D_ARROW_LEN;
let S3D_ARROW_WIDTH = _s3dSizeConfig.S3D_ARROW_WIDTH;
let S3D_ARROW_HEIGHT = _s3dSizeConfig.S3D_ARROW_HEIGHT;
let S3D_ARROW_PX = _s3dSizeConfig.S3D_ARROW_PX;
let S3D_STATION_PX = _s3dSizeConfig.S3D_STATION_PX;
let S3D_PARAGLIDER_PX = _s3dSizeConfig.S3D_PARAGLIDER_PX;
let S3D_GLIDER_PX = _s3dSizeConfig.S3D_GLIDER_PX;
let S3D_HANG_GLIDER_PX = _s3dSizeConfig.S3D_HANG_GLIDER_PX;
let S3D_HELICOPTER_PX = _s3dSizeConfig.S3D_HELICOPTER_PX;
let S3D_JET_PX = _s3dSizeConfig.S3D_JET_PX;
let S3D_POWERED_PX = _s3dSizeConfig.S3D_POWERED_PX;
let S3D_DRONE_PX = _s3dSizeConfig.S3D_DRONE_PX;
let S3D_TRACK_PX = _s3dSizeConfig.S3D_TRACK_PX;
let S3D_PROGRESS_PX = _s3dSizeConfig.S3D_PROGRESS_PX;
let S3D_MARKER_CULL_MARGIN_PX = _s3dSizeConfig.S3D_MARKER_CULL_MARGIN_PX;
let S3D_STATION_TYPE = _s3dSizeConfig.S3D_STATION_TYPE;

// A procedural dart is shared by every 3D aircraft marker, tinted with the
// resolved stripe colour. Ground stations use a tower model instead. Templates
// are cached per model/colour and each marker holds two lightweight objects
// referencing that template.
const s3dMarkerTemplates = new Map();
// Templates hold full model geometry/materials. Keys include arbitrary colours
// (manual picker, comp colours), so cap the cache LRU-style. Eviction only
// drops the cache reference: instances share the template's resources and keep
// them alive, so nothing is disposed here.
const S3D_TEMPLATE_CACHE_MAX = 120;

// Complementary colour of the marker colour (hue rotated 180°), slightly
// lightened so wingtip decorations read as soft two-tone accents against the
// sail instead of hard blocks.
function s3dComplementaryTip(accent) {
  const THREE = _THREE();
  const hsl = { h: 0, s: 0, l: 0 };
  accent.getHSL(hsl);
  return new THREE.Color().setHSL((hsl.h + 0.5) % 1, hsl.s, Math.min(0.82, hsl.l + 0.12));
}

function s3dLodSuffix(lod) {
  return lod === 'selected' ? '|s' : lod === 'selectedHi' ? '|s2' : lod === 'high' ? '|h' : '';
}

function s3dTemplateKey(type, colorHex, lod = 'low') {
  const color = _resolveColor(colorHex, _theme().accent);
  const sfx = s3dLodSuffix(lod);
  if (type === S3D_STATION_TYPE) return `station|${color}${sfx}`;
  if (type === 7 || type === 20) return `paraglider|${color}${sfx}`; // Bircom are paragliders
  if (type === 1) return `glider|${color}${sfx}`;
  if (type === 6) return `hangglider|${color}${sfx}`;
  if (type === 3) return `helicopter|${color}${sfx}`;
  if (type === 9) return `jet|${color}${sfx}`;
  if (type === 2 || type === 5 || type === 8) return `powered|${color}${sfx}`;
  if (type === 13) return `drone|${color}${sfx}`;
  if (type === 21) return `powered|${color}${sfx}`; // Vehicle → powered model
  return `dart|${color}${sfx}`;
}

function s3dModelPalette(colorHex) {
  const THREE = _THREE();
  if (!THREE) return null;
  const base = new THREE.Color(_resolveColor(colorHex, _theme().accent));
  const white = new THREE.Color('#ffffff');
  return {
    accent: base.clone(),
    tip: base.clone().lerp(white, 0.35),
    tail: base.clone().multiplyScalar(0.62),
    pale: base.clone().lerp(white, 0.55),
    pink: base.clone(),
    dark: new THREE.Color('#0b121a'),
    white: base.clone().lerp(white, 0.35)
  };
}

function s3dSmoothNormalData(faces) {
  // Average face normals per welded position so a dense low-poly surface reads
  // as a smooth shell under real lighting.
  const keyOf = p => `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)},${Math.round(p[2] * 1e4)}`;
  let cx = 0, cy = 0, cz = 0, count = 0;
  for (const face of faces) {
    for (const p of face.points) { cx += p[0]; cy += p[1]; cz += p[2]; count++; }
  }
  cx /= count || 1; cy /= count || 1; cz /= count || 1;
  const sums = new Map();
  for (const face of faces) {
    const a = face.points[0], b = face.points[1], c = face.points[2];
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    const o = face.center || [cx, cy, cz];
    const gx = (a[0] + b[0] + c[0]) / 3 - o[0];
    const gy = (a[1] + b[1] + c[1]) / 3 - o[1];
    const gz = (a[2] + b[2] + c[2]) / 3 - o[2];
    if (nx * gx + ny * gy + nz * gz < 0) { nx = -nx; ny = -ny; nz = -nz; }
    for (const p of face.points) {
      const k = keyOf(p);
      const s = sums.get(k);
      if (s) { s[0] += nx; s[1] += ny; s[2] += nz; }
      else sums.set(k, [nx, ny, nz]);
    }
  }
  for (const s of sums.values()) {
    const l = Math.hypot(s[0], s[1], s[2]) || 1;
    s[0] /= l; s[1] /= l; s[2] /= l;
  }
  return { keyOf, sums };
}

// Subtle view-dependent rim light. Real cameras pick up a thin shell of light
// at grazing angles around a matte object; a few percent is enough to separate
// the marker from terrain without the cel-shaded sticker look an inverted-hull
// outline gives. Injected before <opaque_fragment>, where three has already
// declared `normal` (view space) and `vViewPosition`.
function s3dAddFresnelRim(material, strength = 0.16) {
  if (!material || typeof material.onBeforeCompile !== 'function') return material;
  const amount = Math.max(0, Math.min(0.5, strength)).toFixed(3);
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `{
			float s3dRimFacing = clamp( abs( dot( normalize( normal ), normalize( vViewPosition ) ) ), 0.0, 1.0 );
			float s3dRim = pow( 1.0 - s3dRimFacing, 3.0 );
			outgoingLight += vec3( 1.0 ) * s3dRim * ${amount};
		}
		#include <opaque_fragment>`
    );
  };
  // Default cache keys use onBeforeCompile.toString(); this keeps each strength
  // on its own program instead of silently reusing another material's.
  material.customProgramCacheKey = () => `s3d-rim-${amount}`;
  material.needsUpdate = true;
  return material;
}

function s3dMeshFromFaces(faces, opacity = 1.0, opts = {}) {
  const THREE = _THREE();
  if (!THREE) return null;
  const positions = [], colors = [], normals = [];
  const smooth = opts.pbr || opts.lit;
  const normalData = smooth ? s3dSmoothNormalData(faces) : null;
  if (opts.pbr) {
    // Real lighting: keep the base colours and hand the smooth normals to the
    // lit material so highlights and shading follow the camera and sun.
    const { keyOf, sums } = normalData;
    for (const face of faces) {
      for (let i = 0; i < face.points.length; i++) {
        const p = face.points[i];
        const color = Array.isArray(face.color) ? face.color[i] : face.color;
        const n = sums.get(keyOf(p)) || [0, 0, 1];
        positions.push(p[0], p[1], p[2]);
        colors.push(color.r, color.g, color.b);
        normals.push(n[0], n[1], n[2]);
      }
    }
  } else if (opts.lit) {
    // Baked fallback used if a lit material is unavailable.
    const { keyOf, sums } = normalData;
    const L = opts.light || [0.12, -0.18, 0.976];
    const ll = Math.hypot(L[0], L[1], L[2]) || 1;
    const lx = L[0] / ll, ly = L[1] / ll, lz = L[2] / ll;
    for (const face of faces) {
      for (let i = 0; i < face.points.length; i++) {
        const p = face.points[i];
        const color = Array.isArray(face.color) ? face.color[i] : face.color;
        const s = sums.get(keyOf(p)) || [0, 0, 1];
        const d = Math.max(0, s[0] * lx + s[1] * ly + s[2] * lz);
        const spec = Math.pow(d, 20) * 0.10;
        const shade = Math.min(1.3, 0.58 + 0.52 * d + spec);
        positions.push(p[0], p[1], p[2]);
        colors.push(color.r * shade, color.g * shade, color.b * shade);
      }
    }
  } else {
    // Baked vertical shading for the unlit low-detail models.
    let minZ = Infinity, maxZ = -Infinity;
    for (const face of faces) {
      for (const point of face.points) {
        if (Number.isFinite(point[2])) {
          if (point[2] < minZ) minZ = point[2];
          if (point[2] > maxZ) maxZ = point[2];
        }
      }
    }
    const zSpan = Number.isFinite(minZ) && Number.isFinite(maxZ) && maxZ > minZ ? maxZ - minZ : 0;
    const shadeFloor = Number.isFinite(opts.shadeFloor) ? opts.shadeFloor : 0.62;
    const shadeRange = Number.isFinite(opts.shadeRange) ? opts.shadeRange : 0.36;
    for (const face of faces) {
      for (let i = 0; i < face.points.length; i++) {
        const point = face.points[i];
        const color = Array.isArray(face.color) ? face.color[i] : face.color;
        const zNorm = zSpan > 0 ? (point[2] - minZ) / zSpan : 0.6;
        const shade = shadeFloor + shadeRange * Math.max(0, Math.min(1, zNorm));
        positions.push(...point);
        colors.push(color.r * shade, color.g * shade, color.b * shade);
      }
    }
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  if (normals.length) geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  else geom.computeVertexNormals();
  const isTransparent = opacity < 1.0 || !!opts.transparent;
  const common = {
    vertexColors: true, side: THREE.DoubleSide,
    depthTest: opts.depthTest !== false,
    depthWrite: opts.depthWrite !== false && !isTransparent,
    transparent: isTransparent, opacity,
    polygonOffset: !!opts.polygonOffset,
    polygonOffsetFactor: opts.polygonOffsetFactor ?? 0,
    polygonOffsetUnits: opts.polygonOffsetUnits ?? 0
  };
  let material;
  if (opts.material === 'body') {
    material = new THREE.MeshPhysicalMaterial({
      ...common,
      roughness: opts.roughness ?? 0.45,
      metalness: opts.metalness ?? 0.0,
      clearcoat: opts.clearcoat ?? 0.35,
      clearcoatRoughness: opts.clearcoatRoughness ?? 0.3,
      // Lifted from 0.35: with the afternoon-side sun the fuselage's shaded
      // side falls back on this sky fill, and 0.35 left it reading murky.
      envMapIntensity: opts.envMapIntensity ?? 0.6
    });
  } else if (opts.material === 'canopy') {
    material = new THREE.MeshPhysicalMaterial({
      ...common,
      roughness: 0.05,
      metalness: 0.15,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      envMapIntensity: 1.5,
      transparent: true,
      opacity,
      depthWrite: false
    });
  } else if (opts.material === 'wing') {
    // Lit, semi-gloss gelcoat like the fuselage treatment. The wing is a large
    // near-horizontal surface, so its direct sun term scales with sin(solar
    // elevation) and goes grey at low winter sun; the sky env fill keeps it
    // white across all sun angles. The original env sheen ripple that forced
    // the flat look predates the smoothed 64-station geometry and the
    // per-pixel sky, so a modest clearcoat is safe again.
    material = new THREE.MeshPhysicalMaterial({
      ...common,
      roughness: opts.roughness ?? 0.45,
      metalness: 0.0,
      clearcoat: opts.clearcoat ?? 0.25,
      clearcoatRoughness: opts.clearcoatRoughness ?? 0.3,
      envMapIntensity: opts.envMapIntensity ?? 0.45
    });
  } else if (opts.material === 'fabric') {
    material = new THREE.MeshStandardMaterial({
      ...common,
      roughness: opts.roughness ?? 0.82,
      metalness: 0.0,
      envMapIntensity: opts.envMapIntensity ?? 0.35
    });
  } else if (opts.material === 'metal') {
    material = new THREE.MeshStandardMaterial({
      ...common,
      roughness: opts.roughness ?? 0.32,
      metalness: opts.metalness ?? 0.65,
      envMapIntensity: opts.envMapIntensity ?? 1.2
    });
  } else {
    material = new THREE.MeshBasicMaterial(common);
  }
  // The lit body and wing get the rim term; unlit/flat surfaces (fabric, metal
  // trims, low-detail models) are left alone so they stay cheap.
  if (opts.fresnel !== false) {
    if (opts.material === 'body') s3dAddFresnelRim(material, opts.fresnel ?? 0.16);
    else if (opts.material === 'wing') s3dAddFresnelRim(material, opts.fresnel ?? 0.12);
  }
  const mesh = new THREE.Mesh(geom, material);
  mesh.frustumCulled = false;
  if (opts.renderOrder != null) mesh.renderOrder = opts.renderOrder;
  return mesh;
}

// Build a smooth elliptical tube from a list of rings. Used by the hi-detail
// aircraft fuselages; each ring is { y, rx, zTop, zBot } and colorAt(ring, k)
// returns the vertex colour at angular index k.
function s3dTubeFaces(rings, sides, colorAt) {
  const faces = [];
  if (!rings || rings.length < 2) return faces;
  const ringPts = rings.map(r => {
    const zc = (r.zTop + r.zBot) / 2;
    const rz = (r.zTop - r.zBot) / 2;
    const pts = [];
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      pts.push([(r.x || 0) + r.rx * Math.sin(a), r.y, zc + rz * Math.cos(a)]);
    }
    return pts;
  });
  for (let i = 0; i < rings.length - 1; i++) {
    const r0 = rings[i], r1 = rings[i + 1];
    const center = [(r0.x || 0), (r0.y + r1.y) / 2, 0];
    for (let k = 0; k < sides; k++) {
      const k2 = (k + 1) % sides;
      const p00 = ringPts[i][k], p10 = ringPts[i + 1][k];
      const p11 = ringPts[i + 1][k2], p01 = ringPts[i][k2];
      const c00 = colorAt(r0, k), c10 = colorAt(r1, k);
      const c11 = colorAt(r1, k2), c01 = colorAt(r0, k2);
      faces.push(
        { points: [p00, p10, p11], color: [c00, c10, c11], center },
        { points: [p00, p11, p01], color: [c00, c11, c01], center }
      );
    }
  }
  // Nose and tail caps.
  const first = rings[0], last = rings[rings.length - 1];
  const noseCenter = [(first.x || 0), first.y + (first.noseExt ?? 0.18), (first.zTop + first.zBot) / 2];
  const tailCenter = [(last.x || 0), last.y - (last.tailExt ?? 0.12), (last.zTop + last.zBot) / 2];
  for (let k = 0; k < sides; k++) {
    const k2 = (k + 1) % sides;
    faces.push({ points: [noseCenter, ringPts[0][k], ringPts[0][k2]],
      color: [colorAt(first, k), colorAt(first, k), colorAt(first, k2)],
      center: [0, first.y, 0] });
    faces.push({ points: [tailCenter, ringPts[rings.length - 1][k2], ringPts[rings.length - 1][k]],
      color: [colorAt(last, k), colorAt(last, k2), colorAt(last, k2)],
      center: [0, last.y, 0] });
  }
  return faces;
}

function s3dLinesFromSegments(segments, color, opacity) {
  const THREE = _THREE();
  if (!THREE) return null;
  const base = new THREE.Color(color);
  const alpha = opacity == null ? 0.7 : opacity;
  const positions = [], colors = [];
  for (const [a, b] of segments) {
    for (const point of [a, b]) {
      positions.push(...point);
      colors.push(base.r, base.g, base.b, alpha);
    }
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
  const line = new THREE.LineSegments(geom, new THREE.LineBasicMaterial({
    vertexColors: true, transparent: true, depthTest: true, depthWrite: false
  }));
  line.frustumCulled = false;
  return line;
}

function s3dDartModel(colorHex, quality = 1) {
  const THREE = _THREE();
  if (!THREE) return null;
  const hi = quality >= 2;
  // Same proportions as the original arrowhead, so the shared dart keeps the
  // familiar on-screen shape while picking up each aircraft's stripe colour.
  const halfLen = S3D_ARROW_LEN / 2, halfWidth = S3D_ARROW_WIDTH / 2;
  const tip = [0, halfLen, 0];
  const bl = [-halfWidth, -halfLen, 0];
  const br = [halfWidth, -halfLen, 0];
  const ridge = [0, 0, S3D_ARROW_HEIGHT];
  const backColor = new THREE.Color(0x000000);
  const tipColor = new THREE.Color(_resolveColor(colorHex, _theme().accent));
  const gradient = points => points.map(point => {
    const t = Math.max(0, Math.min(1, (point[1] + halfLen) / S3D_ARROW_LEN));
    const falloffStart = 0.90;
    const shade = t >= falloffStart
      ? 0.85 + 0.15 * ((t - falloffStart) / (1 - falloffStart))
      : 0.85 * Math.pow(t / falloffStart, 3.0);
    return backColor.clone().lerp(tipColor, shade);
  });
  const face = points => ({ points, color: gradient(points) });
  const group = new THREE.Group();
  group.rotation.order = 'ZYX';
  const dartFaces = [
    face([tip, bl, ridge]),
    face([tip, ridge, br]),
    face([tip, br, bl]),
    { points: [bl, br, ridge], color: backColor }
  ];
  if (hi) {
    group.add(s3dMeshFromFaces(s3dSubdivideFaces(dartFaces, 2), 1, { pbr: true, material: 'body' }));
  } else {
    group.add(s3dMeshFromFaces(dartFaces));
    group.add(s3dLinesFromSegments([
      [tip, bl], [bl, br], [br, tip], [tip, ridge], [bl, ridge], [br, ridge]
    ], 0x0b121a, 0.78));
  }
  group.add(s3dLinesFromSegments([
    [tip, [0, -halfLen, 0.2]]
  ], 0xffffff, 0.55));
  return group;
}

function s3dGroundStation(palette, quality = 1) {
  const THREE = _THREE();
  if (!THREE) return null;
  const hi = quality >= 2;
  const group = new THREE.Group();
  group.rotation.order = 'ZYX';
  const faces = [], pale = [], dark = [];

  const quad = (a, b, c, d, color) => {
    faces.push({ points: [a, b, c], color: color });
    faces.push({ points: [a, c, d], color: color });
    dark.push([a, b], [b, c], [c, d], [d, a]);
  };
  const b = 3.2;
  quad([-b, -b, 0], [b, -b, 0], [b, b, 0], [-b, b, 0], palette.tail);

  const legPoint = (sx, sy, t) => {
    const half = 1.6 + (0.45 - 1.6) * t;
    return [sx * half, sy * half, 0.15 + 11.35 * t];
  };
  for (const sx of [1, -1]) for (const sy of [1, -1]) {
    pale.push([legPoint(sx, sy, 0), legPoint(sx, sy, 1)]);
  }
  const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([sx, sy]) => legPoint(sx, sy, 1));
  faces.push({ points: [corners[0], corners[1], corners[2]], color: palette.accent });
  faces.push({ points: [corners[0], corners[2], corners[3]], color: palette.accent });
  dark.push([corners[0], corners[1]], [corners[1], corners[2]], [corners[2], corners[3]], [corners[3], corners[0]]);

  for (const t of [0.25, 0.5, 0.75]) {
    const ring = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([sx, sy]) => legPoint(sx, sy, t));
    for (let i = 0; i < 4; i++) pale.push([ring[i], ring[(i + 1) % 4]]);
    pale.push([ring[0], ring[2]], [ring[1], ring[3]]);
  }

  pale.push([[0, 0, 11.5], [0, 0, 17]]);
  const top = [0, 0, 16.8];
  for (const sx of [1, -1]) pale.push([top, [sx * 5.5, sx * 5.5, 0]]);

  const cz = 15.5, rimZ = 14.4, R = 2.5, N = 12;
  for (let i = 0; i < N; i++) {
    const a1 = i * Math.PI * 2 / N, a2 = (i + 1) * Math.PI * 2 / N;
    const p1 = [Math.cos(a1) * R, Math.sin(a1) * R, rimZ];
    const p2 = [Math.cos(a2) * R, Math.sin(a2) * R, rimZ];
    faces.push({ points: [[0, 0, cz], p1, p2], color: i % 2 ? palette.tip : palette.pale });
    dark.push([p1, p2]);
  }
  faces.push({ points: [[-0.25, 0, 17.2], [0.25, 0, 17.2], [0, 0.35, 17.2]], color: palette.pink });

  group.add(s3dMeshFromFaces(hi ? s3dSubdivideFaces(faces, 1) : faces, 1,
    hi ? { pbr: true, material: 'metal' } : undefined));
  group.add(s3dLinesFromSegments(pale, palette.pale.getHex(), 0.85));
  if (!hi) group.add(s3dLinesFromSegments(dark, 0x0b121a, 0.78));
  return group;
}

function s3dFlattenModel(group) {
  const THREE = _THREE();
  if (!THREE || !group) return null;
  group.updateMatrixWorld(true);
  const meshPositions = [], meshColors = [];
  const linePositions = [], lineColors = [];
  const keptLines = [];
  const v = new THREE.Vector3();
  group.traverse(child => {
    const pos = child.geometry?.attributes?.position;
    if (!pos) return;
    const matrix = child.matrixWorld;
    if (child.isMesh) {
      const col = child.geometry.attributes.color;
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(matrix);
        meshPositions.push(v.x, v.y, v.z);
        if (col) meshColors.push(col.getX(i), col.getY(i), col.getZ(i));
        else meshColors.push(1, 1, 1);
      }
    } else if (child.isLineSegments) {
      const col = child.geometry.attributes.color;
      const materialColor = child.material?.color || new THREE.Color(0xffffff);
      const opacity = child.material?.opacity ?? 1;
      const isSuspension = !!child.userData?.s3dSuspensionLines;
      const lp = isSuspension ? [] : linePositions;
      const lc = isSuspension ? [] : lineColors;
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(matrix);
        lp.push(v.x, v.y, v.z);
        if (col && col.itemSize === 4) {
          lc.push(col.getX(i), col.getY(i), col.getZ(i), col.getW(i));
        } else if (col) {
          lc.push(col.getX(i), col.getY(i), col.getZ(i), opacity);
        } else {
          lc.push(materialColor.r, materialColor.g, materialColor.b, opacity);
        }
      }
      if (isSuspension) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
        g.setAttribute('color', new THREE.Float32BufferAttribute(lc, 4));
        const m = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthTest: true, depthWrite: false });
        const ls = new THREE.LineSegments(g, m);
        ls.frustumCulled = false;
        ls.renderOrder = 2;
        ls.userData.s3dSuspensionLines = true;
        keptLines.push({ obj: ls, positions: lp });
      }
    }
  });

  const meshGeom = new THREE.BufferGeometry();
  meshGeom.setAttribute('position', new THREE.Float32BufferAttribute(meshPositions, 3));
  meshGeom.setAttribute('color', new THREE.Float32BufferAttribute(meshColors, 3));
  const mesh = new THREE.Mesh(meshGeom, new THREE.MeshBasicMaterial({
    vertexColors: true, side: THREE.DoubleSide, depthTest: true, depthWrite: true
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;

  const lineGeom = new THREE.BufferGeometry();
  lineGeom.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3));
  lineGeom.setAttribute('color', new THREE.Float32BufferAttribute(lineColors, 4));
  const lines = new THREE.LineSegments(lineGeom, new THREE.LineBasicMaterial({
    vertexColors: true, transparent: true, depthTest: true, depthWrite: false
  }));
  lines.frustumCulled = false;
  lines.renderOrder = 2;

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const bboxPositions = [meshPositions, linePositions, ...keptLines.map(k => k.positions)];
  for (const positions of bboxPositions) {
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i], y = positions[i + 1], z = positions[i + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  const out = new THREE.Group();
  out.add(mesh, lines);
  for (const k of keptLines) out.add(k.obj);
  out.userData.mesh = mesh;
  out.userData.lines = lines;
  out.userData.modelSize = Math.max(maxX - minX, maxY - minY, maxZ - minZ) || S3D_ARROW_LEN;
  out.userData.spanX = (maxX - minX) || out.userData.modelSize;
  return out;
}


function s3dParagliderModel(colorHex, quality = 1) {
  const THREE = _THREE();
  if (!THREE) return null;
  const hi = quality >= 2;
  const accent = new THREE.Color(_resolveColor(colorHex, _theme().accent));
  // Canopy bands and the pilot's jacket follow the marker/track colour
  // (jacket slightly darkened); pod, helmet and gloves keep fixed tones.
  const orange = accent;
  const skyBlue = accent;
  const white = accent.clone().lerp(new THREE.Color('#ffffff'), 0.35);
  const tipColor = s3dComplementaryTip(accent); // complementary wingtips
  const darkPod = new THREE.Color('#18202a');
  const pilotJacket = accent.clone().multiplyScalar(0.88);
  const helmetColor = accent.clone().lerp(new THREE.Color('#ffffff'), 0.45);
  const gloveColor = new THREE.Color('#334155');
  const skinColor = new THREE.Color('#c9976f');
  const toggleColor = accent.clone().lerp(new THREE.Color('#ffffff'), 0.4);

  const group = new THREE.Group();
  group.rotation.order = 'ZYX';

  // Local orientation: +Y is forward (heading/course),
  // +Z is up (altitude), and X is left/right.
  const faces = [];
  const lineSegs = [];
  // Suspension lines live in their own list: they are detail, not structure,
  // so the marker can hide them when small or when the model is huge.
  const suspendSegs = [];

  // Tapered prism between two points (limbs, straps): square-ish section
  // oriented by the segment direction, no caps (joints overlap neighbours).
  const limbPrism = (p0, p1, r0, r1, color) => {
    const d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const dl = Math.hypot(d[0], d[1], d[2]) || 1;
    d[0] /= dl; d[1] /= dl; d[2] /= dl;
    const ref = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    let u = [d[1] * ref[2] - d[2] * ref[1], d[2] * ref[0] - d[0] * ref[2], d[0] * ref[1] - d[1] * ref[0]];
    const ul = Math.hypot(u[0], u[1], u[2]) || 1;
    u = u.map(v => v / ul);
    const v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
    const SIDES = 6;
    const ringAt = (p, r) => {
      const pts = [];
      for (let i = 0; i < SIDES; i++) {
        const a = (i / SIDES) * Math.PI * 2;
        pts.push([p[0] + (u[0] * Math.cos(a) + v[0] * Math.sin(a)) * r,
                  p[1] + (u[1] * Math.cos(a) + v[1] * Math.sin(a)) * r,
                  p[2] + (u[2] * Math.cos(a) + v[2] * Math.sin(a)) * r]);
      }
      return pts;
    };
    const ra = ringAt(p0, r0), rb = ringAt(p1, r1);
    for (let i = 0; i < SIDES; i++) {
      const j = (i + 1) % SIDES;
      faces.push(
        { points: [ra[i], ra[j], rb[j]], color },
        { points: [ra[i], rb[j], rb[i]], color }
      );
    }
  };
  const addBox = (cx, cy, cz, sx, sy, sz, color) => {
    const c = [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]
      .map(([x, y, z]) => [cx + x * sx / 2, cy + y * sy / 2, cz + z * sz / 2]);
    const quads = [[0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]];
    for (const q of quads) faces.push(
      { points: [c[q[0]], c[q[1]], c[q[2]]], color },
      { points: [c[q[0]], c[q[2]], c[q[3]]], color }
    );
  };

  const spanHalf = 9.0;
  const chordHalf = 1.75;
  const arcRadius = 9.2;
  const maxTheta = Math.PI * 0.42;
  const canopyCenterZ = 11.8 - arcRadius;
  const wingSegs = 256;

  /**
   * Parametric wing surface point:
   * u in [-1, 1] across span (left to right)
   * v in [-1, 1] along chord (-1 trailing edge, +1 leading edge)
   */
  const wingPoint = (u, v) => {
    const clampedU = Math.max(-1, Math.min(1, u));
    const absU = Math.abs(clampedU);

    // Smooth elliptical chord taper towards u = ±1 for rounded wingtips
    const chordFactor = Math.sqrt(Math.max(0, 1 - Math.pow(absU, 2.4)));
    const localChord = chordHalf * chordFactor;

    // Even circular arc across the span so curvature is uniform from center to tips
    const theta = clampedU * maxTheta;
    const x = Math.sin(theta) * arcRadius * (spanHalf / (Math.sin(maxTheta) * arcRadius));
    const sweepBack = -1.25 * (clampedU * clampedU) + v * localChord;
    const archZ = canopyCenterZ + Math.cos(theta) * arcRadius;
    const camberZ = (1 - v * v) * 0.45 * chordFactor;
    return [x, sweepBack, archZ + camberZ];
  };

  // 1. Curved ram-air canopy. The hi-detail version uses a denser chordwise
  // grid so the canopy reads as a smooth fabric surface.
  const chordVals = hi
    ? [1, 0.74, 0.46, 0.15, -0.22, -0.58, -1]
    : [1, 0.15, -1];
  for (let i = 0; i < wingSegs; i++) {
    const u0 = -1 + (2 * i) / wingSegs;
    const u1 = -1 + (2 * (i + 1)) / wingSegs;
    const uMid = 0.5 * (u0 + u1);
    const absU = Math.abs(uMid);
    const colFront = absU > 0.78 ? tipColor : (absU > 0.55 ? white : skyBlue);
    const colMid = absU > 0.72 ? tipColor : (absU > 0.48 ? accent : orange);
    const colRear = absU > 0.78 ? tipColor : orange;
    const colAt = v => v > 0.42 ? colFront : (v > -0.55 ? colMid : colRear);
    for (let j = 0; j < chordVals.length - 1; j++) {
      const v0 = chordVals[j];
      const v1 = chordVals[j + 1];
      const p00 = wingPoint(u0, v0);
      const p10 = wingPoint(u1, v0);
      const p11 = wingPoint(u1, v1);
      const p01 = wingPoint(u0, v1);
      const c00 = colAt(v0), c10 = colAt(v0), c11 = colAt(v1), c01 = colAt(v1);
      faces.push(
        { points: [p00, p10, p11], color: [c00, c10, c11] },
        { points: [p00, p11, p01], color: [c00, c11, c01] }
      );
    }
  }

  // 2. Streamlined pod harness (+Y is forward nose/feet): elliptical
  // cross-sections nose->stern so the speedbag reads smooth instead of an
  // 8-triangle octahedron, plus a proud rim band at the cockpit opening.
  const podNose = [0, 3.6, 0.35];
  const podCockpit = [0, 0.6, 0.75];
  const podStern = [0, -0.95, 0.88];
  const podStations = [
    { y: 3.6, w: 0.03, zc: 0.35, h: 0.03 },
    { y: 2.9, w: 0.34, zc: 0.28, h: 0.30 },
    { y: 1.9, w: 0.52, zc: 0.30, h: 0.42 },
    { y: 0.9, w: 0.63, zc: 0.38, h: 0.50 },
    { y: 0.1, w: 0.66, zc: 0.45, h: 0.52 },
    { y: -0.95, w: 0.30, zc: 0.62, h: 0.34 },
    { y: -1.25, w: 0.03, zc: 0.70, h: 0.03 }
  ];
  const POD_SEGS = 10;
  const podRing = (st) => {
    const pts = [];
    for (let i = 0; i < POD_SEGS; i++) {
      const a = (i / POD_SEGS) * Math.PI * 2;
      pts.push([Math.cos(a) * st.w, st.y, st.zc + Math.sin(a) * st.h]);
    }
    return pts;
  };
  const podRings = podStations.map(st => podRing(st));
  for (let s = 0; s < podRings.length - 1; s++) {
    for (let i = 0; i < POD_SEGS; i++) {
      const j = (i + 1) % POD_SEGS;
      faces.push(
        { points: [podRings[s][i], podRings[s][j], podRings[s + 1][j]], color: darkPod },
        { points: [podRings[s][i], podRings[s + 1][j], podRings[s + 1][i]], color: darkPod }
      );
    }
  }
  const rimColor = new THREE.Color('#64748b');
  const rimA = podRing({ y: 0.55, w: 0.68, zc: 0.42, h: 0.54 });
  const rimB = podRing({ y: 0.05, w: 0.69, zc: 0.44, h: 0.55 });
  for (let i = 0; i < POD_SEGS; i++) {
    const j = (i + 1) % POD_SEGS;
    faces.push(
      { points: [rimA[i], rimA[j], rimB[j]], color: rimColor },
      { points: [rimA[i], rimB[j], rimB[i]], color: rimColor }
    );
  }
  // Longitudinal seams (sides + underside stations), speedbar with cords,
  // reserve handle and hip pockets.
  for (const idx of [0, 5, 7, 8]) {
    for (let s = 0; s < podRings.length - 1; s++) lineSegs.push([podRings[s][idx], podRings[s + 1][idx]]);
  }
  addBox(0.66, 0.55, 0.55, 0.12, 0.36, 0.18, new THREE.Color('#991b1b'));
  addBox(-0.64, 0.05, 0.30, 0.14, 0.42, 0.30, darkPod);
  addBox(0.64, 0.05, 0.30, 0.14, 0.42, 0.30, darkPod);

  // 3. Pilot torso seated in pod: elliptical rings hips->neck with a slight
  // back-lean; front segments use the light chest colour.
  const shL = [-0.50, -0.24, 1.24];
  const shR = [0.50, -0.24, 1.24];
  const torsoStations = [
    { z: 0.25, rx: 0.30, ry: 0.22, y: 0.10 },
    { z: 0.55, rx: 0.48, ry: 0.32, y: 0.04 },
    { z: 0.82, rx: 0.47, ry: 0.31, y: -0.04 },
    { z: 1.08, rx: 0.50, ry: 0.33, y: -0.14 },
    { z: 1.26, rx: 0.52, ry: 0.27, y: -0.24 },
    { z: 1.65, rx: 0.20, ry: 0.16, y: -0.30 }
  ];
  const TORSO_SEGS = 12;
  const torsoRing = (st) => {
    const pts = [];
    for (let i = 0; i < TORSO_SEGS; i++) {
      const a = (i / TORSO_SEGS) * Math.PI * 2;
      pts.push([Math.cos(a) * st.rx, st.y + Math.sin(a) * st.ry, st.z]);
    }
    return pts;
  };
  const torsoRings = torsoStations.map(torsoRing);
  for (let s = 0; s < torsoRings.length - 1; s++) {
    for (let i = 0; i < TORSO_SEGS; i++) {
      const j = (i + 1) % TORSO_SEGS;
      const midA = ((i + 0.5) / TORSO_SEGS) * Math.PI * 2;
      const col = s === torsoStations.length - 2 ? skinColor : (Math.sin(midA) > 0.35 ? white : pilotJacket);
      faces.push(
        { points: [torsoRings[s][i], torsoRings[s][j], torsoRings[s + 1][j]], color: col },
        { points: [torsoRings[s][i], torsoRings[s + 1][j], torsoRings[s + 1][i]], color: col }
      );
    }
  }
  const neckTop = [0, -0.30, 1.71];
  const neckRing = torsoRings[torsoRings.length - 1];
  for (let i = 0; i < TORSO_SEGS; i++) {
    const j = (i + 1) % TORSO_SEGS;
    faces.push({ points: [neckRing[i], neckRing[j], neckTop], color: pilotJacket });
  }

  // Shoulder straps: pod sides -> chest -> over the shoulders -> down the
  // back, joined by a sternum strap across the chest.
  const strapColor = new THREE.Color('#1f2937');
  limbPrism([-0.58, 0.30, 0.85], [-0.38, 0.08, 1.42], 0.055, 0.055, strapColor);
  limbPrism([-0.38, 0.08, 1.42], [-0.40, -0.22, 1.62], 0.055, 0.052, strapColor);
  limbPrism([-0.40, -0.22, 1.62], [-0.42, -0.38, 1.05], 0.052, 0.05, strapColor);
  limbPrism([0.58, 0.30, 0.85], [0.38, 0.08, 1.42], 0.055, 0.055, strapColor);
  limbPrism([0.38, 0.08, 1.42], [0.40, -0.22, 1.62], 0.055, 0.052, strapColor);
  limbPrism([0.40, -0.22, 1.62], [0.42, -0.38, 1.05], 0.052, 0.05, strapColor);
  limbPrism([-0.34, 0.17, 1.25], [0, 0.26, 1.25], 0.05, 0.05, strapColor);
  limbPrism([0, 0.26, 1.25], [0.34, 0.17, 1.25], 0.05, 0.05, strapColor);

  // Rounded helmet (ring dome) with a dark visor band across the front.
  const visorColor = new THREE.Color('#0f172a');
  const helmetRings = [
    { z: 1.98, s: 0.30 },
    { z: 1.90, s: 0.66 },
    { z: 1.74, s: 0.94 },
    { z: 1.56, s: 1.0 },
    { z: 1.40, s: 0.86 }
  ];
  const HELM_SEGS = 12;
  const helmPt = (ring, i) => {
    const a = (i / HELM_SEGS) * Math.PI * 2;
    return [Math.cos(a) * 0.33 * ring.s, -0.30 + Math.sin(a) * 0.40 * ring.s, ring.z];
  };
  for (let r = 0; r < helmetRings.length - 1; r++) {
    for (let i = 0; i < HELM_SEGS; i++) {
      const j = (i + 1) % HELM_SEGS;
      const midA = ((i + 0.5) / HELM_SEGS) * Math.PI * 2;
      const col = (r === 2 && Math.sin(midA) > 0.5) ? visorColor : helmetColor;
      faces.push(
        { points: [helmPt(helmetRings[r], i), helmPt(helmetRings[r + 1], i), helmPt(helmetRings[r + 1], j)], color: col },
        { points: [helmPt(helmetRings[r], i), helmPt(helmetRings[r + 1], j), helmPt(helmetRings[r], j)], color: col }
      );
    }
  }

  const helmTopC = [0, -0.30, 2.02];
  for (let i = 0; i < HELM_SEGS; i++) {
    const j = (i + 1) % HELM_SEGS;
    faces.push({ points: [helmPt(helmetRings[0], i), helmPt(helmetRings[0], j), helmTopC], color: helmetColor });
  }

  // 4. Suspension lines: 2 spanwise stations per side. Anchors stop just
  // under the zero-thickness canopy shell so a 1 px line never pokes through
  // the surface (the canopy occludes the end via depth testing).
  const riserL = [-0.45, 0.35, 1.45];
  const riserR = [0.45, 0.35, 1.45];
  const attach = (u, v, drop = 0.25) => {
    const p = wingPoint(u, v);
    p[2] -= drop;
    return p;
  };
  const lineTargets = [-0.70, -0.28, 0.28, 0.70];
  for (const u of lineTargets) {
    const anchor = u < 0 ? riserL : riserR;
    suspendSegs.push(
      [anchor, attach(u, 0.55)],
      [anchor, attach(u, -0.55)]
    );
  }
  lineSegs.push([riserL, podCockpit], [riserR, podCockpit]);

  // 5. Arms, gloved hands holding brake toggles, and brake lines going up to trailing edge
  const elbowL = [-0.72, -0.10, 0.85];
  const elbowR = [0.72, -0.10, 0.85];
  const handL = [-0.54, 0.18, 1.28];
  const handR = [0.54, 0.18, 1.28];

  const addArmAndHand = (sh, elbow, hand, sideSign) => {
    const s = sideSign * 0.12;
    limbPrism([sideSign * 0.38, -0.22, 1.30], sh, 0.135, 0.11, pilotJacket);
    limbPrism(sh, elbow, 0.11, 0.085, pilotJacket);
    limbPrism(elbow, hand, 0.085, 0.065, pilotJacket);
    // Gloved hand gripping brake toggle: short prism past the hand point.
    const gDir = [hand[0] - elbow[0], hand[1] - elbow[1], hand[2] - elbow[2]];
    const gl = Math.hypot(gDir[0], gDir[1], gDir[2]) || 1;
    const gEnd = [hand[0] + gDir[0] / gl * 0.24, hand[1] + gDir[1] / gl * 0.24, hand[2] + gDir[2] / gl * 0.24];
    limbPrism(hand, gEnd, 0.088, 0.068, gloveColor);

    // Brake toggle and brake line extending up to canopy trailing edge
    const toggleTop = [hand[0], hand[1], hand[2] + 0.18];
    const toggleBot = [hand[0], hand[1], hand[2] - 0.16];
    faces.push({
      points: [
        toggleTop,
        [toggleBot[0] + s * 0.6, toggleBot[1], toggleBot[2]],
        [toggleBot[0] - s * 0.6, toggleBot[1], toggleBot[2]]
      ],
      color: toggleColor
    });
    lineSegs.push([toggleTop, toggleBot]);
    // Brake line ends just inside the wing tip (u=±0.9), mid-chord (v=0).
    suspendSegs.push([toggleTop, attach(sideSign * 0.9, 0)]);
  };

  addArmAndHand(shL, elbowL, handL, -1);
  addArmAndHand(shR, elbowR, handR, 1);

  if (hi) {
    group.add(s3dMeshFromFaces(faces, 1, { pbr: true, material: 'fabric' }));
  } else {
    group.add(s3dMeshFromFaces(faces));
  }
  group.add(s3dLinesFromSegments(lineSegs, 0x0b121a, hi ? 0.42 : 0.62));
  // Pale, thin suspension lines at low alpha: real lines nearly disappear at
  // marker scale, while dark ones read as heavy cables.
  const suspension = s3dLinesFromSegments(suspendSegs, 0xdbe4ec, hi ? 0.25 : 0.38);
  if (suspension) {
    suspension.userData.s3dSuspensionLines = true;
    group.add(suspension);
  }
  return group;
}

function s3dHangGliderModel(colorHex, quality = 1) {
  const THREE = _THREE();
  if (!THREE) return null;
  const hi = quality >= 2;
  const accent = new THREE.Color(_resolveColor(colorHex, _theme().accent));
  const sailWhite = accent.clone();
  const sailMid = accent.clone().multiplyScalar(0.88);
  const sailUnder = accent.clone().multiplyScalar(0.72);
  const leadingEdgeDark = accent.clone().multiplyScalar(0.55);
  const aluminumTube = accent.clone().multiplyScalar(0.55);
  const harnessBody = new THREE.Color('#18202a');
  // The pilot's gear and the wingtip decoration keep natural colours — only
  // the sail panels carry the marker/track colour, so selecting or replaying
  // an aircraft never repaints the pilot.
  const harnessStripe = new THREE.Color('#47586b');
  const helmetColor = new THREE.Color('#e2e8f0');
  const visorColor = new THREE.Color('#0f172a');
  const gloveColor = new THREE.Color('#334155');

  const group = new THREE.Group();
  group.rotation.order = 'ZYX';

  const faces = [];
  const lineSegs = [];
  const riggingSegs = [];
  const wingLineSegs = [];

  const addQuad = (p0, p1, p2, p3, c0, c1 = c0, c2 = c0, c3 = c0) => {
    // Centroid split avoids warped quad diagonals.
    const pc = [(p0[0]+p1[0]+p2[0]+p3[0])/4, (p0[1]+p1[1]+p2[1]+p3[1])/4, (p0[2]+p1[2]+p2[2]+p3[2])/4];
    const cc = c0.clone().add(c1).add(c2).add(c3).multiplyScalar(0.25);
    faces.push(
      { points: [p0, p1, pc], color: [c0, c1, cc] },
      { points: [p1, p2, pc], color: [c1, c2, cc] },
      { points: [p2, p3, pc], color: [c2, c3, cc] },
      { points: [p3, p0, pc], color: [c3, c0, cc] }
    );
  };

  // 1. Swept Delta Flex-Wing Double-Surface Sail with billow & washout (+Y forward, +Z up)
  const wingStationsBase = [
    { s: 0.00, x: 0.00, leY: 3.10, teY: -0.75, zBase: 1.95, camber: 0.34, billow: 0.00 },
    { s: 0.12, x: 1.22, leY: 2.46, teY: -0.69, zBase: 1.91, camber: 0.33, billow: 0.12 },
    { s: 0.22, x: 2.25, leY: 1.92, teY: -0.62, zBase: 1.88, camber: 0.32, billow: 0.22 },
    { s: 0.35, x: 3.58, leY: 1.22, teY: -0.77, zBase: 1.82, camber: 0.29, billow: 0.27 },
    { s: 0.48, x: 4.90, leY: 0.52, teY: -0.95, zBase: 1.76, camber: 0.26, billow: 0.30 },
    { s: 0.62, x: 6.32, leY: -0.24, teY: -1.37, zBase: 1.69, camber: 0.21, billow: 0.27 },
    { s: 0.76, x: 7.75, leY: -1.00, teY: -1.78, zBase: 1.62, camber: 0.16, billow: 0.22 },
    { s: 0.88, x: 8.80, leY: -1.59, teY: -2.10, zBase: 1.57, camber: 0.10, billow: 0.13 },
    { s: 1.00, x: 9.85, leY: -2.18, teY: -2.42, zBase: 1.52, camber: 0.04, billow: 0.05 }
  ];
  const densifyStations = (list, parts = 3) => {
    const out = [];
    for (let i = 0; i < list.length - 1; i++) {
      const a = list[i], b = list[i + 1];
      out.push(a);
      for (let j = 1; j < parts; j++) {
        const f = j / parts;
        out.push({
          s: a.s + (b.s - a.s) * f,
          x: a.x + (b.x - a.x) * f,
          leY: a.leY + (b.leY - a.leY) * f,
          teY: a.teY + (b.teY - a.teY) * f,
          zBase: a.zBase + (b.zBase - a.zBase) * f,
          camber: a.camber + (b.camber - a.camber) * f,
          billow: a.billow + (b.billow - a.billow) * f
        });
      }
    }
    out.push(list[list.length - 1]);
    return out;
  };
  const wingStations = hi ? densifyStations(wingStationsBase, 3) : wingStationsBase;
  // Static cloth ripple between battens (hi only; endpoints stay smooth).
  if (hi) for (const st of wingStations) st.zBase += Math.sin(st.s * Math.PI * 14) * 0.015;

  const noseTip = [0, 3.35, 1.92];
  const st0 = wingStations[0];
  const st1L = [-wingStations[1].x, wingStations[1].leY, wingStations[1].zBase];
  const st1R = [wingStations[1].x, wingStations[1].leY, wingStations[1].zBase];
  faces.push(
    { points: [noseTip, [0, st0.leY, st0.zBase + 0.10], st1R], color: leadingEdgeDark },
    { points: [noseTip, st1L, [0, st0.leY, st0.zBase + 0.10]], color: leadingEdgeDark },
    { points: [noseTip, st1R, [0, st0.leY, st0.zBase - 0.12]], color: leadingEdgeDark },
    { points: [noseTip, [0, st0.leY, st0.zBase - 0.12], st1L], color: leadingEdgeDark }
  );
  wingLineSegs.push([noseTip, st1L], [noseTip, st1R]);

  for (const side of [-1, 1]) {
    for (let i = 0; i < wingStations.length - 1; i++) {
      const a = wingStations[i];
      const b = wingStations[i + 1];

      const ax = side * a.x;
      const bx = side * b.x;

      const aSleeveY = a.teY + (a.leY - a.teY) * 0.82;
      const bSleeveY = b.teY + (b.leY - b.teY) * 0.82;
      const aRidgeY = a.teY + (a.leY - a.teY) * 0.58;
      const bRidgeY = b.teY + (b.leY - b.teY) * 0.58;

      const leA = [ax, a.leY, a.zBase];
      const leB = [bx, b.leY, b.zBase];

      const slvTopA = [ax, aSleeveY, a.zBase + a.camber * 0.72];
      const slvTopB = [bx, bSleeveY, b.zBase + b.camber * 0.72];

      const rdgTopA = [ax, aRidgeY, a.zBase + a.camber];
      const rdgTopB = [bx, bRidgeY, b.zBase + b.camber];

      const rdgBotA = [ax, aRidgeY, a.zBase - a.camber * 0.25];
      const rdgBotB = [bx, bRidgeY, b.zBase - b.camber * 0.25];

      const teA = [ax, a.teY, a.zBase + a.billow];
      const teB = [bx, b.teY, b.zBase + b.billow];

      const sMid = (a.s + b.s) * 0.5;
      const isOuterPanel = sMid > 0.48 && sMid <= 0.76;
      const isTipPanel = sMid > 0.76;
      const mainColA = isOuterPanel ? sailWhite : accent;
      const mainColB = isOuterPanel ? sailWhite : accent;
      // Wingtip decoration is the complementary colour of the sail so the
      // tips always read as a deliberate two-tone accent against it.
      const tipDecor = s3dComplementaryTip(accent);
      const rearColA = isOuterPanel ? sailMid : (isTipPanel ? tipDecor : sailWhite);
      const rearColB = isOuterPanel ? sailMid : (isTipPanel ? tipDecor : sailWhite);
      // preserve original white accent near mid span
      if (!isOuterPanel && !isTipPanel && b.s >= 0.48 && b.s <= 0.49) { /* keep accent */ }
      if (!isOuterPanel && !isTipPanel && a.s >= 0.22 && b.s <= 0.48) { /* inner-mid panel */ }

      if (side === 1) {
        addQuad(leA, leB, slvTopB, slvTopA, leadingEdgeDark);
        addQuad(slvTopA, slvTopB, rdgTopB, rdgTopA, mainColA, mainColB, mainColB, mainColA);
        addQuad(rdgTopA, rdgTopB, teB, teA, rearColA, rearColB, rearColB, rearColA);

        addQuad(leB, leA, rdgBotA, rdgBotB, leadingEdgeDark, leadingEdgeDark, sailUnder, sailUnder);
        addQuad(rdgBotB, rdgBotA, teA, teB, sailUnder, sailUnder, rearColA, rearColB);
      } else {
        addQuad(leB, leA, slvTopA, slvTopB, leadingEdgeDark);
        addQuad(slvTopB, slvTopA, rdgTopA, rdgTopB, mainColB, mainColA, mainColA, mainColB);
        addQuad(rdgTopB, rdgTopA, teA, teB, rearColB, rearColA, rearColA, rearColB);

        addQuad(leA, leB, rdgBotB, rdgBotA, leadingEdgeDark, leadingEdgeDark, sailUnder, sailUnder);
        addQuad(rdgBotA, rdgBotB, teB, teA, sailUnder, sailUnder, rearColB, rearColA);
      }

      wingLineSegs.push([leA, leB], [teA, teB], [slvTopA, slvTopB]);
    }
  }

  // 2. Keel Tube, Kingpost Mast, A-Frame Control Bar & Rigging Wires
  const keelFwd = [0, 3.05, 1.86];
  const keelHang = [0, 1.05, 1.84];
  const keelAft = [0, -1.35, 1.88];
  const kingpostTop = [0, 1.05, 3.45];

  const baseBarL = [-1.45, 1.32, 0.12];
  const baseBarR = [1.45, 1.32, 0.12];

  lineSegs.push(
    [keelFwd, keelAft],
    [keelHang, kingpostTop],
    [keelHang, baseBarL],
    [keelHang, baseBarR],
    [baseBarL, baseBarR]
  );

  const tubeHalf = 0.045;
  addQuad(
    [-tubeHalf, keelHang[1], keelHang[2]],
    [tubeHalf, keelHang[1], keelHang[2]],
    [baseBarR[0] + tubeHalf, baseBarR[1], baseBarR[2]],
    [baseBarR[0] - tubeHalf, baseBarR[1], baseBarR[2]],
    aluminumTube
  );
  addQuad(
    [-tubeHalf, keelHang[1], keelHang[2]],
    [tubeHalf, keelHang[1], keelHang[2]],
    [baseBarL[0] + tubeHalf, baseBarL[1], baseBarL[2]],
    [baseBarL[0] - tubeHalf, baseBarL[1], baseBarL[2]],
    aluminumTube
  );
  addQuad(
    [baseBarL[0], baseBarL[1] - tubeHalf, baseBarL[2]],
    [baseBarR[0], baseBarR[1] - tubeHalf, baseBarR[2]],
    [baseBarR[0], baseBarR[1] + tubeHalf, baseBarR[2]],
    [baseBarL[0], baseBarL[1] + tubeHalf, baseBarL[2]],
    aluminumTube
  );
  // Kingpost mast ribbon (the mast line in lineSegs stays as its edge pair).
  addQuad(
    [-tubeHalf, keelHang[1], keelHang[2]],
    [tubeHalf, keelHang[1], keelHang[2]],
    [tubeHalf, kingpostTop[1], kingpostTop[2]],
    [-tubeHalf, kingpostTop[1], kingpostTop[2]],
    aluminumTube
  );

  const midWingL = [-4.90, 0.52, 1.76];
  const midWingR = [4.90, 0.52, 1.76];
  const outerWingL = [-7.75, -1.00, 1.62];
  const outerWingR = [7.75, -1.00, 1.62];

  // Rigging wires (kingpost cables + side wires): flagged like paraglider
  // suspension lines so they hide below 60 px marker size.
  riggingSegs.push(
    [kingpostTop, keelFwd],
    [kingpostTop, keelAft],
    [kingpostTop, midWingL],
    [kingpostTop, midWingR],
    [kingpostTop, outerWingL],
    [kingpostTop, outerWingR],
    [baseBarL, keelFwd],
    [baseBarR, keelFwd],
    [baseBarL, keelAft],
    [baseBarR, keelAft],
    [baseBarL, midWingL],
    [baseBarR, midWingR],
    [baseBarL, outerWingL],
    [baseBarR, outerWingR]
  );

  // Wingtip wands extending aft from the sail tips.
  const tipSt = wingStations[wingStations.length - 1];
  lineSegs.push(
    [[tipSt.x, tipSt.leY, tipSt.zBase], [tipSt.x + 0.22, tipSt.leY - 0.68, tipSt.zBase - 0.10]],
    [[-tipSt.x, tipSt.leY, tipSt.zBase], [-tipSt.x - 0.22, tipSt.leY - 0.68, tipSt.zBase - 0.10]]
  );

  // Reflex bridles: tip leading edge down to the trailing-edge undersurface.
  riggingSegs.push(
    [[tipSt.x, tipSt.leY, tipSt.zBase], [tipSt.x * 0.96, tipSt.teY + 0.35, tipSt.zBase - 0.20]],
    [[-tipSt.x, tipSt.leY, tipSt.zBase], [-tipSt.x * 0.96, tipSt.teY + 0.35, tipSt.zBase - 0.20]]
  );
  // Speedbar hanging below the front of the control frame.
  const speedL = [-0.85, 1.55, -0.30], speedR = [0.85, 1.55, -0.30];
  lineSegs.push([baseBarL, speedL], [baseBarR, speedR], [speedL, speedR]);

  // 3. Prone Pilot in Streamlined Cocoon/Pod Harness Suspended Beneath Keel
  const hangStrapTop = [0, 0.95, 1.84];
  const harnessHangPt = [0, 0.72, 0.52];
  riggingSegs.push([hangStrapTop, harnessHangPt]);

  // Tapered prism between two points (limbs, straps), as on the paraglider.
  const limbPrism = (p0, p1, r0, r1, color) => {
    const d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const dl = Math.hypot(d[0], d[1], d[2]) || 1;
    d[0] /= dl; d[1] /= dl; d[2] /= dl;
    const ref = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    let u = [d[1] * ref[2] - d[2] * ref[1], d[2] * ref[0] - d[0] * ref[2], d[0] * ref[1] - d[1] * ref[0]];
    const ul = Math.hypot(u[0], u[1], u[2]) || 1;
    u = u.map(v => v / ul);
    const v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
    const SIDES = 6;
    const ringAt = (p, r) => {
      const pts = [];
      for (let i = 0; i < SIDES; i++) {
        const a = (i / SIDES) * Math.PI * 2;
        pts.push([p[0] + (u[0] * Math.cos(a) + v[0] * Math.sin(a)) * r,
                  p[1] + (u[1] * Math.cos(a) + v[1] * Math.sin(a)) * r,
                  p[2] + (u[2] * Math.cos(a) + v[2] * Math.sin(a)) * r]);
      }
      return pts;
    };
    const ra = ringAt(p0, r0), rb = ringAt(p1, r1);
    for (let i = 0; i < SIDES; i++) {
      const j = (i + 1) % SIDES;
      faces.push(
        { points: [ra[i], ra[j], rb[j]], color },
        { points: [ra[i], rb[j], rb[i]], color }
      );
    }
  };

  // Prone torso: elliptical rings hips->neck (paraglider-style construction
  // rotated prone), shoulder ring widest, stripe band across the back.
  const skinColor = new THREE.Color('#c9976f');
  const torsoStations = [
    { y: -0.35, rx: 0.20, rz: 0.24, zc: 0.38 },
    { y: 0.10, rx: 0.30, rz: 0.28, zc: 0.42 },
    { y: 0.65, rx: 0.33, rz: 0.30, zc: 0.46 },
    { y: 1.05, rx: 0.35, rz: 0.30, zc: 0.50 },
    { y: 1.28, rx: 0.32, rz: 0.27, zc: 0.52 },
    { y: 1.45, rx: 0.16, rz: 0.18, zc: 0.54 }
  ];
  const TORSO_SEGS = 12;
  const torsoRing = (st) => {
    const pts = [];
    for (let i = 0; i < TORSO_SEGS; i++) {
      const a = (i / TORSO_SEGS) * Math.PI * 2;
      pts.push([Math.cos(a) * st.rx, st.y, st.zc + Math.sin(a) * st.rz]);
    }
    return pts;
  };
  const torsoRings = torsoStations.map(torsoRing);
  for (let s = 0; s < torsoRings.length - 1; s++) {
    for (let i = 0; i < TORSO_SEGS; i++) {
      const j = (i + 1) % TORSO_SEGS;
      const midA = ((i + 0.5) / TORSO_SEGS) * Math.PI * 2;
      const col = s === torsoStations.length - 2 ? skinColor : (s === 3 && Math.sin(midA) > 0.35 ? harnessStripe : harnessBody);
      faces.push(
        { points: [torsoRings[s][i], torsoRings[s][j], torsoRings[s + 1][j]], color: col },
        { points: [torsoRings[s][i], torsoRings[s + 1][j], torsoRings[s + 1][i]], color: col }
      );
    }
  }
  const neckTop = [0, 1.52, 0.56];
  const neckRing = torsoRings[torsoRings.length - 1];
  for (let i = 0; i < TORSO_SEGS; i++) {
    const j = (i + 1) % TORSO_SEGS;
    faces.push({ points: [neckRing[i], neckRing[j], neckTop], color: skinColor });
  }
  // Shoulder straps over the back, joined across the chest.
  const strapColor = new THREE.Color('#1f2937');
  limbPrism([-0.30, 0.05, 0.62], [-0.24, 0.85, 0.80], 0.05, 0.05, strapColor);
  limbPrism([-0.24, 0.85, 0.80], [-0.15, 1.35, 0.82], 0.05, 0.048, strapColor);
  limbPrism([0.30, 0.05, 0.62], [0.24, 0.85, 0.80], 0.05, 0.05, strapColor);
  limbPrism([0.24, 0.85, 0.80], [0.15, 1.35, 0.82], 0.05, 0.048, strapColor);
  limbPrism([-0.24, 0.95, 0.80], [0.24, 0.95, 0.80], 0.045, 0.045, strapColor);
  // Boot fairings at the pod tail.
  faces.push(
    { points: [[-0.16, -1.52, 0.40], [-0.04, -1.58, 0.42], [-0.10, -1.86, 0.30]], color: harnessBody },
    { points: [[0.16, -1.52, 0.40], [0.04, -1.58, 0.42], [0.10, -1.86, 0.30]], color: harnessBody }
  );
  // Ring-dome helmet (paraglider-style), axis tilted prone: rings along Y
  // from neck to face, dark visor band on the lower-front segments.
  const helmetStations = [
    { y: 1.42, r: 0.14, zc: 0.62 },
    { y: 1.58, r: 0.23, zc: 0.64 },
    { y: 1.74, r: 0.26, zc: 0.66 },
    { y: 1.88, r: 0.22, zc: 0.62 },
    { y: 1.96, r: 0.13, zc: 0.56 }
  ];
  const HELM_SEGS = 12;
  const helmPt = (st, i) => {
    const a = (i / HELM_SEGS) * Math.PI * 2;
    return [Math.cos(a) * st.r, st.y, st.zc + Math.sin(a) * st.r * 0.9];
  };
  for (let r = 0; r < helmetStations.length - 1; r++) {
    for (let i = 0; i < HELM_SEGS; i++) {
      const j = (i + 1) % HELM_SEGS;
      const midA = ((i + 0.5) / HELM_SEGS) * Math.PI * 2;
      const col = (r === 2 && Math.sin(midA) < -0.3) || (r === 3 && Math.sin(midA) < 0.2) ? visorColor : helmetColor;
      faces.push(
        { points: [helmPt(helmetStations[r], i), helmPt(helmetStations[r + 1], i), helmPt(helmetStations[r + 1], j)], color: col },
        { points: [helmPt(helmetStations[r], i), helmPt(helmetStations[r + 1], j), helmPt(helmetStations[r], j)], color: col }
      );
    }
  }
  const helmFaceC = [0, 2.02, 0.52];
  const helmLast = helmetStations[helmetStations.length - 1];
  for (let i = 0; i < HELM_SEGS; i++) {
    const j = (i + 1) % HELM_SEGS;
    faces.push({ points: [helmPt(helmLast, i), helmPt(helmLast, j), helmFaceC], color: visorColor });
  }

  // Arms: deltoid-capped tapered prisms to gloved hands gripping the base bar.
  const shL = [-0.32, 1.28, 0.52], shR = [0.32, 1.28, 0.52];
  const elbowL = [-0.68, 1.02, 0.26], elbowR = [0.68, 1.02, 0.26];
  const handL = [-0.95, 1.32, 0.12], handR = [0.95, 1.32, 0.12];
  const addArmAndHand = (sh, elbow, hand) => {
    limbPrism(sh, elbow, 0.135, 0.11, harnessBody);
    limbPrism(elbow, hand, 0.11, 0.085, harnessBody);
    const gDir = [hand[0] - elbow[0], hand[1] - elbow[1], hand[2] - elbow[2]];
    const gl = Math.hypot(gDir[0], gDir[1], gDir[2]) || 1;
    const gEnd = [hand[0] + gDir[0] / gl * 0.24, hand[1] + gDir[1] / gl * 0.24, hand[2] + gDir[2] / gl * 0.24];
    limbPrism(hand, gEnd, 0.088, 0.068, gloveColor);
  };
  addArmAndHand(shL, elbowL, handL);
  addArmAndHand(shR, elbowR, handR);

  if (hi) {
    group.add(s3dMeshFromFaces(faces, 1, { pbr: true, material: 'fabric' }));
  } else {
    group.add(s3dMeshFromFaces(faces));
  }
  group.add(s3dLinesFromSegments(lineSegs, 0x0b121a, hi ? 0.4 : 0.45));
  // On-wing seam/batten lines softened so they read as stitching, not wireframe.
  const wingLines = s3dLinesFromSegments(wingLineSegs, 0x0b121a, hi ? 0.18 : 0.28);
  if (wingLines) group.add(wingLines);
  // Pale, thin rigging wires at low alpha like paraglider suspension lines:
  // dark ones read as heavy cables at marker scale.
  const rigging = s3dLinesFromSegments(riggingSegs, 0xdbe4ec, hi ? 0.12 : 0.16);
  if (rigging) {
    rigging.userData.s3dSuspensionLines = true;
    group.add(rigging);
  }
  return group;
}

function s3dHelicopterHi(colorHex) {
  const THREE = _THREE();
  if (!THREE) return null;
  const primary = new THREE.Color(_resolveColor(colorHex, _theme().accent));
  const secondary = primary.clone().multiplyScalar(0.62);
  const stripe = primary.clone().lerp(new THREE.Color('#ffffff'), 0.35);
  const glass = new THREE.Color('#0b1722');
  const darkMetal = new THREE.Color('#1e293b');
  const rotorDark = new THREE.Color('#0f172a');

  const group = new THREE.Group();
  group.rotation.order = 'ZYX';
  const bodyFaces = [];
  const metalFaces = [];
  const diskFaces = [];
  const lineSegs = [];
  let faceCenter = null;
  const addQuad = (target, p0, p1, p2, p3, c0, c1 = c0, c2 = c0, c3 = c0) => {
    target.push(
      { points: [p0, p1, p2], color: [c0, c1, c2], center: faceCenter },
      { points: [p0, p2, p3], color: [c0, c2, c3], center: faceCenter }
    );
  };

  // 1. Smooth fuselage, cabin and tail boom.
  const SIDES = 16;
  const rings = [
    { y: 4.75, rx: 0.04, zTop: 0.00, zBot: -0.05, noseExt: 0.14 },
    { y: 4.10, rx: 0.48, zTop: 0.34, zBot: -0.44 },
    { y: 3.20, rx: 0.82, zTop: 0.70, zBot: -0.72 },
    { y: 1.55, rx: 1.10, zTop: 1.46, zBot: -0.92 },
    { y: -0.50, rx: 1.00, zTop: 1.30, zBot: -0.78 },
    { y: -1.65, rx: 0.94, zTop: 1.40, zBot: -0.76 },
    { y: -4.00, rx: 0.50, zTop: 1.00, zBot: -0.28 },
    { y: -6.50, rx: 0.28, zTop: 0.82, zBot: 0.10 },
    { y: -8.90, rx: 0.12, zTop: 0.92, zBot: 0.34, tailExt: 0.08 }
  ];
  const colorAt = (r, k) => {
    const a = (k / SIDES) * Math.PI * 2;
    const top = Math.cos(a);
    const t = (1 - top) / 2;
    if (r.y < 4.4 && r.y > 2.6 && top > 0.35) return glass;
    if (r.y < 2.2 && r.y > 0.6 && (k === 2 || k === 10)) return glass;
    if (k === 3 || k === 9) return stripe;
    return primary.clone().lerp(secondary, t);
  };
  bodyFaces.push(...s3dTubeFaces(rings, SIDES, colorAt));

  // 2. Vertical fin and horizontal stabiliser.
  faceCenter = [0, -8.0, 1.3];
  const finRootLe = [0, -7.45, 0.85], finRootTe = [0, -9.25, 0.45];
  const finTipLe = [0, -8.95, 2.75], finTipTe = [0, -9.85, 2.75];
  for (const side of [-1, 1]) {
    const dx = side * 0.06;
    const rLe = [dx, finRootLe[1], finRootLe[2]], rTe = [dx, finRootTe[1], finRootTe[2]];
    const tLe = [dx, finTipLe[1], finTipLe[2]], tTe = [dx, finTipTe[1], finTipTe[2]];
    if (side === 1) addQuad(bodyFaces, rLe, tLe, tTe, rTe, primary, stripe, stripe, primary);
    else addQuad(bodyFaces, tLe, rLe, rTe, tTe, stripe, primary, primary, stripe);
  }
  faceCenter = [0, -8.3, 0.72];
  addQuad(bodyFaces,
    [-2.05, -7.95, 0.72], [2.05, -7.95, 0.72],
    [2.05, -8.65, 0.72], [-2.05, -8.65, 0.72], stripe, stripe, stripe, stripe);
  addQuad(bodyFaces,
    [-2.05, -7.95, 0.68], [2.05, -7.95, 0.68],
    [2.05, -8.65, 0.68], [-2.05, -8.65, 0.68], secondary, secondary, secondary, secondary);

  // 3. Main and tail rotor blades (thin quads) plus a translucent disk.
  const hub = [0, 0.05, 2.45];
  const mainR = 7.8;
  for (let b = 0; b < 4; b++) {
    const ang = (b / 4) * Math.PI * 2 + 0.25;
    const dx = Math.cos(ang), dy = Math.sin(ang);
    const p0 = [hub[0] + dx * 0.25, hub[1] + dy * 0.25, hub[2] + 0.02];
    const p1 = [hub[0] + dx * mainR, hub[1] + dy * mainR, hub[2] + 0.02];
    const p2 = [p1[0] - dy * 0.18, p1[1] + dx * 0.18, p1[2]];
    const p3 = [p0[0] - dy * 0.12, p0[1] + dx * 0.12, p0[2]];
    faceCenter = [0, hub[1], hub[2]];
    addQuad(metalFaces, p0, p1, p2, p3, rotorDark);
  }
  for (let i = 0; i < 40; i++) {
    const a0 = (i / 40) * Math.PI * 2;
    const a1 = ((i + 1) / 40) * Math.PI * 2;
    diskFaces.push({
      points: [hub, [hub[0] + Math.cos(a0) * mainR, hub[1] + Math.sin(a0) * mainR, hub[2]],
        [hub[0] + Math.cos(a1) * mainR, hub[1] + Math.sin(a1) * mainR, hub[2]]],
      color: [primary.clone().lerp(new THREE.Color('#ffffff'), 0.6),
        primary.clone().lerp(new THREE.Color('#ffffff'), 0.5),
        primary.clone().lerp(new THREE.Color('#ffffff'), 0.5)]
    });
  }
  // Tail rotor blades in the YZ plane.
  const tr = [0.34, -8.85, 1.85];
  for (let b = 0; b < 4; b++) {
    const ang = (b / 4) * Math.PI * 2 + 0.35;
    const dy = Math.cos(ang), dz = Math.sin(ang);
    const p0 = [tr[0], tr[1] + dy * 0.15, tr[2] + dz * 0.15];
    const p1 = [tr[0], tr[1] + dy * 1.25, tr[2] + dz * 1.25];
    const p2 = [p0[0] + 0.04, p1[1], p1[2]];
    const p3 = [p0[0] + 0.04, p0[1], p0[2]];
    faceCenter = tr;
    addQuad(metalFaces, p0, p1, p2, p3, rotorDark);
  }
  for (let i = 0; i < 24; i++) {
    const a0 = (i / 24) * Math.PI * 2;
    const a1 = ((i + 1) / 24) * Math.PI * 2;
    diskFaces.push({
      points: [tr, [tr[0], tr[1] + Math.cos(a0) * 1.25, tr[2] + Math.sin(a0) * 1.25],
        [tr[0], tr[1] + Math.cos(a1) * 1.25, tr[2] + Math.sin(a1) * 1.25]],
      color: [primary.clone().lerp(new THREE.Color('#ffffff'), 0.6),
        primary.clone().lerp(new THREE.Color('#ffffff'), 0.5),
        primary.clone().lerp(new THREE.Color('#ffffff'), 0.5)]
    });
  }

  // 4. Skids and mast (structural lines).
  const skidX = 1.25, skidZ = -1.85;
  for (const side of [-1, 1]) {
    const sx = side * skidX;
    lineSegs.push(
      [[sx, 2.35, skidZ], [sx, -1.75, skidZ]],
      [[sx, 2.35, skidZ], [sx, 2.75, skidZ + 0.25]],
      [[side * 0.75, 1.15, -0.75], [sx, 1.15, skidZ]],
      [[side * 0.75, -1.05, -0.70], [sx, -1.05, skidZ]]
    );
  }
  lineSegs.push([[0, 0.05, 1.55], [0, 0.05, 2.45]]);

  const body = s3dMeshFromFaces(bodyFaces, 1, { pbr: true, material: 'body', renderOrder: 1 });
  if (body) group.add(body);
  const metalMesh = s3dMeshFromFaces(metalFaces, 1, { pbr: true, material: 'metal', renderOrder: 2 });
  if (metalMesh) group.add(metalMesh);
  const disk = s3dMeshFromFaces(diskFaces, 0.13, { renderOrder: 3 });
  if (disk) group.add(disk);
  group.add(s3dLinesFromSegments(lineSegs, darkMetal, 0.7));
  return group;
}

function s3dHelicopterModel(colorHex, quality = 1) {
  if (quality >= 2) return s3dHelicopterHi(colorHex);
  const THREE = _THREE();
  if (!THREE) return null;
  const primary = new THREE.Color(_resolveColor(colorHex, _theme().accent));
  const secondary = primary.clone().multiplyScalar(0.62);
  const stripeAccent = primary.clone().lerp(new THREE.Color('#ffffff'), 0.35);
  const canopyGlass = new THREE.Color('#0f172a');
  const canopyHighlight = primary.clone().lerp(new THREE.Color('#ffffff'), 0.45);
  const darkMetal = new THREE.Color('#1e293b');
  const rotorDiskFill = primary.clone().lerp(new THREE.Color('#ffffff'), 0.55);
  const rotorDiskInner = primary.clone().lerp(new THREE.Color('#ffffff'), 0.3);
  const streakColor = primary.clone().lerp(new THREE.Color('#ffffff'), 0.7);

  const group = new THREE.Group();
  group.rotation.order = 'ZYX';

  const faces = [];
  const diskFaces = [];
  const streakFaces = [];
  const lineSegs = [];
  const diskRimSegs = [];
  const streakArcSegs = [];

  const addQuad = (targetFaces, p0, p1, p2, p3, c0, c1 = c0, c2 = c0, c3 = c0) => {
    targetFaces.push(
      { points: [p0, p1, p2], color: [c0, c1, c2] },
      { points: [p0, p2, p3], color: [c0, c2, c3] }
    );
  };

  // 1. Bold Streamlined Fuselage Pod & Large Dark Cockpit Canopy (+Y nose, -Y tail)
  const noseTip = [0, 4.75, -0.05];
  const noseCrown = [0, 3.85, 0.42];
  const noseChin = [0, 3.70, -0.58];
  const noseL = [-0.62, 3.75, -0.08];
  const noseR = [0.62, 3.75, -0.08];

  const cabTop = [0, 1.55, 1.48];
  const cabBot = [0, 1.55, -0.92];
  const cabL = [-1.12, 1.55, 0.22];
  const cabR = [1.12, 1.55, 0.22];

  const aftTop = [0, -1.65, 1.42];
  const aftBot = [0, -1.65, -0.78];
  const aftL = [-0.95, -1.65, 0.28];
  const aftR = [0.95, -1.65, 0.28];

  faces.push(
    { points: [noseTip, noseL, noseCrown], color: [canopyGlass, canopyGlass, canopyHighlight] },
    { points: [noseTip, noseCrown, noseR], color: [canopyGlass, canopyHighlight, canopyGlass] },
    { points: [noseCrown, noseL, cabL], color: [canopyHighlight, canopyGlass, canopyGlass] },
    { points: [noseCrown, cabL, cabTop], color: [canopyHighlight, canopyGlass, canopyHighlight] },
    { points: [noseCrown, cabR, noseR], color: [canopyHighlight, canopyGlass, canopyGlass] },
    { points: [noseCrown, cabTop, cabR], color: [canopyHighlight, canopyHighlight, canopyGlass] }
  );

  faces.push(
    { points: [noseTip, noseChin, noseL], color: primary },
    { points: [noseTip, noseR, noseChin], color: primary },
    { points: [noseChin, cabBot, cabL], color: secondary },
    { points: [noseChin, cabL, noseL], color: primary },
    { points: [noseChin, cabR, cabBot], color: secondary },
    { points: [noseChin, noseR, cabR], color: primary }
  );

  addQuad(faces, cabTop, cabL, aftL, aftTop, primary, primary, primary, primary);
  addQuad(faces, cabTop, aftTop, aftR, cabR, primary, primary, primary, primary);
  addQuad(faces, cabL, cabBot, aftBot, aftL, stripeAccent, secondary, secondary, stripeAccent);
  addQuad(faces, cabBot, cabR, aftR, aftBot, secondary, stripeAccent, stripeAccent, secondary);

  // 2. Single-Piece Tapered Tail Boom & Swept Vertical Fin
  const boomTop = [0, -8.90, 0.92];
  const boomBot = [0, -8.90, 0.35];
  const boomL = [-0.26, -8.90, 0.64];
  const boomR = [0.26, -8.90, 0.64];

  addQuad(faces, aftTop, aftL, boomL, boomTop, primary);
  addQuad(faces, aftTop, boomTop, boomR, aftR, primary);
  addQuad(faces, aftL, aftBot, boomBot, boomL, secondary);
  addQuad(faces, aftBot, aftR, boomR, boomBot, secondary);

  const finBaseLe = [0, -7.45, 0.85];
  const finTopLe = [0, -8.95, 2.75];
  const finTopTe = [0, -9.85, 2.75];
  const finBaseTe = [0, -9.25, 0.45];
  const finHalf = 0.06;

  for (const side of [-1, 1]) {
    const dx = side * finHalf;
    const p0 = [dx, finBaseLe[1], finBaseLe[2]];
    const p1 = [dx, finTopLe[1], finTopLe[2]];
    const p2 = [dx, finTopTe[1], finTopTe[2]];
    const p3 = [dx, finBaseTe[1], finBaseTe[2]];
    if (side === 1) {
      addQuad(faces, p0, p1, p2, p3, primary, stripeAccent, stripeAccent, primary);
    } else {
      addQuad(faces, p1, p0, p3, p2, stripeAccent, primary, primary, stripeAccent);
    }
  }

  const stabSpan = 2.05;
  addQuad(
    faces,
    [-stabSpan, -7.95, 0.72],
    [stabSpan, -7.95, 0.72],
    [stabSpan, -8.65, 0.72],
    [-stabSpan, -8.65, 0.72],
    stripeAccent
  );

  // 3. Tail Rotor Disk & Motion-Blur Arc Streaks
  const trX = 0.34, trY = -8.85, trZ = 1.85;
  const trR = 1.25;
  const trSegs = 20;
  const trCenter = [trX, trY, trZ];
  for (let i = 0; i < trSegs; i++) {
    const a0 = (i / trSegs) * Math.PI * 2;
    const a1 = ((i + 1) / trSegs) * Math.PI * 2;
    const p0 = [trX, trY + Math.cos(a0) * trR, trZ + Math.sin(a0) * trR];
    const p1 = [trX, trY + Math.cos(a1) * trR, trZ + Math.sin(a1) * trR];
    diskFaces.push({
      points: [trCenter, p0, p1],
      color: [rotorDiskInner, rotorDiskFill, rotorDiskFill]
    });
    diskRimSegs.push([p0, p1]);
  }

  for (const baseAng of [0.35, Math.PI * 0.5 + 0.35, Math.PI + 0.35, Math.PI * 1.5 + 0.35]) {
    const arcSpan = 0.5;
    const arcSteps = 5;
    for (let s = 0; s < arcSteps; s++) {
      const a0 = baseAng + (s / arcSteps) * arcSpan;
      const a1 = baseAng + ((s + 1) / arcSteps) * arcSpan;
      streakArcSegs.push([
        [trX + 0.01, trY + Math.cos(a0) * (trR * 0.72), trZ + Math.sin(a0) * (trR * 0.72)],
        [trX + 0.01, trY + Math.cos(a1) * (trR * 0.72), trZ + Math.sin(a1) * (trR * 0.72)]
      ]);
    }
  }

  // 4. Bold Landing Skids
  const skidX = 1.25, skidZ = -1.85;
  for (const side of [-1, 1]) {
    const sx = side * skidX;
    lineSegs.push(
      [[sx, 2.35, skidZ], [sx, -1.75, skidZ]],
      [[sx, 2.35, skidZ], [sx, 2.75, skidZ + 0.25]],
      [[side * 0.75, 1.15, -0.75], [sx, 1.15, skidZ]],
      [[side * 0.75, -1.05, -0.70], [sx, -1.05, skidZ]]
    );
  }

  // 5. Main Rotor Mast, Translucent Rotor Disk & Spin Streaks
  const hubX = 0, hubY = 0.05, hubZ = 2.45;
  lineSegs.push([[hubX, hubY, 1.55], [hubX, hubY, hubZ]]);

  const mainDiskRadius = 7.8;
  const diskSegs = 32;
  const diskCenter = [hubX, hubY, hubZ];
  for (let i = 0; i < diskSegs; i++) {
    const a0 = (i / diskSegs) * Math.PI * 2;
    const a1 = ((i + 1) / diskSegs) * Math.PI * 2;
    const p0 = [hubX + Math.cos(a0) * mainDiskRadius, hubY + Math.sin(a0) * mainDiskRadius, hubZ];
    const p1 = [hubX + Math.cos(a1) * mainDiskRadius, hubY + Math.sin(a1) * mainDiskRadius, hubZ];
    diskFaces.push({
      points: [diskCenter, p0, p1],
      color: [rotorDiskInner, rotorDiskFill, rotorDiskFill]
    });
    diskRimSegs.push([p0, p1]);
  }

  for (const startAng of [0.25, Math.PI * 0.5 + 0.25, Math.PI + 0.25, Math.PI * 1.5 + 0.25]) {
    const sweep = 0.45;
    const steps = 8;
    const rInner = mainDiskRadius * 0.24;
    const rOuter = mainDiskRadius * 0.93;
    for (let s = 0; s < steps; s++) {
      const a0 = startAng + (s / steps) * sweep;
      const a1 = startAng + ((s + 1) / steps) * sweep;

      const pIn0 = [hubX + Math.cos(a0) * rInner, hubY + Math.sin(a0) * rInner, hubZ + 0.015];
      const pOut0 = [hubX + Math.cos(a0) * rOuter, hubY + Math.sin(a0) * rOuter, hubZ + 0.015];
      const pOut1 = [hubX + Math.cos(a1) * rOuter, hubY + Math.sin(a1) * rOuter, hubZ + 0.015];
      const pIn1 = [hubX + Math.cos(a1) * rInner, hubY + Math.sin(a1) * rInner, hubZ + 0.015];
      addQuad(streakFaces, pIn0, pOut0, pOut1, pIn1, streakColor);

      for (const rFrac of [0.56, 0.84]) {
        const rArc = mainDiskRadius * rFrac;
        streakArcSegs.push([
          [hubX + Math.cos(a0) * rArc, hubY + Math.sin(a0) * rArc, hubZ + 0.02],
          [hubX + Math.cos(a1) * rArc, hubY + Math.sin(a1) * rArc, hubZ + 0.02]
        ]);
      }
    }
  }

  lineSegs.push(
    [noseTip, noseCrown],
    [noseTip, noseChin],
    [finBaseLe, finTopLe],
    [finTopLe, finTopTe]
  );

  group.add(s3dMeshFromFaces(faces, 1.0));
  // Keep streaks only; remove rotor disk fill/rim for a cleaner marker.
  group.add(s3dMeshFromFaces(streakFaces, 0.14));
  group.add(s3dLinesFromSegments(lineSegs, darkMetal, 0.8));
  group.add(s3dLinesFromSegments(streakArcSegs, 0xf8fafc, 0.5));
  return group;
}

function s3dPassengerJetHi(colorHex, prop = false) {
  const THREE = _THREE();
  if (!THREE) return null;
  const primary = new THREE.Color(_resolveColor(colorHex, _theme().accent));
  const white = new THREE.Color('#f8fafc');
  const belly = new THREE.Color('#cbd5e1');
  const glass = new THREE.Color('#0b1722');
  const metal = new THREE.Color('#94a3b8');
  const dark = new THREE.Color('#1e293b');

  const group = new THREE.Group();
  group.rotation.order = 'ZYX';
  const bodyFaces = [];
  const metalFaces = [];
  const diskFaces = [];
  const lineSegs = [];
  let faceCenter = null;
  const addQuad = (target, p0, p1, p2, p3, c0, c1 = c0, c2 = c0, c3 = c0) => {
    target.push(
      { points: [p0, p1, p2], color: [c0, c1, c2], center: faceCenter },
      { points: [p0, p2, p3], color: [c0, c2, c3], center: faceCenter }
    );
  };

  // 1. Smooth 16-sided fuselage with cockpit glass, cabin window line and a
  // type-colour cheatline.
  const SIDES = 16;
  const rings = [
    { y: 6.55, rx: 0.03, zTop: 0.00, zBot: -0.02, noseExt: 0.16 },
    { y: 6.10, rx: 0.30, zTop: 0.26, zBot: -0.30 },
    { y: 5.30, rx: 0.58, zTop: 0.48, zBot: -0.50 },
    { y: 4.30, rx: 0.74, zTop: 0.66, zBot: -0.64 },
    { y: 2.00, rx: 0.80, zTop: 0.78, zBot: -0.74 },
    { y: -2.00, rx: 0.80, zTop: 0.78, zBot: -0.74 },
    { y: -4.40, rx: 0.62, zTop: 0.68, zBot: -0.52 },
    { y: -6.00, rx: 0.32, zTop: 0.54, zBot: -0.16 },
    { y: -6.70, rx: 0.10, zTop: 0.42, zBot: 0.08, tailExt: 0.10 }
  ];
  const colorAt = (r, k) => {
    const a = (k / SIDES) * Math.PI * 2;
    const t = (1 - Math.cos(a)) / 2;
    const cabin = r.y < 3.8 && r.y > -3.6;
    const windshield = r.y < 6.0 && r.y > 4.0 && Math.cos(a) > 0.45;
    if (windshield) return glass;
    if (cabin && (k === 2 || k === 10)) return glass;
    if (k === 3 || k === 9) return primary;
    return white.clone().lerp(belly, t);
  };
  bodyFaces.push(...s3dTubeFaces(rings, SIDES, colorAt));

  // 2. Main wings with a rounded leading edge and dihedral.
  const wingStationsBase = [
    { x: 0.72, le: 1.90, te: -1.30, z: -0.05, th: 0.12 },
    { x: 2.80, le: 0.90, te: -1.90, z: 0.10, th: 0.10 },
    { x: 5.20, le: -0.40, te: -2.50, z: 0.24, th: 0.08 },
    { x: 7.40, le: -2.15, te: -3.05, z: 0.37, th: 0.05 }
  ];
  const densify = (list, parts = 3) => {
    const out = [];
    for (let i = 0; i < list.length - 1; i++) {
      const a = list[i], b = list[i + 1];
      out.push(a);
      for (let j = 1; j < parts; j++) {
        const f = j / parts;
        out.push({
          x: a.x + (b.x - a.x) * f,
          le: a.le + (b.le - a.le) * f,
          te: a.te + (b.te - a.te) * f,
          z: a.z + (b.z - a.z) * f,
          th: a.th + (b.th - a.th) * f
        });
      }
    }
    out.push(list[list.length - 1]);
    return out;
  };
  const wingStations = densify(wingStationsBase, 3);
  for (const side of [-1, 1]) {
    for (let i = 0; i < wingStations.length - 1; i++) {
      const a = wingStations[i], b = wingStations[i + 1];
      const ax = side * a.x, bx = side * b.x;
      const am = a.te + (a.le - a.te) * 0.58;
      const bm = b.te + (b.le - b.te) * 0.58;
      const leA = [ax, a.le, a.z], leB = [bx, b.le, b.z];
      const topA = [ax, am, a.z + a.th], topB = [bx, bm, b.z + b.th];
      const botA = [ax, am, a.z - a.th * 0.5], botB = [bx, bm, b.z - b.th * 0.5];
      const teA = [ax, a.te, a.z + 0.01], teB = [bx, b.te, b.z + 0.01];
      faceCenter = [0, (a.le + a.te + b.le + b.te) / 4, (a.z + b.z) / 2];
      if (side === 1) {
        addQuad(bodyFaces, leA, leB, topB, topA, white, white, white, white);
        addQuad(bodyFaces, topA, topB, teB, teA, white, white, white, white);
        addQuad(bodyFaces, leB, leA, botA, botB, belly, belly, belly, belly);
        addQuad(bodyFaces, botB, botA, teA, teB, belly, belly, belly, belly);
      } else {
        addQuad(bodyFaces, leB, leA, topA, topB, white, white, white, white);
        addQuad(bodyFaces, topB, topA, teA, teB, white, white, white, white);
        addQuad(bodyFaces, leA, leB, botB, botA, belly, belly, belly, belly);
        addQuad(bodyFaces, botA, botB, teB, teA, belly, belly, belly, belly);
      }
    }
    const tip = wingStations[wingStations.length - 1];
    const tx = side * tip.x;
    faceCenter = [0, (tip.le + tip.te) / 2, tip.z + 0.3];
    const wlLe = [tx, tip.le, tip.z];
    const wlTe = [tx, tip.te, tip.z + 0.01];
    const wlTopLe = [tx + side * 0.18, tip.le - 0.25, tip.z + 0.85];
    const wlTopTe = [tx + side * 0.18, tip.te - 0.12, tip.z + 0.85];
    if (side === 1) addQuad(bodyFaces, wlLe, wlTopLe, wlTopTe, wlTe, primary, primary, white, white);
    else addQuad(bodyFaces, wlTopLe, wlLe, wlTe, wlTopTe, primary, primary, white, white);
  }

  if (prop) {
    // 3a. Nose propeller, spinner and translucent prop disk.
    const hubY = 6.85, hubZ = -0.02;
    faceCenter = [0, hubY, hubZ];
    const spinner = [
      { points: [[0, hubY + 0.32, hubZ], [0.12, hubY, hubZ + 0.12], [0.12, hubY, hubZ - 0.12]], color: white, center: faceCenter },
      { points: [[0, hubY + 0.32, hubZ], [-0.12, hubY, hubZ - 0.12], [-0.12, hubY, hubZ + 0.12]], color: white, center: faceCenter }
    ];
    bodyFaces.push(...spinner);
    for (let b = 0; b < 3; b++) {
      const ang = (b / 3) * Math.PI * 2 + 0.2;
      const dx = Math.cos(ang), dz = Math.sin(ang);
      const p0 = [dx * 0.16, hubY, hubZ + dz * 0.16];
      const p1 = [dx * 1.55, hubY, hubZ + dz * 1.55];
      const p2 = [p1[0] - dz * 0.16, p1[1], p1[2] + dx * 0.16];
      const p3 = [p0[0] - dz * 0.10, p0[1], p0[2] + dx * 0.10];
      addQuad(metalFaces, p0, p1, p2, p3, dark);
    }
    for (let i = 0; i < 28; i++) {
      const a0 = (i / 28) * Math.PI * 2;
      const a1 = ((i + 1) / 28) * Math.PI * 2;
      diskFaces.push({
        points: [[0, hubY, hubZ], [Math.cos(a0) * 1.55, hubY, hubZ + Math.sin(a0) * 1.55],
          [Math.cos(a1) * 1.55, hubY, hubZ + Math.sin(a1) * 1.55]],
        color: [white, white, white]
      });
    }
    // Landing gear struts and wheels.
    for (const side of [-1, 1]) {
      const x = side * 1.15;
      lineSegs.push([[x, 0.9, -0.55], [x, 0.9, -1.15]]);
      faceCenter = [x, 0.9, -1.2];
      const wheel = [];
      for (let k = 0; k < 10; k++) {
        const a0 = (k / 10) * Math.PI * 2;
        const a1 = ((k + 1) / 10) * Math.PI * 2;
        wheel.push({
          points: [[x, 0.9, -1.2], [x + Math.cos(a0) * 0.16, 0.9 + Math.sin(a0) * 0.16, -1.2],
            [x + Math.cos(a1) * 0.16, 0.9 + Math.sin(a1) * 0.16, -1.2]],
          color: dark, center: faceCenter
        });
      }
      metalFaces.push(...wheel);
    }
  } else {
    // 3b. Twin under-wing engine nacelles with dark intakes.
    for (const side of [-1, 1]) {
      const x = side * 2.85;
      const engRings = [
        { x, y: 1.35, rx: 0.28, zTop: -0.30, zBot: -0.90, noseExt: 0.12 },
        { x, y: 0.75, rx: 0.38, zTop: -0.25, zBot: -0.98 },
        { x, y: -0.55, rx: 0.38, zTop: -0.25, zBot: -0.98 },
        { x, y: -1.00, rx: 0.30, zTop: -0.32, zBot: -0.90, tailExt: 0.06 }
      ];
      bodyFaces.push(...s3dTubeFaces(engRings, 10, (r, k) => {
        const a = (k / 10) * Math.PI * 2;
        return (1 - Math.cos(a)) / 2 > 0.5 ? white : primary;
      }));
      faceCenter = [x, 1.35, -0.6];
      const disk = [];
      for (let k = 0; k < 12; k++) {
        const a0 = (k / 12) * Math.PI * 2;
        const a1 = ((k + 1) / 12) * Math.PI * 2;
        disk.push({
          points: [[x, 1.33, -0.60], [x + Math.cos(a0) * 0.24, 1.33, -0.60 + Math.sin(a0) * 0.24],
            [x + Math.cos(a1) * 0.24, 1.33, -0.60 + Math.sin(a1) * 0.24]],
          color: dark, center: faceCenter
        });
      }
      metalFaces.push(...disk);
    }
  }

  // 4. Tailplane and vertical fin.
  for (const side of [-1, 1]) {
    const hx = side * 2.65;
    faceCenter = [0, -5.6, 0.5];
    const rLe = [0, -4.65, 0.40], rTe = [0, -6.15, 0.39];
    const tLe = [hx, -5.85, 0.55], tTe = [hx, -6.45, 0.54];
    addQuad(bodyFaces, rLe, tLe, tTe, rTe, white, white, white, white);
    addQuad(bodyFaces, rLe, rTe, tTe, tLe, belly, belly, belly, belly);
  }
  const finRootLe = [0, -4.55, 0.45], finRootTe = [0, -6.55, 0.40];
  const finTipLe = [0, -5.85, 2.05], finTipTe = [0, -6.75, 2.05];
  for (const side of [-1, 1]) {
    const dx = side * 0.06;
    faceCenter = [0, -5.6, 1.2];
    const rLe = [dx, finRootLe[1], finRootLe[2]], rTe = [dx, finRootTe[1], finRootTe[2]];
    const tLe = [dx, finTipLe[1], finTipLe[2]], tTe = [dx, finTipTe[1], finTipTe[2]];
    if (side === 1) addQuad(bodyFaces, rLe, tLe, tTe, rTe, white, primary, primary, white);
    else addQuad(bodyFaces, tLe, rLe, rTe, tTe, primary, white, white, primary);
  }
  faceCenter = [0, -5.6, 1.2];
  addQuad(bodyFaces,
    [-0.06, finRootLe[1], finRootLe[2]], [0.06, finRootLe[1], finRootLe[2]],
    [0.06, finTipLe[1], finTipLe[2]], [-0.06, finTipLe[1], finTipLe[2]], white);
  addQuad(bodyFaces,
    [0.06, finRootTe[1], finRootTe[2]], [-0.06, finRootTe[1], finRootTe[2]],
    [-0.06, finTipTe[1], finTipTe[2]], [0.06, finTipTe[1], finTipTe[2]], primary);

  const body = s3dMeshFromFaces(bodyFaces, 1, { pbr: true, material: 'body', renderOrder: 1 });
  if (body) group.add(body);
  const metalMesh = s3dMeshFromFaces(metalFaces, 1, { pbr: true, material: 'metal', renderOrder: 2 });
  if (metalMesh) group.add(metalMesh);
  if (diskFaces.length) {
    const disk = s3dMeshFromFaces(diskFaces, 0.12, { renderOrder: 3 });
    if (disk) group.add(disk);
  }
  if (lineSegs.length) group.add(s3dLinesFromSegments(lineSegs, 0x0b121a, 0.55));
  return group;
}

function s3dPassengerJetModel(colorHex, quality = 1) {
  if (quality >= 2) return s3dPassengerJetHi(colorHex);
  const THREE = _THREE();
  if (!THREE) return null;
  const primary = new THREE.Color(_resolveColor(colorHex, _theme().accent));
  const secondary = primary.clone().multiplyScalar(0.68);
  const fuseTop = primary.clone().lerp(new THREE.Color('#ffffff'), 0.25);
  const fuseBelly = primary.clone().multiplyScalar(0.78);
  const wingUpper = primary.clone().lerp(new THREE.Color('#ffffff'), 0.2);
  const wingUnder = primary.clone().multiplyScalar(0.7);
  const windshield = new THREE.Color('#0f172a');
  const nacelleDark = new THREE.Color('#1e293b');
  const darkOutline = new THREE.Color('#0b121a');

  const group = new THREE.Group();
  group.rotation.order = 'ZYX';

  const faces = [];
  const lineSegs = [];

  const addQuad = (p0, p1, p2, p3, c0, c1 = c0, c2 = c0, c3 = c0) => {
    faces.push(
      { points: [p0, p1, p2], color: [c0, c1, c2] },
      { points: [p0, p2, p3], color: [c0, c2, c3] }
    );
  };

  // 1. Rounded Airliner Nose & Tubular Fuselage (+Y forward, -Y aft)
  const noseTip = [0, 6.6, -0.18];
  const noseRing = { y: 5.5, rx: 0.56, zTop: 0.42, zBot: -0.58 };
  const fwdCabin = { y: 3.8, rx: 0.78, zTop: 0.76, zBot: -0.74 };
  const aftCabin = { y: -3.2, rx: 0.78, zTop: 0.76, zBot: -0.74 };
  const tailCone = { y: -6.4, rx: 0.16, zTop: 0.52, zBot: 0.18 };

  const rings = [noseRing, fwdCabin, aftCabin, tailCone];

  const nr0 = noseRing;
  faces.push(
    { points: [noseTip, [-nr0.rx, nr0.y, -0.08], [0, nr0.y, nr0.zTop]], color: fuseTop },
    { points: [noseTip, [0, nr0.y, nr0.zTop], [nr0.rx, nr0.y, -0.08]], color: fuseTop },
    { points: [noseTip, [0, nr0.y, nr0.zBot], [-nr0.rx, nr0.y, -0.08]], color: fuseBelly },
    { points: [noseTip, [nr0.rx, nr0.y, -0.08], [0, nr0.y, nr0.zBot]], color: fuseBelly }
  );

  for (let i = 0; i < rings.length - 1; i++) {
    const r0 = rings[i];
    const r1 = rings[i + 1];

    const t0 = [0, r0.y, r0.zTop];
    const t1 = [0, r1.y, r1.zTop];
    const b0 = [0, r0.y, r0.zBot];
    const b1 = [0, r1.y, r1.zBot];

    const uL0 = [-r0.rx * 0.96, r0.y, r0.zTop * 0.34];
    const uL1 = [-r1.rx * 0.96, r1.y, r1.zTop * 0.34];
    const uR0 = [r0.rx * 0.96, r0.y, r0.zTop * 0.34];
    const uR1 = [r1.rx * 0.96, r1.y, r1.zTop * 0.34];

    const lL0 = [-r0.rx * 0.96, r0.y, r0.zBot * 0.22];
    const lL1 = [-r1.rx * 0.96, r1.y, r1.zBot * 0.22];
    const lR0 = [r0.rx * 0.96, r0.y, r0.zBot * 0.22];
    const lR1 = [r1.rx * 0.96, r1.y, r1.zBot * 0.22];

    addQuad(t0, uL0, uL1, t1, fuseTop);
    addQuad(t0, t1, uR1, uR0, fuseTop);
    addQuad(uL0, lL0, lL1, uL1, primary);
    addQuad(uR0, uR1, lR1, lR0, primary);
    addQuad(lL0, b0, b1, lL1, fuseBelly);
    addQuad(lR0, lR1, b1, b0, fuseBelly);
  }

  // 2. Dark Cockpit Windshield Wrap
  const wsCenter = [0, 5.65, 0.44];
  const wsAftTop = [0, 4.75, 0.72];
  const wsL = [-0.66, 4.65, 0.32];
  const wsR = [0.66, 4.65, 0.32];
  faces.push(
    { points: [wsCenter, wsL, wsAftTop], color: windshield },
    { points: [wsCenter, wsAftTop, wsR], color: windshield }
  );

  // 3. Swept Airliner Main Wings with Dihedral & Winglets
  const spanHalf = 7.4;
  for (const side of [-1, 1]) {
    const rootLeTop = [side * 0.72, 1.55, -0.20];
    const rootTeTop = [side * 0.72, -1.25, -0.22];
    const tipLeTop = [side * spanHalf, -2.15, 0.37];
    const tipTeTop = [side * spanHalf, -3.05, 0.36];

    const rootLeBot = [side * 0.72, 1.55, -0.30];
    const rootTeBot = [side * 0.72, -1.25, -0.26];
    const tipLeBot = [side * spanHalf, -2.15, 0.32];
    const tipTeBot = [side * spanHalf, -3.05, 0.34];

    if (side === 1) {
      addQuad(rootLeTop, tipLeTop, tipTeTop, rootTeTop, wingUpper);
      addQuad(tipLeBot, rootLeBot, rootTeBot, tipTeBot, wingUnder);
    } else {
      addQuad(tipLeTop, rootLeTop, rootTeTop, tipTeTop, wingUpper);
      addQuad(rootLeBot, tipLeBot, tipTeBot, rootTeBot, wingUnder);
    }
    lineSegs.push([rootLeTop, tipLeTop], [tipLeTop, tipTeTop], [tipTeTop, rootTeTop]);

    const wlTipLe = [side * (spanHalf + 0.25), -2.55, 1.25];
    const wlTipTe = [side * (spanHalf + 0.25), -3.15, 1.25];
    if (side === 1) {
      addQuad(tipLeTop, wlTipLe, wlTipTe, tipTeTop, primary);
    } else {
      addQuad(wlTipLe, tipLeTop, tipTeTop, wlTipTe, primary);
    }
    lineSegs.push([tipLeTop, wlTipLe], [wlTipLe, wlTipTe], [wlTipTe, tipTeTop]);

    // 4. Twin Under-Wing Turbofan Engine Nacelles
    const engX = side * 2.85;
    const engFwd = 1.15;
    const engAft = -0.55;
    const engTop = -0.32;
    const engBot = -1.02;
    const engW = 0.38;

    const eFL = [engX - engW, engFwd, (engTop + engBot) * 0.5];
    const eFR = [engX + engW, engFwd, (engTop + engBot) * 0.5];
    const eFT = [engX, engFwd, engTop];
    const eFB = [engX, engFwd, engBot];

    const eAL = [engX - engW * 0.85, engAft, (engTop + engBot) * 0.5];
    const eAR = [engX + engW * 0.85, engAft, (engTop + engBot) * 0.5];
    const eAT = [engX, engAft, engTop - 0.04];
    const eAB = [engX, engAft, engBot + 0.04];

    faces.push(
      { points: [eFT, eFL, eFB], color: nacelleDark },
      { points: [eFT, eFB, eFR], color: nacelleDark }
    );
    addQuad(eFT, eFL, eAL, eAT, primary);
    addQuad(eFT, eAT, eAR, eFR, primary);
    addQuad(eFL, eFB, eAB, eAL, wingUnder);
    addQuad(eFB, eFR, eAR, eAB, wingUnder);
  }

  // 5. Swept Horizontal Stabilizers
  const hSpan = 2.65;
  for (const side of [-1, 1]) {
    const hRootLeTop = [side * 0.25, -4.65, 0.38];
    const hRootTeTop = [side * 0.16, -6.15, 0.37];
    const hTipLeTop = [side * hSpan, -5.85, 0.54];
    const hTipTeTop = [side * hSpan, -6.45, 0.53];

    const hRootLeBot = [side * 0.25, -4.65, 0.32];
    const hRootTeBot = [side * 0.16, -6.15, 0.33];
    const hTipLeBot = [side * hSpan, -5.85, 0.50];
    const hTipTeBot = [side * hSpan, -6.45, 0.51];

    if (side === 1) {
      addQuad(hRootLeTop, hTipLeTop, hTipTeTop, hRootTeTop, wingUpper);
      addQuad(hTipLeBot, hRootLeBot, hRootTeBot, hTipTeBot, wingUnder);
    } else {
      addQuad(hTipLeTop, hRootLeTop, hRootTeTop, hTipTeTop, wingUpper);
      addQuad(hRootLeBot, hTipLeBot, hTipTeBot, hRootTeBot, wingUnder);
    }
    lineSegs.push([hRootLeTop, hTipLeTop], [hTipLeTop, hTipTeTop]);
  }

  // 6. Single Tall Vertical Tail Fin with Accent Livery
  const finRootLe = [0, -3.75, 0.65];
  const finRootTe = [0, -6.15, 0.45];
  const finTipLe = [0, -5.55, 3.05];
  const finTipTe = [0, -6.55, 3.05];
  const finHalf = 0.07;

  for (const side of [-1, 1]) {
    const dx = side * finHalf;
    const p0 = [dx, finRootLe[1], finRootLe[2]];
    const p1 = [dx, finTipLe[1], finTipLe[2]];
    const p2 = [dx, finTipTe[1], finTipTe[2]];
    const p3 = [dx, finRootTe[1], finRootTe[2]];
    if (side === 1) {
      addQuad(p0, p1, p2, p3, primary, primary, secondary, secondary);
    } else {
      addQuad(p1, p0, p3, p2, primary, primary, secondary, secondary);
    }
  }
  lineSegs.push([finRootLe, finTipLe], [finTipLe, finTipTe], [finTipTe, finRootTe]);

  group.add(s3dMeshFromFaces(faces, 1.0));
  group.add(s3dLinesFromSegments(lineSegs, darkOutline, 0.85));
  return group;
}

function s3dPropellerPlaneModel(colorHex, quality = 1) {
  if (quality >= 2) return s3dPassengerJetHi(colorHex, true);
  const THREE = _THREE();
  if (!THREE) return null;
  const primary = new THREE.Color(_resolveColor(colorHex, _theme().accent));
  const secondary = primary.clone().multiplyScalar(0.68);
  const fuseTop = primary.clone().lerp(new THREE.Color('#ffffff'), 0.25);
  const fuseBelly = primary.clone().multiplyScalar(0.78);
  const wingUpper = primary.clone().lerp(new THREE.Color('#ffffff'), 0.2);
  const wingUnder = primary.clone().multiplyScalar(0.7);
  const windshield = new THREE.Color('#0f172a');
  const propDiskColor = primary.clone().lerp(new THREE.Color('#ffffff'), 0.45);
  const propStreakColor = new THREE.Color('#0f172a');
  const tireColor = new THREE.Color('#111827');
  const darkOutline = new THREE.Color('#0b121a');

  const group = new THREE.Group();
  group.rotation.order = 'ZYX';

  const faces = [];
  const propDiskFaces = [];
  const lineSegs = [];

  const addQuad = (p0, p1, p2, p3, c0, c1 = c0, c2 = c0, c3 = c0) => {
    faces.push(
      { points: [p0, p1, p2], color: [c0, c1, c2] },
      { points: [p0, p2, p3], color: [c0, c2, c3] }
    );
  };

  // 1. Nose Spinner & Engine Cowling (+Y forward, -Y aft)
  const spinnerTip = [0, 5.45, 0.02];
  const cowlNose = { y: 4.75, rx: 0.44, zTop: 0.36, zBot: -0.34 };
  const cabinFwd = { y: 3.15, rx: 0.68, zTop: 0.72, zBot: -0.58 };
  const cabinAft = { y: 0.45, rx: 0.66, zTop: 0.76, zBot: -0.56 };
  const tailCone = { y: -5.10, rx: 0.14, zTop: 0.34, zBot: 0.04 };

  const cn = cowlNose;
  faces.push(
    { points: [spinnerTip, [-cn.rx * 0.65, cn.y, 0.02], [0, cn.y, cn.zTop * 0.65]], color: primary },
    { points: [spinnerTip, [0, cn.y, cn.zTop * 0.65], [cn.rx * 0.65, cn.y, 0.02]], color: primary },
    { points: [spinnerTip, [0, cn.y, cn.zBot * 0.65], [-cn.rx * 0.65, cn.y, 0.02]], color: secondary },
    { points: [spinnerTip, [cn.rx * 0.65, cn.y, 0.02], [0, cn.y, cn.zBot * 0.65]], color: secondary }
  );

  const rings = [cowlNose, cabinFwd, cabinAft, tailCone];
  for (let i = 0; i < rings.length - 1; i++) {
    const r0 = rings[i];
    const r1 = rings[i + 1];

    const t0 = [0, r0.y, r0.zTop];
    const t1 = [0, r1.y, r1.zTop];
    const b0 = [0, r0.y, r0.zBot];
    const b1 = [0, r1.y, r1.zBot];

    const uL0 = [-r0.rx * 0.96, r0.y, r0.zTop * 0.25];
    const uL1 = [-r1.rx * 0.96, r1.y, r1.zTop * 0.25];
    const uR0 = [r0.rx * 0.96, r0.y, r0.zTop * 0.25];
    const uR1 = [r1.rx * 0.96, r1.y, r1.zTop * 0.25];

    const lL0 = [-r0.rx * 0.96, r0.y, r0.zBot * 0.25];
    const lL1 = [-r1.rx * 0.96, r1.y, r1.zBot * 0.25];
    const lR0 = [r0.rx * 0.96, r0.y, r0.zBot * 0.25];
    const lR1 = [r1.rx * 0.96, r1.y, r1.zBot * 0.25];

    addQuad(t0, uL0, uL1, t1, fuseTop);
    addQuad(t0, t1, uR1, uR0, fuseTop);
    addQuad(uL0, lL0, lL1, uL1, primary);
    addQuad(uR0, uR1, lR1, lR0, primary);
    addQuad(lL0, b0, b1, lL1, fuseBelly);
    addQuad(lR0, lR1, b1, b0, fuseBelly);
  }

  // 2. Dark Wrap-Around Cockpit Windshield & Side Windows
  const wsFwd = [0, 3.35, 0.36];
  const wsTop = [0, 2.55, 0.75];
  const wsL = [-0.66, 2.45, 0.22];
  const wsR = [0.66, 2.45, 0.22];
  faces.push(
    { points: [wsFwd, wsL, wsTop], color: windshield },
    { points: [wsFwd, wsTop, wsR], color: windshield }
  );
  addQuad([-0.67, 2.35, 0.56], [-0.67, 2.35, 0.22], [-0.66, 0.85, 0.24], [-0.66, 0.85, 0.58], windshield);
  addQuad([0.67, 2.35, 0.22], [0.67, 2.35, 0.56], [0.66, 0.85, 0.58], [0.66, 0.85, 0.24], windshield);

  // 3. High-Wing Monoplane Airfoil & Struts
  const spanHalf = 6.8;
  for (const side of [-1, 1]) {
    const rootLeTop = [side * 0.55, 2.55, 0.84];
    const rootTeTop = [side * 0.55, 0.55, 0.82];
    const tipLeTop = [side * spanHalf, 2.25, 1.06];
    const tipTeTop = [side * spanHalf, 0.85, 1.04];

    const rootLeBot = [side * 0.55, 2.55, 0.72];
    const rootTeBot = [side * 0.55, 0.55, 0.74];
    const tipLeBot = [side * spanHalf, 2.25, 0.98];
    const tipTeBot = [side * spanHalf, 0.85, 1.00];

    if (side === 1) {
      addQuad(rootLeTop, tipLeTop, tipTeTop, rootTeTop, wingUpper);
      addQuad(tipLeBot, rootLeBot, rootTeBot, tipTeBot, wingUnder);
    } else {
      addQuad(tipLeTop, rootLeTop, rootTeTop, tipTeTop, wingUpper);
      addQuad(rootLeBot, tipLeBot, tipTeBot, rootTeBot, wingUnder);
    }
    lineSegs.push([rootLeTop, tipLeTop], [tipLeTop, tipTeTop], [tipTeTop, rootTeTop]);

    const tipOutLe = [side * (spanHalf + 0.22), 2.15, 1.06];
    const tipOutTe = [side * (spanHalf + 0.22), 0.95, 1.04];
    if (side === 1) {
      addQuad(tipLeTop, tipOutLe, tipOutTe, tipTeTop, primary);
    } else {
      addQuad(tipOutLe, tipLeTop, tipTeTop, tipOutTe, primary);
    }

    lineSegs.push([[side * 0.62, 1.55, -0.46], [side * 3.25, 1.65, 0.88]]);
  }

  // 4. Conventional Horizontal Tailplane & Swept Vertical Fin
  const hSpan = 2.35;
  for (const side of [-1, 1]) {
    const hRootLeTop = [side * 0.18, -3.85, 0.30];
    const hRootTeTop = [side * 0.12, -5.15, 0.29];
    const hTipLeTop = [side * hSpan, -4.35, 0.34];
    const hTipTeTop = [side * hSpan, -5.10, 0.33];

    const hRootLeBot = [side * 0.18, -3.85, 0.24];
    const hRootTeBot = [side * 0.12, -5.15, 0.25];
    const hTipLeBot = [side * hSpan, -4.35, 0.30];
    const hTipTeBot = [side * hSpan, -5.10, 0.31];

    if (side === 1) {
      addQuad(hRootLeTop, hTipLeTop, hTipTeTop, hRootTeTop, wingUpper);
      addQuad(hTipLeBot, hRootLeBot, hRootTeBot, hTipTeBot, wingUnder);
    } else {
      addQuad(hTipLeTop, hRootLeTop, hRootTeTop, hTipTeTop, wingUpper);
      addQuad(hRootLeBot, hTipLeBot, hTipTeBot, hRootTeBot, wingUnder);
    }
    lineSegs.push([hRootLeTop, hTipLeTop], [hTipLeTop, hTipTeTop]);
  }

  const finRootLe = [0, -3.35, 0.32];
  const finRootTe = [0, -5.15, 0.22];
  const finTipLe = [0, -4.45, 2.15];
  const finTipTe = [0, -5.25, 2.15];
  const finHalf = 0.06;

  for (const side of [-1, 1]) {
    const dx = side * finHalf;
    const p0 = [dx, finRootLe[1], finRootLe[2]];
    const p1 = [dx, finTipLe[1], finTipLe[2]];
    const p2 = [dx, finTipTe[1], finTipTe[2]];
    const p3 = [dx, finRootTe[1], finRootTe[2]];
    if (side === 1) {
      addQuad(p0, p1, p2, p3, primary, primary, secondary, secondary);
    } else {
      addQuad(p1, p0, p3, p2, primary, primary, secondary, secondary);
    }
  }
  lineSegs.push([finRootLe, finTipLe], [finTipLe, finTipTe], [finTipTe, finRootTe]);

  // 5. Fixed Tricycle Landing Gear
  const gearZ = -1.28;
  lineSegs.push([[0, 3.85, -0.45], [0, 4.05, gearZ]]);
  faces.push(
    { points: [[0, 4.30, gearZ], [0, 4.05, gearZ + 0.24], [0, 3.80, gearZ]], color: tireColor },
    { points: [[0, 4.30, gearZ], [0, 3.80, gearZ], [0, 4.05, gearZ - 0.24]], color: tireColor }
  );
  for (const side of [-1, 1]) {
    const wx = side * 1.15;
    lineSegs.push([[side * 0.56, 1.55, -0.52], [wx, 1.45, gearZ]]);
    faces.push(
      { points: [[wx, 1.74, gearZ], [wx, 1.45, gearZ + 0.28], [wx, 1.16, gearZ]], color: tireColor },
      { points: [[wx, 1.74, gearZ], [wx, 1.16, gearZ], [wx, 1.45, gearZ - 0.28]], color: tireColor }
    );
  }

  // 6. Translucent Nose Propeller Disk with Motion-Blur Spin Streaks
  const propY = 5.05;
  const propZ = 0.02;
  const propR = 1.65;
  const propSegs = 24;
  const propCenter = [0, propY, propZ];

  for (let i = 0; i < propSegs; i++) {
    const a0 = (i / propSegs) * Math.PI * 2;
    const a1 = ((i + 1) / propSegs) * Math.PI * 2;
    const p0 = [Math.cos(a0) * propR, propY, propZ + Math.sin(a0) * propR];
    const p1 = [Math.cos(a1) * propR, propY, propZ + Math.sin(a1) * propR];

    propDiskFaces.push({
      points: [propCenter, p0, p1],
      color: propDiskColor
    });
  }

  group.add(s3dMeshFromFaces(faces, 1.0));
  group.add(s3dMeshFromFaces(propDiskFaces, 0.34));
  group.add(s3dLinesFromSegments(lineSegs, darkOutline, 0.85));
  return group;
}

function s3dDroneHi(colorHex) {
  const THREE = _THREE();
  if (!THREE) return null;
  const primary = new THREE.Color(_resolveColor(colorHex, _theme().accent));
  const bodyTop = primary.clone().lerp(new THREE.Color('#ffffff'), 0.25);
  const bodyBelly = primary.clone().multiplyScalar(0.45);
  const darkMetal = new THREE.Color('#1e293b');
  const glass = new THREE.Color('#0b1722');

  const group = new THREE.Group();
  group.rotation.order = 'ZYX';
  const bodyFaces = [];
  const metalFaces = [];
  const diskFaces = [];
  const lineSegs = [];
  let faceCenter = null;
  const addQuad = (target, p0, p1, p2, p3, c0, c1 = c0, c2 = c0, c3 = c0) => {
    target.push(
      { points: [p0, p1, p2], color: [c0, c1, c2], center: faceCenter },
      { points: [p0, p2, p3], color: [c0, c2, c3], center: faceCenter }
    );
  };

  // 1. Rounded central body.
  const SIDES = 14;
  const rings = [
    { y: 1.55, rx: 0.28, zTop: 0.20, zBot: -0.18, noseExt: 0.10 },
    { y: 1.10, rx: 0.48, zTop: 0.34, zBot: -0.30 },
    { y: 0.00, rx: 0.58, zTop: 0.42, zBot: -0.36 },
    { y: -1.10, rx: 0.48, zTop: 0.34, zBot: -0.30 },
    { y: -1.55, rx: 0.28, zTop: 0.20, zBot: -0.18, tailExt: 0.08 }
  ];
  bodyFaces.push(...s3dTubeFaces(rings, SIDES, (r, k) => {
    const a = (k / SIDES) * Math.PI * 2;
    const t = (1 - Math.cos(a)) / 2;
    return bodyTop.clone().lerp(bodyBelly, t);
  }));

  // 2. Camera gimbal pod under the nose.
  faceCenter = [0, 1.0, -0.45];
  const gFwd = [0, 1.28, -0.50], gAft = [0, 0.62, -0.46];
  const gL = [-0.24, 0.95, -0.48], gR = [0.24, 0.95, -0.48];
  const gTop = [0, 0.95, -0.34], gBot = [0, 0.95, -0.62];
  bodyFaces.push(
    { points: [gFwd, gL, gTop], color: glass, center: faceCenter },
    { points: [gFwd, gTop, gR], color: glass, center: faceCenter },
    { points: [gFwd, gR, gBot], color: glass, center: faceCenter },
    { points: [gFwd, gBot, gL], color: glass, center: faceCenter },
    { points: [gAft, gR, gL], color: glass, center: faceCenter }
  );

  // 3. Arms, motor pods and propellers.
  const armEnds = [
    [3.5, 3.5], [-3.5, 3.5], [3.5, -3.5], [-3.5, -3.5]
  ];
  for (const [ax, ay] of armEnds) {
    const base = [ax * 0.25, ay * 0.25, 0.02];
    const end = [ax, ay, 0.02];
    lineSegs.push([base, end]);
    faceCenter = [ax, ay, 0.02];
    // Motor pod.
    const podRings = [
      { x: ax, y: ay, rx: 0.10, zTop: 0.22, zBot: -0.02 },
      { x: ax, y: ay, rx: 0.14, zTop: 0.16, zBot: -0.08 },
      { x: ax, y: ay, rx: 0.12, zTop: 0.08, zBot: -0.12 }
    ];
    metalFaces.push(...s3dTubeFaces(podRings, 8, () => darkMetal));
    // Two thin prop blades.
    for (let b = 0; b < 2; b++) {
      const ang = b * Math.PI + 0.2;
      const dx = Math.cos(ang), dz = Math.sin(ang);
      const p0 = [ax + dx * 0.12, ay, 0.24 + dz * 0.12];
      const p1 = [ax + dx * 2.0, ay, 0.24 + dz * 2.0];
      const p2 = [p1[0] - dz * 0.06, ay, p1[2] + dx * 0.06];
      const p3 = [p0[0] - dz * 0.04, ay, p0[2] + dx * 0.04];
      addQuad(metalFaces, p0, p1, p2, p3, darkMetal);
    }
    // Translucent prop disk.
    for (let i = 0; i < 18; i++) {
      const a0 = (i / 18) * Math.PI * 2;
      const a1 = ((i + 1) / 18) * Math.PI * 2;
      diskFaces.push({
        points: [[ax, ay, 0.24], [ax + Math.cos(a0) * 2.0, ay + Math.sin(a0) * 2.0, 0.24],
          [ax + Math.cos(a1) * 2.0, ay + Math.sin(a1) * 2.0, 0.24]],
        color: [bodyTop, bodyTop, bodyTop]
      });
    }
  }

  const body = s3dMeshFromFaces(bodyFaces, 1, { pbr: true, material: 'body', renderOrder: 1 });
  if (body) group.add(body);
  const metalMesh = s3dMeshFromFaces(metalFaces, 1, { pbr: true, material: 'metal', renderOrder: 2 });
  if (metalMesh) group.add(metalMesh);
  const disk = s3dMeshFromFaces(diskFaces, 0.11, { renderOrder: 3 });
  if (disk) group.add(disk);
  if (lineSegs.length) group.add(s3dLinesFromSegments(lineSegs, 0x1e293b, 0.7));
  return group;
}

function s3dDroneModel(colorHex, quality = 1) {
  if (quality >= 2) return s3dDroneHi(colorHex);
  const THREE = _THREE();
  if (!THREE) return null;
  const primary = new THREE.Color(_resolveColor(colorHex, _theme().accent));
  const secondary = primary.clone().multiplyScalar(0.68);
  const bodyTop = primary.clone().lerp(new THREE.Color('#ffffff'), 0.25);
  const bodyBelly = primary.clone().multiplyScalar(0.45);
  const armColor = new THREE.Color('#1e293b');
  const gimbalGlass = new THREE.Color('#0f172a');
  const propDiskColor = primary.clone().lerp(new THREE.Color('#ffffff'), 0.45);
  const propStreakColor = new THREE.Color('#0f172a');
  const rearLed = new THREE.Color('#ef4444');
  const darkOutline = new THREE.Color('#0b121a');

  const group = new THREE.Group();
  group.rotation.order = 'ZYX';

  const faces = [];
  const propDiskFaces = [];
  const lineSegs = [];

  const addQuad = (p0, p1, p2, p3, c0, c1 = c0, c2 = c0, c3 = c0) => {
    faces.push(
      { points: [p0, p1, p2], color: [c0, c1, c2] },
      { points: [p0, p2, p3], color: [c0, c2, c3] }
    );
  };

  // 1. Compact Central Quadcopter Body (+Y forward, -Y aft)
  const noseTop = [0, 1.55, 0.30];
  const noseBot = [0, 1.48, -0.24];
  const noseL = [-0.46, 1.40, 0.04];
  const noseR = [0.46, 1.40, 0.04];

  const midTop = [0, 0.10, 0.50];
  const midBot = [0, 0.10, -0.40];
  const midL = [-0.68, 0.10, 0.06];
  const midR = [0.68, 0.10, 0.06];

  const tailTop = [0, -1.55, 0.34];
  const tailBot = [0, -1.48, -0.22];
  const tailL = [-0.40, -1.42, 0.06];
  const tailR = [0.40, -1.42, 0.06];

  addQuad(noseTop, noseL, midL, midTop, bodyTop, primary, primary, bodyTop);
  addQuad(noseTop, midTop, midR, noseR, bodyTop, bodyTop, primary, primary);
  addQuad(noseL, noseBot, midBot, midL, primary, bodyBelly, bodyBelly, primary);
  addQuad(noseR, midR, midBot, noseBot, primary, primary, bodyBelly, bodyBelly);

  addQuad(midTop, midL, tailL, tailTop, bodyTop, primary, primary, bodyTop);
  addQuad(midTop, tailTop, tailR, midR, bodyTop, bodyTop, primary, primary);
  addQuad(midL, midBot, tailBot, tailL, primary, bodyBelly, bodyBelly, primary);
  addQuad(midR, tailR, tailBot, midBot, primary, primary, bodyBelly, bodyBelly);

  faces.push(
    { points: [noseTop, noseL, noseBot], color: gimbalGlass },
    { points: [noseTop, noseBot, noseR], color: gimbalGlass },
    { points: [tailTop, tailBot, tailL], color: rearLed },
    { points: [tailTop, tailR, tailBot], color: rearLed }
  );

  // Compact under-belly camera gimbal pod
  const gFwd = [0, 1.25, -0.48];
  const gAft = [0, 0.55, -0.44];
  const gL = [-0.24, 0.90, -0.46];
  const gR = [0.24, 0.90, -0.46];
  const gTop = [0, 0.90, -0.32];
  faces.push(
    { points: [gFwd, gL, gTop], color: gimbalGlass },
    { points: [gFwd, gTop, gR], color: gimbalGlass },
    { points: [gFwd, gR, gL], color: gimbalGlass },
    { points: [gAft, gR, gTop], color: armColor },
    { points: [gAft, gTop, gL], color: armColor },
    { points: [gAft, gL, gR], color: armColor }
  );

  // 2. Four X-Configuration Arms, Motor Pods & Rotor Disks
  const rotors = [
    { sx: -1, sy: 1, x: -3.55, y: 3.15, z: 0.45, front: true },
    { sx: 1,  sy: 1, x: 3.55,  y: 3.15, z: 0.45, front: true },
    { sx: -1, sy: -1, x: -3.45, y: -3.05, z: 0.35, front: false },
    { sx: 1,  sy: -1, x: 3.45,  y: -3.05, z: 0.35, front: false }
  ];

  const propR = 2.05;
  const propSegs = 24;

  for (const r of rotors) {
    const rootX = r.sx * 0.46;
    const rootY = r.sy * 0.75;
    const rootZ = 0.06;

    const armW = 0.22;
    const armH = 0.14;
    const dx = -r.sy * armW * 0.7;
    const dy = r.sx * armW * 0.7;

    const rTopA = [rootX - dx, rootY - dy, rootZ + armH];
    const rTopB = [rootX + dx, rootY + dy, rootZ + armH];
    const tTopA = [r.x - dx * 0.75, r.y - dy * 0.75, r.z + armH * 0.85];
    const tTopB = [r.x + dx * 0.75, r.y + dy * 0.75, r.z + armH * 0.85];

    const rBotA = [rootX - dx, rootY - dy, rootZ - armH];
    const rBotB = [rootX + dx, rootY + dy, rootZ - armH];
    const tBotA = [r.x - dx * 0.75, r.y - dy * 0.75, r.z - armH * 0.85];
    const tBotB = [r.x + dx * 0.75, r.y + dy * 0.75, r.z - armH * 0.85];

    addQuad(rTopA, tTopA, tTopB, rTopB, armColor);
    addQuad(rBotB, tBotB, tBotA, rBotA, armColor);
    lineSegs.push([rTopA, tTopA], [rTopB, tTopB]);

    const hubTopZ = r.z + 0.32;
    const hubBotZ = r.z - 0.28;
    const mR = 0.28;
    const mColor = r.front ? primary : secondary;

    faces.push(
      { points: [[r.x, r.y, hubTopZ], [r.x - mR, r.y, r.z], [r.x, r.y + mR, r.z]], color: mColor },
      { points: [[r.x, r.y, hubTopZ], [r.x, r.y + mR, r.z], [r.x + mR, r.y, r.z]], color: mColor },
      { points: [[r.x, r.y, hubTopZ], [r.x + mR, r.y, r.z], [r.x, r.y - mR, r.z]], color: mColor },
      { points: [[r.x, r.y, hubTopZ], [r.x, r.y - mR, r.z], [r.x - mR, r.y, r.z]], color: mColor }
    );

    if (r.front) {
      lineSegs.push([[r.x, r.y, hubBotZ], [r.x, r.y, -0.58]]);
    }

    const diskZ = hubTopZ + 0.04;
    const diskCenter = [r.x, r.y, diskZ];
    const phaseOffset = r.sx === r.sy ? 0 : 4;

    for (let i = 0; i < propSegs; i++) {
      const idx = (i + phaseOffset) % propSegs;
      const isStreak = (idx >= 2 && idx <= 4) || (idx >= 14 && idx <= 16);
      if (!isStreak) continue;
      const a0 = (i / propSegs) * Math.PI * 2;
      const a1 = ((i + 1) / propSegs) * Math.PI * 2;
      const p0 = [r.x + Math.cos(a0) * propR, r.y + Math.sin(a0) * propR, diskZ];
      const p1 = [r.x + Math.cos(a1) * propR, r.y + Math.sin(a1) * propR, diskZ];
      propDiskFaces.push({
        points: [diskCenter, p0, p1],
        color: propDiskColor
      });
    }
  }

  // 3. Lower Landing Skid Rails
  for (const side of [-1, 1]) {
    const sx = side * 0.52;
    lineSegs.push(
      [[sx, 0.92, -0.58], [sx, -0.92, -0.58]],
      [[side * 0.38, 0.65, -0.32], [sx, 0.65, -0.58]],
      [[side * 0.38, -0.65, -0.32], [sx, -0.65, -0.58]]
    );
  }

  group.add(s3dMeshFromFaces(faces, 1.0));
  group.add(s3dMeshFromFaces(propDiskFaces, 0.34));
  group.add(s3dLinesFromSegments(lineSegs, darkOutline, 0.85));
  return group;
}

// Classic detailed sailplane supplied for selected/focused/followed aircraft.
// Midpoint-subdivide a face list, interpolating vertex colours. Used by the
// hi-detail canopy so its silhouette stays smooth when the marker is enlarged.
function s3dSubdivideFaces(faces, iterations = 1) {
  let cur = faces;
  for (let it = 0; it < iterations; it++) {
    const next = [];
    for (const f of cur) {
      const a = f.points[0], b = f.points[1], c = f.points[2];
      const ca = Array.isArray(f.color) ? f.color[0] : f.color;
      const cb = Array.isArray(f.color) ? f.color[1] : f.color;
      const cc = Array.isArray(f.color) ? f.color[2] : f.color;
      const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
      const mix = (x, y) => x.clone().lerp(y, 0.5);
      const ab = mid(a, b), bc = mid(b, c), ca2 = mid(c, a);
      const cab = mix(ca, cb), cbc = mix(cb, cc), cca = mix(cc, ca);
      next.push(
        { points: [a, ab, ca2], color: [ca, cab, cca], center: f.center },
        { points: [ab, b, bc], color: [cab, cb, cbc], center: f.center },
        { points: [ca2, bc, c], color: [cca, cbc, cc], center: f.center },
        { points: [ab, bc, ca2], color: [cab, cbc, cca], center: f.center }
      );
    }
    cur = next;
  }
  return cur;
}

function s3dSailplaneModelClassic(colorHex, quality = 2) {
  const THREE = _THREE();
  if (!THREE) return null;
  // One rounded-design family with two detail tiers: quality 2 is the full
  // focused model (live PBR materials); 1.5 is the same design with reduced
  // subdivision and baked flat shading, flattened for unselected markers.
  // Any value <= 1 keeps the full geometry but bakes it.
  const pbr = quality >= 2;
  const mid = quality > 1 && quality < 2;
  const accent = new THREE.Color(_resolveColor(colorHex, _theme().accent));
  const wingUpper = new THREE.Color('#ffffff');
  const wingMid = new THREE.Color('#ffffff');
  const wingUnder = new THREE.Color('#f1f5f9');
  // The focused glider's fuselage carries the exact track-dot colour; the
  // wings stay white. Lighting provides the depth, not a tinted belly.
  const fuseTop = accent.clone();
  const fuseBelly = accent.clone();
  const canopyGlass = new THREE.Color('#0f172a');
  const canopyTint = new THREE.Color('#1e293b');
  const helmetColor = new THREE.Color('#e2e8f0');
  const tireColor = new THREE.Color('#111827');
  const cockpitDark = new THREE.Color('#0d151d');

  const group = new THREE.Group();
  group.rotation.order = 'ZYX';

  const faces = [];
  const wingFaces = [];
  const lineSegs = [];
  // Outward reference used by the lit shader to orient each face normal.
  let faceCenter = null;
  let quadTarget = faces;

  const addQuad = (p0, p1, p2, p3, c0, c1 = c0, c2 = c0, c3 = c0) => {
    quadTarget.push(
      { points: [p0, p1, p2], color: [c0, c1, c2], center: faceCenter },
      { points: [p0, p2, p3], color: [c0, c2, c3], center: faceCenter }
    );
  };
  const addTri = (p0, p1, p2, c0, c1 = c0, c2 = c0) => {
    quadTarget.push({ points: [p0, p1, p2], color: [c0, c1, c2], center: faceCenter });
  };

  const spanHalf = 11.2;
  const dihedralDeg = 3.8;
  const dihedralSlope = Math.tan((dihedralDeg * Math.PI) / 180);

  const wingStationsBase = [
    { yOff: 0.02, le: 1.15, te: -0.35, zThickness: 0.14 },
    { yOff: 4.80, le: 1.02, te: -0.22, zThickness: 0.11 },
    { yOff: 9.60, le: 0.72, te: -0.05, zThickness: 0.07 },
    { yOff: spanHalf, le: 0.42, te: 0.02, zThickness: 0.04 }
  ];
  // Smooth Catmull-Rom planform. Linear midpoint densification leaves visible
  // kinks along the leading/trailing edge at close zoom.
  const smoothStations = (list, count = 44) => {
    const out = [];
    const n = list.length;
    const cr = (a, b, c, d, f) => {
      const f2 = f * f, f3 = f2 * f;
      return 0.5 * ((2 * b) + (-a + c) * f +
        (2 * a - 5 * b + 4 * c - d) * f2 + (-a + 3 * b - 3 * c + d) * f3);
    };
    for (let i = 0; i < count; i++) {
      const u = (i / (count - 1)) * (n - 1);
      const k = Math.min(n - 2, Math.floor(u));
      const f = u - k;
      const p0 = list[Math.max(0, k - 1)];
      const p1 = list[k];
      const p2 = list[k + 1];
      const p3 = list[Math.min(n - 1, k + 2)];
      out.push({
        yOff: Math.max(0, Math.min(spanHalf, cr(p0.yOff, p1.yOff, p2.yOff, p3.yOff, f))),
        le: cr(p0.le, p1.le, p2.le, p3.le, f),
        te: cr(p0.te, p1.te, p2.te, p3.te, f),
        zThickness: Math.max(0.02, cr(p0.zThickness, p1.zThickness, p2.zThickness, p3.zThickness, f))
      });
    }
    return out;
  };
  // 64 spanwise stations at full quality: at ~170-260 px the wing edge is the
  // longest smooth curve on the marker, and 44 left visible kinks on the LE.
  // Mid quality keeps the same Catmull-Rom planform with fewer stations.
  const wingStations = smoothStations(wingStationsBase, mid ? 28 : 64);

  for (const side of [-1, 1]) {
    for (let i = 0; i < wingStations.length - 1; i++) {
      const st0 = wingStations[i];
      const st1 = wingStations[i + 1];
      const x0 = side * st0.yOff;
      const x1 = side * st1.yOff;
      const zBase0 = 0.28 + st0.yOff * dihedralSlope;
      const zBase1 = 0.28 + st1.yOff * dihedralSlope;
      const mid0 = st0.te + (st0.le - st0.te) * 0.62;
      const mid1 = st1.te + (st1.le - st1.te) * 0.62;
      const le0 = [x0, st0.le, zBase0];
      const le1 = [x1, st1.le, zBase1];
      const top0 = [x0, mid0, zBase0 + st0.zThickness];
      const top1 = [x1, mid1, zBase1 + st1.zThickness];
      const bot0 = [x0, mid0, zBase0 - st0.zThickness * 0.45];
      const bot1 = [x1, mid1, zBase1 - st1.zThickness * 0.45];
      const te0 = [x0, st0.te, zBase0 + 0.01];
      const te1 = [x1, st1.te, zBase1 + 0.01];
      // Outward reference must be LOCAL to the wing segment, not the fuselage
      // centerline: the centerline makes the spanwise offset dominate the
      // outward-dot in s3dSmoothNormalData, which let the rear top quads keep
      // downward normals (half the wing top shaded as the underside - the
      // "grey wing"). Mid-span, mid-chord, mid-thickness sits between the
      // upper and lower surfaces so top stays up and bottom stays down.
      // (x0/x1 already carry the side's sign, so no extra side factor here.)
      faceCenter = [(x0 + x1) / 2, (st0.le + st0.te + st1.le + st1.te) / 4,
        (zBase0 + zBase1) / 2 + (st0.zThickness + st1.zThickness) * 0.14];
      quadTarget = wingFaces;
      if (side === 1) {
        addQuad(le0, le1, top1, top0, wingUpper, wingUpper, wingMid, wingMid);
        addQuad(top0, top1, te1, te0, wingMid, wingMid, wingUpper, wingUpper);
        addQuad(le1, le0, bot0, bot1, wingUnder);
        addQuad(bot1, bot0, te0, te1, wingUnder);
      } else {
        addQuad(le1, le0, top0, top1, wingUpper, wingUpper, wingMid, wingMid);
        addQuad(top1, top0, te0, te1, wingMid, wingMid, wingUpper, wingUpper);
        addQuad(le0, le1, bot1, bot0, wingUnder);
        addQuad(bot0, bot1, te1, te0, wingUnder);
      }
      quadTarget = faces;
    }

    const tipSt = wingStations[wingStations.length - 1];
    const xTip = side * tipSt.yOff;
    const zTip = 0.28 + tipSt.yOff * dihedralSlope;
    const wlLeBase = [xTip, tipSt.le, zTip];
    const wlTeBase = [xTip, tipSt.te, zTip + 0.01];
    const wlLeTop = [xTip + side * 0.24, tipSt.le - 0.26, zTip + 0.92];
    const wlTeTop = [xTip + side * 0.24, tipSt.te - 0.14, zTip + 0.92];
    faceCenter = [0, (tipSt.le + tipSt.te) / 2, zTip + 0.45];
    if (side === 1) {
      addQuad(wlLeBase, wlLeTop, wlTeTop, wlTeBase, accent, accent, wingUpper, wingUpper);
    } else {
      addQuad(wlLeTop, wlLeBase, wlTeBase, wlTeTop, accent, accent, wingUpper, wingUpper);
    }

    const abX0 = side * 3.2;
    const abX1 = side * 4.6;
    const abZ0 = 0.28 + 3.2 * dihedralSlope + 0.105;
    const abZ1 = 0.28 + 4.6 * dihedralSlope + 0.095;
    lineSegs.push(
      [[abX0, 0.34, abZ0], [abX1, 0.31, abZ1]],
      [[abX0, 0.22, abZ0], [abX1, 0.20, abZ1]],
      [[abX0, 0.34, abZ0], [abX0, 0.22, abZ0]],
      [[abX1, 0.31, abZ1], [abX1, 0.20, abZ1]]
    );

    const ailX0 = side * 5.6;
    const ailX1 = side * 9.3;
    const ailZ0 = 0.28 + 5.6 * dihedralSlope + 0.06;
    const ailZ1 = 0.28 + 9.3 * dihedralSlope + 0.04;
    lineSegs.push([[ailX0, 0.04, ailZ0], [ailX1, 0.12, ailZ1]]);
  }

  const fuseRingsBase = [
    { y: 4.55, rx: 0.05, zTop: 0.02, zBot: -0.04, cTop: accent, cBot: accent },
    { y: 3.95, rx: 0.28, zTop: 0.22, zBot: -0.24, cTop: fuseTop, cBot: fuseBelly },
    { y: 2.65, rx: 0.44, zTop: 0.34, zBot: -0.38, cTop: fuseTop, cBot: fuseBelly },
    { y: 1.15, rx: 0.48, zTop: 0.44, zBot: -0.40, cTop: fuseTop, cBot: fuseBelly },
    { y: -0.35, rx: 0.36, zTop: 0.36, zBot: -0.26, cTop: fuseTop, cBot: fuseBelly },
    { y: -2.40, rx: 0.20, zTop: 0.24, zBot: -0.10, cTop: fuseTop, cBot: fuseBelly },
    { y: -5.35, rx: 0.11, zTop: 0.22, zBot: 0.02, cTop: fuseTop, cBot: fuseBelly }
  ];
  const densifyRings = (list, parts = 3) => {
    const out = [];
    for (let i = 0; i < list.length - 1; i++) {
      const a = list[i], b = list[i + 1];
      out.push(a);
      for (let j = 1; j < parts; j++) {
        const f = j / parts;
        out.push({
          y: a.y + (b.y - a.y) * f,
          rx: a.rx + (b.rx - a.rx) * f,
          zTop: a.zTop + (b.zTop - a.zTop) * f,
          zBot: a.zBot + (b.zBot - a.zBot) * f,
          cTop: a.cTop.clone().lerp(b.cTop, f),
          cBot: a.cBot.clone().lerp(b.cBot, f)
        });
      }
    }
    out.push(list[list.length - 1]);
    return out;
  };
  const fuseRings = densifyRings(fuseRingsBase, mid ? 3 : 6);
  const noseApex = [0, 4.72, -0.01];

  {
    // Rounded fuselage tube: 20 sides at full quality, 10 at mid, so the
    // hull reads as a smooth curve instead of a faceted prism.
    const SIDES = mid ? 10 : 20;
    const rings = fuseRings.map(r => {
      const zc = (r.zTop + r.zBot) / 2;
      const rz = (r.zTop - r.zBot) / 2;
      const pts = [];
      for (let k = 0; k < SIDES; k++) {
        const a = (k / SIDES) * Math.PI * 2;
        const x = r.rx * Math.sin(a);
        const z = zc + rz * Math.cos(a);
        const t = (1 - Math.cos(a)) / 2;
        const top = (r.y < 3.55 && r.y > 0.55) ? cockpitDark : r.cTop;
        const stripe = (k === 2 || k === 10);
        const base = stripe ? accent.clone().lerp(top, 0.3) : top.clone().lerp(r.cBot, t);
        pts.push({ p: [x, r.y, z], c: base });
      }
      return pts;
    });
    for (let i = 0; i < rings.length - 1; i++) {
      const a0 = rings[i], a1 = rings[i + 1];
      faceCenter = [0, (fuseRings[i].y + fuseRings[i + 1].y) / 2, 0];
      for (let k = 0; k < SIDES; k++) {
        const k2 = (k + 1) % SIDES;
        addQuad(a0[k].p, a1[k].p, a1[k2].p, a0[k2].p,
          a0[k].c, a1[k].c, a1[k2].c, a0[k2].c);
      }
      lineSegs.push([a0[2].p, a1[2].p], [a0[6].p, a1[6].p]);
    }
    faceCenter = [0, 4.4, 0];
    for (let k = 0; k < SIDES; k++) {
      const k2 = (k + 1) % SIDES;
      addTri(noseApex, rings[0][k].p, rings[0][k2].p, accent, rings[0][k].c, rings[0][k2].c);
    }
  }

  const cFwd = [0, 3.55, 0.26];
  const cPeak = [0, 1.95, 0.78];
  const cAft = [0, 0.65, 0.52];
  const cL1 = [-0.34, 2.75, 0.34];
  const cR1 = [0.34, 2.75, 0.34];
  const cL2 = [-0.40, 1.65, 0.42];
  const cR2 = [0.40, 1.65, 0.42];

  faceCenter = [0, 2.05, 0.4];
  const canopyFaces = [
    { points: [cFwd, cR1, cPeak], color: [canopyGlass, canopyTint, canopyGlass], center: faceCenter },
    { points: [cFwd, cPeak, cL1], color: [canopyGlass, canopyGlass, canopyTint], center: faceCenter },
    { points: [cR1, cR2, cPeak], color: [canopyTint, canopyTint, canopyGlass], center: faceCenter },
    { points: [cL2, cL1, cPeak], color: [canopyTint, canopyTint, canopyGlass], center: faceCenter },
    { points: [cPeak, cR2, cAft], color: [canopyGlass, canopyTint, canopyGlass], center: faceCenter },
    { points: [cL2, cPeak, cAft], color: [canopyTint, canopyGlass, canopyGlass], center: faceCenter }
  ];
  const canopyFinal = s3dSubdivideFaces(canopyFaces, mid ? 1 : 3);
  lineSegs.push(
    [cFwd, cR1], [cR1, cR2], [cR2, cAft],
    [cFwd, cL1], [cL1, cL2], [cL2, cAft],
    [cFwd, cPeak], [cPeak, cAft]
  );

  const hFront = [0, 2.15, 0.56];
  const hTop = [0, 1.85, 0.68];
  const hBack = [0, 1.55, 0.55];
  const hLeft = [-0.14, 1.85, 0.52];
  const hRight = [0.14, 1.85, 0.52];
  faceCenter = [0, 1.85, 0.6];
  addTri(hFront, hRight, hTop, helmetColor);
  addTri(hFront, hTop, hLeft, helmetColor);
  addTri(hTop, hRight, hBack, helmetColor);
  addTri(hLeft, hTop, hBack, helmetColor);

  const wFwd = [0, 1.65, -0.39];
  const wAft = [0, 0.75, -0.37];
  const wBotFwd = [0, 1.42, -0.52];
  const wBotAft = [0, 0.98, -0.51];
  const wL = [-0.13, 1.20, -0.43];
  const wR = [0.13, 1.20, -0.43];
  faceCenter = [0, 1.2, -0.45];
  addTri(wFwd, wBotFwd, wR, tireColor);
  addTri(wFwd, wL, wBotFwd, tireColor);
  addTri(wBotFwd, wBotAft, wR, tireColor);
  addTri(wL, wBotFwd, wBotAft, tireColor);
  addTri(wBotAft, wAft, wR, tireColor);
  addTri(wL, wBotAft, wAft, tireColor);

  const finRootLe = [0, -4.45, 0.22];
  const finRootTe = [0, -5.55, 0.14];
  const finTipLe = [0, -5.15, 1.72];
  const finTipTe = [0, -5.92, 1.72];
  const finThickness = 0.055;
  const finMidLe = [0, -4.80, 0.97];
  const finMidTe = [0, -5.735, 0.93];
  faceCenter = [0, -5.0, 0.9];
  for (const side of [-1, 1]) {
    const dx = side * finThickness;
    const rLe = [dx, finRootLe[1], finRootLe[2]];
    const rTe = [dx, finRootTe[1], finRootTe[2]];
    const mLe = [dx, finMidLe[1], finMidLe[2]];
    const mTe = [dx, finMidTe[1], finMidTe[2]];
    const tLe = [dx, finTipLe[1], finTipLe[2]];
    const tTe = [dx, finTipTe[1], finTipTe[2]];
    if (side === 1) {
      addQuad(rLe, mLe, mTe, rTe, fuseTop, fuseTop, accent, accent);
      addQuad(mLe, tLe, tTe, mTe, fuseTop, accent, accent, accent);
    } else {
      addQuad(mLe, rLe, rTe, mTe, fuseTop, fuseTop, accent, accent);
      addQuad(tLe, mLe, mTe, tTe, fuseTop, accent, accent, accent);
    }
  }
  addQuad(
    [-finThickness, finRootLe[1], finRootLe[2]],
    [finThickness, finRootLe[1], finRootLe[2]],
    [finThickness, finTipLe[1], finTipLe[2]],
    [-finThickness, finTipLe[1], finTipLe[2]],
    fuseTop
  );
  addQuad(
    [finThickness, finRootTe[1], finRootTe[2]],
    [-finThickness, finRootTe[1], finRootTe[2]],
    [-finThickness, finTipTe[1], finTipTe[2]],
    [finThickness, finTipTe[1], finTipTe[2]],
    accent
  );
  lineSegs.push(
    [finRootLe, finTipLe],
    [finTipLe, finTipTe],
    [finTipTe, finRootTe],
    [[0, -5.32, 0.18], [0, -5.72, 1.72]]
  );

  const hSpanHalf = 2.65;
  const hZ = 1.72;
  const hRootLe = -5.12;
  const hRootTe = -5.92;
  const hTipLe = -5.34;
  const hTipTe = -5.88;
  faceCenter = [0, -5.6, hZ];
  for (const side of [-1, 1]) {
    const x0 = 0;
    const x1 = side * hSpanHalf;
    const pLe0 = [x0, hRootLe, hZ + 0.03];
    const pLe1 = [x1, hTipLe, hZ + 0.02];
    const pTe1 = [x1, hTipTe, hZ + 0.02];
    const pTe0 = [x0, hRootTe, hZ + 0.03];
    const pBotLe0 = [x0, hRootLe, hZ - 0.03];
    const pBotLe1 = [x1, hTipLe, hZ - 0.02];
    const pBotTe1 = [x1, hTipTe, hZ - 0.02];
    const pBotTe0 = [x0, hRootTe, hZ - 0.03];
    quadTarget = wingFaces;
    if (side === 1) {
      addQuad(pLe0, pLe1, pTe1, pTe0, wingUpper, wingUpper, wingMid, wingMid);
      addQuad(pBotLe1, pBotLe0, pBotTe0, pBotTe1, wingUnder);
    } else {
      addQuad(pLe1, pLe0, pTe0, pTe1, wingUpper, wingUpper, wingMid, wingMid);
      addQuad(pBotLe0, pBotLe1, pBotTe1, pBotTe0, wingUnder);
    }
    quadTarget = faces;
    lineSegs.push(
      [pLe0, pLe1],
      [pLe1, pTe1],
      [pTe1, pTe0],
      [[x0, -5.68, hZ + 0.035], [x1, -5.72, hZ + 0.025]]
    );
  }

  if (pbr) {
    const body = s3dMeshFromFaces(faces, 1, { pbr: true, material: 'body', renderOrder: 1 });
    const wings = s3dMeshFromFaces(wingFaces, 1, { pbr: true, material: 'wing', renderOrder: 2 });
    const glass = s3dMeshFromFaces(canopyFinal, 0.74, { pbr: true, material: 'canopy', renderOrder: 3 });
    if (body) group.add(body);
    if (wings) group.add(wings);
    if (glass) group.add(glass);
  } else {
    group.add(s3dMeshFromFaces([...faces, ...wingFaces, ...canopyFinal]));
    group.add(s3dLinesFromSegments(lineSegs, 0x0b121a, 0.65));
  }
  return group;
}

function s3dBuildMarkerTemplate(type, colorHex, lod = 'low') {
  const THREE = _THREE();
  if (!THREE) return null;
  const key = s3dTemplateKey(type, colorHex, lod);
  const cached = s3dMarkerTemplates.get(key);
  if (cached) {
    // Refresh recency so the templates in active use survive eviction.
    s3dMarkerTemplates.delete(key);
    s3dMarkerTemplates.set(key, cached);
    return cached;
  }
  const isStation = key.startsWith('station|');
  const isParaglider = key.startsWith('paraglider|');
  const isGlider = key.startsWith('glider|');
  const isHangGlider = key.startsWith('hangglider|');
  const isHelicopter = key.startsWith('helicopter|');
  const isJet = key.startsWith('jet|');
  const isPowered = key.startsWith('powered|');
  const isDrone = key.startsWith('drone|');
  const quality = lod === 'selectedHi' ? 2 : 1;
  const colorPart = prefix => key.slice(prefix.length).split('|')[0];
  let built;
  if (isStation) {
    const palette = s3dModelPalette(colorPart('station|'));
    if (!palette) return null;
    built = s3dGroundStation(palette, quality);
  } else if (isParaglider) {
    built = s3dParagliderModel(colorPart('paraglider|'), quality);
  } else if (isGlider) {
    // One sailplane builder for every glider marker: the selected marker uses
    // full quality, unselected markers a mid-quality version (flattened below
    // into a single unlit mesh with baked shading).
    try {
      built = s3dSailplaneModelClassic(colorPart('glider|'), lod === 'selectedHi' ? 2 : 1.5);
    } catch (err) {
      console.warn('sailplane template failed', err);
      built = null;
    }
  } else if (isHangGlider) {
    built = s3dHangGliderModel(colorPart('hangglider|'), quality);
  } else if (isHelicopter) {
    built = s3dHelicopterModel(colorPart('helicopter|'), quality);
  } else if (isJet) {
    built = s3dPassengerJetModel(colorPart('jet|'), quality);
  } else if (isPowered) {
    built = s3dPropellerPlaneModel(colorPart('powered|'), quality);
  } else if (isDrone) {
    built = s3dDroneModel(colorPart('drone|'), quality);
  } else {
    built = s3dDartModel(colorPart('dart|'), quality);
  }
  if (!built) return null;
  let template;
  if (lod === 'selectedHi') {
    // The hi-detail model keeps its own lit body/canopy/line materials, so do
    // not flatten it into the shared unlit vertex-colour mesh.
    built.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(built);
    const size = box.getSize(new THREE.Vector3());
    built.userData.modelSize = Math.max(size.x, size.y, size.z) || S3D_ARROW_LEN;
    built.userData.spanX = size.x || built.userData.modelSize;
    // Brighten pass is sailplane-only: the focused glider reads brighter at
    // every sun angle. The boost is vertex-coloured (each face's own paint
    // added as a small emissive term via the shader) — a flat white emissive
    // used to wash the accent fuselage out to grey between the wings.
    if (isGlider) {
      built.traverse(child => {
        const mats = Array.isArray(child.material) ? child.material : (child.material ? [child.material] : []);
        for (const m of mats) {
          if (!m || !m.color) continue;
          if ('emissive' in m && !m.transparent && !m.userData?.s3dNoBrighten) {
            const prevPatch = m.onBeforeCompile;
            const prevKey = m.customProgramCacheKey;
            m.onBeforeCompile = (shader, renderer) => {
              if (prevPatch) prevPatch(shader, renderer);
              shader.fragmentShader = shader.fragmentShader.replace(
                '#include <opaque_fragment>',
                `outgoingLight += vColor.rgb * 0.20;
                 #include <opaque_fragment>`
              );
            };
            m.customProgramCacheKey = () => `${prevKey ? prevKey() : ''}+s3d-vbright-0.20`;
            m.needsUpdate = true;
          }
          if (m.envMapIntensity != null) {
            m.envMapIntensity = Math.min(2, (m.envMapIntensity ?? 0.5) * 1.4);
          }
        }
      });
    }
    template = built;
  } else {
    template = s3dFlattenModel(built);
    // dispose the temporary build group; template keeps its own shared resources
    built.traverse?.(child => {
      if (child.userData?.shared) return;
      child.geometry?.dispose?.();
      if (Array.isArray(child.material)) child.material.forEach(m => m.dispose?.());
      else child.material?.dispose?.();
    });
  }
  if (!template) return null;
  template.userData.key = key;
  template.userData.modelId = isStation ? 'station' : (isParaglider ? 'paraglider' : (isGlider ? 'glider' : (isHangGlider ? 'hangglider' : (isHelicopter ? 'helicopter' : (isJet ? 'jet' : (isPowered ? 'powered' : (isDrone ? 'drone' : 'dart')))))));
  template.userData.markerPx = (lod === 'selected' || lod === 'selectedHi')
    ? 144
    : (isStation ? S3D_STATION_PX : (isParaglider ? S3D_PARAGLIDER_PX : (isGlider ? S3D_GLIDER_PX : (isHangGlider ? S3D_HANG_GLIDER_PX : (isHelicopter ? S3D_HELICOPTER_PX : (isJet ? S3D_JET_PX : (isPowered ? S3D_POWERED_PX : (isDrone ? S3D_DRONE_PX : S3D_ARROW_PX))))))));
  s3dMarkerTemplates.set(key, template);
  while (s3dMarkerTemplates.size > S3D_TEMPLATE_CACHE_MAX) {
    const oldest = s3dMarkerTemplates.keys().next().value;
    if (oldest === undefined) break;
    s3dMarkerTemplates.delete(oldest);
  }
  return template;
}

function s3dCreateMarkerInstance(type, colorHex, lod = 'low') {
  const THREE = _THREE();
  const template = s3dBuildMarkerTemplate(type, colorHex, lod);
  if (!THREE || !template) return null;
  const group = new THREE.Group();
  group.rotation.order = 'ZYX';
  for (const child of template.children) {
    const copy = child.isMesh
      ? new THREE.Mesh(child.geometry, child.material)
      : new THREE.LineSegments(child.geometry, child.material);
    copy.frustumCulled = false;
    copy.renderOrder = child.renderOrder;
    // Geometry/material belong to the shared template; do not dispose them
    // when an individual marker leaves the scene.
    copy.userData.shared = true;
    if (child.userData?.s3dSuspensionLines) copy.userData.s3dSuspensionLines = true;
    group.add(copy);
  }
  group.userData.templateKey = template.userData.key;
  group.userData.modelSize = template.userData.modelSize;
  group.userData.spanX = template.userData.spanX;
  group.userData.modelId = template.userData.modelId;
  group.userData.markerPx = template.userData.markerPx;
  return group;
}
// --- S3D marker models end ---


export { s3dTemplateKey, s3dBuildMarkerTemplate, s3dCreateMarkerInstance, s3dMarkerTemplates, S3D_STATION_TYPE };
