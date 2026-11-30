# The Murmuration

Drag or touch the flock above a dusk salt marsh to create a short disturbance. **Send a disturbance** does the same from the keyboard. **Pause** holds the flock, waves, and clouds. **Reset** restores the two seeded ribbons and resets the water and sky clocks.

## Engine packages

- `@margoengine/sky/base`, `/preetham`, `/look`, `/clouds`, and `/reflection` render the dusk atmosphere, moving clouds, and the live sky reflection texture.
- `@margoengine/physics/waves` creates a TMA spectrum for shallow water. `@margoengine/physics/sea` turns that spectrum into seeded waves, and `@margoengine/water` draws them and samples the sky's reflection. The 1.8 m depth, 0.16 m significant wave height, and 2.3 s peak period are scene settings for a sheltered marsh.
- `@margoengine/vfx/flocking` simulates and draws the 16,384 instanced starlings. Separation, alignment, and cohesion use up to 16 nearby birds. Soft bounds and two changing attractors keep the flock over the marsh. A disturbance repels birds in the same solve.
- WebGPU runs the GPU flocking solver. The WebGL2 compatibility layer renders the same scene while the CPU flocking solver runs in a worker. Add `?backend=webgl2` to exercise that path.

The demo supplies the bird mesh, the seeded opening formation, and the marsh banks, reeds, and posts.

## Rebuild

With the imported engine packages built, run `node scripts/web-demos/build.mjs the-murmuration` from the repository root to refresh the page and source download. On the resulting page, check that the water and clouds move, the flock parts in response to input, pause holds the scene, and reset restores the opening formation.

## Sources

- A. J. Preetham, Peter Shirley, and Brian Smits, *A Practical Analytic Model for Daylight* (1999). [Paper](https://tommyhinks.com/wp-content/uploads/2012/02/1999_a_practical_analytic_model_for_daylight.pdf)
- Sébastien Hillaire, *Physically Based Sky, Atmosphere and Cloud Rendering in Frostbite* (2016). [Course notes](https://media.contentapi.ea.com/content/dam/eacom/frostbite/files/s2016-pbs-frostbite-sky-clouds-new.pdf)
- E. Bouws, H. Günther, W. Rosenthal, and C. L. Vincent, *Similarity of the Wind Wave Spectrum in Finite Depth Water. 1. Spectral Form* (1985). [Paper](https://doi.org/10.1029/JC090iC01p00975)
- Craig W. Reynolds, *Flocks, Herds and Schools: A Distributed Behavioral Model* (1987). [Paper](https://www.cs.toronto.edu/~dt/siggraph97-course/cwr87/)
- Michele Ballerini et al., *Interaction ruling animal collective behavior depends on topological rather than metric distance* (2008). [Field study](https://doi.org/10.1073/pnas.0711437105)
