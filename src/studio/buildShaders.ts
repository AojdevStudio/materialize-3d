import * as THREE from 'three'

export type BuildUniforms = {
  uMinX: { value: number }
  uMaxX: { value: number }
  uMinY: { value: number }
  uMaxY: { value: number }
  uSweepX: { value: number }
  uRiseY: { value: number }
  uFrontGlow: { value: number }
  uWireOpacity: { value: number }
  uCutActive: { value: number }
  uCutY: { value: number }
  uAccent: { value: THREE.Color }
  uSolidOpacity: { value: number }
}

/** Clay PBR material augmented with world-space rise clipping, glowing build front, and middle section cut. */
export function createSolidBuildMaterial(u: BuildUniforms): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xd8d4cc,
    roughness: 0.65,
    metalness: 0.05,
    side: THREE.DoubleSide,
  })
  mat.customProgramCacheKey = () => 'm3d-build-solid-v2'
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uMinY = u.uMinY
    shader.uniforms.uMaxY = u.uMaxY
    shader.uniforms.uRiseY = u.uRiseY
    shader.uniforms.uFrontGlow = u.uFrontGlow
    shader.uniforms.uCutActive = u.uCutActive
    shader.uniforms.uCutY = u.uCutY
    shader.uniforms.uAccent = u.uAccent
    shader.uniforms.uSolidOpacity = u.uSolidOpacity

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBuildWorldPos;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvBuildWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;',
      )

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uMinY;
uniform float uMaxY;
uniform float uRiseY;
uniform float uFrontGlow;
uniform float uCutActive;
uniform float uCutY;
uniform vec3 uAccent;
uniform float uSolidOpacity;
varying vec3 vBuildWorldPos;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float m3dNormY = clamp((vBuildWorldPos.y - uMinY) / max(0.0001, uMaxY - uMinY), 0.0, 1.0);
if (uSolidOpacity <= 0.001 || (uRiseY < 0.999 && m3dNormY > uRiseY)) discard;
if (uCutActive > 0.01 && m3dNormY > uCutY) discard;
if (!gl_FrontFacing && uCutActive > 0.01) {
  diffuseColor.rgb *= 0.72;
}
diffuseColor.a *= uSolidOpacity;`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
float m3dFrontCore = smoothstep(0.018, 0.0, abs(m3dNormY - uRiseY)) * uFrontGlow;
float m3dFrontSoft = smoothstep(0.055, 0.0, abs(m3dNormY - uRiseY)) * uFrontGlow;
float m3dCutBand = smoothstep(0.024, 0.0, abs(m3dNormY - uCutY)) * uCutActive;
totalEmissiveRadiance += uAccent * (m3dFrontCore * 1.45 + m3dFrontSoft * 0.55 + m3dCutBand * 0.95);`,
      )
  }
  return mat
}

/** Crisp blue CAD construction-line shader used with EdgesGeometry for normal CAD meshes. */
export function createLineWireMaterial(u: BuildUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uMinX: u.uMinX,
      uMaxX: u.uMaxX,
      uMinY: u.uMinY,
      uMaxY: u.uMaxY,
      uSweepX: u.uSweepX,
      uRiseY: u.uRiseY,
      uWireOpacity: u.uWireOpacity,
      uAccent: u.uAccent,
    },
    vertexShader: `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uMinX;
      uniform float uMaxX;
      uniform float uMinY;
      uniform float uMaxY;
      uniform float uSweepX;
      uniform float uRiseY;
      uniform float uWireOpacity;
      uniform vec3 uAccent;
      varying vec3 vWorldPos;
      void main() {
        if (uWireOpacity <= 0.005) discard;
        float normX = clamp((vWorldPos.x - uMinX) / max(0.0001, uMaxX - uMinX), 0.0, 1.0);
        if (normX > uSweepX) discard;
        float normY = clamp((vWorldPos.y - uMinY) / max(0.0001, uMaxY - uMinY), 0.0, 1.0);
        if (uRiseY > 0.002 && normY < uRiseY - 0.006) discard;
        float leadEdge = smoothstep(0.08, 0.0, abs(normX - uSweepX)) * step(uSweepX, 0.995);
        vec3 col = mix(uAccent, vec3(1.0), leadEdge * 0.35);
        gl_FragColor = vec4(col, uWireOpacity);
      }
    `,
  })
}

