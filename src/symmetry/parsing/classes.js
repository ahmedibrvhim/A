/*
  BiSeNet-ResNet18 face parsing (CelebAMask-HQ labels). Output tensor: [1, 19, 512, 512] logits, channel order below.
  Verified on real photos: the model's own l_/r_ split is NOT reliable (both eyes are sometimes labelled l_eye), so sides are never
  read from the class index. Paired classes are merged here and split into left / right by the anatomical midline.
*/
export const MODEL_CLASSES = ['background', 'skin', 'l_brow', 'r_brow', 'l_eye', 'r_eye', 'eye_g', 'l_ear', 'r_ear', 'ear_r', 'nose', 'mouth', 'u_lip', 'l_lip', 'neck', 'neck_l', 'cloth', 'hair', 'hat'];
export const SIZE = 512;
export const NC = MODEL_CLASSES.length;
export const SWAP_LR = [[2, 3], [4, 5], [7, 8]];            // channels exchanged when a mirrored prediction is mapped back

// merged ids used everywhere outside the raw tensor
export const P = { bg: 0, skin: 1, brow: 2, eye: 3, glasses: 4, ear: 5, nose: 6, inner: 7, ulip: 8, llip: 9, neck: 10, hair: 11, other: 12 };
export const PART_NAMES = Object.keys(P);
export const N_PARTS = PART_NAMES.length;
export const MODEL_TO_PART = [0, 1, 2, 2, 3, 3, 4, 5, 5, 12, 6, 7, 8, 9, 10, 12, 12, 11, 12];
export const PART_COLORS = [[0, 0, 0], [232, 196, 160], [255, 176, 32], [34, 211, 238], [148, 163, 184], [244, 114, 182], [167, 139, 250], [120, 20, 40], [255, 80, 80], [225, 40, 110], [46, 204, 113], [96, 72, 48], [110, 110, 120]];
// parts that belong to the face itself (neck, hair, ears and accessories are never scored as face)
export const FACE_PARTS = [P.skin, P.brow, P.eye, P.nose, P.inner, P.ulip, P.llip];
