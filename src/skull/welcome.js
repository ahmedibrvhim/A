import brain from './brain.json';

// Welcome clip: played once per session on the first tap. Text lives in brain.json -> "welcome".
// Voice files: public/voice/welcEn.mp3 and public/voice/welcAr.mp3 (made by Mr_Skull_Clips.ipynb).
export const WELCOME = {
  file: { en: 'welcEn', ar: 'welcAr' },
  text: brain.welcome.text,
};
