// The blue and indigo flow behind the glass. Drawn at half size, 30 fps, one
// still frame when motion is off. Without WebGL the CSS backdrop shows instead.
import { isStill, onStillChange } from '../motion.ts';

const FRAGMENT = `precision highp float;uniform vec2 r;uniform float t,d;
float h(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+1.),f.x),f.y);}
float band(vec2 p,float y,float slope,float w,float ph){
  float c=y+slope*p.x+.10*sin(p.x*3.1+ph+t*.13)+.05*sin(p.x*6.3-ph-t*.09);
  float e=(p.y-c)/w;return exp(-e*e);}
void main(){
  vec2 uv=gl_FragCoord.xy/r;float a=r.x/r.y;vec2 p=vec2(uv.x*a,uv.y);
  vec2 q=p+.09*vec2(n(p*2.1+t*.03),n(p*2.1+7.-t*.03));
  vec3 c=mix(vec3(.012,.024,.059),vec3(.039,.090,.212),smoothstep(0.,1.,uv.x*.6+(1.-uv.y)*.4));
  float side=a>1.?mix(mix(.10,.55,d),.9,smoothstep(.30,.76,uv.x)):mix(.12,1.,smoothstep(.46,.80,uv.y));
  vec3 blue=vec3(.239,.482,1.),indigo=vec3(.09,.14,.55),ice=mix(blue,vec3(1.),.45);
  c=mix(c,indigo,band(q,.20,.16,.20,1.3)*.9*side);
  c=mix(c,blue,band(q,.86,-.28,.11,4.0)*.95*side);
  c=mix(c,blue,band(q,.10,.34,.07,2.2)*.85*side);
  c+=ice*(band(q,.74,-.22,.009,.4)*.85+band(q,.40,.10,.006,3.3)*.2+band(q,.02,.30,.011,5.1)*.12)*side;
  c+=blue*(band(q,.57,-.05,.035,2.7)*.4)*side;
  c.b=min(c.b,.97);c.g=min(c.g,c.b*.69);c.r=min(c.r,c.g*.7);
  c=mix(c,mix(vec3(.012,.024,.059),c*vec3(.60,.70,1.),.38),d);
  c+=(h(gl_FragCoord.xy)-.5)/255.;
  gl_FragColor=vec4(c,1.);}`;

export function startFlow(canvas: HTMLCanvasElement) {
  let dim = 0;
  let dimTo = 0;
  const gl = canvas.getContext('webgl', { antialias: false });
  const api = { dim: (to: number) => void (dimTo = to) };
  if (!gl) return api;

  const shader = (type: number, source: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    return s;
  };
  const program = gl.createProgram()!;
  gl.attachShader(program, shader(gl.VERTEX_SHADER, 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}'));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return api;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const [ur, ut, ud] = ['r', 't', 'd'].map((k) => gl.getUniformLocation(program, k));

  let t = 4;
  let last = 0;
  let frame = 0;
  const draw = () => {
    gl.uniform2f(ur, canvas.width, canvas.height);
    gl.uniform1f(ut, t);
    gl.uniform1f(ud, dim);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const size = () => {
    canvas.width = Math.ceil(innerWidth / 2);
    canvas.height = Math.ceil(canvas.clientHeight / 2);
    gl.viewport(0, 0, canvas.width, canvas.height);
    draw();
  };
  const tick = (ms: number) => {
    if (ms - last > 32) {
      t += Math.min(ms - last, 100) / 1000;
      last = ms;
      dim += (dimTo - dim) * 0.09;
      draw();
    }
    frame = requestAnimationFrame(tick);
  };
  const run = () => {
    cancelAnimationFrame(frame);
    if (isStill()) {
      dim = dimTo;
      draw();
    } else if (!document.hidden) frame = requestAnimationFrame(tick);
  };
  addEventListener('resize', size);
  canvas.addEventListener('webglcontextlost', () => {
    cancelAnimationFrame(frame);
    canvas.style.display = 'none';
  });
  size();
  canvas.classList.add('in');
  onStillChange(run);
  document.addEventListener('visibilitychange', run);
  run();
  return {
    dim(to: number) {
      dimTo = to;
      if (isStill()) run();
    },
  };
}