/**
 * Zero-allocation GPU blueprint shader for high-poly meshes (> 12k triangles).
 * Draws silhouette rims, sharp creases, and crisp drafting contours directly on the shared BufferGeometry.
 */
export function createGpuBlueprintMaterial(u: BuildUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uMinX: u.uMinX,
      uMaxX: u.uMaxX,
      uMinY: u.uMinY,
      uMaxY: u.uMaxY,
      uSweepX: u.uSweepX,
      uRiseY: u.uRiseY,
      uWireOpacity: u.uWireOpacity,
      uAccent: u.uAccent,
    },
    vertexShader: `
      varying vec3 vWorldPos;
      varying vec3 vViewNormal;
      varying vec3 vViewPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vec4 mv = viewMatrix * wp;
        vViewPos = mv.xyz;
        vViewNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uMinX;
      uniform float uMaxX;
      uniform float uMinY;
      uniform float uMaxY;
      uniform float uSweepX;
      uniform float uRiseY;
      uniform float uWireOpacity;
      uniform vec3 uAccent;
      varying vec3 vWorldPos;
      varying vec3 vViewNormal;
      varying vec3 vViewPos;
      void main() {
        if (uWireOpacity <= 0.005) discard;
        float normX = clamp((vWorldPos.x - uMinX) / max(0.0001, uMaxX - uMinX), 0.0, 1.0);
        if (normX > uSweepX) discard;
        float normY = clamp((vWorldPos.y - uMinY) / max(0.0001, uMaxY - uMinY), 0.0, 1.0);
        if (uRiseY > 0.002 && normY < uRiseY - 0.006) discard;

        vec3 n = normalize(vViewNormal);
        vec3 v = normalize(-vViewPos);
        float rim = pow(1.0 - abs(dot(n, v)), 2.2);
        float crease = smoothstep(0.16, 0.52, length(fwidth(n)));

        float cy = normY * 16.0;
        float fy = abs(fract(cy - 0.5) - 0.5) / max(0.0005, fwidth(cy));
        float lineY = 1.0 - smoothstep(0.0, 1.35, fy);

        float cx = normX * 12.0;
        float fx = abs(fract(cx - 0.5) - 0.5) / max(0.0005, fwidth(cx));
        float lineX = 1.0 - smoothstep(0.0, 1.35, fx);

        float contour = max(lineY, lineX * 0.7);
        float alpha = clamp(max(max(rim * 0.85, crease * 0.9), contour * 0.52), 0.0, 1.0) * uWireOpacity;
        if (alpha < 0.04) discard;
        gl_FragColor = vec4(uAccent, alpha);
      }
    `,
  })
}

/** Tight luminous horizontal build-front halo hugging the active layer plane. */
export function createFrontHaloMaterial(u: BuildUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uFrontGlow: u.uFrontGlow,
      uAccent: u.uAccent,
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uFrontGlow;
      uniform vec3 uAccent;
      varying vec2 vUv;
      void main() {
        if (uFrontGlow <= 0.01) discard;
        vec2 p = vUv * 2.0 - 1.0;
        float boxDist = max(abs(p.x), abs(p.y));
        float edgeGlow = smoothstep(1.0, 0.72, boxDist) * smoothstep(0.35, 0.78, boxDist);
        float coreFill = smoothstep(1.0, 0.2, length(p)) * 0.07;
        float alpha = (coreFill + edgeGlow * 0.22) * uFrontGlow;
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(uAccent, alpha);
      }
    `,
  })
}
