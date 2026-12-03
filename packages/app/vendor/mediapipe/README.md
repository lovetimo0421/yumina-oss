# MediaPipe Face Landmarker

- `face_landmarker.task`: Face Landmarker float16, model version 1, unmodified.
  Source: https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task
  SHA-256 `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff`.
- Copyright The MediaPipe Authors, Apache License 2.0 (LICENSE).

`vite-plugins/mediapipe-assets.ts` serves this model and the WASM of the pinned `@mediapipe/tasks-vision`
under `/assets/mediapipe-<version>/` (built into dist; served from node_modules in dev). The live character's
camera drive (`src/lib/face-drive.ts`) loads them from there: nothing comes from a CDN, and camera frames never
leave the browser.
