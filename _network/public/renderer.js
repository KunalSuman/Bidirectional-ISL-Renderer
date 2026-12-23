/**
 * WebGL2 3D Volumetric SDF Hand Renderer + FABRIK 2D IK
 * Ported directly from connection/renderer.cpp
 */

"use strict";

const FINGER_CHAINS = [
  [0, 1, 2, 3, 4],
  [0, 5, 6, 7, 8],
  [0, 9, 10, 11, 12],
  [0, 13, 14, 15, 16],
  [0, 17, 18, 19, 20],
];
const CONNECTIONS = [
  [0,1],[1,2],[2,3],[3,4],
  [0,5],[5,6],[6,7],[7,8],
  [0,9],[9,10],[10,11],[11,12],
  [0,13],[13,14],[14,15],[15,16],
  [0,17],[17,18],[18,19],[19,20],
];
const PALM_OUTLINE = [0, 2, 5, 9, 13, 17];

const HAND_LIGHT_DIR = [0.35, 0.55, 0.75];
const HAND_AMBIENT = 0.40;
const HAND_DIFFUSE = 0.65;
const HAND_SPECULAR = 0.025;
const FINGER_THICKNESS_SCALE = 0.65;
const THUMB_THICKNESS_SCALE = 0.60;
const PALM_HALF_DEPTH = 0.028;
const PALM_DEPTH_OFFSET = 0.012;
const PALM_FRONT_Z = PALM_HALF_DEPTH - PALM_DEPTH_OFFSET;
const FINGER_PALM_CLEARANCE = 0.008;
const GLOBAL_SCALE = 2.05;
const BASE_FPS = 30.0;

const VERT_SRC = `#version 300 es
in vec2 aUnitPos;
uniform vec4 uQuadBounds;
uniform vec2 uOrthoHalf;
out vec2 vWorldXY;
void main() {
  vec2 world = mix(uQuadBounds.xy, uQuadBounds.zw, aUnitPos);
  vWorldXY = world;
  gl_Position = vec4(world / uOrthoHalf, 0.0, 1.0);
}`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vWorldXY;
out vec4 fragColor;

uniform vec4 uJoints[21];
uniform vec3 uLightDirection;
uniform float uAmbient;
uniform float uDiffuseStrength;
uniform float uSpecularStrength;
uniform float uPalmHalfDepth;
uniform int uDebugView;
uniform float uPalmDepthOffset;

float smoothUnion(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}

int chainIndex(int finger, int segment) {
  return finger == 0 ? segment : 4 * finger + segment;
}

float palmCapsuleSdf(vec3 p, int aIndex, int bIndex, float radiusXY) {
  vec2 a = uJoints[aIndex].xy;
  vec2 b = uJoints[bIndex].xy;
  vec2 ab = b - a;
  float t = clamp(dot(p.xy - a, ab) / max(dot(ab, ab), 0.000001), 0.0, 1.0);
  vec2 delta = p.xy - (a + ab * t);
  float zDepth = max(uPalmHalfDepth, 0.0001);
  float scaledDistance = sqrt(dot(delta, delta) / (radiusXY * radiusXY)
                            + (p.z * p.z) / (zDepth * zDepth));
  return (scaledDistance - 1.0) * min(radiusXY, zDepth);
}

float palmRadius(int aIndex, int bIndex) {
  float span = length(uJoints[bIndex].xy - uJoints[aIndex].xy);
  return clamp(span * 0.13, 0.035, 0.052);
}

int palmOutlineIndex(int point) {
  if (point == 0) return 0;
  if (point == 1) return 2;
  if (point == 2) return 5;
  if (point == 3) return 9;
  if (point == 4) return 13;
  return 17;
}

float palmFootprintSdf(vec2 p) {
  float minDistanceSquared = 1e6;
  bool inside = false;
  for (int edge = 0; edge < 6; ++edge) {
    int aIndex = palmOutlineIndex(edge);
    int nextPoint = edge == 5 ? 0 : edge + 1;
    int bIndex = palmOutlineIndex(nextPoint);
    vec2 a = uJoints[aIndex].xy;
    vec2 b = uJoints[bIndex].xy;
    vec2 ab = b - a;
    float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 0.000001), 0.0, 1.0);
    vec2 delta = p - (a + ab * t);
    minDistanceSquared = min(minDistanceSquared, dot(delta, delta));

    bool crosses = (a.y > p.y) != (b.y > p.y);
    float verticalSpan = b.y - a.y;
    float safeVerticalSpan = abs(verticalSpan) > 0.000001
      ? verticalSpan : (verticalSpan < 0.0 ? -0.000001 : 0.000001);
    float crossingX = a.x + (p.y - a.y) * (b.x - a.x) / safeVerticalSpan;
    if (crosses && p.x < crossingX) inside = !inside;
  }
  float distanceToEdge = sqrt(minDistanceSquared);
  return inside ? -distanceToEdge : distanceToEdge;
}

