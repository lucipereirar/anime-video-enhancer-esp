// Shaders GLSL (WebGL2) del pipeline de mejora.
// Pasada 1: reescalado Catmull-Rom con anti-ringing (fuente -> resolución de pantalla)
// Pasada 2: refinado de líneas estilo Anime4K (empuje de bordes, adelgazado y oscurecido de líneas)
// Pasada 3: nitidez adaptativa al contraste (CAS) + modo comparación
/* exported AE_SHADERS */
var AE_SHADERS = {
  vert: `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`,

  upscale: `#version 300 es
precision highp float;
in vec2 uv;
out vec4 outColor;
uniform sampler2D src;
uniform vec2 srcSize;

vec3 tap(vec2 p) { return texture(src, p).rgb; }

void main() {
  vec2 samplePos = uv * srcSize;
  vec2 tp1 = floor(samplePos - 0.5) + 0.5;
  vec2 f = samplePos - tp1;

  // Pesos Catmull-Rom
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 off12 = w2 / w12;

  vec2 p0 = (tp1 - 1.0) / srcSize;
  vec2 p3 = (tp1 + 2.0) / srcSize;
  vec2 p12 = (tp1 + off12) / srcSize;

  vec3 c = vec3(0.0);
  c += tap(vec2(p0.x,  p0.y))  * w0.x  * w0.y;
  c += tap(vec2(p12.x, p0.y))  * w12.x * w0.y;
  c += tap(vec2(p3.x,  p0.y))  * w3.x  * w0.y;
  c += tap(vec2(p0.x,  p12.y)) * w0.x  * w12.y;
  c += tap(vec2(p12.x, p12.y)) * w12.x * w12.y;
  c += tap(vec2(p3.x,  p12.y)) * w3.x  * w12.y;
  c += tap(vec2(p0.x,  p3.y))  * w0.x  * w3.y;
  c += tap(vec2(p12.x, p3.y))  * w12.x * w3.y;
  c += tap(vec2(p3.x,  p3.y))  * w3.x  * w3.y;

  // Anti-ringing: limitar al rango de los 4 texels más cercanos (evita halos en las líneas)
  vec3 n0 = tap((tp1 + vec2(0.0, 0.0)) / srcSize);
  vec3 n1 = tap((tp1 + vec2(1.0, 0.0)) / srcSize);
  vec3 n2 = tap((tp1 + vec2(0.0, 1.0)) / srcSize);
  vec3 n3 = tap((tp1 + vec2(1.0, 1.0)) / srcSize);
  vec3 mn = min(min(n0, n1), min(n2, n3));
  vec3 mx = max(max(n0, n1), max(n2, n3));
  outColor = vec4(clamp(c, mn, mx), 1.0);
}`,

  refine: `#version 300 es
precision highp float;
in vec2 uv;
out vec4 outColor;
uniform sampler2D tex;
uniform vec2 px;        // 1 / tamaño de salida
uniform float scale;    // factor de escalado (salida / fuente)
uniform float edgeK;    // fuerza de empuje de bordes
uniform float thin;     // adelgazado de líneas
uniform float darken;   // oscurecido de líneas

float lum(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
vec3 s(vec2 o) { return texture(tex, uv + o).rgb; }

void main() {
  float r = max(1.0, scale * 0.5);
  vec2 d = px * r;

  vec3 c = s(vec2(0.0));
  float L  = lum(c);
  float tl = lum(s(vec2(-d.x,  d.y))), t = lum(s(vec2(0.0,  d.y))), tr = lum(s(vec2(d.x,  d.y)));
  float l  = lum(s(vec2(-d.x, 0.0))),                                 rr = lum(s(vec2(d.x, 0.0)));
  float bl = lum(s(vec2(-d.x, -d.y))), b = lum(s(vec2(0.0, -d.y))), br = lum(s(vec2(d.x, -d.y)));

  float gx = (tr + 2.0 * rr + br) - (tl + 2.0 * l + bl);
  float gy = (tl + 2.0 * t + tr) - (bl + 2.0 * b + br);
  float g = length(vec2(gx, gy)) * 0.25;
  float mean = (tl + t + tr + l + L + rr + bl + b + br) / 9.0;

  float edge = smoothstep(0.03, 0.25, g);

  if (edge > 0.0) {
    // Dirección del gradiente: apunta hacia el lado más claro
    vec2 dir = normalize(vec2(gx, gy) + 1e-6);
    vec2 stp = dir * px * max(1.0, scale * 0.75);
    vec3 a = texture(tex, uv - stp).rgb; // lado oscuro (línea)
    vec3 bb = texture(tex, uv + stp).rgb; // lado claro (relleno)
    float La = lum(a), Lb = lum(bb);
    float tt = clamp((L - La) / max(Lb - La, 1e-4), 0.0, 1.0);
    // Umbral < 0.5 => más píxeles van al lado claro => líneas más finas
    float thr = 0.5 - thin * 0.35;
    float k = smoothstep(thr - 0.15, thr + 0.15, tt);
    vec3 target = mix(a, bb, k);
    c = mix(c, target, edgeK * edge);

    // Oscurecer el interior de las líneas
    float dark = darken * edge * clamp((mean - lum(c)) * 6.0, 0.0, 1.0);
    c *= 1.0 - dark * 0.6;
  }
  outColor = vec4(c, 1.0);
}`,

  final: `#version 300 es
precision highp float;
in vec2 uv;
out vec4 outColor;
uniform sampler2D tex;   // imagen refinada
uniform sampler2D orig;  // fuente original (para comparar)
uniform vec2 px;
uniform float sharp;     // 0..1
uniform float split;     // < 0 => sin comparación

void main() {
  // Las texturas internas guardan la imagen con la fila superior en v = 0 (como mpv);
  // el canvas de WebGL tiene el origen abajo, así que se voltea aquí.
  vec2 q = vec2(uv.x, 1.0 - uv.y);
  if (split >= 0.0 && uv.x < split) {
    vec3 o = texture(orig, q).rgb;
    if (split - uv.x < px.x * 1.5) o = vec3(1.0);
    outColor = vec4(o, 1.0);
    return;
  }
  vec3 e = texture(tex, q).rgb;
  if (sharp <= 0.001) { outColor = vec4(clamp(e, 0.0, 1.0), 1.0); return; }
  vec3 bU = texture(tex, q + vec2(0.0,  px.y)).rgb;
  vec3 bD = texture(tex, q + vec2(0.0, -px.y)).rgb;
  vec3 bL = texture(tex, q + vec2(-px.x, 0.0)).rgb;
  vec3 bR = texture(tex, q + vec2( px.x, 0.0)).rgb;

  // AMD FidelityFX CAS (versión simplificada, 5 taps)
  vec3 mn = clamp(min(min(min(bU, bD), min(bL, bR)), e), 0.0, 1.0);
  vec3 mx = clamp(max(max(max(bU, bD), max(bL, bR)), e), 0.0, 1.0);
  vec3 amp = clamp(min(mn, 1.0 - mx) / max(mx, 1e-4), 0.0, 1.0);
  amp = sqrt(amp);
  float peak = -1.0 / mix(8.0, 5.0, sharp);
  vec3 w = amp * peak;
  vec3 col = (e + (bU + bD + bL + bR) * w) / (1.0 + 4.0 * w);
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`
};
