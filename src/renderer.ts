// WebGL renderer: the photo is a texture and every slider move is one draw call.
// The maths matches pipeline.ts so the score agrees with what the player sees.
import type { Params } from './params';
import { makeOp } from './pipeline';

const VERT = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAG = `
precision highp float;
uniform sampler2D u_img;
uniform vec3 u_gain;
uniform float u_k;
uniform float u_s;
uniform float u_split;
uniform vec4 u_view; // xy = offset, zw = scale of the visible window, in texture space
varying vec2 v_uv;

vec3 dec(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 enc(vec3 l) { l = clamp(l, 0.0, 1.0); return mix(12.92 * l, 1.055 * pow(l, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, l)); }

void main() {
  vec3 c = texture2D(u_img, u_view.xy + v_uv * u_view.zw).rgb;
  if (v_uv.x <= u_split) { // the split is in screen space, so it stays put while zoomed
    c = enc(dec(c) * u_gain);
    c = (c - 0.5) * u_k + 0.5;
    float L = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = L + (c - L) * u_s;
  }
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

export class Renderer {
  private gl: WebGLRenderingContext;
  private u: Record<'gain' | 'k' | 's' | 'split' | 'view', WebGLUniformLocation>;
  private tex: WebGLTexture;

  constructor(private canvas: HTMLCanvasElement) {
    // preserveDrawingBuffer keeps the last frame on screen after compositing, so the photo
    // never comes up blank before the first slider move (and the canvas can be exported).
    const gl = canvas.getContext('webgl', { antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('WebGL is not available in this browser.');
    this.gl = gl;

    const prog = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) || 'shader error');
      gl.attachShader(prog, sh);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link error');
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const U = (n: string) => gl.getUniformLocation(prog, n)!;
    this.u = { gain: U('u_gain'), k: U('u_k'), s: U('u_s'), split: U('u_split'), view: U('u_view') };
    gl.uniform4f(this.u.view, 0, 0, 1, 1);

    this.tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }

  setImage(src: TexImageSource, w: number, h: number): void {
    const gl = this.gl;
    this.canvas.width = w;
    this.canvas.height = h;
    gl.viewport(0, 0, w, h);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, src);
  }

  /** The widest image this device can hold as one texture. */
  get maxTextureSize(): number { return this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number; }

  /** Shows a window onto the photo: `x`, `y` are its left and top edge (0–1), `zoom` its magnification. */
  setView(x: number, y: number, zoom: number): void {
    const span = 1 / zoom;
    // The texture is flipped, so its v axis runs up while `y` runs down.
    this.gl.uniform4f(this.u.view, x, 1 - y - span, span, span);
  }

  /** Draws the photo with edit `e`. Left of `split` (0–1) is edited, right is the original. */
  draw(e: Params, split = 2): void {
    const gl = this.gl, op = makeOp(e);
    gl.uniform3f(this.u.gain, op.rg, op.gg, op.bg);
    gl.uniform1f(this.u.k, op.k);
    gl.uniform1f(this.u.s, op.s);
    gl.uniform1f(this.u.split, split);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }
}
