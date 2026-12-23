# Face parsing upgrade: technical report

## Licence: read before deploying
The weights were trained on CelebAMask-HQ, whose agreement allows **non-commercial research only**
(https://mmlab.ie.cuhk.edu.hk/projects/CelebA/CelebAMask_HQ.html). The code and ONNX export (https://github.com/yakhyo/face-parsing)
are MIT, but that does not lift the dataset restriction. A site with ads and paid courses is commercial use.
Get legal advice or permission, or replace the model, before shipping. Removing the .onnx file switches the page back to the old segmenter.

## Before
MediaPipe `selfie_multiclass_256x256`: 6 classes (background, hair, body skin, face skin, clothes, others), 256 px input.
No eyes, brows, nose, lips or ears. Feature outlines were landmark polygons snapped to edges. The editor and results components
were not imported by any page. It remains as the fallback.

## Now
| | |
|---|---|
| Model | BiSeNet, ResNet-18, CelebAMask-HQ |
| Input / output | 1x3x512x512 (ImageNet normalisation) / 1x19x512x512 logits |
| Classes | background, skin, l_brow, r_brow, l_eye, r_eye, eye_g, l_ear, r_ear, ear_r, nose, mouth, u_lip, l_lip, neck, neck_l, cloth, hair, hat |
| File | face_parsing_resnet18_fp16.onnx, 26.3 MB (original 53.2 MB) |
| Conversion check | 5 photos: >= 99.998 % identical pixels, lowest tested class IoU 0.997 (scripts/convert-model.py) |
| Runtime | onnxruntime-web 1.31.1 (MIT) in a Web Worker: WebGPU, then WASM single-thread. No WebGL path. |
| Extra download | model 26.3 MB + runtime wasm 28.7 MB before HTTP compression; model kept in Cache Storage |
| Speed measured | 3 to 6 s per photo, WASM, headless Chrome, 2 CPU cores, two passes. Real WebGPU was not measured. |

ResNet-34 (94 MB) agreed with ResNet-18 on 98.5 to 99.4 % of pixels on 5 photos, so the smaller one was used.
This compares the two models with each other; no ground-truth accuracy was measured here.

Sides: the model sometimes labels both eyes or brows "left", so left/right is decided by the face midline.
The photo is also run mirrored and the two predictions averaged, which cancels left/right bias.

## Masks
Probability maps are resampled bilinearly, then argmax. Kept separately: probabilities, raw labels, refined labels, edited labels.
Refinement only removes stray blobs. No hole filling, smoothing or mirroring. Upsampling adds no detail.

**Not in the model** (derived, or unsupported): eyelids (upper/lower edge of the eye mask), forehead/cheek/jaw/chin (geometry on the
skin mask), bridge, sidewalls, alae, nostrils (nose mask + shading), philtrum (from the lip peaks), iris/pupil (landmarks only),
facial hair (unsupported; a beard is labelled skin), teeth (part of inner mouth).

## Nose
28 levels from root to tip. Each combines the midpoint of the nose mask with the mirror symmetry of the shading edges, linked by a
continuity path that does not force a straight line. Rows outside the mask are marked as derived. Offsets are from the face axis
(forehead, glabella, chin), in pupil distances. Straight / C / S, leaning / shifted, lower-bridge and tip deviation use a 2.8 % threshold.

**Sensitivity, measured by bending noses in 3 real photos (% of pupil distance):**
| Injected | Recovered |
|---|---|
| sideways shift 9 | about 8 to 9 on upper and middle levels, much less near the base on 2 faces |
| C bend, peak 11 | 7.3 to 9.5 |
| bridge-only bend, peak 10.4 | 3.9 to 7.1 |
| tip 12 | weakest case 4.6, best 8.8 |
| S, +9 / -9 | about half; one face barely detected |
So mild deviations are under-reported or missed, and the S label is unreliable. A turned head produces false offsets.

## Scores and confidence
Feature score = landmark score blended with the feature's own mask measurement (share grows with confidence).
Total = weighted mean (nose .22, eyes .20, mouth .16, jaw .14, brows .12, chin .08, cheeks .08), each weight times its reliability.
The face-skin silhouette no longer contributes. Confidence = sqrt(geometric mean x weakest) of: model probability, boundary certainty,
landmark agreement, occlusion, expression, head pose, resolution, lighting. Below 35 % the mask measurement is not used and the feature
says "landmarks only". **The weights, curve constants and thresholds are design choices. They are not clinically validated and were
not calibrated on a labelled set; the skull's verdict tiers were not re-tuned.**

## Tests
`npm test`: previous geometry and human-check tests plus 19 parsing tests on synthetic faces with known geometry. `npm run build` passes.

Browser (headless Chrome): the real worker, runtime, model, pipeline and UI, with **stand-in face landmarks and sign-in** because
MediaPipe's face_landmarker.task could not be downloaded in the build environment. Covered: report, editor, erase, undo, glasses,
Arabic at phone width, dev server, missing-model fallback, WebGPU stall falling back to WASM, no uploads (no non-GET requests).

**Not tested:** the real MediaPipe landmarker, the real fallback segmenter, real WebGPU, Safari/Firefox/real phones, a wide set of skin
tones, makeup, occlusions, low light, or people with known nasal deviation. Scores seen in testing used stand-in landmarks.

Editor corrections update the numbers inside the editor; the verdict above it remains the automatic reading.
