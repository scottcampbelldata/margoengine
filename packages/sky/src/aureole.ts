// The haze's forward lobe in the overcast deck's clear-sky quadrature (KB-SKY-DECKAUREOLE1, 2026-11-30).
//
// clearSkyLevel (clouds.ts) integrates the clear day sky on level ground by 15 point evaluations. Bruneton's sky holds
// single Mie scattering times the Cornette-Shanks phase (W. M. Cornette and J. G. Shanks, "Physically reasonable
// analytic expression for the single-scattering phase function", Applied Optics 31(16), 1992), which at g 0.8 peaks
// about 50 times its mean within 10 degrees of the sun: a lobe narrower than a cell of the rule. As the sun crossed a
// ring of nodes (19.6, 45 and 70.4 degrees up) one node sat on the peak and read it with a sixteenth of the hemisphere's
// weight, so the deck's top light, and the deck and fog under it, swung with the sun: against a 500 x 1000 midpoint
// integral the lobe read 0.79 to 1.89 of its value at g 0.8 and up to 21 times at g 0.95 (scratch sweep, 2 to 88
// degree suns, the haze's single scattering 1 - exp(-0.6 / sin e)).
//
// The fix is subtraction of the singularity (P. J. Davis and P. Rabinowitz, "Methods of Numerical Integration", 2nd ed.,
// 1984, sec. 2.12.7): the rule integrates the sky with the phase held at its value on a cone of AUREOLE_DEGREES about
// the peak, which is smooth enough for the rule, and the excess inside the cone, P(nu) - P(cone), is integrated apart
// in closed form against the clamped cosine and added at the peak's direction with the single scattering read there:
//   (1 / pi) int (P(mu) - P(c)) K(mu) dmu over mu from c to 1, K(mu) = int max(A + B cos psi, 0) dpsi,
// with A = mu sin(e) and B = sqrt(1 - mu^2) cos(e) for a sun e up (the circle of directions at angle acos(mu) from the
// sun, their elevations' sines A + B cos psi), whose azimuthal integral is 2 pi A above the horizon, 0 below it and
// 2 (A acos(-A / B) + sqrt(B^2 - A^2)) where the circle crosses it (the clamped-cosine integral of the cap and ring
// lights in J. M. Snyder, "Area light sources for real-time graphics", Microsoft Research MSR-TR-96-11, 1996, and of
// R. Ramamoorthi and P. Hanrahan, "An efficient representation for irradiance environment maps", SIGGRAPH 2001).
// 16 midpoint nodes in t, mu = 1 - (1 - c) t^2 (denser at the peak), hold the excess within 0.5 percent of a fine
// integral. The single scattering is taken as even over the cone. On a Bruneton-shaped sky at g 0.6 to 0.95 the level
// is within 6.0 percent of a fine integral for suns 3 to 89 degrees up and moves under 0.4 percent a degree
// (test/aureole.test.js); what remains is mostly the rule's own error on a sky brightening toward the horizon, where
// its lowest ring (19.6 degrees up) does not reach. Cones of 15 to 45 degrees were tried: on the lobe alone 25 had the
// smallest worst case (4 percent; 22 and 28 degrees 6 and 3 percent in thick haze but 12 and 18 percent at a 3 degree
// sun in thin haze), on the whole test sky they span 4.9 to 6.4 percent.

/** The cone about the haze's peak inside which the deck's quadrature holds the phase at its edge, in degrees. */
export const AUREOLE_DEGREES = 25;
/** Cosine of {@link AUREOLE_DEGREES}, written out so the module has no top-level call (test/aureole.test.js checks it). */
export const AUREOLE_CONE = 0.9063077870366499;
/** Nodes of the excess's integral. */
const NODES = 16;

/**
 * The Cornette-Shanks phase function per steradian at cosine `nu` for asymmetry `g`, with the floor of 0.01 on
 * 1 + g^2 - 2 g nu that the Bruneton sky's shader applies (so a g above about 0.9 is capped at the peak alike).
 * @example miePhase(1, 0.8); // 4.07, about 51 times the even 1 / (4 pi)
 */
export function miePhase(nu: number, g: number): number {
  return (
    ((3 / (8 * Math.PI)) * (1 - g * g) * (1 + nu * nu)) /
    ((2 + g * g) * Math.max(0.01, 1 + g * g - 2 * g * nu) ** 1.5)
  );
}
/**
 * The phase the deck's quadrature reads: `miePhase` with nu held at the cone's edge inside the cone about the peak
 * (toward the sun for g of 0 or more, away from it below 0).
 * @example aureolePhase(1, 0.8) === miePhase(AUREOLE_CONE, 0.8); // true
 */
