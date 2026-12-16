import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { invalidatePlaybackAudioMode } from '../components/AudioMessageBubble';


// WhatsApp message tone — incoming message while INSIDE the open chat.
const CHAT_TONE = require('../../assets/chat_incoming.wav');

type Player = ReturnType<typeof createAudioPlayer>;
let player: Player | null = null;
let lastPlayAt = 0;
let audioModeSet = false;

const ensureMode = async () => {
  if (audioModeSet) return;
  audioModeSet = true;
  invalidatePlaybackAudioMode();
  try {
    await setAudioModeAsync({
      playsInSilentMode: true,
      interruptionMode: 'mixWithOthers',
      shouldPlayInBackground: false,
    });
  } catch {}
};

/** Incoming message while the user is inside that chat — WhatsApp tone. */
export const playChatIncoming = async () => {
  const now = Date.now();
  if (now - lastPlayAt < 800) return; // bursts → single sound
  lastPlayAt = now;
  try {
    await ensureMode();
    // Fresh player per play: a finished player left at the end position can
    // silently no-op when play() races seekTo(0) on Android.
    const old = player;
    player = createAudioPlayer(CHAT_TONE);
    player.play();
    try {
      old?.remove();
    } catch {}
  } catch {}
};