float palmInteriorSdf(vec3 p) {
  const float rounding = 0.012;
  float footprint = palmFootprintSdf(p.xy);
  float depth = abs(p.z) - max(uPalmHalfDepth - rounding, 0.0001);
  vec2 outside = max(vec2(footprint, depth), vec2(0.0));
  return min(max(footprint, depth), 0.0) + length(outside) - rounding;
}

float palmSdf(vec3 p) {
  p.z += uPalmDepthOffset;
  float d = palmCapsuleSdf(p, 0, 5, palmRadius(0, 5));
  d = smoothUnion(d, palmCapsuleSdf(p, 5, 9, palmRadius(5, 9)), 0.018);
  d = smoothUnion(d, palmCapsuleSdf(p, 9, 13, palmRadius(9, 13)), 0.018);
  d = smoothUnion(d, palmCapsuleSdf(p, 13, 17, palmRadius(13, 17)), 0.018);
  d = smoothUnion(d, palmCapsuleSdf(p, 17, 0, palmRadius(17, 0)), 0.018);
  d = smoothUnion(d, palmCapsuleSdf(p, 0, 9, palmRadius(0, 9)), 0.018);
  d = smoothUnion(d, palmCapsuleSdf(p, 0, 13, palmRadius(0, 13)), 0.018);
  d = smoothUnion(d, palmCapsuleSdf(p, 0, 1, palmRadius(0, 1)), 0.018);
  d = smoothUnion(d, palmCapsuleSdf(p, 1, 2, palmRadius(1, 2)), 0.018);
  d = smoothUnion(d, palmInteriorSdf(p), 0.018);
  return d;
}

float thumbSdf(vec3 p) {
  float d = 1e3;
  for (int segment = 0; segment < 4; ++segment) {
    int aIndex = segment;
    int bIndex = segment + 1;
    vec3 a = uJoints[aIndex].xyz;
    vec3 b = uJoints[bIndex].xyz;
    vec3 ab = b - a;
    float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 0.000001), 0.0, 1.0);
    float radiusA = max(uJoints[aIndex].w, 0.018);
    float radiusB = max(uJoints[bIndex].w, 0.018);
    float radius = mix(radiusA, radiusB, smoothstep(0.0, 1.0, t));
    d = smoothUnion(d, length(p - (a + ab * t)) - radius, 0.018);
  }
  return d;
}

vec3 fingerPoint(int finger, int point) {
  return uJoints[finger * 4 + point + 1].xyz;
}

float fingerPointRadius(int finger, int point) {
  return max(uJoints[finger * 4 + point + 1].w, 0.018);
}

vec3 fingerTangent(int finger, int point) {
  if (point == 0) return fingerPoint(finger, 1) - fingerPoint(finger, 0);
  if (point == 3) return fingerPoint(finger, 3) - fingerPoint(finger, 2);
  return 0.5 * (fingerPoint(finger, point + 1) - fingerPoint(finger, point - 1));
}

vec3 hermitePoint(vec3 a, vec3 b, vec3 tA, vec3 tB, float t) {
  float t2 = t * t, t3 = t2 * t;
  return (2.0*t3 - 3.0*t2 + 1.0) * a
       + (t3 - 2.0*t2 + t) * tA
       + (-2.0*t3 + 3.0*t2) * b
       + (t3 - t2) * tB;
}

vec3 hermiteDerivative(vec3 a, vec3 b, vec3 tA, vec3 tB, float t) {
  float t2 = t * t;
  return (6.0*t2 - 6.0*t) * a
       + (3.0*t2 - 4.0*t + 1.0) * tA
       + (-6.0*t2 + 6.0*t) * b
       + (3.0*t2 - 2.0*t) * tB;
}

vec3 hermiteSecondDerivative(vec3 a, vec3 b, vec3 tA, vec3 tB, float t) {
  return (12.0*t - 6.0) * a
       + (6.0*t - 4.0) * tA
       + (-12.0*t + 6.0) * b
       + (6.0*t - 2.0) * tB;
}

