// क्यामेरा / माइक / आवाज स्तर सम्बन्धी सहायक

export function mediaSupported() {
  return Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
}

function audioConstraints(deviceId) {
  const c = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  if (deviceId) c.deviceId = { exact: deviceId };
  return c;
}

export const isMobile =
  navigator.userAgentData?.mobile ?? /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

/** फोनमा सानो साइज (मोबाइल डेटा र ब्याट्री जोगाउन), कम्प्युटरमा HD */
function videoConstraints(deviceId, facing) {
  const c = isMobile
    ? { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 30 } }
    : { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } };
  if (deviceId) c.deviceId = { exact: deviceId };
  else c.facingMode = facing ? { exact: facing } : 'user';
  return c;
}

/** माइक (र भिडियो मोडमा क्यामेरा) सहितको स्ट्रिम */
export function getStream({ mode, micId, camId }) {
  return navigator.mediaDevices.getUserMedia({
    audio: audioConstraints(micId),
    video: mode === 'video' ? videoConstraints(camId) : false,
  });
}

/** क्यामेरा मात्र (अडियो मोडबाट भिडियो खोल्दा वा क्यामेरा पुनः चालू गर्दा) */
export async function getCameraTrack({ camId, facing } = {}) {
  const stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(camId, facing) });
  return stream.getVideoTracks()[0];
}

export async function getScreenTrack() {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15 } }, audio: false });
  return stream.getVideoTracks()[0];
}

export async function listDevices() {
  const all = await navigator.mediaDevices.enumerateDevices();
  return {
    mics: all.filter((d) => d.kind === 'audioinput'),
    cams: all.filter((d) => d.kind === 'videoinput'),
  };
}

export function stopStream(stream) {
  if (stream) stream.getTracks().forEach((t) => t.stop());
}

/** त्रुटिलाई बुझिने नेपाली सन्देशमा बदल्ने */
export function explainMediaError(err) {
  switch (err && err.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'क्यामेरा/माइकको अनुमति दिइएको छैन। ब्राउजरको ठेगाना पट्टीको ताला (🔒) आइकनबाट अनुमति दिएर “पुनः प्रयास” थिच्नुहोस्।';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'क्यामेरा वा माइक भेटिएन। उपकरण जोडिएको छ कि जाँच्नुहोस्।';
    case 'NotReadableError':
    case 'AbortError':
      return 'क्यामेरा/माइक अर्को एपले प्रयोग गरिरहेको छ। त्यो एप बन्द गरेर पुनः प्रयास गर्नुहोस्।';
    default:
      return 'क्यामेरा/माइक खोल्न सकिएन: ' + ((err && err.message) || 'अज्ञात त्रुटि');
  }
}

/**
 * आवाजको स्तर (०–१) नापेर `onLevel` मा पठाउँछ।
 * ध्यान: AudioContext प्रयोगकर्ताको क्लिक पछि मात्र सुरु हुन्छ — हामीले लबीमा क्लिक पछि मात्र चलाउँछौँ।
 */
export function createLevelMeter(stream, onLevel) {
  if (!stream || !stream.getAudioTracks().length) return { stop() {} };
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return { stop() {} };

  let ctx;
  let raf = 0;
  let stopped = false;
  try {
    ctx = new Ctx();
    const source = ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const data = new Uint8Array(analyser.fftSize);

    const tick = () => {
      if (stopped) return;
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sum += v * v;
      }
      onLevel(Math.min(1, Math.sqrt(sum / data.length) * 4));
      raf = requestAnimationFrame(tick);
    };
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    tick();
  } catch {
    return { stop() {} };
  }

  return {
    stop() {
      stopped = true;
      cancelAnimationFrame(raf);
      if (ctx) ctx.close().catch(() => {});
    },
  };
}
