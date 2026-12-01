# Margo Sound

Generate original music, train rolling noise, wind, machinery and impacts locally from a JSON timeline. Margo supplies
the arrangement and every waveform. The project can contain synthesized music, isolated effects or both. Each output
can be regenerated from the project, seed and engine revision. There are no source recordings or samples to license.

## Render a project

Build the audio and mixer packages in the Margo workspace. Install FFmpeg with the `libmp3lame` encoder to render MP3.
The WAV and stems path uses Margo's encoder.

```sh
node scripts/build-optional.js audio
node scripts/build-optional.js mixer
node tools/margo-sound/cli.mjs tools/margo-sound/example.json --out test-results/sound-demo.mp3 --stems
node tools/margo-sound/cli.mjs tools/margo-sound/example.json --out test-results/sound-demo.wav --target -16
```

The example plays a metal strike, a train on jointed track, and storm wind with an original accompaniment. The WAV
master is 24-bit stereo. The MP3 is VBR quality 0. Both use the same synthesis and mastering path. `--stems` writes
unmastered stereo float WAVs for each track next to the main file. The command prints its measured LUFS and true peak.
Target is -16 LUFS by default, with a -1.5 dBTP pre-encoding ceiling. A high-crest-factor scene may land below the
loudness target. Media tools can use `MARGO_FFMPEG` to give the local encoder path.

## Author a take

Use the [example project](example.json) as a starting point. Its `music` options feed `composeSoundtrack`. Its
`tracks` are written in the public `SoundTrack` format. You can enter your own MIDI note numbers directly as
`pluck` or `pad` events, or edit the events produced by the composer. To add an effect, place its event at the
accepted contact time or give an actual speed trace sampled from the film's solver. Track gains and pans set the mix.
For formats and limits see the [audio package reference](../../packages/audio/README.md#original-effects-and-score-synthesis).

The effects are procedural production models. The impact modes, train timbres and wind bands are authored defaults.
The reproducible measurements here check event timing, pitch, the frequency laws and response to motion. Use the
isolated stems and the production mix to judge how a source fits a specific picture.

## Model references

- James F. O’Brien, Chen Shen and Christine M. Gatchalian (2002), *Synthesizing Sounds from Rigid-Body Simulations*. Force excitation and modal ringing informed the contact source. [Paper](https://graphics.berkeley.edu/papers/Obrien-SSR-2002-07/)
- D. J. Thompson, B. Hemsworth and N. Vincent (1996), *Experimental Validation of the TWINS Prediction Program for Rolling Noise, Part 1*. The wheel, rail and support bands and distance-driven excitation follow the mechanisms described in the study. [Paper](https://www.sciencedirect.com/science/article/pii/S0022460X96902527)
- Y. Dobashi, T. Yamamoto and T. Nishita (2003), *Real-time Rendering of Aerodynamic Sound Using Sound Textures Based on Computational Fluid Dynamics*. A changing wind field motivates controlling the synthesis from a velocity trace. [Authors’ project](https://imelab.sakura.ne.jp/doba/projects.html)
- NASA (2004), *Fourth Computational Aeroacoustics Workshop on Benchmark Problems*, Aeolian tone benchmark. The exposed-edge model uses the approximately 0.2 Strouhal frequency relation. [Benchmark](https://ntrs.nasa.gov/api/citations/20040182258/downloads/20040182258_Update.pdf)
- NASA Lewis Research Center (1973), *Noise from Turbomachinery*. Subsonic fans produce blade-passing tones with broadband noise. [Technical report](https://ntrs.nasa.gov/citations/19730017104)
- Kevin Karplus and Alex Strong (1983), *Digital Synthesis of Plucked-String and Drum Timbres*, and David A. Jaffe and Julius O. Smith III (1983), *Extensions of the Karplus-Strong Plucked-String Algorithm*. These describe the recirculating string model and extensions for tuning it. [Original paper](https://doi.org/10.2307/3680062) [Extensions](https://doi.org/10.2307/3680063)

The implementation uses original code and parameter choices informed by the papers. It includes no audio from them.
