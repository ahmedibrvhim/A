import brain from './brain.json';

// The welcome is a normal clip: public/voice/clips/welcome.en.mp3 / welcome.ar.mp3 (listed in manifest.json).
// Its text is the transcript shown while the clip plays. Nothing is spoken or shown unless the clip exists.
export const WELCOME = { id: 'welcome', text: brain.welcome.text };