float fingerCurveSpanSdf(vec3 p, vec3 a, vec3 b, vec3 tA, vec3 tB, float rA, float rB) {
  vec3 chord = b - a;
  float t = clamp(dot(p - a, chord) / max(dot(chord, chord), 0.000001), 0.0, 1.0);
  for (int refine = 0; refine < 2; ++refine) {
    vec3 curve = hermitePoint(a, b, tA, tB, t);
    vec3 first = hermiteDerivative(a, b, tA, tB, t);
    vec3 second = hermiteSecondDerivative(a, b, tA, tB, t);
    vec3 offset = curve - p;
    float denom = dot(first, first) + dot(offset, second);
    if (abs(denom) > 0.000001)
      t = clamp(t - dot(offset, first) / denom, 0.0, 1.0);
  }
  vec3 closest = hermitePoint(a, b, tA, tB, t);
  float radius = mix(rA, rB, smoothstep(0.0, 1.0, t));
  return length(p - closest) - radius;
}

float smoothFingerSdf(vec3 p) {
  float d = 1e3;
  for (int finger = 1; finger < 5; ++finger) {
    for (int span = 0; span < 3; ++span) {
      vec3 a = fingerPoint(finger, span);
      vec3 b = fingerPoint(finger, span + 1);
      vec3 tA = fingerTangent(finger, span);
      vec3 tB = fingerTangent(finger, span + 1);
      float rA = fingerPointRadius(finger, span);
      float rB = fingerPointRadius(finger, span + 1);

      vec3 c1 = a + tA * (1.0 / 3.0);
      vec3 c2 = b - tB * (1.0 / 3.0);
      vec3 center = 0.25 * (a + c1 + c2 + b);
      float hullRadius = sqrt(max(
        max(dot(a - center, a - center), dot(c1 - center, c1 - center)),
        max(dot(c2 - center, c2 - center), dot(b - center, b - center))
      ));
      float lowerBound = length(p - center) - hullRadius - max(rA, rB);
      if (lowerBound > d + 0.018) continue;

      float spanSdf = fingerCurveSpanSdf(p, a, b, tA, tB, rA, rB);
      d = smoothUnion(d, spanSdf, 0.018);
    }
  }
  return d;
}

float fingerSdf(vec3 p) {
  return smoothUnion(thumbSdf(p), smoothFingerSdf(p), 0.018);
}

float handSdf(vec3 p, out float fingerWeight) {
  if (uDebugView == 1) {
    fingerWeight = 0.0;
    return palmSdf(p);
  }
  if (uDebugView == 2) {
    fingerWeight = 1.0;
    return fingerSdf(p);
  }
  float palmDistance = palmSdf(p);
  float fingerDistance = fingerSdf(p);
  float palmSurfaceDistance = abs(palmDistance);
  float fingerSurfaceDistance = abs(fingerDistance);
  float transition = clamp(0.5 + (palmSurfaceDistance - fingerSurfaceDistance) / (2.0 * 0.018), 0.0, 1.0);
  fingerWeight = transition * transition * (3.0 - 2.0 * transition);
  return smoothUnion(palmDistance, fingerDistance, 0.018);
}

float handSdfOnly(vec3 p) {
  float unused = 0.0;
  return handSdf(p, unused);
}

float jointTint(vec3 p) {
  float tint = 0.0;
  for (int finger = 0; finger < 5; ++finger) {
    for (int joint = 1; joint < 4; ++joint) {
      int index = chainIndex(finger, joint);
      float radius = max(uJoints[index].w * 1.35, 0.025);
      float amount = 1.0 - smoothstep(radius * 0.45, radius, length(p - uJoints[index].xyz));
      tint = max(tint, amount * 0.45);
    }
  }
  return tint;
}