export function aureolePhase(nu: number, g: number): number {
  return miePhase(g >= 0 ? Math.min(nu, AUREOLE_CONE) : Math.max(nu, -AUREOLE_CONE), g);
}
/** The integral over azimuth of max(a + b cos psi, 0), psi from 0 to 2 pi, for b of 0 or more. */
function ring(a: number, b: number): number {
  if (a >= b) return 2 * Math.PI * a;
  if (a <= -b) return 0;
  return 2 * (a * Math.acos(Math.min(1, Math.max(-1, -a / b))) + Math.sqrt(Math.max(b * b - a * a, 0)));
}
/**
 * (1 / pi) times the integral over the sky above level ground of (P - P(cone)) times the cosine of each direction's
 * zenith, over the cone about the peak: what the deck's quadrature leaves out of a phase function `miePhase(g)` of
 * even single scattering 1, for a sun whose elevation has sine `sunUp`.
 * @example aureoleExcess(Math.SQRT1_2, 0.8); // the forward lobe's excess for a sun 45 degrees up
 */
export function aureoleExcess(sunUp: number, g: number): number {
  const c = AUREOLE_CONE,
    y = g >= 0 ? sunUp : -sunUp,
    k = Math.abs(g),
    edge = miePhase(c, k),
    across = Math.sqrt(Math.max(0, 1 - y * y));
  let sum = 0;
  for (let i = 0; i < NODES; i++) {
    const t = (i + 0.5) / NODES,
      mu = 1 - (1 - c) * t * t;
    sum += (miePhase(mu, k) - edge) * ring(mu * y, Math.sqrt(Math.max(0, 1 - mu * mu)) * across) * 2 * (1 - c) * t;
  }
  return sum / (NODES * Math.PI);
}
/**
 * WGSL for a Bruneton sky: its Mie phase `phaseSky`, reading g from frame.clouds.w, and the deck's hooks. `deckRule`
 * holds the phase at the cone's edge (on) or restores it (off); `deckAureole` is the excess's light, the day sky at
 * the peak's direction with the phase set to the excess less the same with the phase 0 (so the look, affine in the
 * sky's colour, colours it as it colours the sky there). Outside the deck's quadrature the phase is the plain
 * Cornette-Shanks one: min(nu, 2) and max(nu, -2) are nu.
 */
export const aureoleWgsl = /* wgsl */ `var<private> deckCone:f32=2.0;
var<private> deckLevel:f32=-1.0;
fn phaseSky(nu:f32)->f32 {if(deckLevel>=0.0){return deckLevel;}let g=frame.clouds.w;let n=select(max(nu,-deckCone),min(nu,deckCone),g>=0.0);return 0.1193662073*(1.0-g*g)*(1.0+n*n)/((2.0+g*g)*pow(max(0.01,1.0+g*g-2.0*g*n),1.5));}
fn deckRule(on:bool){deckCone=select(2.0,0.9063078,on);}
fn aureolePhaseAt(nu:f32,g:f32)->f32 {return 0.1193662073*(1.0-g*g)*(1.0+nu*nu)/((2.0+g*g)*pow(max(0.01,1.0+g*g-2.0*g*nu),1.5));}
fn aureoleRing(a:f32,b:f32)->f32 {if(a>=b){return 6.2831853*a;}if(a<=-b){return 0.0;}return 2.0*(a*acos(clamp(-a/b,-1.0,1.0))+sqrt(max(b*b-a*a,0.0)));}
fn aureoleExcess(sunUp:f32,g:f32)->f32 {
 let c=0.9063078;let y=select(-sunUp,sunUp,g>=0.0);let k=abs(g);let edge=aureolePhaseAt(c,k);let across=sqrt(max(0.0,1.0-y*y));var sum=0.0;
 for(var i=0u;i<16u;i++){let t=(f32(i)+0.5)/16.0;let mu=1.0-(1.0-c)*t*t;sum+=(aureolePhaseAt(mu,k)-edge)*aureoleRing(mu*y,sqrt(max(0.0,1.0-mu*mu))*across)*2.0*(1.0-c)*t;}
 return sum/50.2654825;
}
fn deckAureole()->vec3f {
 let g=frame.clouds.w;let s=frame.sun.xyz*select(-1.0,1.0,g>=0.0);
 deckLevel=aureoleExcess(frame.sun.y,g);let lobe=daySky(s);deckLevel=0.0;let rest=daySky(s);deckLevel=-1.0;
 return lobe-rest;
}
`;
/** The deck's hooks for a sky without a Mie lobe of its own (Preetham): the quadrature as it is, no excess. */
export const deckStubsWgsl = /* wgsl */ `fn deckRule(on:bool){}
fn deckAureole()->vec3f {return vec3f(0);}
`;
