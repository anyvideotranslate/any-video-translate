export type DemoLang = { code: string; label: string; name: string; text: string; rtl?: boolean; audio: number };

// Sentences match the bundled audio clips in assets/audio/home-demo.
export const DEMO_LANGS: DemoLang[] = [
  { code: 'en', label: 'English', name: 'English', text: 'It doesn’t matter how slow you go as long as you don’t stop.', audio: require('../assets/audio/home-demo/en.m4a') },
  { code: 'hi', label: 'हिन्दी', name: 'Hindi', text: 'इससे फर्क नहीं पड़ता कि आप कितनी धीमी गति से चलते हैं, जब तक आप रुकते नहीं।', audio: require('../assets/audio/home-demo/hi.m4a') },
  { code: 'id', label: 'Indonesia', name: 'Indonesian', text: 'Tidak masalah seberapa lambat kamu berjalan, selama kamu tidak berhenti.', audio: require('../assets/audio/home-demo/id.m4a') },
  { code: 'yo', label: 'Yorùbá', name: 'Yorùbá', text: 'Kò ṣe pàtàkì bí ó ṣe ń lọ lọ́ra, pàtàkì ni pé kí ó má dá dúró.', audio: require('../assets/audio/home-demo/yo.m4a') },
  { code: 'ar', label: 'العربية', name: 'Arabic', text: 'لا يهم مدى بطئك، طالما أنك لا تتوقف.', rtl: true, audio: require('../assets/audio/home-demo/ar.m4a') },
];

export const LANG_CYCLE_MS = 1400;
export const SPEAKER_CYCLE_MS = 1300;

export const FEATURES = {
  accent: { title: 'Authentic sounding Indian and African languages', sub: 'The right tone, accent and rhythm' },
  gender: { title: 'Automatic gender detection', sub: 'Men sound like men, women like women' },
  price: { title: 'No paid subscription', sub: 'Pay only for the seconds you use' },
};

export const MAIN_WAVE = [8, 16, 24, 12, 20, 28, 14, 22, 10, 18, 26, 12, 8, 16, 20, 10];
export const MALE_WAVE = [6, 14, 9, 16, 7];
export const FEMALE_WAVE = [8, 15, 10, 13, 6];