void main() {
  vec3 rayOrigin = vec3(vWorldXY, 1.4);
  vec3 rayDirection = vec3(0.0, 0.0, -1.0);
  float t = 0.0;
  vec3 p = rayOrigin;
  bool hit = false;
  float fingerWeight = 0.0;

  for (int step = 0; step < 45; ++step) {
    p = rayOrigin + rayDirection * t;
    float d = handSdf(p, fingerWeight);
    if (d < 0.0015) {
      hit = true;
      break;
    }
    t += max(d * 0.90, 0.004);
    if (t > 2.8) break;
  }
  if (!hit) discard;

  float eps = 0.0025;
  vec3 k1 = vec3( 1.0, -1.0, -1.0);
  vec3 k2 = vec3(-1.0, -1.0,  1.0);
  vec3 k3 = vec3(-1.0,  1.0, -1.0);
  vec3 k4 = vec3( 1.0,  1.0,  1.0);
  vec3 normal = normalize(
    k1 * handSdfOnly(p + k1 * eps) +
    k2 * handSdfOnly(p + k2 * eps) +
    k3 * handSdfOnly(p + k3 * eps) +
    k4 * handSdfOnly(p + k4 * eps)
  );

  vec3 light = normalize(uLightDirection);
  vec3 view = vec3(0.0, 0.0, 1.0);
  vec3 halfway = normalize(light + view);
  float diffuse = max(dot(normal, light), 0.0);
  float specular = pow(max(dot(normal, halfway), 0.0), 18.0);

  vec3 palmSkin   = vec3(0.74, 0.60, 0.52);
  vec3 fingerSkin = vec3(0.84, 0.69, 0.59);
  vec3 skin = mix(palmSkin, fingerSkin, fingerWeight);
  skin = mix(skin, vec3(0.79, 0.64, 0.56), jointTint(p));
  vec3 color = skin * (uAmbient + uDiffuseStrength * diffuse)
             + vec3(1.0) * (uSpecularStrength * specular);
  fragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}`;

function vLen(x, y) { return Math.hypot(x, y); }
function vNorm(x, y, fx = 1, fy = 0) {
  const n = Math.hypot(x, y);
  return n > 1e-6 ? [x / n, y / n] : [fx, fy];
}
function smoothProfile(t) {
  t = Math.max(0, Math.min(1, t));
  return t * t * (3 - 2 * t);
}
function createPoseState() {
  return {
    initialized: false,
    lengths: Array.from({ length: 5 }, () => [0, 0, 0, 0]),
  };
}

function correctHandPose(hand, state) {
  const raw = hand.map((p) => [p[0], p[1]]);
  for (let f = 0; f < 5; f++) {
    const chain = FINGER_CHAINS[f];
    for (let s = 0; s < 4; s++) {
      const a = chain[s], b = chain[s + 1];
      const observed = vLen(raw[b][0] - raw[a][0], raw[b][1] - raw[a][1]);
      if (!state.initialized) state.lengths[f][s] = observed;
      else state.lengths[f][s] = 0.92 * state.lengths[f][s] + 0.08 * observed;
    }
    const p = chain.map((idx) => [raw[idx][0], raw[idx][1]]);
    const root = [p[0][0], p[0][1]];
    const target = [p[4][0], p[4][1]];
    let total = 0;
    for (let s = 0; s < 4; s++) total += state.lengths[f][s];

    if (vLen(target[0] - root[0], target[1] - root[1]) >= total) {
      const dir = vNorm(target[0] - root[0], target[1] - root[1]);
      for (let s = 0; s < 4; s++) {
        p[s + 1] = [p[s][0] + dir[0] * state.lengths[f][s], p[s][1] + dir[1] * state.lengths[f][s]];
      }
    } else {
      for (let it = 0; it < 5; it++) {
        p[4] = [target[0], target[1]];
        for (let s = 3; s >= 0; s--) {
          const fb = vNorm(raw[chain[s]][0] - raw[chain[s + 1]][0], raw[chain[s]][1] - raw[chain[s + 1]][1]);
          const dir = vNorm(p[s][0] - p[s + 1][0], p[s][1] - p[s + 1][1], fb[0], fb[1]);
          p[s] = [p[s + 1][0] + dir[0] * state.lengths[f][s], p[s + 1][1] + dir[1] * state.lengths[f][s]];
        }
        p[0] = [root[0], root[1]];
        for (let s = 0; s < 4; s++) {
          const fb = vNorm(raw[chain[s + 1]][0] - raw[chain[s]][0], raw[chain[s + 1]][1] - raw[chain[s]][1]);
          const dir = vNorm(p[s + 1][0] - p[s][0], p[s + 1][1] - p[s][1], fb[0], fb[1]);
          p[s + 1] = [p[s][0] + dir[0] * state.lengths[f][s], p[s][1] + dir[1] * state.lengths[f][s]];
        }
      }
    }
    for (let j = 1; j < 5; j++) hand[chain[j]] = [p[j][0], p[j][1]];
  }
  state.initialized = true;
}

function palmFootprintDistance(joints, px, py) {
  let minD2 = 1e6;
  let inside = false;
  for (let edge = 0; edge < 6; edge++) {
    const a = joints[PALM_OUTLINE[edge]];
    const b = joints[PALM_OUTLINE[(edge + 1) % 6]];
    const abx = b[0] - a[0], aby = b[1] - a[1];
    const denom = Math.max(abx * abx + aby * aby, 1e-6);
    const t = Math.max(0, Math.min(1, ((px - a[0]) * abx + (py - a[1]) * aby) / denom));
    const dx = px - (a[0] + abx * t);
    const dy = py - (a[1] + aby * t);
    minD2 = Math.min(minD2, dx * dx + dy * dy);
    if ((a[1] > py) !== (b[1] > py)) {
      const crossX = a[0] + (py - a[1]) * (b[0] - a[0]) / (b[1] - a[1]);
      if (px < crossX) inside = !inside;
    }
  }
  const d = Math.sqrt(minD2);
  return inside ? -d : d;
}

function buildJointUniforms(joints) {
  const data = new Float32Array(21 * 4);
  for (let i = 0; i < 21; i++) {
    data[i * 4 + 0] = joints[i][0];
    data[i * 4 + 1] = joints[i][1];
    data[i * 4 + 2] = 0.0;
    data[i * 4 + 3] = 0.025;
  }

  const knuckleSpan = vLen(joints[5][0] - joints[17][0], joints[5][1] - joints[17][1]);
  const radiusCap = knuckleSpan > 1e-4 ? knuckleSpan * 0.14 : 0.085;
  const jointAlong = new Float32Array(21);

  for (let f = 0; f < 5; f++) {
    const firstSeg = f === 0 ? 0 : 1;
    const segLen = [0, 0, 0, 0];
    const cum = [0, 0, 0, 0, 0];
    let totalLen = 0;
    for (let s = firstSeg; s < 4; s++) {
      const a = FINGER_CHAINS[f][s], b = FINGER_CHAINS[f][s + 1];
      segLen[s] = vLen(joints[b][0] - joints[a][0], joints[b][1] - joints[a][1]);
      cum[s + 1] = cum[s] + segLen[s];
      totalLen += segLen[s];
    }
    let baseRadius = Math.max(0.030, radiusCap * 0.95);
    baseRadius *= FINGER_THICKNESS_SCALE * (f === 0 ? THUMB_THICKNESS_SCALE : 1.0);
    baseRadius = Math.max(0.020, baseRadius);
    const tipTaper = 0.12;

    for (let j = firstSeg; j <= 4; j++) {
      const along = totalLen > 1e-6 ? cum[j] / totalLen : 0.0;
      const radius = baseRadius * (1.0 - tipTaper * smoothProfile(along));
      const idx = FINGER_CHAINS[f][j];
      data[idx * 4 + 3] = radius;
      jointAlong[idx] = along;
    }
  }

  for (let f = 0; f < 5; f++) {
    for (let j = 1; j <= 4; j++) {
      const idx = FINGER_CHAINS[f][j];
      const radius = data[idx * 4 + 3];
      const reqZ = PALM_FRONT_Z + radius + FINGER_PALM_CLEARANCE;
      const rampZ = reqZ * smoothProfile(jointAlong[idx]);
      const liftGate = j === 1 ? 0.0 : (j === 2 ? 0.7 : 1.0);
      const dist = palmFootprintDistance(joints, joints[idx][0], joints[idx][1]);
      const overlap = dist <= 0.0 ? 1.0 : 1.0 - smoothProfile(dist / (radius + 0.06));
      data[idx * 4 + 2] = Math.max(rampZ, overlap * liftGate * reqZ);
    }
  }

  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
  for (let i = 0; i < 21; i++) {
    minX = Math.min(minX, joints[i][0]);
    maxX = Math.max(maxX, joints[i][0]);
    minY = Math.min(minY, joints[i][1]);
    maxY = Math.max(maxY, joints[i][1]);
  }
  const margin = 0.16;
  return {
    data,
    bounds: [minX - margin, minY - margin, maxX + margin, maxY + margin],
  };
}

class IslHandRenderer {
  constructor() {
    this.glCanvas = document.getElementById("glCanvas");
    this.overlayCanvas = document.getElementById("overlayCanvas");
    this.ctx2d = this.overlayCanvas.getContext("2d");
    this.gl = this.glCanvas.getContext("webgl2", {
      alpha: true,
      antialias: true,
      premultipliedAlpha: false,
    });

    this.statusDot = document.getElementById("statusDot");
    this.statusText = document.getElementById("statusText");
    this.backendBadge = document.getElementById("backendBadge");
    this.emptyState = document.getElementById("emptyState");
    this.missingBanner = document.getElementById("missingBanner");
    this.glossPills = document.getElementById("glossPills");
    this.playPauseBtn = document.getElementById("playPauseBtn");
    this.replayBtn = document.getElementById("replayBtn");
    this.speedSlider = document.getElementById("speedSlider");
    this.speedVal = document.getElementById("speedVal");
    this.modeSeg = document.getElementById("modeSeg");

    this.items = [];
    this.boundsCache = [];
    this.pillEls = [];
    this.itemIdx = 0;
    this.itemElapsed = 0;
    this.speedFactor = 0.5;
    this.isPaused = true;
    this.poseState1 = createPoseState();
    this.poseState2 = createPoseState();
    this.lastTs = performance.now();

    this.webglReady = this.initWebGL();
    this.renderMode = this.webglReady ? 3 : 2;
    if (!this.webglReady) this.backendBadge.textContent = "2D Skeleton Fallback";

    this.bindControls();
    window.addEventListener("resize", () => this.resize());
    this.resize();
    this.updateButtons();
    requestAnimationFrame((ts) => this.tick(ts));
  }

  initWebGL() {
    const gl = this.gl;
    if (!gl) return false;
    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        console.error("Shader error:", gl.getShaderInfoLog(s));
        gl.deleteShader(s);
        return null;
      }
      return s;
    };
    const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return false;

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error("Link error:", gl.getProgramInfoLog(prog));
      return false;
    }

    this.program = prog;
    this.quadVao = gl.createVertexArray();
    gl.bindVertexArray(this.quadVao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0,0, 1,0, 1,1, 0,0, 1,1, 0,1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "aUnitPos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.uniforms = {
      quadBounds: gl.getUniformLocation(prog, "uQuadBounds"),
      orthoHalf: gl.getUniformLocation(prog, "uOrthoHalf"),
      joints: gl.getUniformLocation(prog, "uJoints"),
      lightDirection: gl.getUniformLocation(prog, "uLightDirection"),
      ambient: gl.getUniformLocation(prog, "uAmbient"),
      diffuse: gl.getUniformLocation(prog, "uDiffuseStrength"),
      specular: gl.getUniformLocation(prog, "uSpecularStrength"),
      palmHalfDepth: gl.getUniformLocation(prog, "uPalmHalfDepth"),
      palmDepthOffset: gl.getUniformLocation(prog, "uPalmDepthOffset"),
      debugView: gl.getUniformLocation(prog, "uDebugView"),
    };
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    return true;
  }

  bindControls() {
    this.playPauseBtn.addEventListener("click", () => {
      if (this.items.length === 0) return;
      if (this.itemIdx >= this.items.length) {
        this.jumpTo(0);
        this.isPaused = false;
      } else {
        this.isPaused = !this.isPaused;
      }
      this.updateButtons();
    });

    this.replayBtn.addEventListener("click", () => {
      if (this.items.length === 0) return;
      this.jumpTo(0);
      this.isPaused = false;
      this.updateButtons();
    });

    this.speedSlider.addEventListener("input", () => {
      this.speedFactor = parseFloat(this.speedSlider.value);
      this.speedVal.textContent = `${this.speedFactor.toFixed(2)}x`;
    });

    this.modeSeg.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        const m = Number(btn.dataset.mode);
        if (m === 3 && !this.webglReady) return;
        this.renderMode = m;
        this.updateButtons();
      });
    });
  }

  loadSequence(items) {
    this.items = items || [];
    this.boundsCache = this.items.map((it) => {
      if (it.kind === "word" && it.found && it.frames.length > 0) {
        let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
        for (const frame of it.frames) {
          for (const pt of frame) {
            minX = Math.min(minX, pt[0]);
            maxX = Math.max(maxX, pt[0]);
            minY = Math.min(minY, pt[1]);
            maxY = Math.max(maxY, pt[1]);
          }
        }
        const scale = Math.max(maxX - minX, maxY - minY);
        return { cx: (minX + maxX) * 0.5, cy: (minY + maxY) * 0.5, scale: scale < 1e-4 ? 1.0 : scale };
      }
      return null;
    });

    this.buildPills();
    this.jumpTo(0);
    this.isPaused = this.items.length === 0;
    this.updateButtons();
  }

  buildPills() {
    this.glossPills.innerHTML = "";
    this.pillEls = [];
    if (this.items.length === 0) {
      this.glossPills.innerHTML = `<span class="muted-hint">No gloss tokens yet.</span>`;
      return;
    }
    this.items.forEach((it, idx) => {
      const el = document.createElement("span");
      el.className = "pill" + (it.found ? "" : " missing");
      if (it.group) {
        el.innerHTML = `${it.label}<span class="sub-tag">${it.group}</span>`;
      } else {
        el.textContent = it.label + (it.found ? "" : " ?");
      }
      el.addEventListener("click", () => {
        this.jumpTo(idx);
        this.isPaused = false;
        this.updateButtons();
      });
      this.glossPills.appendChild(el);
      this.pillEls.push(el);
    });
  }

  updatePills() {
    this.pillEls.forEach((el, idx) => {
      el.classList.toggle("active", idx === this.itemIdx && this.items.length > 0);
      el.classList.toggle("done", idx < this.itemIdx);
    });
  }

  jumpTo(idx) {
    this.itemIdx = Math.max(0, Math.min(this.items.length - 1, idx));
    this.itemElapsed = 0;
    this.poseState1 = createPoseState();
    this.poseState2 = createPoseState();
    this.updatePills();
  }

  updateButtons() {
    this.playPauseBtn.textContent = this.isPaused ? "Play" : "Pause";
    this.modeSeg.querySelectorAll("button").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.mode) === this.renderMode);
    });
  }

  resize() {
    const rect = this.glCanvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(rect.width * dpr));
    const h = Math.max(1, Math.floor(rect.height * dpr));
    if (this.glCanvas.width !== w || this.glCanvas.height !== h) {
      this.glCanvas.width = w;
      this.glCanvas.height = h;
      this.overlayCanvas.width = w;
      this.overlayCanvas.height = h;
      if (this.gl) this.gl.viewport(0, 0, w, h);
    }
  }

  getOrthoHalf() {
    const aspect = this.glCanvas.width / Math.max(1, this.glCanvas.height);
    return aspect >= 1.0 ? [2.5 * aspect, 2.5] : [2.5, 2.5 / aspect];
  }

  drawHandWebGL(joints, orthoHalf) {
    if (!this.webglReady || !this.program) return;
    const gl = this.gl;
    const { data, bounds } = buildJointUniforms(joints);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.quadVao);
    gl.uniform4f(this.uniforms.quadBounds, bounds[0], bounds[1], bounds[2], bounds[3]);
    gl.uniform2f(this.uniforms.orthoHalf, orthoHalf[0], orthoHalf[1]);
    gl.uniform4fv(this.uniforms.joints, data);
    gl.uniform3f(this.uniforms.lightDirection, HAND_LIGHT_DIR[0], HAND_LIGHT_DIR[1], HAND_LIGHT_DIR[2]);
    gl.uniform1f(this.uniforms.ambient, HAND_AMBIENT);
    gl.uniform1f(this.uniforms.diffuse, HAND_DIFFUSE);
    gl.uniform1f(this.uniforms.specular, HAND_SPECULAR);
    gl.uniform1f(this.uniforms.palmHalfDepth, PALM_HALF_DEPTH);
    gl.uniform1f(this.uniforms.palmDepthOffset, PALM_DEPTH_OFFSET);
    gl.uniform1i(this.uniforms.debugView, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
  }

  drawSkeleton2D(joints, orthoHalf, color) {
    const w = this.overlayCanvas.width;
    const h = this.overlayCanvas.height;
    const toScreen = (pt) => [
      ((pt[0] / orthoHalf[0]) * 0.5 + 0.5) * w,
      ((-pt[1] / orthoHalf[1]) * 0.5 + 0.5) * h,
    ];
    const ctx = this.ctx2d;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(3, w * 0.0055);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const [a, b] of CONNECTIONS) {
      const pa = toScreen(joints[a]);
      const pb = toScreen(joints[b]);
      ctx.beginPath();
      ctx.moveTo(pa[0], pa[1]);
      ctx.lineTo(pb[0], pb[1]);
      ctx.stroke();
    }
    ctx.fillStyle = "#fef08a";
    const r = Math.max(4, w * 0.0075);
    for (let i = 0; i < 21; i++) {
      const p = toScreen(joints[i]);
      ctx.beginPath();
      ctx.arc(p[0], p[1], r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  tick(now) {
    requestAnimationFrame((ts) => this.tick(ts));
    this.resize();
    const dt = Math.min(0.1, (now - this.lastTs) / 1000.0);
    this.lastTs = now;

    if (this.gl) {
      this.gl.clearColor(0, 0, 0, 0);
      this.gl.clear(this.gl.COLOR_BUFFER_BIT);
    }
    this.ctx2d.clearRect(0, 0, this.overlayCanvas.width, this.overlayCanvas.height);

    if (this.items.length === 0) {
      this.emptyState.style.display = "flex";
      this.missingBanner.style.display = "none";
      this.statusDot.className = "dot idle";
      this.statusText.textContent = "Ready";
      return;
    }

    this.emptyState.style.display = "none";
    const item = this.items[this.itemIdx];
    const frameDuration = 1.0 / (BASE_FPS * this.speedFactor);
    if (!this.isPaused) this.itemElapsed += dt;

    let finished = false;
    let activePoints = null;

    if (!item.found) {
      this.missingBanner.style.display = "block";
      this.missingBanner.textContent = `"${item.label}" is not in words.data — skipping`;
      this.statusDot.className = "dot warn";
      this.statusText.textContent = `Missing: ${item.label}`;
      if (this.itemElapsed >= 0.85) finished = true;
    } else {
      this.missingBanner.style.display = "none";
      this.statusDot.className = this.isPaused ? "dot idle" : "dot";
      const grp = item.group ? ` (${item.group})` : "";
      this.statusText.textContent = `${this.isPaused ? "Paused" : "Signing"}: ${item.label}${grp}  [${this.itemIdx + 1}/${this.items.length}]`;

      if (item.kind === "alphabet") {
        activePoints = item.frames[0];
        const hold = 1.2 / Math.max(0.4, this.speedFactor * 1.6);
        if (this.itemElapsed >= hold) finished = true;
      } else {
        const seq = item.frames;
        const maxFrames = seq.length;
        const elapsedFrames = Math.max(0, this.itemElapsed / frameDuration);
        const fIdx = Math.min(Math.floor(elapsedFrames), maxFrames - 1);
        const nIdx = Math.min(fIdx + 1, maxFrames - 1);
        const blend = Math.max(0, Math.min(1, elapsedFrames - fIdx));
        const fa = seq[fIdx];
        const fb = seq[nIdx];
        activePoints = fa.map((pt, i) =>
          fb && fb[i]
            ? [pt[0] + (fb[i][0] - pt[0]) * blend, pt[1] + (fb[i][1] - pt[1]) * blend]
            : [pt[0], pt[1]]
        );
        if (Math.floor(elapsedFrames) >= maxFrames) finished = true;
      }
    }

    if (activePoints && activePoints.length >= 21) {
      const hasSecond = activePoints.length >= 42;
      let cx, cy, scale;
      if (item.kind === "alphabet") {
        const n = hasSecond ? 42 : 21;
        let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
        for (let i = 0; i < n; i++) {
          minX = Math.min(minX, activePoints[i][0]);
          maxX = Math.max(maxX, activePoints[i][0]);
          minY = Math.min(minY, activePoints[i][1]);
          maxY = Math.max(maxY, activePoints[i][1]);
        }
        cx = (minX + maxX) * 0.5;
        cy = (minY + maxY) * 0.5;
        scale = Math.max(maxX - minX, maxY - minY);
        if (scale < 1e-4) scale = 1.0;
      } else {
        const b = this.boundsCache[this.itemIdx];
        cx = b.cx; cy = b.cy; scale = b.scale;
      }

      const hand1 = [], hand2 = [];
      for (let i = 0; i < 21; i++) {
        hand1.push([
          ((activePoints[i][0] - cx) / scale) * GLOBAL_SCALE,
          -((activePoints[i][1] - cy) / scale) * GLOBAL_SCALE,
        ]);
        if (hasSecond) {
          hand2.push([
            ((activePoints[i + 21][0] - cx) / scale) * GLOBAL_SCALE,
            -((activePoints[i + 21][1] - cy) / scale) * GLOBAL_SCALE,
          ]);
        }
      }

      const raw1 = hand1.map((p) => [p[0], p[1]]);
      correctHandPose(hand1, this.poseState1);
      const orthoHalf = this.getOrthoHalf();

      if (this.renderMode === 3 && this.webglReady) this.drawHandWebGL(hand1, orthoHalf);
      else if (this.renderMode === 1) this.drawSkeleton2D(raw1, orthoHalf, "#38bdf8");
      else this.drawSkeleton2D(hand1, orthoHalf, "#f59e0b");

      if (hasSecond) {
        const raw2 = hand2.map((p) => [p[0], p[1]]);
        correctHandPose(hand2, this.poseState2);
        if (this.renderMode === 3 && this.webglReady) this.drawHandWebGL(hand2, orthoHalf);
        else if (this.renderMode === 1) this.drawSkeleton2D(raw2, orthoHalf, "#38bdf8");
        else this.drawSkeleton2D(hand2, orthoHalf, "#f59e0b");
      }
    }

    if (finished && !this.isPaused) {
      if (this.itemIdx + 1 < this.items.length) {
        this.jumpTo(this.itemIdx + 1);
      } else {
        this.isPaused = true;
        this.updateButtons();
        this.statusDot.className = "dot idle";
        this.statusText.textContent = "Completed — click Replay or any gloss pill";
      }
    }
  }
}

window.IslHandRenderer = IslHandRenderer;
